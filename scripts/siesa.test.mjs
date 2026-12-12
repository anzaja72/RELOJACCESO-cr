/**
 * Reglas de nómina del correo de Burger King (4-dic-2026): redondeo de marcas, recargos por concepto Siesa
 * y archivo plano. Los casos son filas reales del correo (noviembre de 2026), recalculadas con las reglas de Reloj.
 * 2-nov-2026 y 16-nov-2026 son festivos (Todos los Santos y la Independencia de Cartagena, trasladados al lunes).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { periodHours, roundMarkIso } = await import("../src/lib/payroll.ts");
const { siesaCsv, siesaLines, siesaNumber, quincenaEnd, SIESA_NOVELTIES } = await import("../src/lib/siesa.ts");

const B = "-05:00";
const p = (type, date, hm) => ({ id: `${type}${date}${hm}`, type, capturedAt: `${date}T${hm}:00${B}`, decision: "matched", employeeId: "e1", siteId: "s1" });
const hm = (iso) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "America/Bogota", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** Horas por categoría de un caso, sin malla aprobada salvo que se indique. */
const calc = (punches, scheduleFor = () => null) => periodHours({ punches, scheduleFor, months: ["2026-11"], extraHolidays: [] });
const only = (hours) => Object.fromEntries(Object.entries(hours).filter(([, v]) => v > 0));

test("redondeo de marcas: la tabla de ejemplos del correo, a la entrada y a la salida", () => {
  const tabla = [
    ["06:05", "06:00", "22:05", "22:00"],
    ["06:14", "06:00", "22:14", "22:00"],
    ["06:15", "06:00", "22:15", "22:00"],
    ["06:16", "06:00", "22:16", "22:00"],
    ["06:20", "06:30", "22:20", "22:30"],
    ["06:30", "06:30", "22:30", "22:30"],
    ["06:31", "06:30", "22:31", "22:30"],
    ["06:44", "06:30", "22:44", "22:30"],
    ["06:49", "06:30", "22:49", "22:30"],
    ["06:50", "07:00", "22:50", "23:00"],
    ["06:55", "07:00", "22:59", "23:00"],
  ];
  for (const [entra, entraR, sale, saleR] of tabla) {
    assert.equal(hm(roundMarkIso(`2026-11-03T${entra}:00${B}`)), entraR, `entrada ${entra}`);
    assert.equal(hm(roundMarkIso(`2026-11-03T${sale}:00${B}`)), saleR, `salida ${sale}`);
  }
  assert.equal(hm(roundMarkIso(`2026-11-03T06:07:00${B}`)), "06:00", "ejemplo de la regla");
  assert.equal(hm(roundMarkIso(`2026-11-03T06:23:00${B}`)), "06:30", "ejemplo de la regla");
  assert.equal(hm(roundMarkIso(`2026-11-03T23:52:00${B}`)), "00:00", "pasa a la medianoche");
  assert.equal(roundMarkIso(`2026-11-03T23:52:00${B}`).slice(0, 10), "2026-11-04");
});

test("domingo 1-nov 17:17–23:22 con descanso 17:56–18:29 (redondeado 17:00–23:30, descanso 18:00–18:30): 006 = 1,5 y 007 = 4,5", () => {
  const r = calc([p("IN", "2026-11-01", "17:17"), p("BREAK_START", "2026-11-01", "17:56"), p("BREAK_END", "2026-11-01", "18:29"), p("OUT", "2026-11-01", "23:22")]);
  assert.deepEqual(only(r.hours), { ord_dom_dia: 1.5, ord_dom_noche: 4.5 });
});

test("festivo lunes 2-nov 10:55–15:54 con descanso: va a 008 (festivo), no a 006 (dominical)", () => {
  const r = calc([p("IN", "2026-11-02", "10:55"), p("BREAK_START", "2026-11-02", "15:03"), p("BREAK_END", "2026-11-02", "15:28"), p("OUT", "2026-11-02", "15:54")]);
  assert.deepEqual(only(r.hours), { ord_fest_dia: 4.5 });
});

test("domingo 15-nov 23:06 → festivo 16-nov 06:25: 007, 009 y 008 en el día que corresponde a cada hora", () => {
  const r = calc([p("IN", "2026-11-15", "23:06"), p("BREAK_START", "2026-11-16", "04:12"), p("BREAK_END", "2026-11-16", "04:43"), p("OUT", "2026-11-16", "06:25")]);
  assert.deepEqual(only(r.hours), { ord_dom_noche: 1, ord_fest_noche: 5.5, ord_fest_dia: 0.5 });
  assert.deepEqual(Object.keys(r.hoursByDay), ["2026-11-15"], "el turno cuenta en el día en que empezó");
});

test("viernes 13-nov 23:02 → 07:06 con descanso 05:27–06:06: el descanso que pasa de las 6:00 no se resta de la noche", () => {
  const r = calc([p("IN", "2026-11-13", "23:02"), p("BREAK_START", "2026-11-14", "05:27"), p("BREAK_END", "2026-11-14", "06:06"), p("OUT", "2026-11-14", "07:06")]);
  assert.deepEqual(only(r.hours), { ord_noche: 6.5, ord_dia: 1 });
});

test("sábado 14-nov 23:12 → domingo 07:05 con salida a descanso 04:37 sin regreso: se asumen 30 min y no se pierde lo demás", () => {
  const r = calc([p("IN", "2026-11-14", "23:12"), p("BREAK_START", "2026-11-15", "04:37"), p("OUT", "2026-11-15", "07:05")]);
  assert.deepEqual(only(r.hours), { ord_noche: 1, ord_dom_noche: 5.5, ord_dom_dia: 1 });
  assert.ok(r.built.assumedBreakDays.has("2026-11-14"));
});

