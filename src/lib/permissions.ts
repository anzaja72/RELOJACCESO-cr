import type { Role } from "@/lib/session";

/**
 * Matriz de permisos del documento de requerimientos (sección 3).
 * «Coordinador» se mapea al rol `operator` (alcance de una tienda); sus facultades
 * de planificación y consulta están POR VALIDAR, así que se aplica mínimo privilegio.
 * El empleado no tiene usuario: marca en el kiosco.
 */
export type Permission =
  | "employee.manage"
  | "employee.hr_edit"
  | "employee.salary_view"
  | "types.manage"
  | "access.manage"
  | "mobility.manage"
  | "plan.view"
  | "plan.edit"
  | "plan.submit"
  | "plan.decide"
  | "novelty.view"
  | "novelty.create"
  | "novelty.decide"
  | "hours.view"
  | "punch.correct"
  | "portal.issue"
  | "plan.amend"
  | "payroll.view"
  | "payroll.export";

const MATRIX: Record<Permission, Role[]> = {
  // Alta, edición, tienda base y baja: solo RR. HH. (sección 3: regional «consulta limitada», gerente «No»).
  "employee.manage": ["superadmin", "hr"],
  "employee.hr_edit": ["superadmin", "hr"],
  // Sueldos y valores en pesos: nadie. RR. HH. no autorizó calcularlos ni mostrarlos; Reloj envía horas y Siesa
  // liquida (observaciones de Lauren, 7-dic-2026). Los datos guardados se conservan: para volver a mostrarlos,
  // agregue aquí los roles.
  "employee.salary_view": [],
  "types.manage": ["superadmin", "hr"],
  // RR. HH. define a qué tiendas puede ir cada persona (nacional); el regional conserva lo suyo hasta nueva orden.
  "access.manage": ["superadmin", "hr", "zone_manager"],
  "mobility.manage": ["superadmin", "hr", "zone_manager"],
  "plan.view": ["superadmin", "hr", "zone_manager", "site_manager", "auditor"],
  "plan.edit": ["superadmin", "zone_manager", "site_manager"],
  "plan.submit": ["superadmin", "zone_manager", "site_manager"],
  "plan.decide": ["superadmin", "zone_manager"],
  "novelty.view": ["superadmin", "hr", "zone_manager", "site_manager", "auditor"],
  "novelty.create": ["superadmin", "hr", "zone_manager", "site_manager"],
  "novelty.decide": ["superadmin", "zone_manager"],
  "hours.view": ["superadmin", "hr", "zone_manager", "site_manager", "auditor"],
  // Corregir o crear una marcación a mano: solo la administración de nómina (RR. HH.). El gerente de zona
  // y el gerente no (pedido de nómina, 18-nov-2026). Para devolvérselo, agregue sus roles aquí.
  "punch.correct": ["superadmin", "hr"],
  // Entregar o renovar el PIN de «Mis marcaciones» a un colaborador de su alcance.
  "portal.issue": ["superadmin", "hr", "zone_manager", "site_manager"],
  // Semana cerrada: cambiar una malla ya aprobada o días que ya pasaron es solo de RR. HH. (decisión 18-nov-2026).
  "plan.amend": ["superadmin", "hr"],
  // Ver nómina (consolidado de horas, conceptos Siesa, horas y valores por persona): solo la administración de
  // nómina. Los demás perfiles no la ven ni en consulta (decisión de Ángel, 6-dic-2026).
  "payroll.view": ["superadmin", "hr"],
  // Exportar el cálculo de nómina (detallado y archivo plano de Siesa): solo la administración de nómina.
  "payroll.export": ["superadmin", "hr"],
};

export function can(role: Role, permission: Permission) {
  return MATRIX[permission].includes(role);
}

export function permissionsOf(role: Role): Permission[] {
  return (Object.keys(MATRIX) as Permission[]).filter((p) => can(role, p));
}
