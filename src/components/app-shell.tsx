"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Banknote,
  BarChart3,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Home,
  LayoutGrid,
  LogIn,
  LogOut,
  Menu,
  Settings,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "@/lib/api-client";
import { clearSession, getSessionUser, getToken } from "@/lib/client-session";
import { ROLE_LABEL, scopeLabel } from "@/lib/scope-label";
import { useBrand } from "@/components/brand-theme";
import { APP } from "@/lib/config";

type Role = "superadmin" | "hr" | "zone_manager" | "site_manager" | "operator" | "auditor";
const ALL: Role[] = ["superadmin", "hr", "zone_manager", "site_manager", "operator", "auditor"];
const MANAGERS: Role[] = ["superadmin", "hr", "zone_manager", "site_manager", "auditor"];
const LEADS: Role[] = ["superadmin", "hr", "zone_manager", "site_manager"];
const REGION: Role[] = ["superadmin", "hr", "zone_manager"];
const PAYROLL: Role[] = ["superadmin", "hr"];

/** Quien no tiene el rol no ve el enlace y, si abre la dirección a mano, vuelve a Inicio (RouteGate). */
type Item = { href: string; label: string; roles: Role[] };
type Group = { id: string; label: string; icon: typeof Home; href?: string; roles?: Role[]; items?: Item[] };

/**
 * Menú por grupos (diseño «barra de iconos», dic-2026). Cada perfil ve solo lo que usa.
 * Es orientación, no seguridad: la API sigue aplicando los permisos de cada acción.
 */
const GROUPS: Group[] = [
  { id: "inicio", label: "Inicio", icon: Home, href: "/", roles: ALL },
  {
    id: "operacion",
    label: "Operación",
    icon: LayoutGrid,
    items: [
      { href: "/structure", label: "Tiendas", roles: REGION },
      { href: "/novelties", label: "Novedades", roles: MANAGERS },
      { href: "/planner", label: "Turnos", roles: MANAGERS },
      { href: "/hours", label: "Horas laboradas", roles: MANAGERS },
      { href: "/admin", label: "Marcaciones", roles: ALL },
    ],
  },
  {
    id: "personal",
    label: "Personal",
    icon: Users,
    items: [
      { href: "/people", label: "Colaboradores", roles: ALL },
      { href: "/enroll", label: "Enrolamiento biométrico", roles: ["superadmin", "hr", "zone_manager", "site_manager", "operator"] },
      { href: "/access", label: "Accesos y traslados", roles: LEADS },
      { href: "/access/historial", label: "Historial de autorizaciones", roles: LEADS },
    ],
  },
  {
    id: "admin",
    label: "Administración",
    icon: BarChart3,
    items: [
      { href: "/reports", label: "Reportes", roles: MANAGERS },
      { href: "/region", label: "Reportes gerenciales", roles: REGION },
      { href: "/devices", label: "Dispositivos", roles: REGION },
      { href: "/audit", label: "Auditoría", roles: ["superadmin", "hr", "zone_manager", "auditor"] },
    ],
  },
  {
    id: "nomina",
    label: "Parametrización de nómina",
    icon: Banknote,
    // Nómina solo para superadmin y RR. HH.: los demás perfiles no la ven ni en consulta (la API también lo exige).
    items: [
      { href: "/nomina/conceptos", label: "Conceptos de nómina", roles: PAYROLL },
      { href: "/nomina/consolidado", label: "Consolidado de horas", roles: PAYROLL },
    ],
  },
  {
    id: "config",
    label: "Configuración",
    icon: Settings,
    items: [
      { href: "/settings", label: "Ajustes del sistema", roles: ["superadmin"] },
      { href: "/docs", label: "API", roles: ["superadmin"] },
    ],
  },
  { id: "ia", label: "Asistente IA", icon: Bot, href: "/ai", roles: LEADS },
];

// Pantallas que no exigen sesión: inicio, login, kiosco (usa token de terminal) y docs.
const PUBLIC_PATHS = ["/", "/login", "/kiosk", "/docs"];

function isPublic(pathname: string) {
  return PUBLIC_PATHS.some((p) => (p === "/" ? pathname === "/" : pathname.startsWith(p)));
}

/** El enlace más específico que coincide con la ruta (/access/historial no enciende también /access). */
function matchHref(pathname: string, hrefs: string[]) {
  return hrefs.filter((h) => (h === "/" ? pathname === "/" : pathname === h || pathname.startsWith(`${h}/`))).sort((a, b) => b.length - a.length)[0] ?? null;
}

/** Grupos y enlaces visibles para un rol. */
function visibleGroups(role: Role | null) {
  if (!role) return [];
  return GROUPS.map((g) => ({ ...g, items: g.items?.filter((i) => i.roles.includes(role)) }))
    .filter((g) => (g.href ? (g.roles ?? ALL).includes(role) : (g.items?.length ?? 0) > 0));
}

