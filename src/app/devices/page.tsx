"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, RefreshCw, Tablet, WifiOff } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { usePermissions } from "@/lib/use-permissions";
import type { Site, Terminal } from "@/lib/types";
import { LOCALE, TIMEZONE } from "@/lib/config";

/**
 * Dispositivos y kioscos (diseño «Administración · Dispositivos», dic-2026): estado de sincronización de las
 * tablets de cada tienda. Crear tablets sigue en Tiendas (solo el superadmin).
 * Observaciones del 7-dic-2026: renombrar la tablet (superadmin y gerente de zona), IP pública y contraseña
 * del usuario kiosco de la tienda (solo superadmin; es la que se pide en /kiosco para activar un equipo).
 */

/** Contraseña aleatoria de 16 caracteres sin letras ni números ambiguos (0/O, 1/l/I). */
function randomPassword() {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}
const ago = (iso: string) => {
  if (!iso) return "nunca";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return "hace menos de 1 min";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
};

function device(ua: string) {
  if (!ua) return "—";
  if (/Android/i.test(ua)) return `Android${ua.match(/Android [\d.]+/)?.[0]?.replace("Android", "") ?? ""}`;
  if (/iPad|iPhone/i.test(ua)) return "iPad / iPhone";
  if (/CrOS/i.test(ua)) return "Chromebook";
  if (/Linux/i.test(ua)) return "Linux (Raspberry Pi o PC)";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Mac OS/i.test(ua)) return "Mac";
  return ua.slice(0, 40);
}

