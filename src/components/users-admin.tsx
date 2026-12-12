"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type AppUser } from "@/lib/api-client";
import type { Site } from "@/lib/types";

/**
 * Gestión de usuarios de la app (solo superadmin): crear con contraseña generada, poner una contraseña nueva y
 * activar o desactivar. La contraseña se ve una sola vez; la app solo guarda su huella.
 */

const ROLES: Array<{ id: string; label: string; hint: string; scope: "all" | "zone" | "site" }> = [
  { id: "hr", label: "Recursos Humanos", hint: "Todas las tiendas: fichas, marcas y nómina.", scope: "all" },
  { id: "zone_manager", label: "Gerente de zona", hint: "Las tiendas de una zona: aprueba mallas y novedades.", scope: "zone" },
  { id: "site_manager", label: "Gerente de tienda", hint: "Una tienda: arma la malla y enrola.", scope: "site" },
  { id: "operator", label: "Coordinador", hint: "Una tienda: operación diaria y enrolamiento.", scope: "site" },
  { id: "auditor", label: "Auditor", hint: "Todas las tiendas, solo consulta.", scope: "all" },
  { id: "kiosk", label: "Kiosco (tablet de una tienda)", hint: "Solo activa la tablet en /kiosco; no entra a la app.", scope: "site" },
  { id: "superadmin", label: "Superadministrador", hint: "Todo el sistema. Cree solo los necesarios.", scope: "all" },
];
const roleLabel = (id: string) => ROLES.find((r) => r.id === id)?.label ?? id;

type Secret = { title: string; email: string; password: string };

