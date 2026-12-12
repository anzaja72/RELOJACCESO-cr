import { getDb, recordEvent } from "@/lib/db";
import { toCsv, toXlsx } from "@/lib/pack";
import { BUCKETS, type Bucket } from "@/lib/payroll-co";
import { can } from "@/lib/permissions";
import { query, withActor } from "@/lib/route";
import { siesaCsv, siesaLines, siesaTable, SIESA_HOUR_CONCEPTS, SIESA_NOVELTIES } from "@/lib/siesa";
import { DomainError, payrollHours } from "@/lib/stores";

export const runtime = "nodejs";

/** Columnas de horas del cálculo detallado, con el código Siesa que alimentan. */
const DETAIL_COLUMNS: Array<[Bucket, string]> = [
  ["ord_dia", "Ordinarias diurnas"],
  ["ord_noche", "005 Recargo nocturno"],
  ["ord_dom_dia", "006 Recargo diurno dominical"],
  ["ord_dom_noche", "007 Recargo nocturno dominical"],
  ["ord_fest_dia", "008 Recargo diurno festivo"],
  ["ord_fest_noche", "009 Recargo nocturno festivo"],
  ["ext_dia", "010 Extra diurna"],
  ["ext_noche", "011 Extra nocturna"],
  ["ext_dom_dia", "Extra dominical diurna (010+006)"],
  ["ext_dom_noche", "Extra dominical nocturna (011+007)"],
  ["ext_fest_dia", "Extra festiva diurna (010+008)"],
  ["ext_fest_noche", "Extra festiva nocturna (011+009)"],
];
const WEEKDAY = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/**
 * Cálculo de nómina de una quincena para descargar (solo RR. HH.).
 * ?from=&to=&site=&zone=&format=json|siesa|siesa-csv|detalle|detalle-csv&novedades=1
 * - siesa: archivo plano para Siesa Nómina Web (Cédula, Valor, Fecha, Concepto, Contrato), en Excel o CSV.
 * - detalle: una fila por persona y día con marcas originales y redondeadas, horas por concepto y observaciones.
 * - json: resumen y advertencias antes de descargar.
 * Las horas usan las marcas redondeadas a la media hora (regla de nómina). Sin salarios ni valores.
 */
