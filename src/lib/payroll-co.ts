// Horas trabajadas → valor a pagar por lo que el registro de asistencia mueve (Colombia).
//
// Alcance deliberadamente corto: clasifica cada minuto trabajado y valora recargos y extras,
// y descuenta las ausencias injustificadas. NO calcula seguridad social, incapacidades,
// prestaciones ni retenciones: eso lo liquida el sistema de nómina que recibe este dato.
// El sueldo base se informa solo como referencia.
import { countryCodeOf } from "./config.ts";
import { officialHolidays } from "./holidays.ts";

export type Dated<T> = Array<{ from: string; value: T }>;

export type HoursPayParams = {
  recargoNocturno: number;
  /** Porcentaje adicional de la hora extra (0,25 = 125 % del valor hora). */
  extraDiurna: number;
  extraNocturna: number;
  /** Recargo dominical o festivo por fecha de vigencia (Ley 2466 de 2025: sube por etapas). */
  dominical: Dated<number>;
  /** Minuto del día en que empieza la jornada nocturna, por fecha. */
  nocturnaInicio: Dated<number>;
  nocturnaFin: number;
  /** Festivos adicionales (fechas AAAA-MM-DD) además del calendario oficial. */
  extraHolidays: string[];
  /** Desfase local respecto de UTC en minutos (Colombia: -300). */
  offsetMin: number;
  /** País de la tienda. Sin él, los festivos salen de NEXT_PUBLIC_APP_COUNTRY. */
  countryCode?: string | null;
};

const LEGAL_DEFAULTS_CO: Omit<HoursPayParams, "extraHolidays" | "offsetMin"> = {
  recargoNocturno: 0.35,
  extraDiurna: 0.25,
  extraNocturna: 0.75,
  dominical: [
    { from: "0000-01-01", value: 0.75 },
    { from: "2025-07-01", value: 0.8 },
    { from: "2026-07-01", value: 0.9 },
    { from: "2027-07-01", value: 1.0 },
  ],
  nocturnaInicio: [
    { from: "0000-01-01", value: 21 * 60 },
    { from: "2025-12-25", value: 19 * 60 },
  ],
  nocturnaFin: 6 * 60,
};

// Costa Rica (Código de Trabajo, art. 136–140 y 152): la jornada nocturna va de las 19:00 a las 5:00; la hora extra
// se paga a tiempo y medio. El trabajo en feriado de pago obligatorio se paga doble. POR VALIDAR con el cliente y su
// abogado laboral: el valor en dinero no se muestra en la app (solo horas por categoría).
const LEGAL_DEFAULTS_CR: typeof LEGAL_DEFAULTS_CO = {
  recargoNocturno: 0,
  extraDiurna: 0.5,
  extraNocturna: 0.5,
  dominical: [{ from: "0000-01-01", value: 1.0 }],
  nocturnaInicio: [{ from: "0000-01-01", value: 19 * 60 }],
  nocturnaFin: 5 * 60,
};

/** Parámetros legales del país. Sin código (o con uno aún sin módulo) usa el país del ambiente. */
export function legalDefaultsFor(countryCode?: string | null): Omit<HoursPayParams, "extraHolidays" | "offsetMin" | "countryCode"> {
  return countryCodeOf(countryCode) === "CR" ? LEGAL_DEFAULTS_CR : LEGAL_DEFAULTS_CO;
}

export const LEGAL_DEFAULTS: Omit<HoursPayParams, "extraHolidays" | "offsetMin" | "countryCode"> = legalDefaultsFor();

// Dominical y festivo van por separado: Siesa los recibe con códigos distintos (006/007 y 008/009).
// Un festivo que cae en domingo cuenta como festivo.
export const BUCKETS = [
  "ord_dia",
  "ord_noche",
  "ord_dom_dia",
  "ord_dom_noche",
  "ord_fest_dia",
  "ord_fest_noche",
  "ext_dia",
  "ext_noche",
  "ext_dom_dia",
  "ext_dom_noche",
  "ext_fest_dia",
  "ext_fest_noche",
] as const;
export type Bucket = (typeof BUCKETS)[number];

