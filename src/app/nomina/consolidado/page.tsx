"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Clock, Moon, Pencil, Timer } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { PayrollExport } from "@/components/payroll-export";
import { api, stores } from "@/lib/api-client";
import type { PayrollHoursRow } from "@/lib/stores";
import type { Site } from "@/lib/types";
import { LOCALE, TIMEZONE } from "@/lib/config";

/**
 * Consolidado de horas de la quincena (diseño «Parametrización de nómina · Consolidado», dic-2026):
 * indicadores, inconsistencias de marcación, detalle por persona y día y la exportación a Siesa.
 * Usa el corte de nómina (`/api/v1/payroll-hours`): marcas redondeadas y conceptos Siesa.
 */
const fmt = (n: number) => n.toLocaleString(LOCALE, { maximumFractionDigits: 2 });

function defaultPeriod() {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: TIMEZONE });
  const day = Number(today.slice(8, 10));
  const month = today.slice(0, 7);
  if (day > 15) return { from: `${month}-01`, to: `${month}-15` };
  const d = new Date(`${month}-01T12:00:00Z`);
  d.setUTCDate(0);
  const prev = d.toISOString().slice(0, 10);
  return { from: `${prev.slice(0, 7)}-16`, to: prev };
}

type Row = PayrollHoursRow;
type DayRow = Row["days"][number] & { person: Row };

