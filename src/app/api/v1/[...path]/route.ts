import { readFileSync } from "node:fs";
import path from "node:path";
import { ulid } from "ulidx";
import {
  isKioskDenied,
  isResponse,
  kioskTerminalId,
  resolveKioskSite,
  readActor,
  requireKiosk,
  requireActor,
  requireAdmin,
  requireApprover,
  requireWrite,
  type Actor,
} from "@/lib/auth";
import { APP, DUPLICATE_COOLDOWN_MS, TIMEZONE } from "@/lib/config";
import {
  applyRetention,
  dumpMasters,
  enableTotp,
  ensureOfflineAlerts,
  eventTypes,
  findUserByEmail,
  findUserById,
  getSetting,
  incrementalsPunches,
  integrityReport,
  insertAlert,
  insertCorrection,
  insertManualPunch,
  insertException,
  insertEnrollmentAudit,
  listAlerts,
  listCorrections,
  listCountries,
  listContracts,
  listEmployeesScoped,
  listEnrollmentAudit,
  listExceptions,
  listSchedules,
  listSettings,
  listShifts,
  listSitesScoped,
  listUsersPublic,
  listZones,
  reportDashboard,
  reportForDay,
  retentionDays,
  sendMonthlyReport,
  setSetting,
  setSupervisorPin,
  siteIdsForScope,
  toSession,
  todayLocal,
  upsertContract,
  upsertSchedule,
  upsertShift,
  verifySupervisorPin,
  ackAlert,
  CorrectionWindowError,
} from "@/lib/db-ops";
import {
  activateTerminal,
  createTerminal,
  TerminalUnavailableError,
  createEmployee,
  createCountry,
  createSite,
  createZone,
  updateCountry,
  updateSite,
  employeePunchableAtSite,
  getDb,
  getEmployee,
  listPunches,
  listSites,
  listTerminals,
  listEmployees,
  patchEmployee,
  recentDuplicate,
  recordEvent,
  renameTerminal,
  revokeTerminal,
  createUser,
  resetUserPassword,
  setUserActive,
  UserError,
  setKioskPassword,
  statsTodayForSites,
} from "@/lib/db";
import { badRequest, clientIp, json, parseJson, rateLimit, serverError } from "@/lib/http";
import { isHex, isLogo, parseBrand } from "@/lib/brand";
import { buildDossier } from "@/lib/dossier";
import { allowedSiteIds, filterBySite, requireEmployeeAccess, requireReader, requireSuperadmin, siteInScope } from "@/lib/scope";
import { settingsError } from "@/lib/settings-validation";
import { toCsv, toSimplePdf, toXlsx, zipStore } from "@/lib/pack";
import {
  canApprove,
  newTotpSecret,
  signTerminalToken,
  signToken,
  TERMINAL_TOKEN_HOURS,
  totpCode,
  verifyPassword,
  verifyTotp,
} from "@/lib/session";
import type { PunchType, SyncItem } from "@/lib/types";
import { can } from "@/lib/permissions";
import { DomainError, ingestPunch, updateEmployeeHr } from "@/lib/stores";

// Alertas que un kiosco puede reportar.
const DEVICE_ALERT_TYPES = new Set(["sync.failed", "terminal.offline", "camera.error"]);

export const runtime = "nodejs";

function joinPath(parts: string[]) {
  return parts.join("/");
}

function actorOrThrow(request: Request) {
  return requireActor(request);
}

/** Sueldos y valores en pesos: solo RR. HH. y superadmin (`employee.salary_view`). Los demás ven horas, no dinero. */
const MONEY_FIELDS = ["hourlyRate", "ordinaryValue", "extraDayValue", "extraNightValue", "extraHolidayValue", "surchargeValue", "absenceDiscount", "totalValue"];
function redactMoney(row: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...row, hasContract: null };
  for (const k of MONEY_FIELDS) out[k] = null;
  return out;
}

type HrFields = {
  documentId?: string | null;
  employeeTypeId?: string | null;
  employmentStatus?: string;
  hireDate?: string | null;
  birthDate?: string | null;
  terminationDate?: string | null;
  modality?: string | null;
  costCenter?: string | null;
  gender?: string | null;
  phone?: string | null;
  email?: string | null;
  contactCity?: string | null;
  /** Número de contrato en Siesa (vacío = 1). */
  contractNumber?: string | null;
};
const HR_KEYS = [
  "documentId",
  "employeeTypeId",
  "employmentStatus",
  "hireDate",
  "birthDate",
  "terminationDate",
  "modality",
  "costCenter",
  "gender",
  "phone",
  "email",
  "contactCity",
  "contractNumber",
] as const;

function hasHrFields(body: HrFields) {
  return HR_KEYS.some((k) => k in body);
}

function pickHr(body: HrFields): HrFields {
  return Object.fromEntries(HR_KEYS.filter((k) => k in body).map((k) => [k, body[k]])) as HrFields;
}

/** Solo RR. HH. crea empleados, cambia su tienda base o cargo, los activa o desactiva, los da de baja o edita su ficha laboral. */
function forbiddenHr(request: Request) {
  return json(
    { error: "Solo RR. HH. crea personas, cambia su tienda o cargo, las activa o desactiva, las da de baja o edita la ficha laboral.", code: "FORBIDDEN" },
    403,
    request,
  );
}

function scopeOf(actor: Actor) {
  return { role: actor.role, scopeType: actor.scopeType, scopeId: actor.scopeId };
}

/** Dispara el informe mensual en la primera petición autenticada del mes (lazy, sin cron). */
function maybeMonthlyReport() {
  try {
    if (getSetting("monthly_report_enabled") !== "1") return;
    if (!getSetting("monthly_report_endpoint")) return;
    const month = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(new Date()).slice(0, 7);
    if (getSetting("monthly_report_last_sent") === month) return;
    // ponytail: reintento en la siguiente petición del mes si falla el endpoint.
    void sendMonthlyReport(month).catch(() => undefined);
  } catch {
    /* el informe mensual nunca debe tumbar la lectura */
  }
}