export function UsersAdmin() {
  const [users, setUsers] = useState<AppUser[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [zones, setZones] = useState<Array<{ id: string; name: string }>>([]);
  const [form, setForm] = useState({ name: "", email: "", role: "site_manager", scopeId: "" });
  const [query, setQuery] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const [u, c] = await Promise.all([api.users(), api.catalogSites()]);
    setUsers(u.users);
    setSites(c.sites);
    setZones(c.zones ?? []);
  }

  useEffect(() => {
    let alive = true;
    Promise.all([api.users(), api.catalogSites()])
      .then(([u, c]) => {
        if (!alive) return;
        setUsers(u.users);
        setSites(c.sites);
        setZones(c.zones ?? []);
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudo cargar la lista de usuarios"));
    return () => {
      alive = false;
    };
  }, []);

  const role = ROLES.find((r) => r.id === form.role) ?? ROLES[0];
  const scopeName = (u: AppUser) => {
    if (u.scope_type === "all") return "Todas las tiendas";
    if (u.scope_type === "zone") return zones.find((z) => z.id === u.scope_id)?.name ?? u.scope_id ?? "—";
    const site = sites.find((s) => s.id === u.scope_id);
    return site ? `${site.code} · ${site.name}` : (u.scope_id ?? "—");
  };
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users
      .filter((u) => showInactive || u.active)
      .filter((u) => !q || `${u.name} ${u.email} ${roleLabel(u.role)}`.toLowerCase().includes(q))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "es"));
  }, [users, query, showInactive]);
  const inactive = users.filter((u) => !u.active).length;

  async function create() {
    setError(null);
    setBusy(true);
    try {
      const { user, password } = await api.createUser({ ...form, scopeId: role.scope === "all" ? null : form.scopeId || null });
      setSecret({ title: `Usuario creado: ${user.name}`, email: user.email, password });
      setCopied(false);
      setForm({ name: "", email: "", role: form.role, scopeId: form.scopeId });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo crear el usuario");
    } finally {
      setBusy(false);
    }
  }

  async function reset(u: AppUser) {
    if (!window.confirm(`¿Poner una contraseña nueva a ${u.name} (${u.email})?\n\nLa anterior deja de servir. La nueva se muestra una sola vez.`)) return;
    setRowError(null);
    try {
      const { password } = await api.resetUserPassword(u.id);
      setSecret({ title: `Contraseña nueva de ${u.name}`, email: u.email, password });
      setCopied(false);
    } catch (err) {
      setRowError({ id: u.id, text: err instanceof Error ? err.message : "No se pudo cambiar la contraseña" });
    }
  }

  async function toggle(u: AppUser) {
    const next = !u.active;
    if (!next && !window.confirm(`¿Desactivar a ${u.name} (${u.email})?\n\nNo podrá entrar a la app ni al asistente, y su sesión abierta se cierra. Se puede volver a activar.`)) return;
    setRowError(null);
    try {
      await api.setUserActive(u.id, next);
      await load();
    } catch (err) {
      setRowError({ id: u.id, text: err instanceof Error ? err.message : "No se pudo cambiar el estado" });
    }
  }

  async function copy() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret.password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const ready = form.name.trim().length >= 3 && form.email.includes("@") && (role.scope === "all" || Boolean(form.scopeId));

  return (
    <div className="users-admin">
      <h2 id="usuarios">Gestión de usuarios</h2>
      <p className="muted" style={{ marginTop: 4 }}>
        Cree los usuarios de la app con su perfil y su alcance. La contraseña se genera y se muestra <b>una sola vez</b>: entréguela
        por un canal privado, nunca por chat o correo abierto.
      </p>

      {secret && (
        <div className="notice ok users-secret" role="status">
          <strong>{secret.title}</strong>
          <span>
            Correo: <code>{secret.email}</code>
          </span>
          <span>
            Contraseña: <code className="users-password">{secret.password}</code>{" "}
            <Button variant="outline" size="sm" onClick={() => void copy()}>
              {copied ? "Copiada" : "Copiar"}
            </Button>
          </span>
          <small>No se volverá a mostrar. Entréguela junto con la dirección de la app; si se pierde, use «Nueva contraseña».</small>
          <div>
            <Button size="sm" onClick={() => setSecret(null)}>
              Listo, ya la entregué
            </Button>
          </div>
        </div>
      )}

      <div className="form" style={{ marginTop: 12 }}>
        <h3 className="form-group-title">Nuevo usuario</h3>
        <div className="grid grid-cols-2 gap-2">
          <label className="field">
            <span>Nombre completo</span>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ej.: Ana María Pérez" />
          </label>
          <label className="field">
            <span>Correo</span>
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="nombre.apellido@empresa.co" />
          </label>
          <label className="field">
            <span>Perfil</span>
            <select className="native-select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value, scopeId: "" })}>
              {ROLES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
            <small className="muted">{role.hint}</small>
          </label>
          {role.scope !== "all" ? (
            <label className="field">
              <span>{role.scope === "zone" ? "Zona" : "Tienda"}</span>
              <select className="native-select" value={form.scopeId} onChange={(e) => setForm({ ...form, scopeId: e.target.value })}>
                <option value="">Elegir…</option>
                {role.scope === "zone"
                  ? zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.name}
                      </option>
                    ))
                  : sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
              </select>
            </label>
          ) : (
            <div className="field">
              <span>Alcance</span>
              <p className="muted" style={{ margin: "8px 0 0" }}>Todas las tiendas</p>
            </div>
          )}
        </div>
        <div>
          <Button className="shade" disabled={!ready || busy} onClick={() => void create()}>
            {busy ? "Creando…" : "Crear usuario"}
          </Button>
        </div>
        {error && (
          <p className="err-text" role="alert">
            {error}
          </p>
        )}
      </div>

      <div className="toolbar" style={{ padding: "16px 0 8px", border: 0 }}>
        <Input className="search" style={{ maxWidth: 280 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por nombre, correo o perfil" />
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          Mostrar inactivos ({inactive})
        </label>
        <span className="muted" style={{ marginLeft: "auto", fontSize: 13 }}>
          {visible.length} de {users.length} usuarios
        </span>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Correo</th>
              <th>Perfil</th>
              <th>Alcance</th>
              <th>Estado</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {visible.map((u) => (
              <tr key={u.id}>
                <td>
                  <strong>{u.name}</strong>
                  {rowError?.id === u.id && (
                    <p className="err-text" role="alert" style={{ margin: "4px 0 0" }}>
                      {rowError.text}
                    </p>
                  )}
                </td>
                <td>{u.email}</td>
                <td>{roleLabel(u.role)}</td>
                <td>{scopeName(u)}</td>
                <td>{u.active ? <span className="pill ok">Activo</span> : <span className="pill bad">Inactivo</span>}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <Button variant="outline" size="sm" onClick={() => void reset(u)} disabled={!u.active}>
                    Nueva contraseña
                  </Button>{" "}
                  <Button variant="outline" size="sm" onClick={() => void toggle(u)}>
                    {u.active ? "Desactivar" : "Activar"}
                  </Button>
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  Ningún usuario con ese filtro.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
        Desactivar cierra la sesión abierta de esa persona en la app y en el asistente. Todo queda en Auditoría a nombre de quien lo hizo.
      </p>
    </div>
  );
}
