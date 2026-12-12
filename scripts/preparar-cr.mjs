// Deja el ambiente de Costa Rica listo para el piloto, en UNA ejecución DENTRO del contenedor, sobre una base NUEVA:
//   1. Crea el país Costa Rica y una región (Región Central).
//   2. Crea la tienda piloto (por defecto CR01 · San José) con la zona horaria America/Costa_Rica.
//   3. Borra las tiendas y los usuarios de demostración de Colombia (con respaldo y auditoría).
//   4. Crea los usuarios del piloto, uno por perfil, con contraseñas nuevas que se muestran UNA sola vez.
//   5. Fija los límites de jornada de Costa Rica (12 h diarias y 48 h semanales; por validar con el abogado laboral).
//
// Uso (el contenedor debe haber arrancado al menos una vez con la base vacía):
//   docker cp scripts/preparar-cr.mjs reloj-cr-piloto:/app/scripts/preparar-cr.mjs
//   docker exec -it -e PASSWORD reloj-cr-piloto node scripts/preparar-cr.mjs
// PASSWORD es la ADMIN_PASSWORD de .env.cr. Opcional: TIENDA_CODE, TIENDA_NOMBRE, TIENDA_CIUDAD.
// Se niega a correr si el ambiente no es de Costa Rica o si ya tiene datos reales (empleados fuera de la demostración).
import Database from "better-sqlite3";
import { randomBytes, scryptSync } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { ulid } from "ulidx";

const BASE = (process.env.BASE || "http://127.0.0.1:47321").replace(/\/$/, "");
const DATA_DIR = process.env.DATA_DIR || "/data";
const ADMIN = (process.env.ADMIN_EMAIL || "admin@reloj.cr").toLowerCase();
const PASSWORD = process.env.PASSWORD;
const SI = process.argv.includes("--si");
const TIENDA = {
  code: (process.env.TIENDA_CODE || "CR01").toUpperCase(),
  name: process.env.TIENDA_NOMBRE || "Tienda piloto San José",
  city: process.env.TIENDA_CIUDAD || "San José",
};
const PAIS = { id: "cty_cr", code: "CR", name: "Costa Rica" };
const REGION = "Región Central";

/** Un usuario por perfil. `scope`: all (todo), zona (la región) o tienda. */
const PILOTO = [
  { email: "zona.cr@reloj.cr", name: "Gerente de zona Costa Rica", role: "zone_manager", scope: "zona" },
  { email: "gerente.cr@reloj.cr", name: "Gerente de tienda piloto", role: "site_manager", scope: "tienda" },
  { email: "coordinador.cr@reloj.cr", name: "Coordinador de tienda piloto", role: "operator", scope: "tienda" },
  { email: "rrhh.cr@reloj.cr", name: "Recursos Humanos Costa Rica", role: "hr", scope: "all" },
  { email: "auditor.cr@reloj.cr", name: "Auditor Costa Rica", role: "auditor", scope: "all" },
  { email: "kiosco.cr@reloj.cr", name: "Kiosco tienda piloto", role: "kiosk", scope: "tienda" },
];
const SEMILLA = new Set(["usr_zona", "usr_sede", "usr_op", "usr_audit", "usr_rrhh", "usr_ivan", "usr_bv", "usr_ap", "usr_coord"]);

