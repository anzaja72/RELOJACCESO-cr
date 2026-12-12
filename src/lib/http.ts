import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";

export { clientIp };

export function requestId(request?: Request) {
  return request?.headers.get("x-request-id") || crypto.randomUUID();
}

export function json(data: unknown, status = 200, request?: Request) {
  const id = requestId(request);
  const res = NextResponse.json(data, { status });
  res.headers.set("X-Request-Id", id);
  return res;
}

export function badRequest(message: string, extra?: Record<string, unknown>, request?: Request) {
  return json({ error: message, ...extra }, 400, request);
}

/** Errores de la base de datos: nunca se muestran tal cual (antes salía «UNIQUE constraint failed…» en pantalla). */
const DB_ERROR = /(SQLITE_|constraint failed|no such (table|column)|database is locked)/i;

export function serverError(error: unknown, request?: Request) {
  const raw = error instanceof Error ? error.message : "Error interno";
  // Errores de negocio (DomainError y similares) con su código 4xx: no son fallas del servidor
  // y el kiosco no debe guardarlos para reintentar.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return json({ error: raw, code: (error as { code?: string }).code ?? "VALIDATION" }, status, request);
  }
  if (DB_ERROR.test(raw)) {
    console.error("[db]", raw);
    const message = /UNIQUE constraint failed/i.test(raw)
      ? "Ese dato ya existe en otro registro. Revise el código o la identificación e intente de nuevo."
      : "No se pudo guardar por un error interno. Intente de nuevo; si sigue, avise a soporte.";
    return json({ error: message, code: /UNIQUE/i.test(raw) ? "DUPLICATE" : "INTERNAL" }, /UNIQUE/i.test(raw) ? 409 : 500, request);
  }
  return json({ error: raw }, 500, request);
}

export function parseJson<T>(request: Request): Promise<T> {
  return request.json() as Promise<T>;
}

const hits = new Map<string, number[]>();

export function rateLimit(request: Request, limit = 80, windowMs = 60_000) {
  // Contador por IP *y ruta*: las marcaciones de un kiosco no deben gastar el cupo de login.
  const key = `${new URL(request.url).pathname}|${clientIp(request) ?? "local"}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  if (recent.length > limit) {
    return json({ error: "Demasiadas solicitudes" }, 429, request);
  }
  return null;
}
