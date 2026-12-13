import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { ulid } from "ulidx";
import { isIanaTimeZone, regionFor, TERMINAL_ONLINE_MS, TIMEZONE, UTC_OFFSET } from "@/lib/config";
import { dispatchWebhook } from "@/lib/webhook";
import type {
  AttendanceRow,
  Employee,
  FaceTemplate,
  Punch,
  PunchDecision,
  PunchType,
  Site,
  SyncItem,
  Terminal,
} from "@/lib/types";

import { openJson, sealJson } from "@/lib/crypto-box";
import { adminPassword, supervisorPin } from "@/lib/secrets";
import { PRESETS } from "@/lib/brand";
import { GENESIS_HASH, chainHash } from "@/lib/integrity";
import { hashPassword } from "@/lib/session";
import { migrateStores } from "@/lib/stores-schema";

const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
fs.mkdirSync(dataDir, { recursive: true });
const dbFile =
  process.env.SANDBOX === "true" ? "asistencia.sandbox.db" : "asistencia.db";

const globalForDb = globalThis as unknown as {
  __bioDb?: Database.Database;
  __bioV3?: boolean;
  __bioV4?: boolean;
  __bioStores?: boolean;
  __bioCountries?: boolean;
};

function createDb() {
  const db = new Database(path.join(dataDir, dbFile));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  // El sembrado inicial ya escribe eventos: la cadena de sellos debe existir antes.
  ensureEventChain(db);
  seed(db);
  migrateV2(db);
  migrateV3(db);
  migrateV4(db);
  migrateStores(db);
  globalForDb.__bioStores = true;
  return db;
}

export function getDb() {
  if (!globalForDb.__bioDb) {
    globalForDb.__bioDb = createDb();
  } else {
    if (!globalForDb.__bioV3 || !globalForDb.__bioV4 || !globalForDb.__bioStores) {
      migrateV3(globalForDb.__bioDb);
      migrateV4(globalForDb.__bioDb);
      migrateStores(globalForDb.__bioDb);
      globalForDb.__bioV3 = true;
      globalForDb.__bioStores = true;
    }
    // Un proceso que ya tenía la base abierta (recarga) también recibe la columna de zona horaria.
    if (!globalForDb.__bioCountries) ensureCountryTimezones(globalForDb.__bioDb);
  }
  return globalForDb.__bioDb;
}

function migrate(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      timezone TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      site_id TEXT NOT NULL,
      role TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      consent_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(code, site_id),
      FOREIGN KEY (site_id) REFERENCES sites(id)
    );

    CREATE TABLE IF NOT EXISTS face_templates (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      descriptor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (employee_id) REFERENCES employees(id)
    );

    CREATE TABLE IF NOT EXISTS punches (
      id TEXT PRIMARY KEY,
      employee_id TEXT,
      site_id TEXT NOT NULL,
      type TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      terminal_id TEXT NOT NULL,
      match_score REAL,
      decision TEXT NOT NULL,
      offline INTEGER NOT NULL DEFAULT 0,
      liveness_hint TEXT NOT NULL DEFAULT 'skipped',
      FOREIGN KEY (site_id) REFERENCES sites(id)
    );

    CREATE TABLE IF NOT EXISTS terminals (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL,
      label TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      user_agent TEXT NOT NULL,
      path TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

function seed(db: Database.Database) {
  const count = db.prepare("SELECT COUNT(*) as n FROM sites").get() as { n: number };
  if (count.n > 0) return;

  const now = new Date().toISOString();

  const sites: Site[] = [
    {
      id: "site_r01",
      code: "R01",
      name: "Restaurante La Candelaria",
      city: "Bogotá",
      timezone: TIMEZONE,
    },
    {
      id: "site_r02",
      code: "R02",
      name: "Mariscos del Caribe",
      city: "Barranquilla",
      timezone: TIMEZONE,
    },
  ];

  const insertSite = db.prepare(
    "INSERT INTO sites (id, code, name, city, timezone) VALUES (?, ?, ?, ?, ?)",
  );
  for (const site of sites) {
    insertSite.run(site.id, site.code, site.name, site.city, site.timezone);
  }

  const employees = [
    {
      id: "emp_maria",
      code: "MES-014",
      name: "María Solís",
      siteId: "site_r01",
      role: "Mesera",
    },
    {
      id: "emp_carlos",
      code: "COC-003",
      name: "Carlos Méndez",
      siteId: "site_r01",
      role: "Cocinero",
    },
    {
      id: "emp_ana",
      code: "CAJ-001",
      name: "Ana Vargas",
      siteId: "site_r01",
      role: "Cajera",
    },
    {
      id: "emp_luis",
      code: "MES-021",
      name: "Luis Herrera",
      siteId: "site_r02",
      role: "Mesero",
    },
    {
      id: "emp_sofia",
      code: "COC-008",
      name: "Sofía Jiménez",
      siteId: "site_r02",
      role: "Cocinera",
    },
  ];

  const insertEmp = db.prepare(
    `INSERT INTO employees (id, code, name, site_id, role, active, consent_at, created_at)
     VALUES (?, ?, ?, ?, ?, 1, NULL, ?)`,
  );
  for (const emp of employees) {
    insertEmp.run(emp.id, emp.code, emp.name, emp.siteId, emp.role, now);
  }

  recordEvent(db, "seed.completed", {
    sites: sites.length,
    employees: employees.length,
  });

  // Instalación nueva: arranca con la marca de Burger King Colombia (el logo se sube aparte).
  // Solo aquí: una base existente conserva la marca que ya tenga, o la versión básica.
  const bk = PRESETS["Burger King Colombia"];
  const brand = db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)");
  brand.run("brand_name", bk.name);
  brand.run("brand_primary", bk.primary);
  brand.run("brand_dark", bk.dark);
  brand.run("brand_light", bk.light);
}

function hasColumn(db: Database.Database, table: string, name: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === name);
}

