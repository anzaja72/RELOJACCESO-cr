import { requireActor } from "@/lib/auth";
import { filterBySite } from "@/lib/scope";
import { listTerminals, sitesWithKioskUser } from "@/lib/db";
import { json } from "@/lib/http";

export const runtime = "nodejs";

export function GET(request: Request) {
  const actor = requireActor(request);
  if (actor instanceof Response) return actor;
  // kioskSites: tiendas con usuario kiosco, para que el superadmin cambie su contraseña desde Dispositivos.
  return json({
    terminals: filterBySite(actor, listTerminals(), (t) => t.siteId),
    kioskSites: actor.role === "superadmin" ? sitesWithKioskUser() : [],
  });
}