/** Cada pantalla del menú con los perfiles que la tienen (las de acceso público no cuentan). */
const GUARDED = GROUPS.flatMap((g) => [
  ...(g.href && g.href !== "/" ? [{ href: g.href, roles: g.roles ?? ALL }] : []),
  ...(g.items ?? []).map((i) => ({ href: i.href, roles: i.roles })),
]).filter((r) => !isPublic(r.href));

/** La pantalla del menú que corresponde a la ruta: la más específica (/access/historial antes que /access). */
function guardFor(pathname: string) {
  return GUARDED.filter((r) => pathname === r.href || pathname.startsWith(`${r.href}/`)).sort((a, b) => b.href.length - a.href.length)[0] ?? null;
}

/** ¿Es una pantalla del menú? (RouteGate solo espera la sesión en estas.) */
export function isGuarded(pathname: string) {
  return guardFor(pathname) !== null;
}

/**
 * ¿Este perfil abre a mano una pantalla que no está en su menú? Entonces vuelve a Inicio (RouteGate, en el
 * layout raíz, y este mismo shell). Así el menú y lo que se puede abrir coinciden para todos los perfiles.
 */
export function blockedFor(pathname: string, role: string) {
  const guard = guardFor(pathname);
  return guard !== null && !guard.roles.includes(role as Role);
}

/** Grupo y título del menú para una ruta (para la ruta de migas de cada pantalla). */
export function crumbFor(pathname: string) {
  const hrefs = GROUPS.flatMap((g) => (g.href ? [g.href] : (g.items ?? []).map((i) => i.href)));
  const href = matchHref(pathname, hrefs);
  const group = GROUPS.find((g) => g.href === href || g.items?.some((i) => i.href === href));
  return group && !group.href ? group.label : null;
}

