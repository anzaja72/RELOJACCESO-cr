// Carga de empleados desde el maestro de nómina (Excel/CSV con «Empleado», «Nombre del empleado»,
// «Descripcion del cargo», «modalidad», «Descripcion C.O.», «Descripcion ccosto», «Fecha ingreso»,
// «Genero del empleado», «Celular del contacto», «Email del contacto», «Ciudad de contacto»,
// «fecha de nacimiento»).
//
// Lógica pura, sin red: la usan la herramienta MCP `cargar_empleados` y el script
// `scripts/cargar-maestro.mjs`. Primero se arma un PLAN (qué se crea, qué se actualiza, qué falla) y
// solo después, si la persona lo confirma, se aplica con la API de Reloj (permisos y auditoría de
// quien carga).
//
// Reglas:
//  - La persona se reconoce por su cédula. Si ya existe, se actualiza su ficha (cargo, modalidad,
//    centro de costo, fechas, género y contacto); NO se cambia su nombre, código, tienda ni tipo de
//    jornada (si ya lo tiene). Las diferencias se informan como avisos.
//  - Si no existe, se crea en la tienda de su «C.O.» con un código nuevo de Reloj (p. ej. AP-15).
//  - Quien está dada de baja no se restaura sola: se avisa, salvo que se pida `restaurar`.
//  - Nunca se tocan salarios ni rostros.

export const norm = (t) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

export const maskId = (doc) => (doc ? `${"•".repeat(Math.max(0, doc.length - 3))}${doc.slice(-3)}` : "");

/** «2025-03-10», «10/03/2025» o número de serie de Excel → «2025-03-10»; vacío → null; inválida → undefined. */
export function parseDate(text) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (/^\d{5}$/.test(t)) {
    // Fecha de Excel guardada como número (días desde 1899-12-30).
    const d = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000);
    return d.toISOString().slice(0, 10);
  }
  const m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/) ?? t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return undefined;
  const [y, mo, d] = t.includes("/") ? [m[3], m[2], m[1]] : [m[1], m[2], m[3]];
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso ? iso : undefined;
}

const GENDERS = { f: "Femenino", femenino: "Femenino", m: "Masculino", masculino: "Masculino", o: "Otro", otro: "Otro" };

/** «tiempo completo » → «Tiempo completo». */
const sentence = (t) => {
  const v = String(t ?? "").replace(/\s+/g, " ").trim();
  return v ? v.charAt(0).toUpperCase() + v.slice(1).toLowerCase() : null;
};

/** Tienda del «C.O.»: id, código o nombre; si no, la única cuyo nombre contiene el texto (o al revés). */
export function matchSite(sites, text) {
  const wanted = norm(text);
  if (!wanted) return { error: "falta la tienda (C.O.)" };
  const exact = sites.filter((s) => norm(s.id) === wanted || norm(s.code) === wanted || norm(s.name) === wanted);
  if (exact.length === 1) return { site: exact[0] };
  const words = (t) => ` ${norm(t).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ")} `;
  const w = words(wanted);
  const near = sites.filter((s) => words(s.name).includes(w) || w.includes(words(s.name)));
  if (near.length === 1) return { site: near[0] };
  if (near.length > 1) return { error: `la tienda «${text}» es ambigua (${near.map((s) => s.name).join(", ")})` };
  return { error: `no encontré la tienda «${text}»` };
}

/**
 * Tipo de jornada: el indicado; si no, se deduce del cargo y la modalidad.
 * «Gerente de Restaurante» se asimila a «Gerente Junior» (responsable de turno, 42 h), con aviso.
 */
export function matchType(types, { tipo, cargo, modalidad }) {
  const byName = (name) => types.find((t) => norm(t.id) === norm(name) || norm(t.name) === norm(name));
  if (tipo) {
    const hit = byName(tipo) ?? types.find((t) => norm(t.name).includes(norm(tipo)));
    return hit ? { type: hit } : { error: `el tipo de jornada «${tipo}» no existe` };
  }
  const c = norm(cargo);
  const m = norm(modalidad);
  let name = "Empleado General Tiempo Completo";
  let aviso = null;
  if (c.includes("coordinador")) name = "Coordinador de Turno";
  else if (c.includes("gerente")) {
    name = "Gerente Junior";
    if (!c.includes("junior")) aviso = `cargo «${cargo}» asignado al tipo de jornada Gerente Junior`;
  } else if (c.includes("amigo")) name = "AMIGO BK";
  else if (m.includes("medio")) name = "Medio Tiempo Jornada Variable";
  const hit = byName(name);
  return hit ? { type: hit, aviso } : { error: `no existe el tipo de jornada «${name}»; indíquelo en tipo_jornada` };
}