export const BUCKET_LABEL: Record<Bucket, string> = {
  ord_dia: "Horas ordinarias diurnas",
  ord_noche: "Recargo nocturno (horas ordinarias)",
  ord_dom_dia: "Recargo diurno dominical",
  ord_dom_noche: "Recargo nocturno dominical",
  ord_fest_dia: "Recargo diurno festivo",
  ord_fest_noche: "Recargo nocturno festivo",
  ext_dia: "Hora extra diurna",
  ext_noche: "Hora extra nocturna",
  ext_dom_dia: "Hora extra dominical diurna",
  ext_dom_noche: "Hora extra dominical nocturna",
  ext_fest_dia: "Hora extra festiva diurna",
  ext_fest_noche: "Hora extra festiva nocturna",
};

export type HoursPayInput = {
  month: string;
  /** Intervalos efectivamente trabajados (UTC, ISO). Cuentan en el día (`day`) en que empezó su jornada, o en el que empiezan. */
  intervals: Array<{ from: string; to: string; day?: string }>;
  /** Minutos de jornada ordinaria pactada (pagada) del día local AAAA-MM-DD. */
  plannedMinFor: (day: string) => number;
  monthlySalary: number;
  weeklyHours: number;
  /** Días de ausencia injustificada del mes (la justificada no descuenta). */
  unjustifiedAbsenceDays?: number;
  /**
   * Minutos de descanso que se descuentan en un día sin marcas de descanso (el almuerzo programado).
   * Se quitan de los minutos con menos recargo (diurnos ordinarios primero, los del centro de la jornada),
   * para no rebajar recargos nocturnos, dominicales ni festivos por un descanso que no se marcó.
   */
  deductMinFor?: (day: string) => number;
};

export type HoursPay = {
  month: string;
  hours: Record<Bucket, number>;
  /** Valor adicional por categoría: lo que se suma al sueldo (la hora ordinaria diurna vale 0). */
  values: Record<Bucket, number>;
  workedHours: number;
  hourlyRate: number;
  /** Minutos trabajados por día local, para totales semanales. */
  minutesByDay: Record<string, number>;
  /** Horas por categoría de cada día local (en que empieza el turno), redondeadas a centésimas. */
  hoursByDay: Record<string, Record<Bucket, number>>;
  baseSalary: number;
  absenceDays: number;
  absenceDiscount: number;
  /** Recargos y extras del mes. */
  additions: number;
  /** Lo que el registro de asistencia agrega o quita al sueldo: additions − absenceDiscount. */
  toPay: number;
  blockers: string[];
};

const MIN = 60_000;
const peso = (n: number) => Math.round(n + Number.EPSILON);
const pad = (n: number) => String(n).padStart(2, "0");

export function valueAt<T>(table: Dated<T>, date: string): T {
  let out = table[0].value;
  for (const row of table) if (row.from <= date) out = row.value;
  return out;
}