function migrateV2(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS countries (
      id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS zones (
      id TEXT PRIMARY KEY, country_id TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      scope_type TEXT NOT NULL,
      scope_id TEXT,
      password_hash TEXT NOT NULL,
      totp_secret TEXT,
      totp_enabled INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      weekday INTEGER NOT NULL,
      start_hm TEXT NOT NULL,
      end_hm TEXT NOT NULL,
      late_grace_min INTEGER NOT NULL DEFAULT 10
    );
    CREATE TABLE IF NOT EXISTS exceptions (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      date TEXT NOT NULL,
      type TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS corrections (
      id TEXT PRIMARY KEY,
      punch_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      patch TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      site_id TEXT,
      employee_id TEXT,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      acked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS enrollment_audit (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      operator_id TEXT,
      operator_name TEXT,
      site_id TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );
  `);
  if (!hasColumn(db, "sites", "country_id")) {
    db.exec("ALTER TABLE sites ADD COLUMN country_id TEXT");
    db.exec("ALTER TABLE sites ADD COLUMN zone_id TEXT");
  }
  if (!hasColumn(db, "employees", "deleted_at")) {
    db.exec("ALTER TABLE employees ADD COLUMN deleted_at TEXT");
    db.exec("ALTER TABLE employees ADD COLUMN pin_hash TEXT");
  }
  if (!hasColumn(db, "punches", "method")) {
    db.exec("ALTER TABLE punches ADD COLUMN method TEXT DEFAULT 'face'");
    db.exec("ALTER TABLE punches ADD COLUMN event_type TEXT DEFAULT 'IN'");
    db.exec("ALTER TABLE punches ADD COLUMN supervisor_id TEXT");
    db.exec("ALTER TABLE punches ADD COLUMN reason TEXT");
    db.exec("ALTER TABLE punches ADD COLUMN novelty TEXT");
  }

  ensureCountryTimezones(db);
  const country = db.prepare("SELECT COUNT(*) as n FROM countries").get() as { n: number };
  if (country.n === 0) {
    db.prepare("INSERT INTO countries (id, code, name, timezone) VALUES (?,?,?,?)").run(
      "cty_co",
      "CO",
      "Colombia",
      "America/Bogota",
    );
    db.prepare("INSERT INTO zones (id, country_id, code, name) VALUES (?,?,?,?)").run(
      "zone_andina",
      "cty_co",
      "AND",
      "Región Andina",
    );
    db.prepare("INSERT INTO zones (id, country_id, code, name) VALUES (?,?,?,?)").run(
      "zone_caribe",
      "cty_co",
      "CAR",
      "Región Caribe",
    );
    db.prepare("UPDATE sites SET country_id=?, zone_id=? WHERE id=?").run(
      "cty_co",
      "zone_andina",
      "site_r01",
    );
    db.prepare("UPDATE sites SET country_id=?, zone_id=? WHERE id=?").run(
      "cty_co",
      "zone_caribe",
      "site_r02",
    );
  }

  const users = db.prepare("SELECT COUNT(*) as n FROM users").get() as { n: number };
  if (users.n === 0) {
    const now = new Date().toISOString();
    const pass = hashPassword(adminPassword());
    const insert = db.prepare(
      `INSERT INTO users (id,email,name,role,scope_type,scope_id,password_hash,totp_secret,totp_enabled,active,created_at)
       VALUES (?,?,?,?,?,?,?,?,0,1,?)`,
    );
    insert.run("usr_admin", "admin@reloj.cr", "Superadmin", "superadmin", "all", null, pass, null, now);
    insert.run("usr_zona", "zona@reloj.cr", "Gerente Región Andina", "zone_manager", "zone", "zone_andina", pass, null, now);
    insert.run("usr_sede", "sede@reloj.cr", "Gerente R01", "site_manager", "site", "site_r01", pass, null, now);
    insert.run("usr_op", "operador@reloj.cr", "Operador kiosco", "operator", "site", "site_r01", pass, null, now);
    insert.run("usr_audit", "auditor@reloj.cr", "Auditor", "auditor", "all", null, pass, null, now);
  }

  const sched = db.prepare("SELECT COUNT(*) as n FROM schedules").get() as { n: number };
  if (sched.n === 0) {
    const emps = db.prepare("SELECT id FROM employees").all() as Array<{ id: string }>;
    const ins = db.prepare(
      "INSERT INTO schedules (id,employee_id,weekday,start_hm,end_hm,late_grace_min) VALUES (?,?,?,?,?,?)",
    );
    for (const emp of emps) {
      for (const day of [1, 2, 3, 4, 5]) {
        ins.run(ulid(), emp.id, day, "07:00", "16:00", 10);
      }
    }
  }

  if (!hasColumn(db, "enrollment_audit", "action")) {
    db.exec("ALTER TABLE enrollment_audit ADD COLUMN action TEXT DEFAULT 'enroll'");
  }

  const set = db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)");
  set.run("event_types", JSON.stringify(["IN", "OUT", "BREAK_START", "BREAK_END"]));
  set.run("retention_days", "365");
  set.run("cloud_region_declared", `${TIMEZONE} — declarar región contractual en S05`);
  set.run("supervisor_pin", hashPassword(supervisorPin()));
  set.run("product_edition", "oferta-software-v1");
  set.run("alert_absent", "1");
  set.run("alert_late", "1");
  set.run("alert_terminal_offline", "1");
  set.run("alert_sync_failed", "1");

  const existing = db.prepare("SELECT id, descriptor FROM face_templates").all() as Array<{
    id: string;
    descriptor: string;
  }>;
  const upd = db.prepare("UPDATE face_templates SET descriptor=? WHERE id=?");
  for (const row of existing) {
    if (!row.descriptor.startsWith("v1:")) {
      try {
        upd.run(sealJson(JSON.parse(row.descriptor)), row.id);
      } catch {
        /* already opaque */
      }
    }
  }
}

function migrateV3(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS anomalies (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      site_id TEXT,
      employee_id TEXT,
      day TEXT NOT NULL,
      message TEXT NOT NULL,
      punch_ids TEXT NOT NULL,
      evidence TEXT NOT NULL,
      reviewed INTEGER NOT NULL DEFAULT 0,
      reviewed_by TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(kind, site_id, day)
    );
  `);
  // Terminales activadas por un usuario: el token del kiosco se valida contra token_id.
  if (!hasColumn(db, "terminals", "token_id")) {
    db.exec("ALTER TABLE terminals ADD COLUMN token_id TEXT");
    db.exec("ALTER TABLE terminals ADD COLUMN activated_by TEXT");
    db.exec("ALTER TABLE terminals ADD COLUMN revoked_at TEXT");
  }
  // IP pública desde la que la tablet se conecta (observaciones del 7-dic-2026). La IP interna no llega al servidor.
  if (!hasColumn(db, "terminals", "last_ip")) db.exec("ALTER TABLE terminals ADD COLUMN last_ip TEXT");
  ensureEventChain(db);
  globalForDb.__bioV3 = true;
}

/** Cadena de hashes sobre los eventos (ver src/lib/integrity.ts). Idempotente. */
function ensureEventChain(db: Database.Database) {
  if (!hasColumn(db, "events", "hash")) {
    db.exec("ALTER TABLE events ADD COLUMN prev_hash TEXT");
    db.exec("ALTER TABLE events ADD COLUMN hash TEXT");
  }
  sealEvents(db);
}

/**
 * Sella los eventos que aún no tienen hash (los previos a esta función quedan
 * sellados desde la fecha de migración: no se puede probar nada anterior a ella).
 */
function sealEvents(db: Database.Database) {
  // En una base nueva se llama antes de migrateV2, que es quien crea esta tabla.
  db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const pending = db
    .prepare("SELECT rowid AS rid, id, type, payload, created_at FROM events WHERE hash IS NULL ORDER BY rowid")
    .all() as Array<{ rid: number; id: string; type: string; payload: string; created_at: string }>;
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('integrity_chain_since', ?)").run(
    new Date().toISOString(),
  );
  if (!pending.length) return;
  const last = db
    .prepare("SELECT hash FROM events WHERE hash IS NOT NULL ORDER BY rowid DESC LIMIT 1")
    .get() as { hash: string } | undefined;
  let prev = last?.hash ?? GENESIS_HASH;
  const update = db.prepare("UPDATE events SET prev_hash = ?, hash = ? WHERE rowid = ?");
  db.transaction(() => {
    for (const e of pending) {
      const hash = chainHash(prev, e);
      update.run(prev, hash, e.rid);
      prev = hash;
    }
  })();
}

function migrateV4(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shifts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      start_hm TEXT NOT NULL,
      end_hm TEXT NOT NULL,
      break_min INTEGER NOT NULL DEFAULT 60
    );
    CREATE TABLE IF NOT EXISTS contracts (
      id TEXT PRIMARY KEY,
      employee_id TEXT UNIQUE NOT NULL,
      monthly_salary REAL NOT NULL,
      weekly_hours REAL NOT NULL DEFAULT 48,
      currency TEXT NOT NULL DEFAULT 'COP'
    );
  `);
  if (!hasColumn(db, "schedules", "shift_id")) {
    db.exec("ALTER TABLE schedules ADD COLUMN shift_id TEXT");
  }
  const set = db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)");
  set.run("ot_day_multiplier", "1.25");
  set.run("ot_night_multiplier", "1.75");
  set.run("ot_holiday_multiplier", "2.0");
  set.run("night_start_hm", "19:00");
  set.run("night_end_hm", "06:00");
  set.run("holidays", "[]");
  set.run("correction_window_hours", "48");
  set.run("unjustified_absence_alert", "3");
  set.run("max_weekly_hours", "42");
  set.run("monthly_report_endpoint", "");
  set.run("monthly_report_enabled", "0");
  set.run("monthly_report_last_sent", "");
  const shifts = db.prepare("SELECT COUNT(*) as n FROM shifts").get() as { n: number };
  if (shifts.n === 0) {
    const ins = db.prepare("INSERT INTO shifts (id,name,start_hm,end_hm,break_min) VALUES (?,?,?,?,?)");
    ins.run("shift_std", "Jornada estándar 07:00–16:00", "07:00", "16:00", 60);
    ins.run("shift_aman", "Mañana 06:00–14:00", "06:00", "14:00", 60);
    ins.run("shift_tarde", "Tarde 14:00–22:00", "14:00", "22:00", 60);
    ins.run("shift_noche", "Noche 22:00–06:00", "22:00", "06:00", 60);
  }
  globalForDb.__bioV4 = true;
}

export function recordEvent(
  db: Database.Database,
  type: string,
  payload: unknown,
) {
  const id = ulid();
  const body = JSON.stringify(payload);
  const createdAt = new Date().toISOString();
  const last = db.prepare("SELECT hash FROM events ORDER BY rowid DESC LIMIT 1").get() as
    | { hash: string | null }
    | undefined;
  const prev = last?.hash ?? GENESIS_HASH;
  db.prepare(
    "INSERT INTO events (id, type, payload, created_at, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, type, body, createdAt, prev, chainHash(prev, { id, type, payload: body, created_at: createdAt }));
  dispatchWebhook(type, payload);
}

function mapEmployee(row: Record<string, unknown>): Employee {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    siteId: String(row.site_id),
    role: String(row.role),
    active: Boolean(row.active),
    consentAt: row.consent_at ? String(row.consent_at) : null,
    enrolled: Number(row.template_count || 0) > 0,
    templateCount: Number(row.template_count || 0),
    deleted: Boolean(row.deleted_at),
    documentId: row.document_id ? String(row.document_id) : null,
    employeeTypeId: row.employee_type_id ? String(row.employee_type_id) : null,
    employmentStatus: row.employment_status ? String(row.employment_status) : "activo",
    hireDate: row.hire_date ? String(row.hire_date) : null,
    birthDate: row.birth_date ? String(row.birth_date) : null,
    terminationDate: row.termination_date ? String(row.termination_date) : null,
    modality: row.modality ? String(row.modality) : null,
    costCenter: row.cost_center ? String(row.cost_center) : null,
    gender: row.gender ? String(row.gender) : null,
    phone: row.phone ? String(row.phone) : null,
    email: row.email ? String(row.email) : null,
    contactCity: row.contact_city ? String(row.contact_city) : null,
    contractNumber: row.payroll_contract ? String(row.payroll_contract) : null,
  };
}

function mapSite(row: Record<string, unknown>): Site {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    city: String(row.city),
    timezone: String(row.timezone),
    countryId: row.country_id ? String(row.country_id) : null,
    zoneId: row.zone_id ? String(row.zone_id) : null,
    opensHm: row.opens_hm ? String(row.opens_hm) : null,
    closesHm: row.closes_hm ? String(row.closes_hm) : null,
  };
}

function mapPunch(row: Record<string, unknown>): Punch {
  return {
    id: String(row.id),
    employeeId: row.employee_id ? String(row.employee_id) : null,
    employeeName: row.employee_name ? String(row.employee_name) : null,
    employeeCode: row.employee_code ? String(row.employee_code) : null,
    siteId: String(row.site_id),
    type: row.type as PunchType,
    capturedAt: String(row.captured_at),
    receivedAt: String(row.received_at),
    terminalId: String(row.terminal_id),
    matchScore: row.match_score == null ? null : Number(row.match_score),
    decision: row.decision as PunchDecision,
    offline: Boolean(row.offline),
    livenessHint: (row.liveness_hint as Punch["livenessHint"]) || "skipped",
    method: row.method ? String(row.method) : "face",
    eventType: row.event_type ? String(row.event_type) : String(row.type),
    supervisorId: row.supervisor_id ? String(row.supervisor_id) : null,
    reason: row.reason ? String(row.reason) : null,
    novelty: row.novelty ? String(row.novelty) : null,
    storeAuthorized: row.store_authorized == null ? null : Boolean(row.store_authorized),
  };
}

const EMPLOYEE_SELECT = `
  SELECT e.*,
    (SELECT COUNT(*) FROM face_templates t WHERE t.employee_id = e.id) AS template_count
  FROM employees e
`;

const PUNCH_SELECT = `
  SELECT p.*, e.name AS employee_name, e.code AS employee_code
  FROM punches p
  LEFT JOIN employees e ON e.id = p.employee_id
`;

export function listSites(): Site[] {
  return (getDb().prepare("SELECT * FROM sites ORDER BY code").all() as Record<string, unknown>[]).map(
    mapSite,
  );
}

const slug = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "x";

/**
 * Zona horaria por país. Idempotente: en una base vieja agrega la columna y rellena
 * CO/CR (o el país del ambiente) solo donde aún no hay zona. No pisa un valor ya guardado.
 */
export function ensureCountryTimezones(db: Database.Database) {
  if (!hasColumn(db, "countries", "timezone")) {
    db.exec("ALTER TABLE countries ADD COLUMN timezone TEXT");
  }
  const pending = db.prepare("SELECT id, code FROM countries WHERE timezone IS NULL OR timezone = ''").all() as Array<{
    id: string;
    code: string;
  }>;
  const set = db.prepare("UPDATE countries SET timezone = ? WHERE id = ?");
  for (const row of pending) set.run(regionFor(row.code).timezone, row.id);
  globalForDb.__bioCountries = true;
}

export type Country = { id: string; code: string; name: string; timezone: string };

function assertCountryFields(code: string, name: string, timezone: string) {
  if (!/^[A-Z]{2}$/.test(code)) throw new Error("El código debe ser ISO de 2 letras (ej. CO, CR)");
  if (!name || name.length > 60) throw new Error("El nombre del país es obligatorio (máx. 60 caracteres)");
  if (!isIanaTimeZone(timezone)) throw new Error("Zona horaria IANA no válida (ej. America/Bogota)");
}

/** Crea un país. El código ISO y el nombre son únicos. */
export function createCountry(input: { code: string; name: string; timezone: string; by: string }): Country {
  const db = getDb();
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  const timezone = input.timezone.trim();
  assertCountryFields(code, name, timezone);
  if (db.prepare("SELECT 1 FROM countries WHERE code = ?").get(code)) throw new Error("Ya existe un país con ese código");
  if (db.prepare("SELECT 1 FROM countries WHERE lower(name) = lower(?)").get(name)) throw new Error("Ya existe un país con ese nombre");
  let id = `cty_${code.toLowerCase()}`;
  if (db.prepare("SELECT 1 FROM countries WHERE id = ?").get(id)) id = `${id}_${ulid().slice(-6).toLowerCase()}`;
  db.prepare("INSERT INTO countries (id, code, name, timezone) VALUES (?,?,?,?)").run(id, code, name, timezone);
  recordEvent(db, "country.created", { id, code, name, timezone, by: input.by });
  return { id, code, name, timezone };
}

/** Edita código, nombre o zona horaria. Devuelve null si el país no existe. */
export function updateCountry(
  id: string,
  patch: { code?: string; name?: string; timezone?: string },
  by: string,
): Country | null {
  const db = getDb();
  const current = db.prepare("SELECT id, code, name, timezone FROM countries WHERE id = ?").get(id) as Country | undefined;
  if (!current) return null;
  const code = patch.code == null ? current.code : patch.code.trim().toUpperCase();
  const name = patch.name == null ? current.name : patch.name.trim();
  const timezone = patch.timezone == null ? current.timezone : patch.timezone.trim();
  assertCountryFields(code, name, timezone);
  if (db.prepare("SELECT 1 FROM countries WHERE code = ? AND id <> ?").get(code, id)) throw new Error("Ya existe un país con ese código");
  if (db.prepare("SELECT 1 FROM countries WHERE lower(name) = lower(?) AND id <> ?").get(name, id)) {
    throw new Error("Ya existe un país con ese nombre");
  }
  db.prepare("UPDATE countries SET code = ?, name = ?, timezone = ? WHERE id = ?").run(code, name, timezone, id);
  recordEvent(db, "country.updated", { id, code, name, timezone, by });
  return { id, code, name, timezone };
}

/** Crea una región (zona) dentro de un país. Error si el país no existe o el nombre ya está en uso. */
export function createZone(input: { name: string; countryId: string; by: string }) {
  const db = getDb();
  const name = input.name.trim();
  if (!name || name.length > 60) throw new Error("El nombre de la región es obligatorio (máx. 60 caracteres)");
  if (!db.prepare("SELECT 1 FROM countries WHERE id = ?").get(input.countryId)) throw new Error("País no encontrado");
  const dup = db
    .prepare("SELECT 1 FROM zones WHERE country_id = ? AND lower(name) = lower(?)")
    .get(input.countryId, name);
  if (dup) throw new Error("Ya existe una región con ese nombre");
  const code = slug(name).toUpperCase().slice(0, 12);
  let id = `zone_${slug(name)}`;
  if (db.prepare("SELECT 1 FROM zones WHERE id = ?").get(id)) id = `${id}_${ulid().slice(-6).toLowerCase()}`;
  db.prepare("INSERT INTO zones (id, country_id, code, name) VALUES (?,?,?,?)").run(id, input.countryId, code, name);
  recordEvent(db, "zone.created", { id, name, countryId: input.countryId, by: input.by });
  return { id, name, country_id: input.countryId };
}

/** Crea una sede. El código es único y se guarda en mayúsculas. */
export function createSite(input: { code: string; name: string; city: string; zoneId: string; timezone?: string; by: string }) {
  const db = getDb();
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  const city = input.city.trim();
  if (!/^[A-Z0-9_-]{2,12}$/.test(code)) throw new Error("El código debe tener de 2 a 12 letras, números, guion o guion bajo");
  if (!name || name.length > 80) throw new Error("El nombre de la sede es obligatorio (máx. 80 caracteres)");
  if (!city || city.length > 60) throw new Error("La ciudad es obligatoria (máx. 60 caracteres)");
  const zone = db.prepare("SELECT id, country_id FROM zones WHERE id = ?").get(input.zoneId) as
    | { id: string; country_id: string }
    | undefined;
  if (!zone) throw new Error("Región no encontrada");
  const country = db.prepare("SELECT timezone FROM countries WHERE id = ?").get(zone.country_id) as
    | { timezone: string | null }
    | undefined;
  const timezone = (input.timezone?.trim() || country?.timezone || TIMEZONE).trim();
  if (!isIanaTimeZone(timezone)) throw new Error("Zona horaria IANA no válida (ej. America/Bogota)");
  if (db.prepare("SELECT 1 FROM sites WHERE code = ?").get(code)) throw new Error("Ya existe una sede con ese código");
  const id = `site_${slug(code)}`;
  if (db.prepare("SELECT 1 FROM sites WHERE id = ?").get(id)) throw new Error("Ya existe una sede con ese identificador");
  db.prepare(
    "INSERT INTO sites (id, code, name, city, timezone, country_id, zone_id) VALUES (?,?,?,?,?,?,?)",
  ).run(id, code, name, city, timezone, zone.country_id, zone.id);
  recordEvent(db, "site.created", { id, code, name, siteId: id, zoneId: zone.id, by: input.by });
  return getSiteByCode(id)!;
}

/** Cambia nombre, ciudad o región de una sede. El código no cambia: lo usan tablets y reportes. */
export function updateSite(
  id: string,
  patch: { name?: string; city?: string; zoneId?: string; timezone?: string },
  by: string,
) {
  const db = getDb();
  const site = getSiteByCode(id);
  if (!site) return null;
  const name = patch.name == null ? site.name : patch.name.trim();
  const city = patch.city == null ? site.city : patch.city.trim();
  if (!name || name.length > 80) throw new Error("El nombre de la sede es obligatorio (máx. 80 caracteres)");
  if (!city || city.length > 60) throw new Error("La ciudad es obligatoria (máx. 60 caracteres)");
  let zoneId = site.zoneId ?? null;
  let countryId = site.countryId ?? null;
  let timezone = site.timezone;
  if (patch.timezone != null) {
    const next = patch.timezone.trim();
    if (!isIanaTimeZone(next)) throw new Error("Zona horaria IANA no válida (ej. America/Bogota)");
    timezone = next;
  }
  if (patch.zoneId && patch.zoneId !== zoneId) {
    const zone = db.prepare("SELECT id, country_id FROM zones WHERE id = ?").get(patch.zoneId) as
      | { id: string; country_id: string }
      | undefined;
    if (!zone) throw new Error("Región no encontrada");
    zoneId = zone.id;
    countryId = zone.country_id;
  }
  db.prepare("UPDATE sites SET name = ?, city = ?, timezone = ?, zone_id = ?, country_id = ? WHERE id = ?").run(
    name,
    city,
    timezone,
    zoneId,
    countryId,
    site.id,
  );
  recordEvent(db, "site.updated", { id: site.id, siteId: site.id, name, city, zoneId, timezone, by });
  return getSiteByCode(site.id)!;
}

export function getSiteByCode(code: string): Site | undefined {
  const row = getDb()
    .prepare("SELECT * FROM sites WHERE code = ? OR id = ?")
    .get(code, code) as Record<string, unknown> | undefined;
  return row ? mapSite(row) : undefined;
}

export function listEmployees(
  siteId?: string,
  opts?: { includeDeleted?: boolean },
): Employee[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (siteId) {
    clauses.push("(e.site_id = ? OR e.site_id = (SELECT id FROM sites WHERE code = ?))");
    params.push(siteId, siteId);
  }
  if (!opts?.includeDeleted) {
    clauses.push("e.deleted_at IS NULL");
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = getDb()
    .prepare(`${EMPLOYEE_SELECT} ${where} ORDER BY e.name`)
    .all(...params) as Record<string, unknown>[];
  return rows.map(mapEmployee);
}

export function getEmployee(id: string): Employee | undefined {
  const row = getDb()
    .prepare(`${EMPLOYEE_SELECT} WHERE e.id = ? OR e.code = ?`)
    .get(id, id) as Record<string, unknown> | undefined;
  return row ? mapEmployee(row) : undefined;
}

/**
 * Una marcación con empleado solo se acepta si ese empleado existe, está activo,
 * no fue dado de baja y pertenece a la sede donde se marca.
 */
export function employeePunchableAtSite(employeeId: string, siteId: string): boolean {
  const employee = getEmployee(employeeId);
  if (!employee || !employee.active || employee.deleted) return false;
  const site = getSiteByCode(siteId);
  if (!site) return false;
  if (employee.siteId === site.id) return true;
  // Otra tienda de la misma región: se acepta y `ingestPunch` la marca como excepción si no está
  // autorizada (RF-12). Otra región sigue siendo rechazada.
  const home = getSiteByCode(employee.siteId);
  return Boolean(site.zoneId) && home?.zoneId === site.zoneId;
}

export function createEmployee(input: {
  name: string;
  code: string;
  siteId: string;
  role?: string;
  consentAt?: string | null;
  /** Quién lo crea (correo), para el registro de auditoría. */
  by?: string;
}): Employee {
  const site = getSiteByCode(input.siteId);
  if (!site) throw new Error("Sede no encontrada");
  const id = ulid();
  getDb()
    .prepare(
      `INSERT INTO employees (id, code, name, site_id, role, active, consent_at, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      id,
      input.code.trim().toUpperCase(),
      input.name.trim(),
      site.id,
      input.role?.trim() || "Colaborador",
      input.consentAt ?? null,
      new Date().toISOString(),
    );
  recordEvent(getDb(), "employee.created", {
    id,
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    siteId: site.id,
    by: input.by ?? null,
  });
  return getEmployee(id)!;
}

