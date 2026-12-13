import { createHash } from "node:crypto";
import { ulid } from "ulidx";
import { openJson } from "@/lib/crypto-box";
import {
  getDb,
  getEmployee,
  getSiteByCode,
  listEmployees,
  listPunches,
  listSites,
  recordEvent,
  upsertPunch,
} from "@/lib/db";
import { officialHolidays as holidaysOfYear } from "@/lib/holidays";
import { insertAlert, listCountries, payrollCfg, siteIdsForScope } from "@/lib/db-ops";
import { periodHours } from "@/lib/payroll";
import { BUCKET_LABEL, BUCKETS, type Bucket } from "@/lib/payroll-co";
import { can, type Permission } from "@/lib/permissions";
import {
  addDays,
  cellMinutes,
  coverageGaps,
  hmToMin,
  isHm,
  mondayOf,
  totalsByEmployee,
  validateCell,
  weekDates,
  type CellKind,
  type CoverageGap,
  type PlanCell,
} from "@/lib/planning";
import type { SessionUser } from "@/lib/session";
import type { Employee, FaceTemplate, Punch, Site, SyncItem } from "@/lib/types";
import { computeWorkday, localDateTime, type Workday } from "@/lib/workday";
import { TIMEZONE } from "@/lib/config";

/* ───────────── errores y alcance ───────────── */

export class DomainError extends Error {
  status: 400 | 403 | 404 | 409;
  code: string;
  constructor(message: string, status: 400 | 403 | 404 | 409 = 400, code = "VALIDATION") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type StoreActor = Pick<SessionUser, "id" | "email" | "name" | "role" | "scopeType" | "scopeId">;

const SYSTEM = "sistema";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function scopeOf(actor: StoreActor) {
  return { role: actor.role, scopeType: actor.scopeType, scopeId: actor.scopeId };
}

export function requirePerm(actor: StoreActor, permission: Permission) {
  if (!can(actor.role, permission)) {
    throw new DomainError("Permiso insuficiente para esta acción", 403, "FORBIDDEN");
  }
}

/** Ids de tiendas visibles para el actor; null = todas. */
export function allowedSiteIds(actor: StoreActor): string[] | null {
  return siteIdsForScope(scopeOf(actor));
}

export function inScope(actor: StoreActor, siteId: string) {
  const allowed = allowedSiteIds(actor);
  return allowed === null || allowed.includes(siteId);
}

export function siteOrThrow(siteId: string): Site {
  const site = getSiteByCode(siteId);
  if (!site) throw new DomainError("Tienda no encontrada", 404, "NOT_FOUND");
  return site;
}

/** CP-14: un gerente que pide una tienda ajena recibe acceso denegado. */
export function assertSiteScope(actor: StoreActor, siteId: string): Site {
  const site = siteOrThrow(siteId);
  if (!inScope(actor, site.id)) {
    throw new DomainError("Tienda fuera de su alcance", 403, "FORBIDDEN");
  }
  return site;
}

function employeeOrThrow(id: string): Employee {
  const employee = getEmployee(id);
  if (!employee || employee.deleted) throw new DomainError("Empleado no encontrado", 404, "NOT_FOUND");
  return employee;
}

function assertDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !DATE.test(value)) {
    throw new DomainError(`${field} debe tener formato AAAA-MM-DD`);
  }
  return value;
}

function today(timeZone = TIMEZONE) {
  return localDateTime(new Date().toISOString(), timeZone).date;
}

function audit(type: string, actor: StoreActor | null, payload: Record<string, unknown>) {
  recordEvent(getDb(), type, { ...payload, by: actor?.email ?? SYSTEM, byName: actor?.name ?? SYSTEM });
}

/* ───────────── tipos de empleado / jornada (RF-02) ───────────── */

export type EmployeeType = {
  id: string;
  name: string;
  daysPerWeek: number | null;
  variableDays: boolean;
  weeklyHours: number | null;
  minWeeklyHours: number | null;
  isShiftLead: boolean;
  lunchMin: number;
  validFrom: string | null;
  active: boolean;
  note: string | null;
};

function mapType(row: Record<string, unknown>): EmployeeType {
  return {
    id: String(row.id),
    name: String(row.name),
    daysPerWeek: row.days_per_week == null ? null : Number(row.days_per_week),
    variableDays: Boolean(row.variable_days),
    weeklyHours: row.weekly_hours == null ? null : Number(row.weekly_hours),
    minWeeklyHours: row.min_weekly_hours == null ? null : Number(row.min_weekly_hours),
    isShiftLead: Boolean(row.is_shift_lead),
    lunchMin: Number(row.lunch_min ?? 30),
    validFrom: row.valid_from ? String(row.valid_from) : null,
    active: Boolean(row.active),
    note: row.note ? String(row.note) : null,
  };
}

export function listEmployeeTypes(): EmployeeType[] {
  return (getDb().prepare("SELECT * FROM employee_types ORDER BY name").all() as Record<string, unknown>[]).map(mapType);
}

function typesById() {
  return new Map(listEmployeeTypes().map((t) => [t.id, t]));
}

export function saveEmployeeType(input: Partial<EmployeeType>, actor: StoreActor): EmployeeType {
  requirePerm(actor, "types.manage");
  const name = input.name?.trim();
  if (!name) throw new DomainError("El nombre del tipo es obligatorio");
  const numOrNull = (v: unknown, field: string, max: number) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > max) throw new DomainError(`${field} fuera de rango`);
    return n;
  };
  const days = numOrNull(input.daysPerWeek, "Días por semana", 7);
  const weekly = numOrNull(input.weeklyHours, "Horas semanales", 84);
  const minWeekly = numOrNull(input.minWeeklyHours, "Mínimo semanal", 84);
  const lunch = numOrNull(input.lunchMin ?? 30, "Almuerzo", 180) ?? 30;
  if (!input.variableDays && days == null) throw new DomainError("Indique días por semana o marque días variables");
  if (weekly == null && minWeekly == null) throw new DomainError("Indique horas semanales o un mínimo semanal");
  const id = input.id || `et_${ulid().toLowerCase()}`;
  const before = getDb().prepare("SELECT * FROM employee_types WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  getDb()
    .prepare(
      `INSERT INTO employee_types (id, name, days_per_week, variable_days, weekly_hours, min_weekly_hours, is_shift_lead, lunch_min, valid_from, active, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, days_per_week=excluded.days_per_week, variable_days=excluded.variable_days,
         weekly_hours=excluded.weekly_hours, min_weekly_hours=excluded.min_weekly_hours, is_shift_lead=excluded.is_shift_lead,
         lunch_min=excluded.lunch_min, valid_from=excluded.valid_from, active=excluded.active, note=excluded.note, updated_at=excluded.updated_at`,
    )
    .run(
      id,
      name,
      days,
      input.variableDays ? 1 : 0,
      weekly,
      minWeekly,
      input.isShiftLead ? 1 : 0,
      lunch,
      input.validFrom ?? null,
      input.active === false ? 0 : 1,
      input.note ?? null,
      new Date().toISOString(),
    );
  const after = mapType(getDb().prepare("SELECT * FROM employee_types WHERE id = ?").get(id) as Record<string, unknown>);
  audit("employee_type.saved", actor, { id, before: before ? mapType(before) : null, after });
  return after;
}

/* ───────────── ficha de RR. HH. (RF-01) ───────────── */

export const EMPLOYMENT_STATUSES = ["activo", "inactivo", "retirado"] as const;
export const GENDERS = ["Femenino", "Masculino", "Otro"] as const;

/** Datos de contacto y de nómina de la ficha (texto libre, salvo género, celular y email). */
const CONTACT_FIELDS = {
  modality: { column: "modality", label: "La modalidad", max: 60 },
  costCenter: { column: "cost_center", label: "El centro de costo", max: 80 },
  gender: { column: "gender", label: "El género", max: 20 },
  phone: { column: "phone", label: "El celular", max: 20 },
  email: { column: "email", label: "El email", max: 120 },
  contactCity: { column: "contact_city", label: "La ciudad de contacto", max: 60 },
  contractNumber: { column: "payroll_contract", label: "El número de contrato", max: 10 },
} as const;
type ContactKey = keyof typeof CONTACT_FIELDS;

/** Normaliza y valida un dato de contacto; `null` lo borra. */
function contactValue(key: ContactKey, raw: string | null | undefined): string | null {
  const { label, max } = CONTACT_FIELDS[key];
  let v = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!v) return null;
  if (v.length > max) throw new DomainError(`${label} admite hasta ${max} caracteres`);
  if (key === "gender") {
    const g = v.toUpperCase();
    const found = GENDERS.find((x) => x.toUpperCase() === g || x[0] === g);
    if (!found) throw new DomainError(`El género debe ser ${GENDERS.join(", ")}`);
    v = found;
  }
  if (key === "email") {
    v = v.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new DomainError("El email no es válido (ej.: nombre@correo.com)");
  }
  if (key === "contractNumber" && !/^\d{1,10}$/.test(v)) throw new DomainError("El número de contrato son solo dígitos (ej.: 1 o 2)");
  if (key === "phone") {
    const digits = v.replace(/\D/g, "");
    if (!/^\+?[\d\s()-]+$/.test(v) || digits.length < 7 || digits.length > 15) {
      throw new DomainError("El celular debe tener entre 7 y 15 dígitos (ej.: 300 123 4567)");
    }
  }
  return v;
}

/** Datos exigidos antes de habilitar la planificación (RF-01). */
export function missingForPlanning(employee: Employee): string[] {
  const missing: string[] = [];
  if (!employee.documentId) missing.push("identificación");
  if (!employee.employeeTypeId) missing.push("tipo de jornada");
  if (!employee.role?.trim()) missing.push("cargo");
  return missing;
}

/** Salario mensual por empleado, leído de `contracts` (nómina); null si el rol no puede verlo. */
function salaryMap(actor: StoreActor): Map<string, number> | null {
  if (!can(actor.role, "employee.salary_view")) return null;
  const rows = getDb().prepare("SELECT employee_id, monthly_salary FROM contracts").all() as Array<{ employee_id: string; monthly_salary: number }>;
  return new Map(rows.map((r) => [r.employee_id, Number(r.monthly_salary)]));
}

/** Ficha laboral de RR. HH. El salario no va aquí: se gestiona en `contracts`. */
const DATE_LABEL: Record<string, string> = {
  hireDate: "La fecha de ingreso",
  birthDate: "La fecha de nacimiento",
  terminationDate: "La fecha de retiro",
};