/** Prefijo de los códigos de una tienda: el más usado por su gente («AP» en AP-01…); si no hay, el de la tienda. */
function codePrefix(site, employees) {
  const counts = new Map();
  for (const e of employees) {
    if (e.siteId !== site.id) continue;
    const m = String(e.code).match(/^([A-Z]+)-\d+$/i);
    if (m) counts.set(m[1].toUpperCase(), (counts.get(m[1].toUpperCase()) ?? 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  return best ?? (String(site.code).split(/[-\s]/)[0].replace(/[^A-Z0-9]/gi, "").toUpperCase() || "EMP");
}

/** Campos de la ficha que vienen del maestro (los que se comparan y actualizan). */
const FIELDS = [
  ["role", "cargo"],
  ["modality", "modalidad"],
  ["costCenter", "centro de costo"],
  ["hireDate", "fecha de ingreso"],
  ["gender", "género"],
  ["phone", "celular"],
  ["email", "email"],
  ["contactCity", "ciudad de contacto"],
  ["birthDate", "fecha de nacimiento"],
  ["contractNumber", "contrato en Siesa"],
];

/**
 * Normaliza una fila. Acepta las claves del maestro ya traducidas (ver `headerKey` del importador):
 * cedula, nombre, cargo, modalidad, co, ccosto, fecha_ingreso, genero, celular, email, ciudad,
 * fecha_nacimiento y, opcionales, codigo y tipo_jornada.
 */
export function readRow(raw) {
  const problems = [];
  const cedula = String(raw.cedula ?? "").replace(/[.\s]/g, "");
  if (!/^\d{5,12}$/.test(cedula)) problems.push("cédula inválida (5 a 12 dígitos)");
  const nombre = String(raw.nombre ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  if (nombre.length < 3) problems.push("falta el nombre");
  const cargo = String(raw.cargo ?? "").replace(/\s+/g, " ").trim();
  if (!cargo) problems.push("falta el cargo");
  const fecha = (key, label) => {
    const v = parseDate(raw[key]);
    if (v === undefined) problems.push(`${label} inválida (AAAA-MM-DD o DD/MM/AAAA)`);
    return v ?? null;
  };
  const hireDate = fecha("fecha_ingreso", "fecha de ingreso");
  const birthDate = fecha("fecha_nacimiento", "fecha de nacimiento");
  const g = norm(raw.genero);
  const gender = g ? GENDERS[g] : null;
  if (gender === undefined) problems.push("género inválido (F, M u Otro)");
  const email = norm(raw.email).replace(/\s/g, "") || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.push("email inválido");
  const contractNumber = String(raw.contrato ?? "").trim() || null;
  if (contractNumber && !/^\d{1,10}$/.test(contractNumber)) problems.push("contrato inválido (solo dígitos)");
  const phone = String(raw.celular ?? "").replace(/\s+/g, " ").trim() || null;
  const digits = (phone ?? "").replace(/\D/g, "").length;
  if (phone && (digits < 7 || digits > 15)) problems.push("celular inválido (7 a 15 dígitos)");
  return {
    problems,
    cedula,
    nombre,
    co: String(raw.co ?? "").trim(),
    codigo: String(raw.codigo ?? "").trim().toUpperCase() || null,
    tipo: String(raw.tipo_jornada ?? "").trim() || null,
    fields: {
      role: cargo,
      modality: sentence(raw.modalidad),
      costCenter: String(raw.ccosto ?? "").replace(/\s+/g, " ").trim() || null,
      hireDate,
      gender: gender ?? null,
      phone,
      email,
      contactCity: sentence(raw.ciudad) ? String(raw.ciudad).replace(/\s+/g, " ").trim() : null,
      birthDate,
      contractNumber,
    },
  };
}

/**
 * Arma el plan de carga. `employees` debe incluir a los dados de baja (para no duplicarlos).
 * Devuelve { acciones, resumen }; cada acción: { fila, accion, cedula, nombre, tienda, ... }.
 *   accion = "crear" | "actualizar" | "sin_cambios" | "error"
 */
export function planEmployeeLoad(rawRows, { employees, sites, types }, { restaurar = false } = {}) {
  const byDoc = new Map(employees.filter((e) => e.documentId).map((e) => [String(e.documentId).replace(/\D/g, ""), e]));
  const usedCodes = new Set(employees.map((e) => `${e.siteId}|${String(e.code).toUpperCase()}`));
  const nextNumber = new Map(); // `${siteId}|${prefijo}` → siguiente número libre
  const seen = new Set();
  const acciones = [];

  rawRows.forEach((raw, i) => {
    const fila = raw.fila ?? i + 1;
    const r = readRow(raw);
    const base = { fila, cedula: maskId(r.cedula), nombre: r.nombre };
    if (seen.has(r.cedula)) r.problems.push("cédula repetida en el archivo");
    if (r.cedula) seen.add(r.cedula);
    const where = matchSite(sites, r.co);
    if (where.error) r.problems.push(where.error);
    if (r.problems.length) {
      acciones.push({ ...base, accion: "error", problemas: r.problems });
      return;
    }
    const site = where.site;
    const prev = byDoc.get(r.cedula);
    const avisos = [];

    if (prev) {
      const body = {};
      const cambios = [];
      for (const [key, label] of FIELDS) {
        const value = r.fields[key];
        if (value == null || value === "") continue; // un dato vacío en el archivo no borra lo que hay
        if (String(prev[key] ?? "") !== String(value)) {
          body[key] = value;
          cambios.push(`${label}: ${prev[key] ?? "—"} → ${value}`);
        }
      }
      if (!prev.employeeTypeId) {
        const t = matchType(types, { tipo: r.tipo, cargo: r.fields.role, modalidad: r.fields.modality });
        if (t.type) {
          body.employeeTypeId = t.type.id;
          cambios.push(`tipo de jornada: — → ${t.type.name}`);
          if (t.aviso) avisos.push(t.aviso);
        } else avisos.push(t.error);
      }
      if (norm(prev.name) !== norm(r.nombre)) avisos.push(`en Reloj se llama «${prev.name}» (no se cambia el nombre)`);
      if (prev.siteId !== site.id) {
        const actual = sites.find((s) => s.id === prev.siteId)?.name ?? prev.siteId;
        avisos.push(`en Reloj su tienda base es ${actual}, no ${site.name}: para trasladarla use trasladar_empleado o Personas`);
      }
      if (prev.deleted) {
        if (restaurar) {
          body.deleted = false;
          body.active = true;
          cambios.push("se restaura (estaba dada de baja; debe enrolarse otra vez)");
        } else avisos.push("está dada de baja en Reloj: restáurela en Personas (o cargue con restaurar) y vuelva a enrolarla");
      } else if (prev.active === false) avisos.push("está inactiva en Reloj");
      acciones.push({
        ...base,
        accion: Object.keys(body).length ? "actualizar" : "sin_cambios",
        empleado_id: prev.id,
        codigo: prev.code,
        tienda: site.name,
        cambios,
        avisos,
        body,
      });
      return;
    }

    const t = matchType(types, { tipo: r.tipo, cargo: r.fields.role, modalidad: r.fields.modality });
    if (t.error) {
      acciones.push({ ...base, accion: "error", problemas: [t.error] });
      return;
    }
    if (t.aviso) avisos.push(t.aviso);
    let code = r.codigo;
    if (code) {
      if (!/^[A-Z0-9_-]{2,20}$/.test(code)) {
        acciones.push({ ...base, accion: "error", problemas: ["código inválido"] });
        return;
      }
      if (usedCodes.has(`${site.id}|${code}`)) {
        acciones.push({ ...base, accion: "error", problemas: [`el código ${code} ya existe en ${site.name}`] });
        return;
      }
    } else {
      const prefix = codePrefix(site, employees);
      const key = `${site.id}|${prefix}`;
      if (!nextNumber.has(key)) {
        const max = employees
          .filter((e) => e.siteId === site.id)
          .map((e) => String(e.code).toUpperCase().match(new RegExp(`^${prefix}-(\\d+)$`)))
          .filter(Boolean)
          .reduce((n, m) => Math.max(n, Number(m[1])), 0);
        nextNumber.set(key, max + 1);
      }
      do {
        code = `${prefix}-${String(nextNumber.get(key)).padStart(2, "0")}`;
        nextNumber.set(key, nextNumber.get(key) + 1);
      } while (usedCodes.has(`${site.id}|${code}`));
    }
    usedCodes.add(`${site.id}|${code}`);
    const body = {
      name: r.nombre,
      code,
      siteId: site.id,
      documentId: r.cedula,
      employeeTypeId: t.type.id,
      employmentStatus: "activo",
      ...Object.fromEntries(Object.entries(r.fields).filter(([, v]) => v != null && v !== "")),
    };
    acciones.push({ ...base, accion: "crear", codigo: code, tienda: site.name, tipo_jornada: t.type.name, avisos, body });
  });

  const resumen = { crear: 0, actualizar: 0, sin_cambios: 0, error: 0 };
  for (const a of acciones) resumen[a.accion] += 1;
  return { acciones, resumen };
}

/**
 * Aplica el plan con la API: `create(body)` y `update(id, body)` deben lanzar un Error si Reloj rechaza.
 * Sigue con las demás filas si una falla y devuelve el resultado de cada una.
 */
export async function applyEmployeeLoad(plan, { create, update }) {
  const resultados = [];
  for (const a of plan.acciones) {
    if (a.accion !== "crear" && a.accion !== "actualizar") continue;
    try {
      if (a.accion === "crear") await create(a.body);
      else await update(a.empleado_id, a.body);
      resultados.push({ fila: a.fila, nombre: a.nombre, codigo: a.codigo, resultado: a.accion === "crear" ? "creado" : "actualizado" });
    } catch (e) {
      resultados.push({ fila: a.fila, nombre: a.nombre, codigo: a.codigo, resultado: "error", detalle: String(e?.message ?? e) });
    }
  }
  const resumen = { creados: 0, actualizados: 0, errores: 0 };
  for (const r of resultados) resumen[r.resultado === "creado" ? "creados" : r.resultado === "actualizado" ? "actualizados" : "errores"] += 1;
  return { resumen, resultados };
}

/** Vista del plan para mostrar (sin los cuerpos de las llamadas ni la cédula completa). */
export const publicPlan = (plan) => ({
  resumen: plan.resumen,
  acciones: plan.acciones.map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => k !== "body"))),
});