export default function DevicesPage() {
  const perms = usePermissions();
  const [terminals, setTerminals] = useState<Terminal[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string>("");
  const [kioskSites, setKioskSites] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  const [pwd, setPwd] = useState({ siteId: "", password: "", confirm: "", show: false });

  const load = useCallback(async () => {
    try {
      const [t, s] = await Promise.all([api.terminals(), api.mySites()]);
      setTerminals(t.terminals.filter((x) => !x.revoked));
      setKioskSites(t.kioskSites ?? []);
      setSites(s.sites);
      setCheckedAt(new Date().toLocaleTimeString(LOCALE, { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit" }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cargar");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([api.terminals(), api.mySites()])
      .then(([t, s]) => {
        if (!alive) return;
        setTerminals(t.terminals.filter((x) => !x.revoked));
        setKioskSites(t.kioskSites ?? []);
        setSites(s.sites);
        setCheckedAt(new Date().toLocaleTimeString(LOCALE, { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit" }));
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudo cargar"));
    return () => {
      alive = false;
    };
  }, []);

  const siteOf = (id: string) => sites.find((s) => s.id === id);
  // Revocar una tablet es del superadmin (la API lo vuelve a validar).
  const canRevoke = perms.role === "superadmin";
  // Renombrar: superadmin y gerente de zona (la API valida el alcance). La contraseña del kiosco, solo el superadmin.
  const canRename = perms.role === "superadmin" || perms.role === "zone_manager";
  const canKioskPassword = perms.role === "superadmin";
  const kioskSiteOptions = sites.filter((s) => kioskSites.includes(s.id));
  const online = terminals.filter((t) => t.online).length;
  const pending = terminals.filter((t) => t.activated === false).length;

  async function revoke(t: Terminal) {
    if (!window.confirm(`¿Revocar la tablet ${t.label || t.id}? Dejará de poder marcar hasta que se active otra.`)) return;
    try {
      await api.revokeTerminal(t.id);
      setStatus(`Tablet ${t.label || t.id} revocada.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo revocar");
    }
  }

  async function saveName() {
    if (!renaming) return;
    try {
      const res = await api.renameTerminal(renaming.id, renaming.label);
      setRenaming(null);
      setError(null);
      setStatus(`Nombre guardado: ${res.terminal.label}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo renombrar");
    }
  }

  async function saveKioskPassword() {
    const site = siteOf(pwd.siteId);
    if (!site) return setError("Elija la tienda.");
    if (pwd.password.length < 12) return setError("La contraseña debe tener al menos 12 caracteres.");
    if (pwd.password !== pwd.confirm) return setError("Las dos contraseñas no coinciden.");
    if (!window.confirm(`¿Cambiar la contraseña del kiosco de ${site.name}? Las tablets ya activadas siguen marcando; la nueva se usa al activar un equipo.`)) return;
    try {
      await api.setKioskPassword(site.id, pwd.password);
      setPwd({ siteId: "", password: "", confirm: "", show: false });
      setError(null);
      setStatus(`Contraseña del kiosco de ${site.name} cambiada. Entréguela a la tienda por un canal seguro; aquí no se vuelve a mostrar.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cambiar la contraseña");
    }
  }

  return (
    <AppShell
      title="Dispositivos y kioscos"
      meta="Monitoreo de las tablets de marcación de cada tienda: estado de sincronización y vinculación."
      chips={
        <span className="count-chip">
          <i />
          {terminals.length} tablets
        </span>
      }
      actions={
        <Button onClick={() => void load()}>
          <RefreshCw className="size-4" /> Sincronizar estado
        </Button>
      }
    >
      <div className="kpi-row">
        <div className="kpi">
          <div><small>En línea</small><strong>{online}</strong><em>reportaron en los últimos minutos</em></div>
          <span className="kpi-icon"><Tablet className="size-5" /></span>
        </div>
        <div className={`kpi ${terminals.length - online - pending > 0 ? "alert" : ""}`}>
          <div><small>Sin conexión</small><strong>{terminals.length - online - pending}</strong><em>revise internet y que la pestaña siga abierta</em></div>
          <span className="kpi-icon"><WifiOff className="size-5" /></span>
        </div>
        <div className="kpi">
          <div><small>Por activar</small><strong>{pending}</strong><em>creadas y aún sin vincular en un equipo</em></div>
          <span className="kpi-icon"><RefreshCw className="size-5" /></span>
        </div>
      </div>
      {(error || status) && <p className={error ? "err-text" : "ok-text"} style={{ padding: "12px 26px 0" }}>{error ?? status}</p>}
      <div className="section">
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Tablet</th>
                <th>Tienda / zona</th>
                <th>Dispositivo</th>
                <th title="IP de internet desde la que se conecta la tablet (la de la red de la tienda)">IP pública</th>
                <th>Última sincronización</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {terminals.map((t) => {
                const site = siteOf(t.siteId);
                return (
                  <tr key={t.id}>
                    <td className="mono">
                      {renaming?.id === t.id ? (
                        <form
                          className="inline-edit"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void saveName();
                          }}
                        >
                          <Input
                            autoFocus
                            maxLength={60}
                            value={renaming.label}
                            aria-label="Nombre de la tablet"
                            onChange={(e) => setRenaming({ id: t.id, label: e.target.value })}
                          />
                          <Button type="submit" size="sm">Guardar</Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => setRenaming(null)}>Cancelar</Button>
                        </form>
                      ) : (
                        <>
                          <strong>{t.label || t.id}</strong>
                          {canRename && (
                            <div>
                              <button type="button" className="link-button" onClick={() => setRenaming({ id: t.id, label: t.label })}>
                                Renombrar
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    <td>
                      <strong>{site?.name ?? t.siteId}</strong>
                      <div className="muted" style={{ fontSize: 11.5 }}>{site?.city ?? ""}</div>
                    </td>
                    <td>{device(t.userAgent)}</td>
                    <td className="mono">{t.lastIp ?? "—"}</td>
                    <td className="mono" style={{ color: t.online ? undefined : "var(--primary)" }}>{t.activated === false ? "—" : ago(t.lastSeen)}</td>
                    <td>
                      {t.activated === false ? (
                        <span className="pill warn">Por activar</span>
                      ) : t.online ? (
                        <span className="pill ok">En línea</span>
                      ) : (
                        <span className="pill bad">Sin conexión</span>
                      )}
                    </td>
                    <td>
                      {canRevoke ? <Button variant="outline" size="sm" onClick={() => void revoke(t)}>Revocar</Button> : <span className="muted">—</span>}
                    </td>
                  </tr>
                );
              })}
              {terminals.length === 0 && (
                <tr><td colSpan={7} className="muted">No hay tablets registradas en su alcance. Se crean en Operación › Tiendas.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {checkedAt && <p className="muted" style={{ marginTop: 10 }}>Estado consultado a las {checkedAt}. Una tablet en línea reporta cada pocos segundos.</p>}
        <p className="muted" style={{ marginTop: 4 }}>
          IP pública: la de internet de la tienda, vista por el servidor en el último reporte. La IP interna del equipo
          (192.168.x.x) no es visible para una aplicación web.
        </p>
      </div>
      {canKioskPassword && (
        <div className="section">
          <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <KeyRound className="size-4" /> Contraseña del kiosco de la tienda
          </h3>
          <p className="muted" style={{ marginBottom: 10 }}>
            Es la contraseña que se escribe en /kiosco para activar una tablet de la tienda. Las tablets ya activadas siguen
            marcando con normalidad; solo cambia lo que se pide al activar un equipo nuevo o reemplazado.
          </p>
          {kioskSiteOptions.length === 0 ? (
            <p className="muted">Ninguna tienda tiene usuario de kiosco todavía.</p>
          ) : (
            <form
              className="filter-bar"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                void saveKioskPassword();
              }}
            >
              <label>
                Tienda
                <select className="native-select" value={pwd.siteId} onChange={(e) => setPwd({ ...pwd, siteId: e.target.value })}>
                  <option value="">Elija la tienda…</option>
                  {kioskSiteOptions.map((s) => (
                    <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Nueva contraseña
                <Input
                  type={pwd.show ? "text" : "password"}
                  autoComplete="new-password"
                  minLength={12}
                  value={pwd.password}
                  onChange={(e) => setPwd({ ...pwd, password: e.target.value })}
                />
              </label>
              <label>
                Repetir
                <Input
                  type={pwd.show ? "text" : "password"}
                  autoComplete="new-password"
                  value={pwd.confirm}
                  onChange={(e) => setPwd({ ...pwd, confirm: e.target.value })}
                />
              </label>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const p = randomPassword();
                  setPwd({ ...pwd, password: p, confirm: p, show: true });
                }}
              >
                Generar
              </Button>
              <Button type="submit" disabled={!pwd.siteId || !pwd.password}>Cambiar contraseña</Button>
            </form>
          )}
          <p className="muted" style={{ marginTop: 8 }}>Mínimo 12 caracteres. «Generar» crea una segura y la muestra para copiarla antes de guardar.</p>
        </div>
      )}
    </AppShell>
  );
}