/** AAAA-MM-DD que existe en el calendario (rechaza 2026-02-30). */
function isIsoDate(v: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Si la cédula ya está en otra ficha, el mensaje que dice en cuál (nombre, código, tienda y estado) y qué hacer;
 * null si está libre. Una ficha repetida (a menudo inactiva o de baja) no se ve en la lista de activas.
 */
export function documentClash(documentId: string, excludeId?: string | null): string | null {
  const doc = documentId.trim();
  if (!doc) return null;
  const clash = getDb()
    .prepare(
      `SELECT e.name, e.code, e.active, e.deleted_at, s.name AS site
         FROM employees e LEFT JOIN sites s ON s.id = e.site_id
        WHERE e.document_id = ? AND e.id <> ?`,
    )
    .get(doc, excludeId ?? "") as { name: string; code: string; active: number; deleted_at: string | null; site: string | null } | undefined;
  if (!clash) return null;
  const estado = clash.deleted_at ? "dada de baja" : clash.active ? "activa" : "inactiva";
  return (
    `Esa cédula ya está en la ficha de ${clash.name} (${clash.code}${clash.site ? `, ${clash.site}` : ""}, ${estado}). ` +
    "Si es la misma persona repetida, borre la cédula de esa ficha, guárdela y dela de baja; luego escríbala aquí."
  );
}

/** Revisión previa de la cédula (al salir del campo en la ficha): solo quien edita datos de RR. HH. */
export function checkDocument(actor: StoreActor, documentId: string, excludeId?: string | null) {
  requirePerm(actor, "employee.hr_edit");
  return { duplicate: documentClash(documentId, excludeId) };
}

export function updateEmployeeHr(
  id: string,
  patch: {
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
    contractNumber?: string | null;
  },
  actor: StoreActor,
): Employee {
  requirePerm(actor, "employee.hr_edit");
  const before = employeeOrThrow(id);
  assertSiteScope(actor, before.siteId);
  const db = getDb();
  // Se validan antes de escribir nada: un email mal escrito no deja la ficha a medio guardar.
  const contactUpdates = (Object.keys(CONTACT_FIELDS) as ContactKey[])
    .filter((key) => patch[key] !== undefined)
    .map((key) => [key, contactValue(key, patch[key])] as const);
  if (patch.documentId !== undefined) {
    const doc = patch.documentId?.trim() || null;
    if (doc) {
      const clash = documentClash(doc, id);
      if (clash) throw new DomainError(clash, 409, "DUPLICATE");
    }
    db.prepare("UPDATE employees SET document_id = ? WHERE id = ?").run(doc, id);
  }
  if (patch.employeeTypeId !== undefined) {
    if (patch.employeeTypeId && !typesById().has(patch.employeeTypeId)) throw new DomainError("Tipo de jornada inexistente");
    db.prepare("UPDATE employees SET employee_type_id = ? WHERE id = ?").run(patch.employeeTypeId || null, id);
  }
  if (patch.employmentStatus !== undefined) {
    if (!(EMPLOYMENT_STATUSES as readonly string[]).includes(patch.employmentStatus)) {
      throw new DomainError(`Estado laboral debe ser uno de: ${EMPLOYMENT_STATUSES.join(", ")}`);
    }
    db.prepare("UPDATE employees SET employment_status = ? WHERE id = ?").run(patch.employmentStatus, id);
  }
  const dates = {
    hireDate: patch.hireDate === undefined ? before.hireDate ?? null : patch.hireDate?.trim() || null,
    birthDate: patch.birthDate === undefined ? before.birthDate ?? null : patch.birthDate?.trim() || null,
    terminationDate: patch.terminationDate === undefined ? before.terminationDate ?? null : patch.terminationDate?.trim() || null,
  };
  for (const [k, v] of Object.entries(dates)) {
    if (v && !isIsoDate(v)) throw new DomainError(`${DATE_LABEL[k]} debe ser una fecha AAAA-MM-DD`);
  }
  if (dates.hireDate && dates.terminationDate && dates.terminationDate < dates.hireDate) {
    throw new DomainError("La fecha de retiro no puede ser anterior a la de ingreso");
  }
  if (dates.birthDate && dates.birthDate > todayIso()) throw new DomainError("La fecha de nacimiento no puede ser futura");
  db.prepare("UPDATE employees SET hire_date = ?, birth_date = ?, termination_date = ? WHERE id = ?").run(
    dates.hireDate,
    dates.birthDate,
    dates.terminationDate,
    id,
  );
  for (const [key, value] of contactUpdates) {
    db.prepare(`UPDATE employees SET ${CONTACT_FIELDS[key].column} = ? WHERE id = ?`).run(value, id);
  }
  const after = employeeOrThrow(id);
  const contact = (e: Employee) => Object.fromEntries((Object.keys(CONTACT_FIELDS) as ContactKey[]).map((k) => [k, e[k] ?? null]));
  audit("employee.hr_updated", actor, {
    id,
    siteId: after.siteId,
    before: {
      documentId: before.documentId,
      employeeTypeId: before.employeeTypeId,
      employmentStatus: before.employmentStatus,
      hireDate: before.hireDate,
      birthDate: before.birthDate,
      terminationDate: before.terminationDate,
      ...contact(before),
    },
    after: {
      documentId: after.documentId,
      employeeTypeId: after.employeeTypeId,
      employmentStatus: after.employmentStatus,
      hireDate: after.hireDate,
      birthDate: after.birthDate,
      terminationDate: after.terminationDate,
      ...contact(after),
    },
  });
  return after;
}

/* ───────────── tiendas autorizadas y movilidad (RF-09, RF-10) ───────────── */

export type AccessKind = "permanente" | "temporal" | "movilidad";

export type StoreAccess = {
  id: string;
  employeeId: string;
  siteId: string;
  kind: AccessKind;
  fromSiteId: string | null;
  startDate: string | null;
  endDate: string | null;
  reason: string | null;
  authorizedBy: string;
  createdAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
};

function mapAccess(row: Record<string, unknown>): StoreAccess {
  return {
    id: String(row.id),
    employeeId: String(row.employee_id),
    siteId: String(row.site_id),
    kind: row.kind as AccessKind,
    fromSiteId: row.from_site_id ? String(row.from_site_id) : null,
    startDate: row.start_date ? String(row.start_date) : null,
    endDate: row.end_date ? String(row.end_date) : null,
    reason: row.reason ? String(row.reason) : null,
    authorizedBy: String(row.authorized_by),
    createdAt: String(row.created_at),
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    revokedBy: row.revoked_by ? String(row.revoked_by) : null,
  };
}

function activeOn(row: StoreAccess, date: string) {
  if (row.revokedAt) return false;
  if (row.startDate && date < row.startDate) return false;
  if (row.endDate && date > row.endDate) return false;
  return true;
}

function overlaps(row: StoreAccess, from: string, to: string) {
  if (row.revokedAt) return false;
  if (row.endDate && row.endDate < from) return false;
  if (row.startDate && row.startDate > to) return false;
  return true;
}

function accessRows(employeeId?: string): StoreAccess[] {
  const rows = employeeId
    ? getDb().prepare("SELECT * FROM store_access WHERE employee_id = ? ORDER BY created_at DESC").all(employeeId)
    : getDb().prepare("SELECT * FROM store_access ORDER BY created_at DESC").all();
  return (rows as Record<string, unknown>[]).map(mapAccess);
}

/** Tiendas donde el empleado puede marcar en una fecha: su tienda base + accesos vigentes. */
export function authorizedSiteIdsOn(employeeId: string, date: string): Set<string> {
  const employee = getEmployee(employeeId);
  const ids = new Set<string>();
  if (employee) ids.add(employee.siteId);
  for (const row of accessRows(employeeId)) if (activeOn(row, date)) ids.add(row.siteId);
  return ids;
}

export function listAccess(actor: StoreActor, filters: { employeeId?: string; includeRevoked?: boolean } = {}) {
  const allowed = allowedSiteIds(actor);
  return accessRows(filters.employeeId).filter(
    (r) =>
      (filters.includeRevoked || !r.revokedAt) &&
      (allowed === null || allowed.includes(r.siteId) || (r.fromSiteId != null && allowed.includes(r.fromSiteId))),
  );
}

function assertEmployeeInScope(actor: StoreActor, employeeId: string) {
  const employee = employeeOrThrow(employeeId);
  if (!inScope(actor, employee.siteId)) throw new DomainError("Empleado fuera de su alcance", 403, "FORBIDDEN");
  return employee;
}

/** Casilla empleado × tienda (UI-06). `endDate` vacío = permanente. */
export function setStoreAccess(
  input: { employeeId: string; siteId: string; enabled: boolean; startDate?: string | null; endDate?: string | null; reason?: string | null },
  actor: StoreActor,
) {
  requirePerm(actor, "access.manage");
  const employee = assertEmployeeInScope(actor, input.employeeId);
  const site = assertSiteScope(actor, input.siteId);
  if (site.id === employee.siteId) throw new DomainError("La tienda base siempre está autorizada");
  const startDate = input.startDate ? assertDate(input.startDate, "Inicio") : null;
  const endDate = input.endDate ? assertDate(input.endDate, "Fin") : null;
  if (startDate && endDate && endDate < startDate) throw new DomainError("La fecha fin es anterior al inicio");
  const now = new Date().toISOString();
  const current = accessRows(employee.id).filter((r) => r.siteId === site.id && r.kind !== "movilidad" && !r.revokedAt);
  if (input.enabled) {
    if (current.length) return current[0];
    const row: StoreAccess = {
      id: ulid(),
      employeeId: employee.id,
      siteId: site.id,
      kind: endDate ? "temporal" : "permanente",
      fromSiteId: null,
      startDate,
      endDate,
      reason: input.reason?.trim() || null,
      authorizedBy: actor.email,
      createdAt: now,
      revokedAt: null,
      revokedBy: null,
    };
    insertAccess(row);
    audit("store_access.granted", actor, { ...row });
    return row;
  }
  for (const row of current) {
    getDb().prepare("UPDATE store_access SET revoked_at = ?, revoked_by = ? WHERE id = ?").run(now, actor.email, row.id);
    audit("store_access.revoked", actor, { id: row.id, employeeId: employee.id, siteId: site.id });
  }
  return null;
}

function insertAccess(row: StoreAccess) {
  getDb()
    .prepare(
      `INSERT INTO store_access (id, employee_id, site_id, kind, from_site_id, start_date, end_date, reason, authorized_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.id, row.employeeId, row.siteId, row.kind, row.fromSiteId, row.startDate, row.endDate, row.reason, row.authorizedBy, row.createdAt);
}

export const MOBILITY_REASONS = ["cobertura", "incapacidad", "capacitación", "apertura/cierre", "otra"] as const;

/** Movilidad temporal entre tiendas de la jurisdicción (RF-10). No toca la tienda base. */
export function createMobility(
  input: { employeeId: string; toSiteId: string; startDate: string; endDate: string; reason: string; note?: string | null },
  actor: StoreActor,
) {
  requirePerm(actor, "mobility.manage");
  const employee = assertEmployeeInScope(actor, input.employeeId);
  const to = assertSiteScope(actor, input.toSiteId);
  const from = siteOrThrow(employee.siteId);
  if (to.id === from.id) throw new DomainError("Origen y destino son la misma tienda");
  const startDate = assertDate(input.startDate, "Inicio");
  const endDate = assertDate(input.endDate, "Fin");
  if (endDate < startDate) throw new DomainError("La fecha fin es anterior al inicio");
  const reason = input.reason?.trim();
  if (!reason) throw new DomainError("El motivo es obligatorio");
  const row: StoreAccess = {
    id: ulid(),
    employeeId: employee.id,
    siteId: to.id,
    kind: "movilidad",
    fromSiteId: from.id,
    startDate,
    endDate,
    reason: input.note?.trim() ? `${reason} — ${input.note.trim()}` : reason,
    authorizedBy: actor.email,
    createdAt: new Date().toISOString(),
    revokedAt: null,
    revokedBy: null,
  };
  insertAccess(row);
  audit("mobility.authorized", actor, { ...row, interCity: from.city !== to.city });
  return { ...row, interCity: from.city !== to.city };
}

export function revokeAccess(id: string, actor: StoreActor) {
  const row = accessRows().find((r) => r.id === id);
  if (!row) throw new DomainError("Autorización no encontrada", 404, "NOT_FOUND");
  requirePerm(actor, row.kind === "movilidad" ? "mobility.manage" : "access.manage");
  assertSiteScope(actor, row.siteId);
  if (row.revokedAt) return row;
  const now = new Date().toISOString();
  getDb().prepare("UPDATE store_access SET revoked_at = ?, revoked_by = ? WHERE id = ?").run(now, actor.email, id);
  audit(row.kind === "movilidad" ? "mobility.revoked" : "store_access.revoked", actor, { id, employeeId: row.employeeId, siteId: row.siteId });
  return { ...row, revokedAt: now, revokedBy: actor.email };
}

/**
 * Galería del kiosco: empleados de la misma zona que la tienda, con `authorized` según
 * los permisos vigentes. Reconocer a un no autorizado permite registrar la excepción
 * (RF-12) en vez de perder la marcación.
 */
/** Quien puede marcar hoy en la tienda: su personal base y a quien se autorizó por casilla o movilidad. */
function galleryEmployees(site: Site): Employee[] {
  const date = today(site.timezone);
  // Así cada tablet no carga los rostros de todo el país (decisión 18-nov-2026).
  const guests = new Set(
    (getDb().prepare("SELECT * FROM store_access WHERE site_id = ? AND revoked_at IS NULL").all(site.id) as Record<string, unknown>[])
      .map(mapAccess)
      .filter((row) => activeOn(row, date))
      .map((row) => row.employeeId),
  );
  return listEmployees().filter((e) => (e.siteId === site.id || guests.has(e.id)) && e.active && e.employmentStatus !== "retirado");
}

/** Huella corta de quién está en la galería y con qué plantillas: cambia al enrolar, dar de baja o autorizar. */
function galleryVersionOf(employeeIds: string[], templateIds: string[]) {
  return createHash("sha1")
    .update(`${[...employeeIds].sort().join(",")}|${[...templateIds].sort().join(",")}`)
    .digest("hex")
    .slice(0, 16);
}

function templateRows(employeeIds: string[], columns: string) {
  if (!employeeIds.length) return [] as Record<string, unknown>[];
  return getDb()
    .prepare(`SELECT ${columns} FROM face_templates WHERE employee_id IN (${employeeIds.map(() => "?").join(",")})`)
    .all(...employeeIds) as Record<string, unknown>[];
}

/**
 * Versión de la galería de una tienda, sin descargar las plantillas. El kiosco la recibe en cada latido
 * (cada 12 s) y vuelve a bajar la galería solo cuando cambió: así un enrolamiento nuevo llega solo.
 */
export function kioskGalleryVersion(siteId: string): string {
  const ids = galleryEmployees(siteOrThrow(siteId)).map((e) => e.id);
  return galleryVersionOf(ids, templateRows(ids, "id").map((r) => String(r.id)));
}

export function kioskGallery(siteId: string): {
  employees: Array<Employee & { authorized: boolean }>;
  templates: FaceTemplate[];
  version: string;
} {
  const employees = galleryEmployees(siteOrThrow(siteId)).map((e) => ({ ...e, authorized: true }));
  const ids = employees.map((e) => e.id);
  const rows = templateRows(ids, "*");
  return {
    employees,
    templates: rows.map((row) => ({
      id: String(row.id),
      employeeId: String(row.employee_id),
      descriptor: openJson<number[]>(String(row.descriptor)),
      createdAt: String(row.created_at),
    })),
    version: galleryVersionOf(ids, rows.map((r) => String(r.id))),
  };
}

/* ───────────── novedades (RF-11, RF-12, RF-14) ───────────── */

export type NoveltyKind = "programada" | "urgente" | "exceso";
export type NoveltyStatus = "registrada" | "pendiente" | "aprobada" | "rechazada";

// «licencia» es la licencia remunerada; las demás ausencias son las del listado de novedades de Siesa (4-dic-2026).
export const PROGRAMMED_TYPES = [
  "vacaciones",
  "incapacidad",
  "capacitacion",
  "licencia",
  "licencia_no_remunerada",
  "accidente_trabajo",
  "licencia_paternidad",
  "licencia_maternidad",
  "dia_cumpleanos",
  "dia_familia",
  "matrimonio",
  "suspension",
  "ausencia_injustificada",
  "ausentismo",
  "retiro",
  "cambio_tienda",
  "otra",
] as const;
export const URGENT_TYPES = ["marcacion_no_autorizada", "entrada_fuera_de_turno", "cobertura_urgente", "otra_urgente"] as const;

/** Novedades programadas que impiden que el empleado cubra un turno ese día. */
const BLOCKING_TYPES = new Set([
  "vacaciones",
  "incapacidad",
  "capacitacion",
  "licencia",
  "licencia_no_remunerada",
  "accidente_trabajo",
  "licencia_paternidad",
  "licencia_maternidad",
  "dia_cumpleanos",
  "dia_familia",
  "matrimonio",
  "suspension",
  "ausencia_injustificada",
  "ausentismo",
  "retiro",
]);

export type Novelty = {
  id: string;
  kind: NoveltyKind;
  type: string;
  employeeId: string;
  employeeName: string | null;
  siteId: string | null;
  startDate: string;
  endDate: string;
  minutes: number | null;
  punchId: string | null;
  note: string | null;
  evidence: string | null;
  status: NoveltyStatus;
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
};

const NOVELTY_SELECT = `SELECT n.*, e.name AS employee_name, e.site_id AS home_site_id FROM novelties n LEFT JOIN employees e ON e.id = n.employee_id`;

function mapNovelty(row: Record<string, unknown>): Novelty {
  return {
    id: String(row.id),
    kind: row.kind as NoveltyKind,
    type: String(row.type),
    employeeId: String(row.employee_id),
    employeeName: row.employee_name ? String(row.employee_name) : null,
    siteId: row.site_id ? String(row.site_id) : row.home_site_id ? String(row.home_site_id) : null,
    startDate: String(row.start_date),
    endDate: String(row.end_date),
    minutes: row.minutes == null ? null : Number(row.minutes),
    punchId: row.punch_id ? String(row.punch_id) : null,
    note: row.note ? String(row.note) : null,
    evidence: row.evidence ? String(row.evidence) : null,
    status: row.status as NoveltyStatus,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    decidedBy: row.decided_by ? String(row.decided_by) : null,
    decidedAt: row.decided_at ? String(row.decided_at) : null,
    decisionComment: row.decision_comment ? String(row.decision_comment) : null,
  };
}

function getNovelty(id: string) {
  const row = getDb().prepare(`${NOVELTY_SELECT} WHERE n.id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? mapNovelty(row) : undefined;
}

function insertNovelty(n: Omit<Novelty, "employeeName" | "decidedBy" | "decidedAt" | "decisionComment">) {
  getDb()
    .prepare(
      `INSERT INTO novelties (id, kind, type, employee_id, site_id, start_date, end_date, minutes, punch_id, note, evidence, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(n.id, n.kind, n.type, n.employeeId, n.siteId, n.startDate, n.endDate, n.minutes, n.punchId, n.note, n.evidence, n.status, n.createdBy, n.createdAt);
  return getNovelty(n.id)!;
}

export function createNovelty(
  input: { kind: "programada" | "urgente"; type: string; employeeId: string; siteId?: string | null; startDate: string; endDate?: string | null; note?: string | null; evidence?: string | null },
  actor: StoreActor,
): Novelty {
  requirePerm(actor, "novelty.create");
  const employee = employeeOrThrow(input.employeeId);
  const siteId = input.siteId || employee.siteId;
  assertSiteScope(actor, siteId);
  const allowedTypes: readonly string[] = input.kind === "programada" ? PROGRAMMED_TYPES : URGENT_TYPES;
  if (!allowedTypes.includes(input.type)) throw new DomainError(`Tipo debe ser uno de: ${allowedTypes.join(", ")}`);
  const startDate = assertDate(input.startDate, "Inicio");
  const endDate = input.endDate ? assertDate(input.endDate, "Fin") : startDate;
  if (endDate < startDate) throw new DomainError("La fecha fin es anterior al inicio");
  if (input.kind === "urgente" && !input.note?.trim()) throw new DomainError("La causa es obligatoria en una novedad urgente");
  const novelty = insertNovelty({
    id: ulid(),
    kind: input.kind,
    type: input.type,
    employeeId: employee.id,
    siteId,
    startDate,
    endDate,
    minutes: null,
    punchId: null,
    note: input.note?.trim() || null,
    evidence: input.evidence?.trim() || null,
    // Toda novedad nueva entra a la cola de Pendientes (decisión de Ángel, 6-dic-2026: también las programadas).
    // Mientras está pendiente ya se ve en la malla y en el corte; si se rechaza, sale de ambos.
    status: "pendiente",
    createdBy: actor.email,
    createdAt: new Date().toISOString(),
  });
  audit("novelty.created", actor, { id: novelty.id, kind: novelty.kind, type: novelty.type, employeeId: employee.id, siteId, startDate, endDate });
  if (novelty.kind === "urgente") {
    insertAlert("novelty.urgent", `Novedad urgente de ${employee.name}: ${novelty.type} — ${novelty.note ?? ""}`, siteId, employee.id);
  }
  return novelty;
}

export function decideNovelty(id: string, decision: "aprobada" | "rechazada", comment: string | null | undefined, actor: StoreActor) {
  const novelty = getNovelty(id);
  if (!novelty) throw new DomainError("Novedad no encontrada", 404, "NOT_FOUND");
  // La entrada fuera de turno la aprueban el gerente de la tienda o RR. HH. (decisión 29-nov-2026).
  const reentry = novelty.type === "entrada_fuera_de_turno" && ["hr", "site_manager"].includes(actor.role);
  if (!reentry) requirePerm(actor, "novelty.decide");
  if (novelty.siteId) assertSiteScope(actor, novelty.siteId);
  if (novelty.status !== "pendiente") throw new DomainError(`La novedad ya está ${novelty.status}`, 409, "CONFLICT");
  if (decision === "rechazada" && !comment?.trim()) throw new DomainError("El rechazo exige un comentario");
  const now = new Date().toISOString();
  getDb()
    .prepare("UPDATE novelties SET status = ?, decided_by = ?, decided_at = ?, decision_comment = ? WHERE id = ?")
    .run(decision, actor.email, now, comment?.trim() || null, id);
  audit("novelty.decided", actor, { id, employeeId: novelty.employeeId, siteId: novelty.siteId, before: novelty.status, after: decision, comment: comment?.trim() || null, punchId: novelty.punchId });
  return getNovelty(id)!;
}

export function listNovelties(
  actor: StoreActor,
  filters: { status?: string; kind?: string; employeeId?: string; siteId?: string; from?: string; to?: string } = {},
): Novelty[] {
  requirePerm(actor, "novelty.view");
  const conditions: Array<[string, string | undefined]> = [
    ["n.status = ?", filters.status],
    ["n.kind = ?", filters.kind],
    ["n.employee_id = ?", filters.employeeId],
    ["COALESCE(n.site_id, e.site_id) = ?", filters.siteId],
    ["n.end_date >= ?", filters.from],
    ["n.start_date <= ?", filters.to],
  ];
  const active = conditions.filter(([, value]) => value);
  const clauses = active.map(([sql]) => sql);
  const params = active.map(([, value]) => value);
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = getDb().prepare(`${NOVELTY_SELECT} ${where} ORDER BY n.created_at DESC LIMIT 500`).all(...params) as Record<string, unknown>[];
  const allowed = allowedSiteIds(actor);
  return rows.map(mapNovelty).filter((n) => allowed === null || (n.siteId != null && allowed.includes(n.siteId)));
}

function noveltiesFor(employeeIds: string[], from: string, to: string): Novelty[] {
  if (!employeeIds.length) return [];
  const rows = getDb()
    .prepare(
      `${NOVELTY_SELECT} WHERE n.employee_id IN (${employeeIds.map(() => "?").join(",")}) AND n.end_date >= ? AND n.start_date <= ? AND n.status <> 'rechazada'`,
    )
    .all(...employeeIds, from, to) as Record<string, unknown>[];
  return rows.map(mapNovelty);
}

/* ───────────── cronograma semanal (RF-04, RF-05, RF-06, RF-11) ───────────── */

export type PlanStatus = "borrador" | "enviado" | "aprobado" | "devuelto" | "sustituido";

export type ShiftPlan = {
  id: string;
  siteId: string;
  weekStart: string;
  version: number;
  status: PlanStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  submittedBy: string | null;
  submittedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  comment: string | null;
  changeReason: string | null;
};

function mapPlan(row: Record<string, unknown>): ShiftPlan {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    weekStart: String(row.week_start),
    version: Number(row.version),
    status: row.status as PlanStatus,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    submittedBy: row.submitted_by ? String(row.submitted_by) : null,
    submittedAt: row.submitted_at ? String(row.submitted_at) : null,
    decidedBy: row.decided_by ? String(row.decided_by) : null,
    decidedAt: row.decided_at ? String(row.decided_at) : null,
    comment: row.comment ? String(row.comment) : null,
    changeReason: row.change_reason ? String(row.change_reason) : null,
  };
}

function plansFor(siteId: string, weekStart: string): ShiftPlan[] {
  return (getDb()
    .prepare("SELECT * FROM shift_plans WHERE site_id = ? AND week_start = ? ORDER BY version DESC")
    .all(siteId, weekStart) as Record<string, unknown>[]).map(mapPlan);
}

/** La semana ya tuvo una malla aprobada: queda cerrada y solo RR. HH. la cambia (nueva versión). */
function weekClosed(siteId: string, weekStart: string, exceptId?: string) {
  return plansFor(siteId, weekStart).some((p) => p.id !== exceptId && (p.status === "aprobado" || p.status === "sustituido"));
}

function requireAmend(actor: StoreActor, why: string) {
  if (!can(actor.role, "plan.amend")) throw new DomainError(`${why}: solo RR. HH. puede cambiarla.`, 403, "FORBIDDEN");
}

/** RR. HH. (plan.amend) puede todo lo que puede quien programa la tienda. */
function requirePlanPerm(actor: StoreActor, permission: "plan.edit" | "plan.submit") {
  if (!can(actor.role, "plan.amend")) requirePerm(actor, permission);
}

function planById(id: string) {
  const row = getDb().prepare("SELECT * FROM shift_plans WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  if (!row) throw new DomainError("Cronograma no encontrado", 404, "NOT_FOUND");
  return mapPlan(row);
}

function cellsOf(planId: string): PlanCell[] {
  return (getDb().prepare("SELECT * FROM shift_cells WHERE plan_id = ? ORDER BY employee_id, date").all(planId) as Record<string, unknown>[]).map(
    (row) => ({
      employeeId: String(row.employee_id),
      date: String(row.date),
      kind: row.kind as CellKind,
      startHm: row.start_hm ? String(row.start_hm) : null,
      endHm: row.end_hm ? String(row.end_hm) : null,
      lunchMin: row.lunch_min == null ? null : Number(row.lunch_min),
      note: row.note ? String(row.note) : null,
    }),
  );
}

export type PlannerEmployee = {
  id: string;
  name: string;
  code: string;
  role: string;
  typeId: string | null;
  typeName: string | null;
  isLead: boolean;
  weeklyHours: number | null;
  minWeeklyHours: number | null;
  daysPerWeek: number | null;
  missing: string[];
  /** Préstamo desde otra tienda (movilidad/acceso temporal) y fechas en que puede programarse aquí. */
  guestFrom: { siteId: string; siteName: string; dates: string[] } | null;
  /** Fechas en que el empleado base está en movilidad hacia otra tienda. */
  awayDates: Array<{ date: string; siteName: string }>;
};

function plannerEmployees(site: Site, dates: string[]): PlannerEmployee[] {
  const types = typesById();
  const sites = new Map(listSites().map((s) => [s.id, s]));
  const from = dates[0];
  const to = dates[dates.length - 1];
  const all = listEmployees().filter((e) => e.active && e.employmentStatus !== "retirado");
  const access = accessRows().filter((r) => overlaps(r, from, to));
  const result: PlannerEmployee[] = [];
  for (const e of all) {
    const type = e.employeeTypeId ? types.get(e.employeeTypeId) : undefined;
    const base = {
      id: e.id,
      name: e.name,
      code: e.code,
      role: e.role,
      typeId: type?.id ?? null,
      typeName: type?.name ?? null,
      isLead: Boolean(type?.isShiftLead),
      weeklyHours: type?.weeklyHours ?? null,
      minWeeklyHours: type?.minWeeklyHours ?? null,
      daysPerWeek: type?.daysPerWeek ?? null,
      missing: missingForPlanning(e),
    };
    const mine = access.filter((r) => r.employeeId === e.id);
    if (e.siteId === site.id) {
      const awayDates = mine
        .filter((r) => r.kind === "movilidad" && r.siteId !== site.id)
        .flatMap((r) => dates.filter((d) => activeOn(r, d)).map((d) => ({ date: d, siteName: sites.get(r.siteId)?.name ?? r.siteId })));
      result.push({ ...base, guestFrom: null, awayDates });
      continue;
    }
    const here = mine.filter((r) => r.siteId === site.id && r.kind !== "permanente");
    const guestDates = dates.filter((d) => here.some((r) => activeOn(r, d)));
    if (guestDates.length) {
      result.push({
        ...base,
        guestFrom: { siteId: e.siteId, siteName: sites.get(e.siteId)?.name ?? e.siteId, dates: guestDates },
        awayDates: [],
      });
    }
  }
  return result.sort((a, b) => Number(b.isLead) - Number(a.isLead) || a.name.localeCompare(b.name));
}

export type PlanView = {
  site: Site;
  weekStart: string;
  dates: string[];
  plan: ShiftPlan | null;
  approved: ShiftPlan | null;
  versions: ShiftPlan[];
  employees: PlannerEmployee[];
  cells: PlanCell[];
  totals: Record<string, number>;
  novelties: Novelty[];
  coverage: CoverageGap[];
  opensHm: string;
  closesHm: string;
  hoursConfirmed: boolean;
  /** Horario de cada fecha de la semana (horario por día con vigencia, 7-dic-2026). */
  days: DayHoursOf[];
  warnings: Array<{ employeeId: string | null; message: string }>;
};

const DEFAULT_OPEN = "07:00";
const DEFAULT_CLOSE = "22:00";

export function getPlanView(siteId: string, weekStartInput: string, actor: StoreActor, opts: { planId?: string } = {}): PlanView {
  requirePerm(actor, "plan.view");
  const site = assertSiteScope(actor, siteId);
  const weekStart = mondayOf(assertDate(weekStartInput, "Semana"));
  const dates = weekDates(weekStart);
  const versions = plansFor(site.id, weekStart);
  const plan = opts.planId ? versions.find((p) => p.id === opts.planId) ?? null : versions[0] ?? null;
  const approved = versions.find((p) => p.status === "aprobado") ?? null;
  const employees = plannerEmployees(site, dates);
  const cells = plan ? cellsOf(plan.id) : [];
  const totals = totalsByEmployee(cells);
  const novelties = noveltiesFor(employees.map((e) => e.id), dates[0], dates[6]);
  const blocked = new Set(
    novelties
      .filter((n) => n.kind === "programada" && BLOCKING_TYPES.has(n.type))
      .flatMap((n) => dates.filter((d) => d >= n.startDate && d <= n.endDate).map((d) => `${n.employeeId}|${d}`)),
  );
  for (const e of employees) for (const a of e.awayDates) blocked.add(`${e.id}|${a.date}`);
  const opensHm = site.opensHm || DEFAULT_OPEN;
  const closesHm = site.closesHm || DEFAULT_CLOSE;
  const days = hoursForDates(site, dates);
  const coverage = coverageGaps({
    dates,
    opensHm,
    closesHm,
    hoursByDate: Object.fromEntries(days.map((d) => [d.date, d])),
    cells: cells.filter((c) => !blocked.has(`${c.employeeId}|${c.date}`)),
    leadIds: new Set(employees.filter((e) => e.isLead).map((e) => e.id)),
  });
  const warnings: PlanView["warnings"] = [];
  if (!employees.some((e) => e.isLead)) warnings.push({ employeeId: null, message: "La tienda no tiene gerente ni coordinador asignado." });
  for (const e of employees) {
    const mine = cells.filter((c) => c.employeeId === e.id);
    const total = totals[e.id] ?? 0;
    const workDays = mine.filter((c) => c.kind === "turno").length;
    if (e.missing.length) warnings.push({ employeeId: e.id, message: `${e.name}: ficha incompleta (${e.missing.join(", ")}); no planificable.` });
    if (e.weeklyHours != null && total > e.weeklyHours * 60) {
      warnings.push({ employeeId: e.id, message: `${e.name}: ${Math.round(total / 6) / 10} h superan la jornada de referencia (${e.weeklyHours} h).` });
    }
    if (e.minWeeklyHours != null && mine.length && total < e.minWeeklyHours * 60) {
      warnings.push({ employeeId: e.id, message: `${e.name}: ${Math.round(total / 6) / 10} h por debajo del mínimo (${e.minWeeklyHours} h).` });
    }
    if (e.daysPerWeek != null && workDays > e.daysPerWeek) {
      warnings.push({ employeeId: e.id, message: `${e.name}: ${workDays} días de turno; su tipo prevé ${e.daysPerWeek}.` });
    }
    if (!e.guestFrom && workDays === 7) warnings.push({ employeeId: e.id, message: `${e.name}: sin día de descanso en la semana.` });
    for (const c of mine) {
      if (c.kind === "turno" && blocked.has(`${e.id}|${c.date}`)) {
        warnings.push({ employeeId: e.id, message: `${e.name}: turno el ${c.date} con novedad o movilidad registrada.` });
      }
    }
  }
  return {
    site,
    weekStart,
    dates,
    plan,
    approved,
    versions,
    employees,
    cells,
    totals,
    novelties,
    coverage,
    opensHm,
    closesHm,
    hoursConfirmed: days.every((d) => d.confirmed),
    days,
    warnings,
  };
}

/** Crea el borrador de la semana, o una nueva versión si la vigente ya fue enviada/aprobada (RF-05). */
export function openPlan(siteId: string, weekStartInput: string, actor: StoreActor, changeReason?: string | null): ShiftPlan {
  const site = assertSiteScope(actor, siteId);
  const weekStart = mondayOf(assertDate(weekStartInput, "Semana"));
  const versions = plansFor(site.id, weekStart);
  const latest = versions[0];
  if (weekClosed(site.id, weekStart)) requireAmend(actor, "La semana ya tiene malla aprobada y está cerrada");
  else requirePlanPerm(actor, "plan.edit");
  if (latest && (latest.status === "borrador" || latest.status === "devuelto")) return latest;
  if (latest?.status === "enviado") {
    throw new DomainError("La versión vigente está en revisión regional; espere la decisión.", 409, "CONFLICT");
  }
  if (latest && !changeReason?.trim()) {
    throw new DomainError("Una nueva versión de un cronograma aprobado exige justificar el cambio.");
  }
  const now = new Date().toISOString();
  const plan: ShiftPlan = {
    id: ulid(),
    siteId: site.id,
    weekStart,
    version: (latest?.version ?? 0) + 1,
    status: "borrador",
    createdBy: actor.email,
    createdAt: now,
    updatedAt: now,
    submittedBy: null,
    submittedAt: null,
    decidedBy: null,
    decidedAt: null,
    comment: null,
    changeReason: changeReason?.trim() || null,
  };
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO shift_plans (id, site_id, week_start, version, status, created_by, created_at, updated_at, change_reason)
       VALUES (?, ?, ?, ?, 'borrador', ?, ?, ?, ?)`,
    ).run(plan.id, site.id, weekStart, plan.version, actor.email, now, now, plan.changeReason);
    if (latest) {
      db.prepare(
        `INSERT INTO shift_cells (plan_id, employee_id, date, kind, start_hm, end_hm, lunch_min, note)
         SELECT ?, employee_id, date, kind, start_hm, end_hm, lunch_min, note FROM shift_cells WHERE plan_id = ?`,
      ).run(plan.id, latest.id);
    }
  })();
  audit("plan.opened", actor, { planId: plan.id, siteId: site.id, weekStart, version: plan.version, from: latest?.id ?? null, changeReason: plan.changeReason });
  return plan;
}

