// Archivo plano para subir las horas a Siesa Nómina Web (pedido de nómina de Burger King, 4-dic-2026).
//
// Formato (una fila por persona, concepto y contrato): Cédula · Valor (horas) · Fecha (fin de quincena, DD/MM/AAAA)
// · Concepto (código de 3 dígitos) · Contrato (número de contrato en Siesa, 1 por defecto).
// Las horas salen del corte de nómina de Reloj (`payrollHours`): marcas redondeadas, recargos y extras por día.
import type { Bucket } from "./payroll-co.ts";

/**
 * Concepto Siesa de cada categoría de horas.
 * - La hora ordinaria diurna no lleva concepto: se paga con el sueldo.
 * - Las extras dominicales y festivas no tienen código en Siesa («na» en el correo): se envían como la extra
 *   (010 u 011) más el recargo dominical o festivo de esas mismas horas (006–009). POR CONFIRMAR con nómina.
 */
export const SIESA_HOUR_CONCEPTS: Record<Bucket, string[]> = {
  ord_dia: [],
  ord_noche: ["005"],
  ord_dom_dia: ["006"],
  ord_dom_noche: ["007"],
  ord_fest_dia: ["008"],
  ord_fest_noche: ["009"],
  ext_dia: ["010"],
  ext_noche: ["011"],
  ext_dom_dia: ["010", "006"],
  ext_dom_noche: ["011", "007"],
  ext_fest_dia: ["010", "008"],
  ext_fest_noche: ["011", "009"],
};

export const SIESA_CONCEPT_LABEL: Record<string, string> = {
  "005": "Recargo nocturno ordinario",
  "006": "Recargo diurno dominical",
  "007": "Recargo nocturno dominical",
  "008": "Recargo diurno festivo",
  "009": "Recargo nocturno festivo",
  "010": "Extra diurna",
  "011": "Extra nocturna",
};

/** Novedades de Reloj → código y concepto de Siesa («Listado de novedades» del correo). */
export const SIESA_NOVELTIES: Record<string, { code: string; concept: string; label: string; paid: boolean }> = {
  licencia: { code: "LIC", concept: "026", label: "Licencia remunerada", paid: true },
  licencia_no_remunerada: { code: "LICNO", concept: "501", label: "Licencia no remunerada", paid: false },
  vacaciones: { code: "VAC", concept: "023", label: "Vacaciones", paid: true },
  incapacidad: { code: "INC", concept: "029", label: "Incapacidad", paid: true },
  accidente_trabajo: { code: "ARL", concept: "030", label: "Accidente de trabajo", paid: true },
  licencia_paternidad: { code: "LICP", concept: "031", label: "Licencia de paternidad", paid: true },
  licencia_maternidad: { code: "LICM", concept: "032", label: "Licencia de maternidad", paid: true },
  dia_cumpleanos: { code: "CUM", concept: "026", label: "Día de cumpleaños", paid: true },
  dia_familia: { code: "FAM", concept: "541", label: "Día de la familia", paid: true },
  matrimonio: { code: "MAT", concept: "026", label: "Matrimonio", paid: true },
  suspension: { code: "SUSP", concept: "500", label: "Suspensión", paid: false },
  ausencia_injustificada: { code: "AUS", concept: "517", label: "Ausencia sin justa causa", paid: false },
  ausentismo: { code: "AUSENCIA", concept: "564", label: "Ausentismo", paid: false },
};

export type SiesaLine = { cedula: string; valor: number; fecha: string; concepto: string; contrato: string };

export type SiesaSource = {
  /** Nombre para el aviso de quien no va al archivo (opcional). */
  name?: string;
  documentId: string | null;
  contractNumber?: string | null;
  hours: Record<Bucket, number>;
  noveltyDays?: Record<string, number>;
};

/** Último día de la quincena de una fecha: el 15 o el último del mes (AAAA-MM-DD). */
export function quincenaEnd(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  if (d <= 15) return `${date.slice(0, 7)}-15`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${date.slice(0, 7)}-${String(last).padStart(2, "0")}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Líneas del archivo Siesa: suma por persona, concepto y contrato; omite valores en cero, a quien no tiene cédula y a
 * quien tiene una identificación con letras u otros signos (ambos se informan aparte). La cédula colombiana es solo
 * numérica: se quitan puntos, guiones y espacios de formato, pero nunca se recortan letras, porque dos documentos
 * distintos podrían quedar con el mismo número y sumar las horas de dos personas en una sola cédula. Las novedades solo van si se piden, con el valor en DÍAS (POR CONFIRMAR con nómina).
 */
export function siesaLines(rows: SiesaSource[], opts: { fecha: string; includeNovelties?: boolean }) {
  const sums = new Map<string, SiesaLine>();
  const withoutId: SiesaSource[] = [];
  const invalidId: SiesaSource[] = [];
  const add = (cedula: string, contrato: string, concepto: string, valor: number) => {
    if (!(valor > 0)) return;
    const key = `${cedula}|${concepto}|${contrato}`;
    const line = sums.get(key) ?? { cedula, valor: 0, fecha: opts.fecha, concepto, contrato };
    line.valor = round2(line.valor + valor);
    sums.set(key, line);
  };
  for (const r of rows) {
    const hasHours = Object.values(r.hours).some((v) => v > 0);
    const cedula = String(r.documentId ?? "").replace(/[\s.\-]/g, "");
    if (!cedula) {
      if (hasHours) withoutId.push(r);
      continue;
    }
    if (!/^\d+$/.test(cedula)) {
      if (hasHours) invalidId.push(r);
      continue;
    }
    const contrato = String(r.contractNumber ?? "").trim() || "1";
    for (const [bucket, concepts] of Object.entries(SIESA_HOUR_CONCEPTS) as Array<[Bucket, string[]]>) {
      for (const concepto of concepts) add(cedula, contrato, concepto, r.hours[bucket] ?? 0);
    }
    if (opts.includeNovelties) {
      for (const [type, days] of Object.entries(r.noveltyDays ?? {})) {
        const n = SIESA_NOVELTIES[type];
        if (n) add(cedula, contrato, n.concept, days);
      }
    }
  }
  const lines = [...sums.values()].sort((a, b) => a.cedula.localeCompare(b.cedula) || a.concepto.localeCompare(b.concepto));
  return { lines, withoutId, invalidId };
}

/** «4,7», «38,0», «0,75»: coma decimal y al menos un decimal, como el archivo de ejemplo de nómina. */
export function siesaNumber(n: number): string {
  const v = round2(n);
  return (Number.isInteger(v * 10) ? v.toFixed(1) : v.toFixed(2)).replace(".", ",");
}

/** AAAA-MM-DD → DD/MM/AAAA. */
export const siesaDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Filas con los nombres de columna del archivo de ejemplo (para Excel o CSV). */
export function siesaTable(lines: SiesaLine[]) {
  return lines.map((l) => ({ Cedula: l.cedula, Valor: l.valor, Fecha: siesaDate(l.fecha), Concepto: l.concepto, Contrato: l.contrato }));
}

/** Texto plano separado por punto y coma, con coma decimal (formato regional de Colombia). */
export function siesaCsv(lines: SiesaLine[]): string {
  const rows = siesaTable(lines).map((r) => [r.Cedula, siesaNumber(r.Valor), r.Fecha, r.Concepto, r.Contrato].join(";"));
  return ["Cedula;Valor;Fecha;Concepto;Contrato", ...rows].join("\r\n");
}
