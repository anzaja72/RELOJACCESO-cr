// Festivos oficiales. Sin código, o con un país que aún no tiene calendario, se usa el del ambiente.
import { countryCodeOf } from "./config.ts";
import { colombianHolidays } from "./co-holidays.ts";
import { costaRicaHolidays } from "./cr-holidays.ts";

export function officialHolidays(year: number, countryCode?: string | null): string[] {
  return countryCodeOf(countryCode) === "CR" ? costaRicaHolidays(year) : colombianHolidays(year);
}