export function setEmployeeConsent(id: string, consentAt: string) {
  getDb()
    .prepare("UPDATE employees SET consent_at = ? WHERE id = ?")
    .run(consentAt, id);
}

export function patchEmployee(
  id: string,
  patch: {
    active?: boolean;
    revokeConsent?: boolean;
    name?: string;
    code?: string;
    siteId?: string;
    deleted?: boolean;
    pin?: string | null;
    role?: string;
  },
  by?: string,
) {
  const current = getEmployee(id);
  if (!current) throw new Error("Colaborador no encontrado");
  const db = getDb();
  if (patch.name !== undefined) {
    db.prepare("UPDATE employees SET name = ? WHERE id = ?").run(patch.name.trim(), id);
  }
  if (patch.code !== undefined) {
    db.prepare("UPDATE employees SET code = ? WHERE id = ?").run(patch.code.trim().toUpperCase(), id);
  }
  if (patch.role !== undefined) {
    db.prepare("UPDATE employees SET role = ? WHERE id = ?").run(patch.role.trim(), id);
  }
  if (patch.siteId) {
    const site = getSiteByCode(patch.siteId);
    if (!site) throw new Error("Sede destino no encontrada");
    db.prepare("UPDATE employees SET site_id = ? WHERE id = ?").run(site.id, id);
    recordEvent(db, "employee.transferred", {
      id,
      name: current.name,
      from: current.siteId,
      to: site.id,
      siteId: site.id,
      by: by ?? null,
    });
  }
  if (patch.active !== undefined) {
    db.prepare("UPDATE employees SET active = ? WHERE id = ?").run(patch.active ? 1 : 0, id);
    recordEvent(db, "employee.updated", {
      id,
      name: current.name,
      siteId: current.siteId,
      active: patch.active,
      by: by ?? null,
    });
  }
  if (patch.pin === null) {
    db.prepare("UPDATE employees SET pin_hash = NULL WHERE id = ?").run(id);
  } else if (typeof patch.pin === "string" && patch.pin.length) {
    db.prepare("UPDATE employees SET pin_hash = ? WHERE id = ?").run(hashPassword(patch.pin), id);
  }
  if (patch.deleted === true) {
    db.prepare("UPDATE employees SET deleted_at = ?, active = 0 WHERE id = ?").run(
      new Date().toISOString(),
      id,
    );
    db.prepare("DELETE FROM face_templates WHERE employee_id = ?").run(id);
    recordEvent(db, "employee.deleted", {
      id,
      name: current.name,
      siteId: current.siteId,
      templatesWiped: true,
      by: by ?? null,
    });
  }
  if (patch.deleted === false && current.deleted) {
    db.prepare("UPDATE employees SET deleted_at = NULL WHERE id = ?").run(id);
    recordEvent(db, "employee.restored", { id, name: current.name, siteId: current.siteId, by: by ?? null });
  }
  if (patch.revokeConsent) {
    db.prepare("UPDATE employees SET consent_at = NULL WHERE id = ?").run(id);
    db.prepare("DELETE FROM face_templates WHERE employee_id = ?").run(id);
    recordEvent(db, "consent.revoked", { id, name: current.name, siteId: current.siteId, by: by ?? null });
  }
  return getEmployee(id)!;
}