function localParts(ms: number, offsetMin: number) {
  const t = new Date(ms + offsetMin * MIN);
  return {
    date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`,
    minuteOfDay: t.getUTCHours() * 60 + t.getUTCMinutes(),
  };
}

export function hoursToPay(input: HoursPayInput, params: HoursPayParams): HoursPay {
  const blockers: string[] = [];
  if (!(input.monthlySalary > 0) || !(input.weeklyHours > 0)) {
    blockers.push("Sin salario u horas semanales en el contrato: no se puede valorar.");
  }
  const hourly = blockers.length ? 0 : input.monthlySalary / (input.weeklyHours * 5);
  const hours = Object.fromEntries(BUCKETS.map((b) => [b, 0])) as Record<Bucket, number>;
  const money = { ...hours };
  const minutesByDay: Record<string, number> = {};

  const holidayCache = new Map<number, Set<string>>();
  /** "fest" (festivo, también si cae en domingo), "dom" (domingo) o "" (día común). */
  const dayKind = (date: string): "fest" | "dom" | "" => {
    const year = Number(date.slice(0, 4));
    let set = holidayCache.get(year);
    if (!set) {
      set = new Set([...officialHolidays(year, params.countryCode), ...params.extraHolidays]);
      holidayCache.set(year, set);
    }
    if (set.has(date)) return "fest";
    return new Date(`${date}T12:00:00Z`).getUTCDay() === 0 ? "dom" : "";
  };

  // Cada turno se evalúa en el día local en que empieza; el cupo ordinario se consume en orden.
  const byDay = new Map<string, Array<{ from: number; to: number }>>();
  for (const iv of input.intervals) {
    const from = Date.parse(iv.from);
    const to = Date.parse(iv.to);
    if (!(to > from)) continue;
    const day = iv.day ?? localParts(from, params.offsetMin).date;
    if (!day.startsWith(input.month)) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push({ from, to });
  }

  const hoursByDay: Record<string, Record<Bucket, number>> = {};
  for (const [day, ivs] of byDay) {
    const nightStart = valueAt(params.nocturnaInicio, day);
    type Minute = { t: number; date: string; night: boolean; kind: "fest" | "dom" | "" };
    let minutes: Minute[] = [];
    for (const iv of ivs.sort((a, b) => a.from - b.from)) {
      for (let t = Math.floor(iv.from / MIN); t < Math.floor(iv.to / MIN); t += 1) {
        const p = localParts(t * MIN, params.offsetMin);
        minutes.push({ t, date: p.date, night: p.minuteOfDay >= nightStart || p.minuteOfDay < params.nocturnaFin, kind: dayKind(p.date) });
      }
    }
    // Descanso no marcado: se descuenta de los minutos con menos recargo, empezando por el centro de la jornada.
    const deduct = Math.min(minutes.length, Math.max(0, Math.round(input.deductMinFor?.(day) ?? 0)));
    if (deduct > 0) {
      const mid = (minutes[0].t + minutes[minutes.length - 1].t) / 2;
      const weight = (m: Minute) => (m.kind ? 2 : 0) + (m.night ? 1 : 0);
      const drop = new Set(
        [...minutes]
          .sort((a, b) => weight(a) - weight(b) || Math.abs(a.t - mid) - Math.abs(b.t - mid))
          .slice(0, deduct)
          .map((m) => m.t),
      );
      minutes = minutes.filter((m) => !drop.has(m.t));
    }
    let plannedLeft = Math.max(0, input.plannedMinFor(day));
    const dayHours = Object.fromEntries(BUCKETS.map((b) => [b, 0])) as Record<Bucket, number>;
    for (const m of minutes) {
      const ordinary = plannedLeft > 0;
      if (ordinary) plannedLeft -= 1;
      const bucket = `${ordinary ? "ord" : "ext"}_${m.kind ? `${m.kind}_` : ""}${m.night ? "noche" : "dia"}` as Bucket;
      hours[bucket] += 1 / 60;
      dayHours[bucket] += 1 / 60;
      minutesByDay[day] = (minutesByDay[day] ?? 0) + 1;
      const dom = valueAt(params.dominical, m.date);
      const mult: Record<Bucket, number> = {
        ord_dia: 0,
        ord_noche: params.recargoNocturno,
        ord_dom_dia: dom,
        ord_dom_noche: params.recargoNocturno + dom,
        ord_fest_dia: dom,
        ord_fest_noche: params.recargoNocturno + dom,
        ext_dia: 1 + params.extraDiurna,
        ext_noche: 1 + params.extraNocturna,
        ext_dom_dia: 1 + dom + params.extraDiurna,
        ext_dom_noche: 1 + dom + params.extraNocturna,
        ext_fest_dia: 1 + dom + params.extraDiurna,
        ext_fest_noche: 1 + dom + params.extraNocturna,
      };
      money[bucket] += (hourly / 60) * mult[bucket];
    }
    for (const b of BUCKETS) dayHours[b] = Math.round(dayHours[b] * 100) / 100;
    hoursByDay[day] = dayHours;
  }

  let workedHours = 0;
  let additions = 0;
  for (const b of BUCKETS) {
    workedHours += hours[b];
    additions += money[b];
    hours[b] = Math.round(hours[b] * 100) / 100;
    money[b] = peso(money[b]);
  }
  additions = peso(additions);
  const absenceDays = Math.max(0, input.unjustifiedAbsenceDays ?? 0);
  const absenceDiscount = peso((input.monthlySalary / 30) * absenceDays);
  return {
    month: input.month,
    hours,
    values: money,
    workedHours: Math.round(workedHours * 100) / 100,
    hourlyRate: Math.round(hourly * 100) / 100,
    minutesByDay,
    hoursByDay,
    baseSalary: input.monthlySalary,
    absenceDays,
    absenceDiscount,
    additions,
    toPay: additions - absenceDiscount,
    blockers,
  };
}