export type CellInput = Omit<PlanCell, "kind"> & { kind: CellKind | null };

export function savePlanCells(planId: string, cells: CellInput[], actor: StoreActor) {
  const plan = planById(planId);
  const site = assertSiteScope(actor, plan.siteId);
  if (weekClosed(plan.siteId, plan.weekStart, plan.id)) requireAmend(actor, "La semana ya tiene malla aprobada y está cerrada");
  else if (cells.some((c) => c.date < today(site.timezone))) requireAmend(actor, "Hay días que ya pasaron (cambio retroactivo)");
  else requirePlanPerm(actor, "plan.edit");
  if (plan.status !== "borrador" && plan.status !== "devuelto") {
    throw new DomainError(`El cronograma está ${plan.status}; abra una nueva versión para cambiarlo.`, 409, "CONFLICT");
  }
  const dates = weekDates(plan.weekStart);
  const employees = new Map(plannerEmployees(site, dates).map((e) => [e.id, e]));
  const errors: string[] = [];
  for (const cell of cells) {
    const employee = employees.get(cell.employeeId);
    const label = `${employee?.name ?? cell.employeeId} ${cell.date}`;
    if (!employee) errors.push(`${label}: no pertenece ni está autorizado en esta tienda`);
    // Gerentes y coordinadores los programa el gerente de zona (o RR. HH.); el gerente de tienda, solo a su personal (29-nov-2026).
    else if (employee.isLead && actor.role === "site_manager") {
      errors.push(`${label}: los turnos de gerentes y coordinadores los programa el gerente de zona`);
    }
    else if (cell.kind && employee.missing.length) errors.push(`${label}: ficha incompleta (${employee.missing.join(", ")})`);
    else if (employee.guestFrom && cell.kind && !employee.guestFrom.dates.includes(cell.date)) {
      errors.push(`${label}: fuera del período de movilidad autorizado`);
    }
    if (!dates.includes(cell.date)) errors.push(`${label}: fecha fuera de la semana`);
    if (cell.kind) for (const e of validateCell(cell as PlanCell)) errors.push(`${label}: ${e}`);
  }
  if (errors.length) throw new DomainError(errors.slice(0, 8).join("; "));
  const db = getDb();
  db.transaction(() => {
    const del = db.prepare("DELETE FROM shift_cells WHERE plan_id = ? AND employee_id = ? AND date = ?");
    const ins = db.prepare(
      "INSERT INTO shift_cells (plan_id, employee_id, date, kind, start_hm, end_hm, lunch_min, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const cell of cells) {
      del.run(planId, cell.employeeId, cell.date);
      if (!cell.kind) continue;
      const turno = cell.kind === "turno";
      ins.run(
        planId,
        cell.employeeId,
        cell.date,
        cell.kind,
        turno ? cell.startHm : null,
        turno ? cell.endHm : null,
        turno ? cell.lunchMin ?? 0 : null,
        cell.note?.trim() || null,
      );
    }
    db.prepare("UPDATE shift_plans SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), planId);
  })();
  audit("plan.updated", actor, { planId, siteId: site.id, weekStart: plan.weekStart, version: plan.version, changes: cells.length });
  return getPlanView(site.id, plan.weekStart, actor, { planId });
}

export function submitPlan(planId: string, actor: StoreActor) {
  const plan = planById(planId);
  if (weekClosed(plan.siteId, plan.weekStart, plan.id)) requireAmend(actor, "La semana ya tiene malla aprobada y está cerrada");
  else requirePlanPerm(actor, "plan.submit");
  const site = assertSiteScope(actor, plan.siteId);
  if (plan.status !== "borrador" && plan.status !== "devuelto") {
    throw new DomainError(`Solo se envía un borrador o un devuelto (está ${plan.status}).`, 409, "CONFLICT");
  }
  if (cellsOf(planId).length === 0) throw new DomainError("El cronograma está vacío.");
  const now = new Date().toISOString();
  getDb()
    .prepare("UPDATE shift_plans SET status = 'enviado', submitted_by = ?, submitted_at = ?, updated_at = ? WHERE id = ?")
    .run(actor.email, now, now, planId);
  const view = getPlanView(site.id, plan.weekStart, actor, { planId });
  audit("plan.submitted", actor, { planId, siteId: site.id, weekStart: plan.weekStart, version: plan.version, before: plan.status, coverageGaps: view.coverage.length });
  insertAlert(
    "plan.submitted",
    `Cronograma ${site.name} · semana ${plan.weekStart} · v${plan.version} enviado por ${actor.name} (${view.coverage.length} franjas sin responsable).`,
    site.id,
  );
  alertCoverageToHr(site, plan, view.coverage, "enviada");
  return view;
}

/**
 * Retirar una malla enviada para corregirla antes de que se decida (decisión 29-nov-2026).
 * Vuelve a borrador; queda en auditoría y se avisa a la tienda y al gerente de zona.
 */
export function withdrawPlan(planId: string, actor: StoreActor) {
  const plan = planById(planId);
  const site = assertSiteScope(actor, plan.siteId);
  if (plan.status !== "enviado") throw new DomainError(`Solo se retira una malla enviada (está ${plan.status}).`, 409, "CONFLICT");
  if (weekClosed(plan.siteId, plan.weekStart, plan.id)) requireAmend(actor, "La semana ya tiene malla aprobada y está cerrada");
  else requirePlanPerm(actor, "plan.submit");
  const now = new Date().toISOString();
  getDb()
    .prepare("UPDATE shift_plans SET status = 'borrador', submitted_by = NULL, submitted_at = NULL, updated_at = ? WHERE id = ?")
    .run(now, planId);
  audit("plan.withdrawn", actor, { planId, siteId: site.id, weekStart: plan.weekStart, version: plan.version, before: "enviado", after: "borrador", submittedBy: plan.submittedBy });
  insertAlert(
    "plan.withdrawn",
    `Malla de ${site.name} · semana ${plan.weekStart} · v${plan.version} retirada por ${actor.name} para corregirla; volverá a enviarse.`,
    site.id,
  );
  return getPlanView(site.id, plan.weekStart, actor, { planId });
}

export function decidePlan(planId: string, decision: "aprobado" | "devuelto", comment: string | null | undefined, actor: StoreActor) {
  const plan = planById(planId);
  // Una corrección de una semana cerrada la decide RR. HH.; las demás, el regional.
  if (weekClosed(plan.siteId, plan.weekStart, plan.id)) requireAmend(actor, "La semana ya tiene malla aprobada y está cerrada");
  else requirePerm(actor, "plan.decide");
  const site = assertSiteScope(actor, plan.siteId);
  if (plan.status !== "enviado") throw new DomainError(`Solo se decide un cronograma enviado (está ${plan.status}).`, 409, "CONFLICT");
  if (decision === "devuelto" && !comment?.trim()) throw new DomainError("La devolución exige observaciones.");
  const now = new Date().toISOString();
  const db = getDb();
  db.transaction(() => {
    if (decision === "aprobado") {
      db.prepare("UPDATE shift_plans SET status = 'sustituido', updated_at = ? WHERE site_id = ? AND week_start = ? AND status = 'aprobado'").run(
        now,
        plan.siteId,
        plan.weekStart,
      );
    }
    db.prepare("UPDATE shift_plans SET status = ?, decided_by = ?, decided_at = ?, comment = ?, updated_at = ? WHERE id = ?").run(
      decision,
      actor.email,
      now,
      comment?.trim() || null,
      now,
      planId,
    );
  })();
  const view = getPlanView(site.id, plan.weekStart, actor, { planId });
  audit("plan.decided", actor, {
    planId,
    siteId: site.id,
    weekStart: plan.weekStart,
    version: plan.version,
    before: plan.status,
    after: decision,
    comment: comment?.trim() || null,
    coverageGaps: view.coverage.length,
  });
  if (decision === "aprobado") alertCoverageToHr(site, plan, view.coverage, "aprobada");
  return view;
}

/**
 * La falta de gerente o coordinador no bloquea la malla (decisión 18-nov-2026): avisa a RR. HH.
 * La alerta va sin tienda, así que solo la ven los perfiles de alcance total (RR. HH. y superadmin).
 */
function alertCoverageToHr(site: Site, plan: ShiftPlan, gaps: CoverageGap[], what: string) {
  if (!gaps.length) return;
  const list = gaps.slice(0, 6).map((g) => `${g.date} ${g.fromHm}-${g.toHm}`).join(", ");
  insertAlert(
    "plan.coverage_gap",
    `RR. HH.: malla ${what} de ${site.name} (semana ${plan.weekStart}, v${plan.version}) con ${gaps.length} franja(s) sin gerente ni coordinador: ${list}${gaps.length > 6 ? "…" : ""}.`,
    null,
  );
}

/** Cronogramas de la semana para todas las tiendas visibles (UI-03, CP-05). */
export function regionPlans(actor: StoreActor, weekStart: string) {
  requirePerm(actor, "plan.view");
  const allowed = allowedSiteIds(actor);
  return listSites()
    .filter((s) => allowed === null || allowed.includes(s.id))
    .map((s) => getPlanView(s.id, weekStart, actor));
}

/* ───────────── horas: previsto vs. efectivo (RF-08, RF-13, RF-14, RF-15) ───────────── */

export type HoursRow = {
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  documentId: string | null;
  siteId: string;
  siteName: string;
  zoneId: string | null;
  role: string;
  typeName: string | null;
  salary?: number | null;
  referenceMin: number | null;
  minimumMin: number | null;
  plannedMin: number | null;
  workedMin: number;
  lunchMin: number;
  diffMin: number | null;
  excessMin: number;
  shortfallMin: number;
  restDays: number;
  incidents: number;
  days: Array<{
    date: string;
    plannedMin: number | null;
    plannedKind: CellKind | null;
    plannedStartHm: string | null;
    plannedEndHm: string | null;
    plannedLunchMin: number | null;
    /** Minutos tarde contra la entrada del turno aprobado (0 si llegó a tiempo o no hay turno). */
    lateMin: number;
    /** Minutos antes de la entrada del turno aprobado (0 si llegó a tiempo o no hay turno). */
    earlyMin: number;
    workday: Workday | null;
  }>;
  excessNovelty: { id: string; status: NoveltyStatus } | null;
  pendingReview: boolean;
};

const LATE_GRACE_MIN = 10;
/** Llegar más de 10 min antes de la entrada programada cuenta como llegada temprana (puede sumar horas no programadas). */
const EARLY_GRACE_MIN = 10;

function approvedCellsForWeek(weekStart: string) {
  const plans = getDb().prepare("SELECT id FROM shift_plans WHERE week_start = ? AND status = 'aprobado'").all(weekStart) as Array<{ id: string }>;
  return plans.flatMap((p) => cellsOf(p.id));
}

function hoursFor(employee: Employee, weekStart: string, approvedCells: PlanCell[], sites: Map<string, Site>, types: Map<string, EmployeeType>, salary: number | null = null): HoursRow {
  const dates = weekDates(weekStart);
  const home = sites.get(employee.siteId);
  const type = employee.employeeTypeId ? types.get(employee.employeeTypeId) : undefined;
  const punches = listPunches({
    employeeId: employee.id,
    from: `${addDays(weekStart, -1)}T00:00:00Z`,
    to: `${addDays(weekStart, 8)}T00:00:00Z`,
    limit: 5000,
    order: "asc",
  }).filter((p) => p.decision === "matched" || p.decision === "queued");
  const mine = approvedCells.filter((c) => c.employeeId === employee.id);
  // Un turno que cruza la medianoche (17:30–02:00) termina al día siguiente: las marcas de esa madrugada,
  // hasta 4 h después de la salida programada, pertenecen al día en que empezó el turno.
  const overnight = new Map(
    mine
      .filter((c) => c.kind === "turno" && c.startHm && c.endHm && hmToMin(c.endHm) <= hmToMin(c.startHm))
      .map((c) => [c.date, hmToMin(c.endHm!)]),
  );
  const byDate = new Map<string, Punch[]>();
  for (const p of punches) {
    const tz = sites.get(p.siteId)?.timezone ?? home?.timezone ?? TIMEZONE;
    const local = localDateTime(p.capturedAt, tz);
    const before = addDays(local.date, -1);
    const end = overnight.get(before);
    const date = end != null && hmToMin(local.hm) <= end + 240 ? before : local.date;
    if (!dates.includes(date)) continue;
    byDate.set(date, [...(byDate.get(date) ?? []), p]);
  }
  const hasPlan = mine.length > 0;
  const tz = home?.timezone ?? TIMEZONE;
  const days = dates.map((date) => {
    const cell = mine.find((c) => c.date === date) ?? null;
    const dayPunches = byDate.get(date) ?? [];
    const workday = dayPunches.length ? computeWorkday(dayPunches, tz, cell?.kind === "turno" && cell.lunchMin != null ? cell.lunchMin : (type?.lunchMin ?? 30)) : null;
    // Llegada tarde contra la entrada del turno aprobado (10 min de gracia, como el reporte diario).
    // Y llegada temprana: más de 10 min antes de la entrada programada.
    let lateMin = 0;
    let earlyMin = 0;
    if (cell?.kind === "turno" && cell.startHm && workday?.firstIn) {
      let diff = hmToMin(workday.firstIn) - hmToMin(cell.startHm);
      if (diff < -720) diff += 1440;
      if (diff > 720) diff -= 1440;
      if (diff > LATE_GRACE_MIN) lateMin = diff;
      if (diff < -EARLY_GRACE_MIN) earlyMin = -diff;
    }
    return {
      date,
      plannedMin: hasPlan ? (cell ? cellMinutes(cell) : 0) : null,
      plannedKind: cell?.kind ?? null,
      plannedStartHm: cell?.kind === "turno" ? (cell.startHm ?? null) : null,
      plannedEndHm: cell?.kind === "turno" ? (cell.endHm ?? null) : null,
      plannedLunchMin: cell?.kind === "turno" ? (cell.lunchMin ?? null) : null,
      lateMin,
      earlyMin,
      // El almuerzo se compara con el programado en ese turno; sin turno, con el de su jornada.
      workday,
    };
  });
  const workedMin = days.reduce((sum, d) => sum + (d.workday?.workedMin ?? 0), 0);
  const lunchMin = days.reduce((sum, d) => sum + (d.workday?.lunchMin ?? 0), 0);
  const plannedMin = hasPlan ? days.reduce((sum, d) => sum + (d.plannedMin ?? 0), 0) : null;
  const referenceMin = type?.weeklyHours != null ? Math.round(type.weeklyHours * 60) : null;
  const minimumMin = type?.minWeeklyHours != null ? Math.round(type.minWeeklyHours * 60) : null;
  const excess = getDb()
    .prepare("SELECT id, status FROM novelties WHERE employee_id = ? AND kind = 'exceso' AND start_date = ? ORDER BY created_at DESC LIMIT 1")
    .get(employee.id, weekStart) as { id: string; status: NoveltyStatus } | undefined;
  const incidents = days.reduce((sum, d) => sum + (d.workday?.incidents.length ?? 0), 0);
  const excessMin = referenceMin != null ? Math.max(0, workedMin - referenceMin) : 0;
  return {
    employeeId: employee.id,
    employeeName: employee.name,
    employeeCode: employee.code,
    documentId: employee.documentId ?? null,
    siteId: employee.siteId,
    siteName: home?.name ?? employee.siteId,
    zoneId: home?.zoneId ?? null,
    role: employee.role,
    typeName: type?.name ?? null,
    salary,
    referenceMin,
    minimumMin,
    plannedMin,
    workedMin,
    lunchMin,
    diffMin: plannedMin == null ? null : workedMin - plannedMin,
    excessMin,
    shortfallMin: minimumMin != null ? Math.max(0, minimumMin - workedMin) : 0,
    restDays: days.filter((d) => d.plannedKind === "descanso").length,
    incidents,
    days,
    excessNovelty: excess ?? null,
    pendingReview: incidents > 0 || excess?.status === "pendiente" || (excessMin > 0 && !excess),
  };
}

export function weeklyHours(
  actor: StoreActor,
  filters: { weekStart: string; siteId?: string; zoneId?: string; employeeId?: string; review?: "pendiente" | "ok" },
): HoursRow[] {
  requirePerm(actor, "hours.view");
  const weekStart = mondayOf(assertDate(filters.weekStart, "Semana"));
  if (filters.siteId) assertSiteScope(actor, filters.siteId);
  const allowed = allowedSiteIds(actor);
  const sites = new Map(listSites().map((s) => [s.id, s]));
  const types = typesById();
  const approved = approvedCellsForWeek(weekStart);
  const salaries = salaryMap(actor);
  return listEmployees()
    .filter((e) => allowed === null || allowed.includes(e.siteId))
    .filter((e) => !filters.siteId || e.siteId === siteOrThrow(filters.siteId).id)
    .filter((e) => !filters.zoneId || sites.get(e.siteId)?.zoneId === filters.zoneId)
    .filter((e) => !filters.employeeId || e.id === filters.employeeId)
    .map((e) => hoursFor(e, weekStart, approved, sites, types, salaries?.get(e.id) ?? null))
    .filter((r) => !filters.review || (filters.review === "pendiente" ? r.pendingReview : !r.pendingReview));
}

/* ───────────── vista del colaborador: solo lo suyo, solo lectura ───────────── */

export type OwnDay = {
  date: string;
  /** Turno de la malla aprobada (sin malla aprobada: null). */
  planned: { kind: CellKind; startHm: string | null; endHm: string | null; lunchMin: number | null } | null;
  marks: { in: string | null; lunchOut: string | null; lunchIn: string | null; out: string | null };
  workedMin: number | null;
  /** Contra la entrada del turno aprobado: minutos tarde o minutos antes (0 = a tiempo o sin turno). */
  lateMin: number;
  earlyMin: number;
  incidents: string[];
};

/**
 * Días de un período para el propio colaborador: malla aprobada, sus cuatro marcas y horas netas.
 * Reutiliza el mismo cálculo que ve RR. HH. en Horas; nunca incluye salario ni valores.
 */
export function ownDays(employeeId: string, fromInput: string, toInput: string): OwnDay[] {
  const from = assertDate(fromInput, "Desde");
  const to = assertDate(toInput, "Hasta");
  if (to < from) throw new DomainError("El período está invertido");
  if (addDays(from, 31) < to) throw new DomainError("El período no puede pasar de 31 días");
  const employee = employeeOrThrow(employeeId);
  const sites = new Map(listSites().map((s) => [s.id, s]));
  const types = typesById();
  const days: OwnDay[] = [];
  for (let week = mondayOf(from); week <= to; week = addDays(week, 7)) {
    const row = hoursFor(employee, week, approvedCellsForWeek(week), sites, types, null);
    for (const d of row.days) {
      if (d.date < from || d.date > to) continue;
      days.push({
        date: d.date,
        planned: d.plannedKind
          ? { kind: d.plannedKind, startHm: d.plannedStartHm, endHm: d.plannedEndHm, lunchMin: d.plannedLunchMin }
          : null,
        marks: {
          in: d.workday?.firstIn ?? null,
          lunchOut: d.workday?.lunchOut ?? null,
          lunchIn: d.workday?.lunchIn ?? null,
          out: d.workday?.lastOut ?? null,
        },
        workedMin: d.workday?.workedMin ?? null,
        lateMin: d.lateMin,
        earlyMin: d.earlyMin,
        incidents: d.workday?.incidents ?? [],
      });
    }
  }
  return days;
}

/* ───────────── horas para nómina por período (sin valores) ───────────── */

/** Un día del corte de nómina, para el cálculo detallado (marcas originales y redondeadas, horas por concepto). */
export type PayrollDay = {
  date: string;
  /** "festivo", "domingo" o "" (día común). */
  dayKind: "festivo" | "domingo" | "";
  /** Turno aprobado: «07:00–16:00 · almuerzo 30 min», «descanso», «novedad» o null (sin malla aprobada). */
  planned: string | null;
  marks: { in: string | null; breakOut: string | null; breakIn: string | null; out: string | null };
  rounded: { in: string | null; breakOut: string | null; breakIn: string | null; out: string | null };
  hours: Record<Bucket, number>;
  workedHours: number;
  lateMin: number;
  notes: string[];
};

export type PayrollHoursRow = {
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  documentId: string | null;
  /** Número de contrato en Siesa (vacío = 1). */
  contractNumber: string | null;
  siteName: string;
  typeName: string | null;
  /**
   * Horas por categoría legal (Colombia), con las marcas REDONDEADAS a la media hora (regla de nómina) y
   * clasificadas minuto a minuto contra el turno aprobado de cada día.
   */
  hours: Record<Bucket, number>;
  workedHours: number;
  lateDays: number;
  lateMin: number;
  earlyDays: number;
  earlyMin: number;
  lunchOverDays: number;
  lunchOverMin: number;
  /** Días con turno aprobado y sin ninguna marca (por revisar: pueden tener justificación). */
  absences: string[];
  /** Días trabajados sin turno aprobado: sus horas cuentan como ordinarias (con recargos) y no generan extras. */
  workedWithoutPlan: string[];
  /** Novedades programadas que tocan el período: días por tipo (vacaciones, incapacidad…). */
  noveltyDays: Record<string, number>;
  /** Estado de la autorización de horas adicionales de cada semana con exceso. */
  excessWeeks: Array<{ weekStart: string; excessMin: number; status: string }>;
  incidents: number;
  /** Detalle por día (solo días con marcas o turno). */
  days: PayrollDay[];
};

const MARK_SLOT: Record<string, keyof PayrollDay["marks"]> = { IN: "in", BREAK_START: "breakOut", BREAK_END: "breakIn", OUT: "out" };

/**
 * Marcas de cada jornada, asignadas al día en que empezó (un turno nocturno lleva su salida de madrugada al día
 * anterior). Guarda la primera marca de cada tipo y, para la salida, la última.
 */
function marksByShiftDay(punches: Punch[], timeZone = TIMEZONE) {
  const out = new Map<string, PayrollDay["marks"]>();
  let current: string | null = null;
  for (const p of [...punches].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))) {
    const slot = MARK_SLOT[p.type];
    if (!slot) continue;
    const local = localDateTime(p.capturedAt, timeZone);
    if (p.type === "IN" || !current) current = local.date;
    const day = out.get(current) ?? { in: null, breakOut: null, breakIn: null, out: null };
    if (slot === "out" || !day[slot]) day[slot] = local.hm;
    out.set(current, day);
    if (p.type === "OUT") current = null;
  }
  return out;
}

