// Festivos oficiales del país del ambiente (ver config.ts).
import { COUNTRY_CODE } from "./config.ts";
import { colombianHolidays } from "./co-holidays.ts";
import { costaRicaHolidays } from "./cr-holidays.ts";

export function officialHolidays(year: number): string[] {
  return COUNTRY_CODE === "CR" ? costaRicaHolidays(year) : colombianHolidays(year);
}
