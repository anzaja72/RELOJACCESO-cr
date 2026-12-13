"use client";

import { useCallback, useEffect, useState } from "react";
import { Clock, Download, Pencil, Plus, Tablet } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { SiteHoursEditor, bogotaToday, summarizeWeek } from "@/components/site-hours-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, stores } from "@/lib/api-client";
import { getSessionUser } from "@/lib/client-session";
import { useSessionRole } from "@/lib/use-session";
import { ROLE_LABEL, scopeLabel, type CountryRow, type ZoneRow } from "@/lib/scope-label";
import type { Employee, Site, Terminal } from "@/lib/types";

const TIMEZONES = ["America/Bogota", "America/Costa_Rica", "America/Panama", "America/Guayaquil", "America/Lima", "America/Mexico_City"];

type Data = {
  sites: Site[];
  zones: ZoneRow[];
  countries: CountryRow[];
  employees: Employee[];
  terminals: Terminal[];
};

// País → región → sede → tablets, solo con lo que el usuario puede ver. El superadmin también
// crea y edita regiones y sedes y es el único que agrega tablets; los gerentes pueden revocar las de su alcance.
async function fetchAll() {
  const [s, p, t, h] = await Promise.all([
    api.mySites(),
    api.people(false),
    api.terminals(),
    stores.currentSiteHours().catch(() => ({ current: {} as Awaited<ReturnType<typeof stores.currentSiteHours>>["current"] })),
  ]);
  return { s, p, t, h };
}