/** Horas trabajadas de un período (máx. 31 días) por categoría de nómina, tardanzas, almuerzos, ausencias y novedades. Sin salarios ni valores. */
export function payrollHours(
  actor: StoreActor,
  filters: { from: string; to: string; siteId?: string; zoneId?: string; employeeId?: string },
): { from: string; to: string; labels: Record<Bucket, string>; rows: PayrollHoursRow[] } {
  requirePerm(actor, "payroll.view");
  const from = assertDate(filters.from, "Desde");
  const to = assertDate(filters.to, "Hasta");
  if (to < from) throw new DomainError("«Hasta» no puede ser anterior a «Desde»");
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  if (dates.length > 31) throw new DomainError("El período no puede pasar de 31 días");
  if (filters.siteId) assertSiteScope(actor, filters.siteId);
  const allowed = allowedSiteIds(actor);
  const sites = new Map(listSites().map((s) => [s.id, s]));
  const types = typesById();
  const weeks = [...new Set(dates.map((d) => mondayOf(d)))];
  const approvedByWeek = new Map(weeks.map((w) => [w, approvedCellsForWeek(w)]));
  const approved = [...approvedByWeek.values()].flat();
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))];
  const cfg = payrollCfg();
  const holidays = new Set(cfg.holidays);
  const inRange = (d: string) => d >= from && d <= to;
  const countryCodeById = new Map(listCountries().map((c) => [c.id, c.code]));
  const holidayYears = new Map<string, Set<string>>();
  const officialHolidays = (d: string, countryCode?: string | null) => {
    const key = `${countryCode ?? ""}:${d.slice(0, 4)}`;
    let set = holidayYears.get(key);
    if (!set) {
      set = new Set(holidaysOfYear(Number(d.slice(0, 4)), countryCode));
      holidayYears.set(key, set);
    }
    return set;
  };
  const kindOf = (d: string, countryCode?: string | null): PayrollDay["dayKind"] => {
    if (holidays.has(d) || officialHolidays(d, countryCode).has(d)) return "festivo";
    return new Date(`${d}T12:00:00Z`).getUTCDay() === 0 ? "domingo" : "";
  };

  const employees = listEmployees()
    .filter((e) => allowed === null || allowed.includes(e.siteId))
    .filter((e) => !filters.siteId || e.siteId === siteOrThrow(filters.siteId).id)
    .filter((e) => !filters.zoneId || sites.get(e.siteId)?.zoneId === filters.zoneId)
    .filter((e) => !filters.employeeId || e.id === filters.employeeId);

  const rows = employees.map((e): PayrollHoursRow => {
    const type = e.employeeTypeId ? types.get(e.employeeTypeId) : undefined;
    const cells = new Map(approved.filter((c) => c.employeeId === e.id).map((c) => [c.date, c]));
    const scheduleFor = (day: string) => {
      const c = cells.get(day);
      return c?.kind === "turno" && c.startHm && c.endHm ? { startMin: hmToMin(c.startHm), endMin: hmToMin(c.endHm), breakMin: c.lunchMin ?? 0 } : null;
    };
    const site = sites.get(e.siteId);
    const countryCode = site?.countryId ? countryCodeById.get(site.countryId) : undefined;
    const tz = site?.timezone || TIMEZONE;
    const punches = listPunches({ employeeId: e.id, from: `${addDays(from, -1)}T00:00:00Z`, to: `${addDays(to, 2)}T12:00:00Z`, limit: 10000, order: "asc" }).filter(
      (p) => p.decision === "matched" || p.decision === "queued",
    );
    // Regla de nómina: cada marca se redondea a la media hora antes de calcular (ver `periodHours`).
    const period = periodHours({ punches, scheduleFor, months, extraHolidays: cfg.holidays, inRange, countryCode, timeZone: tz });
    const { hours, hoursByDay, rounded, built } = period;
    const lunchFor = (day: string) => scheduleFor(day)?.breakMin ?? 0;
    const workedDays = new Set(Object.entries(period.minutesByDay).filter(([, min]) => min > 0).map(([day]) => day));
    const weekly = weeks.map((w) => hoursFor(e, w, approvedByWeek.get(w)!, sites, types));
    const days = weekly.flatMap((r) => r.days).filter((d) => inRange(d.date));
    const novelties = (getDb()
      .prepare("SELECT type, start_date, end_date FROM novelties WHERE employee_id = ? AND kind = 'programada' AND status NOT IN ('rechazada', 'anulada') AND start_date <= ? AND end_date >= ?")
      .all(e.id, to, from) as Array<{ type: string; start_date: string; end_date: string }>);
    const noveltyDays: Record<string, number> = {};
    const covered = new Set<string>();
    for (const n of novelties) for (const d of dates) if (d >= n.start_date && d <= n.end_date) { noveltyDays[n.type] = (noveltyDays[n.type] ?? 0) + 1; covered.add(d); }
    const absences = dates.filter((d) => cells.get(d)?.kind === "turno" && !workedDays.has(d) && !covered.has(d) && !days.find((x) => x.date === d)?.workday);
    const late = days.filter((d) => d.lateMin > 0);
    const early = days.filter((d) => d.earlyMin > 0);
    const lunchOver = days.filter((d) => (d.workday?.lunchDiffMin ?? 0) > 0);
    const workedWithoutPlan = [...workedDays].filter((d) => inRange(d) && cells.get(d)?.kind !== "turno").sort();

    // Detalle por día para el archivo «cálculo detallado».
    const original = marksByShiftDay(punches, tz);
    const roundedMarks = marksByShiftDay(rounded, tz);
    const detail: PayrollDay[] = dates
      .filter((d) => original.has(d) || cells.has(d) || hoursByDay[d])
      .map((d) => {
        const c = cells.get(d);
        const dayHours = hoursByDay[d] ?? (Object.fromEntries(BUCKETS.map((b) => [b, 0])) as Record<Bucket, number>);
        const marks = original.get(d) ?? { in: null, breakOut: null, breakIn: null, out: null };
        const notes: string[] = [];
        const worked = BUCKETS.reduce((sum, b) => sum + dayHours[b], 0);
        if (worked > 0 && c?.kind !== "turno") notes.push("Sin malla aprobada: todo cuenta como ordinario, sin extras");
        if (built.assumedBreakDays.has(d)) notes.push(`Falta el regreso del descanso: se asumieron ${lunchFor(d) || 30} min`);
        if (worked > 0 && !built.breakDays.has(d) && lunchFor(d) > 0) notes.push(`Sin marcas de descanso: se descontó el almuerzo programado (${lunchFor(d)} min)`);
        if (worked > 0 && !built.breakDays.has(d) && lunchFor(d) === 0 && worked > 6) notes.push("Sin marcas de descanso ni almuerzo programado: no se descontó descanso");
        if (marks.in && !marks.out) notes.push(c?.kind === "turno" ? "Falta la salida: se contó hasta el fin del turno aprobado" : "Falta la salida: no se cuentan horas");
        if (!marks.in && marks.out) notes.push("Falta la entrada: no se cuentan horas");
        if (c?.kind === "turno" && !marks.in && !marks.out && !covered.has(d)) notes.push("Turno aprobado sin marcas (ausencia por revisar)");
        if (covered.has(d)) notes.push(`Novedad: ${novelties.filter((n) => d >= n.start_date && d <= n.end_date).map((n) => n.type).join(", ")}`);
        const lateMin = days.find((x) => x.date === d)?.lateMin ?? 0;
        if (lateMin > 0) notes.push(`Llegó ${lateMin} min tarde`);
        return {
          date: d,
          dayKind: kindOf(d, countryCode),
          planned:
            c?.kind === "turno"
              ? `${c.startHm}–${c.endHm}${c.lunchMin ? ` · almuerzo ${c.lunchMin} min` : ""}`
              : c?.kind === "descanso"
                ? "descanso"
                : c?.kind === "novedad"
                  ? `novedad${c.note ? ` (${c.note})` : ""}`
                  : null,
          marks,
          rounded: roundedMarks.get(d) ?? { in: null, breakOut: null, breakIn: null, out: null },
          hours: dayHours,
          workedHours: Math.round(worked * 100) / 100,
          lateMin,
          notes,
        };
      });

    return {
      employeeId: e.id,
      employeeName: e.name,
      employeeCode: e.code,
      documentId: e.documentId ?? null,
      contractNumber: e.contractNumber ?? null,
      siteName: sites.get(e.siteId)?.name ?? e.siteId,
      typeName: type?.name ?? null,
      hours,
      workedHours: Math.round(BUCKETS.reduce((s, b) => s + hours[b], 0) * 100) / 100,
      lateDays: late.length,
      lateMin: late.reduce((s, d) => s + d.lateMin, 0),
      earlyDays: early.length,
      earlyMin: early.reduce((s, d) => s + d.earlyMin, 0),
      lunchOverDays: lunchOver.length,
      lunchOverMin: lunchOver.reduce((s, d) => s + (d.workday?.lunchDiffMin ?? 0), 0),
      absences,
      workedWithoutPlan,
      noveltyDays,
      excessWeeks: weekly.filter((r) => r.excessMin > 0).map((r) => ({ weekStart: r.days[0].date, excessMin: r.excessMin, status: r.excessNovelty?.status ?? "sin enviar a revisión" })),
      incidents: days.reduce((s, d) => s + (d.workday?.incidents.length ?? 0), 0),
      days: detail,
    };
  });
  return { from, to, labels: BUCKET_LABEL, rows };
}

