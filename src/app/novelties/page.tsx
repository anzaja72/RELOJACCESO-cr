"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, Clock3, Plus } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, stores } from "@/lib/api-client";
import { fmtHours } from "@/lib/planning";
import { NOVELTY_LABEL } from "@/lib/novelty-labels";
import type { Novelty } from "@/lib/stores";
import type { Employee, Site } from "@/lib/types";
import { usePermissions } from "@/lib/use-permissions";
import { LOCALE, TIMEZONE } from "@/lib/config";

const TABS = [
  { id: "pendiente", label: "Pendientes", qs: { status: "pendiente" } },
  { id: "urgente", label: "Urgentes", qs: { kind: "urgente" } },
  { id: "exceso", label: "Horas adicionales", qs: { kind: "exceso" } },
  { id: "programada", label: "Programadas", qs: { kind: "programada" } },
  { id: "aprobada", label: "Aprobadas", qs: { status: "aprobada" } },
  { id: "rechazada", label: "Rechazadas", qs: { status: "rechazada" } },
  { id: "todas", label: "Todas", qs: {} },
] as const;

const LABEL = NOVELTY_LABEL;
/** Fecha y hora de Colombia (las marcas de tiempo se guardan en UTC). */
const bogota = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(LOCALE, { timeZone: TIMEZONE, dateStyle: "short", timeStyle: "short" }) : "";
/** Día AAAA-MM-DD en Colombia. */
const bogotaDay = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: TIMEZONE }) : "");

const STATUS_TONE: Record<string, string> = { pendiente: "bad", aprobada: "ok", rechazada: "", registrada: "" };