export default function StructurePage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const role = useSessionRole();
  const [zoneForm, setZoneForm] = useState({ name: "", countryId: "" });
  const [siteForm, setSiteForm] = useState({ code: "", name: "", city: "", zoneId: "", timezone: "" });
  const [editing, setEditing] = useState<{ id: string; name: string; city: string; zoneId: string; timezone: string } | null>(null);
  const [tzTouched, setTzTouched] = useState(false);
  // Diseño «Tiendas» (dic-2026): tabla con filtros, panel de horarios y alta guiada en tres pasos.
  const [zoneF, setZoneF] = useState("");
  const [cityF, setCityF] = useState("");
  const [query, setQuery] = useState("");
  const [wizard, setWizard] = useState(false);
  const [step, setStep] = useState(1);
  const [extra, setExtra] = useState({ opensHm: "", closesHm: "", tablet: "" });
  const [hoursSite, setHoursSite] = useState("");
  // Horario vigente hoy de cada tienda (por día de la semana, 7-dic-2026).
  const [weekHours, setWeekHours] = useState<Awaited<ReturnType<typeof stores.currentSiteHours>>["current"]>({});
  const [zoneOpen, setZoneOpen] = useState(false);
  const [countryOpen, setCountryOpen] = useState(false);
  const [countryForm, setCountryForm] = useState({ id: "", code: "", name: "", timezone: "America/Bogota" });

  const isSuper = role === "superadmin";
  const isApprover = isSuper || role === "zone_manager" || role === "site_manager";

  const apply = useCallback((r: Awaited<ReturnType<typeof fetchAll>>) => {
    setData({ ...r.s, employees: r.p.employees, terminals: r.t.terminals });
    setWeekHours(r.h.current);
    // Turnos enlaza aquí con ?hours=<tienda> para cambiar el horario de esa tienda.
    const wanted = new URLSearchParams(window.location.search).get("hours");
    if (wanted && r.s.sites.some((x) => x.id === wanted)) setHoursSite((cur) => cur || wanted);
    setError(null);
  }, []);

  const load = useCallback(async () => {
    try {
      apply(await fetchAll());
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cargar");
    }
  }, [apply]);

  useEffect(() => {
    let alive = true;
    fetchAll()
      .then((r) => alive && apply(r))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudo cargar"));
    return () => {
      alive = false;
    };
  }, [apply]);

  async function run(action: () => Promise<unknown>, done: string) {
    setError(null);
    setStatus(null);
    try {
      await action();
      setStatus(done);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo completar la acción");
    }
  }

  const user = typeof window === "undefined" ? null : getSessionUser();
  const countOf = (siteId: string) => data?.employees.filter((e) => e.siteId === siteId).length ?? 0;
  // Las revocadas ya no pueden marcar: no se muestran ni cuentan.
  const tabletsOf = (siteId: string) => data?.terminals.filter((t) => t.siteId === siteId && !t.revoked) ?? [];
  const zoneName = (id?: string | null) => data?.zones.find((z) => z.id === id)?.name ?? "—";
  const timezoneOfZone = (zoneId: string) => {
    const zone = data?.zones.find((z) => z.id === zoneId);
    return data?.countries.find((c) => c.id === zone?.country_id)?.timezone || "";
  };
  const zoneLabel = (z: ZoneRow) => {
    const country = data?.countries.find((c) => c.id === z.country_id);
    return country?.name ? `${z.name} · ${country.name}` : z.name;
  };
  const q = query.trim().toLowerCase();
  const sites = (data?.sites ?? []).filter(
    (s) =>
      (!zoneF || s.zoneId === zoneF) &&
      (!cityF || s.city === cityF) &&
      (!q || `${s.name} ${s.code} ${s.city}`.toLowerCase().includes(q)),
  );
  const cities = [...new Set((data?.sites ?? []).filter((s) => !zoneF || s.zoneId === zoneF).map((s) => s.city))].sort();
  const canHours = isSuper || role === "hr" || role === "zone_manager";
  const STEPS = ["Ubicación", "Operación", "Biometría"];

  function exportCsv() {
    const rows = [
      ["Tienda", "Código", "Región", "Ciudad", "Colaboradores", "Tablets", "Apertura", "Cierre"],
      ...sites.map((s) => [s.name, s.code, zoneName(s.zoneId), s.city, String(countOf(s.id)), String(tabletsOf(s.id).length), s.opensHm ?? "", s.closesHm ?? ""]),
    ];
    const csv = "\ufeff" + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = href;
    a.download = "tiendas.csv";
    a.click();
    URL.revokeObjectURL(href);
  }

  function openWizard() {
    const zoneId = zoneF || data?.zones[0]?.id || "";
    setTzTouched(false);
    setSiteForm({ code: "", name: "", city: "", zoneId, timezone: timezoneOfZone(zoneId) });
    setExtra({ opensHm: "", closesHm: "", tablet: "" });
    setStep(1);
    setWizard(true);
  }

  async function createStore() {
    await run(async () => {
      const { site } = await api.createSite(siteForm);
      if (extra.opensHm && extra.closesHm) {
        // Tienda nueva: el mismo horario todos los días desde hoy; luego se ajusta por día en «Horarios».
        const days = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensHm: extra.opensHm, closesHm: extra.closesHm, closed: false }));
        await stores.setSiteWeekHours(site.id, bogotaToday(), days);
      }
      if (extra.tablet.trim()) await api.createTerminal({ siteId: site.id, label: extra.tablet.trim() });
      setWizard(false);
    }, `Tienda ${siteForm.name} creada.${extra.tablet.trim() ? " Active su tablet abriendo /kiosco en el equipo con el usuario kiosco de la tienda." : ""}`);
  }

  function pickHours(siteId: string) {
    setHoursSite(siteId);
    if (siteId) requestAnimationFrame(() => document.getElementById("horarios")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  return (
    <AppShell
      title="Tiendas"
      meta="Consulta y administra las sedes, horarios operativos, dispositivos biométricos y responsables de cada tienda."
      chips={<span className="count-chip"><i />{data?.sites.length ?? 0} tiendas</span>}
    >
      <div className="filter-bar">
        <label>
          Región
          <select className="native-select" value={zoneF} onChange={(e) => { setZoneF(e.target.value); setCityF(""); }}>
            <option value="">Todas las regiones</option>
            {data?.zones.map((z) => <option key={z.id} value={z.id}>{zoneLabel(z)}</option>)}
          </select>
        </label>
        <label>
          Ciudad
          <select className="native-select" value={cityF} onChange={(e) => setCityF(e.target.value)}>
            <option value="">Todas las ciudades</option>
            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="grow">
          Buscar
          <input className="search" placeholder="Buscar tienda, código o ciudad…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <Button variant="outline" onClick={exportCsv} disabled={sites.length === 0}>
          <Download className="size-4" /> Exportar
        </Button>
        {isSuper && (
          <>
            <Button variant="outline" onClick={() => { setCountryForm({ id: "", code: "", name: "", timezone: "America/Bogota" }); setCountryOpen(true); }}>
              <Plus className="size-4" /> Nuevo país
            </Button>
            <Button variant="outline" onClick={() => setZoneOpen(true)}>
              <Plus className="size-4" /> Región
            </Button>
            <Button onClick={openWizard}>
              <Plus className="size-4" /> Agregar tienda
            </Button>
          </>
        )}
      </div>
      {(error || status) && <p className={error ? "err-text" : "ok-text"} style={{ padding: "0 26px 10px" }}>{error ?? status}</p>}

      <div className="section" style={{ paddingTop: 0 }}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Tienda</th>
                <th>Código</th>
                <th>Región</th>
                <th>Ciudad</th>
                <th className="num">Colaboradores</th>
                <th>Tablets</th>
                <th>Horario</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {sites.map((site) => {
                const tablets = tabletsOf(site.id);
                const online = tablets.filter((t) => t.online).length;
                const isEditing = editing?.id === site.id;
                return (
                  <tr key={site.id}>
                    <td>
                      {isEditing && editing ? (
                        <div className="form" style={{ minWidth: 240 }}>
                          <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Nombre de la sede" />
                          <Input value={editing.city} onChange={(e) => setEditing({ ...editing, city: e.target.value })} aria-label="Ciudad" />
                          <select
                            className="native-select"
                            value={editing.zoneId}
                            onChange={(e) => {
                              const zoneId = e.target.value;
                              setEditing({ ...editing, zoneId, timezone: tzTouched ? editing.timezone : timezoneOfZone(zoneId) || editing.timezone });
                            }}
                            aria-label="Región"
                          >
                            {data?.zones.map((z) => <option key={z.id} value={z.id}>{zoneLabel(z)}</option>)}
                          </select>
                          <Input
                            value={editing.timezone}
                            onChange={(e) => { setTzTouched(true); setEditing({ ...editing, timezone: e.target.value }); }}
                            aria-label="Zona horaria"
                            list="site-timezones"
                            placeholder="America/Bogota"
                          />
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              onClick={() =>
                                void run(async () => {
                                  await api.updateSite(editing.id, { name: editing.name, city: editing.city, zoneId: editing.zoneId, timezone: editing.timezone });
                                  setEditing(null);
                                }, "Sede actualizada.")
                              }
                            >
                              Guardar
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setEditing(null)}>Cancelar</Button>
                          </div>
                        </div>
                      ) : (
                        <strong>{site.name}</strong>
                      )}
                    </td>
                    <td className="code-red">{site.code}</td>
                    <td>{zoneName(site.zoneId)}</td>
                    <td>{site.city}</td>
                    <td className="num">{countOf(site.id)}</td>
                    <td>
                      {tablets.length === 0 ? (
                        <span className="muted">Sin tablet</span>
                      ) : (
                        <div className="grid gap-1">
                          {tablets.map((t) => (
                            <span key={t.id} className="flex items-center gap-2">
                              <span className={`pill ${t.activated === false ? "warn" : t.online ? "ok" : "bad"}`}>
                                {t.label || t.id} · {t.activated === false ? "por activar" : t.online ? "en línea" : "sin conexión"}
                              </span>
                              {isApprover && (
                                <button
                                  type="button"
                                  className="link-btn"
                                  onClick={() => {
                                    const ok = window.confirm(
                                      `¿Revocar «${t.label || t.id}»? Deja de marcar de inmediato y no se puede volver a activar: ` +
                                        "para reemplazarla, el superadmin debe agregar otra tablet.",
                                    );
                                    if (ok) void run(() => api.revokeTerminal(t.id), `Tablet ${t.label || t.id} revocada.`);
                                  }}
                                >
                                  Revocar
                                </button>
                              )}
                            </span>
                          ))}
                          <small className="muted">{online} de {tablets.length} en línea</small>
                        </div>
                      )}
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {weekHours[site.id]?.days.length ? summarizeWeek(weekHours[site.id].days) : <span className="muted">sin definir</span>}
                      {weekHours[site.id]?.upcoming && (
                        <div className="muted" style={{ fontSize: 11 }}>Nuevo horario desde {weekHours[site.id].upcoming}</div>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-2">
                        {canHours && (
                          <Button variant="outline" size="sm" onClick={() => pickHours(site.id)}>
                            <Clock className="size-3.5" /> Horarios
                          </Button>
                        )}
                        {isSuper && !isEditing && (
                          <Button variant="outline" size="sm" onClick={() => { setTzTouched(false); setEditing({ id: site.id, name: site.name, city: site.city, zoneId: site.zoneId ?? "", timezone: site.timezone }); }}>
                            <Pencil className="size-3.5" /> Editar
                          </Button>
                        )}
                        {isSuper && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              const label = window.prompt(`Nombre de la nueva tablet de ${site.name}:`, `Tablet ${site.code}${tablets.length ? ` ${tablets.length + 1}` : ""}`);
                              if (label !== null) {
                                void run(
                                  () => api.createTerminal({ siteId: site.id, label }),
                                  `Tablet agregada a ${site.name}. Actívela abriendo /kiosco en el equipo con el usuario kiosco de la tienda.`,
                                );
                              }
                            }}
                          >
                            <Tablet className="size-3.5" /> Tablet
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {data && sites.length === 0 && (
                <tr><td colSpan={8} className="muted">{data.sites.length === 0 ? "Su perfil no tiene sedes asignadas." : "Ninguna tienda coincide con el filtro."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {canHours && (
        <div className="section" id="horarios">
          <h3>Horarios operativos de la tienda</h3>
          <p className="muted" style={{ marginBottom: 12 }}>
            Apertura y cierre de cada día de la semana, con la fecha desde la que rigen. Con ellos la malla de turnos calcula la
            cobertura obligatoria de gerente o coordinador y los muestra en cada columna de Turnos.
          </p>
          <div className="filter-bar" style={{ padding: 0, marginBottom: 12 }}>
            <label>
              Tienda
              <select className="native-select" value={hoursSite} onChange={(e) => pickHours(e.target.value)}>
                <option value="">Elegir tienda…</option>
                {(data?.sites ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          </div>
          {hoursSite && (
            <SiteHoursEditor
              key={hoursSite}
              siteId={hoursSite}
              siteName={data?.sites.find((x) => x.id === hoursSite)?.name ?? ""}
              canEdit={canHours}
              onSaved={() => void load()}
            />
          )}
        </div>
      )}

      <div className="section">
        <h3>Su alcance</h3>
        {user && data ? (
          <p>
            <strong>{ROLE_LABEL[user.role]}</strong> · {scopeLabel(user, data.sites, data.zones)}
          </p>
        ) : (
          <p className="muted">Inicie sesión para ver su alcance.</p>
        )}
        <p className="muted" style={{ marginTop: 8 }}>
          Superadmin y auditor ven todas las regiones; el gerente de zona, las sedes de su región; el gerente de sede y el operador, solo su sede.
          Solo el superadmin agrega países, regiones, tiendas y tablets. Cada tablet se activa abriendo /kiosco en el propio equipo con el usuario kiosco de su tienda.
        </p>
      </div>

      <datalist id="site-timezones">
        {TIMEZONES.map((tz) => <option key={tz} value={tz} />)}
      </datalist>

      {countryOpen && isSuper && data && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label={countryForm.id ? "Editar país" : "Nuevo país"} onClick={() => setCountryOpen(false)}>
          <div className="dialog-card" onClick={(e) => e.stopPropagation()}>
            <h2>{countryForm.id ? "Editar país" : "Nuevo país"}</h2>
            <p className="muted" style={{ marginBottom: 10 }}>El código ISO y el nombre no se pueden repetir. La zona horaria se propone al crear tiendas de sus regiones.</p>
            {data.countries.length > 0 && (
              <ul className="grid gap-1" style={{ marginBottom: 12 }}>
                {data.countries.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2">
                    <span>{c.name}{c.code ? ` (${c.code})` : ""}{c.timezone ? ` · ${c.timezone}` : ""}</span>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setCountryForm({ id: c.id, code: c.code ?? "", name: c.name, timezone: c.timezone || "America/Bogota" })}
                    >
                      Editar
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <Label>Código ISO</Label>
            <Input value={countryForm.code} maxLength={2} onChange={(e) => setCountryForm({ ...countryForm, code: e.target.value.toUpperCase() })} placeholder="CR" />
            <Label>Nombre</Label>
            <Input value={countryForm.name} onChange={(e) => setCountryForm({ ...countryForm, name: e.target.value })} placeholder="Costa Rica" />
            <Label>Zona horaria</Label>
            <Input value={countryForm.timezone} onChange={(e) => setCountryForm({ ...countryForm, timezone: e.target.value })} list="site-timezones" placeholder="America/Costa_Rica" />
            {error && <p className="err-text" role="alert">{error}</p>}
            <div className="dialog-actions">
              <Button variant="outline" onClick={() => setCountryOpen(false)}>Cancelar</Button>
              {countryForm.id && (
                <Button variant="outline" onClick={() => setCountryForm({ id: "", code: "", name: "", timezone: "America/Bogota" })}>Nuevo</Button>
              )}
              <Button
                disabled={!/^[A-Za-z]{2}$/.test(countryForm.code.trim()) || !countryForm.name.trim() || !countryForm.timezone.trim()}
                onClick={() =>
                  void run(async () => {
                    const body = { code: countryForm.code.trim(), name: countryForm.name.trim(), timezone: countryForm.timezone.trim() };
                    if (countryForm.id) await api.updateCountry(countryForm.id, body);
                    else await api.createCountry(body);
                    setCountryForm({ id: "", code: "", name: "", timezone: "America/Bogota" });
                    setCountryOpen(false);
                  }, countryForm.id ? "País actualizado." : "País creado.")
                }
              >
                {countryForm.id ? "Guardar país" : "Crear país"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {zoneOpen && isSuper && data && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Nueva región" onClick={() => setZoneOpen(false)}>
          <div className="dialog-card" onClick={(e) => e.stopPropagation()}>
            <h2>Nueva región</h2>
            <Label>Nombre</Label>
            <Input value={zoneForm.name} onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })} placeholder="Ej. Región Pacífico" />
            <Label>País</Label>
            <select className="native-select" value={zoneForm.countryId} onChange={(e) => setZoneForm({ ...zoneForm, countryId: e.target.value })}>
              <option value="">Elija un país</option>
              {data.countries.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.code ? ` (${c.code})` : ""}{c.timezone ? ` · ${c.timezone}` : ""}</option>
              ))}
            </select>
            <div className="dialog-actions">
              <Button variant="outline" onClick={() => setZoneOpen(false)}>Cancelar</Button>
              <Button
                disabled={!zoneForm.name.trim() || !zoneForm.countryId}
                onClick={() =>
                  void run(async () => {
                    await api.createZone(zoneForm);
                    setZoneForm({ name: "", countryId: "" });
                    setZoneOpen(false);
                  }, "Región creada.")
                }
              >
                Crear región
              </Button>
            </div>
          </div>
        </div>
      )}

      {wizard && isSuper && data && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Agregar tienda" onClick={() => setWizard(false)}>
          <div className="detail editor-card" onClick={(e) => e.stopPropagation()}>
            <div className="editor-head">
              <div>
                <h2>Agregar tienda</h2>
                <p className="muted">Completa los 3 pasos para habilitar la sede en Reloj CR. Haz clic en cualquier número para navegar.</p>
              </div>
              <Button variant="outline" onClick={() => setWizard(false)}>Cerrar</Button>
            </div>
            <div className="stepper" style={{ marginTop: 14 }}>
              {STEPS.map((label, i) => (
                <button key={label} type="button" className={`step ${step > i + 1 ? "done" : ""}`} aria-current={step === i + 1 ? "step" : undefined} onClick={() => setStep(i + 1)}>
                  <b>{i + 1}</b>
                  {label}
                </button>
              ))}
            </div>
            <p className="muted" style={{ marginTop: 10 }}>Paso {step} de 3 · {STEPS[step - 1]}</p>
            <div className="form" style={{ marginTop: 6 }}>
              {step === 1 && (
                <>
                  <h3 className="form-group-title">Identificación y ubicación</h3>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="field"><span>Código</span><Input value={siteForm.code} onChange={(e) => setSiteForm({ ...siteForm, code: e.target.value })} placeholder="BK-PDP" /></label>
                    <label className="field"><span>Nombre</span><Input value={siteForm.name} onChange={(e) => setSiteForm({ ...siteForm, name: e.target.value })} placeholder="BK Portal del Prado" /></label>
                    <label className="field"><span>Ciudad</span><Input value={siteForm.city} onChange={(e) => setSiteForm({ ...siteForm, city: e.target.value })} placeholder="Barranquilla" /></label>
                    <label className="field">
                      <span>Región</span>
                      <select
                        className="native-select"
                        value={siteForm.zoneId}
                        onChange={(e) => {
                          const zoneId = e.target.value;
                          setSiteForm({ ...siteForm, zoneId, timezone: tzTouched ? siteForm.timezone : timezoneOfZone(zoneId) || siteForm.timezone });
                        }}
                      >
                        <option value="">Elija una región</option>
                        {data.zones.map((z) => <option key={z.id} value={z.id}>{zoneLabel(z)}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>Zona horaria</span>
                      <Input
                        value={siteForm.timezone}
                        onChange={(e) => { setTzTouched(true); setSiteForm({ ...siteForm, timezone: e.target.value }); }}
                        list="site-timezones"
                        placeholder="America/Bogota"
                      />
                    </label>
                  </div>
                </>
              )}
              {step === 2 && (
                <>
                  <h3 className="form-group-title">Operación</h3>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="field"><span>Hora de apertura</span><Input type="time" value={extra.opensHm} onChange={(e) => setExtra({ ...extra, opensHm: e.target.value })} /></label>
                    <label className="field"><span>Hora de cierre</span><Input type="time" value={extra.closesHm} onChange={(e) => setExtra({ ...extra, closesHm: e.target.value })} /></label>
                  </div>
                  <p className="note-box">El horario define la cobertura obligatoria de gerente o coordinador en la malla de turnos. Aquí se pone el mismo para todos los días; después se ajusta por día en «Horarios». Se puede dejar para después.</p>
                </>
              )}
              {step === 3 && (
                <>
                  <h3 className="form-group-title">Dispositivos biométricos y marcación</h3>
                  <label className="field"><span>Nombre de la tablet (opcional)</span><Input value={extra.tablet} onChange={(e) => setExtra({ ...extra, tablet: e.target.value })} placeholder={`Tablet ${siteForm.code || "BK-PDP"}`} /></label>
                  <p className="note-box">La tablet se activa abriendo /kiosco en el equipo con el usuario kiosco de la tienda. La contraseña de ese usuario la entrega el administrador.</p>
                </>
              )}
              <div className="modal-foot">
                <span className="muted">Puedes cambiar de paso con los números; los datos se conservan.</span>
                <div className="flex gap-2">
                  {step > 1 && <Button variant="outline" onClick={() => setStep(step - 1)}>Anterior</Button>}
                  {step < 3 && <Button variant="outline" onClick={() => setStep(step + 1)}>Siguiente: {STEPS[step]}</Button>}
                  <Button
                    disabled={!siteForm.code.trim() || !siteForm.name.trim() || !siteForm.city.trim() || !siteForm.zoneId}
                    onClick={() => void createStore()}
                  >
                    Crear tienda
                  </Button>
                </div>
              </div>
              {error && <p className="err-text" role="alert">{error}</p>}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