export function GET(request: Request) {
  const q = query(request);
  return withActor(request, (actor) => {
    if (!can(actor.role, "payroll.export")) throw new DomainError("Solo RR. HH. exporta el cálculo de nómina", 403, "FORBIDDEN");
    const data = payrollHours(actor, { from: q("from") ?? "", to: q("to") ?? "", siteId: q("site"), zoneId: q("zone") });
    const format = q("format") ?? "json";
    const includeNovelties = q("novedades") === "1";
    const { lines, withoutId, invalidId } = siesaLines(
      data.rows.map((r) => ({ name: r.employeeName, documentId: r.documentId, contractNumber: r.contractNumber, hours: r.hours, noveltyDays: r.noveltyDays })),
      { fecha: data.to, includeNovelties },
    );
    const name = `nomina-${data.from}-a-${data.to}`;
    const unmapped = [...new Set(data.rows.flatMap((r) => Object.keys(r.noveltyDays)).filter((t) => !SIESA_NOVELTIES[t]))];

    if (format === "json") {
      const count = (pick: (r: (typeof data.rows)[number]) => number) => data.rows.reduce((n, r) => n + pick(r), 0);
      return {
        from: data.from,
        to: data.to,
        people: data.rows.length,
        lines: lines.length,
        totals: Object.fromEntries(
          [...new Set(Object.values(SIESA_HOUR_CONCEPTS).flat())].map((c) => [c, Math.round(lines.filter((l) => l.concepto === c).reduce((s, l) => s + l.valor, 0) * 100) / 100]),
        ),
        warnings: {
          withoutId: withoutId.length,
          invalidId: invalidId.map((r) => r.name ?? ""),
          withoutPlanDays: count((r) => r.workedWithoutPlan.length),
          incompleteDays: count((r) => r.days.filter((d) => d.notes.some((n) => n.startsWith("Falta"))).length),
          pendingExcessWeeks: count((r) => r.excessWeeks.filter((w) => w.status !== "aprobada").length),
          unmappedNovelties: unmapped,
        },
      };
    }

    recordEvent(getDb(), "payroll.exported", { by: actor.email, from: data.from, to: data.to, format, lines: lines.length, novelties: includeNovelties });

    if (format === "siesa" || format === "siesa-csv") {
      if (format === "siesa-csv") {
        return new Response(siesaCsv(lines), {
          headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="siesa-${name}.csv"` },
        });
      }
      return new Response(Buffer.from(toXlsx("Siesa", siesaTable(lines))), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="siesa-${name}.xlsx"`,
        },
      });
    }

    if (format === "detalle" || format === "detalle-csv") {
      const flat: Record<string, unknown>[] = [];
      for (const r of data.rows) {
        if (r.days.length === 0) continue;
        const base = { Cedula: r.documentId ?? "", Codigo: r.employeeCode, Empleado: r.employeeName, Tienda: r.siteName, Contrato: r.contractNumber || "1" };
        for (const d of r.days) {
          flat.push({
            ...base,
            Fecha: d.date,
            Dia: `${WEEKDAY[new Date(`${d.date}T12:00:00Z`).getUTCDay()]}${d.dayKind === "festivo" ? " (festivo)" : ""}`,
            "Turno aprobado": d.planned ?? "sin malla aprobada",
            Entrada: d.marks.in ?? "",
            "Sale a descanso": d.marks.breakOut ?? "",
            "Regresa de descanso": d.marks.breakIn ?? "",
            Salida: d.marks.out ?? "",
            "Entrada redondeada": d.rounded.in ?? "",
            "Sale a descanso redondeada": d.rounded.breakOut ?? "",
            "Regresa redondeada": d.rounded.breakIn ?? "",
            "Salida redondeada": d.rounded.out ?? "",
            "Horas trabajadas": d.workedHours,
            ...Object.fromEntries(DETAIL_COLUMNS.map(([b, label]) => [label, d.hours[b]])),
            Observaciones: d.notes.join(" · "),
          });
        }
        flat.push({
          ...base,
          Fecha: "TOTAL",
          Dia: "",
          "Turno aprobado": "",
          Entrada: "",
          "Sale a descanso": "",
          "Regresa de descanso": "",
          Salida: "",
          "Entrada redondeada": "",
          "Sale a descanso redondeada": "",
          "Regresa redondeada": "",
          "Salida redondeada": "",
          "Horas trabajadas": r.workedHours,
          ...Object.fromEntries(DETAIL_COLUMNS.map(([b, label]) => [label, r.hours[b]])),
          Observaciones: [
            Object.entries(r.noveltyDays).map(([t, n]) => `${SIESA_NOVELTIES[t]?.label ?? t}: ${n} día(s)`).join(", "),
            r.absences.length ? `Ausencias por revisar: ${r.absences.join(", ")}` : "",
            r.excessWeeks.length ? `Horas adicionales por autorizar: ${r.excessWeeks.map((w) => `${w.weekStart} (${w.status})`).join(", ")}` : "",
          ]
            .filter(Boolean)
            .join(" · "),
        });
      }
      if (BUCKETS.length !== DETAIL_COLUMNS.length) throw new Error("Faltan columnas de horas en el detalle");
      if (format === "detalle-csv") {
        return new Response(`﻿${toCsv(flat)}`, {
          headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="detalle-${name}.csv"` },
        });
      }
      return new Response(Buffer.from(toXlsx("Detalle", flat)), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="detalle-${name}.xlsx"`,
        },
      });
    }
    throw new DomainError("Formato no válido: use json, siesa, siesa-csv, detalle o detalle-csv");
  });
}
