/**
 * Tablets: solo el superadmin las crea; activar en /kiosco solo ocupa una tablet ya creada y nunca crea otra.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "reloj-terminals-"));
const { activateTerminal, createTerminal, getDb, heartbeat, listTerminals, revokeTerminal, terminalTokenActive, TerminalUnavailableError } =
  await import("@/lib/db");
const { seedTiendas } = await import("../scripts/seed-tiendas.mjs");
seedTiendas(getDb(), { password: "prueba-no-productiva-1" });

const activar = (siteId, previousId) =>
  activateTerminal({ siteId, userAgent: "Android tablet", activatedBy: "kiosco@test", previousId });
const vigentes = (siteId) => listTerminals().filter((t) => t.siteId === siteId && !t.revoked);
const sinTablet = (fn) => assert.throws(fn, (e) => e instanceof TerminalUnavailableError);

test("sin tablets creadas por el superadmin no se puede activar", () => {
  sinTablet(() => activar("site_baq_bv"));
  assert.equal(listTerminals().length, 0, "no se crea nada");
});

test("el latido nunca crea tablets", () => {
  heartbeat({ id: "inventada", siteId: "site_baq_bv", userAgent: "x", path: "/kiosk" });
  assert.equal(listTerminals().length, 0);
});

test("el superadmin crea una tablet, queda sin activar y el primer equipo la ocupa", () => {
  const t = createTerminal({ siteId: "site_baq_bv", label: "Tablet caja", by: "admin@test" });
  assert.equal(t.activated, false);
  assert.equal(t.online, false);
  const a = activar("site_baq_bv");
  assert.equal(a.terminalId, t.id);
  assert.ok(terminalTokenActive(t.id, a.tokenId));
  const [now] = vigentes("site_baq_bv");
  assert.equal(now.activated, true);
  assert.equal(now.label, "Tablet caja", "conserva el nombre que puso el superadmin");
});

test("con una sola tablet, activar en otro equipo la reemplaza y el anterior deja de marcar", () => {
  const [t] = vigentes("site_baq_bv");
  const before = getDb().prepare("SELECT token_id FROM terminals WHERE id = ?").get(t.id).token_id;
  const b = activar("site_baq_bv"); // otro navegador: no conoce el id
  assert.equal(b.terminalId, t.id);
  assert.equal(listTerminals().filter((x) => x.siteId === "site_baq_bv").length, 1, "no se crea otra");
  assert.ok(!terminalTokenActive(t.id, before), "el equipo anterior queda fuera");
  assert.ok(terminalTokenActive(t.id, b.tokenId));
});

test("con varias tablets en uso, un equipo nuevo no reemplaza ninguna; el que ya la tenía sí la recupera", () => {
  const [uno] = vigentes("site_baq_bv");
  createTerminal({ siteId: "site_baq_bv", by: "admin@test" });
  const dos = activar("site_baq_bv"); // ocupa la nueva, que estaba libre
  assert.notEqual(dos.terminalId, uno.id);
  sinTablet(() => activar("site_baq_bv"));
  assert.equal(activar("site_baq_bv", uno.id).terminalId, uno.id, "el navegador que la tenía la recupera");
  assert.equal(vigentes("site_baq_bv").length, 2);
});

test("una tablet revocada no se vuelve a activar, ni desde el equipo que la tenía", () => {
  const [uno, dos] = vigentes("site_baq_bv");
  revokeTerminal(uno.id, "gerente@test");
  revokeTerminal(dos.id, "gerente@test");
  sinTablet(() => activar("site_baq_bv", uno.id));
  assert.equal(vigentes("site_baq_bv").length, 0);
  assert.equal(listTerminals().filter((x) => x.siteId === "site_baq_bv").length, 2, "no se crean nuevas");
});

test("una tablet de otra tienda no se ocupa", () => {
  const bv = createTerminal({ siteId: "site_baq_bv", by: "admin@test" });
  sinTablet(() => activar("site_baq_ap", bv.id));
  assert.equal(vigentes("site_baq_ap").length, 0);
});

// Observaciones del 7-dic-2026: nombre de la tablet, IP pública y contraseña del usuario kiosco.
const { renameTerminal, setKioskPassword, sitesWithKioskUser } = await import("@/lib/db");
const { clientIp } = await import("@/lib/client-ip");
const { hashPassword, verifyPassword } = await import("@/lib/session");

test("renombrar conserva la vinculación y queda en el registro de eventos", () => {
  const t = createTerminal({ siteId: "site_baq_ap", label: "Tablet AP", by: "admin@test" });
  const a = activar("site_baq_ap");
  const r = renameTerminal(t.id, "  Caja   principal ", "ivan@test");
  assert.equal(r.label, "Caja principal");
  assert.ok(terminalTokenActive(t.id, a.tokenId), "sigue activada");
  assert.ok(getDb().prepare("SELECT 1 FROM events WHERE type = 'terminal.renamed'").get());
  assert.throws(() => renameTerminal(t.id, " x ", "ivan@test"), /al menos 2/);
  assert.equal(renameTerminal("no-existe", "Algo", "ivan@test"), null);
  // Activar de nuevo sin nombre no borra el que se puso.
  activar("site_baq_ap", t.id);
  assert.equal(listTerminals().find((x) => x.id === t.id).label, "Caja principal");
});

test("el latido guarda la IP pública y un latido sin IP no la borra", () => {
  const t = vigentes("site_baq_ap")[0];
  heartbeat({ id: t.id, siteId: "site_baq_ap", userAgent: "Android", path: "/kiosk", ip: "181.50.12.7" });
  assert.equal(listTerminals().find((x) => x.id === t.id).lastIp, "181.50.12.7");
  heartbeat({ id: t.id, siteId: "site_baq_ap", userAgent: "Android", path: "/kiosk", ip: null });
  assert.equal(listTerminals().find((x) => x.id === t.id).lastIp, "181.50.12.7");
});

test("clientIp toma la primera IP del proxy y descarta valores raros", () => {
  const req = (h) => new Request("http://x/", { headers: h });
  assert.equal(clientIp(req({ "x-forwarded-for": "181.50.12.7, 10.0.0.2" })), "181.50.12.7");
  assert.equal(clientIp(req({ "x-real-ip": "::ffff:190.1.2.3" })), "190.1.2.3");
  assert.equal(clientIp(req({ "x-forwarded-for": "<script>" })), null);
  assert.equal(clientIp(req({})), null);
});

test("contraseña del kiosco: cambia la del usuario kiosco de esa tienda y no toca las demás", () => {
  const insert = getDb().prepare(
    `INSERT INTO users (id,email,name,role,scope_type,scope_id,password_hash,totp_secret,totp_enabled,active,created_at)
     VALUES (?,?,?,'kiosk','site',?,?,NULL,0,1,?)`,
  );
  insert.run("usr_k_ap", "kiosco.ap@test", "Kiosco AP", "site_baq_ap", hashPassword("vieja-clave-ap-123"), new Date().toISOString());
  insert.run("usr_k_bv", "kiosco.bv@test", "Kiosco BV", "site_baq_bv", hashPassword("vieja-clave-bv-123"), new Date().toISOString());
  assert.deepEqual(sitesWithKioskUser().sort(), ["site_baq_ap", "site_baq_bv"]);
  assert.throws(() => setKioskPassword("site_baq_ap", "corta", "admin@test"), /12 caracteres/);
  assert.equal(setKioskPassword("site_baq_ap", "nueva-clave-ap-456", "admin@test"), 1);
  const hashOf = (id) => getDb().prepare("SELECT password_hash FROM users WHERE id = ?").get(id).password_hash;
  assert.ok(verifyPassword("nueva-clave-ap-456", hashOf("usr_k_ap")));
  assert.ok(verifyPassword("vieja-clave-bv-123", hashOf("usr_k_bv")), "la otra tienda no cambia");
  const ev = getDb().prepare("SELECT payload FROM events WHERE type = 'kiosk.password_changed'").get();
  assert.ok(ev && !String(ev.payload).includes("nueva-clave"), "el evento no guarda la contraseña");
  assert.equal(setKioskPassword("site_sin_kiosco", "nueva-clave-xx-456", "admin@test"), 0);
});
