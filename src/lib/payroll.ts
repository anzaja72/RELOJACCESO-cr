// Cálculo de horas trabajadas y valores: ordinarias vs extra (diurna/nocturna/festiva).
import type { Punch } from "./types";
import { COUNTRY_CODE, dayBoundsFor, dayBoundsUtc, OFFSET_MIN, offsetMinAt, regionFor, TIMEZONE, UTC_OFFSET } from "./config.ts";
import { BUCKETS, hoursToPay, legalDefaultsFor, type Bucket } from "./payroll-co.ts";

export type DaySchedule = { startMin: number; endMin: number; breakMin: number };

export type PayCfg = {
  holidays: string[];
  nightStartMin: number;
  nightEndMin: number;
  multDay: number;
  multNight: number;
  multHoliday: number;
};

export type MonthPayroll = {
  workedHours: number;
  ordinaryHours: number;
  extraDayHours: number;
  extraNightHours: number;
  extraHolidayHours: number;
  surchargeHours: number;
  hourlyRate: number;
  /** Sueldo base del contrato: solo referencia, no es parte de `totalValue`. */
  ordinaryValue: number;
  surchargeValue: number;
  extraDayValue: number;
  extraNightValue: number;
  extraHolidayValue: number;
  absenceDays: number;
  absenceDiscount: number;
  /** Recargos y extras menos el descuento por ausencias injustificadas. */
  totalValue: number;
  weeklyHours: Record<string, number>;
  byCategory: { hours: Record<string, number>; values: Record<string, number> };
};

export function hmToMin(hm: string) {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}

function localSec(iso: string, timeZone = TIMEZONE): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
    .format(new Date(iso))
    .split(":")
    .map(Number);
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function localDayOf(iso: string, timeZone = TIMEZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(iso));
}

/** Reloj y desfase de la tienda. Sin país, coinciden con el ambiente. */
function clockFor(countryCode?: string | null, timeZone?: string | null) {
  const region = regionFor(countryCode);
  const tz = timeZone || region.timezone;
  const offsetMin = tz === TIMEZONE ? OFFSET_MIN : tz === region.timezone ? region.offsetMin : offsetMinAt(tz);
  const foreign = (countryCode === "CO" || countryCode === "CR") && countryCode !== COUNTRY_CODE;
  return { timeZone: tz, offsetMin, countryCode: region.code, foreign, legal: legalDefaultsFor(countryCode) };
}

function weekKey(day: string): string {
  const d = new Date(`${day}T12:00:00${UTC_OFFSET}`);
  const dow = (d.getDay() + 6) % 7; // lunes = 0
  d.setDate(d.getDate() - dow);
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(d);
}

/**
 * Redondeo de las marcas para nómina (pedido de nómina de Burger King, 4-dic-2026), igual a la entrada y a la salida:
 * minutos 0–19 → hora en punto (6:07 → 6:00); 20–49 → y media (6:23 → 6:30); 50–59 → hora siguiente (6:50 → 7:00).
 * El correo dice «0-20» en la regla pero su tabla de ejemplos redondea 6:20 → 6:30; se sigue la tabla (por confirmar).
 * Ni Colombia ni Costa Rica tienen horario de verano: el desfase es fijo (ver config.ts).
 */
export const ROUND_HALF_FROM_MIN = 20;
export const ROUND_UP_FROM_MIN = 50;

export function roundMarkIso(iso: string, offsetMin = OFFSET_MIN): string {
  const offsetMs = offsetMin * 60_000;
  const local = Date.parse(iso) + offsetMs;
  const hourStart = Math.floor(local / 3600_000) * 3600_000;
  const minute = Math.floor((local - hourStart) / 60_000);
  const add = minute < ROUND_HALF_FROM_MIN ? 0 : minute < ROUND_UP_FROM_MIN ? 30 : 60;
  return new Date(hourStart + add * 60_000 - offsetMs).toISOString();
}

/** Las mismas marcas con la hora redondeada (la marca original no cambia en la base). */
export function roundPunches<T extends { capturedAt: string }>(punches: T[], offsetMin = OFFSET_MIN): T[] {
  return punches.map((p) => ({ ...p, capturedAt: roundMarkIso(p.capturedAt, offsetMin) }));
}

export type ShiftBuild = {
  /** Tramos trabajados; `day` es el día en que empezó la jornada (el regreso de un descanso de madrugada sigue en ese día). */
  intervals: Array<{ from: string; to: string | null; day?: string }>;
  /** Días (en que empezó el turno) con alguna marca de descanso. */
  breakDays: Set<string>;
  /** Días con salida a descanso sin regreso: se asumió el descanso programado (o 30 min). */
  assumedBreakDays: Set<string>;
  /** Días con una salida sin entrada previa: esas horas no se pueden contar. */
  missingInDays: Set<string>;
};

