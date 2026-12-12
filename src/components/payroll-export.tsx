"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { downloadFile } from "@/lib/api-client";
import { getToken } from "@/lib/client-session";
import { SIESA_CONCEPT_LABEL } from "@/lib/siesa";
import type { Site } from "@/lib/types";
import { TIMEZONE } from "@/lib/config";

type Summary = {
  from: string;
  to: string;
  people: number;
  lines: number;
  totals: Record<string, number>;
  warnings: { withoutId: number; invalidId: string[]; withoutPlanDays: number; incompleteDays: number; pendingExcessWeeks: number; unmappedNovelties: string[] };
};

/** Fechas de la quincena (1–15 o 16–fin de mes) de un mes AAAA-MM. */
function quincena(month: string, half: "1" | "2") {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return half === "1" ? { from: `${month}-01`, to: `${month}-15` } : { from: `${month}-16`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** Quincena anterior a hoy (la que normalmente se liquida). */
function defaultPeriod() {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: TIMEZONE });
  const day = Number(today.slice(8, 10));
  if (day > 15) return { month: today.slice(0, 7), half: "1" as const };
  const d = new Date(`${today.slice(0, 7)}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return { month: d.toISOString().slice(0, 7), half: "2" as const };
}

/**
 * Cálculo de nómina de la quincena para RR. HH.: resumen con advertencias y descargas
 * (archivo plano de Siesa en Excel o CSV, y cálculo detallado por día).
 */
export function PayrollExport({ sites }: { sites: Site[] }) {
  const [initial] = useState(defaultPeriod);
  const [month, setMonth] = useState(initial.month);
  const [half, setHalf] = useState<"1" | "2">(initial.half);
  const [site, setSite] = useState("");
  const [novelties, setNovelties] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Consulta cuya respuesta ya llegó: mientras no coincida con la actual, se está calculando. */
  const [loaded, setLoaded] = useState<string | null>(null);

  const period = quincena(month, half);
  const qs = (format: string) =>
    new URLSearchParams({ from: period.from, to: period.to, format, ...(site ? { site } : {}), ...(novelties ? { novedades: "1" } : {}) }).toString();
  const current = qs("json");
  const busy = loaded !== current;

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/payroll-export?${current}`, { headers: { authorization: `Bearer ${getToken() ?? ""}` } })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || "No se pudo calcular");
        setSummary(data as Summary);
        setError(null);
      })
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : "No se pudo calcular"))
      .finally(() => !cancelled && setLoaded(current));
    return () => {
      cancelled = true;
    };
  }, [current]);

  async function download(format: string, file: string) {
    try {
      await downloadFile(`/api/v1/payroll-export?${qs(format)}`, file);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo descargar");
    }
  }

  const name = `${period.from}-a-${period.to}`;
  const w = summary?.warnings;

  return (
    <div className="section payroll-export">
      <h3>Nómina de la quincena (Siesa)</h3>
      <p className="muted" style={{ marginBottom: 10 }}>
        Horas con las marcas redondeadas a la media hora (0–19 min → en punto, 20–49 → y media, 50–59 → hora siguiente). Recargos y extras por concepto
        Siesa. Sin salarios ni valores: Siesa los liquida. El archivo usa su propia quincena y tienda (las de aquí abajo) y
        lleva a todas las personas: no aplica la búsqueda de la tabla de abajo.
      </p>
      <div className="toolbar" style={{ padding: 0, border: 0 }}>
        <label>
          Mes
          <input className="native-select" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <label>
          Quincena
          <select className="native-select" value={half} onChange={(e) => setHalf(e.target.value as "1" | "2")}>
            <option value="1">1 al 15</option>
            <option value="2">16 al fin de mes</option>
          </select>
        </label>
        <label>
          Tienda
          <select className="native-select" value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">Todas</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.city} · {s.name}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 18 }}>
          <input type="checkbox" checked={novelties} onChange={(e) => setNovelties(e.target.checked)} />
          Incluir novedades (días) en el archivo Siesa
        </label>
      </div>

      {busy && <p className="muted">Calculando…</p>}
      {summary && (
        <div style={{ marginTop: 12 }}>
          <p>
            <strong>{summary.people}</strong> personas · <strong>{summary.lines}</strong> líneas para Siesa · fecha del archivo{" "}
            <strong>{summary.to.split("-").reverse().join("/")}</strong>
          </p>
          <div className="tags" style={{ margin: "8px 0" }}>
            {Object.entries(summary.totals)
              .filter(([, v]) => v > 0)
              .map(([code, v]) => (
                <span key={code} className="pill">
                  {code} {SIESA_CONCEPT_LABEL[code]}: {String(v).replace(".", ",")} h
                </span>
              ))}
          </div>
          {w && (w.withoutId || w.invalidId.length > 0 || w.withoutPlanDays || w.incompleteDays || w.pendingExcessWeeks || w.unmappedNovelties.length > 0) ? (
            <ul className="notice" style={{ listStyle: "disc", paddingLeft: 28 }}>
              {w.withoutId > 0 && <li>{w.withoutId} persona(s) con horas y sin cédula: no van al archivo Siesa. Complete la cédula en Personas.</li>}
              {w.invalidId.length > 0 && (
                <li>
                  {w.invalidId.length} persona(s) con horas y una identificación con letras u otros signos: no van al archivo Siesa,
                  que solo acepta números ({w.invalidId.slice(0, 5).join(", ")}
                  {w.invalidId.length > 5 ? "…" : ""}). Corrija la identificación en Personas.
                </li>
              )}
              {w.withoutPlanDays > 0 && <li>{w.withoutPlanDays} día(s) trabajados sin malla aprobada: cuentan como ordinarios, sin extras.</li>}
              {w.incompleteDays > 0 && <li>{w.incompleteDays} día(s) con una marca faltante: revíselos en el cálculo detallado (Observaciones).</li>}
              {w.pendingExcessWeeks > 0 && <li>{w.pendingExcessWeeks} semana(s) con horas adicionales sin autorizar.</li>}
              {w.unmappedNovelties.length > 0 && <li>Novedades sin código Siesa (no van al archivo): {w.unmappedNovelties.join(", ")}.</li>}
            </ul>
          ) : null}
        </div>
      )}
      {error && <p className="err-text">{error}</p>}
      <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
        <Button className="shade" disabled={!summary} onClick={() => void download("siesa", `siesa-${name}.xlsx`)}>
          Archivo Siesa (Excel)
        </Button>
        <Button variant="outline" className="shade" disabled={!summary} onClick={() => void download("siesa-csv", `siesa-${name}.csv`)}>
          Archivo Siesa (CSV)
        </Button>
        <Button variant="outline" className="shade" disabled={!summary} onClick={() => void download("detalle", `detalle-${name}.xlsx`)}>
          Cálculo detallado (Excel)
        </Button>
      </div>
    </div>
  );
}