function NoveltiesPage() {
  const search = useSearchParams();
  const perms = usePermissions();
  const initialTab =
    TABS.find((t) => t.id === search.get("kind"))?.id ?? TABS.find((t) => t.id === search.get("status"))?.id ?? "pendiente";
  const [tab, setTab] = useState<string>(initialTab);
  const [rows, setRows] = useState<Novelty[]>([]);
  const [types, setTypes] = useState<{ programada: string[]; urgente: string[] }>({ programada: [], urgente: [] });
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteFilter, setSiteFilter] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("");
  // Filtros nuevos (observaciones de Lauren, 7-dic-2026): texto, tipo y rango de fechas.
  const [text, setText] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [fromFilter, setFromFilter] = useState("");
  const [toFilter, setToFilter] = useState("");
  const [selected, setSelected] = useState<Novelty | null>(null);
  const [comment, setComment] = useState("");
  const [form, setForm] = useState({ kind: "programada", type: "vacaciones", employeeId: "", startDate: "", endDate: "", note: "", evidence: "" });
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [all, setAll] = useState<Novelty[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);

  const load = useCallback(async () => {
    const def = TABS.find((t) => t.id === tab) ?? TABS[0];
    const filters = {
      ...(siteFilter ? { site: siteFilter } : {}),
      ...(employeeFilter ? { employee: employeeFilter } : {}),
      ...(fromFilter ? { from: fromFilter } : {}),
      ...(toFilter ? { to: toFilter } : {}),
    };
    const qs = new URLSearchParams({ ...def.qs, ...filters });
    try {
      const scope = new URLSearchParams(filters);
      const [res, everything] = await Promise.all([stores.novelties(qs.toString()), stores.novelties(scope.toString())]);
      setRows(res.novelties);
      setAll(everything.novelties);
      setTypes(res.types);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Inicie sesión para ver novedades");
    }
  }, [tab, siteFilter, employeeFilter, fromFilter, toFilter]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga remota; el setState ocurre tras await
    void load();
  }, [load]);

  useEffect(() => {
    void Promise.all([api.people(false), stores.region(new Date().toLocaleDateString("en-CA", { timeZone: TIMEZONE }))])
      .then(([people, region]) => {
        setEmployees(people.employees);
        setSites(region.zones.flatMap((z) => z.cities.flatMap((c) => c.sites.map((s) => s.site))));
      })
      .catch(() => undefined);
  }, []);

  const names = useMemo(() => new Map(sites.map((s) => [s.id, `${s.city} · ${s.name}`])), [sites]);
  const people = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  // Colaborador depende de la tienda: con una tienda elegida solo se ofrecen sus personas.
  const employeeOptions = siteFilter ? employees.filter((e) => e.siteId === siteFilter) : employees;
  const typeOptionsAll = useMemo(() => [...new Set(all.map((n) => n.type))].sort((a, b) => (LABEL[a] ?? a).localeCompare(LABEL[b] ?? b)), [all]);
  const needle = text.trim().toLowerCase();
  const shown = rows.filter((n) => {
    if (typeFilter && n.type !== typeFilter) return false;
    if (!needle) return true;
    const e = people.get(n.employeeId);
    return `${n.employeeName ?? ""} ${e?.code ?? ""} ${e?.documentId ?? ""} ${LABEL[n.type] ?? n.type} ${n.note ?? ""}`.toLowerCase().includes(needle);
  });
  const filtered = Boolean(siteFilter || employeeFilter || text || typeFilter || fromFilter || toFilter);
  function clearFilters() {
    setSiteFilter("");
    setEmployeeFilter("");
    setText("");
    setTypeFilter("");
    setFromFilter("");
    setToFilter("");
  }

  async function decide(decision: "aprobada" | "rechazada", target: Novelty | null = selected) {
    if (!target) return;
    try {
      // El comentario escrito es de la novedad abierta: al aprobar otra desde su fila no se arrastra.
      const res = await stores.decideNovelty(target.id, decision, target.id === selected?.id ? comment : "");
      // Se queda abierta la novedad decidida: así se ve cómo quedó (estado, quién y cuándo).
      setSelected(res.novelty);
      setDetailOpen(true);
      setComment("");
      setStatus(
        decision === "aprobada"
          ? "Novedad aprobada. Queda en la pestaña Aprobadas; el registro original se conserva."
          : "Novedad rechazada con su comentario. Queda en la pestaña Rechazadas.",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo decidir");
    }
  }

  async function create() {
    try {
      await stores.createNovelty({ ...form, endDate: form.endDate || form.startDate });
      setStatus(
        form.kind === "urgente"
          ? "Novedad urgente registrada: queda pendiente del gerente de zona."
          : "Novedad programada registrada: queda en Pendientes para aprobación y ya se ve en el cronograma.",
      );
      setForm({ ...form, note: "", evidence: "" });
      setFormOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo registrar");
    }
  }

  const typeOptions = form.kind === "urgente" ? types.urgente : types.programada;

  const today = new Date().toLocaleDateString("en-CA", { timeZone: TIMEZONE });
  const kpi = {
    pending: all.filter((n) => n.status === "pendiente").length,
    urgent: all.filter((n) => n.kind === "urgente" && n.status === "pendiente").length,
    approvedToday: all.filter((n) => n.status === "aprobada" && bogotaDay(n.decidedAt) === today).length,
  };
  // RR. HH. y superadmin ven la bandeja como tabla (diseño «Admin y RRHH»); el resto, cola + detalle («Zona, tienda y turno»).
  const tableMode = ["hr", "superadmin"].includes(perms.role ?? "");
  const canDecide = (n: Novelty) =>
    n.status === "pendiente" && (perms.can("novelty.decide") || (n.type === "entrada_fuera_de_turno" && ["hr", "site_manager"].includes(perms.role ?? "")));
  const period = (n: Novelty) => (n.startDate === n.endDate ? n.startDate : `${n.startDate} → ${n.endDate}`);
  const detail = selected ? (
            <>
              <h2>{LABEL[selected.type] ?? selected.type}</h2>
              <dl className="kv">
                <div><dt>Empleado</dt><dd>{selected.employeeName}</dd></div>
                <div><dt>Tienda</dt><dd>{names.get(selected.siteId ?? "") ?? selected.siteId}</dd></div>
                <div><dt>Periodo</dt><dd>{selected.startDate} → {selected.endDate}</dd></div>
                {selected.minutes != null && <div><dt>Horas excedentes</dt><dd>{fmtHours(selected.minutes)}</dd></div>}
                <div><dt>Causa / observación</dt><dd>{selected.note ?? "—"}</dd></div>
                <div><dt>Evidencia</dt><dd>{selected.evidence ?? "—"}</dd></div>
                <div><dt>Registró</dt><dd>{selected.createdBy} · {bogota(selected.createdAt)}</dd></div>
                <div><dt>Estado</dt><dd>{selected.status}</dd></div>
                {selected.decidedBy && (
                  <div><dt>Decisión</dt><dd>{selected.decidedBy} · {bogota(selected.decidedAt)} · {selected.decisionComment ?? ""}</dd></div>
                )}
              </dl>
              {selected.status !== "pendiente" && selected.decidedBy && (
                <p className={`notice ${selected.status === "aprobada" ? "ok" : ""}`}>
                  {selected.status === "aprobada" ? "Aprobada" : "Rechazada"} por {selected.decidedBy} el {bogota(selected.decidedAt)}
                  {selected.decisionComment ? ` Comentario: ${selected.decisionComment}` : ""}
                </p>
              )}
              {selected.kind === "exceso" && (
                <p className="notice warn">La aprobación autoriza el tratamiento operativo; no liquida horas extra ni compensa días automáticamente.</p>
              )}
              {selected.status === "pendiente" &&
                (perms.can("novelty.decide") ||
                  (selected.type === "entrada_fuera_de_turno" && ["hr", "site_manager"].includes(perms.role ?? ""))) && (
                <div className="form" style={{ marginTop: 12 }}>
                  <Input placeholder="Comentario (obligatorio al rechazar)" value={comment} onChange={(e) => setComment(e.target.value)} />
                  <div className="flex gap-2">
                    <Button className="shade" onClick={() => void decide("aprobada")}>Aprobar</Button>
                    <Button variant="outline" className="shade" onClick={() => void decide("rechazada")}>Rechazar</Button>
                  </div>
                </div>
              )}
              {error && <p className="err-text" role="alert">{error}</p>}
              {status && <p className="ok-text">{status}</p>}

            </>
  ) : null;

  return (
    <AppShell
      title="Novedades"
      meta="Incapacidades, permisos, ausencias justificadas y horas adicionales con aprobación y trazabilidad."
      chips={<span className="count-chip"><i />{kpi.pending} pendientes</span>}
      actions={
        perms.can("novelty.create") ? (
          <Button onClick={() => { setSelected(null); setFormOpen(true); }}>
            <Plus className="size-4" /> Reportar novedad
          </Button>
        ) : null
      }
    >
      <div className="kpi-row">
        <div className={`kpi ${kpi.pending ? "alert" : ""}`}>
          <div><small>Pendientes por aprobar</small><strong>{kpi.pending}</strong><em>en su alcance</em></div>
          <span className="kpi-icon"><Clock3 className="size-5" /></span>
        </div>
        <div className="kpi">
          <div><small>Novedades urgentes</small><strong>{kpi.urgent}</strong><em>pendientes del gerente de zona</em></div>
          <span className="kpi-icon"><AlertTriangle className="size-5" /></span>
        </div>
        <div className="kpi">
          <div><small>Aprobadas hoy</small><strong>{kpi.approvedToday}</strong><em>con su comentario y responsable</em></div>
          <span className="kpi-icon"><CheckCircle2 className="size-5" /></span>
        </div>
      </div>
      <div className="filter-bar">
        <div className="segmented" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <label>
          Tienda
          <select className="native-select" value={siteFilter} onChange={(e) => { setSiteFilter(e.target.value); setEmployeeFilter(""); }}>
            <option value="">Todas las tiendas</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.city} · {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Colaborador
          <select className="native-select" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)}>
            <option value="">Todos los colaboradores</option>
            {employeeOptions.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tipo
          <select className="native-select" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="">Todos los tipos</option>
            {typeOptionsAll.map((t) => (
              <option key={t} value={t}>
                {LABEL[t] ?? t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Desde
          <Input type="date" value={fromFilter} onChange={(e) => setFromFilter(e.target.value)} />
        </label>
        <label>
          Hasta
          <Input type="date" value={toFilter} onChange={(e) => setToFilter(e.target.value)} />
        </label>
        <label className="grow">
          Buscar
          <Input placeholder="Nombre, código, cédula, tipo u observación" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="flex gap-2" style={{ alignItems: "center" }}>
          <span className="muted" style={{ fontSize: 12 }}>{shown.length} {shown.length === 1 ? "novedad" : "novedades"}</span>
          {filtered && <Button variant="outline" size="sm" onClick={clearFilters}>Limpiar</Button>}
        </div>
      </div>
      {!formOpen && !detailOpen && (error || status) && (
        <p className={error ? "err-text" : "ok-text"} style={{ padding: "0 26px 10px" }}>{error ?? status}</p>
      )}

      {tableMode ? (
        <div className="section" style={{ paddingTop: 0 }}>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Colaborador</th>
                  <th>Tienda</th>
                  <th>Tipo de novedad</th>
                  <th>Fechas</th>
                  <th>Soporte</th>
                  <th>Estado</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((n) => (
                  <tr key={n.id} className="clickable" onClick={() => { setSelected(n); setDetailOpen(true); }}>
                    <td><strong>{n.employeeName ?? n.employeeId}</strong></td>
                    <td>{names.get(n.siteId ?? "") ?? n.siteId}</td>
                    <td>
                      {LABEL[n.type] ?? n.type}
                      {n.minutes != null && <span className="pill warn" style={{ marginLeft: 6 }}>+{fmtHours(n.minutes)} h</span>}
                    </td>
                    <td className="mono">{period(n)}</td>
                    <td className="code-red">{n.evidence ?? "—"}</td>
                    <td>
                      <span className={`pill ${STATUS_TONE[n.status] ?? ""}`}>{n.status}</span>
                      {n.kind === "urgente" && <span className="pill bad" style={{ marginLeft: 6 }}>urgente</span>}
                    </td>
                    <td>
                      <div className="flex gap-2">
                        {canDecide(n) && (
                          <Button size="sm" onClick={(e) => { e.stopPropagation(); void decide("aprobada", n); }}>
                            Aprobar
                          </Button>
                        )}
                        <Button variant="outline" size="sm" onClick={(e) => { e.stopPropagation(); setSelected(n); setDetailOpen(true); }}>
                          {canDecide(n) ? "Revisar o rechazar" : "Ver"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr><td colSpan={7} className="muted">Sin novedades en este filtro.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="split queue-split">
          <div className="split-list">
            {shown.map((n) => (
              <button key={n.id} type="button" className={`row shade ${selected?.id === n.id ? "active" : ""}`} onClick={() => setSelected(n)}>
                <strong>{n.employeeName ?? n.employeeId}</strong>
                <span>
                  {LABEL[n.type] ?? n.type} · {period(n)}
                </span>
                <div className="tags">
                  <span className={`pill ${STATUS_TONE[n.status] ?? ""}`}>{n.status}</span>
                  {n.kind === "urgente" && <span className="pill bad">urgente</span>}
                  {canDecide(n) && <span className="pill ok">Aprobar o rechazar →</span>}
                  {n.minutes != null && <span className="pill warn">+{fmtHours(n.minutes)} h</span>}
                  <span className="pill">{names.get(n.siteId ?? "") ?? n.siteId}</span>
                </div>
              </button>
            ))}
            {shown.length === 0 && <p className="empty">Sin novedades en este filtro.</p>}
          </div>
          <div className="detail queue-detail">
            {detail ?? <p className="muted">Seleccione una novedad de la cola para revisarla.</p>}
          </div>
        </div>
      )}

      {tableMode && detailOpen && detail && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Detalle de la novedad" onClick={() => setDetailOpen(false)}>
          <div className="detail editor-card" onClick={(e) => e.stopPropagation()}>
            <div className="editor-head">
              <span />
              <Button variant="outline" onClick={() => setDetailOpen(false)}>Cerrar</Button>
            </div>
            {detail}
          </div>
        </div>
      )}

      {formOpen && perms.can("novelty.create") && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Reportar novedad" onClick={() => setFormOpen(false)}>
          <div className="detail editor-card" onClick={(e) => e.stopPropagation()}>
            <div className="editor-head">
              <span />
              <Button variant="outline" onClick={() => setFormOpen(false)}>Cerrar</Button>
            </div>
            <>
              <h2>Reportar novedad</h2>
              <div className="form" style={{ marginTop: 12 }}>
                <label className="field"><span>Clase</span>
                <select className="native-select" value={form.kind} onChange={(e) => {
                  const kind = e.target.value;
                  setForm({ ...form, kind, type: kind === "urgente" ? types.urgente[0] ?? "" : types.programada[0] ?? "" });
                }}>
                  <option value="programada">Programada (vacaciones, incapacidad…)</option>
                  <option value="urgente">Urgente (requiere aprobación del gerente de zona)</option>
                </select>
                </label>
                <label className="field"><span>Tipo</span>
                <select className="native-select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                  {typeOptions.map((t) => (
                    <option key={t} value={t}>{LABEL[t] ?? t}</option>
                  ))}
                </select>
                </label>
                <label className="field"><span>Persona</span>
                <select className="native-select" value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })}>
                  <option value="">Elegir…</option>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>{e.name} · {e.code}</option>
                  ))}
                </select>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="field"><span>Desde</span>
                    <Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
                  </label>
                  <label className="field"><span>Hasta (si es un solo día, déjelo vacío)</span>
                    <Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
                  </label>
                </div>
                <label className="field"><span>{form.kind === "urgente" ? "Causa (obligatoria)" : "Observación"}</span>
                  <Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
                </label>
                <label className="field"><span>Evidencia (número de incapacidad u otra referencia; sin datos médicos)</span>
                  <Input value={form.evidence} onChange={(e) => setForm({ ...form, evidence: e.target.value })} />
                </label>
                <Button className="shade" disabled={!form.employeeId || !form.startDate} onClick={() => void create()}>
                  Registrar
                </Button>
                {error && !selected && <p className="err-text" role="alert">{error}</p>}
                {status && !selected && <p className="ok-text">{status}</p>}
                {(!form.employeeId || !form.startDate) && (
                  <p className="muted" style={{ fontSize: 12.5 }}>
                    Falta: {[!form.employeeId && "la persona", !form.startDate && "la fecha de inicio"].filter(Boolean).join(" y ")}.
                  </p>
                )}
              </div>
            </>
          </div>
        </div>
      )}
    </AppShell>
  );
}

export default function Novelties() {
  return (
    <Suspense fallback={<p className="empty">Cargando novedades…</p>}>
      <NoveltiesPage />
    </Suspense>
  );
}
