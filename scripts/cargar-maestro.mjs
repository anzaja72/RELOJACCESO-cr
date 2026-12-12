#!/usr/bin/env node
// Carga el maestro de empleados de nómina (CSV exportado del Excel) en Reloj CR, por la API.
//
//   printf "Contraseña: "; read -rs PASSWORD; echo; export PASSWORD
//   BASE=https://reloj.leia-softwarelab.tech node scripts/cargar-maestro.mjs --usuario rrhh@empresa.co --archivo maestro.csv
//   … el mismo comando con --aplicar para escribir (pide escribir SI).
//
// Columnas (las del maestro): Empleado, Nombre del empleado, Descripcion del cargo, modalidad,
// Descripcion C.O., Descripcion ccosto, Fecha ingreso, Genero del empleado, Celular del contacto,
// Email del contacto, Ciudad de contacto, fecha de nacimiento. Opcionales: codigo, tipo_jornada.
//
// Misma lógica que la herramienta MCP `cargar_empleados` (mcp/carga.mjs):
//  - Reconoce a cada persona por su cédula. Si ya existe, actualiza su ficha sin cambiar nombre,
//    código, tienda ni tipo de jornada; si no existe, la crea en la tienda de su C.O. con un código nuevo.
//  - Sin --aplicar solo simula. Con --aplicar pide confirmación (o --si).
//  - --restaurar: restaura a quien esté dado de baja y venga en el archivo (debe enrolarse otra vez).
// Usa los permisos del usuario (RR. HH.) y deja la auditoría a su nombre. Las cédulas se muestran enmascaradas.
// Si el usuario tiene verificación en dos pasos, defina TOTP con el código de 6 dígitos al ejecutar.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { applyEmployeeLoad, planEmployeeLoad } from "../mcp/carga.mjs";
import { parseCsv } from "./importar-empleados.mjs";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name) => process.argv.includes(`--${name}`);
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

const BASE = (process.env.BASE || "http://localhost:47321").replace(/\/$/, "");
const usuario = arg("usuario");
const archivo = arg("archivo");
const aplicar = flag("aplicar");
if (!usuario || !archivo) fail("Uso: node scripts/cargar-maestro.mjs --usuario <correo> --archivo <maestro.csv> [--aplicar] [--restaurar]");
if (!process.env.PASSWORD) fail("Defina PASSWORD en el entorno (printf \"Contraseña: \"; read -rs PASSWORD; echo; export PASSWORD).");

async function call(method, route, token, body) {
  const res = await fetch(`${BASE}/api/v1/${route}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${data.error ?? `HTTP ${res.status}`}`);
  return data;
}

const rows = parseCsv(readFileSync(archivo, "utf8")).map((r, i) => ({ fila: i + 2, ...r }));
if (!rows.length) fail("El archivo no tiene filas.");

console.log(`${aplicar ? "APLICANDO" : "SIMULACIÓN (no se escribe nada)"} · ${BASE} · ${rows.length} filas`);
const login = await call("POST", "auth/login", null, { email: usuario, password: process.env.PASSWORD, totp: process.env.TOTP }).catch((e) =>
  fail(`No se pudo iniciar sesión como ${usuario}: ${e.message}`),
);
const token = login.token;
const [{ employees }, { sites }, { types }] = await Promise.all([
  call("GET", "employees?includeDeleted=1", token),
  call("GET", "sites", token),
  call("GET", "employee-types", token),
]);
const plan = planEmployeeLoad(rows, { employees, sites, types }, { restaurar: flag("restaurar") });

const ICON = { crear: "✓ crear      ", actualizar: "↻ actualizar ", sin_cambios: "= sin cambios", error: "✗ ERROR      " };
for (const a of plan.acciones) {
  console.log(`  ${ICON[a.accion]} fila ${String(a.fila).padStart(3)}  ${(a.codigo ?? "").padEnd(7)} ${a.cedula.padEnd(12)} ${a.nombre.padEnd(36)} ${a.tienda ?? ""}`);
  for (const p of a.problemas ?? []) console.log(`        problema: ${p}`);
  if (a.accion === "crear") console.log(`        tipo de jornada: ${a.tipo_jornada}`);
  for (const c of a.cambios ?? []) console.log(`        ${c}`);
  for (const w of a.avisos ?? []) console.log(`        aviso: ${w}`);
}
const s = plan.resumen;
console.log(`\nResumen: ${s.crear} crear · ${s.actualizar} actualizar · ${s.sin_cambios} sin cambios · ${s.error} con error`);
if (!aplicar) {
  console.log("Nada se escribió. Revise los avisos y, si está bien, repita con --aplicar.");
  process.exit(0);
}
if (s.crear + s.actualizar === 0) {
  console.log("No hay nada que escribir.");
  process.exit(0);
}
if (!flag("si")) {
  if (!process.stdin.isTTY) fail("No hay terminal interactiva para confirmar. Agregue --si si está seguro.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nVa a ESCRIBIR en ${BASE}: ${s.crear} crear y ${s.actualizar} actualizar.\nEscriba SI para continuar: `);
  rl.close();
  if (answer.trim().toUpperCase() !== "SI") fail("Cancelado: no se escribió nada.");
}
const done = await applyEmployeeLoad(plan, {
  create: (body) => call("POST", "employees", token, body),
  update: (id, body) => call("PATCH", `employees/${encodeURIComponent(id)}`, token, body),
});
for (const r of done.resultados) console.log(`  ${r.resultado === "error" ? "✗" : "✓"} fila ${r.fila} ${r.nombre}: ${r.resultado}${r.detalle ? ` — ${r.detalle}` : ""}`);
console.log(`\nListo: ${done.resumen.creados} creados · ${done.resumen.actualizados} actualizados · ${done.resumen.errores} con error.`);
if (done.resumen.creados) console.log("Las personas creadas deben enrolar su rostro en la tablet de su tienda (Enrolar) antes de poder marcar.");
process.exit(done.resumen.errores ? 1 : 0);