export function wipeTemplates(employeeId: string, audit?: { operatorId?: string | null; operatorName?: string | null; userAgent?: string | null }) {
  const emp = getEmployee(employeeId);
  if (!emp) throw new Error("Colaborador no encontrado");
  getDb().prepare("DELETE FROM face_templates WHERE employee_id = ?").run(employeeId);
  getDb()
    .prepare(
      `INSERT INTO enrollment_audit (id, employee_id, operator_id, operator_name, site_id, user_agent, created_at, action)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ulid(),
      employeeId,
      audit?.operatorId ?? null,
      audit?.operatorName ?? null,
      emp.siteId,
      audit?.userAgent ?? null,
      new Date().toISOString(),
      "wipe",
    );
  recordEvent(getDb(), "template.wiped", {
    employeeId,
    name: emp.name,
    siteId: emp.siteId,
    by: audit?.operatorName ?? null,
  });
}

export function listTemplates(siteId?: string): FaceTemplate[] {
  const sql = siteId
    ? `SELECT t.* FROM face_templates t
       JOIN employees e ON e.id = t.employee_id
       WHERE e.site_id = ? OR e.site_id = (SELECT id FROM sites WHERE code = ?)`
    : "SELECT * FROM face_templates";
  const rows = siteId
    ? (getDb().prepare(sql).all(siteId, siteId) as Record<string, unknown>[])
    : (getDb().prepare(sql).all() as Record<string, unknown>[]);
  return rows.map((row) => ({
    id: String(row.id),
    employeeId: String(row.employee_id),
    descriptor: openJson<number[]>(String(row.descriptor)),
    createdAt: String(row.created_at),
  }));
}

export function addTemplates(
  employeeId: string,
  descriptors: number[][],
  audit?: {
    operatorId?: string | null;
    operatorName?: string | null;
    userAgent?: string | null;
    siteId?: string | null;
  },
) {
  const emp = getEmployee(employeeId);
  if (!emp) throw new Error("Colaborador no encontrado");
  const insert = getDb().prepare(
    "INSERT INTO face_templates (id, employee_id, descriptor, created_at) VALUES (?, ?, ?, ?)",
  );
  const now = new Date().toISOString();
  const tx = getDb().transaction(() => {
    for (const descriptor of descriptors) {
      insert.run(ulid(), employeeId, sealJson(descriptor), now);
    }
  });
  tx();
  getDb()
    .prepare(
      `INSERT INTO enrollment_audit (id, employee_id, operator_id, operator_name, site_id, user_agent, created_at, action)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ulid(),
      employeeId,
      audit?.operatorId ?? null,
      audit?.operatorName ?? null,
      audit?.siteId ?? emp.siteId,
      audit?.userAgent ?? null,
      now,
      "enroll",
    );
  recordEvent(getDb(), "template.enrolled", {
    employeeId,
    name: getEmployee(employeeId)?.name ?? null,
    siteId: audit?.siteId ?? getEmployee(employeeId)?.siteId ?? null,
    count: descriptors.length,
    operator: audit?.operatorName ?? null,
  });
}

