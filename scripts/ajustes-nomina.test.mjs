/**
 * Ajustes pedidos por nómina (reunión del 18-nov-2026), contra el código real sobre una base SQLite temporal:
 * fechas de la ficha, salario y correcciones solo para RR. HH., marcación manual y «Mis marcaciones».
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "reloj-ajustes-"));
const { addTemplates, createEmployee, getDb, getEmployee, listPunches, patchEmployee } = await import("@/lib/db");
const { insertManualPunch } = await import("@/lib/db-ops");
const { seedTiendas } = await import("../scripts/seed-tiendas.mjs");
const { can } = await import("@/lib/permissions");
const S = await import("@/lib/stores");
const P = await import("@/lib/portal");
const { signEmployeeToken, verifyEmployeeToken, verifyToken } = await import("@/lib/session");
seedTiendas(getDb(), { password: "prueba-no-productiva-1" });

const actor = (id, role, scopeType, scopeId) => ({ id, email: `${id}@test`, name: id, role, scopeType, scopeId });
const hr = actor("rrhh", "hr", "all", null);
const ivan = actor("ivan", "zone_manager", "zone", "zone_caribe");
const gerenteBV = actor("bv", "site_manager", "site", "site_baq_bv");
const gerenteAP = actor("ap", "site_manager", "site", "site_baq_ap");
const iso = (date, hm) => new Date(`${date}T${hm}:00-05:00`).toISOString();

let lastPin = null;
const persona = createEmployee({ name: "Laura Gómez Ruiz", code: "BV-201", siteId: "site_baq_bv", role: "Empleado General" });
S.updateEmployeeHr(persona.id, { documentId: "1043000201", employeeTypeId: "et_tc" }, hr);

test("salarios: nadie los ve; correcciones y exportación de nómina: solo RR. HH. y superadmin", () => {
  // RR. HH. no autorizó mostrar ni calcular salarios (7-dic-2026): Reloj envía horas y Siesa liquida.
  for (const role of ["superadmin", "hr", "zone_manager", "site_manager", "operator", "auditor"]) {
    assert.equal(can(role, "employee.salary_view"), false, role);
  }
  for (const role of ["zone_manager", "site_manager", "operator", "auditor"]) {
    assert.equal(can(role, "punch.correct"), false, role);
  }
  for (const role of ["hr", "superadmin"]) {
    assert.equal(can(role, "punch.correct"), true, role);
    assert.equal(can(role, "payroll.export"), true, role);
  }
  for (const role of ["zone_manager", "site_manager", "operator", "auditor"]) assert.equal(can(role, "payroll.export"), false, `${role} no exporta nómina`);
});

test("la ficha guarda fechas de ingreso, nacimiento y retiro, y las valida", () => {
  const after = S.updateEmployeeHr(persona.id, { hireDate: "2025-03-10", birthDate: "1999-07-04" }, hr);
  assert.equal(after.hireDate, "2025-03-10");
  assert.equal(after.birthDate, "1999-07-04");
  assert.equal(after.terminationDate, null);
  // Cambiar otro campo no borra las fechas.
  assert.equal(S.updateEmployeeHr(persona.id, { employmentStatus: "activo" }, hr).hireDate, "2025-03-10");
  assert.throws(() => S.updateEmployeeHr(persona.id, { hireDate: "2025-02-30" }, hr), /AAAA-MM-DD/);
  assert.throws(() => S.updateEmployeeHr(persona.id, { terminationDate: "2024-01-01" }, hr), /anterior a la de ingreso/);
  assert.throws(() => S.updateEmployeeHr(persona.id, { birthDate: "2999-01-01" }, hr), /futura/);
  assert.throws(() => S.updateEmployeeHr(persona.id, { hireDate: "2025-01-01" }, ivan), (e) => e.status === 403);
});

test("una cédula repetida dice en qué ficha está y qué hacer, aunque esa ficha esté inactiva", () => {
  const copia = createEmployee({ name: "Laura Gómez Ruiz", code: "BV-299", siteId: "site_baq_bv", role: "Empleado General" });
  patchEmployee(persona.id, { active: false });
  assert.throws(
    () => S.updateEmployeeHr(copia.id, { documentId: "1043000201" }, hr),
    (e) => e.status === 409 && /ficha de Laura Gómez Ruiz \(BV-201, .*inactiva\)/.test(e.message) && /borre la cédula de esa ficha/.test(e.message),
  );
  patchEmployee(persona.id, { active: true });
  patchEmployee(copia.id, { deleted: true });
});

test("la ficha guarda modalidad, centro de costo, género y contacto; los valida y los audita", () => {
  const after = S.updateEmployeeHr(
    persona.id,
    {
      modality: " Tiempo completo ",
      costCenter: "Restaurantes Caribe",
      gender: "f",
      phone: "300 123 4567",
      email: "Laura.Gomez@Correo.com",
      contactCity: "Barranquilla",
    },
    hr,
  );
  assert.equal(after.modality, "Tiempo completo");
  assert.equal(after.costCenter, "Restaurantes Caribe");
  assert.equal(after.gender, "Femenino");
  assert.equal(after.phone, "300 123 4567");
  assert.equal(after.email, "laura.gomez@correo.com");
  assert.equal(after.contactCity, "Barranquilla");
  assert.equal(getEmployee(persona.id).costCenter, "Restaurantes Caribe");
  // Cambiar otro dato no borra el contacto; enviar vacío sí lo borra.
  assert.equal(S.updateEmployeeHr(persona.id, { hireDate: "2025-03-10" }, hr).phone, "300 123 4567");
  assert.equal(S.updateEmployeeHr(persona.id, { contactCity: "" }, hr).contactCity, null);
  assert.throws(() => S.updateEmployeeHr(persona.id, { phone: "301 000 0000", email: "laura@" }, hr), /email no es válido/);
  assert.equal(getEmployee(persona.id).phone, "300 123 4567", "un error no deja la ficha a medio guardar");
  assert.throws(() => S.updateEmployeeHr(persona.id, { phone: "12" }, hr), /entre 7 y 15 dígitos/);
  assert.throws(() => S.updateEmployeeHr(persona.id, { gender: "X" }, hr), /género/);
  assert.throws(() => S.updateEmployeeHr(persona.id, { costCenter: "Z" }, gerenteBV), (e) => e.status === 403);
  const last = getDb().prepare("SELECT payload FROM events WHERE type = 'employee.hr_updated' ORDER BY rowid DESC LIMIT 1").get();
  assert.equal(JSON.parse(last.payload).before.contactCity, "Barranquilla");
});

test("nómina crea una marcación faltante: cuenta como marca válida y deja su motivo", () => {
  const ts = iso("2026-11-17", "08:00");
  const row = insertManualPunch({ employeeId: persona.id, siteId: persona.siteId, type: "IN", ts, reason: "Olvidó marcar", by: "rrhh@test" });
  const punch = listPunches({ employeeId: persona.id }).find((p) => p.id === row.punch_id);
  assert.equal(punch.capturedAt, ts);
  assert.equal(punch.decision, "matched");
  assert.equal(punch.terminalId, "manual");
  assert.equal(JSON.parse(row.patch).previous, null);
  assert.equal(row.reason, "Olvidó marcar");
});

test("quincena: 1–15 y 16–fin de mes, con la anterior y cambio de año", () => {
  assert.deepEqual(P.quincena("2026-11-18"), { from: "2026-11-16", to: "2026-11-30" });
  assert.deepEqual(P.quincena("2026-11-18", -1), { from: "2026-11-01", to: "2026-11-15" });
  assert.deepEqual(P.quincena("2026-02-20"), { from: "2026-02-16", to: "2026-02-28" });
  assert.deepEqual(P.quincena("2026-01-10", -1), { from: "2025-12-16", to: "2025-12-31" });
});

test("PIN de «Mis marcaciones»: lo entrega su gerente o RR. HH., no otra tienda; el login solo con documento y PIN", () => {
  assert.throws(() => P.issuePortalPin(persona.id, gerenteAP), (e) => e.status === 403 || e.status === 404);
  const { pin } = P.issuePortalPin(persona.id, gerenteBV);
  assert.match(pin, /^\d{6}$/);
  assert.equal(P.portalLogin("1043000201", pin), persona.id);
  assert.equal(P.portalLogin("1.043.000.201", pin), persona.id, "acepta puntos en el documento");
  assert.equal(P.portalLogin("1043000201", pin === "000000" ? "111111" : "000000"), null);
  assert.equal(P.portalLogin("999", pin), null);
  // Un PIN nuevo anula el anterior.
  const { pin: nuevo } = P.issuePortalPin(persona.id, hr);
  if (nuevo !== pin) assert.equal(P.portalLogin("1043000201", pin), null);
  assert.equal(P.portalLogin("1043000201", nuevo), persona.id);
  lastPin = nuevo;
  // Sin identificación no se puede entregar.
  const sinDoc = createEmployee({ name: "Sin Documento Aún", code: "BV-202", siteId: "site_baq_bv", role: "Empleado General" });
  assert.throws(() => P.issuePortalPin(sinDoc.id, hr), /identificación/);
});

test("el token del colaborador no abre la app y el de la app no abre «Mis marcaciones»", () => {
  const token = signEmployeeToken(persona.id);
  assert.equal(verifyToken(token), null);
  assert.deepEqual(verifyEmployeeToken(token), { employeeId: persona.id });
});

test("«Mis marcaciones» muestra solo sus días, sus marcas y sus horas, sin valores", () => {
  const ingest = (type, hm, n) =>
    S.ingestPunch({
      id: `01AJUSTE${String(n).padStart(18, "0")}`,
      employeeId: persona.id,
      siteId: persona.siteId,
      type,
      capturedAt: iso("2026-11-18", hm),
      terminalId: "T-test",
      matchScore: 0.3,
      decision: "matched",
      livenessHint: "pass",
    });
  ingest("IN", "08:00", 1);
  ingest("BREAK_START", "12:00", 2);
  ingest("BREAK_END", "12:30", 3);
  ingest("OUT", "16:30", 4);
  const view = P.ownView(persona.id, { from: "2026-11-16", to: "2026-11-30" });
  assert.equal(view.days.length, 15);
  assert.equal(view.days[0].date, "2026-11-16");
  const dia = view.days.find((d) => d.date === "2026-11-18");
  assert.deepEqual(dia.marks, { in: "08:00", lunchOut: "12:00", lunchIn: "12:30", out: "16:30" });
  assert.equal(dia.workedMin, 480);
  assert.equal(JSON.stringify(view).includes("salary"), false);
  assert.throws(() => P.ownView(persona.id, { from: "2026-11-01", to: "2026-12-31" }), /31 días/);
  // Retirado o dado de baja: ya no entra.
  assert.equal(P.portalLogin("1043000201", lastPin), persona.id);
  S.updateEmployeeHr(persona.id, { employmentStatus: "retirado" }, hr);
  assert.equal(P.portalLogin("1043000201", lastPin), null);
  assert.equal(getEmployee(persona.id).employmentStatus, "retirado");
});

test("con la malla aprobada, Reloj dice quién llegó tarde, quién temprano y quién a tiempo", () => {
  const ana = createEmployee({ name: "Ana Pérez Díaz", code: "BV-301", siteId: "site_baq_bv", role: "Empleado General" });
  S.updateEmployeeHr(ana.id, { documentId: "1043000301", employeeTypeId: "et_tc" }, hr);
  const week = "2027-11-22";
  const plan = S.openPlan("site_baq_bv", week, gerenteBV);
  const turno = (date, startHm, endHm) => ({ employeeId: ana.id, date, kind: "turno", startHm, endHm, lunchMin: 30 });
  S.savePlanCells(
    plan.id,
    [turno("2027-11-22", "09:00", "16:30"), turno("2027-11-23", "09:00", "16:30"), turno("2027-11-24", "16:30", "00:00")],
    gerenteBV,
  );
  S.submitPlan(plan.id, gerenteBV);
  S.decidePlan(plan.id, "aprobado", null, ivan);
  let n = 0;
  const marca = (date, hm, type = "IN") =>
    S.ingestPunch({
      id: `01LLEGADA${String(++n).padStart(17, "0")}`,
      employeeId: ana.id,
      siteId: ana.siteId,
      type,
      capturedAt: iso(date, hm),
      terminalId: "T-test",
      matchScore: 0.3,
      decision: "matched",
      livenessHint: "pass",
    });
  marca("2027-11-22", "09:25"); // 25 min tarde
  marca("2027-11-23", "08:35"); // 25 min antes
  marca("2027-11-24", "16:35"); // dentro de la gracia
  const [row] = S.weeklyHours(hr, { weekStart: week, employeeId: ana.id });
  const day = (d) => row.days.find((x) => x.date === d);
  assert.deepEqual([day("2027-11-22").lateMin, day("2027-11-22").earlyMin], [25, 0]);
  assert.deepEqual([day("2027-11-23").lateMin, day("2027-11-23").earlyMin], [0, 25]);
  assert.deepEqual([day("2027-11-24").lateMin, day("2027-11-24").earlyMin], [0, 0]);
  const [nomina] = S.payrollHours(hr, { from: "2027-11-22", to: "2027-11-28", employeeId: ana.id }).rows;
  assert.deepEqual([nomina.lateDays, nomina.lateMin, nomina.earlyDays, nomina.earlyMin], [1, 25, 1, 25]);
});

test("semana cerrada y retroactivos: solo RR. HH.; la falta de cobertura no bloquea y avisa a RR. HH.", () => {
  // Días que ya pasaron: el gerente no los cambia; RR. HH. sí.
  const pasada = S.openPlan("site_baq_bv", "2026-11-09", hr);
  const persona2 = createEmployee({ name: "Carlos Ruiz Mora", code: "BV-401", siteId: "site_baq_bv", role: "Empleado General" });
  S.updateEmployeeHr(persona2.id, { documentId: "1043000401", employeeTypeId: "et_tc" }, hr);
  const celda = { employeeId: persona2.id, date: "2026-11-10", kind: "turno", startHm: "09:00", endHm: "16:30", lunchMin: 30 };
  assert.throws(() => S.savePlanCells(pasada.id, [celda], gerenteBV), /retroactivo/);
  S.savePlanCells(pasada.id, [celda], hr);

  // Semana futura sin responsable: se envía y aprueba igual, y queda alerta solo para alcance total (RR. HH.).
  const week = "2027-03-01";
  const plan = S.openPlan("site_baq_bv", week, gerenteBV);
  S.savePlanCells(plan.id, [{ employeeId: persona2.id, date: "2027-03-01", kind: "turno", startHm: "09:00", endHm: "16:30", lunchMin: 30 }], gerenteBV);
  S.submitPlan(plan.id, gerenteBV);
  S.decidePlan(plan.id, "aprobado", null, ivan);
  const alertas = getDb().prepare("SELECT * FROM alerts WHERE type = 'plan.coverage_gap'").all();
  assert.ok(alertas.length >= 2, "una al enviar y otra al aprobar");
  assert.ok(alertas.every((a) => a.site_id === null && /RR\. HH\./.test(a.message)));

  // Aprobada = cerrada: ni el gerente ni el regional abren versión; RR. HH. corrige, envía y aprueba.
  assert.throws(() => S.openPlan("site_baq_bv", week, gerenteBV, "cambio"), (e) => e.status === 403);
  assert.throws(() => S.openPlan("site_baq_bv", week, ivan, "cambio"), (e) => e.status === 403);
  const v2 = S.openPlan("site_baq_bv", week, hr, "Corrección de RR. HH.");
  assert.throws(() => S.savePlanCells(v2.id, [{ employeeId: persona2.id, date: "2027-03-02", kind: "descanso" }], ivan), (e) => e.status === 403);
  S.savePlanCells(v2.id, [{ employeeId: persona2.id, date: "2027-03-02", kind: "descanso" }], hr);
  S.submitPlan(v2.id, hr);
  assert.throws(() => S.decidePlan(v2.id, "aprobado", null, ivan), (e) => e.status === 403);
  assert.equal(S.decidePlan(v2.id, "aprobado", null, hr).approved.id, v2.id);
});

test("RR. HH. autoriza tiendas en todo el país y la tablet solo carga a quien puede marcar ahí", () => {
  const visitante = createEmployee({ name: "Paula Gómez Rey", code: "BV-501", siteId: "site_baq_bv", role: "Empleado General" });
  S.updateEmployeeHr(visitante.id, { documentId: "1043000501", employeeTypeId: "et_tc" }, hr);
  const otraZona = getDb().prepare("SELECT id FROM sites WHERE zone_id IS NOT (SELECT zone_id FROM sites WHERE id = 'site_baq_bv') LIMIT 1").get();
  assert.ok(otraZona, "la semilla trae una tienda de otra zona");
  assert.ok(!S.kioskGallery(otraZona.id).employees.some((e) => e.id === visitante.id));
  S.setStoreAccess({ employeeId: visitante.id, siteId: otraZona.id, enabled: true }, hr);
  assert.ok(S.kioskGallery(otraZona.id).employees.some((e) => e.id === visitante.id), "autorizada por RR. HH., aparece");
  assert.ok(!S.kioskGallery("site_baq_ap").employees.some((e) => e.id === visitante.id), "en otra tienda de su misma zona, no");
  assert.ok(S.kioskGallery("site_baq_bv").employees.some((e) => e.id === visitante.id), "en su tienda base, sí");
});

test("el kiosco se entera solo: la huella de la galería cambia al enrolar y al autorizar", () => {
  const antes = S.kioskGalleryVersion("site_baq_bv");
  assert.equal(S.kioskGallery("site_baq_bv").version, antes, "galería y latido dan la misma huella");
  const nueva = createEmployee({ name: "Sara Mejía Díaz", code: "BV-601", siteId: "site_baq_bv", role: "Empleado General" });
  const conPersona = S.kioskGalleryVersion("site_baq_bv");
  assert.notEqual(conPersona, antes, "una persona nueva cambia la huella");
  addTemplates(nueva.id, [Array.from({ length: 128 }, (_, i) => i / 128)]);
  const enrolada = S.kioskGalleryVersion("site_baq_bv");
  assert.notEqual(enrolada, conPersona, "enrolar su rostro cambia la huella");
  assert.equal(S.kioskGalleryVersion("site_baq_bv"), enrolada, "sin cambios, la huella es estable");
  const otra = S.kioskGalleryVersion("site_baq_ap");
  S.setStoreAccess({ employeeId: nueva.id, siteId: "site_baq_ap", enabled: true }, hr);
  assert.notEqual(S.kioskGalleryVersion("site_baq_ap"), otra, "autorizarla en otra tienda cambia la huella de esa tienda");
});

test("dar de baja y restaurar quedan en la auditoría", () => {
  const p = createEmployee({ name: "Baja Prueba Uno", code: "BV-701", siteId: "site_baq_bv", role: "Empleado General" });
  patchEmployee(p.id, { deleted: true }, "rrhh@test");
  patchEmployee(p.id, { deleted: false, active: true }, "rrhh@test");
  const tipos = getDb().prepare("SELECT type FROM events WHERE payload LIKE ?").all(`%${p.id}%`).map((r) => r.type);
  assert.ok(tipos.includes("employee.deleted") && tipos.includes("employee.restored"), tipos.join(","));
  assert.equal(getEmployee(p.id).deleted, false);
});

test("29-nov: después de la salida no hay almuerzo; una nueva entrada fuera de turno queda pendiente de gerente o RR. HH.", () => {
  const p = createEmployee({ name: "Turno Prueba Dos", code: "BV-801", siteId: "site_baq_bv", role: "Empleado General" });
  S.updateEmployeeHr(p.id, { documentId: "1043000801", employeeTypeId: "et_tc" }, hr);
  const week = "2027-04-05";
  const plan = S.openPlan("site_baq_bv", week, gerenteBV);
  S.savePlanCells(plan.id, [{ employeeId: p.id, date: "2027-04-05", kind: "turno", startHm: "08:00", endHm: "16:00", lunchMin: 30 }], gerenteBV);
  S.submitPlan(plan.id, gerenteBV);
  S.decidePlan(plan.id, "aprobado", null, ivan);
  let n = 0;
  const marca = (type, hm, enforce = true) =>
    S.ingestPunch({
      id: `01SECUENCIA${String(++n).padStart(15, "0")}`,
      employeeId: p.id,
      siteId: p.siteId,
      type,
      capturedAt: iso("2027-04-05", hm),
      terminalId: "T-test",
      matchScore: 0.3,
      decision: "matched",
      livenessHint: "pass",
      enforceSequence: enforce,
    });
  marca("IN", "08:00");
  marca("OUT", "12:00");
  assert.throws(() => marca("BREAK_END", "12:05"), (e) => e.status === 409 && /Ya registraste tu salida/.test(e.message));
  assert.throws(() => marca("OUT", "12:10"), (e) => e.status === 409);
  // Dentro del turno (08:00–16:00): se registra sin novedad.
  assert.equal(marca("IN", "13:00").exception, null);
  marca("OUT", "15:00");
  // Fuera del turno: se registra y queda pendiente.
  const fuera = marca("IN", "18:00");
  assert.equal(fuera.created, true);
  assert.equal(fuera.exception.type, "entrada_fuera_de_turno");
  assert.equal(fuera.exception.status, "pendiente");
  // La aprueba el gerente de la tienda (o RR. HH.), no solo el gerente de zona.
  assert.equal(S.decideNovelty(fuera.exception.id, "aprobada", null, gerenteBV).status, "aprobada");
  // Sin internet (sincronización) no se rechaza nada: se guarda para no perder la marca.
  assert.equal(marca("BREAK_START", "18:30", false).created, true);
});

test("29-nov: una malla enviada se puede retirar a borrador para corregirla", () => {
  const plan = S.openPlan("site_baq_bv", "2027-05-03", gerenteBV);
  const q = createEmployee({ name: "Retiro Prueba Tres", code: "BV-802", siteId: "site_baq_bv", role: "Empleado General" });
  S.updateEmployeeHr(q.id, { documentId: "1043000802", employeeTypeId: "et_tc" }, hr);
  S.savePlanCells(plan.id, [{ employeeId: q.id, date: "2027-05-03", kind: "descanso" }], gerenteBV);
  S.submitPlan(plan.id, gerenteBV);
  assert.throws(() => S.savePlanCells(plan.id, [{ employeeId: q.id, date: "2027-05-04", kind: "descanso" }], gerenteBV), /nueva versión|enviado/);
  const back = S.withdrawPlan(plan.id, gerenteBV);
  assert.equal(back.plan.status, "borrador");
  S.savePlanCells(plan.id, [{ employeeId: q.id, date: "2027-05-04", kind: "descanso" }], gerenteBV);
  assert.throws(() => S.withdrawPlan(plan.id, gerenteBV), /Solo se retira una malla enviada/);
});