/** RF-13/RF-14: un exceso sobre la jornada de referencia se envía a revisión; nunca se liquida solo. */
export function flagExcess(employeeId: string, weekStart: string) {
  const employee = getEmployee(employeeId);
  if (!employee) return null;
  const sites = new Map(listSites().map((s) => [s.id, s]));
  const row = hoursFor(employee, weekStart, approvedCellsForWeek(weekStart), sites, typesById());
  if (row.excessMin <= 0) return null;
  const existing = row.excessNovelty;
  if (existing?.status === "pendiente") {
    getDb().prepare("UPDATE novelties SET minutes = ? WHERE id = ?").run(row.excessMin, existing.id);
    return getNovelty(existing.id) ?? null;
  }
  if (existing) return null; // ya decidido: el regional decide de nuevo solo si se reabre
  const novelty = insertNovelty({
    id: ulid(),
    kind: "exceso",
    type: "horas_adicionales",
    employeeId,
    siteId: employee.siteId,
    startDate: weekStart,
    endDate: addDays(weekStart, 6),
    minutes: row.excessMin,
    punchId: null,
    note: `Supera la jornada de referencia (${(row.referenceMin ?? 0) / 60} h) en ${row.excessMin} min. Requiere autorización; no se liquida automáticamente.`,
    evidence: null,
    status: "pendiente",
    createdBy: SYSTEM,
    createdAt: new Date().toISOString(),
  });
  audit("novelty.created", null, { id: novelty.id, kind: "exceso", employeeId, weekStart, minutes: row.excessMin });
  insertAlert("hours.excess", `${employee.name} supera la jornada de referencia en ${row.excessMin} min (semana ${weekStart}).`, employee.siteId, employeeId);
  return novelty;
}

