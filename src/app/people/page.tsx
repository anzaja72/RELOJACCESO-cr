"use client";

import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Download, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, downloadDossier, stores, type HrFields } from "@/lib/api-client";
import { localDay } from "@/lib/config";
import type { EmployeeType } from "@/lib/stores";
import type { Employee, Site } from "@/lib/types";
import { usePermissions } from "@/lib/use-permissions";

/** Datos de contacto y de nómina de la ficha, en el orden del maestro de empleados. */
const NO_CONTACT = { modality: "", costCenter: "", gender: "", phone: "", email: "", contactCity: "", contractNumber: "" };
const MODALITIES = ["Tiempo completo", "Medio tiempo", "Aprendiz SENA", "Practicante"];

export default function PeoplePage() {
  const [sites, setSites] = useState<Site[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  // Filtros del listado (diseño «Colaboradores», dic-2026): región, ciudad y tienda; vacío = todas.
  const [siteId, setSiteId] = useState("");
  const [zones, setZones] = useState<Array<{ id: string; name: string }>>([]);
  const [zoneFilter, setZoneFilter] = useState("");
  const [cityFilter, setCityFilter] = useState("");
  const [page, setPage] = useState(0);
  const [step, setStep] = useState(1);
  const [selected, setSelected] = useState<Employee | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [role, setRole] = useState("Colaborador");
  const [pin, setPin] = useState("");
  const [transfer, setTransfer] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const perms = usePermissions();
  const hrEdit = perms.can("employee.hr_edit");
  // El auditor solo consulta: abre la ficha para verla, sin botón de guardar (la API igual lo rechaza).
  const readOnly = perms.role === "auditor";
  const [types, setTypes] = useState<EmployeeType[]>([]);
  /** Aviso de cédula repetida al salir del campo (antes de intentar guardar). */
  const [docClash, setDocClash] = useState<string | null>(null);
  const [hr, setHr] = useState({
    documentId: "",
    employeeTypeId: "",
    salary: "",
    employmentStatus: "activo",
    hireDate: "",
    birthDate: "",
    terminationDate: "",
    ...NO_CONTACT,
  });
  const [salaryWas, setSalaryWas] = useState("");
  const [editType, setEditType] = useState<Partial<EmployeeType> | null>(null);
  const [portalPin, setPortalPin] = useState<string | null>(null);
  const [dossierTo, setDossierTo] = useState(() => localDay());
  const [dossierFrom, setDossierFrom] = useState(() => localDay(new Date(Date.now() - 29 * 86_400_000)));

  async function reload(site?: string) {
    const [sitesRes, people, typesRes] = await Promise.all([api.sites(), api.people(true), stores.types()]);
    setSites(sitesRes.sites);
    setTypes(typesRes.types);
    void site;
    void api.mySites().then((r) => setZones(r.zones.map((z) => ({ id: z.id, name: z.name })))).catch(() => undefined);
    setEmployees(people.employees);
  }

  useEffect(() => {
    void reload().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : "Inicie sesión para gestionar personas");
    });
  }, []);

  // Filtro por estado (pedido de RR. HH., 29-nov-2026): por defecto, quienes trabajan hoy.
  const [statusFilter, setStatusFilter] = useState<"activos" | "inactivos" | "baja" | "todos">("activos");
  // La ficha se edita en una ventana: la lista queda a todo el ancho y no hay que desplazarse para editar.
  const [editorOpen, setEditorOpen] = useState(false);
  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const inSite = useMemo(
    () =>
      employees.filter((e) => {
        const s = siteById.get(e.siteId);
        if (siteId && e.siteId !== siteId) return false;
        if (zoneFilter && s?.zoneId !== zoneFilter) return false;
        if (cityFilter && s?.city !== cityFilter) return false;
        return true;
      }),
    [employees, siteId, zoneFilter, cityFilter, siteById],
  );
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return inSite.filter((e) => {
      if (statusFilter === "activos" && (e.deleted || !e.active)) return false;
      if (statusFilter === "inactivos" && (e.deleted || e.active)) return false;
      if (statusFilter === "baja" && !e.deleted) return false;
      if (!q) return true;
      return `${e.name} ${e.code} ${e.role} ${e.documentId ?? ""} ${e.costCenter ?? ""} ${e.contactCity ?? ""}`.toLowerCase().includes(q);
    });
  }, [inSite, query, statusFilter]);
  const counts = useMemo(
    () => ({
      activos: inSite.filter((e) => !e.deleted && e.active).length,
      inactivos: inSite.filter((e) => !e.deleted && !e.active).length,
      baja: inSite.filter((e) => e.deleted).length,
    }),
    [inSite],
  );

  useEffect(() => {
    if (!editorOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setEditorOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editorOpen]);

  function newPerson() {
    setDocClash(null);
    setSelected(null);
    setName("");
    setCode("");
    setRole("Colaborador");
    setPin("");
    setTransfer(siteId || sites[0]?.id || "");
    setStep(1);
    setHr({ documentId: "", employeeTypeId: "", salary: "", employmentStatus: "activo", hireDate: "", birthDate: "", terminationDate: "", ...NO_CONTACT });
    setPortalPin(null);
    setError(null);
    setStatus(null);
    setEditorOpen(true);
  }

  /** Lista visible en CSV (abre en Excel). */
  function downloadList() {
    const typeName = (id?: string | null) => types.find((t) => t.id === id)?.name ?? "";
    const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? "";
    // Mismas columnas y orden del maestro de empleados de nómina; luego, los datos propios de Reloj.
    const rows = [
      [
        "Empleado",
        "Nombre del empleado",
        "Descripcion del cargo",
        "modalidad",
        "Descripcion C.O.",
        "Descripcion ccosto",
        "Fecha ingreso",
        "Genero del empleado",
        "Celular del contacto",
        "Email del contacto",
        "Ciudad de contacto",
        "fecha de nacimiento",
        "Código en Reloj",
        "Tipo de jornada",
        "Estado",
        "Rostro enrolado",
      ],
      ...visible.map((e) => [
        e.documentId ?? "",
        e.name,
        e.role,
        e.modality ?? "",
        siteName(e.siteId),
        e.costCenter ?? "",
        e.hireDate ?? "",
        e.gender ?? "",
        e.phone ?? "",
        e.email ?? "",
        e.contactCity ?? "",
        e.birthDate ?? "",
        e.code,
        typeName(e.employeeTypeId),
        e.deleted ? "De baja" : e.active ? "Activo" : "Inactivo",
        e.enrolled ? "Sí" : "No",
      ]),
    ];
    const csv = "\ufeff" + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = href;
    a.download = `personas-${sites.find((s) => s.id === siteId)?.code ?? "todas"}.csv`;
    a.click();
    URL.revokeObjectURL(href);
  }

  async function wipeFace() {
    if (!selected) return;
    if (!window.confirm(`¿Borrar el rostro registrado de ${selected.name}?\n\nSigue activa en la nómina; solo hay que enrolarla otra vez en Enrolar.`)) return;
    try {
      await api.wipeTemplates(selected.id);
      await reload(siteId);
      setStatus("Rostro borrado. Enrólela de nuevo en Enrolar.");
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo borrar el rostro");
    }
  }

  function pick(employee: Employee) {
    setEditorOpen(true);
    setStep(1);
    setSelected(employee);
    setDocClash(null);
    setName(employee.name);
    setCode(employee.code);
    setRole(employee.role);
    setTransfer(employee.siteId);
    setPin("");
    setHr({
      documentId: employee.documentId ?? "",
      employeeTypeId: employee.employeeTypeId ?? "",
      salary: "",
      employmentStatus: employee.employmentStatus ?? "activo",
      hireDate: employee.hireDate ?? "",
      birthDate: employee.birthDate ?? "",
      terminationDate: employee.terminationDate ?? "",
      modality: employee.modality ?? "",
      costCenter: employee.costCenter ?? "",
      gender: employee.gender ?? "",
      phone: employee.phone ?? "",
      email: employee.email ?? "",
      contactCity: employee.contactCity ?? "",
      contractNumber: employee.contractNumber ?? "",
    });
    setSalaryWas("");
    setPortalPin(null);
    setStatus(null);
    setError(null);
    // El salario vive en contratos (nómina) y solo lo entregan a quien puede verlo.
    if (perms.can("employee.salary_view")) {
      void api
        .contracts(employee.id)
        .then(({ contracts }) => {
          const value = contracts[0] ? String(contracts[0].monthly_salary) : "";
          setHr((h) => ({ ...h, salary: value }));
          setSalaryWas(value);
        })
        .catch(() => undefined);
    }
  }

  /** Ficha laboral: solo RR. HH. (la API rechaza al resto). */
  function hrBody(): HrFields {
    if (!perms.can("employee.hr_edit")) return {};
    return {
      documentId: hr.documentId.trim() || null,
      employeeTypeId: hr.employeeTypeId || null,
      employmentStatus: hr.employmentStatus,
      hireDate: hr.hireDate || null,
      birthDate: hr.birthDate || null,
      terminationDate: hr.terminationDate || null,
      modality: hr.modality.trim() || null,
      costCenter: hr.costCenter.trim() || null,
      gender: hr.gender || null,
      phone: hr.phone.trim() || null,
      email: hr.email.trim() || null,
      contactCity: hr.contactCity.trim() || null,
      contractNumber: hr.contractNumber.trim() || null,
    };
  }

  async function saveSalary(employeeId: string) {
    if (!perms.can("employee.salary_view") || hr.salary === salaryWas || hr.salary === "") return;
    const type = types.find((t) => t.id === hr.employeeTypeId);
    await api.saveContract({
      employeeId,
      monthlySalary: Number(hr.salary),
      weeklyHours: type?.weeklyHours ?? type?.minWeeklyHours ?? 42,
    });
  }

  async function saveType() {
    if (!editType) return;
    setError(null);
    try {
      await stores.saveType(editType);
      setEditType(null);
      setTypes((await stores.types()).types);
      setStatus("Tipo de jornada guardado.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar el tipo");
    }
  }

  async function create() {
    setError(null);
    try {
      const { employee } = await api.createEmployee({ name, code, siteId: transfer || siteId, role, pin: pin || undefined, ...hrBody() });
      await saveSalary(employee.id);
      await reload(siteId);
      setStatus("Colaborador creado.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo crear");
    }
  }

  async function save() {
    if (!selected) return;
    setError(null);
    try {
      await api.patchEmployee(selected.id, {
        name,
        code,
        // El cargo solo lo cambia RR. HH.: se envía solo si cambió (antes iba siempre y el gerente no podía guardar nada).
        role: role !== selected.role ? role : undefined,
        siteId: transfer !== selected.siteId ? transfer : undefined,
        pin: pin || undefined,
        ...hrBody(),
      });
      await saveSalary(selected.id);
      await reload(siteId);
      setStatus(transfer !== selected.siteId ? "Traslado registrado." : "Datos actualizados.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar");
    }
  }

  async function toggle(active: boolean) {
    if (!selected) return;
    setError(null);
    try {
      await api.patchEmployee(selected.id, { active });
      await reload(siteId);
      setStatus(active ? "Reactivado." : "Desactivado.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cambiar el estado");
    }
  }

  async function exportDossier() {
    if (!selected) return;
    try {
      const { sha256 } = await downloadDossier(selected.id, dossierFrom, dossierTo);
      setStatus(`Expediente descargado. Huella SHA-256: ${sha256 ?? "n/d"}`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo generar el expediente");
    }
  }

  async function restore() {
    if (!selected) return;
    try {
      await api.patchEmployee(selected.id, { deleted: false, active: true });
      await reload(siteId);
      setSelected(null);
      setEditorOpen(false);
      setStatus(`${selected.name} restaurado. Debe enrolarse otra vez: la baja borró su rostro.`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo restaurar");
    }
  }

  async function issuePin() {
    if (!selected) return;
    try {
      const { pin } = await stores.portalPin(selected.id);
      setPortalPin(pin);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo generar el PIN");
    }
  }

  async function softDelete() {
    if (!selected) return;
    const ok = window.confirm(
      `¿Dar de baja a ${selected.name}?\n\nSe borra su rostro registrado y deja de aparecer en Enrolar, en el kiosco y en el cronograma. Sus marcas se conservan. Para que vuelva a marcar habrá que restaurarlo y enrolarlo otra vez.`,
    );
    if (!ok) return;
    await api.patchEmployee(selected.id, { deleted: true });
    setSelected(null);
    setEditorOpen(false);
    await reload(siteId);
    setStatus("Baja lógica. Plantillas biométricas borradas.");
  }

  const cities = [...new Set(sites.filter((x) => !zoneFilter || x.zoneId === zoneFilter).map((x) => x.city))].sort();
  const PAGE = 25;
  const pages = Math.max(1, Math.ceil(visible.length / PAGE));
  const shown = visible.slice(page * PAGE, page * PAGE + PAGE);
  const typeName = (id?: string | null) => types.find((t) => t.id === id)?.name;
  const STEPS = ["Identificación", "Datos laborales", "Contacto", ...(selected ? ["Rostro, PIN y baja"] : [])];

  // Diseño «Colaboradores» (dic-2026): tabla con filtros y ficha en una ventana por pasos.
  return (
    <AppShell
      title="Colaboradores"
      meta="Consulta y administra la ficha laboral, tienda base y datos de contacto del personal."
      chips={
        <span className="count-chip">
          <i />
          {counts.activos} personas
        </span>
      }
    >
      <div className="filter-bar">
        <label>
          Región
          <select className="native-select" value={zoneFilter} onChange={(e) => { setZoneFilter(e.target.value); setCityFilter(""); setSiteId(""); setPage(0); }}>
            <option value="">Todas las regiones</option>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </label>
        <label>
          Ciudad
          <select className="native-select" value={cityFilter} onChange={(e) => { setCityFilter(e.target.value); setSiteId(""); setPage(0); }}>
            <option value="">Todas las ciudades</option>
            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label>
          Tienda
          <select className="native-select" value={siteId} onChange={(e) => { setSiteId(e.target.value); setPage(0); }}>
            <option value="">Todas las tiendas</option>
            {sites
              .filter((x) => (!zoneFilter || x.zoneId === zoneFilter) && (!cityFilter || x.city === cityFilter))
              .map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        <label>
          Estado
          <select className="native-select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value as typeof statusFilter); setPage(0); }}>
            <option value="activos">Activas ({counts.activos})</option>
            <option value="inactivos">Inactivas ({counts.inactivos})</option>
            <option value="baja">De baja ({counts.baja})</option>
            <option value="todos">Todas ({inSite.length})</option>
          </select>
        </label>
        <label className="grow">
          Buscar
          <input className="search" placeholder="Buscar por nombre, código o cédula…" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
        </label>
        {/* La búsqueda se aplica al escribir y junto con los filtros: no hace falta botón (observación de Lauren, 7-dic-2026). */}
        <span className="muted" style={{ fontSize: 12, alignSelf: "center" }}>
          {visible.length} {visible.length === 1 ? "resultado" : "resultados"}
        </span>
        {(query || zoneFilter || cityFilter || siteId || statusFilter !== "activos") && (
          <Button
            variant="outline"
            onClick={() => { setQuery(""); setZoneFilter(""); setCityFilter(""); setSiteId(""); setStatusFilter("activos"); setPage(0); }}
          >
            Limpiar filtros
          </Button>
        )}
        <Button variant="outline" onClick={downloadList} disabled={visible.length === 0}>
          <Download className="size-4" /> Exportar
        </Button>
        {perms.can("employee.manage") && (
          <Button onClick={newPerson}>
            <Plus className="size-4" /> Agregar persona
          </Button>
        )}
      </div>
      {!editorOpen && (status || error) && (
        <p className={error ? "err-text" : "ok-text"} style={{ padding: "0 26px 10px" }}>{error ?? status}</p>
      )}
      <div className="section" style={{ paddingTop: 0 }}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Colaborador</th>
                <th>Código</th>
                <th>Cédula</th>
                <th>Cargo</th>
                <th>Modalidad</th>
                <th>Tienda</th>
                <th>Ciudad</th>
                <th>Centro de costo</th>
                <th>Tipo de jornada</th>
                <th>Rostro</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((employee) => {
                const site = siteById.get(employee.siteId);
                const missing = [!employee.documentId && "sin cédula", !employee.employeeTypeId && "sin tipo de jornada", !employee.hireDate && "sin fecha de ingreso"].filter(Boolean);
                return (
                  <tr key={employee.id} className="clickable" onClick={() => pick(employee)}>
                    <td>
                      <strong>{employee.name}</strong>
                      {missing.length > 0 && <div className="muted" style={{ fontSize: 11.5 }}>{missing.join(" · ")}</div>}
                    </td>
                    <td className="code-red">{employee.code}</td>
                    <td className="mono">{employee.documentId ?? "—"}</td>
                    <td>{employee.role}</td>
                    <td>{employee.modality ?? "—"}</td>
                    <td>{site?.name ?? "—"}</td>
                    <td>{site?.city ?? "—"}</td>
                    <td>{employee.costCenter ?? "—"}</td>
                    <td>{typeName(employee.employeeTypeId) ?? <span className="pill warn">sin tipo</span>}</td>
                    <td>{employee.enrolled ? <span className="pill ok">Enrolado</span> : <span className="pill">Sin enrolar</span>}</td>
                    <td>
                      <span className={`pill ${employee.deleted ? "bad" : employee.active ? "ok" : "warn"}`}>
                        {employee.deleted ? "De baja" : employee.active ? "Activo" : "Inactivo"}
                      </span>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="flex gap-2">
                        <Button variant="outline" size="sm" onClick={() => pick(employee)}>
                          {readOnly ? "Ver" : <><Pencil className="size-3.5" /> Editar</>}
                        </Button>
                        {perms.can("employee.manage") && !employee.deleted && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={async () => {
                              try {
                                await api.patchEmployee(employee.id, { active: !employee.active });
                                await reload(siteId);
                                setStatus(employee.active ? `${employee.name}: inactivada.` : `${employee.name}: activada.`);
                                setError(null);
                              } catch (err) {
                                setError(err instanceof Error ? err.message : "No se pudo cambiar el estado");
                              }
                            }}
                          >
                            {employee.active ? "Inactivar" : "Activar"}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={12} className="muted">Sin colaboradores en el filtro.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="pager">
          <span className="muted">
            Mostrando {visible.length ? page * PAGE + 1 : 0}–{Math.min(visible.length, page * PAGE + PAGE)} de {visible.length} personas
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Anterior</Button>
            <span className="pager-num">{page + 1} / {pages}</span>
            <Button variant="outline" size="sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Siguiente ›</Button>
          </div>
        </div>
      </div>
      <div className="people-split">
        {editorOpen && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Ficha de la persona" onClick={() => setEditorOpen(false)}>
        <div className="detail editor-card" onClick={(e) => e.stopPropagation()}>
          <div className="editor-head">
            <div>
              <h2>{selected ? (readOnly ? "Ficha de la persona" : "Editar persona") : "Agregar persona"}</h2>
              <p className="muted">{selected ? `${selected.name} · ${selected.code}` : "Completa los pasos para crear la ficha en Reloj CR. Haz clic en cualquier número para navegar."}</p>
            </div>
            <Button variant="outline" onClick={() => setEditorOpen(false)}>
              Cerrar
            </Button>
          </div>
          <div className="stepper" style={{ marginTop: 14 }}>
            {STEPS.map((label, i) => (
              <button key={label} type="button" className={`step ${step > i + 1 ? "done" : ""}`} aria-current={step === i + 1 ? "step" : undefined} onClick={() => setStep(i + 1)}>
                <b>{i + 1}</b>
                {label}
              </button>
            ))}
          </div>
          <p className="muted" style={{ marginTop: 10 }}>Paso {step} de {STEPS.length} · {STEPS[step - 1]}</p>
          <div className="form" style={{ marginTop: 6 }}>
            {step === 1 && (
              <>
                <h3 className="form-group-title">Datos de identificación</h3>
                <div className="grid grid-cols-2 gap-2">
                  <label className="field">
                <span>Empleado (cédula)</span>
                <Input
                  value={hr.documentId}
                  inputMode="numeric"
                  disabled={!hrEdit}
                  onChange={(e) => {
                    setHr({ ...hr, documentId: e.target.value });
                    setDocClash(null);
                  }}
                  onBlur={() => {
                    const doc = hr.documentId.trim();
                    if (!doc || !hrEdit || doc === (selected?.documentId ?? "")) return;
                    void stores
                      .checkDocument(doc, selected?.id)
                      .then((r) => setDocClash(r.duplicate))
                      .catch(() => undefined);
                  }}
                />
                {docClash && <span className="err-text" role="alert" style={{ fontSize: 12 }}>{docClash}</span>}
              </label>
                  <label className="field">
                <span>Nombre del empleado (nombres y apellidos)</span>
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
                  <label className="field">
                <span>Código en Reloj</span>
                <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Ej.: AP-14" />
              </label>
                  <label className="field">
                <span>Centro de operación (tienda)</span>
                <select className="native-select" value={transfer || siteId} onChange={(e) => setTransfer(e.target.value)}>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                </select>
                {selected && transfer && transfer !== selected.siteId && (
                  <small className="muted">Al guardar, la persona queda trasladada a esta tienda.</small>
                )}
              </label>
                </div>
                <p className="note-box">Al continuar podrás asignar cargo, modalidad, tipo de jornada y datos de contacto.</p>
              </>
            )}
            {step === 2 && (
              <>
                <h3 className="form-group-title">Datos laborales</h3>
                <div className="grid grid-cols-2 gap-2">
                  <label className="field">
                <span>Cargo</span>
                <Input value={role} onChange={(e) => setRole(e.target.value)} placeholder="Ej.: Coordinador de Turno" />
              </label>
                  <label className="field">
                <span>Modalidad</span>
                <Input
                  list="modalidades"
                  value={hr.modality}
                  disabled={!hrEdit}
                  onChange={(e) => setHr({ ...hr, modality: e.target.value })}
                  placeholder="Ej.: Tiempo completo"
                />
                <datalist id="modalidades">
                  {MODALITIES.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </label>
                  <label className="field">
                <span>Centro de costo</span>
                <Input value={hr.costCenter} disabled={!hrEdit} onChange={(e) => setHr({ ...hr, costCenter: e.target.value })} />
              </label>
                  <label className="field">
                <span>Tipo de jornada</span>
                <select
                  className="native-select"
                  value={hr.employeeTypeId}
                  disabled={!hrEdit}
                  onChange={(e) => setHr({ ...hr, employeeTypeId: e.target.value })}
                >
                  <option value="">Elegir…</option>
                  {types.filter((t) => t.active).map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </label>
                  <label className="field">
                <span>Fecha de ingreso</span>
                <Input type="date" value={hr.hireDate} disabled={!hrEdit} onChange={(e) => setHr({ ...hr, hireDate: e.target.value })} />
              </label>
                  <label className="field">
                <span>Estado laboral</span>
                <select
                  className="native-select"
                  value={hr.employmentStatus}
                  disabled={!hrEdit}
                  onChange={(e) => setHr({ ...hr, employmentStatus: e.target.value })}
                >
                  <option value="activo">Activo</option>
                  <option value="inactivo">Inactivo</option>
                  <option value="retirado">Retirado</option>
                </select>
              </label>
                  <label className="field">
                <span>Fecha de retiro</span>
                <Input
                  type="date"
                  value={hr.terminationDate}
                  disabled={!hrEdit}
                  onChange={(e) => setHr({ ...hr, terminationDate: e.target.value })}
                />
              </label>
                  <label className="field">
                <span>Contrato en Siesa</span>
                <Input
                  inputMode="numeric"
                  value={hr.contractNumber}
                  disabled={!hrEdit}
                  onChange={(e) => setHr({ ...hr, contractNumber: e.target.value })}
                  placeholder="1"
                />
              </label>
                  {perms.can("employee.salary_view") && (
                <label className="field">
                  <span>Salario mensual (COP)</span>
                  <Input type="number" min={0} value={hr.salary} onChange={(e) => setHr({ ...hr, salary: e.target.value })} />
                </label>
              )}
                </div>
                <Label htmlFor="emp-pin">PIN para marcar sin rostro (opcional)</Label>
                <Input id="emp-pin" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="Solo sirve junto con el PIN del supervisor" />
              </>
            )}
            {step === 3 && (
              <>
                <h3 className="form-group-title">Contacto y datos personales</h3>
                <div className="grid grid-cols-2 gap-2">
                  <label className="field">
                <span>Género</span>
                <select className="native-select" value={hr.gender} disabled={!hrEdit} onChange={(e) => setHr({ ...hr, gender: e.target.value })}>
                  <option value="">Sin registrar</option>
                  <option value="Femenino">Femenino</option>
                  <option value="Masculino">Masculino</option>
                  <option value="Otro">Otro</option>
                </select>
              </label>
                  <label className="field">
                <span>Fecha de nacimiento</span>
                <Input type="date" value={hr.birthDate} disabled={!hrEdit} onChange={(e) => setHr({ ...hr, birthDate: e.target.value })} />
              </label>
                  <label className="field">
                <span>Celular de contacto</span>
                <Input
                  type="tel"
                  inputMode="tel"
                  value={hr.phone}
                  disabled={!hrEdit}
                  onChange={(e) => setHr({ ...hr, phone: e.target.value })}
                  placeholder="Ej.: 300 123 4567"
                />
              </label>
                  <label className="field">
                <span>Email de contacto</span>
                <Input type="email" value={hr.email} disabled={!hrEdit} onChange={(e) => setHr({ ...hr, email: e.target.value })} />
              </label>
                  <label className="field">
                <span>Ciudad de contacto</span>
                <Input value={hr.contactCity} disabled={!hrEdit} onChange={(e) => setHr({ ...hr, contactCity: e.target.value })} />
              </label>
                </div>
              </>
            )}
            {step <= 3 && (
              <>
                {!perms.can("employee.manage") && perms.ready && (
              <p className="muted">Solo RR. HH. crea personas, cambia su tienda o cargo, las activa o desactiva, las da de baja y edita la ficha laboral.</p>
            )}
            
            <div className="flex flex-wrap gap-2">
              {selected && selected.deleted && perms.can("employee.manage") && (
                <Button variant="outline" className="shade" onClick={() => void restore()}>
                  Restaurar (está de baja)
                </Button>
              )}
              {selected && !selected.deleted ? (
                perms.can("employee.manage") && <Button variant="outline" className="shade" onClick={() => void toggle(!selected.active)}>
                  {selected.active ? "Desactivar" : "Activar"}
                </Button>
              ) : null}

            </div>
            {/* Errores y confirmaciones junto a los botones que los generan. */}
            {error && <p className="err-text" role="alert">{error}</p>}
            {status && <p className="ok-text">{status}</p>}
                <div className="modal-foot">
                  <span className="muted">Puedes cambiar de paso con los números; los datos se conservan.</span>
                  <div className="flex gap-2">
                    {step > 1 && <Button variant="outline" onClick={() => setStep(step - 1)}>Anterior</Button>}
                    {step < 3 && <Button variant="outline" onClick={() => setStep(step + 1)}>Siguiente: {STEPS[step]}</Button>}
                    {readOnly ? null : selected ? <Button onClick={() => void save()}>Guardar</Button> : <Button onClick={() => void create()}>Crear colaborador</Button>}
                  </div>
                </div>
              </>
            )}
          </div>
          {step === 4 && selected && (
            <>
          {selected && !selected.deleted && selected.enrolled && perms.can("employee.manage") && (
            <div className="form" style={{ marginTop: 24 }}>
              <h2 style={{ fontSize: 14 }}>Rostro registrado</h2>
              <p className="muted">Si se enroló por error a otra persona, borre solo el rostro: sigue activa y se vuelve a enrolar.</p>
              <div>
                <Button variant="outline" className="shade" onClick={() => void wipeFace()}>
                  Borrar rostro para volver a enrolar
                </Button>
              </div>
            </div>
          )}
          {selected && !selected.deleted && perms.can("employee.manage") && (
            <div className="form danger-zone" style={{ marginTop: 24 }}>
              <h2 style={{ fontSize: 14 }}>Dar de baja</h2>
              <p className="muted">
                Para quien se retira. Borra su rostro registrado y deja de aparecer en Enrolar, en la tablet y en la malla.
                Sus marcas se conservan y se puede restaurar.
              </p>
              <div>
                <Button variant="outline" className="shade" onClick={() => void softDelete()}>
                  Dar de baja y borrar rostro
                </Button>
              </div>
            </div>
          )}
          {selected && perms.can("portal.issue") && (
            <div className="form" style={{ marginTop: 24 }}>
              <h2 style={{ fontSize: 14 }}>Consulta desde el celular (no marca)</h2>
              <p className="muted">
                El colaborador entra desde su celular a la dirección de Reloj terminada en <code>/colaborador</code>, con su número de documento y este PIN. Solo ve su malla y sus marcas.
                Generar uno nuevo anula el anterior.
              </p>
              {portalPin ? (
                <p className="ok-text">
                  PIN de {selected.name}: <span style={{ fontSize: 20, letterSpacing: 4 }}>{portalPin}</span> · entréguelo en persona; no se vuelve a mostrar.
                </p>
              ) : (
                <div>
                  <Button variant="outline" className="shade" disabled={!selected.documentId} onClick={() => void issuePin()}>
                    Generar PIN
                  </Button>
                  {!selected.documentId && <p className="muted">Primero registre la identificación en la ficha.</p>}
                </div>
              )}
            </div>
          )}
          {selected && (
            <div className="form" style={{ marginTop: 24 }}>
              <h2 style={{ fontSize: 14 }}>Expediente de cumplimiento (PDF)</h2>
              <p className="muted">
                Horas, marcaciones, correcciones aprobadas, alertas de jornada y estado de integridad del registro.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label>Desde</Label>
                  <Input type="date" value={dossierFrom} onChange={(e) => setDossierFrom(e.target.value)} />
                </div>
                <div>
                  <Label>Hasta</Label>
                  <Input type="date" value={dossierTo} onChange={(e) => setDossierTo(e.target.value)} />
                </div>
              </div>
              <div>
                <Button variant="outline" className="shade" onClick={() => void exportDossier()}>
                  Descargar expediente
                </Button>
              </div>
            </div>
          )}
            </>
          )}
        </div>
        </div>
        )}
      </div>
      <div className="section">
        <h3>Tipos de jornada</h3>
        <p className="muted" style={{ marginBottom: 10 }}>
          Valores de referencia del anexo; parametrizables y sujetos a validación jurídica. Un responsable de turno cuenta para la cobertura obligatoria.
        </p>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Tipo</th><th className="num">Días/semana</th><th className="num">Horas/semana</th><th className="num">Mínimo</th>
                <th className="num">Almuerzo</th><th>Responsable de turno</th><th>Vigencia</th><th>Nota</th><th />
              </tr>
            </thead>
            <tbody>
              {types.map((t) => (
                <tr key={t.id}>
                  <td><strong>{t.name}</strong>{!t.active && <span className="pill" style={{ marginLeft: 6 }}>inactivo</span>}</td>
                  <td className="num">{t.variableDays ? "variable" : t.daysPerWeek}</td>
                  <td className="num">{t.weeklyHours ?? "—"}</td>
                  <td className="num">{t.minWeeklyHours ?? "—"}</td>
                  <td className="num">{t.lunchMin}′</td>
                  <td>{t.isShiftLead ? "Sí" : "No"}</td>
                  <td>{t.validFrom ?? "—"}</td>
                  <td style={{ whiteSpace: "normal", maxWidth: 260 }} className="muted">{t.note}</td>
                  <td>
                    {perms.can("types.manage") && (
                      <Button variant="outline" className="shade" onClick={() => setEditType(t)}>Editar</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {perms.can("types.manage") && !editType && (
          <Button variant="outline" className="shade" style={{ marginTop: 10 }} onClick={() => setEditType({ name: "", daysPerWeek: 6, weeklyHours: 42, lunchMin: 30, active: true })}>
            Nuevo tipo
          </Button>
        )}
        {editType && (
          <div className="toolbar" style={{ padding: "12px 0 0", border: 0 }}>
            <label>Nombre<Input value={editType.name ?? ""} onChange={(e) => setEditType({ ...editType, name: e.target.value })} /></label>
            <label>Días/semana<Input type="number" min={0} max={7} value={editType.daysPerWeek ?? ""} disabled={editType.variableDays} onChange={(e) => setEditType({ ...editType, daysPerWeek: e.target.value === "" ? null : Number(e.target.value) })} /></label>
            <label>Horas/semana<Input type="number" min={0} max={84} value={editType.weeklyHours ?? ""} onChange={(e) => setEditType({ ...editType, weeklyHours: e.target.value === "" ? null : Number(e.target.value) })} /></label>
            <label>Mínimo<Input type="number" min={0} max={84} value={editType.minWeeklyHours ?? ""} onChange={(e) => setEditType({ ...editType, minWeeklyHours: e.target.value === "" ? null : Number(e.target.value) })} /></label>
            <label>Almuerzo (min)<Input type="number" min={0} max={180} value={editType.lunchMin ?? 30} onChange={(e) => setEditType({ ...editType, lunchMin: Number(e.target.value) })} /></label>
            <label>Vigencia desde<Input type="date" value={editType.validFrom ?? ""} onChange={(e) => setEditType({ ...editType, validFrom: e.target.value || null })} /></label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 18 }}><input type="checkbox" checked={Boolean(editType.variableDays)} onChange={(e) => setEditType({ ...editType, variableDays: e.target.checked })} />Días variables</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 18 }}><input type="checkbox" checked={Boolean(editType.isShiftLead)} onChange={(e) => setEditType({ ...editType, isShiftLead: e.target.checked })} />Responsable de turno</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 18 }}><input type="checkbox" checked={editType.active !== false} onChange={(e) => setEditType({ ...editType, active: e.target.checked })} />Activo</label>
            <Button className="shade" style={{ marginTop: 18 }} onClick={() => void saveType()}>Guardar tipo</Button>
            <Button variant="outline" className="shade" style={{ marginTop: 18 }} onClick={() => setEditType(null)}>Cancelar</Button>
          </div>
        )}
      </div>
    </AppShell>
  );
}
