// Ambiente de Costa Rica: zona horaria, feriados y jornada. Cada comprobación corre en un proceso aparte porque el país se
// elige al arrancar (NEXT_PUBLIC_APP_COUNTRY) y el módulo de configuración lo lee una sola vez.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const run = (country, code) =>
  JSON.parse(
    execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], {
      env: { ...process.env, NEXT_PUBLIC_APP_COUNTRY: country },
      encoding: "utf8",
    }),
  );

const probe = `
import { TIMEZONE, UTC_OFFSET, OFFSET_MIN, LOCALE, APP, COUNTRY_CODE, dayBoundsUtc } from "./src/lib/config.ts";
import { officialHolidays } from "./src/lib/holidays.ts";
import { DEFAULT_RULES, WEEKLY_OVERTIME_CAP } from "./src/lib/labor.ts";
import { roundMarkIso } from "./src/lib/payroll.ts";
console.log(JSON.stringify({ TIMEZONE, UTC_OFFSET, OFFSET_MIN, LOCALE, country: APP.country, COUNTRY_CODE, bounds: dayBoundsUtc("2026-12-11"),
  hol2026: officialHolidays(2026), rules: DEFAULT_RULES, cap: WEEKLY_OVERTIME_CAP === Infinity ? "sin tope" : WEEKLY_OVERTIME_CAP,
  round: roundMarkIso("2026-12-11T12:23:00Z") }));
`;

// Costa Rica: UTC-6, feriados de pago obligatorio 2026, jornada de 48 h y 12 h diarias.
const cr = run("CR", probe);
assert.equal(cr.TIMEZONE, "America/Costa_Rica");
assert.equal(cr.UTC_OFFSET, "-06:00");
assert.equal(cr.OFFSET_MIN, -360);
assert.equal(cr.LOCALE, "es-CR");
assert.equal(cr.country, "Costa Rica");
// El día local de Costa Rica empieza a las 06:00 UTC.
assert.equal(cr.bounds.from, "2026-12-11T06:00:00.000Z");
assert.equal(cr.bounds.to, "2026-12-12T05:59:59.999Z");
assert.deepEqual(cr.hol2026, ["2026-01-01", "2026-04-02", "2026-04-03", "2026-04-11", "2026-05-01", "2026-07-25", "2026-08-15", "2026-09-15", "2026-12-25"]);
assert.deepEqual(cr.rules, { maxDailyHours: 12, maxWeeklyHours: 48, restEveryDays: 7 });
assert.equal(cr.cap, "sin tope");
// 12:23 UTC = 06:23 en Costa Rica → se redondea a 06:30 local = 12:30 UTC.
assert.equal(cr.round, "2026-12-11T12:30:00.000Z");

// Colombia (valor por defecto): nada cambia.
const co = run("", probe);
assert.equal(co.TIMEZONE, "America/Bogota");
assert.equal(co.OFFSET_MIN, -300);
assert.equal(co.country, "Colombia");
assert.equal(co.hol2026.length, 18);
assert.deepEqual(co.rules, { maxDailyHours: 10, maxWeeklyHours: 42, restEveryDays: 7 });
assert.equal(co.cap, 12);
assert.equal(co.round, "2026-12-11T12:30:00.000Z");
console.log("costa-rica.test.mjs: OK");
