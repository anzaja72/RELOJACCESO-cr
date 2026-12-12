/**
 * IP pública del cliente según el proxy (Caddy o nginx ponen X-Forwarded-For / X-Real-IP); null sin proxy.
 * Es la IP de internet de la tienda, no la interna del equipo (192.168.x.x), que el navegador nunca envía.
 * Módulo aparte (sin next/server) para poder probarlo con node --test.
 */
export function clientIp(request: Request): string | null {
  const raw = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "";
  const ip = raw.replace(/^::ffff:/, "").slice(0, 64);
  return /^[0-9a-fA-F.:]+$/.test(ip) ? ip : null;
}
