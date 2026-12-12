"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ulid } from "ulidx";
import { LogIn, LogOut, UserRoundX, Utensils } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { OfflineBadge } from "@/components/offline-badge";
import { WebcamPanel } from "@/components/webcam-panel";
import { api } from "@/lib/api-client";
import { detectFace as detectFaceRaw, livenessHint, loadFaceModels } from "@/lib/face";
import { identifyFace, type GalleryEntry } from "@/lib/match";
import { cacheGallery, enqueuePunch, flushQueue, listQueued, readGallery } from "@/lib/offline";
import { getTerminal, getTerminalId, isStoreKiosk, type TerminalBinding } from "@/lib/terminal";
import { KioskLogin } from "./kiosk-login";
import type { PunchType, Site, SyncItem } from "@/lib/types";
import { LOCALE, TIMEZONE } from "@/lib/config";

const SITES_KEY = "reloj-cr-sites";

/** Solo las fallas de red o del servidor se guardan para reintentar; un rechazo (permiso, datos) no. */
function retryable(err: unknown) {
  const status = (err as { status?: number } | null)?.status;
  return status == null || status >= 500;
}

/** RF-07: los cuatro eventos de la jornada con nombre legible. */
const EVENT_LABEL: Record<string, string> = {
  IN: "Entrada",
  BREAK_START: "Salida almuerzo",
  BREAK_END: "Entrada almuerzo",
  OUT: "Salida de trabajo",
};

