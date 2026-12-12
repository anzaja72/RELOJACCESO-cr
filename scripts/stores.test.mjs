/**
 * Casos de prueba CP-01 a CP-15 del documento «Requerimientos Ajustes Aplicación Tiendas»,
 * ejecutados contra el código real sobre una base SQLite temporal.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "reloj-stores-"));
const { createEmployee, getDb, getEmployee } = await import("@/lib/db");
const { insertCorrection, upsertContract } = await import("@/lib/db-ops");
const { seedTiendas } = await import("../scripts/seed-tiendas.mjs");
const S = await import("@/lib/stores");
seedTiendas(getDb(), { password: "prueba-no-productiva-1" });

const actor = (id, role, scopeType, scopeId) => ({ id, email: `${id}@test`, name: id, role, scopeType, scopeId });
const hr = actor("rrhh", "hr", "all", null);
const ivan = actor("ivan", "zone_manager", "zone", "zone_caribe");
const gerenteBV = actor("bv", "site_manager", "site", "site_baq_bv");
const gerenteAP = actor("ap", "site_manager", "site", "site_baq_ap");
const zonaGAM = actor("andina", "zone_manager", "zone", "zone_andina");

const forbidden = (fn) => assert.throws(fn, (e) => e instanceof S.DomainError && e.status === 403);
// Semana futura (lunes festivo, como el 16-nov-2026): con fechas pasadas aplicarían el cierre retroactivo y el plazo de corrección.
const WEEK = "2027-11-15"; // lunes
const days = ["2027-11-15", "2027-11-16", "2027-11-17", "2027-11-18", "2027-11-19", "2027-11-20", "2027-11-21"];
const iso = (date, hm) => new Date(`${date}T${hm}:00-05:00`).toISOString();
let seq = 0;
const punch = (employeeId, siteId, type, date, hm) =>
  S.ingestPunch({
    id: `01TEST${String(++seq).padStart(20, "0")}`,
    employeeId,
    siteId,
    type,
    capturedAt: iso(date, hm),
    terminalId: "T-test",
    matchScore: 0.3,
    decision: "matched",
    livenessHint: "pass",
  });

// ── CP-01: alta de empleado por RR. HH.; el regional ve solo lo permitido (sin salario).
const nuevo = createEmployee({ name: "Nuevo Empleado", code: "BV-099", siteId: "site_baq_bv", role: "Empleado General" });
S.updateEmployeeHr(nuevo.id, { documentId: "CC-99", employeeTypeId: "et_tc" }, hr);
upsertContract({ employeeId: nuevo.id, monthlySalary: 1_750_000, weeklyHours: 42 });
const ficha = getEmployee(nuevo.id);
assert.equal(ficha.employeeTypeId, "et_tc");
assert.equal(ficha.documentId, "CC-99");
// El salario vive en contratos (nómina) y solo lo ven los roles autorizados.
// Sueldos: nadie los ve, ni RR. HH. (no autorizado, 7-dic-2026); el contrato se conserva.
assert.equal(S.weeklyHours(hr, { weekStart: WEEK, employeeId: nuevo.id })[0].salary, null);
assert.equal(S.weeklyHours(ivan, { weekStart: WEEK, employeeId: nuevo.id })[0].salary, null);
forbidden(() => S.updateEmployeeHr(nuevo.id, { documentId: "CC-100" }, ivan));
assert.throws(() => S.updateEmployeeHr(nuevo.id, { documentId: "DEMO-BV-001" }, hr), /ya está en la ficha de/);
const sinFicha = createEmployee({ name: "Sin ficha", code: "BV-098", siteId: "site_baq_bv", role: "Empleado" });
assert.deepEqual(S.missingForPlanning(getEmployee(sinFicha.id)), ["identificación", "tipo de jornada"]);

// RF-02: tipos de jornada del anexo, parametrizables.
const types = Object.fromEntries(S.listEmployeeTypes().map((t) => [t.id, t]));
assert.equal(types.et_gj.weeklyHours, 42);
assert.equal(types.et_gj.daysPerWeek, 6);
assert.equal(types.et_bk.daysPerWeek, 5);
assert.equal(types.et_mt.minWeeklyHours, 21);
assert.equal(types.et_mt.variableDays, true);
forbidden(() => S.saveEmployeeType({ id: "et_gj", name: "Gerente Junior", daysPerWeek: 6, weeklyHours: 40 }, ivan));
assert.equal(S.saveEmployeeType({ ...types.et_gj, weeklyHours: 42 }, hr).weeklyHours, 42);

// ── CP-02: el regional ve Barranquilla y Cartagena; no ve Costa Rica.
const region = S.regionSummary(ivan, WEEK);
const cities = region.zones.flatMap((z) => z.cities.map((c) => c.city)).sort();
assert.deepEqual(cities, ["Barranquilla", "Cartagena"]);
assert.ok(!S.inScope(ivan, "site_r01"), "la región Andina no es de Iván");

// ── CP-03: el gerente crea la semana con descanso; el descanso no suma horas.
const plan = S.openPlan("site_baq_bv", WEEK, gerenteBV);
assert.equal(plan.status, "borrador");
const turno = (employeeId, date, startHm, endHm) => ({ employeeId, date, kind: "turno", startHm, endHm, lunchMin: 30 });
const cells = [];
for (const d of days.slice(0, 6)) {
  cells.push(turno("emp_bv_gj", d, "07:00", "15:00"));
  cells.push(turno("emp_bv_ct", d, "14:00", "22:00"));
}
cells.push({ employeeId: "emp_bv_gj", date: days[6], kind: "descanso" });
cells.push({ employeeId: "emp_bv_ct", date: days[6], kind: "descanso" });
// Gerentes y coordinadores los programa el gerente de zona; el gerente de tienda no (29-nov-2026).
assert.throws(() => S.savePlanCells(plan.id, cells, gerenteBV), /los programa el gerente de zona/);
let view = S.savePlanCells(plan.id, cells, ivan);
assert.equal(view.totals.emp_bv_gj, 6 * 450);
assert.ok(view.coverage.every((g) => g.date === days[6]), "solo el domingo queda sin responsable");
assert.throws(() => S.savePlanCells(plan.id, [turno(sinFicha.id, days[0], "08:00", "16:00")], gerenteBV), /ficha incompleta/);
assert.throws(() => S.savePlanCells(plan.id, [turno("emp_ap_tc", days[0], "08:00", "16:00")], gerenteBV), /no pertenece/);

// ── CP-04: se elimina al único coordinador de la tarde → advertencia con franja.
view = S.savePlanCells(plan.id, [{ employeeId: "emp_bv_ct", date: days[0], kind: null }], ivan);
assert.ok(view.coverage.some((g) => g.date === days[0] && g.fromHm === "15:00" && g.toHm === "22:00"));
view = S.savePlanCells(plan.id, [turno("emp_bv_ct", days[0], "14:00", "22:00")], ivan);

// ── CP-05 / RF-05: enviar al gerente de zona; devolver exige observaciones; aprobar.
S.submitPlan(plan.id, gerenteBV);
assert.ok(S.regionSummary(ivan, WEEK).pending.plans.some((p) => p.planId === plan.id));
forbidden(() => S.decidePlan(plan.id, "aprobado", null, gerenteBV));
assert.throws(() => S.decidePlan(plan.id, "devuelto", "", ivan), /observaciones/);
S.decidePlan(plan.id, "devuelto", "Falta cubrir domingo", ivan);
assert.throws(() => S.decidePlan(plan.id, "aprobado", null, ivan), /enviado/);
S.submitPlan(plan.id, gerenteBV);
view = S.decidePlan(plan.id, "aprobado", "OK", ivan);
assert.equal(view.approved.id, plan.id);
assert.throws(() => S.savePlanCells(plan.id, cells.slice(0, 1), gerenteBV), /nueva versión/);
// Semana con malla aprobada = cerrada: solo RR. HH. abre una nueva versión (decisión 18-nov-2026).
forbidden(() => S.openPlan("site_baq_bv", WEEK, gerenteBV, "Incapacidad de un cajero"));
forbidden(() => S.openPlan("site_baq_bv", WEEK, ivan, "Incapacidad de un cajero"));
assert.throws(() => S.openPlan("site_baq_bv", WEEK, hr), /justificar/);
const v2 = S.openPlan("site_baq_bv", WEEK, hr, "Incapacidad de un cajero");
assert.equal(v2.version, 2);
assert.equal(S.getPlanView("site_baq_bv", WEEK, gerenteBV).approved.id, plan.id, "la vigente sigue siendo la aprobada");

// ── CP-14: un gerente no ve una tienda ajena; una zona no ve la otra.
forbidden(() => S.getPlanView("site_baq_ap", WEEK, gerenteBV));
forbidden(() => S.getPlanView("site_baq_bv", WEEK, zonaGAM));
forbidden(() => S.weeklyHours(gerenteBV, { weekStart: WEEK, siteId: "site_baq_ap" }));

// ── CP-06 / CP-07: Entrada, Salida→almuerzo, Entrada (regreso), Salida→fin = 8 h netas.
punch("emp_bv_tc", "site_baq_bv", "IN", days[0], "08:00");
punch("emp_bv_tc", "site_baq_bv", "BREAK_START", days[0], "12:00");
const back = punch("emp_bv_tc", "site_baq_bv", "IN", days[0], "12:30");
assert.equal(back.punch.type, "BREAK_END", "la entrada tras el almuerzo se clasifica como regreso");
punch("emp_bv_tc", "site_baq_bv", "OUT", days[0], "16:30");
let hours = S.weeklyHours(hr, { weekStart: WEEK, employeeId: "emp_bv_tc" })[0];
assert.equal(hours.days[0].workday.workedMin, 480);
assert.equal(hours.days[0].workday.lunchMin, 30);
assert.deepEqual(hours.days[0].workday.incidents, []);

// ── CP-08: sin marcas de almuerzo → incidencia, sin inventar la pausa.
punch("emp_bv_tc", "site_baq_bv", "IN", days[1], "08:00");
punch("emp_bv_tc", "site_baq_bv", "OUT", days[1], "16:30");
hours = S.weeklyHours(hr, { weekStart: WEEK, employeeId: "emp_bv_tc" })[0];
assert.equal(hours.days[1].workday.workedMin, 510);
assert.ok(hours.days[1].workday.incidents.includes("almuerzo_ausente"));
assert.equal(hours.pendingReview, true);

// ── CP-09: tiendas autorizadas por casilla; el regional solo gestiona sus tiendas.
forbidden(() => S.setStoreAccess({ employeeId: "emp_bv_bk", siteId: "site_baq_ap", enabled: true }, gerenteBV));
forbidden(() => S.setStoreAccess({ employeeId: "emp_bv_bk", siteId: "site_r01", enabled: true }, ivan));
S.setStoreAccess({ employeeId: "emp_bv_bk", siteId: "site_baq_ap", enabled: true }, ivan);
const gallery = S.kioskGallery("site_baq_ap");
assert.equal(gallery.employees.find((e) => e.id === "emp_bv_bk").authorized, true);
assert.ok(!gallery.employees.some((e) => e.id === "emp_bv_tc"), "la galería solo trae a quien puede marcar en la tienda");
assert.ok(!gallery.employees.some((e) => e.siteId === "site_r01"), "la galería no cruza zonas");
const ok = punch("emp_bv_bk", "site_baq_ap", "IN", days[2], "08:00");
assert.equal(ok.punch.storeAuthorized, true);
assert.equal(ok.exception, null);
S.setStoreAccess({ employeeId: "emp_bv_bk", siteId: "site_baq_ap", enabled: false }, ivan);
assert.equal(S.authorizedSiteIdsOn("emp_bv_bk", days[3]).has("site_baq_ap"), false);
const events = getDb().prepare("SELECT type FROM events WHERE type LIKE 'store_access.%'").all().map((r) => r.type);
assert.deepEqual(events, ["store_access.granted", "store_access.revoked"]);

// ── CP-10: movilidad Buenavista → Alto Prado, trazable, en el cronograma destino; la tienda base no cambia.
assert.throws(() => S.createMobility({ employeeId: "emp_bv_gj", toSiteId: "site_baq_ap", startDate: days[1], endDate: days[2], reason: "" }, ivan), /motivo/);
const mov = S.createMobility({ employeeId: "emp_bv_gj", toSiteId: "site_baq_ap", startDate: days[1], endDate: days[2], reason: "cobertura" }, ivan);
assert.equal(mov.fromSiteId, "site_baq_bv");
assert.equal(getEmployee("emp_bv_gj").siteId, "site_baq_bv");
const apView = S.getPlanView("site_baq_ap", WEEK, gerenteAP);
const guest = apView.employees.find((e) => e.id === "emp_bv_gj");
assert.deepEqual(guest.guestFrom.dates, [days[1], days[2]]);
const bvView = S.getPlanView("site_baq_bv", WEEK, gerenteBV, { planId: plan.id });
assert.deepEqual(bvView.employees.find((e) => e.id === "emp_bv_gj").awayDates.map((a) => a.date), [days[1], days[2]]);
assert.ok(bvView.coverage.some((g) => g.date === days[1] && g.fromHm === "07:00"), "la gerente movilizada deja de cubrir su tienda base");
const apPlan = S.openPlan("site_baq_ap", WEEK, gerenteAP);
S.savePlanCells(apPlan.id, [turno("emp_bv_gj", days[1], "07:00", "15:00")], ivan);
assert.throws(() => S.savePlanCells(apPlan.id, [turno("emp_bv_gj", days[4], "07:00", "15:00")], ivan), /fuera del período/);

// ── CP-11: marca en tienda no prevista → excepción urgente pendiente; decidir no borra la marca.
const rogue = punch("emp_ap_tc", "site_baq_bv", "IN", days[2], "09:00");
assert.equal(rogue.punch.storeAuthorized, false);
assert.equal(rogue.exception.kind, "urgente");
assert.equal(rogue.exception.status, "pendiente");
forbidden(() => S.decideNovelty(rogue.exception.id, "aprobada", "ok", gerenteBV));
assert.throws(() => S.decideNovelty(rogue.exception.id, "rechazada", "", ivan), /comentario/);
const decided = S.decideNovelty(rogue.exception.id, "aprobada", "Cubrió una urgencia", ivan);
assert.equal(decided.decidedBy, "ivan@test");
assert.ok(getDb().prepare("SELECT 1 FROM punches WHERE id = ?").get(rogue.punch.id), "la marcación se conserva");

// ── CP-12: exceso sobre la jornada de referencia → pendiente de revisión, sin liquidar.
for (const d of days.slice(0, 6)) {
  punch("emp_ap_bk", "site_baq_ap", "IN", d, "07:00");
  punch("emp_ap_bk", "site_baq_ap", "BREAK_START", d, "12:00");
  punch("emp_ap_bk", "site_baq_ap", "IN", d, "12:30");
  punch("emp_ap_bk", "site_baq_ap", "OUT", d, "16:00");
}
hours = S.weeklyHours(ivan, { weekStart: WEEK, employeeId: "emp_ap_bk" })[0];
assert.equal(hours.workedMin, 6 * 510);
assert.equal(hours.excessMin, 6 * 510 - 42 * 60);
assert.equal(hours.excessNovelty.status, "pendiente");
const excess = S.listNovelties(ivan, { kind: "exceso", employeeId: "emp_ap_bk" });
assert.equal(excess.length, 1, "un solo pendiente por semana, actualizado con cada salida");
assert.equal(excess[0].minutes, hours.excessMin);

// ── CP-13: vacaciones de la gerente → resaltadas y la cobertura se recalcula.
const before = S.getPlanView("site_baq_bv", WEEK, gerenteBV, { planId: plan.id }).coverage.length;
const vacas = S.createNovelty({ kind: "programada", type: "vacaciones", employeeId: "emp_bv_gj", startDate: days[4], endDate: days[5], note: "Vacaciones" }, hr);
assert.equal(vacas.status, "pendiente", "las programadas también van a la cola de Pendientes (6-dic-2026)");
const withVac = S.getPlanView("site_baq_bv", WEEK, gerenteBV, { planId: plan.id });
assert.ok(withVac.novelties.some((n) => n.type === "vacaciones"));
assert.ok(withVac.coverage.length > before);
assert.ok(withVac.warnings.some((w) => /novedad o movilidad/.test(w.message)));

// ── CP-15: la corrección conserva el original (en `corrections`) y queda auditada, también encadenada.
const original = getDb().prepare("SELECT captured_at, type FROM punches WHERE id = ?").get(back.punch.id);
insertCorrection({ punchId: back.punch.id, reason: "Marcó tarde", requestedBy: "bv@test", approvedBy: "ivan@test", newTs: iso(days[0], "12:31") });
insertCorrection({ punchId: back.punch.id, reason: "Segundo ajuste", requestedBy: "bv@test", approvedBy: "ivan@test", newTs: iso(days[0], "12:32") });
const fixes = getDb().prepare("SELECT reason, patch FROM corrections WHERE punch_id = ? ORDER BY created_at, rowid").all(back.punch.id);
assert.equal(fixes.length, 2);
const first = JSON.parse(fixes[0].patch);
assert.equal(first.previous.ts, original.captured_at, "el valor original no se pierde");
assert.equal(first.previous.type, original.type);
assert.equal(JSON.parse(fixes[1].patch).previous.ts, iso(days[0], "12:31"));
assert.equal(getDb().prepare("SELECT captured_at FROM punches WHERE id = ?").get(back.punch.id).captured_at, iso(days[0], "12:32"));

// RF-16: bitácora con actor en las decisiones.
const decision = getDb().prepare("SELECT payload FROM events WHERE type = 'plan.decided' ORDER BY created_at DESC LIMIT 1").get();
assert.equal(JSON.parse(decision.payload).by, "ivan@test");
const hrEvent = JSON.parse(getDb().prepare("SELECT payload FROM events WHERE type = 'employee.hr_updated' LIMIT 1").get().payload);
assert.equal(hrEvent.by, "rrhh@test");
assert.equal(hrEvent.after.employeeTypeId, "et_tc");

// RF-06: el horario de apertura lo fija el regional y la cobertura lo usa.
forbidden(() => S.setSiteHours("site_baq_bv", "08:00", "20:00", gerenteBV));
assert.throws(() => S.setSiteHours("site_baq_bv", "08:00", "08:00", ivan), /iguales/);
S.setSiteHours("site_baq_bv", "08:00", "20:00", ivan);
const hoursView = S.getPlanView("site_baq_bv", WEEK, gerenteBV, { planId: plan.id });
assert.equal(hoursView.hoursConfirmed, true);
assert.ok(hoursView.coverage.every((g) => g.fromHm >= "08:00" && g.toHm <= "20:00"));

// Horario por día de la semana con vigencia (observaciones del 7-dic-2026).
{
  const week = (o, c, extra = {}) => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensHm: o, closesHm: c, closed: false, ...(extra[weekday] ?? {}) }));
  // L–V 06:00–22:00, sábado 08:00–23:00, domingo cerrado, desde el miércoles de la semana de prueba.
  const altoPrado = week("06:00", "22:00", { 6: { opensHm: "08:00", closesHm: "23:00" }, 7: { opensHm: null, closesHm: null, closed: true } });
  forbidden(() => S.setSiteWeekHours("site_baq_bv", days[2], altoPrado, gerenteBV));
  assert.throws(() => S.setSiteWeekHours("site_baq_bv", days[2], altoPrado.slice(0, 6), ivan), /7 días/);
  assert.throws(() => S.setSiteWeekHours("site_baq_bv", days[2], week("08:00", "08:00"), ivan), /iguales/);
  assert.throws(() => S.setSiteWeekHours("site_baq_bv", days[2], week("8:00", "20:00"), ivan), /HH:MM/);
  assert.throws(() => S.setSiteWeekHours("site_baq_bv", "15-11-2027", altoPrado, ivan), /AAAA-MM-DD/);
  S.setSiteWeekHours("site_baq_bv", days[2], altoPrado, ivan);
  const v = S.getPlanView("site_baq_bv", WEEK, gerenteBV, { planId: plan.id });
  // Lunes y martes, antes de la vigencia: siguen con el horario único (08:00–20:00).
  assert.deepEqual(v.days.slice(0, 2).map((d) => [d.opensHm, d.closesHm, d.effectiveFrom]), [["08:00", "20:00", null], ["08:00", "20:00", null]]);
  assert.deepEqual(v.days.slice(2).map((d) => (d.closed ? "cerrado" : `${d.opensHm}-${d.closesHm}`)), [
    "06:00-22:00", "06:00-22:00", "06:00-22:00", "08:00-23:00", "cerrado",
  ]);
  assert.ok(v.days.every((d) => d.confirmed));
  assert.equal(v.coverage.filter((g) => g.date === days[6]).length, 0, "domingo cerrado: no exige cobertura");
  const sat = v.coverage.filter((g) => g.date === days[5]);
  assert.ok(sat.every((g) => g.fromHm >= "08:00" && g.toHm <= "23:00"), "el sábado usa su propio horario");
  // Un horario posterior reemplaza desde su fecha; el de la misma fecha se reemplaza.
  S.setSiteWeekHours("site_baq_bv", days[5], week("09:00", "21:00"), hr);
  const v2 = S.getPlanView("site_baq_bv", WEEK, gerenteBV, { planId: plan.id });
  assert.equal(v2.days[4].opensHm, "06:00");
  assert.equal(v2.days[5].opensHm, "09:00");
  assert.equal(v2.days[6].closed, false);
  assert.equal(S.listSiteHours("site_baq_bv", ivan).schedules.length, 2);
  // Solo se borra un horario que todavía no rige; el registro queda en auditoría.
  S.deleteSiteWeekHours("site_baq_bv", days[5], ivan);
  assert.equal(S.listSiteHours("site_baq_bv", ivan).schedules.length, 1);
  assert.throws(() => S.deleteSiteWeekHours("site_baq_bv", "2020-01-06", ivan), /ya rige/);
  assert.ok(getDb().prepare("SELECT 1 FROM events WHERE type = 'site.week_hours_updated'").get());
  forbidden(() => S.listSiteHours("site_baq_bv", zonaGAM));
  const current = S.currentHoursBySite(ivan);
  assert.equal(current.site_baq_bv.upcoming, days[2], "el horario de la semana de prueba aún no rige hoy");
  assert.ok(!("site_r01" in current), "solo tiendas del alcance");
}

// RF-16: los eventos de decisión llevan sede y persona, para que un gerente con alcance limitado los vea en Auditoría.
for (const type of ["novelty.decided", "employee.hr_updated", "plan.decided", "mobility.authorized", "store_access.granted"]) {
  const payload = JSON.parse(getDb().prepare("SELECT payload FROM events WHERE type = ? ORDER BY rowid LIMIT 1").get(type).payload);
  assert.ok(payload.siteId, `${type} debe incluir siteId`);
  assert.ok(payload.by, `${type} debe incluir quién`);
}
// ── Tardanzas y almuerzo se miden contra el cronograma APROBADO, también en turnos que cruzan la medianoche.
{
  const { reportForDay } = await import("@/lib/db-ops");
  const W2 = "2027-11-29";
  const planAP = S.openPlan("site_baq_ap", W2, gerenteAP);
  S.savePlanCells(
    planAP.id,
    [
      { employeeId: "emp_ap_bk", date: "2027-11-29", kind: "turno", startHm: "17:30", endHm: "02:00", lunchMin: 45 },
      { employeeId: "emp_ap_bk", date: "2027-11-30", kind: "descanso" },
    ],
    gerenteAP,
  );
  S.submitPlan(planAP.id, gerenteAP);
  S.decidePlan(planAP.id, "aprobado", "OK", ivan);
  punch("emp_ap_bk", "site_baq_ap", "IN", "2027-11-29", "17:52");
  punch("emp_ap_bk", "site_baq_ap", "BREAK_START", "2027-11-29", "21:00");
  punch("emp_ap_bk", "site_baq_ap", "BREAK_END", "2027-11-29", "22:00");
  punch("emp_ap_bk", "site_baq_ap", "OUT", "2027-11-30", "02:05");

  const lunes = reportForDay({ day: "2027-11-29", siteId: "site_baq_ap", employeeId: "emp_ap_bk" }).rows[0];
  assert.equal(lunes.status, "late", "entró 22 min después de las 17:30 del cronograma (no de su horario fijo)");
  assert.equal(lunes.lateMin, 22);
  const martes = reportForDay({ day: "2027-11-30", siteId: "site_baq_ap", employeeId: "emp_ap_bk" }).rows;
  assert.equal(martes.length, 0, "día de descanso en el cronograma: no es ausencia");

  const semana = S.weeklyHours(hr, { weekStart: W2, employeeId: "emp_ap_bk" })[0];
  const d0 = semana.days[0].workday;
  assert.equal(d0.workedMin, 188 + 245, "la salida de las 02:05 cuenta en el turno del lunes");
  assert.equal(d0.lunchMin, 60);
  assert.equal(d0.lunchDiffMin, 15, "almuerzo de 60 min contra 45 programados");
  assert.equal(semana.days[1].workday, null, "el martes (descanso) no recibe la marca de madrugada");
  assert.equal(semana.days[0].lateMin, 22, "el detalle diario trae la tardanza contra el turno aprobado");
  assert.equal(semana.days[0].plannedStartHm, "17:30");

  // Corte de nómina del período: horas por categoría contra el turno aprobado (nocturna desde las 19:00, Ley 2466).
  const corte = S.payrollHours(hr, { from: "2027-11-29", to: "2027-12-05", employeeId: "emp_ap_bk" }).rows[0];
  // Marcas redondeadas a la media hora (regla de nómina, 4-dic-2026): 17:52 → 18:00 y 02:05 → 02:00.
  assert.equal(corte.hours.ord_dia, 1, "18:00–19:00");
  assert.equal(corte.hours.ord_noche, 6, "19:00–21:00 y 22:00–02:00");
  assert.equal(corte.hours.ext_dia + corte.hours.ext_noche, 0, "no pasó de su turno: sin extras");
  assert.equal(corte.workedHours, 7);
  const dia = corte.days.find((d) => d.date === "2027-11-29");
  assert.deepEqual(dia.marks, { in: "17:52", breakOut: "21:00", breakIn: "22:00", out: "02:05" }, "la salida de madrugada va al día del turno");
  assert.deepEqual(dia.rounded, { in: "18:00", breakOut: "21:00", breakIn: "22:00", out: "02:00" });
  assert.deepEqual([corte.lateDays, corte.lateMin, corte.lunchOverDays, corte.lunchOverMin], [1, 22, 1, 15]);
  assert.deepEqual(corte.absences, []);
  assert.deepEqual(corte.workedWithoutPlan, []);
  assert.throws(() => S.payrollHours(hr, { from: "2027-11-01", to: "2027-12-15" }), /31 días/);
  forbidden(() => S.payrollHours(actor("op", "operator", "site", "site_baq_ap"), { from: "2027-11-29", to: "2027-12-05" }));
  // Nómina solo para superadmin y RR. HH. (6-dic-2026): gerente de zona, gerente de tienda y auditor tampoco la consultan.
  for (const who of [actor("gz", "zone_manager", "zone", "zone_caribe"), actor("gt", "site_manager", "site", "site_baq_ap"), actor("aud", "auditor", "all", null)]) {
    forbidden(() => S.payrollHours(who, { from: "2027-11-29", to: "2027-12-05" }));
  }
}

console.log("stores.test.mjs ok");