/** Tramo continuo más largo que se acepta entre una entrada y su salida (igual que en `labor.ts`). */
const MAX_SHIFT_MS = 16 * 3600_000;

/**
 * Agrupa las marcas en tramos trabajados [entrada..salida], sin los descansos. Un turno nocturno cruza medianoche.
 * Salida a descanso sin regreso y luego salida: se asume que volvió después del descanso programado
 * (`assumedBreakMin`, 30 min si no hay), en vez de perder todo lo trabajado después del descanso.
 * Entrada sin salida (la siguiente marca es otra entrada) o tramo de más de 16 h: queda abierto y
 * `cappedIntervals` lo corta al fin de la jornada programada. Antes se contaba hasta la siguiente
 * entrada, que suele ser al día siguiente, e inflaba las horas extra.
 */
export function buildShifts(punches: Punch[], opts: { assumedBreakMin?: (day: string) => number; timeZone?: string } = {}): ShiftBuild {
  const tz = opts.timeZone || TIMEZONE;
  const sorted = [...punches]
    .filter((p) => p.decision === "matched" || p.decision === "queued")
    .filter((p) => p.type === "IN" || p.type === "OUT" || p.type === "BREAK_START" || p.type === "BREAK_END")
    .map((p) => ({ ...p, capturedAt: new Date(p.capturedAt).toISOString() }))
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
  const out: ShiftBuild = { intervals: [], breakDays: new Set(), assumedBreakDays: new Set(), missingInDays: new Set() };
  let start: string | null = null;
  let shiftDay: string | null = null;
  let breakStart: string | null = null;
  for (const p of sorted) {
    if (p.type === "IN") {
      if (start) out.intervals.push({ from: start, to: null, day: shiftDay ?? undefined });
      start = p.capturedAt;
      shiftDay = localDayOf(p.capturedAt, tz);
      breakStart = null;
    } else if (p.type === "BREAK_START" && start && !breakStart) {
      out.intervals.push({ from: start, to: p.capturedAt, day: shiftDay ?? undefined });
      if (shiftDay) out.breakDays.add(shiftDay);
      start = null;
      breakStart = p.capturedAt;
    } else if (p.type === "BREAK_END" && breakStart) {
      start = p.capturedAt;
      breakStart = null;
    } else if (p.type === "OUT") {
      if (start && Date.parse(p.capturedAt) - Date.parse(start) > MAX_SHIFT_MS) {
        // Salida de otro día: la entrada quedó sin salida y esta salida no tiene entrada.
        out.intervals.push({ from: start, to: null, day: shiftDay ?? undefined });
        out.missingInDays.add(localDayOf(p.capturedAt, tz));
      } else if (start) {
        out.intervals.push({ from: start, to: p.capturedAt, day: shiftDay ?? undefined });
      } else if (breakStart && shiftDay) {
        const minutes = opts.assumedBreakMin?.(shiftDay) || 30;
        const resume = new Date(Date.parse(breakStart) + minutes * 60_000).toISOString();
        if (resume < p.capturedAt) out.intervals.push({ from: resume, to: p.capturedAt, day: shiftDay });
        out.assumedBreakDays.add(shiftDay);
      } else {
        out.missingInDays.add(localDayOf(p.capturedAt, tz));
      }
      start = null;
      breakStart = null;
      shiftDay = null;
    }
  }
  if (start) out.intervals.push({ from: start, to: null, day: shiftDay ?? undefined });
  return out;
}

/** Tramos trabajados (compatibilidad): ver `buildShifts`. */
export function workedIntervals(punches: Punch[]): Array<{ from: string; to: string | null }> {
  return buildShifts(punches).intervals;
}

/**
 * Cierra intervalos abiertos (sin salida): hasta el fin de la jornada programada. Sin jornada programada no se
 * inventa la salida: el tramo no suma horas (antes se contaba hasta la medianoche) y queda como «falta salida».
 */
export function cappedIntervals(
  intervals: Array<{ from: string; to: string | null; day?: string }>,
  scheduleFor: (day: string) => DaySchedule | null,
  timeZone = TIMEZONE,
): Array<{ from: string; to: string; day?: string }> {
  return intervals.map((iv) => {
    if (iv.to) return { from: iv.from, to: iv.to, day: iv.day };
    const day = iv.day ?? localDayOf(iv.from, timeZone);
    const sched = scheduleFor(day);
    const { from: dayStart } = dayBoundsFor(day, timeZone);
    if (!sched) return { from: iv.from, to: iv.from, day };
    let capMs = new Date(dayStart).getTime() + sched.endMin * 60_000;
    // Turno nocturno (end antes que start): el corte es al día siguiente.
    if (sched.endMin < sched.startMin && localSec(iv.from, timeZone) >= sched.startMin * 60) {
      capMs += 86_400_000;
    }
    const cap = new Date(capMs).toISOString();
    return { from: iv.from, to: cap > iv.from ? cap : iv.from, day };
  });
}

