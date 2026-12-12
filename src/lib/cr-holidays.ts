// Feriados de Costa Rica (Código de Trabajo, art. 148 y comunicados del MTSS). Sin dependencias.
// En 2026 el MTSS no trasladó ningún feriado a otro día: cada uno cae en su fecha, aunque sea fin de semana.
// POR VALIDAR cada año con el calendario del MTSS (mtss.go.cr › Temas laborales › Feriados): las leyes que
// trasladaron feriados a lunes rigieron solo hasta 2024, y el 2 de agosto, el 31 de agosto y el 1 de diciembre
// son de pago NO obligatorio (si se trabajan, el adicional es sencillo y no doble).
import { easter } from "./co-holidays.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** Feriados de pago OBLIGATORIO (se pagan doble a quien los trabaja): son los que cuentan como festivo. */
export function costaRicaHolidays(year: number): string[] {
  const fixed = [utc(year, 1, 1), utc(year, 4, 11), utc(year, 5, 1), utc(year, 7, 25), utc(year, 8, 15), utc(year, 9, 15), utc(year, 12, 25)];
  const e = easter(year);
  return [...new Set([...fixed, addDays(e, -3), addDays(e, -2)].map(iso))].sort();
}

/** Feriados de pago NO obligatorio (informativo). */
export function costaRicaOptionalHolidays(year: number): string[] {
  return [utc(year, 8, 2), utc(year, 8, 31), utc(year, 12, 1)].map(iso);
}