export function upsertPunch(input: SyncItem & { offline?: boolean }): {
  punch: Punch;
  created: boolean;
} {
  const existing = getDb()
    .prepare(`${PUNCH_SELECT} WHERE p.id = ?`)
    .get(input.id) as Record<string, unknown> | undefined;
  if (existing) {
    return { punch: mapPunch(existing), created: false };
  }

  const site = getSiteByCode(input.siteId);
  if (!site) throw new Error("Sede no encontrada");

  const receivedAt = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO punches (
        id, employee_id, site_id, type, captured_at, received_at,
        terminal_id, match_score, decision, offline, liveness_hint,
        method, event_type, supervisor_id, reason, novelty
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.employeeId,
      site.id,
      input.type,
      input.capturedAt,
      receivedAt,
      input.terminalId,
      input.matchScore,
      input.decision,
      input.offline ? 1 : 0,
      input.livenessHint,
      input.method ?? "face",
      input.eventType ?? input.type,
      input.supervisorId ?? null,
      input.reason ?? null,
      null,
    );
  // Los campos de la marca van en el evento sellado para poder cotejarla luego (integrityReport).
  recordEvent(getDb(), "punch.created", {
    id: input.id,
    siteId: site.id,
    employeeId: input.employeeId,
    type: input.type,
    capturedAt: input.capturedAt,
    terminalId: input.terminalId,
    decision: input.decision,
    offline: Boolean(input.offline),
    method: input.method ?? "face",
  });
  const row = getDb()
    .prepare(`${PUNCH_SELECT} WHERE p.id = ?`)
    .get(input.id) as Record<string, unknown>;
  return { punch: mapPunch(row), created: true };
}