export default function ConsolidadoHoras() {
  const [period, setPeriod] = useState(defaultPeriod);
  const [sites, setSites] = useState<Site[]>([]);
  const [zones, setZones] = useState<Array<{ id: string; name: string }>>([]);
  const [zone, setZone] = useState("");
  const [site, setSite] = useState("");
  const [state, setState] = useState<"" | "incidencia" | "ok" | "extra">("");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState("");

  const key = new URLSearchParams({ from: period.from, to: period.to, ...(site ? { site } : {}), ...(zone ? { zone } : {}) }).toString();

  useEffect(() => {
    void Promise.all([api.sites(), api.mySites()])
      .then(([s, mine]) => {
        setSites(s.sites);
        setZones(mine.zones.map((z) => ({ id: z.id, name: z.name })));
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    stores
      .payrollHours(key)
      .then((r) => !cancelled && (setRows(r.rows), setError(null)))
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : "No se pudo calcular"))
      .finally(() => !cancelled && setLoadedKey(key));
    return () => {
      cancelled = true;
    };
  }, [key]);

  // La búsqueda filtra personas: indicadores, inconsistencias y tabla suman solo a quienes coinciden.
  const q = query.trim().toLowerCase();
  const people = useMemo(
    () => (q ? rows.filter((r) => `${r.employeeName} ${r.documentId ?? ""} ${r.employeeCode}`.toLowerCase().includes(q)) : rows),
    [rows, q],
  );

  const totals = useMemo(() => {
    const sum = (pick: (r: Row) => number) => people.reduce((n, r) => n + pick(r), 0);
    const h = (r: Row, keys: string[]) => keys.reduce((n, k) => n + (r.hours[k as keyof Row["hours"]] ?? 0), 0);
    return {
      worked: sum((r) => r.workedHours),
      ordinary: sum((r) => h(r, ["ord_dia", "ord_noche", "ord_dom_dia", "ord_dom_noche", "ord_fest_dia", "ord_fest_noche"])),
      extra: sum((r) => h(r, ["ext_dia", "ext_noche", "ext_dom_dia", "ext_dom_noche", "ext_fest_dia", "ext_fest_noche"])),
      surcharge: sum((r) => h(r, ["ord_noche", "ord_dom_dia", "ord_dom_noche", "ord_fest_dia", "ord_fest_noche"])),
    };
  }, [people]);

  const days: DayRow[] = useMemo(() => people.flatMap((r) => r.days.map((d) => ({ ...d, person: r }))), [people]);
  const issues = {
    missingIn: days.filter((d) => d.notes.some((n) => n.startsWith("Falta la entrada"))).length,
    missingOut: days.filter((d) => d.notes.some((n) => n.startsWith("Falta la salida"))).length,
    noPlan: days.filter((d) => d.notes.some((n) => n.startsWith("Sin malla aprobada"))).length,
    late: days.filter((d) => d.lateMin > 15).length,
  };
  const extraOf = (d: DayRow) => d.hours.ext_dia + d.hours.ext_noche + d.hours.ext_dom_dia + d.hours.ext_dom_noche + d.hours.ext_fest_dia + d.hours.ext_fest_noche;
  const shown = days.filter((d) => {
    if (state === "incidencia") return d.notes.some((n) => n.startsWith("Falta"));
    if (state === "extra") return extraOf(d) > 0;
    if (state === "ok") return !d.notes.some((n) => n.startsWith("Falta"));
    return true;
  });
  const busy = loadedKey !== key;
  const v = (n: number) => (n ? fmt(n) : "—");

  return (
    <AppShell
      title="Consolidado de horas"
      meta="Control de marcaciones, corrección de incidencias y exportación detallada por conceptos Siesa."
      chips={
        <span className="count-chip">
          <i />
          {q ? `${people.length} de ${rows.length}` : rows.length} colaboradores
        </span>
      }
    >
      {/* Arriba: es lo que más se usa al cierre (observación de Lauren, 7-dic-2026). */}
      <PayrollExport sites={sites} />

      <div className="filter-bar">
        <label>
          Desde
          <input className="native-select" type="date" value={period.from} onChange={(e) => e.target.value && setPeriod({ ...period, from: e.target.value })} />
        </label>
        <label>
          Hasta
          <input className="native-select" type="date" value={period.to} onChange={(e) => e.target.value && setPeriod({ ...period, to: e.target.value })} />
        </label>
        <label>
          Zona
          <select className="native-select" value={zone} onChange={(e) => { setZone(e.target.value); setSite(""); }}>
            <option value="">Todas las zonas</option>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </label>
        <label>
          Tienda
          <select className="native-select" value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">Todas las tiendas</option>
            {sites.filter((s) => !zone || s.zoneId === zone).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label>
          Estado de marcación
          <select className="native-select" value={state} onChange={(e) => setState(e.target.value as typeof state)}>
            <option value="">Todos los estados</option>
            <option value="ok">Completas</option>
            <option value="incidencia">Con marca faltante</option>
            <option value="extra">Con horas extra</option>
          </select>
        </label>
        <label className="grow">
          Buscar colaborador
          <input className="search" placeholder="Nombre, cédula o código…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>

      <div className="kpi-row" style={{ paddingTop: 0 }}>
        <div className="kpi">
          <div><small>Total horas</small><strong>{fmt(totals.worked)} h</strong><em>{people.length} colaboradores con marcas{q ? " (búsqueda)" : ""}</em></div>
          <span className="kpi-icon"><Clock className="size-5" /></span>
        </div>
        <div className="kpi">
          <div><small>Horas ordinarias</small><strong>{fmt(totals.ordinary)} h</strong><em>dentro del turno aprobado</em></div>
          <span className="kpi-icon"><Timer className="size-5" /></span>
        </div>
        <div className="kpi alert">
          <div><small>Horas extras</small><strong>{fmt(totals.extra)} h</strong><em>códigos Siesa 010 y 011</em></div>
          <span className="kpi-icon"><AlertTriangle className="size-5" /></span>
        </div>
        <div className="kpi">
          <div><small>Recargos</small><strong>{fmt(totals.surcharge)} h</strong><em>códigos Siesa 005 a 009</em></div>
          <span className="kpi-icon"><Moon className="size-5" /></span>
        </div>
      </div>

      <div className="section" style={{ borderBottom: 0 }}>
        <div className="issue-card">
          <div className="issue-head">
            <AlertTriangle className="size-5" />
            <div>
              <strong>Inconsistencias de marcación por corregir</strong>
              <p className="muted">Revíselas y corríjalas en Marcaciones antes de exportar a Siesa.</p>
            </div>
            <Link href="/admin" className="issue-link">Ir a Marcaciones</Link>
          </div>
          <div className="issue-grid">
            <button type="button" onClick={() => setState("incidencia")}><strong>{issues.missingIn}</strong> Falta entrada<small>no se cuentan horas</small></button>
            <button type="button" onClick={() => setState("incidencia")}><strong>{issues.missingOut}</strong> Falta salida<small>se cierra en el fin del turno</small></button>
            <button type="button" onClick={() => setState("")}><strong>{issues.noPlan}</strong> Sin malla aprobada<small>todo cuenta como ordinario</small></button>
            <button type="button" onClick={() => setState("")}><strong>{issues.late}</strong> Tardanzas críticas<small>más de 15 min</small></button>
          </div>
        </div>
      </div>

      {error && <p className="err-text" style={{ padding: "0 26px" }}>{error}</p>}
      {busy && <p className="muted" style={{ padding: "0 26px" }}>Calculando…</p>}
      <div className="section" style={{ paddingTop: 0 }}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Empleado</th>
                <th>Punto de venta</th>
                <th>Fecha</th>
                <th>Entrada</th>
                <th>Descanso</th>
                <th>Salida</th>
                <th>Estado</th>
                <th className="num">Horas</th>
                <th className="num">005</th>
                <th className="num">006</th>
                <th className="num">007</th>
                <th className="num">008</th>
                <th className="num">009</th>
                <th className="num">010</th>
                <th className="num">011</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => {
                const missing = d.notes.find((n) => n.startsWith("Falta"));
                const extra = extraOf(d);
                return (
                  <tr key={`${d.person.employeeId}-${d.date}`}>
                    <td>
                      <strong>{d.person.employeeName}</strong>
                      <div className="muted mono" style={{ fontSize: 11.5 }}>{d.person.documentId ?? d.person.employeeCode}</div>
                    </td>
                    <td>{d.person.siteName}</td>
                    <td className="mono">
                      {d.date.split("-").reverse().join("/")}
                      {d.dayKind && <div className="muted" style={{ fontSize: 11 }}>{d.dayKind}</div>}
                    </td>
                    <td className="mono">{d.marks.in ?? "—"}{d.rounded.in && d.rounded.in !== d.marks.in && <div className="muted" style={{ fontSize: 11 }}>→ {d.rounded.in}</div>}</td>
                    <td className="mono">{d.marks.breakOut ? `${d.marks.breakOut}–${d.marks.breakIn ?? "?"}` : "—"}</td>
                    <td className="mono">{d.marks.out ?? "—"}{d.rounded.out && d.rounded.out !== d.marks.out && <div className="muted" style={{ fontSize: 11 }}>→ {d.rounded.out}</div>}</td>
                    <td>
                      {missing ? (
                        <span className="pill bad" title={missing}>{missing.split(":")[0]}</span>
                      ) : extra > 0 ? (
                        <span className="pill warn">Extra {fmt(extra)} h</span>
                      ) : (
                        <span className="pill ok">OK</span>
                      )}
                    </td>
                    <td className="num"><strong>{v(d.workedHours)}</strong></td>
                    <td className="num">{v(d.hours.ord_noche)}</td>
                    <td className="num">{v(d.hours.ord_dom_dia + d.hours.ext_dom_dia)}</td>
                    <td className="num">{v(d.hours.ord_dom_noche + d.hours.ext_dom_noche)}</td>
                    <td className="num">{v(d.hours.ord_fest_dia + d.hours.ext_fest_dia)}</td>
                    <td className="num">{v(d.hours.ord_fest_noche + d.hours.ext_fest_noche)}</td>
                    <td className="num">{v(d.hours.ext_dia + d.hours.ext_dom_dia + d.hours.ext_fest_dia)}</td>
                    <td className="num">{v(d.hours.ext_noche + d.hours.ext_dom_noche + d.hours.ext_fest_noche)}</td>
                    <td>
                      <Link href={`/admin?employee=${encodeURIComponent(d.person.employeeId)}`} className="icon-btn" title="Corregir en Marcaciones">
                        <Pencil className="size-4" />
                      </Link>
                    </td>
                  </tr>
                );
              })}
              {!busy && shown.length === 0 && (
                <tr>
                  <td colSpan={16} className="muted">Sin marcaciones en el período y filtros elegidos.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="muted" style={{ marginTop: 10 }}>
          Las horas usan las marcas redondeadas a la media hora (→ indica la hora redondeada). Las extras dominicales y festivas aparecen en su
          recargo y en la extra correspondiente, como se envían a Siesa.
        </p>
      </div>
    </AppShell>
  );
}
