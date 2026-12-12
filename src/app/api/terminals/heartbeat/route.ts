import { isKioskDenied, isResponse, kioskTerminalId, requireKiosk, resolveKioskSite } from "@/lib/auth";
import { heartbeat } from "@/lib/db";
import { badRequest, clientIp, json, parseJson, serverError } from "@/lib/http";
import { kioskGalleryVersion } from "@/lib/stores";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const caller = requireKiosk(request);
  if (isKioskDenied(caller)) return caller;
  // Solo una tablet activada envía latidos; con sesión de usuario no hay tablet que actualizar.
  if (caller.kind !== "terminal") return json({ ok: true, ignored: true });
  try {
    const body = await parseJson<{
      id?: string;
      siteId?: string;
      label?: string;
      userAgent?: string;
      path?: string;
    }>(request);
    body.id = kioskTerminalId(caller, body.id);
    const resolvedSite = resolveKioskSite(request, caller, body.siteId);
    if (isResponse(resolvedSite)) return resolvedSite;
    body.siteId = resolvedSite.site;
    if (!body.id || !body.siteId) {
      return badRequest("id y siteId son obligatorios");
    }
    heartbeat({
      id: body.id,
      siteId: body.siteId,
      userAgent: body.userAgent || "unknown",
      path: body.path || "/kiosk",
      ip: clientIp(request),
    });
    // Huella de la galería: si cambió (enrolamiento, baja, autorización), el kiosco la vuelve a descargar.
    return json({ ok: true, galleryVersion: kioskGalleryVersion(body.siteId) });
  } catch (error) {
    return serverError(error);
  }
}
