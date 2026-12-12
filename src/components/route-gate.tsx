"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { blockedFor, isGuarded } from "@/components/app-shell";
import { getSessionUser, getToken } from "@/lib/client-session";

const noSubscribe = () => () => undefined;

/**
 * Va en el layout raíz. Si un perfil abre a mano una pantalla del menú que no tiene (p. ej. el coordinador en
 * Turnos o Auditoría, o un gerente en Configuración), vuelve a Inicio SIN que la pantalla llegue a montarse:
 * así no pide datos que la API le negaría (errores de permiso) ni reescribe la dirección.
 * La sesión vive en este navegador, por eso en las pantallas del menú la decisión se toma ya montado y mientras
 * tanto no se pinta nada. Inicio, login, kiosco, colaborador y docs pasan directo.
 */
export function RouteGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const guarded = isGuarded(pathname);
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  const user = mounted && guarded ? getSessionUser() : null;
  const blocked = Boolean(user && getToken() && blockedFor(pathname, user.role));

  useEffect(() => {
    if (blocked) router.replace("/");
  }, [blocked, router]);

  if (!guarded) return children;
  if (!mounted) return null;
  if (blocked) return <p className="muted" style={{ padding: 24 }}>Redirigiendo…</p>;
  return children;
}