export function recentDuplicate(input: {
  employeeId: string;
  type: PunchType;
  capturedAt: string;
  cooldownMs: number;
}): Punch | undefined {
  const row = getDb()
    .prepare(
      `${PUNCH_SELECT}
       WHERE p.employee_id = ? AND p.type = ? AND p.decision = 'matched'
       ORDER BY p.captured_at DESC LIMIT 1`,
    )
    .get(input.employeeId, input.type) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const last = mapPunch(row);
  const delta =
    new Date(input.capturedAt).getTime() - new Date(last.capturedAt).getTime();
  if (delta >= 0 && delta < input.cooldownMs) return last;
  return undefined;
}

export function listPunches(filters: {
  siteId?: string;
  from?: string;
  fromExclusive?: string;
  to?: string;
  afterId?: string;
  employeeId?: string;
  limit?: number;
  order?: "asc" | "desc";
}): Punch[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.siteId) {
    clauses.push(
      "(p.site_id = ? OR p.site_id = (SELECT id FROM sites WHERE code = ?))",
    );
    params.push(filters.siteId, filters.siteId);
  }
  if (filters.employeeId) {
    clauses.push("p.employee_id = ?");
    params.push(filters.employeeId);
  }
  if (filters.from) {
    clauses.push("p.captured_at >= ?");
    params.push(filters.from);
  }
  if (filters.fromExclusive) {
    clauses.push("p.captured_at > ?");
    params.push(filters.fromExclusive);
  }
  if (filters.to) {
    clauses.push("p.captured_at <= ?");
    params.push(filters.to);
  }
  if (filters.afterId) {
    clauses.push("p.id > ?");
    params.push(filters.afterId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(filters.limit ?? 200, 5000);
  const order = filters.order === "asc" ? "ASC" : "DESC";
  const rows = getDb()
    .prepare(
      `${PUNCH_SELECT} ${where} ORDER BY p.captured_at ${order}, p.id ${order} LIMIT ?`,
    )
    .all(...params, limit) as Record<string, unknown>[];
  return rows.map(mapPunch);
}

export function todayBounds(timezone = TIMEZONE) {
  const now = new Date();
  const local = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const start = new Date(`${local}T00:00:00${UTC_OFFSET}`).toISOString();
  const end = new Date(`${local}T23:59:59.999${UTC_OFFSET}`).toISOString();
  return { start, end, localDate: local };
}

export function attendanceToday(siteId?: string): AttendanceRow[] {
  const { start, end } = todayBounds();
  const employees = listEmployees(siteId);
  const punches = listPunches({ siteId, from: start, to: end, limit: 500 });
  return employees.map((employee) => {
    const mine = punches.filter((p) => p.employeeId === employee.id);
    const last = mine[0] ?? null;
    const lastIn = mine.find((p) => p.type === "IN" && p.decision === "matched");
    const lastOut = mine.find((p) => p.type === "OUT" && p.decision === "matched");
    const present = Boolean(
      lastIn &&
        (!lastOut ||
          new Date(lastIn.capturedAt).getTime() >
            new Date(lastOut.capturedAt).getTime()),
    );
    return {
      employee,
      status: present ? "present" : "absent",
      lastPunch: last,
    };
  });
}

/**
 * Latido de una tablet ya creada: solo actualiza su última señal. Nunca crea tablets
 * (las crea el superadmin en Estructura) ni cambia el nombre que les puso.
 */
export function heartbeat(input: {
  id: string;
  siteId: string;
  userAgent: string;
  path: string;
  /** IP pública que vio el servidor (la de internet de la tienda); null si no se conoce. */
  ip?: string | null;
}) {
  const site = getSiteByCode(input.siteId);
  if (!site) throw new Error("Sede no encontrada");
  getDb()
    .prepare(
      `UPDATE terminals SET last_seen = ?, user_agent = ?, path = ?, last_ip = COALESCE(?, last_ip)
        WHERE id = ? AND site_id = ? AND revoked_at IS NULL`,
    )
    .run(new Date().toISOString(), input.userAgent, input.path, input.ip ?? null, input.id, site.id);
}

/** Fecha de «último latido» de una tablet creada que todavía no se ha activado en ningún equipo. */
const NEVER_SEEN = "1970-01-01T00:00:00.000Z";

/** La tienda no tiene una tablet libre para este equipo: solo el superadmin puede agregar tablets. */
export class TerminalUnavailableError extends Error {
  code = "NO_TERMINAL";
}

/** Solo el superadmin: agrega una tablet a una tienda. Queda sin activar hasta que se abra /kiosco en el equipo. */
export function createTerminal(input: { siteId: string; label?: string; by: string }) {
  const site = getSiteByCode(input.siteId);
  if (!site) throw new Error("Sede no encontrada");
  const db = getDb();
  const id = ulid();
  const count = (db.prepare("SELECT COUNT(*) AS n FROM terminals WHERE site_id = ?").get(site.id) as { n: number }).n;
  const label = input.label?.trim().slice(0, 60) || `Tablet ${site.code}${count ? ` ${count + 1}` : ""}`;
  db.prepare(
    `INSERT INTO terminals (id, site_id, label, last_seen, user_agent, path, token_id, activated_by)
     VALUES (?, ?, ?, ?, '', '/kiosk', NULL, NULL)`,
  ).run(id, site.id, label, NEVER_SEEN);
  recordEvent(db, "terminal.created", { terminalId: id, siteId: site.id, label, by: input.by });
  return listTerminals().find((t) => t.id === id)!;
}

/**
 * Activa este equipo como una de las tablets que el superadmin creó para la tienda. Nunca crea tablets.
 * Orden: la que este navegador ya tenía → una creada que aún no se ha activado → si la tienda tiene
 * una sola tablet, esa (el equipo anterior deja de marcar). Las revocadas no se reutilizan.
 */
export function activateTerminal(input: {
  siteId: string;
  label?: string;
  userAgent: string;
  activatedBy: string;
  /** Id que este navegador ya tenía. */
  previousId?: string;
  /** IP pública del equipo que se activa. */
  ip?: string | null;
}) {
  const site = getSiteByCode(input.siteId);
  if (!site) throw new Error("Sede no encontrada");
  const db = getDb();
  const live = db
    .prepare("SELECT id, token_id FROM terminals WHERE site_id = ? AND revoked_at IS NULL ORDER BY rowid")
    .all(site.id) as Array<{ id: string; token_id: string | null }>;
  const target =
    (input.previousId ? live.find((t) => t.id === input.previousId) : undefined) ??
    live.find((t) => !t.token_id) ??
    (live.length === 1 ? live[0] : undefined);
  if (!target) {
    throw new TerminalUnavailableError(
      live.length
        ? "Todas las tablets de esta tienda ya están en uso. Pida al administrador que agregue otra en Estructura."
        : "Esta tienda no tiene tablets creadas. Pida al administrador que agregue una en Estructura.",
    );
  }
  const tokenId = ulid();
  db.prepare(
    `UPDATE terminals SET token_id = ?, activated_by = ?, last_seen = ?, user_agent = ?, path = '/kiosk',
            label = COALESCE(NULLIF(?, ''), label), last_ip = COALESCE(?, last_ip)
      WHERE id = ?`,
  ).run(
    tokenId,
    input.activatedBy,
    new Date().toISOString(),
    input.userAgent,
    input.label?.trim().slice(0, 60) ?? "",
    input.ip ?? null,
    target.id,
  );
  recordEvent(db, "terminal.activated", {
    terminalId: target.id,
    siteId: site.id,
    by: input.activatedBy,
    replaced: Boolean(target.token_id),
  });
  return { terminalId: target.id, tokenId, site };
}

/** true si el token sigue siendo el vigente de esa terminal y no fue revocado. */
export function terminalTokenActive(terminalId: string, tokenId: string) {
  const row = getDb()
    .prepare("SELECT token_id, revoked_at FROM terminals WHERE id = ?")
    .get(terminalId) as { token_id: string | null; revoked_at: string | null } | undefined;
  return Boolean(row && row.token_id === tokenId && !row.revoked_at);
}

export function revokeTerminal(terminalId: string, by: string) {
  const db = getDb();
  const result = db
    .prepare("UPDATE terminals SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .run(new Date().toISOString(), terminalId);
  if (result.changes) recordEvent(db, "terminal.revoked", { terminalId, by });
  return result.changes > 0;
}

/** Cambia el nombre visible de una tablet (no afecta su vinculación ni sus marcaciones). */
export function renameTerminal(terminalId: string, label: string, by: string) {
  const clean = label.replace(/\s+/g, " ").trim().slice(0, 60);
  if (clean.length < 2) throw new Error("El nombre debe tener al menos 2 caracteres");
  const db = getDb();
  const row = db.prepare("SELECT label FROM terminals WHERE id = ? AND revoked_at IS NULL").get(terminalId) as
    | { label: string }
    | undefined;
  if (!row) return null;
  if (row.label !== clean) {
    db.prepare("UPDATE terminals SET label = ? WHERE id = ?").run(clean, terminalId);
    recordEvent(db, "terminal.renamed", { terminalId, from: row.label, to: clean, by });
  }
  return listTerminals().find((t) => t.id === terminalId)!;
}

/**
 * Nueva contraseña del usuario KIOSCO de una tienda (la que se pide en /kiosco para activar un equipo).
 * Las tablets ya activadas siguen marcando: la contraseña solo se usa al activar. Devuelve cuántos usuarios cambió.
 */
export function setKioskPassword(siteId: string, password: string, by: string) {
  if (password.length < 12) throw new Error("La contraseña debe tener al menos 12 caracteres");
  const db = getDb();
  const users = db
    .prepare("SELECT id, email FROM users WHERE role = 'kiosk' AND active = 1 AND scope_type = 'site' AND scope_id = ?")
    .all(siteId) as Array<{ id: string; email: string }>;
  if (!users.length) return 0;
  const update = db.prepare("UPDATE users SET password_hash = ? WHERE id = ?");
  for (const u of users) update.run(hashPassword(password), u.id);
  // Nunca se registra la contraseña: solo quién la cambió y para qué tienda.
  recordEvent(db, "kiosk.password_changed", { siteId, users: users.map((u) => u.email), by });
  return users.length;
}

/* ───────────── usuarios de la app (solo el superadmin, desde Ajustes del sistema) ───────────── */

export const USER_ROLES = ["hr", "zone_manager", "site_manager", "operator", "auditor", "superadmin", "kiosk"] as const;
export type UserRoleName = (typeof USER_ROLES)[number];

/** Error de una acción sobre usuarios, con el código HTTP que debe devolver la API. */
export class UserError extends Error {
  readonly status: 400 | 404 | 409;
  constructor(message: string, status: 400 | 404 | 409 = 400) {
    super(message);
    this.status = status;
  }
}

/** 16 caracteres sin signos ni letras que se confunden (0/O, 1/l/I): fácil de dictar. Igual que scripts/reset-password.mjs. */
export function generatePassword(length = 16) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const limit = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) if (b < limit && out.length < length) out += alphabet[b % alphabet.length];
  }
  return out;
}

