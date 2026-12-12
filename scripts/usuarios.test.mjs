/**
 * Usuarios de la app desde Ajustes (superadmin): crear con contraseña generada, contraseña nueva,
 * activar/desactivar y que la sesión de un usuario desactivado deje de valer.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "reloj-usuarios-"));
const D = await import("@/lib/db");
const { verifyPassword } = await import("@/lib/session");
const { seedTiendas } = await import("../scripts/seed-tiendas.mjs");
seedTiendas(D.getDb(), { password: "prueba-no-productiva-1" });

const admin = { id: "usr_admin", email: "admin@reloj.cr" };
const hashOf = (id) => D.getDb().prepare("SELECT password_hash FROM users WHERE id = ?").get(id).password_hash;
const events = (type) => D.getDb().prepare("SELECT payload FROM events WHERE type = ?").all(type).map((r) => r.payload);

test("crea un gerente de tienda con contraseña generada que sirve para entrar y no queda en la auditoría", () => {
  const { user, password } = D.createUser({ email: " Ana.Perez@Empresa.co ", name: "Ana   Pérez Ruiz", role: "site_manager", scopeId: "site_baq_bv" }, admin.email);
  assert.equal(user.email, "ana.perez@empresa.co");
  assert.equal(user.name, "Ana Pérez Ruiz");
  assert.equal(user.scope_type, "site");
  assert.equal(user.scope_id, "site_baq_bv");
  assert.equal(user.active, 1);
  assert.equal(password.length, 16);
  assert.ok(verifyPassword(password, hashOf(user.id)));
  const ev = events("user.created").at(-1);
  assert.ok(ev.includes("ana.perez@empresa.co") && ev.includes(admin.email));
  assert.ok(!ev.includes(password), "la contraseña nunca va a la auditoría");
});

test("el alcance sale del perfil y se valida", () => {
  assert.equal(D.createUser({ email: "rrhh2@empresa.co", name: "Recursos Humanos Dos", role: "hr", scopeId: "site_baq_bv" }, admin.email).user.scope_type, "all");
  assert.equal(D.createUser({ email: "zona2@empresa.co", name: "Gerente Zona Dos", role: "zone_manager", scopeId: "zone_caribe" }, admin.email).user.scope_type, "zone");
  assert.equal(D.createUser({ email: "kiosco.x@empresa.co", name: "Kiosco Buenavista", role: "kiosk", scopeId: "site_baq_bv" }, admin.email).user.scope_type, "site");
  assert.throws(() => D.createUser({ email: "z@empresa.co", name: "Sin Zona", role: "zone_manager" }, admin.email), /Elija la zona/);
  assert.throws(() => D.createUser({ email: "t@empresa.co", name: "Tienda Mala", role: "site_manager", scopeId: "site_no" }, admin.email), /no existe/);
  assert.throws(() => D.createUser({ email: "x@empresa.co", name: "Perfil Malo", role: "jefe" }, admin.email), /perfil válido/);
  assert.throws(() => D.createUser({ email: "sin-arroba", name: "Correo Malo", role: "hr" }, admin.email), /correo no es válido/);
  assert.throws(
    () => D.createUser({ email: "ANA.PEREZ@empresa.co", name: "Repetida", role: "hr" }, admin.email),
    (e) => e.status === 409 && /Ya existe un usuario/.test(e.message),
  );
});

test("contraseña nueva: la anterior deja de servir y la nueva sí", () => {
  const { user, password: first } = D.createUser({ email: "coord@empresa.co", name: "Coordinador Prueba", role: "operator", scopeId: "site_baq_ap" }, admin.email);
  const { password: second } = D.resetUserPassword(user.id, admin.email);
  assert.notEqual(first, second);
  assert.ok(!verifyPassword(first, hashOf(user.id)));
  assert.ok(verifyPassword(second, hashOf(user.id)));
  assert.ok(!events("user.password_reset").at(-1).includes(second));
  assert.throws(() => D.resetUserPassword("usr_no_existe", admin.email), (e) => e.status === 404);
});

test("desactivar marca la sesión como inválida; no se puede desactivar a sí mismo ni al último superadmin", () => {
  const { user } = D.createUser({ email: "sale@empresa.co", name: "Persona Que Sale", role: "site_manager", scopeId: "site_baq_bv" }, admin.email);
  // readActor (src/lib/auth.ts) rechaza la sesión cuando userActiveState es false; el flujo HTTP se prueba en la app.
  assert.equal(D.userActiveState(user.id), true);
  assert.equal(D.setUserActive(user.id, false, admin).active, 0);
  assert.equal(D.userActiveState(user.id), false, "la sesión ya no vale");
  assert.equal(D.setUserActive(user.id, true, admin).active, 1);
  assert.equal(D.userActiveState(user.id), true);
  assert.equal(D.userActiveState("api_key"), null, "la clave de integración no es un usuario");
  assert.ok(events("user.deactivated").some((e) => e.includes("sale@empresa.co")));
  assert.throws(() => D.setUserActive(admin.id, false, admin), /propio usuario/);
  const supers = D.getDb().prepare("SELECT id FROM users WHERE role = 'superadmin' AND active = 1").all();
  if (supers.length === 1) assert.throws(() => D.setUserActive(supers[0].id, false, { id: "otro", email: "otro@x" }), /al menos un superadmin/);
});
