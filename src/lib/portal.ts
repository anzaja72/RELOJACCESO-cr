import { randomInt } from "node:crypto";
import { getDb, getEmployee, recordEvent } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/session";
import { DomainError, assertSiteScope, ownDays, requirePerm, type OwnDay, type StoreActor } from "@/lib/stores";

/**
 * «Mis marcaciones»: el colaborador consulta desde su celular su malla aprobada y sus marcas.
 * Solo lectura: no marca, no corrige y no ve valores. Marcar sigue siendo solo en la tablet.
 */

const PIN_DIGITS = 6;
/** Hash fijo para que un documento inexistente tarde lo mismo que uno real. */
const DUMMY_HASH = hashPassword("000000");

/** Genera un PIN nuevo para el colaborador y lo devuelve una sola vez. Reemplaza al anterior. */
export function issuePortalPin(employeeId: string, actor: StoreActor): { pin: string; employeeName: string } {
  requirePerm(actor, "portal.issue");
  const employee = getEmployee(employeeId);
  if (!employee || employee.deleted) throw new DomainError("Empleado no encontrado", 404, "NOT_FOUND");
  assertSiteScope(actor, employee.siteId);
  if (!employee.documentId) throw new DomainError("Primero registre la identificación del colaborador en su ficha");
  const pin = String(randomInt(0, 10 ** PIN_DIGITS)).padStart(PIN_DIGITS, "0");
  const db = getDb();
  db.prepare("UPDATE employees SET portal_pin_hash = ?, portal_pin_at = ? WHERE id = ?").run(
    hashPassword(pin),
    new Date().toISOString(),
    employee.id,
  );
  recordEvent(db, "employee.portal_pin_issued", { employeeId: employee.id, siteId: employee.siteId, by: actor.email });
  return { pin, employeeName: employee.name };
}

/** Documento + PIN → id del colaborador, o null. Solo colaboradores activos con PIN entregado. */
export function portalLogin(documentId: string, pin: string): string | null {
  const doc = String(documentId ?? "").replace(/[.\s]/g, "");
  const row = getDb()
    .prepare(
      `SELECT id, portal_pin_hash FROM employees
       WHERE document_id = ? AND deleted_at IS NULL AND active = 1
         AND COALESCE(employment_status, 'activo') = 'activo' AND portal_pin_hash IS NOT NULL`,
    )
    .get(doc) as { id: string; portal_pin_hash: string } | undefined;
  const ok = verifyPassword(String(pin ?? ""), row?.portal_pin_hash ?? DUMMY_HASH);
  return row && ok ? row.id : null;
}

/** Quincena (1–15 o 16–fin de mes) que contiene `date`; `offset` −1 = la anterior. */
export function quincena(date: string, offset = 0): { from: string; to: string } {
  let [y, m] = date.split("-").map(Number);
  let half = Number(date.slice(8, 10)) <= 15 ? 0 : 1;
  let index = y * 24 + (m - 1) * 2 + half + offset;
  y = Math.floor(index / 24);
  index -= y * 24;
  m = Math.floor(index / 2) + 1;
  half = index % 2;
  const mm = String(m).padStart(2, "0");
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return half === 0 ? { from: `${y}-${mm}-01`, to: `${y}-${mm}-15` } : { from: `${y}-${mm}-16`, to: `${y}-${mm}-${last}` };
}

export type OwnView = {
  employee: { name: string; code: string };
  from: string;
  to: string;
  workedMin: number;
  days: OwnDay[];
};

export function ownView(employeeId: string, period: { from: string; to: string }): OwnView {
  const employee = getEmployee(employeeId);
  if (!employee || employee.deleted || !employee.active) throw new DomainError("Sesión no válida", 403, "FORBIDDEN");
  const days = ownDays(employee.id, period.from, period.to);
  return {
    employee: { name: employee.name, code: employee.code },
    from: period.from,
    to: period.to,
    workedMin: days.reduce((sum, d) => sum + (d.workedMin ?? 0), 0),
    days,
  };
}