/** Alcance que corresponde a cada perfil: RR. HH., auditor y superadmin ven todo; el gerente de zona, una zona; el resto, una tienda. */
export function scopeTypeFor(role: UserRoleName): "all" | "zone" | "site" {
  if (role === "hr" || role === "auditor" || role === "superadmin") return "all";
  return role === "zone_manager" ? "zone" : "site";
}

function publicUserRow(id: string) {
  return getDb()
    .prepare("SELECT id, email, name, role, scope_type, scope_id, totp_enabled, active, created_at FROM users WHERE id = ?")
    .get(id) as { id: string; email: string; name: string; role: string; scope_type: string; scope_id: string | null; active: number };
}

/**
 * Crea un usuario con una contraseña generada, que se devuelve UNA sola vez (solo se guarda su huella).
 * Mismas reglas que scripts/create-user.mjs. La auditoría registra quién lo creó, nunca la contraseña.
 */
export function createUser(input: { email: string; name: string; role: string; scopeId?: string | null }, by: string) {
  const email = String(input.email ?? "").trim().toLowerCase();
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim();
  const role = input.role as UserRoleName;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 120) throw new UserError("El correo no es válido (ej.: nombre.apellido@empresa.co)");
  if (name.length < 3 || name.length > 80) throw new UserError("Escriba el nombre completo (3 a 80 caracteres)");
  if (!(USER_ROLES as readonly string[]).includes(role)) throw new UserError("Elija un perfil válido");
  const scopeType = scopeTypeFor(role);
  const scopeId = scopeType === "all" ? null : String(input.scopeId ?? "").trim() || null;
  const db = getDb();
  if (scopeType !== "all") {
    if (!scopeId) throw new UserError(scopeType === "zone" ? "Elija la zona del gerente de zona" : "Elija la tienda");
    const table = scopeType === "zone" ? "zones" : "sites";
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(scopeId)) throw new UserError(scopeType === "zone" ? "Esa zona no existe" : "Esa tienda no existe");
  }
  if (db.prepare("SELECT 1 FROM users WHERE lower(email) = ?").get(email)) {
    throw new UserError(`Ya existe un usuario con el correo ${email}. Si olvidó su contraseña, use «Nueva contraseña».`, 409);
  }
  const password = generatePassword();
  const id = `usr_${ulid().toLowerCase()}`;
  db.prepare(
    `INSERT INTO users (id,email,name,role,scope_type,scope_id,password_hash,totp_secret,totp_enabled,active,created_at)
     VALUES (?,?,?,?,?,?,?,NULL,0,1,?)`,
  ).run(id, email, name, role, scopeType, scopeId, hashPassword(password), new Date().toISOString());
  recordEvent(db, "user.created", { id, email, name, role, scopeType, scopeId, siteId: scopeType === "site" ? scopeId : null, by });
  return { user: publicUserRow(id), password };
}

