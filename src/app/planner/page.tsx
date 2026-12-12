"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { stores } from "@/lib/api-client";
import { addDays, fmtHours, mondayOf, totalsByEmployee, type CellKind, type CoverageGap, type PlanCell } from "@/lib/planning";
import type { CellInput, Novelty, PlanView, PlannerEmployee, ShiftPlan } from "@/lib/stores";
import type { Site } from "@/lib/types";
import { usePermissions } from "@/lib/use-permissions";
import { noveltyLabel } from "@/lib/novelty-labels";
import { LOCALE, TIMEZONE } from "@/lib/config";

const DAY_LABEL = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const STATUS_TONE: Record<string, string> = { aprobado: "ok", enviado: "warn", devuelto: "bad", borrador: "", sustituido: "" };

const key = (employeeId: string, date: string) => `${employeeId}|${date}`;
const thisMonday = () => mondayOf(new Date().toISOString().slice(0, 10));

function cellText(cell: Pick<PlanCell, "kind" | "startHm" | "endHm" | "lunchMin"> | null) {
  if (!cell) return "—";
  if (cell.kind === "descanso") return "Descanso";
  if (cell.kind === "novedad") return "Novedad";
  return `${cell.startHm}–${cell.endHm}${cell.lunchMin ? ` · ${cell.lunchMin}′` : ""}`;
}

function noveltiesOn(novelties: Novelty[], employeeId: string, date: string) {
  return novelties.filter((n) => n.employeeId === employeeId && n.startDate <= date && n.endDate >= date);
}

