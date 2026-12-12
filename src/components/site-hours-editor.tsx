"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { stores, type SiteHoursList } from "@/lib/api-client";
import type { DayHours } from "@/lib/stores";
import { LOCALE, TIMEZONE } from "@/lib/config";

/**
 * Horario de la tienda por día de la semana, con fecha de vigencia (observaciones del 7-dic-2026).
 * Cada horario rige desde su fecha hasta que empiece el siguiente; las semanas anteriores conservan el suyo.
 */
export const DAY_SHORT = ["", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const DAY_LONG = ["", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const WEEK = [1, 2, 3, 4, 5, 6, 7];

type Row = { weekday: number; opensHm: string; closesHm: string; closed: boolean };

const dayText = (d: Pick<DayHours, "opensHm" | "closesHm" | "closed"> | undefined) =>
  !d ? "—" : d.closed ? "Cerrado" : `${d.opensHm}–${d.closesHm}`;

/** «Lun–Vie 07:00–22:00 · Sáb–Dom 08:00–23:00»: agrupa días seguidos con el mismo horario. */
export function summarizeWeek(days: DayHours[]) {
  if (!days.length) return "";
  const byDay = new Map(days.map((d) => [d.weekday, dayText(d)]));
  const parts: string[] = [];
  let start = 1;
  for (let w = 2; w <= 8; w++) {
    if (w <= 7 && byDay.get(w) === byDay.get(start)) continue;
    const range = start === w - 1 ? DAY_SHORT[start] : `${DAY_SHORT[start]}–${DAY_SHORT[w - 1]}`;
    parts.push(`${range} ${byDay.get(start) ?? "—"}`);
    start = w;
  }
  return parts.length === 1 && parts[0].startsWith("Lun–Dom") ? `Todos los días ${byDay.get(1)}` : parts.join(" · ");
}

/** Fecha de hoy en Bogotá (AAAA-MM-DD). */
export function bogotaToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(new Date());
}

const fmtDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString(LOCALE, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });

function rowsFrom(list: SiteHoursList): Row[] {
  const base = list.schedules.find((s) => s.effectiveFrom === list.current) ?? list.schedules[list.schedules.length - 1];
  return WEEK.map((weekday) => {
    const d = base?.days.find((x) => x.weekday === weekday);
    if (d) return { weekday, opensHm: d.opensHm ?? "07:00", closesHm: d.closesHm ?? "22:00", closed: d.closed };
    return { weekday, opensHm: list.fallback?.opensHm ?? "07:00", closesHm: list.fallback?.closesHm ?? "22:00", closed: false };
  });
}