/** Pone una contraseña nueva generada y la devuelve una sola vez. */
export function resetUserPassword(id: string, by: string) {
  const db = getDb();
  const user = db.prepare("SELECT id, email, role FROM users WHERE id = ?").get(id) as { id: string; email: string; role: string } | undefined;
  if (!user) throw new UserError("Usuario no encontrado", 404);
  const password = generatePassword();
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), id);
  recordEvent(db, "user.password_reset", { id, email: user.email, role: user.role, by });
  return { user: publicUserRow(id), password };
}

/**
 * Activa o desactiva un usuario. Desactivado no puede entrar y su sesión abierta deja de valer en el siguiente pedido.
 * Nadie se desactiva a sí mismo, y siempre queda al menos un superadmin activo.
 */
export function setUserActive(id: string, active: boolean, by: { id: string; email: string }) {
  const db = getDb();
  const user = db.prepare("SELECT id, email, role, active FROM users WHERE id = ?").get(id) as { id: string; email: string; role: string; active: number } | undefined;
  if (!user) throw new UserError("Usuario no encontrado", 404);
  if (!active && user.id === by.id) throw new UserError("No puede desactivar su propio usuario");
  if (!active && user.role === "superadmin") {
    const others = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'superadmin' AND active = 1 AND id <> ?").get(id) as { n: number };
    if (!others.n) throw new UserError("Debe quedar al menos un superadmin activo");
  }
  if (Boolean(user.active) !== active) {
    db.prepare("UPDATE users SET active = ? WHERE id = ?").run(active ? 1 : 0, id);
    recordEvent(db, active ? "user.activated" : "user.deactivated", { id, email: user.email, role: user.role, by: by.email });
  }
  return publicUserRow(id);
}

/** ¿El usuario de una sesión sigue activo? `null` si no existe en la base (p. ej. la clave de integración). */
export function userActiveState(id: string): boolean | null {
  const row = getDb().prepare("SELECT active FROM users WHERE id = ?").get(id) as { active: number } | undefined;
  return row ? Boolean(row.active) : null;
}

/** Tiendas (ids) que tienen un usuario kiosco activo. */
export function sitesWithKioskUser() {
  return (
    getDb()
      .prepare("SELECT DISTINCT scope_id FROM users WHERE role = 'kiosk' AND active = 1 AND scope_type = 'site'")
      .all() as Array<{ scope_id: string }>
  ).map((r) => r.scope_id);
}

export function listTerminals(): Terminal[] {
  const rows = getDb()
    .prepare("SELECT * FROM terminals ORDER BY last_seen DESC")
    .all() as Record<string, unknown>[];
  const now = Date.now();
  return rows.map((row) => ({
    id: String(row.id),
    siteId: String(row.site_id),
    label: String(row.label),
    lastSeen: String(row.last_seen),
    userAgent: String(row.user_agent),
    path: String(row.path),
    online: now - new Date(String(row.last_seen)).getTime() < TERMINAL_ONLINE_MS,
    revoked: Boolean(row.revoked_at),
    activated: Boolean(row.token_id),
    lastIp: row.last_ip ? String(row.last_ip) : null,
  }));
}

export function listEvents(limit = 50) {
  return getDb()
    .prepare("SELECT * FROM events ORDER BY created_at DESC LIMIT ?")
    .all(limit) as Array<{
    id: string;
    type: string;
    payload: string;
    created_at: string;
  }>;
}

/** Estadísticas del día limitadas a las sedes permitidas (null = todas). */
export function statsTodayForSites(siteIds: string[] | null) {
  if (!siteIds) return statsToday();
  const total = { present: 0, absent: 0, enrolled: 0, punches: 0, unknown: 0 };
  for (const id of siteIds) {
    const s = statsToday(id);
    total.present += s.present;
    total.absent += s.absent;
    total.enrolled += s.enrolled;
    total.punches += s.punches;
    total.unknown += s.unknown;
  }
  return total;
}

export function statsToday(siteId?: string) {
  const rows = attendanceToday(siteId);
  const punches = listPunches({
    siteId,
    from: todayBounds().start,
    to: todayBounds().end,
    limit: 500,
  });
  return {
    present: rows.filter((r) => r.status === "present").length,
    absent: rows.filter((r) => r.status === "absent").length,
    enrolled: rows.filter((r) => r.employee.enrolled).length,
    punches: punches.length,
    unknown: punches.filter((p) => p.decision === "unknown").length,
  };
}
