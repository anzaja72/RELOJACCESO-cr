/**
 * Países en una base que ya tenía Colombia y Costa Rica (sin columna de zona horaria),
 * alta y edición, zona horaria de la tienda según el país de su regional, y reglas por país.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "reloj-countries-"));
process.env.DATA_DIR = dir;
process.env.NEXT_PUBLIC_APP_COUNTRY = "CO";

const raw = new Database(path.join(dir, "asistencia.db"));
raw.exec(`
  CREATE TABLE countries (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL
  );
  INSERT INTO countries (id, code, name) VALUES ('cty_co', 'CO', 'Colombia');
  INSERT INTO countries (id, code, name) VALUES ('cty_cr', 'CR', 'Costa Rica');
`);
raw.close();

const D = await import("@/lib/db");
const holidays = await import("@/lib/holidays");
const labor = await import("@/lib/labor");
const pay = await import("@/lib/payroll-co");
const payroll = await import("@/lib/payroll");
const ops = await import("@/lib/db-ops");

const db = () => D.getDb();
const tzOf = (id) => db().prepare("SELECT timezone FROM countries WHERE id = ?").get(id).timezone;

test("una base vieja gana zona horaria sin perder países y la migración se puede repetir", () => {
  assert.equal(tzOf("cty_co"), "America/Bogota");
  assert.equal(tzOf("cty_cr"), "America/Costa_Rica");
  db().prepare("UPDATE countries SET timezone = 'America/Panama' WHERE id = 'cty_cr'").run();
  D.ensureCountryTimezones(db());
  assert.equal(tzOf("cty_cr"), "America/Panama", "no pisa una zona ya guardada");
  db().prepare("UPDATE countries SET timezone = NULL WHERE id = 'cty_cr'").run();
  D.ensureCountryTimezones(db());
  assert.equal(tzOf("cty_cr"), "America/Costa_Rica");
  D.ensureCountryTimezones(db());
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM countries").get().n, 2);
});

test("crear y editar un país valida código, nombre y zona, y queda en auditoría", () => {
  const pa = D.createCountry({ code: " pa ", name: " Panamá ", timezone: "America/Panama", by: "admin@test" });
  assert.equal(pa.id, "cty_pa");
  assert.equal(pa.code, "PA");
  assert.equal(pa.name, "Panamá");
  assert.equal(pa.timezone, "America/Panama");
  assert.throws(() => D.createCountry({ code: "PA", name: "Otro", timezone: "America/Panama", by: "t" }), /código/);
  assert.throws(() => D.createCountry({ code: "XX", name: "panamá", timezone: "America/Panama", by: "t" }), /nombre/);
  assert.throws(() => D.createCountry({ code: "COL", name: "Largo", timezone: "America/Bogota", by: "t" }), /ISO/);
  assert.throws(() => D.createCountry({ code: "MX", name: "México", timezone: "Bogota", by: "t" }), /Zona horaria/);
  assert.throws(() => D.updateCountry(pa.id, { code: "CO" }, "t"), /código/);
  assert.equal(D.updateCountry("cty_no", { name: "Nada" }, "t"), null);
  const edited = D.updateCountry(pa.id, { name: "Panamá República", timezone: "America/Panama" }, "admin@test");
  assert.equal(edited.name, "Panamá República");
  const events = db().prepare("SELECT type, payload FROM events WHERE type LIKE 'country.%'").all();
  assert.ok(events.some((e) => e.type === "country.created" && e.payload.includes("cty_pa") && e.payload.includes("admin@test")));
  assert.ok(events.some((e) => e.type === "country.updated" && e.payload.includes("Panamá República")));
});

test("la tienda hereda la zona del país de su regional y se puede cambiar", () => {
  const zone = D.createZone({ name: "Pacífico", countryId: "cty_pa", by: "admin@test" });
  const site = D.createSite({ code: "PTY1", name: "Tienda Panamá", city: "Ciudad de Panamá", zoneId: zone.id, by: "admin@test" });
  assert.equal(site.timezone, "America/Panama");
  assert.equal(site.countryId, "cty_pa");
  const custom = D.createSite({
    code: "PTY2",
    name: "Tienda Colón",
    city: "Colón",
    zoneId: zone.id,
    timezone: "America/Costa_Rica",
    by: "admin@test",
  });
  assert.equal(custom.timezone, "America/Costa_Rica");
  assert.throws(
    () => D.createSite({ code: "PTY3", name: "Mala", city: "X", zoneId: zone.id, timezone: "no-es-una-zona", by: "t" }),
    /Zona horaria/,
  );
  const crZone = D.createZone({ name: "Valle Central", countryId: "cty_cr", by: "t" });
  const crSite = D.createSite({ code: "CR01", name: "Tienda Escazú", city: "Escazú", zoneId: crZone.id, by: "t" });
  assert.equal(crSite.timezone, "America/Costa_Rica");
  const moved = D.updateSite(site.id, { timezone: "America/Bogota" }, "admin@test");
  assert.equal(moved.timezone, "America/Bogota");
});

test("festivos, jornada y nómina salen del país de la tienda y si no, del ambiente", () => {
  assert.ok(holidays.officialHolidays(2026, "CR").includes("2026-09-15"));
  assert.equal(holidays.officialHolidays(2026, "CO").includes("2026-09-15"), false);
  assert.ok(holidays.officialHolidays(2026, "CO").includes("2026-08-17"));
  assert.equal(holidays.officialHolidays(2026, "CR").includes("2026-08-17"), false);
  assert.deepEqual(holidays.officialHolidays(2026, "PA"), holidays.officialHolidays(2026));
  assert.deepEqual(labor.rulesForCountry("CR"), { maxDailyHours: 12, maxWeeklyHours: 48, restEveryDays: 7 });
  assert.deepEqual(labor.rulesForCountry("CO"), { maxDailyHours: 10, maxWeeklyHours: 42, restEveryDays: 7 });
  assert.equal(labor.overtimeCapFor("CR"), Infinity);
  assert.equal(labor.overtimeCapFor("CO"), 12);
  assert.deepEqual(labor.rulesForCountry("PA"), labor.DEFAULT_RULES);
  assert.equal(pay.legalDefaultsFor("CR").extraDiurna, 0.5);
  assert.equal(pay.legalDefaultsFor("CO").recargoNocturno, 0.35);
  assert.equal(pay.legalDefaultsFor("CR").nocturnaFin, 5 * 60);
  // Los ajustes globales (42 h) son del país del ambiente. Costa Rica conserva 48 h.
  assert.equal(ops.laborRules().maxWeeklyHours, 42);
  assert.equal(ops.laborRules("CO").maxWeeklyHours, 42);
  assert.equal(ops.laborRules("CR").maxWeeklyHours, 48);
  assert.equal(ops.laborRules("CR").maxDailyHours, 12);

  const iv = { from: "2026-08-17T12:00:00Z", to: "2026-08-17T20:00:00Z" };
  const base = { month: "2026-08", intervals: [iv], plannedMinFor: () => 480, monthlySalary: 1_500_000, weeklyHours: 44 };
  const co = pay.hoursToPay(base, { ...pay.legalDefaultsFor("CO"), extraHolidays: [], offsetMin: -300, countryCode: "CO" });
  const cr = pay.hoursToPay(base, { ...pay.legalDefaultsFor("CR"), extraHolidays: [], offsetMin: -360, countryCode: "CR" });
  assert.equal(co.hours.ord_fest_dia, 8);
  assert.equal(cr.hours.ord_fest_dia, 0);
  assert.equal(cr.hours.ord_dia, 8);

  const punch = (id, type, capturedAt) => ({
    id,
    employeeId: "e",
    siteId: "s",
    type,
    capturedAt,
    receivedAt: capturedAt,
    terminalId: "t",
    matchScore: 1,
    decision: "matched",
    offline: false,
    livenessHint: "skipped",
  });
  // 15 de septiembre de 2026: festivo en Costa Rica, día hábil en Colombia. 13:00–21:00 UTC = 08:00–16:00 Bogotá = 07:00–15:00 Costa Rica.
  const punches = [punch("in", "IN", "2026-09-15T13:00:00.000Z"), punch("out", "OUT", "2026-09-15T21:00:00.000Z")];
  const scheduleFor = () => ({ startMin: 8 * 60, endMin: 16 * 60, breakMin: 0 });
  const input = { punches, scheduleFor, months: ["2026-09"], extraHolidays: [] };
  const coHours = payroll.periodHours({ ...input, countryCode: "CO", timeZone: "America/Bogota" });
  const crHours = payroll.periodHours({ ...input, countryCode: "CR", timeZone: "America/Costa_Rica" });
  const ambient = payroll.periodHours(input);
  assert.equal(coHours.hours.ord_dia, 8);
  assert.equal(coHours.hours.ord_fest_dia, 0);
  assert.equal(crHours.hours.ord_fest_dia, 8);
  assert.equal(crHours.hours.ord_dia, 0);
  assert.equal(ambient.hours.ord_dia, coHours.hours.ord_dia);
});

test("una base nueva siembra Colombia con America/Bogota", () => {
  const fresh = mkdtempSync(path.join(tmpdir(), "reloj-countries-new-"));
  const out = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--import", "./scripts/register-ts.mjs", "--input-type=module", "-e", `
      process.env.DATA_DIR = ${JSON.stringify(fresh)};
      process.env.NEXT_PUBLIC_APP_COUNTRY = "CO";
      const { getDb } = await import("./src/lib/db.ts");
      console.log(JSON.stringify(getDb().prepare("SELECT id, code, timezone FROM countries").all()));
    `],
    { encoding: "utf8" },
  );
  const rows = JSON.parse(out.trim());
  assert.deepEqual(rows, [{ id: "cty_co", code: "CO", timezone: "America/Bogota" }]);
});
