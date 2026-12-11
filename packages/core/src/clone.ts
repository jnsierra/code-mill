import { z } from 'zod';

/*
 * Clonar agentes, skills y flujos de un proyecto a otro (`POST /api/p/:projectId/clone`, en el
 * proyecto destino). Lo comparten el servidor y el panel.
 *
 * Nunca se copia un secreto ni una referencia a uno: lo que dependía de un secreto en el origen
 * queda sin él en el destino y sale en `pending` ("falta configurar").
 */

export const CLONE_LIMITS = {
  /** Cuántos agentes, skills o flujos (de cada clase) admite una petición. */
  maxPerKind: 50,
} as const;

/** Qué hacer con algo elegido cuyo nombre ya existe en el destino. */
export const CLONE_IF_EXISTS = ['skip', 'new-version'] as const;
export type CloneIfExists = (typeof CLONE_IF_EXISTS)[number];

const ids = z.array(z.uuid()).max(CLONE_LIMITS.maxPerKind).default([]);

export const cloneProjectRequestSchema = z
  .object({
    /**
     * Proyecto del que se copia. No se valida como UUID aquí a propósito: uno mal formado, uno
     * que no existe y uno del que la persona no es miembro responden lo mismo.
     */
    sourceProjectId: z.string().max(100),
    skills: ids,
    agents: ids,
    flows: ids,
    /**
     * `skip` (por defecto): lo que ya existe con ese nombre en el destino no se toca y se informa
     * como conflicto. `new-version`: se le agrega una versión con el contenido del origen.
     */
    ifExists: z.enum(CLONE_IF_EXISTS).default('skip'),
  })
  .refine((value) => value.skills.length + value.agents.length + value.flows.length > 0, {
    error: 'Elige al menos una skill, un agente o un flujo',
  });
export type CloneProjectRequest = z.input<typeof cloneProjectRequestSchema>;

export const CLONE_KINDS = ['skill', 'agent', 'flow'] as const;
export type CloneKind = (typeof CLONE_KINDS)[number];

/**
 * Qué pasó con cada elemento elegido:
 * - `created`: no existía en el destino y se creó, en su versión 1.
 * - `new_version`: existía y se pidió `new-version`: tiene una versión más.
 * - `conflict`: existía y no se tocó.
 * - `unchanged`: existía y ya era igual a lo que se iba a copiar: no se creó ninguna versión.
 * - `failed`: no se pudo guardar en el destino; `message` dice por qué. Lo demás sigue su curso.
 */
export const CLONE_STATUSES = [
  'created',
  'new_version',
  'conflict',
  'unchanged',
  'failed',
] as const;
export type CloneStatus = (typeof CLONE_STATUSES)[number];

export const cloneItemSchema = z.object({
  kind: z.enum(CLONE_KINDS),
  name: z.string(),
  status: z.enum(CLONE_STATUSES),
  /** Versión que quedó vigente en el destino por este clonado; `null` si no se guardó nada. */
  version: z.number().int().nullable(),
  message: z.string().nullable(),
  /** Lo que falta configurar a mano en el destino. Nunca lleva el nombre ni el valor de un secreto. */
  pending: z.array(z.string()),
});
export type CloneItem = z.infer<typeof cloneItemSchema>;

export const cloneProjectResponseSchema = z.object({ items: z.array(cloneItemSchema) });
export type CloneProjectResponse = z.infer<typeof cloneProjectResponseSchema>;

export const CLONE_STATUS_LABELS: Record<CloneStatus, string> = {
  created: 'creado',
  new_version: 'versión nueva',
  conflict: 'ya existía, no se tocó',
  unchanged: 'ya era igual',
  failed: 'no se pudo copiar',
};
