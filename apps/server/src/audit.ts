import { schema, type Db } from '@code-mill/db';

export interface AuditEntry {
  /** Quién lo hizo. `null` cuando lo hace el sistema (por ejemplo, el primer administrador). */
  actorUserId: string | null;
  /**
   * Proyecto al que pertenece lo que se hizo; `null` en las acciones globales (usuarios,
   * runners, ajustes, sesión). Es obligatorio decirlo: la auditoría se consulta por proyecto.
   */
  projectId: string | null;
  /** Qué se hizo, como `entidad.verbo`: `user.create`, `auth.login`. */
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Datos del cambio. Nunca contraseñas ni identificadores de sesión: ver `sanitizeDetails`. */
  details?: Record<string, unknown>;
}

/** Lo mínimo de Drizzle que hace falta: sirve la conexión y también una transacción. */
export type AuditWriter = Pick<Db, 'insert'>;

const FORBIDDEN_KEY = /pass|token|secret|hash|cookie|credential|authorization/i;

/** Quita, a cualquier profundidad, las claves que podrían llevar un secreto. */
export function sanitizeDetails(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !FORBIDDEN_KEY.test(key))
      .map(([key, inner]) => [key, sanitizeValue(inner)]),
  );
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && value !== null) {
    return sanitizeDetails(value as Record<string, unknown>);
  }
  return value;
}

/**
 * Escribe una entrada en `audit_log`. Toda ruta que cambia algo la llama, dentro de la misma
 * transacción que el cambio: o quedan los dos o ninguno.
 */
export async function recordAudit(db: AuditWriter, entry: AuditEntry): Promise<void> {
  await db.insert(schema.auditLog).values({
    actorUserId: entry.actorUserId,
    projectId: entry.projectId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    details: sanitizeDetails(entry.details ?? {}),
  });
}