/* ───────────── marcaciones entrantes (RF-07, RF-12) ───────────── */

/**
 * Punto único de entrada de marcaciones (kiosco, PIN y cola offline).
 * - Entrada después de «salida a almuerzo» queda como regreso de almuerzo (BREAK_END).
 * - Marcar en una tienda no autorizada no se bloquea ni se borra: queda como excepción
 *   urgente pendiente de revisión regional (política de bloqueo físico POR VALIDAR).
 * - Una salida final recalcula la semana y escala excesos.
 */
/**
 * Orden de la jornada (decisión 29-nov-2026). Después de la salida del día:
 * - salida a almorzar, regreso de almuerzo u otra salida → se rechazan (`reject`);
 * - una nueva Entrada se registra; si cae fuera del turno aprobado de ese día, queda pendiente (`outsideShift`).
 */
export function punchSequence(employeeId: string, siteId: string, type: string, capturedAt: string): { reject: string | null; outsideShift: boolean; lastOut: string | null } {
  const site = siteOrThrow(siteId);
  const local = localDateTime(capturedAt, site.timezone);
  const last = listPunches({ employeeId, to: capturedAt, limit: 5, order: "desc" }).find(
    (p) => p.decision === "matched" && p.capturedAt < capturedAt && localDateTime(p.capturedAt, site.timezone).date === local.date,
  );
  if (last?.type !== "OUT") return { reject: null, outsideShift: false, lastOut: null };
  const lastOut = localDateTime(last.capturedAt, site.timezone).hm;
  if (type !== "IN") {
    return {
      reject: `Ya registraste tu salida de hoy a las ${lastOut}. Si vuelves a trabajar, marca Entrada.`,
      outsideShift: false,
      lastOut,
    };
  }
  const cell = approvedCellsForWeek(mondayOf(local.date)).find((c) => c.employeeId === employeeId && c.date === local.date && c.kind === "turno");
  if (!cell?.startHm || !cell.endHm) return { reject: null, outsideShift: true, lastOut };
  const start = hmToMin(cell.startHm);
  let end = hmToMin(cell.endHm);
  if (end <= start) end += 1440;
  const at = local.min < start && end > 1440 ? local.min + 1440 : local.min;
  return { reject: null, outsideShift: at < start || at > end, lastOut };
}