test("6-nov 15:11–23:09 sin marcas de descanso y almuerzo programado de 30 min: se descuenta del tramo diurno, el recargo nocturno queda completo", () => {
  const turno = (d) => (d === "2026-11-06" ? { startMin: 15 * 60, endMin: 23 * 60, breakMin: 30 } : null);
  const r = calc([p("IN", "2026-11-06", "15:11"), p("OUT", "2026-11-06", "23:09")], turno);
  assert.deepEqual(only(r.hours), { ord_dia: 3.5, ord_noche: 4 });
});

test("3-nov 05:52–17:36 con turno de 06:00 a 14:00 (30 min de almuerzo): 3,5 h extra diurnas y sin recargo nocturno (05:52 se redondea a 06:00)", () => {
  const turno = (d) => (d === "2026-11-03" ? { startMin: 6 * 60, endMin: 14 * 60, breakMin: 30 } : null);
  const r = calc([p("IN", "2026-11-03", "05:52"), p("OUT", "2026-11-03", "17:36")], turno);
  assert.deepEqual(only(r.hours), { ord_dia: 7.5, ext_dia: 3.5 });
});

test("dos entradas el mismo día (13-nov 07:31–10:19 y 12:52–21:31; redondeado 07:30–10:00 y 13:00–21:30): un solo día de 10,5 h, sin descuento de descanso de más", () => {
  const r = calc([
    p("IN", "2026-11-13", "07:31"),
    p("OUT", "2026-11-13", "10:19"),
    p("IN", "2026-11-13", "12:52"),
    p("BREAK_START", "2026-11-13", "15:40"),
    p("BREAK_END", "2026-11-13", "16:13"),
    p("OUT", "2026-11-13", "21:31"),
  ]);
  assert.deepEqual(only(r.hours), { ord_dia: 8, ord_noche: 2.5 });
  assert.equal(r.minutesByDay["2026-11-13"], 10.5 * 60);
});

test("sin malla aprobada todo es ordinario (con recargos); salida sin entrada no suma; entrada sin salida no inventa horas", () => {
  assert.deepEqual(only(calc([p("IN", "2026-11-10", "05:56"), p("OUT", "2026-11-10", "16:10")]).hours), { ord_dia: 10 });
  assert.deepEqual(only(calc([p("OUT", "2026-11-04", "16:53")]).hours), {});
  assert.deepEqual(only(calc([p("IN", "2026-11-11", "09:34")]).hours), {});
});

test("archivo Siesa: concepto por fila, extras dominicales como extra + recargo, contrato y fecha de fin de quincena", () => {
  assert.equal(quincenaEnd("2026-11-30"), "2026-11-30");
  assert.equal(quincenaEnd("2026-11-16"), "2026-11-30");
  assert.equal(quincenaEnd("2026-11-03"), "2026-11-15");
  assert.equal(quincenaEnd("2026-02-20"), "2026-02-28");
  const zero = { ord_dia: 0, ord_noche: 0, ord_dom_dia: 0, ord_dom_noche: 0, ord_fest_dia: 0, ord_fest_noche: 0, ext_dia: 0, ext_noche: 0, ext_dom_dia: 0, ext_dom_noche: 0, ext_fest_dia: 0, ext_fest_noche: 0 };
  const { lines, withoutId, invalidId } = siesaLines(
    [
      { documentId: "1.134.525", hours: { ...zero, ord_dia: 60, ord_noche: 13.5, ord_dom_noche: 4.5, ord_fest_dia: 0.5, ord_fest_noche: 7.5 } },
      { documentId: "1423566", contractNumber: "2", hours: { ...zero, ord_noche: 0.5, ext_dom_dia: 2 }, noveltyDays: { vacaciones: 3 } },
      { documentId: null, hours: { ...zero, ord_noche: 1 } },
      // Dos identificaciones con letras y el mismo número: antes se recortaban a «123» y se fusionaban.
      { name: "Demo A", documentId: "AP-123", hours: { ...zero, ord_noche: 2 } },
      { name: "Demo B", documentId: "BV-123", hours: { ...zero, ord_noche: 3 } },
      { name: "Sin horas", documentId: "X9", hours: { ...zero } },
    ],
    { fecha: "2026-11-30", includeNovelties: true },
  );
  assert.deepEqual(
    lines.map((l) => [l.cedula, l.concepto, l.valor, l.contrato]),
    [
      ["1134525", "005", 13.5, "1"],
      ["1134525", "007", 4.5, "1"],
      ["1134525", "008", 0.5, "1"],
      ["1134525", "009", 7.5, "1"],
      ["1423566", "005", 0.5, "2"],
      ["1423566", "006", 2, "2"],
      ["1423566", "010", 2, "2"],
      ["1423566", SIESA_NOVELTIES.vacaciones.concept, 3, "2"],
    ],
  );
  assert.equal(withoutId.length, 1, "quien no tiene cédula no va al archivo: se informa aparte");
  assert.deepEqual(invalidId.map((r) => r.name), ["Demo A", "Demo B"], "identificación con letras: no se recorta, se informa aparte");
  assert.ok(!lines.some((l) => l.cedula === "123"), "nunca se fusionan dos personas en una cédula recortada");
  const csv = siesaCsv(lines).split("\r\n");
  assert.equal(csv[0], "Cedula;Valor;Fecha;Concepto;Contrato");
  assert.equal(csv[1], "1134525;13,5;30/11/2026;005;1");
  assert.equal(siesaNumber(38), "38,0");
  assert.equal(siesaNumber(0.75), "0,75");
});
