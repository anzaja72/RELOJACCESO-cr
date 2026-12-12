import { parseJson } from "@/lib/http";
import { query, withActor } from "@/lib/route";
import { currentHoursBySite, deleteSiteWeekHours, listSiteHours, setSiteHours, setSiteWeekHours } from "@/lib/stores";

export const runtime = "nodejs";

/**
 * Horario de las tiendas.
 * GET ?siteId=…  → horarios semanales de la tienda (vigente y programados).
 * GET            → horario vigente hoy de cada tienda del alcance.
 */
export function GET(request: Request) {
  return withActor(request, (actor) => {
    const siteId = query(request)("siteId");
    return siteId ? listSiteHours(siteId, actor) : { current: currentHoursBySite(actor) };
  });
}

/**
 * Horario por día de la semana con vigencia (7-dic-2026): { siteId, effectiveFrom, days: [{ weekday 1-7, opensHm, closesHm, closed }] }.
 * Formato anterior (un solo horario para todos los días): { siteId, opensHm, closesHm }.
 */
export function PUT(request: Request) {
  return withActor(request, async (actor) => {
    const body = await parseJson<{ siteId?: string; opensHm?: string; closesHm?: string; effectiveFrom?: string; days?: unknown }>(request);
    if (body.days !== undefined) return setSiteWeekHours(body.siteId ?? "", body.effectiveFrom ?? "", body.days, actor);
    return { site: setSiteHours(body.siteId ?? "", body.opensHm ?? "", body.closesHm ?? "", actor) };
  });
}

/** Borra un horario semanal que todavía no rige: ?siteId=…&from=AAAA-MM-DD. */
export function DELETE(request: Request) {
  return withActor(request, (actor) => {
    const q = query(request);
    return deleteSiteWeekHours(q("siteId") ?? "", q("from") ?? "", actor);
  });
}