/** Minutos trabajados en un día local + segundo local del fin de la jornada (para segmentar extras). */
export function dayTotals(
  day: string,
  intervals: Array<{ from: string; to: string }>,
): { workedMin: number; endSec: number } {
  const { from: dayStart, to: dayEnd } = dayBoundsUtc(day);
  let workedSec = 0;
  let endSec = 0;
  for (const iv of intervals) {
    const a = iv.from > dayStart ? iv.from : dayStart;
    const b = iv.to < dayEnd ? iv.to : dayEnd;
    if (b <= a) continue;
    workedSec += localSec(b) - localSec(a);
    const e = localSec(b);
    if (e > endSec) endSec = e;
  }
  // ponytail: redondeo a segundo completo (≈0.017 min por tramo que toca el borde del día).
  return { workedMin: workedSec / 60, endSec };
}

function overlap(a: number, b: number, s: number, e: number): number {
  return Math.max(0, Math.min(b, e) - Math.max(a, s));
}

/** Minutos dentro de la ventana nocturna [ns, ne) (puede cruzar medianoche) para el tramo [a,b] en minutos locales. */
function nightMinutes(a: number, b: number, ns: number, ne: number): number {
  if (ns < ne) return overlap(a, b, ns, ne);
  return overlap(a, b, ns, 1440) + overlap(a, b, 0, ne);
}

export function daysOfMonth(month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}

function prevDay(day: string): string {
  const d = new Date(`${day}T12:00:00${UTC_OFFSET}`);
  d.setDate(d.getDate() - 1);
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(d);
}

/** Minutos planificados de un día: jornada propia + segunda parte (madrugada) de un turno nocturno iniciado ayer. */
function plannedMinFor(day: string, scheduleFor: (d: string) => DaySchedule | null): number {
  const sched = scheduleFor(day);
  let planned = 0;
  if (sched) {
    planned +=
      sched.endMin > sched.startMin
        ? Math.max(0, sched.endMin - sched.startMin - sched.breakMin)
        : Math.max(0, 1440 - sched.startMin - sched.breakMin);
  }
  const prev = scheduleFor(prevDay(day));
  if (prev && prev.endMin < prev.startMin) planned += prev.endMin;
  return planned;
}

/**
 * Duración pagada de la jornada que empieza en `day` (un turno nocturno se cuenta completo ese día).
 * Sin turno aprobado no hay con qué comparar: todo lo trabajado cuenta como ordinario (con sus recargos) y el día
 * se informa «sin malla aprobada». Antes contaba todo como extra, lo que inflaba las horas extra.
 */
export const NO_PLAN_ORDINARY_MIN = 24 * 60;
function shiftMinFor(day: string, scheduleFor: (d: string) => DaySchedule | null): number {
  const sched = scheduleFor(day);
  if (!sched) return NO_PLAN_ORDINARY_MIN;
  const span = sched.endMin > sched.startMin ? sched.endMin - sched.startMin : 1440 - sched.startMin + sched.endMin;
  return Math.max(0, span - sched.breakMin);
}

/**
 * Horas de nómina de un período, sin valores: marcas redondeadas a la media hora, tramos trabajados (con el descanso
 * asumido si falta el regreso), salidas faltantes cerradas en el fin del turno aprobado, almuerzo programado descontado
 * cuando no hay marcas de descanso, y clasificación minuto a minuto (ordinaria/extra, diurna/nocturna,
 * común/dominical/festiva). Lo usan el corte de nómina, el archivo Siesa y las pruebas.
 */
export function periodHours(input: {
  punches: Punch[];
  scheduleFor: (day: string) => DaySchedule | null;
  months: string[];
  extraHolidays: string[];
  inRange?: (day: string) => boolean;
  /** País de la tienda (CO, CR, …). Sin él, valen las reglas del ambiente. */
  countryCode?: string | null;
  /** Zona IANA de la tienda. Sin ella, la del país o la del ambiente. */
  timeZone?: string | null;
}) {
  const { scheduleFor } = input;
  const clock = clockFor(input.countryCode, input.timeZone);
  const rounded = roundPunches(input.punches, clock.offsetMin);
  const built = buildShifts(rounded, { assumedBreakMin: (day) => scheduleFor(day)?.breakMin ?? 0, timeZone: clock.timeZone });
  const intervals = cappedIntervals(built.intervals, scheduleFor, clock.timeZone).filter((iv) => !input.inRange || input.inRange(iv.day ?? localDayOf(iv.from, clock.timeZone)));
  const hours = Object.fromEntries(BUCKETS.map((b) => [b, 0])) as Record<Bucket, number>;
  const hoursByDay: Record<string, Record<Bucket, number>> = {};
  const minutesByDay: Record<string, number> = {};
  for (const month of input.months) {
    const pay = hoursToPay(
      {
        month,
        intervals,
        plannedMinFor: (day) => shiftMinFor(day, scheduleFor),
        deductMinFor: (day) => (built.breakDays.has(day) ? 0 : (scheduleFor(day)?.breakMin ?? 0)),
        monthlySalary: 0,
        weeklyHours: 0,
      },
      { ...clock.legal, extraHolidays: input.extraHolidays, offsetMin: clock.offsetMin, countryCode: clock.countryCode },
    );
    for (const b of BUCKETS) hours[b] = Math.round((hours[b] + pay.hours[b]) * 100) / 100;
    Object.assign(hoursByDay, pay.hoursByDay);
    Object.assign(minutesByDay, pay.minutesByDay);
  }
  return { hours, hoursByDay, minutesByDay, rounded, built };
}