const fail = (msg) => {
  console.error(`\n✗ ${msg}\nNo se cambió nada más.`);
  process.exit(1);
};
const call = async (method, route, token, body, params) => {
  const url = new URL(`${BASE}/api/v1/${route}`);
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, String(v));
  const res = await fetch(url, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const newPassword = () => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let out = "";
  while (out.length < 16) for (const b of randomBytes(32)) if (b < 256 - (256 % alphabet.length) && out.length < 16) out += alphabet[b % alphabet.length];
  return out;
};
const hashPassword = (pw) => {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(pw, salt, 32).toString("hex")}`;
};

async function main() {
  if (!PASSWORD) fail("Falta la contraseña del admin (PASSWORD).");
  console.log(`PREPARAR PILOTO COSTA RICA · ${BASE}`);

  const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
  if (!health) fail("La app no responde en " + BASE);
  if (health.timezone !== "America/Costa_Rica") fail(`Este ambiente no es de Costa Rica (zona horaria ${health.timezone}). Construya la imagen con NEXT_PUBLIC_APP_COUNTRY=CR.`);

  const login = await call("POST", "auth/login", null, { email: ADMIN, password: PASSWORD });
  if (!login.data.token) fail(`No se pudo iniciar sesión como ${ADMIN} (${login.status}: ${login.data.error ?? ""}). Revise PASSWORD.`);
  if (login.data.user.role !== "superadmin") fail(`${ADMIN} no es superadmin.`);
  const token = login.data.token;

  const db = new Database(path.join(DATA_DIR, "asistencia.db"));
  db.pragma("busy_timeout = 5000");

  // Solo sobre una base nueva: los únicos empleados permitidos son los 5 de demostración de la semilla.
  const demoEmployees = new Set(["emp_maria", "emp_carlos", "emp_ana", "emp_luis", "emp_sofia"]);
  const real = db.prepare("SELECT id FROM employees").all().filter((e) => !demoEmployees.has(e.id));
  if (real.length) fail(`Ya hay ${real.length} empleados reales cargados: este script solo prepara una base nueva.`);

  const sites = (await call("GET", "sites", token)).data.sites ?? [];
  const existing = sites.find((s) => s.code === TIENDA.code);
  const users = db.prepare("SELECT id, email, role FROM users ORDER BY email").all();
  const pilotEmails = new Set(PILOTO.map((p) => p.email));
  const borrar = users.filter((u) => u.email !== ADMIN && (SEMILLA.has(u.id) || (u.email.endsWith("@reloj.cr") && !pilotEmails.has(u.email))));
  const crear = PILOTO.filter((p) => !users.some((u) => u.email === p.email));

  console.log("\nESTO ES LO QUE SE VA A HACER:");
  console.log(`1) País ${PAIS.name} y región «${REGION}».`);
  console.log(`2) Tienda ${TIENDA.code} · ${TIENDA.name} (${TIENDA.city})${existing ? " — ya existe" : " — se CREA"}, zona horaria America/Costa_Rica.`);
  console.log(`3) Se BORRAN las tiendas de demostración de Colombia (${sites.filter((s) => s.code !== TIENDA.code).map((s) => s.code).join(", ") || "ninguna"}) y ${borrar.length} usuarios de demostración.`);
  console.log(`4) Usuarios que se CREAN con contraseña nueva: ${crear.map((p) => p.email).join(", ") || "(ninguno)"}`);
  console.log("5) Límites de jornada: 12 h diarias y 48 h semanales (por validar con el abogado laboral).");

  if (!SI) {
    if (!process.stdin.isTTY) fail("No hay terminal para confirmar: use docker exec -it (o --si).");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question("\nEscriba SI para hacerlo (se hace un respaldo antes de borrar): ");
    rl.close();
    if (answer.trim().toUpperCase() !== "SI") {
      console.log("Cancelado: no se cambió nada.");
      process.exit(0);
    }
  }

  // 1. País y región
  if (!db.prepare("SELECT 1 FROM countries WHERE id = ?").get(PAIS.id)) db.prepare("INSERT INTO countries (id, code, name) VALUES (?,?,?)").run(PAIS.id, PAIS.code, PAIS.name);
  let zone = db.prepare("SELECT id FROM zones WHERE country_id = ? AND name = ?").get(PAIS.id, REGION);
  if (!zone) {
    const z = await call("POST", "zones", token, { name: REGION, countryId: PAIS.id });
    if (z.status !== 201) fail(`No se pudo crear la región: ${z.data.error ?? z.status}`);
    zone = { id: z.data.zone.id };
  }
  console.log(`\n✓ País ${PAIS.name} y región ${REGION} (${zone.id})`);

  // 2. Tienda
  let site = existing;
  if (!site) {
    const created = await call("POST", "sites", token, { code: TIENDA.code, name: TIENDA.name, city: TIENDA.city, zoneId: zone.id });
    if (created.status !== 201 && created.status !== 200) fail(`No se pudo crear la tienda: ${created.data.error ?? created.status}`);
    site = created.data.site ?? created.data;
  }
  console.log(`✓ Tienda ${site.name} (${site.code}) · ${site.timezone ?? "America/Costa_Rica"}`);

  // 3. Limpieza de demostración
  const preview = await call("POST", "purge", token, { keep: [TIENDA.code], execute: false });
  if (preview.status !== 200) fail(`Limpieza: ${preview.data.error ?? preview.status}`);
  if (preview.data.remove.length) {
    const done = await call("POST", "purge", token, { keep: [TIENDA.code], execute: true, confirm: "BORRAR" });
    if (done.status !== 200) fail(`Limpieza: ${done.data.error ?? done.status}`);
    console.log(`✓ Tiendas de demostración borradas (${done.data.counts.sites}). Respaldo: ${done.data.backup}`);
  }

  // 4. Usuarios y retiro de la estructura de Colombia que ya no se usa
  const scopeOf = (p) => (p.scope === "all" ? ["all", null] : p.scope === "zona" ? ["zone", zone.id] : ["site", site.id]);
  const nuevos = [];
  db.transaction(() => {
    const del = db.prepare("DELETE FROM users WHERE id = ?");
    for (const u of borrar) del.run(u.id);
    const ins = db.prepare(
      "INSERT INTO users (id,email,name,role,scope_type,scope_id,password_hash,totp_secret,totp_enabled,active,created_at) VALUES (?,?,?,?,?,?,?,NULL,0,1,?)",
    );
    for (const p of crear) {
      const [type, id] = scopeOf(p);
      const pw = newPassword();
      ins.run(`usr_${ulid().toLowerCase()}`, p.email, p.name, p.role, type, id, hashPassword(pw), new Date().toISOString());
      nuevos.push({ email: p.email, role: p.role, pw });
    }
    db.prepare("DELETE FROM zones WHERE country_id != ? AND id NOT IN (SELECT zone_id FROM sites WHERE zone_id IS NOT NULL) AND id NOT IN (SELECT scope_id FROM users WHERE scope_type = 'zone' AND scope_id IS NOT NULL)").run(PAIS.id);
    db.prepare("DELETE FROM countries WHERE id != ? AND id NOT IN (SELECT country_id FROM sites WHERE country_id IS NOT NULL) AND id NOT IN (SELECT country_id FROM zones)").run(PAIS.id);
  })();
  console.log(`✓ Usuarios: ${borrar.length} de demostración borrados · ${nuevos.length} creados`);

  // 5. Límites de jornada de Costa Rica
  const set = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  set.run("labor_max_daily_hours", "12");
  set.run("max_weekly_hours", "48");
  set.run("labor_max_weekly_hours", "48");
  console.log("✓ Jornada: 12 h diarias y 48 h semanales");

  const integrity = (await call("GET", "integrity", token)).data;
  console.log(`\nVERIFICACIÓN: integridad de la auditoría ${(integrity.ok ?? integrity.status === "ok") ? "OK" : "REVISAR"}`);
  console.log("  Usuarios activos:");
  for (const u of db.prepare("SELECT email, role FROM users WHERE active = 1 ORDER BY role, email").all()) console.log(`    ${u.email.padEnd(28)} ${u.role}`);
  if (nuevos.length) {
    console.log("\nCONTRASEÑAS NUEVAS (cópielas ahora, no se vuelven a mostrar):");
    nuevos.forEach((n) => console.log(`    ${n.email.padEnd(28)} ${n.pw}`));
  }
  console.log("\nListo. Siguiente: entre como superadmin, cree la tienda real y los trabajadores, y active la tablet en /kiosco con kiosco.cr@reloj.cr.");
}

main().catch((e) => fail(e.message));
