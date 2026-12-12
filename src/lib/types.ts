export type PunchType = "IN" | "OUT" | "BREAK_START" | "BREAK_END" | string;

export type PunchDecision =
  | "matched"
  | "unknown"
  | "duplicate"
  | "no_face"
  | "queued";

export type PunchMethod = "face" | "supervisor_pin";

export type Site = {
  id: string;
  code: string;
  name: string;
  city: string;
  timezone: string;
  countryId?: string | null;
  zoneId?: string | null;
  opensHm?: string | null;
  closesHm?: string | null;
};

export type Employee = {
  id: string;
  code: string;
  name: string;
  siteId: string;
  role: string;
  active: boolean;
  consentAt: string | null;
  enrolled: boolean;
  templateCount: number;
  deleted?: boolean;
  documentId?: string | null;
  employeeTypeId?: string | null;
  employmentStatus?: string;
  /** AAAA-MM-DD */
  hireDate?: string | null;
  birthDate?: string | null;
  terminationDate?: string | null;
  modality?: string | null;
  costCenter?: string | null;
  gender?: string | null;
  phone?: string | null;
  email?: string | null;
  contactCity?: string | null;
  /** Número de contrato en Siesa (vacío = 1). */
  contractNumber?: string | null;
};

export type FaceTemplate = {
  id: string;
  employeeId: string;
  descriptor: number[];
  createdAt: string;
};

export type Punch = {
  id: string;
  employeeId: string | null;
  employeeName: string | null;
  employeeCode: string | null;
  siteId: string;
  type: PunchType;
  capturedAt: string;
  receivedAt: string;
  terminalId: string;
  matchScore: number | null;
  decision: PunchDecision;
  offline: boolean;
  livenessHint: "pass" | "fail" | "skipped";
  method?: PunchMethod | string;
  eventType?: string;
  supervisorId?: string | null;
  reason?: string | null;
  novelty?: string | null;
  /** null = sin verificar; false = tienda no autorizada (excepción RF-12). */
  storeAuthorized?: boolean | null;
};

export type Terminal = {
  id: string;
  siteId: string;
  label: string;
  lastSeen: string;
  userAgent: string;
  path: string;
  online: boolean;
  revoked?: boolean;
  /** false: el superadmin la creó pero todavía no se ha activado en ningún equipo. */
  activated?: boolean;
  /** IP pública desde la que se conectó por última vez (la de internet de la tienda). */
  lastIp?: string | null;
};

export type IdentifyResult = {
  decision: "matched" | "unknown";
  employee: Employee | null;
  score: number | null;
  threshold: number;
};

export type AttendanceRow = {
  employee: Employee;
  status: "present" | "absent";
  lastPunch: Punch | null;
};

export type SyncItem = {
  id: string;
  employeeId: string | null;
  siteId: string;
  type: PunchType;
  capturedAt: string;
  terminalId: string;
  matchScore: number | null;
  decision: PunchDecision;
  livenessHint: "pass" | "fail" | "skipped";
  method?: PunchMethod | string;
  eventType?: string;
  supervisorId?: string | null;
  reason?: string | null;
};

export type QueuedPunch = SyncItem & {
  queuedAt: string;
  attempts: number;
  lastError: string | null;
};
