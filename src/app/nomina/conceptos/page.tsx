"use client";

import { useState } from "react";
import { ArrowLeftRight, ListChecks, Percent } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { ROUND_HALF_FROM_MIN, ROUND_UP_FROM_MIN } from "@/lib/payroll";
import { SIESA_NOVELTIES } from "@/lib/siesa";

/**
 * Catálogo de conceptos de nómina (diseño «Conceptos de nómina · tabla», dic-2026). Solo superadmin y RR. HH. lo
 * abren (los demás perfiles no ven nómina). El catálogo no se edita aquí: muestra lo que
 * Reloj usa para calcular y exportar a Siesa (src/lib/siesa.ts y src/lib/payroll.ts). Cambiar un concepto, un
 * porcentaje o el redondeo es un cambio de configuración del sistema, no de esta pantalla.
 */
type Concept = { code: string; name: string; rule: string; group: "Recargos" | "Horas extras"; pct: string; howSent: string };

const CONCEPTS: Concept[] = [
  { code: "005", name: "Recargo nocturno ordinario", rule: "Turno ordinario · 19:00 a 06:00", group: "Recargos", pct: "35 %", howSent: "005" },
  { code: "010", name: "Extra diurna", rule: "06:00 a 19:00 · después del turno aprobado", group: "Horas extras", pct: "125 %", howSent: "010" },
  { code: "011", name: "Extra nocturna", rule: "19:00 a 06:00 · después del turno aprobado", group: "Horas extras", pct: "175 %", howSent: "011" },
  { code: "006", name: "Recargo diurno dominical", rule: "Domingo · 06:00 a 19:00", group: "Recargos", pct: "90 %", howSent: "006" },
  { code: "007", name: "Recargo nocturno dominical", rule: "Domingo · 19:00 a 06:00", group: "Recargos", pct: "125 %", howSent: "007" },
  { code: "na", name: "Extra dominical diurna", rule: "Domingo · 06:00 a 19:00 (sin código en Siesa)", group: "Horas extras", pct: "200 %", howSent: "010 + 006" },
  { code: "na", name: "Extra dominical nocturna", rule: "Domingo · 19:00 a 06:00 (sin código en Siesa)", group: "Horas extras", pct: "250 %", howSent: "011 + 007" },
  { code: "008", name: "Recargo diurno festivo", rule: "Festivo · 06:00 a 19:00", group: "Recargos", pct: "100 %", howSent: "008" },
  { code: "009", name: "Recargo nocturno festivo", rule: "Festivo · 19:00 a 06:00", group: "Recargos", pct: "125 %", howSent: "009" },
  { code: "na", name: "Extra diurna festiva", rule: "Festivo · 06:00 a 19:00 (sin código en Siesa)", group: "Horas extras", pct: "300 %", howSent: "010 + 008" },
  { code: "na", name: "Extra nocturna festiva", rule: "Festivo · 19:00 a 06:00 (sin código en Siesa)", group: "Horas extras", pct: "350 %", howSent: "011 + 009" },
];

const ROUNDING = [
  ["06:05", "06:00", "22:05", "22:00"],
  ["06:16", "06:00", "22:16", "22:00"],
  ["06:20", "06:30", "22:20", "22:30"],
  ["06:44", "06:30", "22:44", "22:30"],
  ["06:50", "07:00", "22:50", "23:00"],
  ["06:55", "07:00", "22:59", "23:00"],
];

const TABS = ["Todos", "Recargos", "Horas extras", "Sin código (na)"] as const;

