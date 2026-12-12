// Pone una contraseña nueva a un usuario que YA existe (la app no guarda las contraseñas, solo su huella:
// no se pueden recuperar, solo reemplazar). Se corre en el servidor, dentro del contenedor.
//
// Uso (genera una contraseña de 16 caracteres y la muestra UNA sola vez):
//   docker exec reloj-cr node scripts/reset-password.mjs --email gerente.bv@reloj.cr
// O con una contraseña elegida (mínimo 12 caracteres; no se imprime):
//   docker exec -e NEW_USER_PASSWORD='...' reloj-cr node scripts/reset-password.mjs --email gerente.bv@reloj.cr
//
// Qué NO hace:
// - No cierra las sesiones abiertas: quien ya había entrado sigue dentro hasta que venza su sesión (12 h).
// - No desactiva las tablets ya activadas con un usuario de kiosco: para eso, revóquelas en Estructura.
// - No crea usuarios: para eso está scripts/create-user.mjs.
import Database from "better-sqlite3";
import { randomBytes, scryptSync } from "node:crypto";
import path from "node:path";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const fail = (msg) => {
  console.error(`✗ ${msg}\nNo se cambió nada.`);
  process.exit(1);
};

const email = arg("email")?.trim().toLowerCase();
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("Indique el usuario con --email correo@dominio");

const chosen = process.env.NEW_USER_PASSWORD;
if (chosen !== undefined && chosen.length < 12) fail("NEW_USER_PASSWORD debe tener al menos 12 caracteres");

/** 16 caracteres sin signos ni letras que se confunden (0/O, 1/l/I): fácil de dictar y de escribir en una tablet. */
function generate(length = 16) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const limit = 256 - (256 % alphabet.length); // descarta bytes que sesgarían la distribución
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < limit && out.length < length) out += alphabet[b % alphabet.length];
    }
  }
  return out;
}

const password = chosen ?? generate();

const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
const db = new Database(path.join(dataDir, process.env.SANDBOX === "true" ? "asistencia.sandbox.db" : "asistencia.db"));

const user = db.prepare("SELECT id, email, name, role, scope_type, scope_id, active, totp_enabled FROM users WHERE lower(email) = ?").get(email);
if (!user) {
  const like = db
    .prepare("SELECT email FROM users WHERE lower(email) LIKE ? ORDER BY email")
    .all(`%${email.split("@")[0].split(".")[0]}%`)
    .map((r) => r.email);
  fail(`No existe el usuario ${email}.${like.length ? ` Parecidos: ${like.join(", ")}.` : ""} Para crearlo use scripts/create-user.mjs.`);
}

// Mismo formato que src/lib/session.ts (hashPassword): sal:scrypt(32 bytes) en hexadecimal.
const salt = randomBytes(16).toString("hex");
const hash = `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, user.id);

const scope = user.scope_type === "all" ? "todas" : `${user.scope_type} ${user.scope_id}`;
console.log(`✓ Contraseña cambiada: ${user.email} · ${user.name} (${user.role}, alcance ${scope})`);
if (!user.active) console.log("  ⚠ Este usuario está INACTIVO: con la contraseña nueva igual no podrá entrar.");
if (user.totp_enabled) console.log("  Sigue pidiendo el código de verificación en dos pasos (no se tocó).");
if (chosen === undefined) {
  console.log(`\n  Contraseña nueva: ${password}`);
  console.log("  Se muestra solo esta vez. Entréguela por un canal privado; no la pegue en chats ni en imágenes.");
}
