import { badRequest, json, parseJson, rateLimit, serverError } from "@/lib/http";
import { portalLogin } from "@/lib/portal";
import { signEmployeeToken } from "@/lib/session";

export const runtime = "nodejs";

/**
 * «Mis marcaciones»: { documento, pin } → token de colaborador (12 h), que solo sirve para /api/v1/portal/me.
 * Mismo mensaje si el documento no existe, no tiene PIN o el PIN no coincide. Límite: 10 intentos por minuto e IP.
 */
export async function POST(request: Request) {
  const limited = rateLimit(request, 10);
  if (limited) return limited;
  try {
    const body = await parseJson<{ documento?: string; pin?: string }>(request);
    if (!body.documento || !body.pin) return badRequest("Documento y PIN son obligatorios", { code: "VALIDATION" }, request);
    const employeeId = portalLogin(body.documento, body.pin);
    if (!employeeId) return json({ error: "Documento o PIN incorrectos", code: "INVALID_CREDENTIALS" }, 401, request);
    return json({ token: signEmployeeToken(employeeId) }, 200, request);
  } catch (error) {
    if (error instanceof SyntaxError) return badRequest("JSON inválido", { code: "VALIDATION" }, request);
    return serverError(error, request);
  }
}
