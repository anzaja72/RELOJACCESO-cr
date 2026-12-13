// País del ambiente. Se elige al construir la imagen (NEXT_PUBLIC_APP_COUNTRY=CR) porque el navegador también
// necesita saber la zona horaria. Sin la variable, Colombia. Ni Colombia ni Costa Rica tienen horario de verano.
const REGIONS = {
  CO: { country: "Colombia", timezone: "America/Bogota", utcOffset: "-05:00", locale: "es-CO" },
  CR: { country: "Costa Rica", timezone: "America/Costa_Rica", utcOffset: "-06:00", locale: "es-CR" },
} as const;
export type CountryCode = keyof typeof REGIONS;
export const COUNTRY_CODE: CountryCode = process.env.NEXT_PUBLIC_APP_COUNTRY === "CR" ? "CR" : "CO";
const REGION = REGIONS[COUNTRY_CODE];

// ponytail: solo CO y CR tienen calendario, jornada y recargos propios. Un tercer código ISO
// usa el país del ambiente (NEXT_PUBLIC_APP_COUNTRY) hasta que exista su módulo, como co-holidays.ts.
export function countryCodeOf(code?: string | null): CountryCode {
  if (code === "CO" || code === "CR") return code;
  return COUNTRY_CODE;
}

export function regionFor(code?: string | null) {
  const key = countryCodeOf(code);
  const region = REGIONS[key];
  return {
    code: key,
    country: region.country,
    timezone: region.timezone,
    utcOffset: region.utcOffset,
    locale: region.locale,
    offsetMin: offsetMinutes(region.utcOffset),
  };
}

function offsetMinutes(utcOffset: string) {
  return (utcOffset.startsWith("-") ? -1 : 1) * (Number(utcOffset.slice(1, 3)) * 60 + Number(utcOffset.slice(4, 6)));
}

/** Desfase fijo de una zona IANA en `instant` (Colombia y Costa Rica no tienen horario de verano). */
export function offsetMinAt(timeZone: string, instant = new Date()): number {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(fmt.formatToParts(instant).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour) % 24;
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hour, Number(parts.minute), Number(parts.second));
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

export function isIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const APP = {
  name: "Reloj CR",
  rfp: "RFP-BIO-2026-01",
  country: REGION.country as string,
  tagline: "Reloj CR · Oferta software v1 — asistencia biométrica 100% navegador",
  edition: "oferta-software-v1",
};

export const TIMEZONE: string = REGION.timezone;
export const UTC_OFFSET: string = REGION.utcOffset;
/** Desfase local respecto de UTC en minutos (Colombia −300, Costa Rica −360). */
export const OFFSET_MIN = offsetMinutes(UTC_OFFSET);
export const LOCALE: string = REGION.locale;

/** Fecha local (YYYY-MM-DD) en la zona de operación. */
export function localDay(date: Date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(date);
}

/**
 * Límites de un día local en UTC ISO, comparables con los timestamps guardados
 * (siempre `...Z`). Comparar contra `...-05:00` como texto excluiría la noche.
 */
export function dayBoundsUtc(day: string) {
  return {
    from: new Date(`${day}T00:00:00${UTC_OFFSET}`).toISOString(),
    to: new Date(`${day}T23:59:59.999${UTC_OFFSET}`).toISOString(),
  };
}

/** Límites del día civil en esa zona. Si es la del ambiente, coincide con `dayBoundsUtc`. */
export function dayBoundsFor(day: string, timeZone = TIMEZONE) {
  if (timeZone === TIMEZONE) return dayBoundsUtc(day);
  const offsetMin = offsetMinAt(timeZone, new Date(`${day}T12:00:00Z`));
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  const utcOffset = `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  return {
    from: new Date(`${day}T00:00:00${utcOffset}`).toISOString(),
    to: new Date(`${day}T23:59:59.999${utcOffset}`).toISOString(),
  };
}

/** Mediodía local del día, para calcular el día de la semana sin saltos de fecha. */
export function localNoon(day: string) {
  return `${day}T12:00:00${UTC_OFFSET}`;
}

export const MATCH_THRESHOLD = 0.48;
export const DUPLICATE_COOLDOWN_MS = 45_000;
export const TERMINAL_ONLINE_MS = 45_000;
export const FACE_MIN_BOX_RATIO = 0.16;
export const FACE_MIN_SCORE = 0.55;
export const ENROLL_SAMPLES = 3;

export const MODEL_BYTES = {
  tinyFaceDetector: "190 KB",
  landmarks68: "350 KB",
  recognition: "6.2 MB",
  total: "~6.8 MB",
} as const;