export function ingestPunch(item: SyncItem & { offline?: boolean; enforceSequence?: boolean }) {
  const exists = getDb().prepare("SELECT 1 FROM punches WHERE id = ?").get(item.id);
  const site = siteOrThrow(item.siteId);
  const matched = Boolean(item.employeeId) && item.decision === "matched";
  const next = { ...item };
  // En línea se rechaza la marca fuera de orden; sin internet (sincronización) se guarda tal cual para no perderla.
  const sequence = !exists && matched ? punchSequence(item.employeeId!, item.siteId, item.type, item.capturedAt) : null;
  if (sequence?.reject && item.enforceSequence) throw new DomainError(sequence.reject, 409, "SEQUENCE");
  if (!exists && matched && item.type === "IN") {
    const date = localDateTime(item.capturedAt, site.timezone).date;
    const last = listPunches({ employeeId: item.employeeId!, to: item.capturedAt, limit: 1, order: "desc" }).find(
      (p) => p.decision === "matched" && localDateTime(p.capturedAt, site.timezone).date === date,
    );
    if (last?.type === "BREAK_START") {
      next.type = "BREAK_END";
      next.eventType = "BREAK_END";
    }
  }
  const result = upsertPunch(next);
  let exception: Novelty | null = null;
  if (result.created && matched) {
    const date = localDateTime(next.capturedAt, site.timezone).date;
    const authorized = authorizedSiteIdsOn(next.employeeId!, date).has(site.id);
    getDb().prepare("UPDATE punches SET store_authorized = ? WHERE id = ?").run(authorized ? 1 : 0, next.id);
    if (!authorized) {
      const employee = getEmployee(next.employeeId!);
      exception = insertNovelty({
        id: ulid(),
        kind: "urgente",
        type: "marcacion_no_autorizada",
        employeeId: next.employeeId!,
        siteId: site.id,
        startDate: date,
        endDate: date,
        minutes: null,
        punchId: next.id,
        note: `Marcó ${next.type} en ${site.name} sin autorización vigente (tienda base: ${employee ? getSiteByCode(employee.siteId)?.name ?? employee.siteId : "?"}).`,
        evidence: `punch:${next.id} · método ${next.method ?? "face"} · score ${next.matchScore ?? "—"}`,
        status: "pendiente",
        createdBy: SYSTEM,
        createdAt: new Date().toISOString(),
      });
      audit("novelty.created", null, { id: exception.id, kind: "urgente", type: exception.type, punchId: next.id, siteId: site.id });
      insertAlert("punch.unauthorized_store", `Marcación excepcional: ${employee?.name ?? next.employeeId} en ${site.name}. Pendiente de revisión.`, site.id, next.employeeId);
    }
    if (next.type === "OUT") flagExcess(next.employeeId!, mondayOf(date));
    if (sequence?.outsideShift && next.type === "IN" && !exception) {
      const employee = getEmployee(next.employeeId!);
      const hm = localDateTime(next.capturedAt, site.timezone).hm;
      exception = insertNovelty({
        id: ulid(),
        kind: "urgente",
        type: "entrada_fuera_de_turno",
        employeeId: next.employeeId!,
        siteId: site.id,
        startDate: date,
        endDate: date,
        minutes: null,
        punchId: next.id,
        note: `Volvió a marcar Entrada a las ${hm} después de su salida de las ${sequence.lastOut}, fuera del turno programado. Requiere aprobación del gerente o de RR. HH.`,
        evidence: `punch:${next.id}`,
        status: "pendiente",
        createdBy: SYSTEM,
        createdAt: new Date().toISOString(),
      });
      audit("novelty.created", null, { id: exception.id, kind: "urgente", type: exception.type, punchId: next.id, siteId: site.id });
      insertAlert(
        "punch.reentry_outside_shift",
        `Entrada fuera de turno: ${employee?.name ?? next.employeeId} en ${site.name} a las ${hm} (ya había salido a las ${sequence.lastOut}). Pendiente de aprobación del gerente o RR. HH.`,
        site.id,
        next.employeeId,
      );
    }
  }
  const punch = getDb().prepare("SELECT store_authorized, type FROM punches WHERE id = ?").get(next.id) as { store_authorized: number | null; type: string };
  return {
    punch: { ...result.punch, type: punch.type, eventType: punch.type, storeAuthorized: punch.store_authorized == null ? null : Boolean(punch.store_authorized) },
    created: result.created,
    exception,
  };
}

