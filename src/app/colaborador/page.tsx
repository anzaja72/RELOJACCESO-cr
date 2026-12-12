"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useBrand } from "@/components/brand-theme";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { APP, LOCALE, TIMEZONE } from "@/lib/config";

/**
 * «Mis marcaciones»: el colaborador ve desde su celular su malla aprobada y sus marcas de la quincena.
 * Solo lectura. Marcar sigue siendo solo en la tablet de la tienda.
 */

type Day = {
  date: string;
  planned: { kind: string; startHm: string | null; endHm: string | null; lunchMin: number | null } | null;
  marks: { in: string | null; lunchOut: string | null; lunchIn: string | null; out: string | null };
  workedMin: number | null;
  lateMin: number;
  earlyMin: number;
  incidents: string[];
};
type View = { employee: { name: string; code: string }; from: string; to: string; workedMin: number; days: Day[] };

const KEY = "reloj.mi.token";
const INCIDENT: Record<string, string> = {
  sin_entrada: "Falta la entrada",
  sin_salida: "Falta la salida",
  almuerzo_ausente: "Sin marca de almuerzo",
  almuerzo_incompleto: "Almuerzo incompleto",
  almuerzo_diferente: "Almuerzo distinto al programado",
  marca_repetida: "Marca repetida",
};

function readToken() {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}
/** Otra pestaña que entra o sale actualiza esta. */
function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}
function writeToken(token: string | null) {
  try {
    if (token) sessionStorage.setItem(KEY, token);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* sin almacenamiento: la sesión dura lo que la pestaña */
  }
}

