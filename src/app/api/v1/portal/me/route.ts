import { TIMEZONE } from "@/lib/config";
import { json, serverError } from "@/lib/http";
import { ownView, quincena } from "@/lib/portal";
import { verifyEmployeeToken } from "@/lib/session";
import { DomainError } from "@/lib/stores";
import { localDateTime } from "@/lib/workday";

export const runtime = "nodejs";

/**
 * Lo que el colaborador ve de sí mismo: ?periodo=actual|anterior (quincena 1–15 o 16–fin de mes).
 * Solo lectura y solo sus datos: el token de colaborador no sirve en ninguna otra ruta.
 */
export function GET(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const session = header.startsWith("Bearer ") ? verifyEmployeeToken(header.slice(7)) : null;
  if (!session) return json({ error: "Inicie sesión con su documento y PIN", code: "UNAUTHORIZED" }, 401, request);
  try {
    const today = localDateTime(new Date().toISOString(), TIMEZONE).date;
    const periodo = new URL(request.url).searchParams.get("periodo") === "anterior" ? -1 : 0;
    return json(ownView(session.employeeId, quincena(today, periodo)), 200, request);
  } catch (error) {
    if (error instanceof DomainError) return json({ error: error.message, code: error.code }, error.status, request);
    return serverError(error, request);
  }
}