/** Horario de apertura de la tienda, base de la alerta de cobertura (RF-06). */
export function setSiteHours(siteId: string, opensHm: string, closesHm: string, actor: StoreActor) {
  requirePerm(actor, "access.manage");
  const site = assertSiteScope(actor, siteId);
  if (!isHm(opensHm) || !isHm(closesHm)) throw new DomainError("Apertura y cierre en formato HH:MM");
  // Un cierre menor que la apertura es de madrugada del día siguiente (tiendas que cierran después de medianoche).
  if (closesHm === opensHm) throw new DomainError("La apertura y el cierre no pueden ser iguales");
  getDb().prepare("UPDATE sites SET opens_hm = ?, closes_hm = ? WHERE id = ?").run(opensHm, closesHm, site.id);
  audit("site.hours_updated", actor, { siteId: site.id, before: { opensHm: site.opensHm, closesHm: site.closesHm }, after: { opensHm, closesHm } });
  return siteOrThrow(site.id);
}

/* ───────────── horario por día de la semana con vigencia (observaciones del 7-dic-2026) ───────────── */

export const WEEKDAY_LABEL = ["", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"] as const;

/** Horario de un día de la semana (1 = lunes … 7 = domingo). Cerrado: ese día no se exige cobertura. */
export type DayHours = { weekday: number; opensHm: string | null; closesHm: string | null; closed: boolean };

/** Un horario semanal: rige desde effectiveFrom hasta el día anterior al siguiente horario. */
export type SiteHoursSchedule = { effectiveFrom: string; days: DayHours[]; createdBy: string; createdAt: string };

/** Horario que aplica a una fecha concreta. confirmed = false: no hay horario definido y se usa 07:00–22:00. */
export type DayHoursOf = {
  date: string;
  opensHm: string;
  closesHm: string;
  closed: boolean;
  confirmed: boolean;
  /** Fecha desde la que rige el horario semanal aplicado; null = horario único de la tienda o el de defecto. */
  effectiveFrom: string | null;
};

/** 1 = lunes … 7 = domingo. */
export function isoWeekday(date: string) {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

function schedulesOf(siteId: string): SiteHoursSchedule[] {
  const rows = getDb()
    .prepare("SELECT * FROM site_hours WHERE site_id = ? ORDER BY effective_from DESC, weekday")
    .all(siteId) as Array<Record<string, unknown>>;
  const map = new Map<string, SiteHoursSchedule>();
  for (const r of rows) {
    const from = String(r.effective_from);
    if (!map.has(from)) map.set(from, { effectiveFrom: from, days: [], createdBy: String(r.created_by), createdAt: String(r.created_at) });
    map.get(from)!.days.push({
      weekday: Number(r.weekday),
      opensHm: r.opens_hm ? String(r.opens_hm) : null,
      closesHm: r.closes_hm ? String(r.closes_hm) : null,
      closed: Boolean(r.closed),
    });
  }
  return [...map.values()];
}

/** Horario de cada fecha: el horario semanal vigente ese día; si no hay, el único de la tienda; si tampoco, 07:00–22:00. */
export function hoursForDates(site: Site, dates: string[]): DayHoursOf[] {
  const schedules = schedulesOf(site.id); // más reciente primero
  return dates.map((date) => {
    const schedule = schedules.find((x) => x.effectiveFrom <= date);
    const day = schedule?.days.find((d) => d.weekday === isoWeekday(date));
    if (schedule && day) {
      return {
        date,
        opensHm: day.opensHm ?? DEFAULT_OPEN,
        closesHm: day.closesHm ?? DEFAULT_CLOSE,
        closed: day.closed,
        confirmed: true,
        effectiveFrom: schedule.effectiveFrom,
      };
    }
    const confirmed = Boolean(site.opensHm && site.closesHm);
    return {
      date,
      opensHm: site.opensHm || DEFAULT_OPEN,
      closesHm: site.closesHm || DEFAULT_CLOSE,
      closed: false,
      confirmed,
      effectiveFrom: null,
    };
  });
}

/** Horarios semanales de una tienda (vigente y programados) y el horario único anterior, si lo hay. */
export function listSiteHours(siteId: string, actor: StoreActor) {
  const site = assertSiteScope(actor, siteId);
  const schedules = schedulesOf(site.id);
  const now = today();
  const current = schedules.find((x) => x.effectiveFrom <= now) ?? null;
  return {
    siteId: site.id,
    today: now,
    schedules,
    current: current?.effectiveFrom ?? null,
    fallback: site.opensHm && site.closesHm ? { opensHm: site.opensHm, closesHm: site.closesHm } : null,
  };
}

/** Horario vigente hoy de cada tienda del alcance (para la tabla de Tiendas). */
export function currentHoursBySite(actor: StoreActor) {
  const allowed = allowedSiteIds(actor);
  const now = today();
  const out: Record<string, { effectiveFrom: string | null; days: DayHours[]; upcoming: string | null }> = {};
  for (const site of listSites().filter((x) => allowed === null || allowed.includes(x.id))) {
    const schedules = schedulesOf(site.id);
    const current = schedules.find((x) => x.effectiveFrom <= now);
    const upcoming = schedules.filter((x) => x.effectiveFrom > now).map((x) => x.effectiveFrom).sort()[0] ?? null;
    if (current) out[site.id] = { effectiveFrom: current.effectiveFrom, days: current.days, upcoming };
    else if (site.opensHm && site.closesHm) {
      const days = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensHm: site.opensHm!, closesHm: site.closesHm!, closed: false }));
      out[site.id] = { effectiveFrom: null, days, upcoming };
    } else if (upcoming) out[site.id] = { effectiveFrom: null, days: [], upcoming };
  }
  return out;
}

/**
 * Guarda el horario de lunes a domingo que rige desde effectiveFrom (reemplaza el que tuviera esa misma fecha).
 * Las semanas anteriores conservan su horario: el cambio aplica solo desde la vigencia.
 */
export function setSiteWeekHours(siteId: string, effectiveFromInput: string, daysInput: unknown, actor: StoreActor) {
  requirePerm(actor, "access.manage");
  const site = assertSiteScope(actor, siteId);
  const effectiveFrom = assertDate(effectiveFromInput, "Vigente desde");
  if (!Array.isArray(daysInput) || daysInput.length !== 7) throw new DomainError("Indique el horario de los 7 días (lunes a domingo)");
  const days: DayHours[] = [];
  for (const raw of daysInput as Array<Record<string, unknown>>) {
    const weekday = Number(raw?.weekday);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new DomainError("Día de la semana inválido");
    if (days.some((d) => d.weekday === weekday)) throw new DomainError(`${WEEKDAY_LABEL[weekday]} está repetido`);
    const closed = Boolean(raw.closed);
    const opensHm = typeof raw.opensHm === "string" && raw.opensHm ? raw.opensHm : null;
    const closesHm = typeof raw.closesHm === "string" && raw.closesHm ? raw.closesHm : null;
    if (!closed) {
      if (!opensHm || !closesHm || !isHm(opensHm) || !isHm(closesHm)) {
        throw new DomainError(`${WEEKDAY_LABEL[weekday]}: apertura y cierre en formato HH:MM, o márquelo como cerrado`);
      }
      // Un cierre menor que la apertura es de madrugada del día siguiente.
      if (opensHm === closesHm) throw new DomainError(`${WEEKDAY_LABEL[weekday]}: la apertura y el cierre no pueden ser iguales`);
    }
    days.push({ weekday, opensHm: closed ? null : opensHm, closesHm: closed ? null : closesHm, closed });
  }
  days.sort((a, b) => a.weekday - b.weekday);
  const db = getDb();
  const before = schedulesOf(site.id).find((x) => x.effectiveFrom === effectiveFrom) ?? null;
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare("DELETE FROM site_hours WHERE site_id = ? AND effective_from = ?").run(site.id, effectiveFrom);
    const insert = db.prepare(
      `INSERT INTO site_hours (site_id, effective_from, weekday, opens_hm, closes_hm, closed, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const d of days) insert.run(site.id, effectiveFrom, d.weekday, d.opensHm, d.closesHm, d.closed ? 1 : 0, actor.email, now);
  })();
  audit("site.week_hours_updated", actor, { siteId: site.id, effectiveFrom, before: before?.days ?? null, after: days });
  return listSiteHours(site.id, actor);
}

/** Borra un horario semanal (p. ej. uno programado por error). Solo los que aún no han empezado a regir. */
export function deleteSiteWeekHours(siteId: string, effectiveFromInput: string, actor: StoreActor) {
  requirePerm(actor, "access.manage");
  const site = assertSiteScope(actor, siteId);
  const effectiveFrom = assertDate(effectiveFromInput, "Vigente desde");
  if (effectiveFrom <= today()) {
    throw new DomainError("Ese horario ya rige: para cambiarlo, guarde uno nuevo con la fecha desde la que aplica", 409, "IN_EFFECT");
  }
  const before = schedulesOf(site.id).find((x) => x.effectiveFrom === effectiveFrom);
  if (!before) throw new DomainError("Horario no encontrado", 404, "NOT_FOUND");
  getDb().prepare("DELETE FROM site_hours WHERE site_id = ? AND effective_from = ?").run(site.id, effectiveFrom);
  audit("site.week_hours_deleted", actor, { siteId: site.id, effectiveFrom, before: before.days });
  return listSiteHours(site.id, actor);
}

/* ───────────── inicio regional (UI-02) ───────────── */

export function regionSummary(actor: StoreActor, weekStartInput: string) {
  requirePerm(actor, "plan.view");
  const weekStart = mondayOf(assertDate(weekStartInput, "Semana"));
  const allowed = allowedSiteIds(actor);
  const sites = listSites().filter((s) => allowed === null || allowed.includes(s.id));
  const zones = getDb().prepare("SELECT id, name FROM zones").all() as Array<{ id: string; name: string }>;
  const views = sites.map((s) => getPlanView(s.id, weekStart, actor));
  const byZone = new Map<string, typeof views>();
  for (const v of views) {
    const key = v.site.zoneId ?? "sin-zona";
    byZone.set(key, [...(byZone.get(key) ?? []), v]);
  }
  const pendingNovelties = can(actor.role, "novelty.view") ? listNovelties(actor, { status: "pendiente" }) : [];
  return {
    weekStart,
    zones: [...byZone.entries()].map(([zoneId, list]) => ({
      id: zoneId,
      name: zones.find((z) => z.id === zoneId)?.name ?? "Sin zona",
      cities: [...new Set(list.map((v) => v.site.city))].map((city) => ({
        city,
        sites: list
          .filter((v) => v.site.city === city)
          .map((v) => ({
            site: v.site,
            employees: v.employees.filter((e) => !e.guestFrom).length,
            guests: v.employees.filter((e) => e.guestFrom).length,
            incomplete: v.employees.filter((e) => e.missing.length).length,
            plan: v.plan ? { id: v.plan.id, status: v.plan.status, version: v.plan.version } : null,
            approved: Boolean(v.approved),
            coverageGaps: v.coverage.length,
            warnings: v.warnings.length,
          })),
      })),
    })),
    pending: {
      plans: views.filter((v) => v.plan?.status === "enviado").map((v) => ({ planId: v.plan!.id, siteId: v.site.id, site: v.site.name, version: v.plan!.version })),
      novelties: pendingNovelties.length,
      urgent: pendingNovelties.filter((n) => n.kind === "urgente").length,
      excess: pendingNovelties.filter((n) => n.kind === "exceso").length,
    },
  };
}