export function SiteHoursEditor(props: { siteId: string; siteName: string; canEdit: boolean; onSaved?: () => void }) {
  const { siteId, onSaved } = props;
  const [list, setList] = useState<SiteHoursList | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [from, setFrom] = useState(bogotaToday);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const apply = useCallback((res: SiteHoursList) => {
    setList(res);
    setRows(rowsFrom(res));
  }, []);

  useEffect(() => {
    let alive = true;
    void stores
      .siteHours(siteId)
      .then((res) => alive && apply(res))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudo cargar el horario"));
    return () => {
      alive = false;
    };
  }, [siteId, apply]);

  const setRow = (weekday: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.weekday === weekday ? { ...r, ...patch } : r)));
  const copyMonday = (targets: number[]) =>
    setRows((rs) => {
      const mon = rs.find((r) => r.weekday === 1)!;
      return rs.map((r) => (targets.includes(r.weekday) ? { ...r, opensHm: mon.opensHm, closesHm: mon.closesHm, closed: mon.closed } : r));
    });

  async function save() {
    try {
      const res = await stores.setSiteWeekHours(
        siteId,
        from,
        rows.map((r) => ({ weekday: r.weekday, opensHm: r.closed ? null : r.opensHm, closesHm: r.closed ? null : r.closesHm, closed: r.closed })),
      );
      apply(res);
      setError(null);
      setStatus(`Horario de ${props.siteName} guardado: rige desde ${fmtDate(from)}.`);
      onSaved?.();
    } catch (err) {
      setStatus(null);
      setError(err instanceof Error ? err.message : "No se pudo guardar el horario");
    }
  }

  async function remove(effectiveFrom: string) {
    if (!window.confirm(`¿Borrar el horario programado desde ${fmtDate(effectiveFrom)}?`)) return;
    try {
      apply(await stores.deleteSiteWeekHours(siteId, effectiveFrom));
      setError(null);
      setStatus("Horario programado borrado.");
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo borrar");
    }
  }

  if (!list) return error ? <p className="err-text">{error}</p> : <p className="muted">Cargando horario…</p>;

  const stateOf = (effectiveFrom: string) =>
    effectiveFrom === list.current ? ["ok", "Vigente"] : effectiveFrom > list.today ? ["warn", "Programado"] : ["", "Anterior"];

  return (
    <div className="site-hours">
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Vigente desde</th>
              {WEEK.map((w) => <th key={w}>{DAY_SHORT[w]}</th>)}
              <th />
            </tr>
          </thead>
          <tbody>
            {list.schedules.map((s) => {
              const [tone, label] = stateOf(s.effectiveFrom);
              return (
                <tr key={s.effectiveFrom}>
                  <td>
                    <strong>{fmtDate(s.effectiveFrom)}</strong> <span className={`pill ${tone}`}>{label}</span>
                    <div className="muted" style={{ fontSize: 11.5 }}>{s.createdBy}</div>
                  </td>
                  {WEEK.map((w) => {
                    const d = s.days.find((x) => x.weekday === w);
                    return <td key={w} className={`mono ${d?.closed ? "muted" : ""}`}>{dayText(d)}</td>;
                  })}
                  <td>
                    {props.canEdit && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => setRows(WEEK.map((weekday) => {
                            const d = s.days.find((x) => x.weekday === weekday)!;
                            return { weekday, opensHm: d.opensHm ?? "07:00", closesHm: d.closesHm ?? "22:00", closed: d.closed };
                          }))}
                        >
                          Usar como base
                        </button>
                        {s.effectiveFrom > list.today && (
                          <button type="button" className="link-button" onClick={() => void remove(s.effectiveFrom)}>Borrar</button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {list.schedules.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">
                  {list.fallback
                    ? `Sin horario por día: se usa ${list.fallback.opensHm}–${list.fallback.closesHm} todos los días.`
                    : "Sin horario definido: la cobertura se calcula con 07:00–22:00 por defecto."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {props.canEdit && (
        <div className="site-hours-form">
          <h4>Nuevo horario</h4>
          <label className="field" style={{ maxWidth: 220 }}>
            <span>Vigente desde</span>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <div className="site-hours-grid">
            {rows.map((r) => (
              <div key={r.weekday} className={`site-hours-day ${r.closed ? "closed" : ""}`}>
                <strong>{DAY_LONG[r.weekday]}</strong>
                <Input type="time" aria-label={`Apertura ${DAY_LONG[r.weekday]}`} value={r.opensHm} disabled={r.closed} onChange={(e) => setRow(r.weekday, { opensHm: e.target.value })} />
                <Input type="time" aria-label={`Cierre ${DAY_LONG[r.weekday]}`} value={r.closesHm} disabled={r.closed} onChange={(e) => setRow(r.weekday, { closesHm: e.target.value })} />
                <label className="check">
                  <input type="checkbox" checked={r.closed} onChange={(e) => setRow(r.weekday, { closed: e.target.checked })} /> Cerrado
                </label>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2" style={{ marginTop: 10 }}>
            <Button type="button" variant="outline" size="sm" onClick={() => copyMonday([2, 3, 4, 5])}>Copiar lunes a martes–viernes</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => copyMonday([2, 3, 4, 5, 6, 7])}>Copiar lunes a todos</Button>
            <Button type="button" onClick={() => void save()} disabled={!from}>Guardar horario</Button>
          </div>
          <p className="muted" style={{ marginTop: 8 }}>
            Rige desde la fecha indicada hasta que empiece otro horario; las semanas anteriores conservan el suyo. Si ya hay un horario con
            esa misma fecha, se reemplaza. Un cierre igual o menor que la apertura es de madrugada del día siguiente. Un día cerrado no
            exige gerente ni coordinador.
          </p>
        </div>
      )}
      {(error || status) && <p className={error ? "err-text" : "ok-text"} style={{ marginTop: 8 }}>{error ?? status}</p>}
    </div>
  );
}
