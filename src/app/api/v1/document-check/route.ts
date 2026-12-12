import { query, withActor } from "@/lib/route";
import { checkDocument } from "@/lib/stores";

export const runtime = "nodejs";

/** ?doc=&exclude=<employeeId> → { duplicate: mensaje | null }. La ficha lo usa al salir del campo de cédula. */
export function GET(request: Request) {
  const q = query(request);
  return withActor(request, (actor) => checkDocument(actor, q("doc") ?? "", q("exclude")));
}