async function handleGet(request: Request, parts: string[]) {
  const route = joinPath(parts);
  const url = new URL(request.url);

  if (route === "health") {
    getDb();
    const base = {
      ok: true,
      edition: APP.edition,
      sandbox: process.env.SANDBOX === "true",
      rfp: APP.rfp,
      time: new Date().toISOString(),
      timezone: TIMEZONE,
    };
    const healthActor = readActor(request);
    if (!healthActor) return json(base, 200, request);
    ensureOfflineAlerts();
    return json(
      {
        ...base,
        terminals: filterBySite(healthActor, listTerminals(), (t) => t.siteId),
        today: statsTodayForSites(allowedSiteIds(healthActor)),
        rateLimit: { windowSec: 60, max: 80, loginMax: 10 },
      },
      200,
      request,
    );
  }

  if (route === "openapi") {
    const file = path.join(process.cwd(), "public", "openapi.yaml");
    return new Response(readFileSync(file, "utf8"), {
      headers: { "Content-Type": "application/yaml; charset=utf-8" },
    });
  }

  // Pública: la pantalla de login y los kioscos necesitan los colores antes de autenticarse.
  if (route === "brand") {
    const brand = parseBrand({
      name: getSetting("brand_name"),
      primary: getSetting("brand_primary"),
      dark: getSetting("brand_dark"),
      light: getSetting("brand_light"),
      logo: getSetting("brand_logo"),
    });
    return json({ brand }, 200, request);
  }

  if (route === "catalog") {
    return json(
      {
        countries: listCountries(),
        zones: listZones(),
        sites: listSites(),
        eventTypes: eventTypes(),
        edition: APP.edition,
        sandbox: process.env.SANDBOX === "true",
        cloudRegionDeclared: getSetting("cloud_region_declared"),
      },
      200,
      request,
    );
  }

  if (route === "auth/oidc") {
    return json(
      {
        configured: Boolean(process.env.OIDC_ISSUER),
        issuer: process.env.OIDC_ISSUER || null,
        clientId: process.env.OIDC_CLIENT_ID || null,
        note:
          "Stub OIDC/OAuth2. En enterprise: redirigir al IdP, validar id_token, mapear grupos a roles Reloj CR (superadmin, zone_manager, site_manager, operator, auditor).",
      },
      200,
      request,
    );
  }

  if (route === "auth/me") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    return json({ user: actor }, 200, request);
  }

  if (route === "employees") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    const includeDeleted = url.searchParams.get("includeDeleted") === "1";
    const site = url.searchParams.get("site") ?? undefined;
    const employees = listEmployeesScoped(scopeOf(actor), includeDeleted).filter(
      (e) => !site || e.siteId === site || listSites().find((s) => s.id === e.siteId)?.code === site,
    );
    return json({ employees }, 200, request);
  }

  // Expediente PDF: datos laborales sensibles, solo gerentes y auditor, y solo de su alcance.
  if (parts[0] === "employees" && parts[2] === "dossier" && parts.length === 3) {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    if (!canApprove(actor.role) && actor.role !== "auditor") {
      return json({ error: "Se requiere gerente de sede, auditor o superior", code: "FORBIDDEN" }, 403, request);
    }
    const employee = getEmployee(parts[1]);
    const allowed = siteIdsForScope(scopeOf(actor));
    if (!employee || (allowed && !allowed.includes(employee.siteId))) {
      return json({ error: "No encontrado", code: "NOT_FOUND" }, 404, request);
    }
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const to = url.searchParams.get("to") || todayLocal();
    const from = url.searchParams.get("from") || new Date(Date.parse(`${to}T12:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
    if (!day.test(from) || !day.test(to) || from > to) {
      return badRequest("from y to deben ser fechas AAAA-MM-DD con from <= to", { code: "VALIDATION" }, request);
    }
    if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) {
      return badRequest("El periodo máximo es de un año", { code: "VALIDATION" }, request);
    }
    const doc = buildDossier({ employeeId: employee.id, from, to, generatedBy: actor.email });
    if (!doc) return json({ error: "No encontrado", code: "NOT_FOUND" }, 404, request);
    recordEvent(getDb(), "dossier.generated", { employeeId: employee.id, from, to, by: actor.email, sha256: doc.sha256 });
    return new Response(Buffer.from(toSimplePdf(doc.title, doc.lines, { font: "Courier", size: 8, lineHeight: 11 })), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${doc.filename}"`,
        "X-Document-Sha256": doc.sha256,
        "Cache-Control": "no-store",
      },
    });
  }

  if (route === "integrity") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    // RR. HH. tiene Auditoría en su menú: también ve el control de integridad.
    if (!canApprove(actor.role) && actor.role !== "auditor" && actor.role !== "hr") {
      return json({ error: "Se requiere gerente de sede, RR. HH., auditor o superior", code: "FORBIDDEN" }, 403, request);
    }
    return json(integrityReport(), 200, request);
  }

  if (route.startsWith("employees/") && parts.length === 2) {
    const access = requireEmployeeAccess(request, parts[1], { write: false });
    if (access instanceof Response) return access;
    return json({ employee: access.employee }, 200, request);
  }

  if (route === "punches/stream") {
    const streamActor = actorOrThrow(request);
    if (isResponse(streamActor)) return streamActor;
    const encoder = new TextEncoder();
    const site = url.searchParams.get("site") ?? undefined;
    const stream = new ReadableStream({
      start(controller) {
        const tick = () => {
          const punches = filterBySite(streamActor, listPunches({ siteId: site, limit: 40 }), (p) => p.siteId);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ punches, ts: Date.now() })}\n\n`));
        };
        tick();
        const id = setInterval(tick, 4000);
        const close = () => clearInterval(id);
        request.signal.addEventListener("abort", close);
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  }

  if (route === "punches") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    const punches = incrementalsPunches({
      since: url.searchParams.get("since") ?? undefined,
      afterId: url.searchParams.get("cursor") ?? url.searchParams.get("afterId") ?? undefined,
      siteId: url.searchParams.get("site") ?? undefined,
      limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 200,
    }).filter((p) => {
      const allowed = listSitesScoped(scopeOf(actor)).map((s) => s.id);
      if (allowed.length && actor.scopeType !== "all") return allowed.includes(p.siteId);
      return true;
    });
    return json({ punches, nextCursor: punches.at(-1)?.id ?? null }, 200, request);
  }

  if (route === "reports") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    maybeMonthlyReport();
    const report = reportForDay({
      day: url.searchParams.get("day") ?? undefined,
      siteId: url.searchParams.get("site") ?? undefined,
      employeeId: url.searchParams.get("employee") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      countryId: url.searchParams.get("country") ?? undefined,
      zoneId: url.searchParams.get("zone") ?? undefined,
      scope: scopeOf(actor),
    });
    return json(report, 200, request);
  }

  if (route === "reports/dashboard") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    maybeMonthlyReport();
    const dash = reportDashboard({
      month: url.searchParams.get("month") ?? undefined,
      siteId: url.searchParams.get("site") ?? undefined,
      employeeId: url.searchParams.get("employee") ?? undefined,
      countryId: url.searchParams.get("country") ?? undefined,
      zoneId: url.searchParams.get("zone") ?? undefined,
      scope: scopeOf(actor),
    });
    // Horas y valores por persona son nómina: solo quien tiene payroll.view los recibe (los demás, ni en consulta).
    if (!can(actor.role, "payroll.view")) return json({ ...dash, payroll: [], payrollHidden: true }, 200, request);
    const seesMoney = can(actor.role, "employee.salary_view");
    return json(seesMoney ? dash : { ...dash, payroll: dash.payroll.map(redactMoney) }, 200, request);
  }

  if (route === "exports/pack") {
    const actor = requireReader(request);
    if (isResponse(actor)) return actor;
    recordEvent(getDb(), "export.pack", { actor: actor.email, format: url.searchParams.get("format") });
    const dump = dumpMasters(allowedSiteIds(actor), { includeUsers: actor.role === "superadmin" });
    const format = url.searchParams.get("format") || "json";
    const punchRows = (dump.punches as Array<Record<string, unknown>>).map((p) => ({
      id: p.id,
      sede: p.siteId,
      tipo: p.type,
      decision: p.decision,
      colaborador: p.employeeName,
      codigo: p.employeeCode,
      capturado: p.capturedAt,
      metodo: p.method,
      novedad: p.novelty,
    }));
    if (format === "csv") {
      return new Response(toCsv(punchRows), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="reloj-cr-marcaciones.csv"',
        },
      });
    }
    if (format === "xlsx") {
      return new Response(Buffer.from(toXlsx("marcaciones", punchRows)), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": 'attachment; filename="reloj-cr-marcaciones.xlsx"',
        },
      });
    }
    if (format === "pdf") {
      const lines = punchRows.slice(0, 40).map((p) => `${p.capturado} ${p.codigo} ${p.tipo} ${p.decision}`);
      return new Response(Buffer.from(toSimplePdf("Reloj CR · Marcaciones", lines)), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": 'attachment; filename="reloj-cr-marcaciones.pdf"',
        },
      });
    }
    if (format === "zip") {
      const body = JSON.stringify({ generatedAt: new Date().toISOString(), edition: APP.edition, dump }, null, 2);
      const zip = zipStore([
        { name: "dump.json", data: body },
        { name: "marcaciones.csv", data: toCsv(punchRows) },
        { name: "LEAME.txt", data: "Paquete de portabilidad Reloj CR. Ver docs/EXIT_PLAN.md.\n" },
      ]);
      return new Response(Buffer.from(zip), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="reloj-cr-salida.zip"',
        },
      });
    }
    return json(
      {
        generatedAt: new Date().toISOString(),
        edition: APP.edition,
        sandbox: process.env.SANDBOX === "true",
        exportedBy: actor.email,
        dump,
      },
      200,
      request,
    );
  }

  if (route === "corrections") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    return json({ corrections: listCorrections(url.searchParams.get("punch") ?? undefined, allowedSiteIds(actor)) }, 200, request);
  }

  if (route === "schedules") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    return json({ schedules: listSchedules(url.searchParams.get("employee") ?? undefined, allowedSiteIds(actor)) }, 200, request);
  }

  if (route === "shifts") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    return json({ shifts: listShifts() }, 200, request);
  }

  if (route === "contracts") {
    // Sueldos: solo RR. HH. y superadmin, y solo de las sedes de su alcance.
    const actor = requireActor(request);
    if (isResponse(actor)) return actor;
    if (!can(actor.role, "employee.salary_view")) {
      return json({ error: "Los salarios solo los ve RR. HH.", code: "FORBIDDEN" }, 403, request);
    }
    const rows = listContracts(url.searchParams.get("employee") ?? undefined) as Array<Record<string, unknown>>;
    return json({ contracts: filterBySite(actor, rows, (c) => String(c.site_id)) }, 200, request);
  }

  if (route === "exceptions") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    return json({ exceptions: listExceptions(url.searchParams.get("employee") ?? undefined, allowedSiteIds(actor)) }, 200, request);
  }

  if (route === "alerts") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    ensureOfflineAlerts();
    return json({ alerts: listAlerts(allowedSiteIds(actor)) }, 200, request);
  }

  if (route === "settings") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    const settings = listSettings();
    delete settings.supervisor_pin;
    delete settings.brand_logo; // pesa decenas de KB; se pide por /api/v1/brand
    // La dirección del informe puede llevar claves: solo la ve quien la administra.
    if (actor.role !== "superadmin") delete settings.monthly_report_endpoint;
    return json(
      {
        settings,
        retentionDays: retentionDays(),
        eventTypes: eventTypes(),
        users: actor.role === "superadmin" ? listUsersPublic() : [],
      },
      200,
      request,
    );
  }

  if (route === "enrollment-audit") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    return json({ audit: listEnrollmentAudit(url.searchParams.get("employee") ?? undefined, allowedSiteIds(actor)) }, 200, request);
  }

  if (route === "users") {
    const actor = actorOrThrow(request);
    if (isResponse(actor)) return actor;
    if (actor.role !== "superadmin") {
      return json({ error: "Solo superadmin", code: "FORBIDDEN" }, 403, request);
    }
    return json({ users: listUsersPublic() }, 200, request);
  }

  if (route === "sites") {
    const actor = readActor(request);
    const sites = actor ? listSitesScoped(scopeOf(actor)) : listSites();
    return json({ sites, countries: listCountries(), zones: listZones() }, 200, request);
  }

  if (route === "countries") {
    const actor = requireActor(request);
    if (isResponse(actor)) return actor;
    return json({ countries: listCountries() }, 200, request);
  }

  return json({ error: "Ruta no encontrada", code: "NOT_FOUND", path: route }, 404, request);
}

async function handlePost(request: Request, parts: string[]) {
  const route = joinPath(parts);

  if (route === "auth/login") {
    const limited = rateLimit(request, 10);
    if (limited) return limited;
    try {
      const body = await parseJson<{ email?: string; password?: string; totp?: string }>(request);
      if (!body.email || !body.password) return badRequest("email y password son obligatorios", { code: "VALIDATION" }, request);
      const user = findUserByEmail(body.email);
      if (!user || !user.active || !verifyPassword(body.password, user.password_hash)) {
        return json({ error: "Credenciales inválidas", code: "INVALID_CREDENTIALS" }, 401, request);
      }
      if (user.role === "kiosk") {
        return json({ error: "Este usuario es solo de kiosco: ábralo en /kiosco", code: "KIOSK_ONLY" }, 403, request);
      }
      if (user.totp_enabled && user.totp_secret) {
        if (!body.totp) {
          return json({ error: "Se requiere TOTP", code: "TOTP_REQUIRED" }, 401, request);
        }
        if (!verifyTotp(user.totp_secret, body.totp)) {
          return json({ error: "TOTP inválido", code: "INVALID_TOTP" }, 401, request);
        }
      }
      const session = toSession(user);
      const token = signToken(session);
      recordEvent(getDb(), "auth.login", { email: user.email, role: user.role });
      return json({ token, user: session, expiresHours: 12 }, 200, request);
    } catch (error) {
      return serverError(error, request);
    }
  }

  if (route === "auth/totp") {
    const actor = requireWrite(request);
    if (isResponse(actor)) return actor;
    if (actor.via === "api_key") {
      return json({ error: "Active TOTP con un usuario JWT", code: "FORBIDDEN" }, 403, request);
    }
    // Cambiar un factor ya activo exige demostrar el factor actual: una sesión robada no basta.
    const current = findUserById(actor.id);
    if (current?.totp_enabled && current.totp_secret) {
      const proof = await parseJson<{ totp?: string }>(request).catch(() => ({ totp: undefined }));
      if (!proof.totp || !verifyTotp(current.totp_secret, proof.totp)) {
        return json({ error: "Indique su código TOTP actual", code: "TOTP_REQUIRED" }, 403, request);
      }
    }
    const secret = newTotpSecret();
    enableTotp(actor.id, secret);
    recordEvent(getDb(), "auth.totp_enabled", { userId: actor.id });
    return json(
      {
        secret,
        codeNow: totpCode(secret),
        note: "Secreto en Base64 (no Base32). Use totpCode de Reloj CR o un autenticador compatible con este algoritmo documentado en README.",
      },
      200,
      request,
    );
  }

  // Solo el superadmin agrega tablets a una tienda. Quedan sin activar hasta que se abra /kiosco en el equipo.
  if (route === "terminals") {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ siteId?: string; label?: string }>(request);
    if (!body.siteId) return badRequest("siteId es obligatorio", { code: "VALIDATION" }, request);
    try {
      return json({ terminal: createTerminal({ siteId: body.siteId, label: body.label, by: actor.email }) }, 201, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo crear", { code: "VALIDATION" }, request);
    }
  }

  // Activación con usuario: solo el superadmin, y solo ocupa una tablet ya creada (las tiendas usan /kiosco).
  if (route === "terminals/activate") {
    const limited = rateLimit(request, 10);
    if (limited) return limited;
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    try {
      const body = await parseJson<{ siteId?: string; label?: string; terminalId?: string }>(request);
      if (!body.siteId) return badRequest("siteId es obligatorio", { code: "VALIDATION" }, request);
      const terminal = activateTerminal({
        siteId: body.siteId,
        label: body.label,
        userAgent: request.headers.get("user-agent") || "unknown",
        activatedBy: actor.email,
        previousId: typeof body.terminalId === "string" ? body.terminalId.slice(0, 64) : undefined,
        ip: clientIp(request),
      });
      const token = signTerminalToken({
        terminalId: terminal.terminalId,
        siteId: terminal.site.id,
        tokenId: terminal.tokenId,
      });
      return json(
        {
          token,
          terminalId: terminal.terminalId,
          site: terminal.site,
          expiresHours: TERMINAL_TOKEN_HOURS,
        },
        201,
        request,
      );
    } catch (error) {
      if (error instanceof TerminalUnavailableError) return json({ error: error.message, code: error.code }, 409, request);
      return serverError(error, request);
    }
  }

  // Renombrar una tablet: superadmin o gerente de zona, en su alcance (observaciones del 7-dic-2026).
  if (parts[0] === "terminals" && parts[1] && parts[2] === "rename" && parts.length === 3) {
    const actor = requireActor(request);
    if (isResponse(actor)) return actor;
    if (actor.role !== "superadmin" && actor.role !== "zone_manager") {
      return json({ error: "Solo el superadmin o el gerente de zona renombran tablets", code: "FORBIDDEN" }, 403, request);
    }
    const terminal = listTerminals().find((t) => t.id === parts[1] && !t.revoked);
    if (!terminal || !siteInScope(actor, terminal.siteId)) {
      return json({ error: "Tablet no encontrada", code: "NOT_FOUND" }, 404, request);
    }
    try {
      const body = await parseJson<{ label?: string }>(request);
      const renamed = renameTerminal(parts[1], String(body.label ?? ""), actor.email);
      if (!renamed) return json({ error: "Tablet no encontrada", code: "NOT_FOUND" }, 404, request);
      return json({ terminal: renamed }, 200, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo renombrar", { code: "VALIDATION" }, request);
    }
  }

  // Usuarios de la app: solo el superadmin los crea y les pone contraseña nueva (Ajustes del sistema › Gestión de usuarios).
  // La contraseña generada viaja una sola vez en la respuesta; nunca se guarda ni se registra.
  if (route === "users") {
    const limited = rateLimit(request, 20);
    if (limited) return limited;
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    try {
      const body = await parseJson<{ email?: string; name?: string; role?: string; scopeId?: string | null }>(request);
      const created = createUser({ email: String(body.email ?? ""), name: String(body.name ?? ""), role: String(body.role ?? ""), scopeId: body.scopeId ?? null }, actor.email);
      return json(created, 201, request);
    } catch (error) {
      if (error instanceof UserError) return json({ error: error.message, code: error.status === 409 ? "DUPLICATE" : "VALIDATION" }, error.status, request);
      return serverError(error, request);
    }
  }

  if (parts[0] === "users" && parts[1] && parts[2] === "reset-password" && parts.length === 3) {
    const limited = rateLimit(request, 20);
    if (limited) return limited;
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    try {
      return json(resetUserPassword(parts[1], actor.email), 200, request);
    } catch (error) {
      if (error instanceof UserError) return json({ error: error.message, code: error.status === 404 ? "NOT_FOUND" : "VALIDATION" }, error.status, request);
      return serverError(error, request);
    }
  }

  // Contraseña del usuario kiosco de una tienda (la que se usa en /kiosco para activar un equipo): solo el superadmin.
  if (parts[0] === "sites" && parts[1] && parts[2] === "kiosk-password" && parts.length === 3) {
    const limited = rateLimit(request, 10);
    if (limited) return limited;
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    try {
      const body = await parseJson<{ password?: string }>(request);
      const changed = setKioskPassword(parts[1], String(body.password ?? ""), actor.email);
      if (!changed) {
        return json(
          { error: "Esta tienda no tiene usuario de kiosco activo. Créelo con scripts/create-user.mjs --role kiosk.", code: "NOT_FOUND" },
          404,
          request,
        );
      }
      return json({ ok: true, users: changed }, 200, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo cambiar", { code: "VALIDATION" }, request);
    }
  }

  if (parts[0] === "terminals" && parts[1] && parts[2] === "revoke" && parts.length === 3) {
    const actor = requireApprover(request);
    if (isResponse(actor)) return actor;
    const terminal = listTerminals().find((t) => t.id === parts[1]);
    if (!terminal || !siteInScope(actor, terminal.siteId)) {
      return json({ error: "Terminal no encontrada o ya revocada", code: "NOT_FOUND" }, 404, request);
    }
    if (!revokeTerminal(parts[1], actor.email)) {
      return json({ error: "Terminal no encontrada o ya revocada", code: "NOT_FOUND" }, 404, request);
    }
    return json({ ok: true }, 200, request);
  }

  if (route === "employees") {
    const actor = requireWrite(request);
    if (isResponse(actor)) return actor;
    try {
      const body = await parseJson<{
        name?: string;
        code?: string;
        siteId?: string;
        role?: string;
        pin?: string;
      } & HrFields>(request);
      if (!can(actor.role, "employee.manage")) return forbiddenHr(request);
      if (!body.name?.trim() || !body.code?.trim() || !body.siteId) {
        return badRequest("name, code y siteId son obligatorios", { code: "VALIDATION" }, request);
      }
      if (!siteInScope(actor, body.siteId)) {
        return json({ error: "Sede fuera de su alcance", code: "FORBIDDEN" }, 403, request);
      }
      // El código es único por tienda, también para quien está dado de baja: se explica en vez del error de SQLite.
      const clash = getDb()
        .prepare(
          "SELECT name, deleted_at FROM employees WHERE code = ? AND site_id = (SELECT id FROM sites WHERE id = ? OR code = ? LIMIT 1)",
        )
        .get(body.code.trim().toUpperCase(), body.siteId, body.siteId) as { name: string; deleted_at: string | null } | undefined;
      if (clash) {
        const message = clash.deleted_at
          ? `El código ${body.code.trim().toUpperCase()} ya es de ${clash.name}, que está dado de baja. Restáurelo en Personas en vez de crearlo de nuevo.`
          : `El código ${body.code.trim().toUpperCase()} ya es de ${clash.name} en esta tienda. Búsquelo en la lista.`;
        return json({ error: message, code: "DUPLICATE" }, 409, request);
      }
      const employee = createEmployee({
        name: body.name,
        code: body.code,
        siteId: body.siteId,
        role: body.role,
        by: actor.email,
      });
      if (body.pin) patchEmployee(employee.id, { pin: body.pin });
      if (hasHrFields(body)) updateEmployeeHr(employee.id, pickHr(body), actor);
      return json({ employee: getEmployee(employee.id) }, 201, request);
    } catch (error) {
      if (error instanceof DomainError) return json({ error: error.message, code: error.code }, error.status, request);
      return serverError(error, request);
    }
  }

  if (route === "punches" || route === "punches/pin") {
    const limited = rateLimit(request, 40);
    if (limited) return limited;
    const caller = requireKiosk(request);
    if (isKioskDenied(caller)) return caller;
    try {
      const body = await parseJson<
        Partial<SyncItem> & {
          offline?: boolean;
          supervisorPin?: string;
          employeePin?: string;
        }
      >(request);
      const resolvedSite = resolveKioskSite(request, caller, body.siteId);
      if (isResponse(resolvedSite)) return resolvedSite;
      body.siteId = resolvedSite.site;
      body.terminalId = kioskTerminalId(caller, body.terminalId);
      if (!body.siteId || !body.type || !body.terminalId) {
        return badRequest("siteId, type y terminalId son obligatorios", { code: "VALIDATION" }, request);
      }
      const allowed = eventTypes();
      if (!allowed.includes(body.type)) {
        return badRequest(`type debe ser uno de: ${allowed.join(", ")}`, { code: "VALIDATION" }, request);
      }
      if (route === "punches/pin") {
        if (!body.employeeId || !body.reason?.trim() || !body.supervisorPin) {
          return badRequest("employeeId, reason y supervisorPin son obligatorios", { code: "VALIDATION" }, request);
        }
        if (!verifySupervisorPin(body.supervisorPin)) {
          return json({ error: "PIN de supervisor inválido", code: "INVALID_PIN" }, 403, request);
        }
        const employee = getEmployee(body.employeeId);
        if (!employee || !employee.active) {
          return json({ error: "Colaborador inactivo o inexistente", code: "NOT_FOUND" }, 404, request);
        }
        const item: SyncItem = {
          id: body.id || ulid(),
          employeeId: body.employeeId,
          siteId: body.siteId,
          type: body.type as PunchType,
          capturedAt: body.capturedAt || new Date().toISOString(),
          terminalId: body.terminalId,
          matchScore: null,
          decision: "matched",
          livenessHint: "skipped",
          method: "supervisor_pin",
          eventType: body.type,
          supervisorId: "supervisor_pin",
          reason: body.reason,
        };
        const result = ingestPunch({
        enforceSequence: true, ...item, offline: Boolean(body.offline) });
        insertEnrollmentAudit({
          employeeId: body.employeeId,
          operatorName: "supervisor_pin",
          userAgent: request.headers.get("user-agent"),
          siteId: employee.siteId,
          action: "fallback_pin",
        });
        recordEvent(getDb(), "punch.fallback_pin", {
          punchId: item.id,
          employeeId: body.employeeId,
          reason: body.reason,
        });
        return json({ punch: result.punch, created: result.created, exception: result.exception }, result.created ? 201 : 200, request);
      }

      if (!body.id || !body.capturedAt) {
        return badRequest("id y capturedAt son obligatorios", { code: "VALIDATION" }, request);
      }
      if (body.employeeId && !employeePunchableAtSite(body.employeeId, body.siteId)) {
        return badRequest("Colaborador inexistente, inactivo o de otra sede", { code: "VALIDATION" }, request);
      }
      let decision = body.decision ?? (body.employeeId ? "matched" : "unknown");
      if (body.employeeId && decision === "matched") {
        const dup = recentDuplicate({
          employeeId: body.employeeId,
          type: body.type as PunchType,
          capturedAt: body.capturedAt,
          cooldownMs: DUPLICATE_COOLDOWN_MS,
        });
        if (dup) decision = "duplicate";
      }
      const result = ingestPunch({
        enforceSequence: true,
        id: body.id,
        employeeId: body.employeeId ?? null,
        siteId: body.siteId,
        type: body.type as PunchType,
        capturedAt: body.capturedAt,
        terminalId: body.terminalId,
        matchScore: body.matchScore ?? null,
        decision,
        livenessHint: body.livenessHint ?? "skipped",
        offline: Boolean(body.offline),
        method: body.method ?? "face",
        eventType: body.eventType ?? body.type,
        supervisorId: body.supervisorId ?? null,
        reason: body.reason ?? null,
      });
      return json({ punch: result.punch, created: result.created, exception: result.exception }, result.created ? 201 : 200, request);
    } catch (error) {
      return serverError(error, request);
    }
  }

  if (route === "corrections") {
    // Corregir o crear marcaciones a mano: solo nómina (RR. HH.) y superadmin (`punch.correct`).
    const actor = requireActor(request);
    if (isResponse(actor)) return actor;
    if (!can(actor.role, "punch.correct")) {
      return json({ error: "Solo nómina (RR. HH.) corrige o crea marcaciones", code: "FORBIDDEN" }, 403, request);
    }
    try {
      const body = await parseJson<{
        punchId?: string;
        employeeId?: string;
        reason?: string;
        newTs?: string;
        newType?: string;
      }>(request);
      if (!body.reason?.trim()) {
        return badRequest("reason es obligatorio", { code: "VALIDATION" }, request);
      }
      // Sin punchId: marcación faltante que nómina crea a mano (employeeId + newTs + newType).
      if (!body.punchId && body.employeeId) {
        const target = getEmployee(body.employeeId);
        if (!target || !siteInScope(actor, target.siteId)) {
          return json({ error: "Empleado no encontrado", code: "NOT_FOUND" }, 404, request);
        }
        const ts = typeof body.newTs === "string" ? new Date(body.newTs) : null;
        if (!ts || Number.isNaN(ts.getTime()) || ts.getTime() > Date.now()) {
          return badRequest("newTs debe ser una fecha ISO válida y no futura", { code: "VALIDATION" }, request);
        }
        if (!body.newType || !eventTypes().includes(body.newType)) {
          return badRequest(`newType debe ser uno de: ${eventTypes().join(", ")}`, { code: "VALIDATION" }, request);
        }
        const row = insertManualPunch({
          employeeId: target.id,
          siteId: target.siteId,
          type: body.newType,
          ts: ts.toISOString(),
          reason: body.reason.trim(),
          by: actor.email,
        });
        return json({ correction: row }, 201, request);
      }
      if (!body.punchId) {
        return badRequest("punchId (corregir) o employeeId (crear) es obligatorio", { code: "VALIDATION" }, request);
      }
      const punchSite = getDb()
        .prepare("SELECT p.site_id, p.captured_at, s.timezone FROM punches p LEFT JOIN sites s ON s.id = p.site_id WHERE p.id = ?")
        .get(body.punchId) as { site_id: string; captured_at: string; timezone: string | null } | undefined;
      if (punchSite && !siteInScope(actor, punchSite.site_id)) {
        return json({ error: "Marcación fuera de su alcance", code: "FORBIDDEN" }, 403, request);
      }
      // Valores corregidos válidos: una hora ilegible rompería los reportes de todos los alcances.
      let newTs: string | undefined;
      if (body.newTs != null && body.newTs !== "") {
        const parsed = new Date(body.newTs);
        if (typeof body.newTs !== "string" || Number.isNaN(parsed.getTime())) {
          return badRequest("newTs debe ser una fecha ISO válida", { code: "VALIDATION" }, request);
        }
        newTs = parsed.toISOString();
        // Una corrección cambia la hora dentro del mismo día (decisión 29-nov-2026). Otro día = marcación faltante.
        if (punchSite) {
          const tz = punchSite.timezone || TIMEZONE;
          const day = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));
          if (day(newTs) !== day(punchSite.captured_at)) {
            return badRequest(
              `La corrección solo cambia la hora dentro del mismo día (${day(punchSite.captured_at)}). Para otro día, use «Agregar marcación faltante».`,
              { code: "VALIDATION", field: "newTs" },
              request,
            );
          }
        }
      }
      if (body.newType != null && !eventTypes().includes(body.newType)) {
        return badRequest(`newType debe ser uno de: ${eventTypes().join(", ")}`, { code: "VALIDATION" }, request);
      }
      const row = insertCorrection({
        punchId: body.punchId,
        reason: body.reason.trim(),
        requestedBy: actor.email,
        approvedBy: actor.email,
        newTs,
        newType: body.newType,
        force: actor.role === "superadmin",
      });
      if (!row) return json({ error: "Marcación no encontrada", code: "NOT_FOUND" }, 404, request);
      return json({ correction: row }, 201, request);
    } catch (error) {
      if (error instanceof CorrectionWindowError) {
        return json({ error: error.message, code: "CORRECTION_WINDOW" }, 403, request);
      }
      return serverError(error, request);
    }
  }

  if (route === "schedules") {
    const actor = requireWrite(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{
      employeeId?: string;
      weekday?: number;
      startHm?: string;
      endHm?: string;
      lateGraceMin?: number;
      shiftId?: string;
    }>(request);
    if (!body.employeeId || body.weekday == null || (!body.shiftId && (!body.startHm || !body.endHm))) {
      return badRequest(
        "employeeId, weekday y (startHm+endHm o shiftId) son obligatorios",
        { code: "VALIDATION" },
        request,
      );
    }
    const target = getEmployee(body.employeeId);
    if (!target || !siteInScope(actor, target.siteId)) {
      return json({ error: "No encontrado", code: "NOT_FOUND" }, 404, request);
    }
    try {
      const id = upsertSchedule({
        employeeId: target.id,
        weekday: body.weekday,
        startHm: body.startHm,
        endHm: body.endHm,
        lateGraceMin: body.lateGraceMin,
        shiftId: body.shiftId,
      });
      return json({ id }, 201, request);
    } catch (err) {
      if (err instanceof Error && err.message.includes("Turno no encontrado")) {
        return json({ error: err.message, code: "NOT_FOUND" }, 404, request);
      }
      throw err;
    }
  }

  // El catálogo de turnos es global: solo el superadmin lo cambia.
  if (route === "shifts") {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ id?: string; name?: string; startHm?: string; endHm?: string; breakMin?: number }>(request);
    if (!body.name?.trim() || !body.startHm || !body.endHm) {
      return badRequest("name, startHm y endHm son obligatorios", { code: "VALIDATION" }, request);
    }
    const id = upsertShift({
      id: body.id,
      name: body.name.trim(),
      startHm: body.startHm,
      endHm: body.endHm,
      breakMin: body.breakMin,
    });
    return json({ id }, 201, request);
  }

  if (route === "contracts") {
    // El salario es de lo más sensible: solo RR. HH. y superadmin, y solo de empleados de su alcance.
    const actor = requireActor(request);
    if (isResponse(actor)) return actor;
    if (!can(actor.role, "employee.salary_view")) {
      return json({ error: "Los salarios solo los fija RR. HH.", code: "FORBIDDEN" }, 403, request);
    }
    const body = await parseJson<{ employeeId?: string; monthlySalary?: number; weeklyHours?: number; currency?: string }>(request);
    const salary = Number(body.monthlySalary);
    const weekly = body.weeklyHours == null ? 42 : Number(body.weeklyHours);
    if (!body.employeeId || !Number.isFinite(salary) || salary < 0 || salary > 1e10) {
      return badRequest("employeeId y un monthlySalary válido son obligatorios", { code: "VALIDATION" }, request);
    }
    if (!Number.isFinite(weekly) || weekly < 1 || weekly > 84) {
      return badRequest("weeklyHours debe estar entre 1 y 84", { code: "VALIDATION" }, request);
    }
    if (body.currency != null && !/^[A-Z]{3}$/.test(body.currency)) {
      return badRequest("currency debe ser un código de 3 letras", { code: "VALIDATION" }, request);
    }
    const target = getEmployee(body.employeeId);
    if (!target || !siteInScope(actor, target.siteId)) {
      return json({ error: "No encontrado", code: "NOT_FOUND" }, 404, request);
    }
    const id = upsertContract({
      employeeId: target.id,
      monthlySalary: salary,
      weeklyHours: weekly,
      currency: body.currency,
    });
    recordEvent(getDb(), "contract.updated", { employeeId: target.id, siteId: target.siteId, by: actor.email });
    return json({ id }, 201, request);
  }

  if (route === "reports/monthly-send") {
    // Envía los datos de toda la empresa a una dirección externa: solo el superadmin.
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ month?: string }>(request).catch(() => ({}) as { month?: string });
    const result = await sendMonthlyReport(body.month);
    return json(result, result.ok ? 200 : 502, request);
  }

  if (route === "exceptions") {
    const actor = requireWrite(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{
      employeeId?: string;
      date?: string;
      type?: string;
      reason?: string;
    }>(request);
    if (!body.employeeId || !body.date || !body.type || !body.reason) {
      return badRequest("employeeId, date, type y reason son obligatorios", { code: "VALIDATION" }, request);
    }
    const target = getEmployee(body.employeeId);
    if (!target || !siteInScope(actor, target.siteId)) {
      return json({ error: "No encontrado", code: "NOT_FOUND" }, 404, request);
    }
    return json({ exception: insertException({ ...body, employeeId: target.id, createdBy: actor.email } as never) }, 201, request);
  }

  if (route === "alerts") {
    const limited = rateLimit(request, 20);
    if (limited) return limited;
    const caller = requireKiosk(request);
    if (isKioskDenied(caller)) return caller;
    const body = await parseJson<{ type?: string; message?: string; siteId?: string; employeeId?: string }>(
      request,
    );
    if (!body.type || !body.message) return badRequest("type y message son obligatorios", { code: "VALIDATION" }, request);
    // Una terminal solo reporta alertas de dispositivo y de su propia sede; los tipos de evento
    // del sistema (auth.*, punch.*, settings.*...) los escribe solo el servidor.
    if (!DEVICE_ALERT_TYPES.has(body.type)) {
      return badRequest("type no permitido", { code: "VALIDATION" }, request);
    }
    const resolvedAlertSite = resolveKioskSite(request, caller, body.siteId);
    if (isResponse(resolvedAlertSite)) return resolvedAlertSite;
    const message = String(body.message).slice(0, 500);
    const alertEmployee = body.employeeId && resolvedAlertSite.site && employeePunchableAtSite(body.employeeId, resolvedAlertSite.site)
      ? body.employeeId
      : undefined;
    const id = insertAlert(body.type, message, resolvedAlertSite.site, alertEmployee);
    return json({ id }, 201, request);
  }

  // Estructura (países, regiones y sedes): solo el superadmin la cambia.
  if (route === "countries") {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ code?: string; name?: string; timezone?: string }>(request);
    try {
      const country = createCountry({
        code: body.code ?? "",
        name: body.name ?? "",
        timezone: body.timezone ?? "",
        by: actor.email,
      });
      return json({ country }, 201, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo crear", { code: "VALIDATION" }, request);
    }
  }

  if (route === "zones") {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ name?: string; countryId?: string }>(request);
    try {
      const zone = createZone({ name: body.name ?? "", countryId: body.countryId ?? "", by: actor.email });
      return json({ zone }, 201, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo crear", { code: "VALIDATION" }, request);
    }
  }

  if (route === "sites") {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ code?: string; name?: string; city?: string; zoneId?: string; timezone?: string }>(request);
    try {
      const site = createSite({
        code: body.code ?? "",
        name: body.name ?? "",
        city: body.city ?? "",
        zoneId: body.zoneId ?? "",
        timezone: body.timezone,
        by: actor.email,
      });
      return json({ site }, 201, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo crear", { code: "VALIDATION" }, request);
    }
  }

  if (route === "settings/retention") {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    applyRetention();
    return json({ ok: true, retentionDays: retentionDays() }, 200, request);
  }

  return json({ error: "Ruta no encontrada", code: "NOT_FOUND" }, 404, request);
}

async function handlePatch(request: Request, parts: string[]) {
  const route = joinPath(parts);
  if (parts[0] === "users" && parts[1] && parts.length === 2) {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    try {
      const body = await parseJson<{ active?: boolean }>(request);
      if (typeof body.active !== "boolean") return badRequest("Indique active: true o false", { code: "VALIDATION" }, request);
      return json({ user: setUserActive(parts[1], body.active, { id: actor.id, email: actor.email }) }, 200, request);
    } catch (error) {
      if (error instanceof UserError) return json({ error: error.message, code: error.status === 404 ? "NOT_FOUND" : "VALIDATION" }, error.status, request);
      return serverError(error, request);
    }
  }
  if (parts[0] === "employees" && parts[1]) {
    const access = requireEmployeeAccess(request, parts[1], { write: true });
    if (access instanceof Response) return access;
    const actor = access.actor;
    try {
      const body = await parseJson<{
        active?: boolean;
        revokeConsent?: boolean;
        name?: string;
        code?: string;
        siteId?: string;
        deleted?: boolean;
        pin?: string | null;
        role?: string;
      } & HrFields>(request);
      if (body.siteId && !siteInScope(actor, body.siteId)) {
        return json({ error: "Sede fuera de su alcance", code: "FORBIDDEN" }, 403, request);
      }
      // Activar/desactivar también es solo de RR. HH. (pedido de nómina, 29-nov-2026).
      const hrOnly =
        body.siteId !== undefined || body.role !== undefined || body.deleted !== undefined || body.active !== undefined || hasHrFields(body);
      if (hrOnly && !can(actor.role, "employee.manage")) return forbiddenHr(request);
      // Código repetido en la tienda: mensaje claro en vez del error de SQLite (también al editar).
      if (body.code?.trim()) {
        const code = body.code.trim().toUpperCase();
        const targetSite = body.siteId ?? access.employee.siteId;
        const clash = getDb()
          .prepare(
            "SELECT name, deleted_at FROM employees WHERE code = ? AND id <> ? AND site_id = (SELECT id FROM sites WHERE id = ? OR code = ? LIMIT 1)",
          )
          .get(code, access.employee.id, targetSite, targetSite) as { name: string; deleted_at: string | null } | undefined;
        if (clash) {
          return json(
            {
              error: `El código ${code} ya es de ${clash.name}${clash.deleted_at ? " (dado de baja)" : ""} en esta tienda. Use otro código.`,
              code: "DUPLICATE",
              field: "code",
            },
            409,
            request,
          );
        }
      }
      if (hasHrFields(body)) updateEmployeeHr(access.employee.id, pickHr(body), actor);
      const employee = patchEmployee(access.employee.id, body, actor.email);
      if (body.revokeConsent) {
        insertEnrollmentAudit({
          employeeId: parts[1],
          operatorId: actor.id,
          operatorName: actor.name,
          userAgent: request.headers.get("user-agent"),
          siteId: employee.siteId,
          action: "revoke",
        });
      }
      return json({ employee }, 200, request);
    } catch (error) {
      if (error instanceof DomainError) return json({ error: error.message, code: error.code }, error.status, request);
      return serverError(error, request);
    }
  }
  if (parts[0] === "countries" && parts[1] && parts.length === 2) {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ code?: string; name?: string; timezone?: string }>(request);
    try {
      const country = updateCountry(parts[1], body, actor.email);
      if (!country) return json({ error: "No encontrado", code: "NOT_FOUND" }, 404, request);
      return json({ country }, 200, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo guardar", { code: "VALIDATION" }, request);
    }
  }
  if (parts[0] === "sites" && parts[1] && parts.length === 2) {
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<{ name?: string; city?: string; zoneId?: string; timezone?: string }>(request);
    try {
      const site = updateSite(parts[1], body, actor.email);
      if (!site) return json({ error: "No encontrada", code: "NOT_FOUND" }, 404, request);
      return json({ site }, 200, request);
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : "No se pudo guardar", { code: "VALIDATION" }, request);
    }
  }
  if (parts[0] === "alerts" && parts[1]) {
    const actor = requireWrite(request);
    if (isResponse(actor)) return actor;
    ackAlert(parts[1]);
    return json({ ok: true }, 200, request);
  }
  if (route === "settings") {
    // Los ajustes (retención, PIN de supervisor, marca, límites) son globales: solo el superadmin.
    const actor = requireSuperadmin(request);
    if (isResponse(actor)) return actor;
    const body = await parseJson<Record<string, string>> (request);
    // Respaldo del kiosco: solo dígitos y de 6 a 12, como exige el arranque (SUPERVISOR_PIN). Se valida antes de
    // guardar nada para no dejar ajustes a medias.
    if ("supervisor_pin" in body && !/^\d{6,12}$/.test(String(body.supervisor_pin ?? ""))) {
      return badRequest("El PIN de supervisor debe tener de 6 a 12 dígitos", { code: "VALIDATION" }, request);
    }
    const invalid = settingsError(body);
    if (invalid) return badRequest(invalid, { code: "VALIDATION" }, request);
    const allowed = [
      "event_types",
      "retention_days",
      "cloud_region_declared",
      "alert_absent",
      "alert_late",
      "alert_terminal_offline",
      "alert_sync_failed",
      "labor_max_daily_hours",
      "max_weekly_hours",
      "ot_day_multiplier",
      "ot_night_multiplier",
      "ot_holiday_multiplier",
      "night_start_hm",
      "night_end_hm",
      "holidays",
      "correction_window_hours",
      "unjustified_absence_alert",
      "monthly_report_endpoint",
      "monthly_report_enabled",
    ];
    // La marca es global: solo el superadmin la cambia. Vacío = versión básica.
    const brandKeys = ["brand_name", "brand_primary", "brand_dark", "brand_light", "brand_logo"];
    if (brandKeys.some((k) => k in body)) {
      if (actor.role !== "superadmin") {
        return json({ error: "Solo el superadmin cambia la marca", code: "FORBIDDEN" }, 403, request);
      }
      const colors = brandKeys.slice(1, 4).map((k) => body[k] ?? "");
      const clearing = colors.every((c) => c === "");
      if (!clearing && !colors.every(isHex)) {
        return badRequest("Los colores deben ser hexadecimales de 6 dígitos, p. ej. #D62300", { code: "VALIDATION" }, request);
      }
      const logo = body.brand_logo ?? "";
      if (logo !== "" && !isLogo(logo)) {
        return badRequest("El logo debe ser PNG, JPG, WebP o SVG de hasta 200 KB", { code: "VALIDATION" }, request);
      }
      for (const k of brandKeys) {
        if (k === "brand_logo") {
          // Un guardado que no menciona el logo no lo borra.
          if (k in body) setSetting(k, logo);
        } else {
          setSetting(k, k === "brand_name" ? (body[k] ?? "").trim().slice(0, 60) : (body[k] ?? "").toUpperCase());
        }
      }
    }
    for (const [key, value] of Object.entries(body)) {
      if (key === "supervisor_pin") {
        setSupervisorPin(value);
        continue;
      }
      if (!allowed.includes(key)) continue;
      setSetting(key, value);
    }
    recordEvent(getDb(), "settings.updated", { by: actor.email, keys: Object.keys(body) });
    return json({ ok: true }, 200, request);
  }
  return json({ error: "Ruta no encontrada", code: "NOT_FOUND" }, 404, request);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    return await handleGet(request, (await context.params).path);
  } catch (error) {
    return serverError(error, request);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    return await handlePost(request, (await context.params).path);
  } catch (error) {
    return serverError(error, request);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    return await handlePatch(request, (await context.params).path);
  } catch (error) {
    return serverError(error, request);
  }
}
