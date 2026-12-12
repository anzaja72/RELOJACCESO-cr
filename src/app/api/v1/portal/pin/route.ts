import { parseJson } from "@/lib/http";
import { issuePortalPin } from "@/lib/portal";
import { withActor } from "@/lib/route";

export const runtime = "nodejs";

/** { employeeId } → PIN nuevo de «Mis marcaciones» (se muestra una sola vez). RR. HH., gerente de zona o gerente de tienda de su alcance. */
export function POST(request: Request) {
  return withActor(request, async (actor) => {
    const body = await parseJson<{ employeeId?: string }>(request);
    return issuePortalPin(String(body.employeeId ?? ""), actor);
  });
}
