"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { OfflineBadge } from "@/components/offline-badge";
import { SitePicker } from "@/components/site-picker";
import { WebcamPanel } from "@/components/webcam-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "@/lib/api-client";
import { ENROLL_SAMPLES } from "@/lib/config";
import { detectFace, loadFaceModels } from "@/lib/face";
import type { Employee, Site } from "@/lib/types";

export default function EnrollPage() {
  const cameraRoot = useRef<HTMLDivElement>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [siteId, setSiteId] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [role, setRole] = useState("Colaborador");
  const [consent, setConsent] = useState(false);
  // Diseño «Enrolamiento biométrico» (dic-2026): lista filtrable y asistente de dos pasos.
  const [step, setStep] = useState(1);
  const [search, setSearch] = useState("");
  const [onlyPending, setOnlyPending] = useState<"" | "pending" | "done">("");
  const [samples, setSamples] = useState<number[][]>([]);
  const [modelsReady, setModelsReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [listReady, setListReady] = useState(false);

  const site = useMemo(
    () => sites.find((s) => s.id === siteId),
    [sites, siteId],
  );

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  useEffect(() => {
    void loadFaceModels()
      .then(() => setModelsReady(true))
      .catch(() => setCameraError("No se pudieron cargar los modelos faciales."));
    void api
      .sites()
      .then(({ sites: rows }) => {
        setSites(rows);
        if (rows[0]) setSiteId(rows[0].id);
      })
      .catch((err: unknown) => {
        setError(
          err instanceof Error ? err.message : "No se pudieron cargar las sedes",
        );
        setListReady(true);
      });
  }, []);

  useEffect(() => {
    if (!siteId) return;
    setListReady(false);
    void api
      .employees(siteId)
      .then((res) => {
        setEmployees(res.employees);
        setListReady(true);
      })
      .catch((err: unknown) => {
        setError(
          err instanceof Error
            ? err.message
            : "No se pudieron cargar colaboradores",
        );
        setListReady(true);
      });
  }, [siteId]);

  function pickEmployee(employee: Employee) {
    setSelectedId(employee.id);
    setName(employee.name);
    setCode(employee.code);
    setRole(employee.role);
    setSamples([]);
    setConsent(Boolean(employee.consentAt));
    setStatus(null);
    setError(null);
  }

  async function captureSample() {
    setError(null);
    const video = cameraRoot.current?.querySelector("video");
    if (!video) return;
    const face = await detectFace(video);
    if (!face) {
      setError("No se detectó un rostro nítido. Mejor luz, de frente.");
      return;
    }
    if (face.boxRatio < 0.14) {
      setError("Acérquese: el rostro debe llenar el óvalo.");
      return;
    }
    setSamples((prev) => [...prev.slice(0, ENROLL_SAMPLES - 1), face.descriptor]);
    setStatus(`Muestra ${Math.min(samples.length + 1, ENROLL_SAMPLES)} de ${ENROLL_SAMPLES} capturada.`);
  }

  async function save() {
    setError(null);
    if (!consent) {
      setError("El consentimiento biométrico es obligatorio.");
      return;
    }
    if (!name.trim() || !code.trim() || !siteId) {
      setError("Nombre, código y sede son obligatorios.");
      return;
    }
    // Las 3 muestras son obligatorias (requerimiento de Enrolar): con menos, el reconocimiento falla más en tienda.
    if (samples.length < ENROLL_SAMPLES) {
      setError(`Faltan muestras: capture las ${ENROLL_SAMPLES} antes de guardar.`);
      return;
    }
    if (!navigator.onLine) {
      setError("El enrolamiento requiere red. Las marcaciones sí pueden ir a cola offline.");
      return;
    }
    setSaving(true);
    try {
      const consentAt = new Date().toISOString();
      let employeeId = selectedId;
      if (!employeeId) {
        const created = await api.createEmployee({
          name,
          code,
          siteId,
          role,
          consentAt,
        });
        employeeId = created.employee.id;
        setSelectedId(employeeId);
      }
      await api.saveTemplates(employeeId, samples, consentAt);
      const refreshed = await api.employees(siteId);
      setEmployees(refreshed.employees);
      setStatus(`Plantillas guardadas para ${name}. No se almacenó ninguna foto.`);
      setSamples([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo enrolar");
    } finally {
      setSaving(false);
    }
  }

  // Crear la ficha sin capturar el rostro: la biometría se agrega después, con la autorización.
  async function createWithoutBiometrics() {
    setError(null);
    if (!name.trim() || !code.trim() || !siteId) {
      setError("Nombre, código y sede son obligatorios.");
      return;
    }
    setSaving(true);
    try {
      const created = await api.createEmployee({ name, code, siteId, role });
      setSelectedId(created.employee.id);
      const refreshed = await api.employees(siteId);
      setEmployees(refreshed.employees);
      setStatus(`${name} quedó creada sin biometría. Puede capturar su rostro cuando firme la autorización.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo crear");
    } finally {
      setSaving(false);
    }
  }

  async function revoke() {
    if (!selectedId) return;
    setSaving(true);
    try {
      await api.patchEmployee(selectedId, { revokeConsent: true });
      const refreshed = await api.employees(siteId);
      setEmployees(refreshed.employees);
      setConsent(false);
      setStatus("Consentimiento revocado. Plantillas borradas.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo revocar");
    } finally {
      setSaving(false);
    }
  }

  const q = search.trim().toLowerCase();
  // Búsqueda también por cédula, y quienes faltan por enrolar van primero (requerimiento de Enrolar).
  const listed = employees
    .filter(
      (e) =>
        (!q || `${e.name} ${e.code} ${e.documentId ?? ""}`.toLowerCase().includes(q)) &&
        (onlyPending === "" || (onlyPending === "pending" ? !e.enrolled : e.enrolled)),
    )
    .sort((a, b) => Number(a.enrolled) - Number(b.enrolled) || a.name.localeCompare(b.name));
  const enrolledCount = employees.filter((e) => e.enrolled).length;
  const current = employees.find((e) => e.id === selectedId) ?? null;
  const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");

  function reset() {
    setSelectedId("");
    setName("");
    setCode("");
    setRole("Colaborador");
    setSamples([]);
    setConsent(false);
    setStep(1);
  }

  return (
    <AppShell
      title="Enrolamiento biométrico"
      meta="Selecciona un colaborador de la lista y completa el asistente guiado para registrar su plantilla facial (no se guardan fotos)."
      chips={
        <span className="count-chip">
          <i />
          {enrolledCount} enrolados · {employees.length - enrolledCount} pendientes
        </span>
      }
      actions={
        <>
          <OfflineBadge online={online} queued={0} />
          {sites.length > 0 && <SitePicker sites={sites} value={siteId} onChange={setSiteId} />}
        </>
      }
    >
      <div className="enroll-layout">
        <aside className="enroll-list">
          <div className="enroll-list-head">
            <strong>Colaboradores</strong>
            <Button variant="outline" size="sm" onClick={reset}>
              <Plus className="size-3.5" /> Nuevo
            </Button>
          </div>
          <input className="search" placeholder="Nombre, código o cédula…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="segmented" role="tablist" style={{ marginTop: 8 }}>
            {([["", "Todos"], ["pending", "Sin enrolar"], ["done", "Enrolados"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={onlyPending === id} onClick={() => setOnlyPending(id)}>
                {label}
              </button>
            ))}
          </div>
          <div className="enroll-rows">
            {!listReady && <p className="empty">Cargando…</p>}
            {listReady &&
              listed.map((employee) => (
                <button
                  key={employee.id}
                  type="button"
                  className={`row shade ${selectedId === employee.id ? "active" : ""}`}
                  onClick={() => {
                    pickEmployee(employee);
                    setStep(1);
                  }}
                >
                  <strong>{employee.name}</strong>
                  <span>
                    {employee.code} · {employee.role}
                  </span>
                  <div className="tags">
                    <span className={`pill ${employee.enrolled ? "ok" : "bad"}`}>{employee.enrolled ? "Enrolado" : "Sin enrolar"}</span>
                  </div>
                </button>
              ))}
            {listReady && listed.length === 0 && <p className="empty">No hay colaboradores en este filtro.</p>}
          </div>
        </aside>

        <section className="enroll-wizard" ref={cameraRoot}>
          <div className="enroll-wizard-head">
            <div>
              <h2>Asistente de enrolamiento facial</h2>
              <p className="muted">Haz clic en cualquier número para navegar entre autorización y captura facial.</p>
            </div>
            <span className="muted">Paso {step} de 2 · {step === 1 ? "Autorización" : "Captura facial"}</span>
          </div>

          <div className="enroll-person">
            <span className="enroll-avatar">{initials(current?.name || name || "Nuevo")}</span>
            <div>
              <strong>{current?.name || name || "Nueva persona"}</strong>
              <small>{current ? `${current.code} · ${current.role}` : "Se crea al guardar"}</small>
            </div>
            <div style={{ marginLeft: "auto", textAlign: "right" }}>
              <small className="muted">Tienda</small>
              <strong style={{ display: "block" }}>{site?.name ?? "—"}</strong>
            </div>
            <span className={`pill ${current?.enrolled ? "ok" : "bad"}`}>{current?.enrolled ? "Enrolado" : "Sin enrolar"}</span>
          </div>

          <div className="stepper">
            {["Autorización", "Captura facial"].map((label, i) => (
              <button key={label} type="button" className={`step ${step > i + 1 ? "done" : ""}`} aria-current={step === i + 1 ? "step" : undefined} onClick={() => setStep(i + 1)}>
                <b>{i + 1}</b>
                {label}
              </button>
            ))}
          </div>

          {step === 1 && (
            <div className="form">
              {!current && (
                <>
                  <Label htmlFor="name">Nombre completo</Label>
                  <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nombres y apellidos" />
                  <div className="grid grid-cols-2 gap-2">
                    <label className="field"><span>Código</span>
                      <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Ej.: AP-14" />
                    </label>
                    <label className="field"><span>Cargo</span>
                      <Input value={role} onChange={(e) => setRole(e.target.value)} placeholder="Ej.: Coordinador de Turno" />
                    </label>
                  </div>
                </>
              )}
              <div className="consent-card">
                <h3><ShieldCheck className="size-4" /> Autorización de datos biométricos</h3>
                <p>
                  Autorizo de forma previa, expresa e informada el tratamiento de mi plantilla facial, dato sensible (Ley 1581 de 2012 y Decreto 1377 de
                  2013), solo para registrar mi asistencia. No estoy obligado(a) a autorizarlo: puedo marcar con PIN de supervisor. Puedo conocer,
                  actualizar, rectificar y revocar esta autorización y pedir la supresión del dato. Mi rostro se guarda como una plantilla cifrada, no
                  como foto, y queda registro de quién me enroló, en qué tienda y desde qué equipo.
                </p>
                <label className="consent-box">
                  <Checkbox checked={consent} onCheckedChange={(value) => setConsent(Boolean(value))} />
                  <span>El colaborador leyó y aceptó la autorización para iniciar la captura facial.</span>
                </label>
              </div>
            </div>
          )}

          {step === 2 && (
            <>
              {/* Sin autorización registrada la cámara no se enciende (requerimiento de Enrolar, privacidad). */}
              {!consent ? (
                <p className="note-box">
                  La cámara se enciende después de registrar la autorización del colaborador. Vuelva al paso 1 y marque la aceptación.
                </p>
              ) : (
                <WebcamPanel
                  ready={modelsReady}
                  onReadyChange={setModelsReady}
                  error={cameraError}
                  onError={setCameraError}
                  hint={`${samples.length}/${ENROLL_SAMPLES} muestras`}
                />
              )}
              <div className="sample-row">
                {Array.from({ length: ENROLL_SAMPLES }).map((_, i) => (
                  <div key={i} className={`sample-slot ${samples[i] ? "done" : ""}`}>
                    {samples[i] ? <Check className="size-3.5" /> : i + 1}
                  </div>
                ))}
                <Button onClick={() => void captureSample()} disabled={!consent || !modelsReady || samples.length >= ENROLL_SAMPLES}>
                  {samples.length >= ENROLL_SAMPLES ? `${ENROLL_SAMPLES} de ${ENROLL_SAMPLES} capturadas` : `Capturar muestra ${samples.length + 1}`}
                </Button>
                <Button variant="outline" onClick={() => setSamples([])} title="Borrar muestras">
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </>
          )}

          <div className="modal-foot">
            <div className="flex gap-2">
              {selectedId ? (
                <Button variant="outline" onClick={() => void revoke()} disabled={saving}>
                  Borrar biométrico
                </Button>
              ) : (
                <Button variant="outline" onClick={() => void createWithoutBiometrics()} disabled={saving}>
                  Crear sin biometría
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              {step === 2 && <Button variant="outline" onClick={() => setStep(1)}>Anterior</Button>}
              {step === 1 && <Button variant="outline" onClick={() => setStep(2)}>Siguiente: Captura facial</Button>}
              <Button
                onClick={() => void save()}
                disabled={saving || !consent || samples.length < ENROLL_SAMPLES}
                title={!consent ? "Falta registrar la autorización" : samples.length < ENROLL_SAMPLES ? `Faltan ${ENROLL_SAMPLES - samples.length} muestras` : undefined}
              >
                Guardar biométrico
              </Button>
            </div>
          </div>
          {status && <p className="ok-text">{status}</p>}
          {error && <p className="err-text" role="alert">{error}</p>}
        </section>
      </div>
    </AppShell>
  );
}
