"use client";

import { useEffect, useMemo, useState } from "react";
import { Bot, RefreshCw, Send } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AiWidgets } from "@/components/ai-widgets";
import { api } from "@/lib/api-client";
import type { Widget } from "@/lib/ai-widgets";
import type { Site } from "@/lib/types";

const HINTS = [
  "¿Quiénes están presentes hoy?",
  "¿Hay atrasos en R01?",
  "¿Qué terminales están offline?",
  "¿Hubo correcciones hoy?",
  "¿Falló alguna sincronización?",
];

type Country = { id: string; name: string; code: string };
type Zone = { id: string; name: string; country_id: string };

export default function AiPage() {
  const [sites, setSites] = useState<Site[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [countryId, setCountryId] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [siteId, setSiteId] = useState("");
  const [question, setQuestion] = useState(HINTS[0]);
  const [log, setLog] = useState<Array<{ q: string; a: string; cites: string; source: string; widgets: Widget[]; fellBack: boolean }>>([]);
  const [briefing, setBriefing] = useState<Array<{ text: string; href: string }>>([]);
  const [briefMeta, setBriefMeta] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);

  // Segundos transcurridos mientras el modelo trabaja, para que se vea que la solicitud sigue viva.
  useEffect(() => {
    if (!pending) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [pending]);

  useEffect(() => {
    void api.catalog().then((cat) => {
      setSites(cat.sites);
      setCountries((cat.countries as Country[]) || []);
      setZones((cat.zones as Zone[]) || []);
    });
  }, []);

  const visibleZones = useMemo(
    () => zones.filter((z) => !countryId || z.country_id === countryId),
    [zones, countryId],
  );
  const visibleSites = useMemo(
    () =>
      sites.filter((s) => {
        if (countryId && s.countryId !== countryId) return false;
        if (zoneId && s.zoneId !== zoneId) return false;
        return true;
      }),
    [sites, countryId, zoneId],
  );

  function region() {
    return {
      siteId: siteId || undefined,
      countryId: countryId || undefined,
      zoneId: zoneId || undefined,
    };
  }

  async function ask(q = question) {
    setBusy(true);
    setPending(q);
    setError(null);
    try {
      const res = await api.chat({ question: q, ...region() });
      setLog((prev) => [
        {
          q,
          a: res.answer,
          cites: res.cites.map((c) => `${c.type}:${c.id}`).join(" · "),
          source: res.source,
          widgets: res.widgets ?? [],
          fellBack: res.source === "canned" && !!res.llm && res.llm.provider !== "none",
        },
        ...prev,
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo preguntar");
    } finally {
      setPending(null);
      setBusy(false);
    }
  }

  async function brief() {
    setBusy(true);
    setPending("briefing del día");
    try {
      const res = await api.briefing(undefined, siteId || undefined, countryId || undefined, zoneId || undefined);
      setBriefing(res.briefing.bullets);
      setBriefMeta(`${res.briefing.source} · ${res.llm.provider}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo generar");
    } finally {
      setPending(null);
      setBusy(false);
    }
  }

  // Diseño «Asistente IA» (dic-2026): conversación con burbujas y panel lateral con el resumen del día.
  const chat = [...log].reverse();
  return (
    <AppShell
      title="Asistente IA"
      meta="Consulta presentes, atrasos, ausencias, horas, tablets, sincronización y correcciones conversando. No aconseja sanciones."
      chips={<span className="tag-chip" style={{ marginLeft: 0 }}>Agente en línea</span>}
      actions={
        <Button variant="outline" onClick={() => { setLog([]); setQuestion(""); }}>
          <RefreshCw className="size-4" /> Nueva consulta
        </Button>
      }
    >
      <div className="filter-bar">
        <label>
          País
          <select
            className="native-select"
            value={countryId}
            onChange={(e) => {
              setCountryId(e.target.value);
              setZoneId("");
              setSiteId("");
            }}
          >
            <option value="">Todos</option>
            {countries.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <label>
          Zona
          <select
            className="native-select"
            value={zoneId}
            onChange={(e) => {
              setZoneId(e.target.value);
              setSiteId("");
            }}
          >
            <option value="">Todas</option>
            {visibleZones.map((z) => (
              <option key={z.id} value={z.id}>{z.name}</option>
            ))}
          </select>
        </label>
        <label>
          Tienda
          <select className="native-select" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            <option value="">Todas</option>
            {visibleSites.map((s) => (
              <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="err-text" style={{ padding: "0 26px 10px" }}>{error}</p>}
      <div className="ai-layout">
        <section className="ai-chat">
          <div className="ai-quick">
            <span className="muted">Consultas rápidas</span>
            {HINTS.map((h) => (
              <button key={h} type="button" disabled={busy} onClick={() => { setQuestion(h); void ask(h); }}>
                {h}
              </button>
            ))}
          </div>
          <div className="ai-messages">
            <div className="bubble bot">
              <span className="bubble-avatar"><Bot className="size-4" /></span>
              <div>
                <small>Agente Reloj CR · ahora</small>
                <p>
                  Hola. Puedo consultar al instante presentes, atrasos, ausencias, horas, tablets y correcciones de las tiendas de su alcance. Sin
                  clave de IA respondo con listas fijas; con una clave configurada redacto sobre los mismos datos. ¿Qué necesita revisar?
                </p>
              </div>
            </div>
            {chat.map((item, i) => (
              <div key={`${item.q}-${i}`} className="bubble-pair">
                <div className="bubble user"><p>{item.q}</p></div>
                <div className="bubble bot">
                  <span className="bubble-avatar"><Bot className="size-4" /></span>
                  <div>
                    <small>Agente Reloj CR · {item.source}</small>
                    <p style={{ whiteSpace: "pre-wrap" }}>{item.a}</p>
                    <AiWidgets widgets={item.widgets} />
                    {item.cites ? <small className="muted">Citas: {item.cites}</small> : null}
                    {item.fellBack && <p className="err-text">El modelo no respondió a tiempo; se muestra la respuesta básica. Intente de nuevo.</p>}
                  </div>
                </div>
              </div>
            ))}
            {pending && (
              <div className="bubble bot" role="status" aria-live="polite">
                <span className="bubble-avatar"><span className="spinner spinner-sm" aria-hidden="true" /></span>
                <div>
                  <small>Consultando… {elapsed} s</small>
                  <p>Analizando los datos de «{pending}». Puede tardar hasta un minuto; no cierre esta pantalla.</p>
                </div>
              </div>
            )}
          </div>
          <form
            className="ai-input"
            onSubmit={(e) => {
              e.preventDefault();
              if (question.trim()) void ask();
            }}
          >
            <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Escriba su pregunta…" />
            <Button type="submit" disabled={busy || !question.trim()}>
              Enviar <Send className="size-4" />
            </Button>
          </form>
        </section>
        <aside className="ai-side">
          <div className="ai-card-box">
            <h3>Resumen del día</h3>
            <p className="muted">{briefMeta || "Cinco viñetas con enlaces a los reportes."}</p>
            {briefing.length > 0 && (
              <ol>
                {briefing.map((b) => (
                  <li key={b.text}>
                    {b.text} <a href={b.href}>abrir</a>
                  </li>
                ))}
              </ol>
            )}
            <Button variant="outline" disabled={busy} onClick={() => void brief()}>
              Generar resumen del día
            </Button>
          </div>
          <div className="ai-card-box">
            <h3>¿Qué puede pedirle al agente?</h3>
            <ul>
              <li>Presentes, ausentes y tardanzas de hoy por tienda.</li>
              <li>Tablets sin conexión y marcaciones pendientes de sincronizar.</li>
              <li>Correcciones de marcación y novedades del período.</li>
              <li>Comparativos entre tiendas y zonas, con gráficos y citas a los registros.</li>
            </ul>
          </div>
        </aside>
      </div>
    </AppShell>
  );
}