/** Resumen mensual por trabajador: horas por categoría y lo que el registro agrega o quita al sueldo. */
export function summarizeMonth(input: {
  month: string;
  punches: Punch[];
  scheduleFor: (day: string) => DaySchedule | null;
  contract: { monthlySalary: number; weeklyHours: number } | null;
  cfg: PayCfg;
  unjustifiedAbsenceDays?: number;
  countryCode?: string | null;
  timeZone?: string | null;
}): MonthPayroll {
  const { month, cfg, scheduleFor } = input;
  const clock = clockFor(input.countryCode, input.timeZone);
  const built = buildShifts(roundPunches(input.punches, clock.offsetMin), { assumedBreakMin: (day) => scheduleFor(day)?.breakMin ?? 0, timeZone: clock.timeZone });
  const intervals = cappedIntervals(built.intervals, scheduleFor, clock.timeZone);
  // Los ajustes globales (multiplicadores, ventana nocturna) son del país del ambiente.
  // Una tienda de otro país conserva sus parámetros legales.
  const tuned = clock.foreign
    ? clock.legal
    : {
        ...clock.legal,
        extraDiurna: Math.max(0, cfg.multDay - 1),
        extraNocturna: Math.max(0, cfg.multNight - 1),
        nocturnaInicio: [{ from: "0000-01-01", value: cfg.nightStartMin }],
        nocturnaFin: cfg.nightEndMin,
      };
  const pay = hoursToPay(
    {
      month,
      intervals,
      plannedMinFor: (day) => shiftMinFor(day, scheduleFor),
      // Día sin ninguna marca de descanso: se descuenta el almuerzo programado.
      deductMinFor: (day) => (built.breakDays.has(day) ? 0 : (scheduleFor(day)?.breakMin ?? 0)),
      monthlySalary: input.contract?.monthlySalary ?? 0,
      weeklyHours: input.contract?.weeklyHours ?? 0,
      unjustifiedAbsenceDays: input.unjustifiedAbsenceDays,
    },
    {
      ...tuned,
      extraHolidays: cfg.holidays,
      offsetMin: clock.offsetMin,
      countryCode: clock.countryCode,
    },
  );
  const weeklyHours: Record<string, number> = {};
  for (const [day, min] of Object.entries(pay.minutesByDay)) {
    const wk = weekKey(day);
    weeklyHours[wk] = Math.round(((weeklyHours[wk] || 0) + min / 60) * 100) / 100;
  }
  const h = pay.hours;
  const v = pay.values;
  const sum = (o: Record<string, number>, keys: string[]) => keys.reduce((s, k) => s + o[k], 0);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const ORD = ["ord_dia", "ord_noche", "ord_dom_dia", "ord_dom_noche", "ord_fest_dia", "ord_fest_noche"];
  const SURCHARGE = ["ord_noche", "ord_dom_dia", "ord_dom_noche", "ord_fest_dia", "ord_fest_noche"];
  const EXTRA_HOLIDAY = ["ext_dom_dia", "ext_dom_noche", "ext_fest_dia", "ext_fest_noche"];
  return {
    workedHours: pay.workedHours,
    ordinaryHours: r2(sum(h, ORD)),
    extraDayHours: h.ext_dia,
    extraNightHours: h.ext_noche,
    extraHolidayHours: r2(sum(h, EXTRA_HOLIDAY)),
    surchargeHours: r2(sum(h, SURCHARGE)),
    hourlyRate: pay.hourlyRate,
    ordinaryValue: pay.baseSalary,
    surchargeValue: sum(v, SURCHARGE),
    extraDayValue: v.ext_dia,
    extraNightValue: v.ext_noche,
    extraHolidayValue: sum(v, EXTRA_HOLIDAY),
    absenceDays: pay.absenceDays,
    absenceDiscount: pay.absenceDiscount,
    totalValue: pay.toPay,
    weeklyHours,
    byCategory: { hours: h, values: v },
  };
}