function PlanGrid(props: {
  view: PlanView;
  /** Personas de esta tabla (gerencia y coordinación, o el resto del equipo). */
  employees?: PlannerEmployee[];
  cells: Map<string, PlanCell | null>;
  totals: Record<string, number>;
  editable: boolean;
  selected?: string | null;
  dirty?: Set<string>;
  /** Celdas distintas a la versión actual (al consultar una versión anterior del historial). */
  changed?: Set<string>;
  onPick?: (employee: PlannerEmployee, date: string) => void;
  /** Editor que se abre justo debajo de la fila de esta persona (observación de Lauren, 7-dic-2026). */
  editorFor?: string | null;
  editor?: ReactNode;
  /** Fila de cobertura por día (gerencia y coordinación). */
  coverage?: Map<string, CoverageGap[]> | null;
  emptyText?: string;
}) {
  const { view, cells, totals } = props;
  const employees = props.employees ?? view.employees;
  const cols = view.dates.length + 2;
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Empleado</th>
            {view.dates.map((d, i) => (
              <th key={d}>
                {DAY_LABEL[i]} {d.slice(8)}/{d.slice(5, 7)}
                {/* Horario de la tienda de ese día (por día de la semana, con vigencia). */}
                <div className="muted" style={{ fontSize: 10.5, fontWeight: 500 }}>
                  {dayHoursText(view, i)}
                </div>
              </th>
            ))}
            <th className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {employees.map((e) => {
            const total = totals[e.id] ?? 0;
            const over = e.weeklyHours != null && total > e.weeklyHours * 60;
            const rowEditable = props.editable && e.missing.length === 0;
            return (
              <Fragment key={e.id}>
                <tr id={`fila-${e.id}`} className={`plan-row ${props.editorFor === e.id ? "editing" : ""}`}>
                  <td>
                    <strong style={{ fontSize: 13 }}>{e.name}</strong>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {e.typeName ?? "Sin tipo"}
                      {e.weeklyHours != null ? ` · ${e.weeklyHours} h` : e.minWeeklyHours != null ? ` · mín. ${e.minWeeklyHours} h` : ""}
                    </div>
                    <div className="tags" style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" }}>
                      {e.isLead && <span className="pill">Responsable</span>}
                      {e.guestFrom && <span className="pill warn">Desde {e.guestFrom.siteName}</span>}
                      {e.missing.length > 0 && <span className="pill bad">Ficha incompleta</span>}
                    </div>
                    {rowEditable && props.onPick && (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => props.onPick?.(e, e.guestFrom?.dates[0] ?? view.dates[0])}
                      >
                        {props.editorFor === e.id ? "Editando…" : "Editar"}
                      </button>
                    )}
                  </td>
                  {view.dates.map((date) => {
                    const k = key(e.id, date);
                    const cell = cells.has(k) ? cells.get(k)! : null;
                    const novs = noveltiesOn(view.novelties, e.id, date);
                    const away = e.awayDates.find((a) => a.date === date);
                    const outsideGuest = e.guestFrom && !e.guestFrom.dates.includes(date);
                    const disabled = !rowEditable || Boolean(outsideGuest);
                    const classes = [
                      "plan-cell",
                      cell?.kind ?? "",
                      novs.length || away ? "blocked" : "",
                      props.selected === k ? "selected" : "",
                      props.dirty?.has(k) ? "dirty" : "",
                      props.changed?.has(k) ? "changed" : "",
                    ].join(" ");
                    return (
                      <td key={date}>
                        <button type="button" className={classes} disabled={disabled} onClick={() => props.onPick?.(e, date)}>
                          {outsideGuest ? "Fuera de movilidad" : cellText(cell)}
                          {novs.map((n) => (
                            <small key={n.id}>{noveltyLabel(n.type)}</small>
                          ))}
                          {away && <small>En {away.siteName}</small>}
                        </button>
                      </td>
                    );
                  })}
                  <td className="num">
                    <strong style={{ color: over ? "#b42318" : undefined }}>{fmtHours(total)}</strong>
                  </td>
                </tr>
                {props.editorFor === e.id && props.editor && (
                  <tr className="plan-editor-row">
                    <td colSpan={cols}>{props.editor}</td>
                  </tr>
                )}
              </Fragment>
            );
          })}
          {employees.length === 0 && (
            <tr>
              <td colSpan={cols} className="muted">
                {props.emptyText ?? "Sin empleados asignados a esta tienda."}
              </td>
            </tr>
          )}
        </tbody>
        {props.coverage && (
          <tfoot>
            <tr className="coverage-row">
              <td>
                <strong style={{ fontSize: 12 }}>Cobertura</strong>
                <div className="muted" style={{ fontSize: 11 }}>gerente o coordinador presente</div>
              </td>
              {view.dates.map((date) => {
                const gaps = props.coverage!.get(date) ?? [];
                return (
                  <td key={date}>
                    {view.days?.find((d) => d.date === date)?.closed ? (
                      <span className="pill">Tienda cerrada</span>
                    ) : gaps.length === 0 ? (
                      <span className="pill ok">Completa</span>
                    ) : (
                      gaps.map((g) => (
                        <span key={g.fromHm} className="pill bad" style={{ display: "inline-block", marginBottom: 2 }}>
                          Falta {g.fromHm}–{g.toHm}
                        </span>
                      ))
                    )}
                  </td>
                );
              })}
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** «2026-11-16» → «lun 16 nov», como se habla en tienda. */
function shortDate(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" });
}

function Findings({ view }: { view: PlanView }) {
  // Sin malla todavía, la cobertura no dice nada (todo está vacío): se avisa solo cuando hay turnos.
  const coverage = view.plan || view.approved ? view.coverage : [];
  if (!coverage.length && !view.warnings.length && view.hoursConfirmed) return null;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {coverage.length > 0 && (
        <div className="notice bad">
          <strong>Franjas sin gerente ni coordinador (según el horario de la tienda de cada día)</strong>
          <ul>
            {coverage.slice(0, 10).map((g) => (
              <li key={`${g.date}-${g.fromHm}`}>
                {shortDate(g.date)}: {g.fromHm}–{g.toHm}
              </li>
            ))}
            {coverage.length > 10 && <li>… y {coverage.length - 10} más</li>}
          </ul>
        </div>
      )}
      {view.warnings.length > 0 && (
        <div className="notice warn">
          <strong>Advertencias</strong>
          <ul>
            {view.warnings.slice(0, 12).map((w, i) => (
              <li key={i}>
                {/* Lleva a la fila del empleado que la genera (29-nov-2026). */}
                {w.employeeId ? <a href={`#fila-${w.employeeId}`} className="warn-link">{w.message}</a> : w.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!view.hoursConfirmed && (
        <div className="notice">
          Horario de apertura de {view.site.name} no definido para esta semana: la cobertura se calcula con 07:00–22:00 por defecto.
          Se configura por día en Operación · Tiendas › Horarios.
        </div>
      )}
    </div>
  );
}

const PLAN_STATUS: Record<string, string> = {
  borrador: "Borrador",
  enviado: "Enviada a aprobación",
  devuelto: "Devuelta",
  aprobado: "Aprobada (vigente)",
  sustituido: "Reemplazada",
};
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(LOCALE, { timeZone: TIMEZONE, dateStyle: "short", timeStyle: "short" }) : "";

/** Historial de versiones de la semana: quién la creó, la envió y la decidió, y el motivo de cada cambio. */
function History(props: { versions: ShiftPlan[]; viewing: string | null; currentId: string | null; onView: (id: string | null) => void }) {
  if (props.versions.length === 0) return null;
  return (
    <div className="section">
      <h3>Historial de versiones</h3>
      <p className="muted" style={{ fontSize: 12, margin: "2px 0 10px" }}>
        Al abrir una versión anterior se resaltan las celdas que cambiaron frente a la actual. Es solo consulta: para volver a un horario
        anterior se crea una versión nueva y pasa otra vez por aprobación.
      </p>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Versión</th>
              <th>Estado</th>
              <th>Creó</th>
              <th>Envió</th>
              <th>Decidió</th>
              <th>Motivo u observación</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {props.versions.map((v) => {
              const isViewing = (props.viewing ?? props.currentId) === v.id;
              return (
                <tr key={v.id} className={isViewing ? "editing" : ""}>
                  <td><strong>v{v.version}</strong></td>
                  <td><span className={`pill ${STATUS_TONE[v.status] ?? ""}`}>{PLAN_STATUS[v.status] ?? v.status}</span></td>
                  <td>{v.createdBy}<div className="muted" style={{ fontSize: 11 }}>{when(v.createdAt)}</div></td>
                  <td>{v.submittedBy ?? "—"}<div className="muted" style={{ fontSize: 11 }}>{when(v.submittedAt)}</div></td>
                  <td>{v.decidedBy ?? "—"}<div className="muted" style={{ fontSize: 11 }}>{when(v.decidedAt)}</div></td>
                  <td>{[v.changeReason, v.comment].filter(Boolean).join(" · ") || "—"}</td>
                  <td>
                    {isViewing ? (
                      <span className="muted">En pantalla</span>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => props.onView(v.id === props.currentId ? null : v.id)}>
                        {v.id === props.currentId ? "Volver a la actual" : "Ver"}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Horario de la tienda en una fecha de la semana: «07:00–22:00» o «Cerrada». */
function dayHoursText(view: PlanView, index: number) {
  const day = view.days?.[index];
  if (!day) return `${view.opensHm}–${view.closesHm}`;
  return day.closed ? "Cerrada" : `${day.opensHm}–${day.closesHm}`;
}

/**
 * Horario de la tienda en Turnos: solo consulta; se cambia en Operación · Tiendas (documento de Turnos, 7-dic-2026).
 * Muestra la vigencia del horario aplicado a la semana.
 */
function SiteHours(props: { view: PlanView; canEdit: boolean }) {
  const { view } = props;
  const sources = [...new Set((view.days ?? []).map((d) => d.effectiveFrom))];
  const from = sources.filter(Boolean).sort().join(" y ");
  return (
    <p className="muted" style={{ fontSize: 12.5 }}>
      Horario de la tienda: {view.hoursConfirmed ? (from ? `por día, vigente desde ${from}` : "el mismo todos los días") : "sin definir"}.
      {props.canEdit && (
        <>
          {" "}
          <a className="warn-link" href={`/structure?hours=${encodeURIComponent(view.site.id)}#horarios`}>
            Cambiarlo en Operación · Tiendas
          </a>
        </>
      )}
    </p>
  );
}

function PlannerPage() {
  const search = useSearchParams();
  const router = useRouter();
  const perms = usePermissions();
  const [week, setWeek] = useState(() => mondayOf(search.get("week") || thisMonday()));
  const [siteId, setSiteId] = useState(search.get("site") || "");
  const [mode, setMode] = useState<"tienda" | "regional">(search.get("mode") === "regional" ? "regional" : "tienda");
  const [sites, setSites] = useState<Site[]>([]);
  const [view, setView] = useState<PlanView | null>(null);
  const [regionViews, setRegionViews] = useState<PlanView[]>([]);
  const [dirty, setDirty] = useState<Map<string, CellInput>>(new Map());
  const [selected, setSelected] = useState<{ employee: PlannerEmployee; date: string } | null>(null);
  const [form, setForm] = useState({ kind: "turno" as CellKind | "vacia", start: "07:00", end: "15:00", lunch: "30", note: "", days: [] as string[] });
  // Versión anterior abierta desde el historial (solo consulta) y la actual para comparar.
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [oldView, setOldView] = useState<PlanView | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void stores
      .region(week)
      .then((r) => {
        const list = r.zones.flatMap((z) => z.cities.flatMap((c) => c.sites.map((s) => s.site)));
        setSites(list);
        setSiteId((current) => current || list[0]?.id || "");
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Inicie sesión para planificar"));
  }, [week]);

  const load = useCallback(async () => {
    setError(null);
    try {
      if (mode === "regional") {
        setRegionViews((await stores.regionPlans(week)).plans);
      } else if (siteId) {
        setView(await stores.plan(siteId, week));
      }
      setDirty(new Map());
      setSelected(null);
      setViewingId(null);
      setOldView(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cargar el cronograma");
    }
  }, [mode, siteId, week]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga remota; el setState ocurre tras await
    void load();
    const qs = new URLSearchParams({ week, ...(siteId ? { site: siteId } : {}), ...(mode === "regional" ? { mode } : {}) });
    router.replace(`/planner?${qs.toString()}`);
  }, [load, week, siteId, mode, router]);

  const savedCells = useMemo(() => {
    const map = new Map<string, PlanCell | null>();
    for (const c of view?.cells ?? []) map.set(key(c.employeeId, c.date), c);
    return map;
  }, [view]);

  const oldCells = useMemo(() => {
    const map = new Map<string, PlanCell | null>();
    for (const c of oldView?.cells ?? []) map.set(key(c.employeeId, c.date), c);
    return map;
  }, [oldView]);

  /** Celdas de la versión anterior que difieren de la actual. */
  const changed = useMemo(() => {
    const out = new Set<string>();
    if (!oldView) return out;
    const keys = new Set([...savedCells.keys(), ...oldCells.keys()]);
    for (const k of keys) if (cellText(savedCells.get(k) ?? null) !== cellText(oldCells.get(k) ?? null)) out.add(k);
    return out;
  }, [oldView, savedCells, oldCells]);

  async function viewVersion(id: string | null) {
    setSelected(null);
    if (!id || !view) {
      setViewingId(null);
      setOldView(null);
      return;
    }
    try {
      setOldView(await stores.plan(view.site.id, week, id));
      setViewingId(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo abrir la versión");
    }
  }

  const mergedCells = useMemo(() => {
    const map = new Map(savedCells);
    for (const [k, c] of dirty) map.set(k, c.kind ? (c as PlanCell) : null);
    return map;
  }, [savedCells, dirty]);

  const liveTotals = useMemo(
    () => totalsByEmployee([...mergedCells.values()].filter((c): c is PlanCell => Boolean(c))),
    [mergedCells],
  );

  const plan = view?.plan ?? null;
  // Semana con malla ya aprobada = cerrada: la cambia, envía y aprueba solo RR. HH. (plan.amend).
  const closed = Boolean(view?.versions.some((v) => v.id !== plan?.id && (v.status === "aprobado" || v.status === "sustituido")));
  const canEdit = perms.can("plan.amend") || (!closed && perms.can("plan.edit"));
  const editable = Boolean(plan && (plan.status === "borrador" || plan.status === "devuelto") && canEdit && !oldView);
  // Gerencia y coordinación: los programa el gerente de zona (y RR. HH. o superadmin); el gerente de tienda solo consulta.
  const leadsEditable = editable && perms.role !== "site_manager";
  const leads = view?.employees.filter((e) => e.isLead) ?? [];
  const team = view?.employees.filter((e) => !e.isLead) ?? [];
  const coverageByDay = useMemo(() => {
    if (!view || !(view.plan || view.approved)) return null;
    const map = new Map<string, CoverageGap[]>();
    for (const g of view.coverage) map.set(g.date, [...(map.get(g.date) ?? []), g]);
    return map;
  }, [view]);

  function pick(employee: PlannerEmployee, date: string) {
    if (employee.isLead && perms.role === "site_manager") {
      setError(null);
      setStatus(`${employee.name}: los turnos de gerentes y coordinadores los programa el gerente de zona.`);
      return;
    }
    const current = mergedCells.get(key(employee.id, date));
    setSelected({ employee, date });
    setForm({
      kind: current?.kind ?? "turno",
      start: current?.startHm ?? "07:00",
      end: current?.endHm ?? "15:00",
      lunch: String(current?.lunchMin ?? 30),
      note: current?.note ?? "",
      days: [date],
    });
  }

  function applyCell() {
    if (!selected || !view) return;
    const dates = (form.days.length ? form.days : [selected.date]).filter(
      (d) => !selected.employee.guestFrom || selected.employee.guestFrom.dates.includes(d),
    );
    const next = new Map(dirty);
    for (const date of dates) {
      next.set(key(selected.employee.id, date), {
        employeeId: selected.employee.id,
        date,
        kind: form.kind === "vacia" ? null : form.kind,
        startHm: form.kind === "turno" ? form.start : null,
        endHm: form.kind === "turno" ? form.end : null,
        lunchMin: form.kind === "turno" ? Number(form.lunch) || 0 : null,
        note: form.note || null,
      });
    }
    setDirty(next);
    setSelected(null);
    setStatus(`${selected.employee.name}: ${dates.length} día(s) modificados; pulse Guardar para conservarlos.`);
  }

  async function run(label: string, fn: () => Promise<PlanView>) {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const next = await fn();
      setView(next);
      setDirty(new Map());
      setSelected(null);
      setComment("");
      setStatus(label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Operación rechazada");
    } finally {
      setBusy(false);
    }
  }

  const siteName = view?.site.name ?? sites.find((s) => s.id === siteId)?.name ?? "";
  const weekLabel = `${shortDate(week)} – ${shortDate(addDays(week, 6))}`;

  const editor =
    selected && view ? (
      <div className="plan-editor">
        <div className="plan-editor-head">
          <strong>
            {selected.employee.name} · {shortDate(selected.date)}
          </strong>
          <button type="button" className="link-button" onClick={() => setSelected(null)}>
            Cerrar
          </button>
        </div>
        <div className="toolbar" style={{ padding: 0, border: 0 }}>
          <label>
            Tipo de día
            <select className="native-select" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as CellKind | "vacia" })}>
              <option value="turno">Turno</option>
              <option value="descanso">Descanso</option>
              <option value="novedad">Novedad</option>
              <option value="vacia">Vaciar</option>
            </select>
          </label>
          {form.kind === "turno" && (
            <>
              <label>
                Entrada
                <Input type="time" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} />
              </label>
              <label>
                Salida
                <Input type="time" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} />
              </label>
              <label>
                Almuerzo (min)
                <Input type="number" min={0} max={180} value={form.lunch} onChange={(e) => setForm({ ...form, lunch: e.target.value })} />
              </label>
            </>
          )}
          <label style={{ minWidth: 200 }}>
            Nota
            <Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>
        </div>
        <div className="plan-editor-days">
          <span className="muted" style={{ fontSize: 12 }}>Aplicar a:</span>
          {view.dates.map((d, i) => {
            const blocked = Boolean(selected.employee.guestFrom && !selected.employee.guestFrom.dates.includes(d));
            const on = form.days.includes(d);
            return (
              <label key={d} className={`day-toggle ${on ? "on" : ""}`}>
                <input
                  type="checkbox"
                  disabled={blocked}
                  checked={on}
                  onChange={(e) => setForm({ ...form, days: e.target.checked ? [...form.days, d] : form.days.filter((x) => x !== d) })}
                />
                {DAY_LABEL[i]} {d.slice(8)}
              </label>
            );
          })}
          <button type="button" className="link-button" onClick={() => setForm({ ...form, days: view.dates.slice(0, 6) })}>
            Lunes a sábado
          </button>
          <Button className="shade" disabled={form.days.length === 0} onClick={applyCell}>
            Aplicar
          </Button>
        </div>
      </div>
    ) : null;

  return (
    <AppShell
      title="Turnos"
      meta="Asigna turnos por día de la semana revisando el horario de apertura y cierre de la tienda en cada jornada."
      chips={<span className="tag-chip" style={{ marginLeft: 0 }}>Asistente y calendario</span>}
      actions={
        <div className="segmented" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "tienda"} onClick={() => setMode("tienda")}>
            Tienda
          </button>
          <button type="button" role="tab" aria-selected={mode === "regional"} onClick={() => setMode("regional")}>
            Todas mis tiendas
          </button>
        </div>
      }
    >
      <div className="filter-bar">
        <div className="week-nav">
          <Button variant="outline" size="sm" onClick={() => setWeek(addDays(week, -7))} aria-label="Semana anterior">
            ‹
          </Button>
          <strong>{weekLabel}</strong>
          <Button variant="outline" size="sm" onClick={() => setWeek(addDays(week, 7))} aria-label="Semana siguiente">
            ›
          </Button>
          <Input
            type="date"
            aria-label="Ir a la semana de"
            title="Ir a la semana de esta fecha"
            style={{ width: 150 }}
            value={week}
            onChange={(e) => e.target.value && setWeek(mondayOf(e.target.value))}
          />
        </div>
        {mode === "tienda" && (
          <label>
            Tienda
            <select className="native-select" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.city} · {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {mode === "tienda" && plan && (
          <span className={`pill ${STATUS_TONE[plan.status] ?? ""}`}>
            v{plan.version} · {PLAN_STATUS[plan.status] ?? plan.status}
          </span>
        )}
        {mode === "tienda" && view && !plan && <span className="pill">Sin malla esta semana</span>}
        {mode === "tienda" && view?.approved && view.approved.id !== plan?.id && (
          <span className="pill ok">Vigente: v{view.approved.version}</span>
        )}
      </div>
      {/* En la vista de tienda los mensajes van junto a los botones de la malla (abajo). */}
      {mode !== "tienda" && error && <p className="err-text" style={{ padding: "12px 22px" }}>{error}</p>}
      {mode !== "tienda" && status && <p className="ok-text" style={{ padding: "12px 22px" }}>{status}</p>}

      {mode === "regional" && (
        <div>
          {regionViews.map((v) => (
            <div key={v.site.id} className="section">
              <h3 style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="shade"
                  style={{ background: "none", border: 0, padding: 0, font: "inherit", cursor: "pointer", textDecoration: "underline" }}
                  onClick={() => {
                    setSiteId(v.site.id);
                    setMode("tienda");
                  }}
                >
                  {v.site.city} · {v.site.name}
                </button>
                {v.plan ? (
                  <span className={`pill ${STATUS_TONE[v.plan.status] ?? ""}`}>
                    v{v.plan.version} · {v.plan.status}
                  </span>
                ) : (
                  <span className="pill">sin cronograma</span>
                )}
                {v.coverage.length > 0 && <span className="pill bad">{v.coverage.length} franjas sin responsable</span>}
              </h3>
              <PlanGrid
                view={v}
                cells={new Map(v.cells.map((c) => [key(c.employeeId, c.date), c]))}
                totals={v.totals}
                editable={false}
              />
            </div>
          ))}
          {regionViews.length === 0 && <p className="empty">Sin tiendas en su alcance.</p>}
        </div>
      )}

      {mode === "tienda" && view && (
        <div>
          <div className="section" style={{ display: "grid", gap: 12 }}>
            {!plan && (
              <div className="notice">
                Todavía no hay malla para {siteName} en la semana del {shortDate(week)}.{" "}
                {(perms.can("plan.edit") || perms.can("plan.amend")) && (
                  <Button className="shade" disabled={busy} onClick={() => void run("Borrador creado.", () => stores.openPlan(view.site.id, week))}>
                    Crear malla
                  </Button>
                )}
              </div>
            )}
            {plan?.status === "devuelto" && plan.comment && (
              <div className="notice bad">
                Devuelto por {plan.decidedBy}: {plan.comment}
              </div>
            )}
            {plan && (plan.status === "aprobado" || plan.status === "sustituido") && !perms.can("plan.amend") && (
              <div className="notice warn">
                <strong>Semana aprobada y cerrada.</strong> No se puede crear una nueva versión desde aquí: si hay que cambiar algo, pídaselo a RR. HH.
              </div>
            )}
            {plan?.changeReason && <div className="notice">Versión {plan.version} · motivo del cambio: {plan.changeReason}</div>}
            <Findings view={view} />
            <SiteHours view={view} canEdit={perms.can("access.manage")} />
          </div>

          {oldView?.plan && (
            <div className="section" style={{ paddingBottom: 0 }}>
              <div className="notice warn" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <span>
                  Está viendo la <strong>versión {oldView.plan.version}</strong> ({PLAN_STATUS[oldView.plan.status] ?? oldView.plan.status}), solo
                  consulta. Las celdas resaltadas son distintas en la versión actual.
                </span>
                <Button variant="outline" size="sm" onClick={() => void viewVersion(null)}>
                  Volver a la actual
                </Button>
              </div>
            </div>
          )}

          {leads.length > 0 && (
            <div className="section">
              <h3>Gerencia y coordinación</h3>
              <p className="muted" style={{ fontSize: 12, margin: "2px 0 10px" }}>
                Horario de gerentes y coordinadores de turno, con la cobertura de cada día.{" "}
                {perms.role === "site_manager" ? "Los programa el gerente de zona: aquí se ven en consulta." : "Los programa el gerente de zona."}
              </p>
              <PlanGrid
                view={view}
                employees={leads}
                cells={oldView ? oldCells : mergedCells}
                totals={oldView ? oldView.totals : liveTotals}
                editable={leadsEditable}
                selected={selected ? key(selected.employee.id, selected.date) : null}
                dirty={new Set(dirty.keys())}
                changed={changed}
                onPick={pick}
                editorFor={selected?.employee.isLead ? selected.employee.id : null}
                editor={editor}
                coverage={oldView ? null : coverageByDay}
              />
            </div>
          )}

          <div className="section">
            <h3>{leads.length > 0 ? "Equipo" : "Programación de la semana"}</h3>
            <PlanGrid
              view={view}
              employees={team}
              cells={oldView ? oldCells : mergedCells}
              totals={oldView ? oldView.totals : liveTotals}
              editable={editable}
              selected={selected ? key(selected.employee.id, selected.date) : null}
              dirty={new Set(dirty.keys())}
              changed={changed}
              onPick={pick}
              editorFor={selected && !selected.employee.isLead ? selected.employee.id : null}
              editor={editor}
              emptyText={leads.length > 0 ? "Sin más personas en esta tienda." : undefined}
            />
            {dirty.size > 0 && <p className="muted" style={{ marginTop: 8 }}>Totales y cobertura provisionales: se recalculan al guardar.</p>}
          </div>

          {plan && !oldView && (
            <div className="section" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {editable && (
                <Button
                  className="shade"
                  disabled={busy || dirty.size === 0}
                  onClick={() => void run("Cambios guardados.", () => stores.saveCells(plan.id, [...dirty.values()]))}
                >
                  Guardar ({dirty.size})
                </Button>
              )}
              {editable && closed && perms.can("plan.amend") && (
                <Button
                  className="shade"
                  disabled={busy || dirty.size > 0}
                  title={dirty.size > 0 ? "Guarde antes de aprobar" : undefined}
                  onClick={() =>
                    void run("Corrección aprobada: esta versión queda vigente.", async () => {
                      await stores.planAction(plan.id, "submit");
                      return stores.planAction(plan.id, "approve");
                    })
                  }
                >
                  Aprobar corrección
                </Button>
              )}
              {editable && !closed && (perms.can("plan.submit") || perms.can("plan.amend")) && (
                <Button
                  variant="outline"
                  className="shade"
                  disabled={busy || dirty.size > 0}
                  title={dirty.size > 0 ? "Guarde antes de enviar" : undefined}
                  onClick={() => void run("Enviado al gerente de zona.", () => stores.planAction(plan.id, "submit"))}
                >
                  Enviar al gerente de zona
                </Button>
              )}
              {plan.status === "enviado" && (closed ? perms.can("plan.amend") : perms.can("plan.decide")) && (
                <>
                  <Input
                    style={{ maxWidth: 320 }}
                    placeholder="Observaciones (obligatorias al devolver)"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                  <Button className="shade" disabled={busy} onClick={() => void run("Cronograma aprobado: es la versión vigente.", () => stores.planAction(plan.id, "approve", comment))}>
                    Aprobar
                  </Button>
                  <Button variant="outline" className="shade" disabled={busy} onClick={() => void run("Devuelto con observaciones.", () => stores.planAction(plan.id, "return", comment))}>
                    Devolver
                  </Button>
                </>
              )}
              {plan.status === "enviado" && !(closed ? perms.can("plan.amend") : perms.can("plan.decide")) && (
                <span className="muted">{closed ? "En revisión de RR. HH." : "En revisión del gerente de zona."}</span>
              )}
              {plan.status === "enviado" && (perms.can("plan.submit") || perms.can("plan.amend")) && (
                <Button
                  variant="outline"
                  className="shade"
                  disabled={busy}
                  title="Vuelve a borrador para corregirla; se avisa al gerente de zona"
                  onClick={() => void run("Malla retirada: volvió a borrador. Corríjala y envíela de nuevo.", () => stores.planAction(plan.id, "withdraw"))}
                >
                  Retirar envío para corregir
                </Button>
              )}

              {(plan.status === "aprobado" || plan.status === "sustituido") && perms.can("plan.amend") && (
                <>
                  <Input
                    style={{ maxWidth: 320 }}
                    placeholder="Justificación del cambio"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                  <Button
                    variant="outline"
                    className="shade"
                    disabled={busy}
                    onClick={() => void run("Nueva versión en borrador; la aprobada sigue vigente.", () => stores.openPlan(view.site.id, week, comment))}
                  >
                    Nueva versión
                  </Button>
                </>
              )}
            </div>
          )}
          {(error || status) && (
            <div style={{ padding: "0 22px 14px" }}>
              {error && <p className="err-text" role="alert">{error}</p>}
              {status && <p className="ok-text">{status}</p>}
            </div>
          )}
          <History versions={view.versions} viewing={viewingId} currentId={plan?.id ?? null} onView={(id) => void viewVersion(id)} />
        </div>
      )}
    </AppShell>
  );
}

export default function Planner() {
  return (
    <Suspense fallback={<p className="empty">Cargando planificador…</p>}>
      <PlannerPage />
    </Suspense>
  );
}