export default function ConceptosNomina() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Todos");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = CONCEPTS.filter(
    (c) =>
      (tab === "Todos" || (tab === "Sin código (na)" ? c.code === "na" : c.group === tab)) &&
      (!q || `${c.code} ${c.name} ${c.rule}`.toLowerCase().includes(q)),
  );
  const mapped = CONCEPTS.filter((c) => c.code !== "na").length;
  const novelties = Object.entries(SIESA_NOVELTIES);

  return (
    <AppShell
      title="Conceptos de nómina"
      meta="Catálogo de conceptos legales, horarios y equivalencias que Reloj usa para calcular y exportar a Siesa."
      chips={<span className="tag-chip" style={{ marginLeft: 0 }}>Catálogo fijo: no se edita en la app</span>}
    >
      <div className="kpi-row">
        <div className="kpi">
          <div>
            <small>Conceptos de horas</small>
            <strong>{CONCEPTS.length}</strong>
            <em>usados en el cálculo de la quincena</em>
          </div>
          <span className="kpi-icon"><ListChecks className="size-5" /></span>
        </div>
        <div className="kpi">
          <div>
            <small>Con código Siesa</small>
            <strong>{mapped} · {CONCEPTS.length - mapped} na</strong>
            <em>los «na» se envían como extra + recargo</em>
          </div>
          <span className="kpi-icon"><ArrowLeftRight className="size-5" /></span>
        </div>
        <div className="kpi">
          <div>
            <small>Distribución</small>
            <strong>{CONCEPTS.filter((c) => c.group === "Recargos").length} recargos · {CONCEPTS.filter((c) => c.group === "Horas extras").length} extras</strong>
            <em>jornada nocturna de 19:00 a 06:00</em>
          </div>
          <span className="kpi-icon"><Percent className="size-5" /></span>
        </div>
      </div>

      <div className="filter-bar">
        <div className="segmented" role="tablist">
          {TABS.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
              {t} ({t === "Todos" ? CONCEPTS.length : CONCEPTS.filter((c) => (t === "Sin código (na)" ? c.code === "na" : c.group === t)).length})
            </button>
          ))}
        </div>
        <label className="grow">
          Buscar
          <input className="search" placeholder="Buscar concepto o código…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      <div className="section" style={{ paddingTop: 0 }}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Código</th>
                <th>Concepto</th>
                <th>Regla / horario</th>
                <th>Categoría</th>
                <th className="num">% Siesa</th>
                <th>Se envía como</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.name}>
                  <td>{c.code === "na" ? <span className="pill bad">na</span> : <span className="code-red">{c.code}</span>}</td>
                  <td><strong>{c.name}</strong></td>
                  <td>{c.rule}</td>
                  <td>{c.group}</td>
                  <td className="num">{c.pct}</td>
                  <td className="mono">{c.howSent}</td>
                  <td><span className="pill ok">Activo</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted" style={{ marginTop: 10 }}>
          Los porcentajes son los del listado de nómina y los aplica Siesa al liquidar: Reloj solo envía horas. La hora ordinaria diurna no lleva
          concepto (la paga el sueldo).
        </p>
      </div>

      <div className="section">
        <h3>Redondeo de las horas marcadas</h3>
        <p className="muted" style={{ marginBottom: 12 }}>
          Cada marca (entrada, descanso y salida) se redondea antes de calcular: minutos 0–{ROUND_HALF_FROM_MIN - 1} → hora en punto;{" "}
          {ROUND_HALF_FROM_MIN}–{ROUND_UP_FROM_MIN - 1} → y media; {ROUND_UP_FROM_MIN}–59 → hora siguiente. La marca original no cambia.
        </p>
        <div className="table-wrap" style={{ maxWidth: 640 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Entrada marcada</th>
                <th>Entrada redondeada</th>
                <th>Salida marcada</th>
                <th>Salida redondeada</th>
              </tr>
            </thead>
            <tbody>
              {ROUNDING.map(([a, b, c, d]) => (
                <tr key={a}>
                  <td className="mono">{a}</td>
                  <td className="mono"><strong>{b}</strong></td>
                  <td className="mono">{c}</td>
                  <td className="mono"><strong>{d}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section">
        <h3>Listado de novedades</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Código</th>
                <th>Concepto Siesa</th>
                <th>Novedad</th>
                <th>Tipo</th>
              </tr>
            </thead>
            <tbody>
              {novelties.map(([type, n]) => (
                <tr key={type}>
                  <td><span className="pill">{n.code}</span></td>
                  <td className="code-red">{n.concept}</td>
                  <td>{n.label}</td>
                  <td><span className={`pill ${n.paid ? "ok" : "warn"}`}>{n.paid ? "Remunerada" : "No remunerada"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </AppShell>
  );
}
