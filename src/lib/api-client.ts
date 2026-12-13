import type { Widget } from "@/lib/ai-widgets";
import { clearSession, getToken } from "@/lib/client-session";
import { clearTerminal, getTerminal, getTerminalId } from "@/lib/terminal";
import type {
  AttendanceRow,
  Employee,
  Punch,
  Site,
  SyncItem,
  Terminal,
} from "@/lib/types";
import type {
  CellInput,
  DayHours,
  EmployeeType,
  HoursRow,
  PayrollHoursRow,
  Novelty,
  PlanView,
  StoreAccess,
} from "@/lib/stores";
import { TIMEZONE } from "@/lib/config";

/** Usuario de la app tal como lo lista Ajustes (sin contraseña ni secretos). */
export type AppUser = {
  id: string;
  email: string;
  name: string;
  role: string;
  scope_type: string;
  scope_id: string | null;
  totp_enabled: number;
  active: number;
  created_at: string;
};

/** Ficha laboral de RR. HH. (el salario va por `saveContract`). */
export type HrFields = {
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

async function request<T>(
  path: string,
  init: RequestInit & { admin?: boolean; kiosk?: boolean; token?: string } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  // kiosk: token de terminal (o la sesión de un usuario probando el kiosco).
  const bearer =
    init.token ??
    (init.kiosk ? (getTerminal()?.token ?? getToken()) : init.admin ? getToken() : null);
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  if (response.status === 401 && !init.token) {
    if (init.kiosk && getTerminal()) clearTerminal();
    else if (init.admin) expireSession();
  }
  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const message =
      typeof data === "object" && data && "error" in data
        ? String((data as { error: string }).error)
        : `Error ${response.status}`;
    const err = new Error(message) as Error & { code?: string; status?: number };
    if (typeof data === "object" && data && "code" in data) {
      err.code = String((data as { code: string }).code);
    }
    err.status = response.status;
    throw err;
  }
  return data as T;
}

function expireSession() {
  clearSession();
  const here = window.location.pathname + window.location.search;
  if (!window.location.pathname.startsWith("/login")) {
    window.location.assign(`/login?next=${encodeURIComponent(here)}`);
  }
}