const RAIL_KEY = "reloj.rail";
const noSubscribe = () => () => undefined;
const readRail = () => {
  try {
    return window.localStorage.getItem(RAIL_KEY) ?? "";
  } catch {
    return "";
  }
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

export function AppShell({
  title,
  meta,
  actions,
  chips,
  crumb,
  children,
}: {
  title: string;
  meta?: string;
  actions?: React.ReactNode;
  /** Contadores o etiquetas junto al título (p. ej. «48 personas»). */
  chips?: React.ReactNode;
  /** Grupo del menú en la ruta de migas; por defecto se deduce de la dirección. */
  crumb?: string | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const brand = useBrand();
  const [user, setUser] = useState<ReturnType<typeof getSessionUser>>(null);
  const [allowed, setAllowed] = useState(isPublic(pathname));
  const [scope, setScope] = useState<string | null>(null);
  // Barra lateral: compacta (solo íconos) o ampliada; se recuerda en este navegador.
  const stored = useSyncExternalStore(noSubscribe, readRail, () => "");
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const expanded = expandedOverride ?? stored === "open";
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  // En el celular el menú va plegado detrás de un botón.
  const [menuOpen, setMenuOpen] = useState(false);

  const role = (user?.role as Role | undefined) ?? null;
  const groups = visibleGroups(role);
  const allHrefs = groups.flatMap((g) => (g.href ? [g.href] : (g.items ?? []).map((i) => i.href)));
  const activeHref = matchHref(pathname, allHrefs);
  const activeGroup = groups.find((g) => g.href === activeHref || g.items?.some((i) => i.href === activeHref))?.id ?? null;
  const shownGroup = openGroup ?? activeGroup;
  const section = crumb === undefined ? crumbFor(pathname) : crumb;

  function setExpanded(value: boolean) {
    setExpandedOverride(value);
    try {
      window.localStorage.setItem(RAIL_KEY, value ? "open" : "closed");
    } catch {
      /* sin almacenamiento: se recuerda solo en esta pantalla */
    }
  }

  useEffect(() => {
    const session = getSessionUser();
    setUser(session);
    if (session && getToken() && blockedFor(pathname, session.role as Role)) {
      setAllowed(false);
      router.replace("/");
      return;
    }
    if (isPublic(pathname) || getToken()) {
      setAllowed(true);
      return;
    }
    setAllowed(false);
    const next = window.location.pathname + window.location.search;
    router.replace(`/login?next=${encodeURIComponent(next)}`);
  }, [pathname, router]);

  // Qué sedes ve este usuario: se muestra junto a la sesión para que el alcance sea visible.
  useEffect(() => {
    const session = getSessionUser();
    if (!session || !getToken()) return;
    void api
      .mySites()
      .then(({ sites, zones }) => setScope(scopeLabel(session, sites, zones)))
      .catch(() => undefined);
  }, [pathname]);

  const wide = expanded || menuOpen;

  return (
    <div className={`shell ${expanded ? "rail-wide" : "rail-compact"}`}>
      <aside className={`rail ${menuOpen ? "open" : ""}`}>
        <div className="rail-brand" data-brand-mark>
          {brand?.logo ? (
            // data URL del cliente: next/image no aporta nada aquí
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.logo} alt={brand.name || "Logo"} className="rail-logo" />
          ) : (
            <span className="rail-avatar" title={brand?.name || APP.name}>
              {initials(brand?.name || APP.name) || "RC"}
            </span>
          )}
          <div className="rail-text">
            <strong>{APP.name}</strong>
            <small>{brand?.name || "Control de asistencia"}</small>
          </div>
          {groups.length > 0 && (
            <button
              type="button"
              className="rail-toggle"
              aria-expanded={menuOpen}
              aria-controls="rail-nav"
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
              {menuOpen ? "Cerrar" : "Menú"}
            </button>
          )}
        </div>
        {groups.length > 0 && (
          <button
            type="button"
            className="rail-collapse"
            onClick={() => setExpanded(!expanded)}
            aria-label={expanded ? "Contraer menú" : "Ampliar menú"}
            title={expanded ? "Contraer menú" : "Ampliar menú"}
          >
            {expanded ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
          </button>
        )}
        <nav id="rail-nav" className="rail-nav" aria-label="Menú principal">
          {groups.map((g) => {
            const Icon = g.icon;
            const isActive = activeGroup === g.id;
            if (g.href) {
              return (
                <Link
                  key={g.id}
                  href={g.href}
                  title={g.label}
                  className={`rail-cat ${isActive ? "active" : ""}`}
                  onClick={() => setMenuOpen(false)}
                >
                  <Icon className="size-[18px]" />
                  <span className="rail-text">{g.label}</span>
                </Link>
              );
            }
            const open = wide && shownGroup === g.id;
            return (
              <div key={g.id} className="rail-group">
                <button
                  type="button"
                  title={g.label}
                  aria-expanded={open}
                  className={`rail-cat ${isActive ? "active" : ""}`}
                  onClick={() => {
                    if (!wide) {
                      setExpanded(true);
                      setOpenGroup(g.id);
                    } else setOpenGroup(open ? "" : g.id);
                  }}
                >
                  <Icon className="size-[18px]" />
                  <span className="rail-text">{g.label}</span>
                  <ChevronDown className={`rail-text rail-chevron size-4 ${open ? "up" : ""}`} />
                </button>
                {open && (
                  <div className="rail-sub">
                    {g.items!.map((i) => (
                      <Link
                        key={i.href}
                        href={i.href}
                        className={`rail-link ${activeHref === i.href ? "active" : ""}`}
                        onClick={() => setMenuOpen(false)}
                      >
                        {i.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        {/* La sesión vive en la barra lateral, que no se mueve al cambiar de pantalla. */}
        <div className="rail-session">
          {user ? (
            <>
              <button
                type="button"
                className="rail-user"
                title={`${user.name} · ${ROLE_LABEL[user.role] ?? user.role}`}
                onClick={() => !wide && setExpanded(true)}
              >
                <span className="rail-user-avatar">{initials(user.name)}</span>
                <span className="rail-text">
                  <strong>{user.name}</strong>
                  <small>
                    {ROLE_LABEL[user.role] ?? user.role}
                    {scope ? ` · ${scope}` : ""}
                  </small>
                </span>
              </button>
              <button
                type="button"
                className="rail-logout"
                title="Cerrar sesión"
                onClick={() => {
                  clearSession();
                  setUser(null);
                  router.push("/login");
                }}
              >
                <LogOut className="size-4" />
                <span className="rail-text">Cerrar sesión</span>
              </button>
            </>
          ) : (
            <Link href="/login" className="rail-cat" title="Entrar">
              <LogIn className="size-[18px]" />
              <span className="rail-text">Entrar</span>
            </Link>
          )}
        </div>
      </aside>
      <section className="canvas">
        <header className="canvas-bar">
          <div className="canvas-title">
            <h1>
              {section ? (
                <>
                  <span className="crumb">{section}</span>
                  <span className="crumb-sep">/</span>
                </>
              ) : null}
              {title}
            </h1>
            {meta ? <p>{meta}</p> : null}
          </div>
          {(chips || actions) && (
            <div className="canvas-actions">
              {chips}
              {actions}
            </div>
          )}
        </header>
        <div className="canvas-body">{allowed ? children : <p className="muted">Redirigiendo…</p>}</div>
      </section>
    </div>
  );
}