function stamp(iso: string, site: Site) {
  const when = new Intl.DateTimeFormat(LOCALE, {
    timeZone: site.timezone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
  return `${when} · ${site.name}`;
}

type ResultState = {
  tone: "ok" | "bad" | "warn";
  title: string;
  detail: string;
};

/** En /kiosco (standalone) no hay menú ni enlaces: solo la captura de la tienda. */
function KioskFrame({
  standalone,
  title,
  meta,
  actions,
  children,
}: {
  standalone: boolean;
  title: string;
  meta?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  if (!standalone) {
    return (
      <AppShell title={title} meta={meta} actions={actions}>
        {children}
      </AppShell>
    );
  }
  return (
    <div className="kiosk-standalone">
      <section className="canvas">
        <header className="canvas-bar">
          <div>
            <h1>{title}</h1>
            {meta ? <p>{meta}</p> : null}
          </div>
          <div className="canvas-actions">{actions}</div>
        </header>
        <div className="canvas-body">{children}</div>
      </section>
    </div>
  );
}

export function KioskClient() {
  const search = useSearchParams();
  const querySite = search.get("site");
  const cameraRoot = useRef<HTMLDivElement>(null);
  // Huella de la galería descargada; el latido trae la del servidor y, si difiere, se vuelve a bajar.
  const galleryVersion = useRef<string | null>(null);
  const lastNoMatchReload = useRef(0);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState("");
  const [gallery, setGallery] = useState<GalleryEntry[]>([]);
  const [modelsReady, setModelsReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [queued, setQueued] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ResultState | null>(null);
  const [clock, setClock] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [eventType, setEventType] = useState<PunchType>("IN");
  const [eventTypes, setEventTypes] = useState<string[]>(["IN", "OUT"]);
  const [pinEmployee, setPinEmployee] = useState("");
  const [pinReason, setPinReason] = useState("");
  const [supervisorPin, setSupervisorPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [binding, setBinding] = useState<TerminalBinding | null>(null);
  const [bindingChecked, setBindingChecked] = useState(false);
  const [standalone, setStandalone] = useState(false);

  useEffect(() => {
    setBinding(getTerminal());
    setStandalone(isStoreKiosk());
    setBindingChecked(true);
  }, []);

  const site = useMemo(
    () => sites.find((s) => s.id === siteId || s.code === siteId),
    [sites, siteId],
  );

  useEffect(() => {
    const tick = () =>
      setClock(
        new Intl.DateTimeFormat(LOCALE, {
          timeZone: TIMEZONE,
          weekday: "short",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }).format(new Date()),
      );
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const syncOnline = () => setOnline(navigator.onLine);
    syncOnline();
    window.addEventListener("online", syncOnline);
    window.addEventListener("offline", syncOnline);
    return () => {
      window.removeEventListener("online", syncOnline);
      window.removeEventListener("offline", syncOnline);
    };
  }, []);

  useEffect(() => {
    void loadFaceModels()
      .then(() => setModelsReady(true))
      .catch(() =>
        setCameraError("No se pudieron cargar los modelos faciales (~6.8 MB)."),
      );
  }, []);

  useEffect(() => {
    void api
      .sites()
      .then(({ sites: rows }) => {
        try {
          window.localStorage.setItem(SITES_KEY, JSON.stringify(rows));
        } catch {
          /* sin espacio: sigue funcionando */
        }
        setSites(rows);
        const wanted = querySite?.toUpperCase();
        // Una terminal activada queda atada a su sede.
        const match = binding
          ? rows.find((s) => s.id === binding.siteId)
          : (rows.find((s) => s.code === wanted || s.id === querySite) ?? rows[0]);
        if (match) setSiteId(match.id);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        // Sin red: una terminal activada sigue en su sede con la lista guardada.
        if (binding) {
          setSiteId(binding.siteId);
          try {
            const saved = window.localStorage.getItem(SITES_KEY);
            if (saved) setSites(JSON.parse(saved) as Site[]);
          } catch {
            /* lista corrupta: se ignora */
          }
          return;
        }
        setLoadError(
          err instanceof Error ? err.message : "No se pudieron cargar las sedes",
        );
      });
  }, [querySite, binding]);

  useEffect(() => {
    void api.catalog().then((c) => {
      if (c.eventTypes?.length) setEventTypes(c.eventTypes);
    }).catch(() => undefined);
  }, []);

  const refreshQueue = useCallback(async () => {
    setQueued((await listQueued()).length);
  }, []);

  const loadGallery = useCallback(async (id: string) => {
    const cached = await readGallery(id);
    if (cached) {
      setGallery(
        cached.employees.map((employee) => ({
          employee,
          descriptors: cached.templates
            .filter((t) => t.employeeId === employee.id)
            .map((t) => t.descriptor),
        })),
      );
    }
    if (!navigator.onLine) return;
    try {
      const { employees, templates, version } = await api.gallery(id);
      galleryVersion.current = version ?? null;
      await cacheGallery(id, employees, templates);
      setGallery(
        employees.map((employee) => ({
          employee,
          descriptors: templates
            .filter((t) => t.employeeId === employee.id)
            .map((t) => t.descriptor),
        })),
      );
    } catch {
      /* keep cache */
    }
  }, []);

  useEffect(() => {
    if (siteId && binding) void loadGallery(siteId);
  }, [siteId, binding, loadGallery]);

  useEffect(() => {
    void refreshQueue();
  }, [refreshQueue]);

  useEffect(() => {
    if (!siteId || !binding) return;
    // Si el servidor revocó la terminal, api-client borra el token: volver a activar.
    const recheck = () => {
      if (!getTerminal()) setBinding(null);
    };
    const ping = () => {
      if (!navigator.onLine) return;
      void api
        .heartbeat({
          id: getTerminalId(),
          siteId,
          label: `Kiosco ${site?.code ?? ""}`,
          userAgent: navigator.userAgent,
          path: "/kiosk",
        })
        .then((res) => {
          recheck();
          // Enrolamiento nuevo, baja o autorización: la galería cambió en el servidor; se actualiza sola.
          if (res.galleryVersion && galleryVersion.current && res.galleryVersion !== galleryVersion.current) {
            void loadGallery(siteId);
          }
        }, recheck);
    };
    ping();
    const id = window.setInterval(ping, 12000);
    return () => window.clearInterval(id);
  }, [siteId, site?.code, binding, loadGallery]);

  useEffect(() => {
    async function syncNow() {
      if (!navigator.onLine || !getTerminal()) return;
      setSyncing(true);
      await flushQueue();
      await refreshQueue();
      setSyncing(false);
    }
    window.addEventListener("online", syncNow);
    if (navigator.onLine) void syncNow();
    return () => window.removeEventListener("online", syncNow);
  }, [refreshQueue, binding]);

  const enrolledCount = gallery.filter((g) => g.descriptors.length > 0).length;

  /** Sin cámara no hay captura: se dice y se abre el respaldo con PIN, en lugar de dejar los botones apagados. */
  function noCamera(reason: string) {
    setShowPin(true);
    setResult({
      tone: "warn",
      title: "Cámara no disponible",
      detail: `${reason} Use «Respaldo PIN supervisor» (a la izquierda) para registrar la marca.`,
    });
    window.setTimeout(() => setResult(null), 6000);
  }

  async function punch(type: PunchType) {
    if (busy || !site) return;
    const video = cameraRoot.current?.querySelector("video");
    const stream = video?.srcObject as MediaStream | null | undefined;
    const cameraLive = !!video && !!stream && stream.getVideoTracks().some((t) => t.readyState === "live") && video.readyState >= 2;
    if (cameraError || !video || !cameraLive) {
      noCamera(cameraError ? "La tablet no pudo abrir la cámara." : "La cámara todavía no muestra imagen.");
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      // Si la detección no responde (cámara colgada), no se deja el kiosco bloqueado.
      const withTimeout = <T,>(p: Promise<T>) =>
        Promise.race([p, new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("La cámara no respondió a tiempo. Use el respaldo con PIN.")), 8000))]);
      const detectFace = (v: HTMLVideoElement) => withTimeout(detectFaceRaw(v));
      const first = await detectFace(video);
      if (!first) {
        setResult({
          tone: "bad",
          title: "Sin rostro",
          detail: "Mire de frente, con buena luz, y vuelva a intentar.",
        });
        return;
      }
      await new Promise((r) => window.setTimeout(r, 420));
      const second = await detectFace(video);
      let live = livenessHint(first, second);
      if (!live.ok) {
        await new Promise((r) => window.setTimeout(r, 350));
        const third = await detectFace(video);
        live = third ? livenessHint(first, third) : live;
        if (!live.ok) {
          setShowPin(true);
          setResult({ tone: "warn", title: "No verificado", detail: live.reason });
          return;
        }
      }
      const match = identifyFace(first.descriptor, gallery);
      const item: SyncItem = {
        id: ulid(),
        employeeId: match.employee?.id ?? null,
        siteId: site.id,
        type,
        capturedAt: new Date().toISOString(),
        terminalId: getTerminalId(),
        matchScore: match.score,
        decision: match.decision,
        livenessHint: live.verdict,
      };

      if (match.decision !== "matched") {
        if (navigator.onLine) {
          try {
            await api.createPunch(item);
          } catch (err) {
            if (retryable(err)) {
              await enqueuePunch(item);
              await refreshQueue();
            } else {
              setResult({
                tone: "bad",
                title: "No se registró",
                detail: err instanceof Error ? err.message : "El servidor rechazó la marcación.",
              });
              return;
            }
          }
        } else {
          await enqueuePunch(item);
          await refreshQueue();
        }
        // Quizás se enroló hace segundos: bajar la galería ya (como mucho una vez cada 20 s) para el siguiente intento.
        if (navigator.onLine && Date.now() - lastNoMatchReload.current > 20_000) {
          lastNoMatchReload.current = Date.now();
          void loadGallery(site.id);
        }
        setShowPin(true);
        setResult({
          tone: "bad",
          title: "No reconocido",
          detail: enrolledCount
            ? "Use PIN de supervisor con motivo. No hay marcación libre."
            : "Nadie está enrolado en esta sede. Use Enrolar o PIN autorizado.",
        });
        return;
      }

      let saved: Awaited<ReturnType<typeof api.createPunch>> | null = null;
      if (navigator.onLine) {
        try {
          saved = await api.createPunch(item);
          if (saved.punch.decision === "duplicate") {
            setResult({
              tone: "warn",
              title: "Ya marcada",
              detail: `${match.employee?.name} acaba de registrar ${(EVENT_LABEL[type] ?? type).toLowerCase()}.`,
            });
            return;
          }
        } catch (err) {
          if (!retryable(err)) {
            // Rechazada (por ejemplo, sin permiso): no se encola, porque nunca se aceptaría.
            setResult({
              tone: "bad",
              title: "No se registró",
              detail: err instanceof Error ? err.message : "El servidor rechazó la marcación.",
            });
            return;
          }
          await enqueuePunch(item);
          await refreshQueue();
          setResult({
            tone: "ok",
            title: `${EVENT_LABEL[type] ?? type} guardada offline`,
            detail: `${match.employee?.name} · ${stamp(item.capturedAt, site)} · se sincronizará al volver la red.`,
          });
          return;
        }
      } else {
        await enqueuePunch(item);
        await refreshQueue();
        setResult({
          tone: "ok",
          title: `${EVENT_LABEL[type] ?? type} en cola`,
          detail: `${match.employee?.name} · ${stamp(item.capturedAt, site)} · sin pérdida de datos.`,
        });
        return;
      }

      // El servidor puede reclasificar (una entrada tras el almuerzo es el regreso de almuerzo).
      const label = EVENT_LABEL[saved?.punch.type ?? type] ?? type;
      if (saved?.exception) {
        setResult({
          tone: "bad",
          title: `${label}: registrada como excepción`,
          detail: `${match.employee?.name} no está autorizado en esta tienda. Queda pendiente de revisión del gerente de zona. ${stamp(item.capturedAt, site)}`,
        });
        return;
      }
      setResult({
        tone: "ok",
        title: `${label} registrada`,
        detail: `${match.employee?.name} · ${match.employee?.code} · ${stamp(item.capturedAt, site)}`,
      });
    } catch (error) {
      setResult({
        tone: "bad",
        title: "Error",
        detail: error instanceof Error ? error.message : "No se pudo marcar",
      });
    } finally {
      setBusy(false);
      window.setTimeout(() => setResult(null), 4200);
    }
  }

  async function punchWithPin() {
    if (!site || !pinEmployee || !pinReason.trim() || !supervisorPin) {
      setResult({
        tone: "warn",
        title: "Faltan datos",
        detail: "Colaborador, motivo y PIN de supervisor son obligatorios.",
      });
      return;
    }
    setBusy(true);
    try {
      const saved = await api.pinPunch({
        employeeId: pinEmployee,
        siteId: site.id,
        type: eventType,
        terminalId: getTerminalId(),
        reason: pinReason.trim(),
        supervisorPin,
      });
      const name = gallery.find((g) => g.employee.id === pinEmployee)?.employee.name;
      setSupervisorPin("");
      setPinReason("");
      setShowPin(false);
      setResult({
        tone: saved.created ? "ok" : "warn",
        title: saved.created ? "Marcación autorizada" : "Ya existía",
        detail: `${name || pinEmployee} · PIN supervisor · ${eventType}`,
      });
    } catch (error) {
      setResult({
        tone: "bad",
        title: "PIN rechazado",
        detail: error instanceof Error ? error.message : "No autorizado",
      });
    } finally {
      setBusy(false);
      window.setTimeout(() => setResult(null), 4200);
    }
  }

  // Sin terminal activada no se monta la cámara ni se descarga la galería. Toda tablet se activa con el
  // usuario kiosco de su tienda y solo puede ocupar una tablet que el superadmin creó en Estructura.
  if (!binding) {
    if (!bindingChecked) return null;
    return <KioskLogin onActivated={setBinding} />;
  }

  return (
    <KioskFrame
      standalone={standalone}
      title={site ? site.name : loadError ? "Sin sede" : "Cargando sede…"}
      meta={`${clock} · ${enrolledCount} plantillas${loadError ? ` · ${loadError}` : ""}`}
      actions={
        <>
          <OfflineBadge online={online} queued={queued} syncing={syncing} />
        </>
      }
    >
      {/* Diseño «Quiosco · tablet 11" horizontal» (dic-2026): reloj, cámara grande y cuatro botones de marcación. */}
      <div className="kiosk-layout">
        <aside className="kiosk-side">
          <div className="kiosk-clock">
            <small>Punto de marcación</small>
            <strong>{site?.name ?? "—"}</strong>
            {(() => {
              // «12:51 p. m.»: la hora grande y el «p. m.» más pequeño, en una sola línea.
              const time = clock.split(", ").pop() ?? "";
              const m = /^(\S+)\s+(.+)$/.exec(time);
              return <big>{m ? <>{m[1]}<em>{m[2]}</em></> : time}</big>;
            })()}
            <span>{new Date().toLocaleDateString(LOCALE, { timeZone: TIMEZONE, weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
          </div>
          <div className="kiosk-card">
            <p className="muted">
              El reconocimiento es local: sin internet la marca se guarda en la tablet y se sincroniza al volver. El respaldo exige PIN de
              supervisor, colaborador y motivo.
            </p>
            <label className="muted" style={{ display: "block", marginTop: 4 }}>
              Tipo de evento
            </label>
            <select className="native-select" value={eventType} onChange={(e) => setEventType(e.target.value)}>
              {eventTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button type="button" className="punch-btn shade" style={{ width: "100%" }} onClick={() => setShowPin((v) => !v)}>
              Respaldo PIN supervisor
            </button>
            {showPin ? (
              <div className="form">
                <select className="native-select" value={pinEmployee} onChange={(e) => setPinEmployee(e.target.value)}>
                  <option value="">Colaborador</option>
                  {gallery.map((g) => (
                    <option key={g.employee.id} value={g.employee.id}>
                      {g.employee.name} · {g.employee.code}
                    </option>
                  ))}
                </select>
                <input className="search" placeholder="Motivo (obligatorio)" value={pinReason} onChange={(e) => setPinReason(e.target.value)} />
                <input className="search" type="password" placeholder="PIN supervisor" value={supervisorPin} onChange={(e) => setSupervisorPin(e.target.value)} />
                <button type="button" className="punch-btn in shade" disabled={busy} onClick={() => void punchWithPin()}>
                  Autorizar marcación
                </button>
              </div>
            ) : null}
          </div>
        </aside>
        <section className="kiosk-camera" ref={cameraRoot}>
          <WebcamPanel ready={modelsReady} onReadyChange={setModelsReady} error={cameraError} onError={setCameraError} hint="Rostro en el óvalo" />
        </section>
        <div className="kiosk-actions">
          <button
            className="kiosk-btn primary"
            disabled={busy || !modelsReady}
            onClick={() => {
              setEventType("IN");
              void punch("IN");
            }}
          >
            <LogIn className="size-6" />
            Entrada
          </button>
          {eventTypes.includes("BREAK_START") && (
            <button
              className="kiosk-btn"
              disabled={busy || !modelsReady}
              onClick={() => {
                setEventType("BREAK_START");
                void punch("BREAK_START");
              }}
            >
              <Utensils className="size-6" />
              Inicio almuerzo
            </button>
          )}
          {eventTypes.includes("BREAK_END") && (
            <button
              className="kiosk-btn"
              disabled={busy || !modelsReady}
              onClick={() => {
                setEventType("BREAK_END");
                void punch("BREAK_END");
              }}
            >
              <Utensils className="size-6" />
              Fin almuerzo
            </button>
          )}
          <button
            className="kiosk-btn dark"
            disabled={busy || !modelsReady}
            onClick={() => {
              setEventType("OUT");
              void punch("OUT");
            }}
          >
            <LogOut className="size-6" />
            Salida
          </button>
        </div>
      </div>
      {result && (
        <div className={`result-overlay ${result.tone}`} role="alertdialog">
          {result.tone === "bad" ? (
            <UserRoundX className="size-8" />
          ) : (
            <LogIn className="size-8" />
          )}
          <h2>{result.title}</h2>
          <p>{result.detail}</p>
        </div>
      )}
    </KioskFrame>
  );
}