export const api = {
  sites: () => request<{ sites: Site[] }>("/api/sites", { admin: true }),
  mySites: () =>
    request<{
      sites: Site[];
      zones: Array<{ id: string; name: string; country_id: string }>;
      countries: Array<{ id: string; code?: string; name: string; timezone?: string | null }>;
    }>("/api/v1/sites", { admin: true }),
  catalog: () =>
    request<{
      sites: Site[];
      countries: unknown[];
      zones: unknown[];
      eventTypes: string[];
    }>("/api/v1/catalog"),
  employees: (site?: string) =>
    request<{ employees: Employee[] }>(
      site ? `/api/employees?site=${encodeURIComponent(site)}` : "/api/employees",
      { admin: true },
    ),
  gallery: (site?: string) =>
    request<{
      employees: Employee[];
      templates: { id: string; employeeId: string; descriptor: number[]; createdAt: string }[];
      version?: string;
    }>(site ? `/api/templates?site=${encodeURIComponent(site)}` : "/api/templates", {
      kiosk: true,
    }),
  createEmployee: (body: {
    name: string;
    code: string;
    siteId: string;
    role?: string;
    consentAt?: string;
    pin?: string;
  } & HrFields) =>
    request<{ employee: Employee }>("/api/v1/employees", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  saveTemplates: (
    employeeId: string,
    descriptors: number[][],
    consentAt: string,
  ) =>
    request<{ ok: boolean; employee: Employee }>(
      `/api/employees/${employeeId}/templates`,
      {
        method: "POST",
        admin: true,
        body: JSON.stringify({ descriptors, consentAt }),
      },
    ),
  punches: (site?: string) =>
    request<{ punches: Punch[] }>(
      site ? `/api/punches?site=${encodeURIComponent(site)}&limit=80` : "/api/punches?limit=80",
      { admin: true },
    ),
  createPunch: (body: SyncItem & { offline?: boolean }) =>
    request<{ punch: Punch; created: boolean; exception?: Novelty | null }>("/api/punches", {
      method: "POST",
      kiosk: true,
      body: JSON.stringify(body),
    }),
  pinPunch: (body: {
    employeeId: string;
    siteId: string;
    type: string;
    terminalId: string;
    reason: string;
    supervisorPin: string;
  }) =>
    request<{ punch: Punch; created: boolean }>("/api/v1/punches/pin", {
      method: "POST",
      kiosk: true,
      body: JSON.stringify(body),
    }),
  sync: (punches: SyncItem[]) =>
    request<{ ok: boolean; accepted: string[]; duplicates: string[] }>(
      "/api/sync",
      { method: "POST", kiosk: true, body: JSON.stringify({ punches }) },
    ),
  reportAlert: (body: { type: string; message: string; siteId?: string }) =>
    request<{ id: string }>("/api/v1/alerts", {
      method: "POST",
      kiosk: true,
      body: JSON.stringify(body),
    }),
  terminals: () => request<{ terminals: Terminal[]; kioskSites?: string[] }>("/api/terminals", { admin: true }),
  heartbeat: (body: {
    id: string;
    siteId: string;
    label?: string;
    userAgent: string;
    path: string;
  }) =>
    request<{ ok: boolean; galleryVersion?: string }>("/api/terminals/heartbeat", {
      method: "POST",
      kiosk: true,
      body: JSON.stringify(body),
    }),
  patchEmployee: (
    id: string,
    body: {
      active?: boolean;
      revokeConsent?: boolean;
      name?: string;
      code?: string;
      siteId?: string;
      deleted?: boolean;
      pin?: string | null;
      role?: string;
    } & HrFields,
  ) =>
    request<{ employee: Employee }>(`/api/v1/employees/${id}`, {
      method: "PATCH",
      admin: true,
      body: JSON.stringify(body),
    }),
  wipeTemplates: (id: string) =>
    request<{ ok: boolean; employee: Employee }>(`/api/employees/${id}/templates`, {
      method: "DELETE",
      admin: true,
    }),
  audit: () =>
    request<{ events: Array<{ id: string; type: string; payload: unknown; created_at: string }> }>(
      "/api/audit",
      { admin: true },
    ),
  login: (body: { email: string; password: string; totp?: string }) =>
    request<{ token: string; user: { email: string; name: string; role: string } }>(
      "/api/v1/auth/login",
      { method: "POST", body: JSON.stringify(body) },
    ),
  // Envía el id que este navegador ya tenía, para volver a ocupar la misma tablet.
  kioskActivate: (body: { tienda: string; password: string }) =>
    request<{ token: string; terminalId: string; site: Site }>("/api/v1/kiosk/activate", {
      method: "POST",
      body: JSON.stringify({ ...body, terminalId: getTerminalId() || undefined }),
    }),
  me: () => request<{ user: { email: string; name: string; role: string } }>("/api/v1/auth/me", { admin: true }),
  reports: (qs: string) => request<Record<string, unknown>>(`/api/v1/reports?${qs}`, { admin: true }),
  dashboard: (qs: string) => request<Record<string, unknown>>(`/api/v1/reports/dashboard?${qs}`, { admin: true }),
  monthlySend: (month?: string) =>
    request<{ ok: boolean; status?: number; error?: string }>("/api/v1/reports/monthly-send", {
      method: "POST",
      admin: true,
      body: JSON.stringify(month ? { month } : {}),
    }),
  shifts: () => request<{ shifts: Array<Record<string, unknown>> }>("/api/v1/shifts", { admin: true }),
  saveShift: (body: { id?: string; name: string; startHm: string; endHm: string; breakMin?: number }) =>
    request<{ id: string }>("/api/v1/shifts", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  contracts: (employee?: string) =>
    request<{ contracts: Array<Record<string, unknown>> }>(
      employee ? `/api/v1/contracts?employee=${encodeURIComponent(employee)}` : "/api/v1/contracts",
      { admin: true },
    ),
  saveContract: (body: { employeeId: string; monthlySalary: number; weeklyHours: number; currency?: string }) =>
    request<{ id: string }>("/api/v1/contracts", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  saveSchedule: (body: {
    employeeId: string;
    weekday: number;
    startHm?: string;
    endHm?: string;
    lateGraceMin?: number;
    shiftId?: string;
  }) =>
    request<{ id: string }>("/api/v1/schedules", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  schedules: (employee?: string) =>
    request<{ schedules: Array<Record<string, unknown>> }>(
      employee ? `/api/v1/schedules?employee=${encodeURIComponent(employee)}` : "/api/v1/schedules",
      { admin: true },
    ),
  settings: () => request<Record<string, unknown>>("/api/v1/settings", { admin: true }),
  integrity: () =>
    request<{
      ok: boolean;
      chainSince: string | null;
      chain: { ok: boolean; checked: number; brokenAt: string | null; reason: string | null };
      punches: { checked: number; uncovered: number; mismatches: Array<{ id: string; problem: string; detail: string }> };
    }>("/api/v1/integrity", { admin: true }),
  createZone: (body: { name: string; countryId: string }) =>
    request<{ zone: { id: string; name: string } }>("/api/v1/zones", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  createCountry: (body: { code: string; name: string; timezone: string }) =>
    request<{ country: { id: string; code: string; name: string; timezone: string } }>("/api/v1/countries", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  updateCountry: (id: string, body: { code?: string; name?: string; timezone?: string }) =>
    request<{ country: { id: string; code: string; name: string; timezone: string } }>(`/api/v1/countries/${encodeURIComponent(id)}`, {
      method: "PATCH",
      admin: true,
      body: JSON.stringify(body),
    }),
  createSite: (body: { code: string; name: string; city: string; zoneId: string; timezone?: string }) =>
    request<{ site: Site }>("/api/v1/sites", { method: "POST", admin: true, body: JSON.stringify(body) }),
  updateSite: (id: string, body: { name?: string; city?: string; zoneId?: string; timezone?: string }) =>
    request<{ site: Site }>(`/api/v1/sites/${encodeURIComponent(id)}`, {
      method: "PATCH",
      admin: true,
      body: JSON.stringify(body),
    }),
  createTerminal: (body: { siteId: string; label?: string }) =>
    request<{ terminal: Terminal }>("/api/v1/terminals", { method: "POST", admin: true, body: JSON.stringify(body) }),
  revokeTerminal: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/terminals/${encodeURIComponent(id)}/revoke`, { method: "POST", admin: true }),
  renameTerminal: (id: string, label: string) =>
    request<{ terminal: Terminal }>(`/api/v1/terminals/${encodeURIComponent(id)}/rename`, {
      method: "POST",
      admin: true,
      body: JSON.stringify({ label }),
    }),
  /** Usuarios de la app (solo superadmin). La contraseña generada llega una sola vez. */
  users: () => request<{ users: AppUser[] }>("/api/v1/users", { admin: true }),
  catalogSites: () => request<{ sites: Site[]; zones: Array<{ id: string; name: string }> }>("/api/v1/sites", { admin: true }),
  createUser: (body: { name: string; email: string; role: string; scopeId?: string | null }) =>
    request<{ user: AppUser; password: string }>("/api/v1/users", { method: "POST", admin: true, body: JSON.stringify(body) }),
  resetUserPassword: (id: string) =>
    request<{ user: AppUser; password: string }>(`/api/v1/users/${encodeURIComponent(id)}/reset-password`, { method: "POST", admin: true }),
  setUserActive: (id: string, active: boolean) =>
    request<{ user: AppUser }>(`/api/v1/users/${encodeURIComponent(id)}`, { method: "PATCH", admin: true, body: JSON.stringify({ active }) }),
  setKioskPassword: (siteId: string, password: string) =>
    request<{ ok: boolean; users: number }>(`/api/v1/sites/${encodeURIComponent(siteId)}/kiosk-password`, {
      method: "POST",
      admin: true,
      body: JSON.stringify({ password }),
    }),
  brand: () =>
    request<{ brand: { name: string; primary: string; dark: string; light: string } | null }>("/api/v1/brand"),
  saveSettings: (body: Record<string, string>) =>
    request<{ ok: boolean }>("/api/v1/settings", {
      method: "PATCH",
      admin: true,
      body: JSON.stringify(body),
    }),
  corrections: (punchId?: string) =>
    request<{ corrections: unknown[] }>(`/api/v1/corrections${punchId ? `?punch=${encodeURIComponent(punchId)}` : ""}`, { admin: true }),
  createCorrection: (body: { punchId?: string; employeeId?: string; reason: string; newTs?: string; newType?: string }) =>
    request<{ correction: unknown }>("/api/v1/corrections", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  exceptions: () => request<{ exceptions: unknown[] }>("/api/v1/exceptions", { admin: true }),
  createException: (body: { employeeId: string; date: string; type: string; reason: string }) =>
    request<{ exception: unknown }>("/api/v1/exceptions", {
      method: "POST",
      admin: true,
      body: JSON.stringify(body),
    }),
  alerts: () => request<{ alerts: unknown[] }>("/api/v1/alerts", { admin: true }),
  ackAlert: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/alerts/${id}`, { method: "PATCH", admin: true }),
  enrollmentAudit: (employee?: string) =>
    request<{ audit: unknown[] }>(
      employee
        ? `/api/v1/enrollment-audit?employee=${encodeURIComponent(employee)}`
        : "/api/v1/enrollment-audit",
      { admin: true },
    ),
  people: (includeDeleted = false) =>
    request<{ employees: Employee[] }>(
      `/api/v1/employees?includeDeleted=${includeDeleted ? "1" : "0"}`,
      { admin: true },
    ),
  briefing: (day?: string, site?: string, country?: string, zone?: string) =>
    request<{
      briefing: { source: string; bullets: Array<{ text: string; href: string; cites: Array<{ type: string; id: string }> }> };
      llm: { provider: string };
    }>(
      `/api/v1/ai/briefing?${new URLSearchParams({
        ...(day ? { day } : {}),
        ...(site ? { site } : {}),
        ...(country ? { country } : {}),
        ...(zone ? { zone } : {}),
      }).toString()}`,
      { method: "POST", admin: true },
    ),
  chat: (body: { question: string; day?: string; siteId?: string; countryId?: string; zoneId?: string }) =>
    request<{
      answer: string;
      intent: string;
      cites: Array<{ type: string; id: string }>;
      source: string;
      missing: boolean;
      widgets?: Widget[];
      llm?: { provider: string; model: string | null };
    }>("/api/v1/ai/chat", { method: "POST", admin: true, body: JSON.stringify(body) }),
  anomalies: (qs = "") =>
    request<{ anomalies: Array<{
      id: string;
      kind: string;
      siteId: string | null;
      day: string;
      message: string;
      punchIds: string[];
      reviewed: boolean;
      reviewedBy: string | null;
    }> }>(`/api/v1/anomalies${qs ? `?${qs}` : ""}`, { admin: true }),
  scanAnomalies: (day?: string) =>
    request<{ created: number; anomalies: unknown[] }>(
      `/api/v1/anomalies${day ? `?day=${encodeURIComponent(day)}` : ""}`,
      { method: "POST", admin: true },
    ),
  reviewAnomaly: (id: string) =>
    request<{ anomaly: { id: string } }>(`/api/v1/anomalies/${id}`, {
      method: "PATCH",
      admin: true,
      body: JSON.stringify({ reviewed: true }),
    }),
  health: () =>
    request<{
      ok: boolean;
      today: { present: number; absent: number; enrolled: number; punches: number };
      terminals: Terminal[];
    }>("/api/health", { admin: true }),
};

/** Descarga el expediente PDF de un trabajador (la ruta exige el token en la cabecera). */
export async function downloadDossier(employeeId: string, from: string, to: string) {
  const res = await fetch(
    `/api/v1/employees/${encodeURIComponent(employeeId)}/dossier?from=${from}&to=${to}`,
    { headers: { Authorization: `Bearer ${getToken() ?? ""}` }, cache: "no-store" },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Error ${res.status}`);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "expediente.pdf";
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
  return { name, sha256: res.headers.get("x-document-sha256") };
}

export async function fetchAttendance(site?: string): Promise<{
  punches: Punch[];
  employees: Employee[];
  terminals: Terminal[];
  rows: AttendanceRow[];
}> {
  const [punchesRes, employeesRes, terminalsRes] = await Promise.all([
    api.punches(site),
    api.employees(site),
    api.terminals(),
  ]);
  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: TIMEZONE,
  });
  const rows: AttendanceRow[] = employeesRes.employees.map((employee) => {
    const mine = punchesRes.punches.filter((p) => p.employeeId === employee.id);
    const last = mine[0] ?? null;
    const lastIn = mine.find((p) => {
      const day = new Date(p.capturedAt).toLocaleDateString("en-CA", {
        timeZone: TIMEZONE,
      });
      return p.type === "IN" && p.decision === "matched" && day === today;
    });
    const lastOut = mine.find((p) => {
      const day = new Date(p.capturedAt).toLocaleDateString("en-CA", {
        timeZone: TIMEZONE,
      });
      return p.type === "OUT" && p.decision === "matched" && day === today;
    });
    const present = Boolean(
      lastIn &&
        (!lastOut ||
          new Date(lastIn.capturedAt).getTime() >
            new Date(lastOut.capturedAt).getTime()),
    );
    return { employee, status: present ? "present" : "absent", lastPunch: last };
  });
  return {
    punches: punchesRes.punches,
    employees: employeesRes.employees,
    terminals: terminalsRes.terminals,
    rows,
  };
}

/* ───────── Aplicación Tiendas: cronogramas, novedades, accesos, horas ───────── */

export type RegionSummary = {
  weekStart: string;
  zones: Array<{
    id: string;
    name: string;
    cities: Array<{
      city: string;
      sites: Array<{
        site: Site;
        employees: number;
        guests: number;
        incomplete: number;
        plan: { id: string; status: string; version: number } | null;
        approved: boolean;
        coverageGaps: number;
        warnings: number;
      }>;
    }>;
  }>;
  pending: { plans: Array<{ planId: string; siteId: string; site: string; version: number }>; novelties: number; urgent: number; excess: number };
};

const send = <T,>(path: string, method: string, body?: unknown) =>
  request<T>(path, { method, admin: true, body: body === undefined ? undefined : JSON.stringify(body) });

export const stores = {
  permissions: () => request<{ role: string; permissions: string[] }>("/api/v1/permissions", { admin: true }),
  portalPin: (employeeId: string) => send<{ pin: string; employeeName: string }>("/api/v1/portal/pin", "POST", { employeeId }),
  types: () => request<{ types: EmployeeType[] }>("/api/v1/employee-types", { admin: true }),
  /** ¿La cédula ya está en otra ficha? Devuelve el mensaje que dice en cuál, o null. */
  checkDocument: (doc: string, exclude?: string | null) =>
    request<{ duplicate: string | null }>(
      `/api/v1/document-check?${new URLSearchParams({ doc, ...(exclude ? { exclude } : {}) }).toString()}`,
      { admin: true },
    ),
  saveType: (body: Partial<EmployeeType>) => send<{ type: EmployeeType }>("/api/v1/employee-types", "POST", body),
  region: (week: string) => request<RegionSummary>(`/api/v1/region?week=${week}`, { admin: true }),
  /** `planId`: una versión anterior de esa semana (historial, solo consulta). */
  plan: (site: string, week: string, planId?: string) =>
    request<PlanView>(
      `/api/v1/plans?site=${encodeURIComponent(site)}&week=${week}${planId ? `&plan=${encodeURIComponent(planId)}` : ""}`,
      { admin: true },
    ),
  regionPlans: (week: string) => request<{ plans: PlanView[] }>(`/api/v1/plans?scope=region&week=${week}`, { admin: true }),
  openPlan: (siteId: string, weekStart: string, changeReason?: string) =>
    send<PlanView>("/api/v1/plans", "POST", { siteId, weekStart, changeReason }),
  saveCells: (planId: string, cells: CellInput[]) => send<PlanView>(`/api/v1/plans/${planId}`, "PUT", { cells }),
  planAction: (planId: string, action: "submit" | "approve" | "return" | "withdraw", comment?: string) =>
    send<PlanView>(`/api/v1/plans/${planId}`, "POST", { action, comment }),
  novelties: (qs = "") =>
    request<{ novelties: Novelty[]; types: { programada: string[]; urgente: string[] } }>(
      `/api/v1/novelties${qs ? `?${qs}` : ""}`,
      { admin: true },
    ),
  createNovelty: (body: Record<string, unknown>) => send<{ novelty: Novelty }>("/api/v1/novelties", "POST", body),
  decideNovelty: (id: string, decision: "aprobada" | "rechazada", comment?: string) =>
    send<{ novelty: Novelty }>(`/api/v1/novelties/${id}`, "PATCH", { decision, comment }),
  access: (history = false) => request<{ access: StoreAccess[] }>(`/api/v1/access${history ? "?history=1" : ""}`, { admin: true }),
  setAccess: (body: { employeeId: string; siteId: string; enabled: boolean; endDate?: string | null; reason?: string | null }) =>
    send<{ access: StoreAccess | null }>("/api/v1/access", "POST", body),
  revokeAccess: (id: string) => send<{ access: StoreAccess }>(`/api/v1/access/${id}`, "DELETE"),
  mobility: () => request<{ mobility: StoreAccess[]; reasons: string[] }>("/api/v1/mobility", { admin: true }),
  createMobility: (body: Record<string, unknown>) => send<{ mobility: StoreAccess & { interCity: boolean } }>("/api/v1/mobility", "POST", body),
  setSiteHours: (siteId: string, opensHm: string, closesHm: string) =>
    send<{ site: Site }>(`/api/v1/site-hours`, "PUT", { siteId, opensHm, closesHm }),
  siteHours: (siteId: string) => request<SiteHoursList>(`/api/v1/site-hours?siteId=${encodeURIComponent(siteId)}`, { admin: true }),
  currentSiteHours: () =>
    request<{ current: Record<string, { effectiveFrom: string | null; days: DayHours[]; upcoming: string | null }> }>("/api/v1/site-hours", {
      admin: true,
    }),
  setSiteWeekHours: (siteId: string, effectiveFrom: string, days: DayHours[]) =>
    send<SiteHoursList>("/api/v1/site-hours", "PUT", { siteId, effectiveFrom, days }),
  deleteSiteWeekHours: (siteId: string, from: string) =>
    send<SiteHoursList>(`/api/v1/site-hours?siteId=${encodeURIComponent(siteId)}&from=${from}`, "DELETE"),
  hours: (qs: string) => request<{ weekStart: string; cutAt: string; rows: HoursRow[] }>(`/api/v1/hours?${qs}`, { admin: true }),
  payrollHours: (qs: string) =>
    request<{ from: string; to: string; labels: Record<string, string>; rows: PayrollHoursRow[] }>(`/api/v1/payroll-hours?${qs}`, { admin: true }),
};

export type SiteHoursList = {
  siteId: string;
  today: string;
  schedules: Array<{ effectiveFrom: string; days: DayHours[]; createdBy: string; createdAt: string }>;
  current: string | null;
  fallback: { opensHm: string; closesHm: string } | null;
};

/** Descarga autenticada (CSV/XLSX) sin exponer el token en la URL. */
export async function downloadFile(path: string, filename: string) {
  const token = getToken();
  if (!token) throw new Error("Inicie sesión para descargar.");
  const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`No se pudo descargar (${response.status})`);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
