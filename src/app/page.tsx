"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  BarChart3,
  BellRing,
  CalendarDays,
  Clock,
  LayoutDashboard,
  LogIn,
  Settings,
  Smartphone,
  UserPlus,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { api, stores, type RegionSummary } from "@/lib/api-client";
import { getSessionUser, getToken } from "@/lib/client-session";
import { APP, LOCALE, TIMEZONE } from "@/lib/config";
import { ROLE_LABEL } from "@/lib/scope-label";
import { useBrand } from "@/components/brand-theme";
import { mondayOf } from "@/lib/planning";

/**
 * Inicio = portada con los módulos del sistema (diseño de octubre, restituido el 3-dic-2026) y, si los hay,
 * los pendientes del perfil (mallas por aprobar, novedades, alertas de cobertura para RR. HH.).
 * Cada perfil ve solo las tarjetas de las pantallas que puede abrir.
 * Sin sesión: dos puertas claras, la del personal administrativo y la del colaborador.
 */

type Alert = { id: string; type: string; message: string; created_at: string; acked: number; site_id: string | null };

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(new Date());
const when = (iso: string) =>
  new Date(iso).toLocaleString(LOCALE, { timeZone: TIMEZONE, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const MANAGERS = ["superadmin", "hr", "zone_manager", "site_manager"];

type Module = {
  href: string;
  badge: string;
  title: string;
  text: string;
  icon: typeof Clock;
  note: React.ReactNode;
  cta: string;
  roles: string[];
  tone?: "red" | "amber";
};

/** Tarjetas de los módulos, con los mismos nombres del menú. */
function modulesFor(role: string, present: number | null): Module[] {
  const all: Module[] = [
    {
      href: "/enroll",
      badge: "Alta",
      title: "Enrolar",
      text: "Muestras faciales de colaboradores, consentimiento de datos personales y auditoría visual de la captura.",
      icon: UserPlus,
      note: "3 capturas por persona",
      cta: "Nuevo registro",
      roles: [...MANAGERS, "operator"],
      tone: "amber",
    },
    {
      href: "/admin",
      badge: "Hoy",
      title: "Marcaciones",
      text: "Marcas en tiempo real, colaboradores presentes en turno, correcciones manuales y paquete de jornada.",
      icon: LayoutDashboard,
      note: present === null ? "Marcaciones del día" : <><i className="dot" />{present} con marcación hoy</>,
      cta: "Ver monitor",
      roles: [...MANAGERS, "operator", "auditor"],
      tone: "amber",
    },
    {
      href: "/planner",
      badge: "Semana",
      title: "Malla de turnos",
      text: "Turnos de la semana por tienda: el gerente la arma, el gerente de zona la aprueba y queda cerrada para medir puntualidad.",
      icon: CalendarDays,
      note: "Borrador, envío y aprobación",
      cta: "Abrir malla",
      roles: MANAGERS,
    },
    {
      href: "/hours",
      badge: "Quincena",
      title: "Horas",
      text: "Horas netas por persona y día contra la malla aprobada, con tardanzas, llegadas tempranas y días incompletos.",
      icon: Clock,
      note: "Semana y quincena",
      cta: "Revisar horas",
      roles: MANAGERS,
    },
    {
      href: "/novelties",
      badge: "Decidir",
      title: "Novedades",
      text: "Vacaciones, incapacidades, marcas en tienda no autorizada, entradas fuera de turno y semanas con exceso de horas.",
      icon: BellRing,
      note: "Aprobar o rechazar",
      cta: "Ver novedades",
      roles: MANAGERS,
    },
    {
      href: "/people",
      badge: "Equipo",
      title: "Personas",
      text: "Alta de personal, traslados entre tiendas y baja lógica manteniendo la trazabilidad.",
      icon: Users,
      note: "Ficha del maestro de empleados",
      cta: "Gestionar",
      roles: [...MANAGERS, "operator", "auditor"],
    },
    {
      href: "/reports",
      badge: "Reportes",
      title: "Reportes",
      text: "Tardanzas, ausentismo no justificado y omisión de salida, con horas extra y recargos. Exporta a CSV, XLSX y PDF.",
      icon: BarChart3,
      note: <span className="chips"><b>CSV</b><b>XLSX</b><b>PDF</b></span>,
      cta: "Exportar",
      roles: [...MANAGERS, "auditor"],
    },
    {
      href: "/settings",
      badge: "Ajustes",
      title: "Ajustes",
      text: "Roles de supervisor, retención de datos, alertas de descanso obligatorio y política regional.",
      icon: Settings,
      note: "Seguridad por roles",
      cta: "Configurar",
      roles: ["superadmin"],
    },
  ];
  return all.filter((m) => m.roles.includes(role));
}

function ModuleCard({ m, className = "mod-card" }: { m: Module; className?: string }) {
  const Icon = m.icon;
  return (
    <Link href={m.href} className={className}>
      <div className="mod-top">
        <span className={`mod-badge ${m.tone ?? ""}`}>{m.badge}</span>
        <span className="mod-icon"><Icon className="size-4" /></span>
      </div>
      <h4>{m.title}</h4>
      <p>{m.text}</p>
      <div className="mod-foot">
        <span className="mod-note">{m.note}</span>
        <span className="mod-cta">
          {m.cta} <ArrowRight className="size-3.5" />
        </span>
      </div>
    </Link>
  );
}

/** Sesión guardada en el navegador, como texto (estable entre lecturas); en el servidor, ninguna. */
const noSubscribe = () => () => undefined;
const sessionSnapshot = () => (getToken() ? JSON.stringify(getSessionUser()) : "null");

export default function HomePage() {
  const brand = useBrand();
  const raw = useSyncExternalStore(noSubscribe, sessionSnapshot, () => "pending");
  const user = raw === "pending" ? undefined : (JSON.parse(raw) as ReturnType<typeof getSessionUser>);
  const logged = user === undefined ? null : Boolean(user);
  const role = user?.role ?? "";
  const [summary, setSummary] = useState<RegionSummary | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [present, setPresent] = useState<number | null>(null);
  const [online, setOnline] = useState(true);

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
    const session = getSessionUser();
    if (!getToken() || !session) return;
    const day = today();
    // El resumen de mallas exige plan.view: el coordinador (operator) no lo tiene, así que no se pide.
    const seesPlans = session.role !== "operator";
    void Promise.allSettled([
      seesPlans ? stores.region(mondayOf(day)).then(setSummary) : Promise.resolve(),
      api.alerts().then((r) => setAlerts((r.alerts as Alert[]).filter((a) => !a.acked).slice(0, 8))),
      api
        .reports(new URLSearchParams({ day }).toString())
        .then((r) => setPresent(Number((r.totals as Record<string, number> | undefined)?.present ?? 0))),
    ]);
  }, []);

  async function ack(id: string) {
    await api.ackAlert(id).catch(() => undefined);
    setAlerts((list) => list.filter((a) => a.id !== id));
  }

  if (logged === false) {
    return (
      <AppShell title="Reloj" meta="Control de asistencia">
        <div className="home-doors">
          <Link href="/login" className="door shade">
            <LogIn className="size-6" />
            <strong>Personal administrativo</strong>
            <span>RR. HH., gerentes de zona, gerentes de tienda y coordinadores.</span>
            <em>Entrar <ArrowRight className="size-4" /></em>
          </Link>
          <Link href="/colaborador" className="door shade">
            <Smartphone className="size-6" />
            <strong>Colaboradores</strong>
            <span>Consulta tus marcaciones y tu malla de turnos desde el celular.</span>
            <em>Ver mis marcaciones <ArrowRight className="size-4" /></em>
          </Link>
        </div>
      </AppShell>
    );
  }

  const incomplete = summary?.zones.flatMap((z) => z.cities.flatMap((c) => c.sites)).reduce((n, s) => n + s.incomplete, 0) ?? 0;
  const coverage = alerts.filter((a) => a.type === "plan.coverage_gap");
  const others = alerts.filter((a) => a.type !== "plan.coverage_gap");
  const plans = summary?.pending.plans ?? [];
  const items = [
    plans.length > 0 && {
      key: "plans",
      count: plans.length,
      text: plans.length === 1 ? `Malla enviada por aprobar: ${plans[0].site}` : `Mallas enviadas por aprobar (${plans.map((p) => p.site).join(", ")})`,
      href: "/planner",
      cta: "Revisar",
      urgent: true,
    },
    (summary?.pending.urgent ?? 0) > 0 && {
      key: "urgent",
      count: summary!.pending.urgent,
      text: "Marcaciones en una tienda no autorizada, por decidir",
      href: "/novelties",
      cta: "Decidir",
      urgent: true,
    },
    (summary?.pending.excess ?? 0) > 0 && {
      key: "excess",
      count: summary!.pending.excess,
      text: "Semanas con horas por encima de la jornada, por autorizar",
      href: "/novelties",
      cta: "Revisar",
      urgent: false,
    },
    (summary?.pending.novelties ?? 0) - (summary?.pending.urgent ?? 0) - (summary?.pending.excess ?? 0) > 0 && {
      key: "novelties",
      count: summary!.pending.novelties - summary!.pending.urgent - summary!.pending.excess,
      text: "Otras novedades pendientes",
      href: "/novelties",
      cta: "Ver",
      urgent: false,
    },
    incomplete > 0 && {
      key: "incomplete",
      count: incomplete,
      text: "Fichas incompletas: sin cédula o tipo de jornada no se pueden programar",
      href: "/people",
      cta: "Completar",
      urgent: false,
    },
  ].filter(Boolean) as Array<{ key: string; count: number; text: string; href: string; cta: string; urgent: boolean }>;

  const modules = modulesFor(role, present);
  const pending = items.length > 0 || coverage.length > 0 || others.length > 0;

  // Diseño «barra de iconos» (dic-2026): encabezado con el perfil y la grilla de módulos de cuatro columnas.
  return (
    <AppShell
      title="Inicio"
      meta={`${APP.name} · ${brand?.name || "Control de asistencia"} · ${ROLE_LABEL[role as keyof typeof ROLE_LABEL] ?? role}`}
      chips={
        <span className={`count-chip ${online ? "" : "off"}`} title={online ? "Sistema en línea" : "Sin conexión: la cola offline guarda las marcas"}>
          <i style={online ? undefined : { background: "#b45309" }} />
          {online ? ROLE_LABEL[role as keyof typeof ROLE_LABEL] ?? "En línea" : "Sin conexión"}
        </span>
      }
    >
      <div className="home-wrap">
        <div className="mod-head">
          <div>
            <small>MÓDULOS DEL SISTEMA</small>
            <h3>Operación e inspección de turnos</h3>
          </div>
        </div>

        <div className="mod-grid mod-grid-4">
          {modules.map((m) => (
            <ModuleCard key={m.href} m={m} />
          ))}
        </div>

        {/* Pendientes del perfil: solo si hay algo que atender (las alertas de cobertura de RR. HH. salen aquí). */}
        {pending && (
          <section className="mod-card home-pending" aria-label="Pendientes">
            <div className="mod-head">
              <small>PENDIENTES</small>
              <h3>Lo que necesita su atención hoy</h3>
            </div>
            <ul className="todo-list">
              {items.map((item) => (
                <li key={item.key} className={item.urgent ? "todo urgent" : "todo"}>
                  <span className="todo-count">{item.count}</span>
                  <span className="todo-text">{item.text}</span>
                  <Link href={item.href} className="todo-cta">
                    {item.cta} <ArrowRight className="size-4" />
                  </Link>
                </li>
              ))}
              {[...coverage, ...others].map((a) => (
                <li key={a.id} className={a.type === "plan.coverage_gap" ? "todo urgent" : "todo"}>
                  <span className="todo-text">
                    {a.message}
                    <small className="muted"> · {when(a.created_at)}</small>
                  </span>
                  <Button variant="outline" className="shade" onClick={() => void ack(a.id)}>
                    Marcar revisada
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        
      </div>
    </AppShell>
  );
}