const hours = (min: number | null) => (min == null ? "—" : `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")} h`);
const dayLabel = (date: string) => {
  const text = new Date(`${date}T12:00:00`).toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" });
  return text.charAt(0).toUpperCase() + text.slice(1);
};
/** Hoy en Colombia (AAAA-MM-DD): los días que aún no llegan no se listan. */
const todayCo = () => new Date().toLocaleDateString("en-CA", { timeZone: TIMEZONE });
const range = (v: View) => `${dayLabel(v.from)} al ${dayLabel(v.to)}`;
/** «Burger King Colombia» → «BK»; «Andrea Ortiz (demo)» → «AO». */
const initials = (text: string) =>
  text
    .replace(/\(.*?\)/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

type Tone = "neutral" | "ok" | "late" | "warn" | "live";
/** Estado del día en una palabra: lo primero que el colaborador quiere saber. */
function dayStatus(d: Day, today: string): { text: string; tone: Tone } | null {
  const marked = Boolean(d.marks.in || d.marks.out);
  if (!marked) {
    if (d.planned?.kind === "descanso") return { text: "Descanso", tone: "neutral" };
    if (d.planned?.kind === "novedad") return { text: "Novedad", tone: "neutral" };
    return { text: "Sin marcas", tone: d.planned?.kind === "turno" && d.date < today ? "warn" : "neutral" };
  }
  if (d.date === today && d.marks.in && !d.marks.out) return { text: "En turno", tone: "live" };
  if (d.planned?.kind === "descanso") return { text: "Marcó en descanso", tone: "warn" };
  if (d.planned?.kind === "novedad") return { text: "Marcó con novedad", tone: "warn" };
  if (d.lateMin > 0) return { text: `${d.lateMin}′ tarde`, tone: "late" };
  if (d.earlyMin > 0) return { text: `${d.earlyMin}′ antes`, tone: "ok" };
  if (d.planned?.kind === "turno") return { text: "A tiempo", tone: "ok" };
  return null;
}

function arrival(d: Day) {
  if (!d.marks.in || d.planned?.kind !== "turno") return "—";
  if (d.lateMin > 0) return `${d.lateMin}′ tarde`;
  if (d.earlyMin > 0) return `${d.earlyMin}′ antes`;
  return "A tiempo";
}

function shiftText(p: Day["planned"]) {
  if (!p) return "—";
  if (p.kind === "turno") return `${p.startHm ?? "?"}–${p.endHm ?? "?"}`;
  return p.kind === "descanso" ? "Descanso" : "Novedad";
}

function Field({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={strong ? "strong" : undefined}>{value}</dd>
    </div>
  );
}

function DayCard({ d, today }: { d: Day; today: string }) {
  const status = dayStatus(d, today);
  const marked = Boolean(d.marks.in || d.marks.out);
  // Hoy todavía puede estar trabajando: no se avisa la salida que falta.
  const incidents = d.incidents.filter((i) => !(i === "sin_salida" && d.date === today));
  const partial = d.incidents.some((i) => (i === "sin_salida" && d.date !== today) || i === "sin_entrada");
  // Días sin turno ni marcas: solo la fecha y su estado, sin una tabla de guiones.
  const quiet = !marked && d.planned?.kind !== "turno";
  return (
    <article className={quiet ? "collab-card quiet" : "collab-card"}>
      <header className="collab-day">
        <div>
          <h2>{dayLabel(d.date)}</h2>
          {d.planned?.kind === "turno" && d.planned.lunchMin ? <p>Almuerzo programado de {d.planned.lunchMin} min</p> : null}
        </div>
        {status && <span className={`collab-badge ${status.tone}`}>{status.text}</span>}
      </header>
      {quiet ? (
        d.planned?.kind === "novedad" && <p className="collab-quiet">Vacaciones, incapacidad u otra novedad registrada por tu tienda.</p>
      ) : (
        <dl className="collab-grid">
          <Field label="Turno" value={shiftText(d.planned)} />
          <Field label="Horas" value={<>{hours(d.workedMin)}{partial && d.workedMin != null && <small> parcial</small>}</>} strong />
          <Field label="Llegada" value={arrival(d)} />
          <Field label="Entrada" value={d.marks.in ?? "—"} />
          <Field label="Sale almuerzo" value={d.marks.lunchOut ?? "—"} />
          <Field label="Regresa" value={d.marks.lunchIn ?? "—"} />
          <div className="collab-out">
            <dt>Salida</dt>
            <dd>{d.marks.out ?? (d.date === today && d.marks.in ? "Aún no" : "—")}</dd>
          </div>
        </dl>
      )}
      {incidents.length > 0 && (
        <div className="collab-tags">
          {incidents.map((i) => (
            <span key={i} className="collab-badge warn">{INCIDENT[i] ?? i}</span>
          ))}
        </div>
      )}
    </article>
  );
}

export default function MisMarcaciones() {
  const brand = useBrand();
  const stored = useSyncExternalStore(subscribe, readToken, () => null);
  // Lo que pasa en esta pestaña (entrar o salir) manda sobre lo guardado.
  const [override, setOverride] = useState<string | null | undefined>(undefined);
  const token = override === undefined ? stored : override;
  const setToken = (value: string | null) => {
    writeToken(value);
    setOverride(value);
  };
  const [documento, setDocumento] = useState("");
  const [pin, setPin] = useState("");
  const [periodo, setPeriodo] = useState<"actual" | "anterior">("actual");
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch(`/api/v1/portal/me?periodo=${periodo}`, { headers: { authorization: `Bearer ${token}` } })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.status === 401 || res.status === 403) {
          setToken(null);
          setView(null);
          setError("Tu sesión terminó. Vuelve a entrar.");
          return;
        }
        if (!res.ok) throw new Error(data.error || "No se pudo cargar");
        setView(data as View);
        setError(null);
      })
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : "No se pudo cargar"));
    return () => {
      cancelled = true;
    };
  }, [token, periodo]);

  async function login() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/portal/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ documento, pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "No se pudo entrar");
      setToken(data.token);
      setPin("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo entrar");
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    setToken(null);
    setView(null);
  }

  const today = todayCo();
  const days = view ? view.days.filter((d) => d.date <= today).reverse() : [];
  const late = days.filter((d) => d.lateMin > 0).length;

  return (
    <main className="collab">
      <header className="collab-head">
        <div className="collab-brand">
          {brand?.logo ? (
            // data URL de la marca: next/image no aporta nada aquí
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.logo} alt={brand.name || "Logo"} />
          ) : (
            <span aria-hidden="true">{initials(brand?.name || APP.name) || "RC"}</span>
          )}
          <small>{APP.name} · Colaborador</small>
        </div>
        <h1>Mis marcaciones</h1>
        <p>Consulta tu malla de turnos y tus marcas. Para marcar, usa la tablet de la tienda.</p>
      </header>

      {!token && (
        <section className="collab-card collab-login" aria-label="Entrar">
          <Label htmlFor="doc">Número de documento</Label>
          <Input id="doc" inputMode="numeric" autoComplete="username" value={documento} onChange={(e) => setDocumento(e.target.value)} />
          <Label htmlFor="pin">PIN de 6 dígitos</Label>
          <Input
            id="pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void login()}
          />
          <Button className="collab-primary" disabled={busy || !documento || !pin} onClick={() => void login()}>
            {busy ? "Entrando…" : "Entrar"}
          </Button>
          {error && <p className="err-text" role="alert">{error}</p>}
          <p className="collab-hint">¿No tienes PIN? Pídeselo a tu gerente de tienda.</p>
        </section>
      )}

      {token && error && <p className="err-text" role="alert">{error}</p>}
      {token && !view && !error && <p className="collab-hint">Cargando tus marcas…</p>}

      {token && view && (
        <>
          <section className="collab-card collab-user">
            <span className="collab-avatar" aria-hidden="true">{initials(view.employee.name)}</span>
            <strong>{view.employee.name}</strong>
            <button type="button" onClick={logout}>Salir</button>
          </section>
          <div className="collab-tabs" role="tablist" aria-label="Quincena">
            {(["actual", "anterior"] as const).map((p) => (
              <button key={p} type="button" role="tab" aria-selected={periodo === p} onClick={() => setPeriodo(p)}>
                {p === "actual" ? "Esta quincena" : "Quincena anterior"}
              </button>
            ))}
          </div>
          <p className="collab-summary">
            {range(view)} · <strong>{hours(view.workedMin)}</strong> trabajadas
            {late > 0 && <> · <strong>{late === 1 ? "1 llegada tarde" : `${late} llegadas tarde`}</strong></>}
          </p>
          <div className="collab-list">
            {days.map((d) => (
              <DayCard key={d.date} d={d} today={today} />
            ))}
            {days.length === 0 && <p className="collab-hint">Esta quincena todavía no tiene días.</p>}
          </div>
          <p className="collab-foot">Si algo no coincide, avísale a tu gerente de tienda. Tú no puedes cambiar tus marcas desde aquí.</p>
        </>
      )}
    </main>
  );
}
