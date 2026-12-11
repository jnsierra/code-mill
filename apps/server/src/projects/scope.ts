import type { schema } from '@code-mill/db';
import { and, eq, type SQL } from 'drizzle-orm';

/** Tablas con `project_id`: lo que una ruta de `/api/p/:projectId` puede consultar directamente. */
type ProjectTable =
  | typeof schema.agents
  | typeof schema.skills
  | typeof schema.flows
  | typeof schema.secrets
  | typeof schema.runs
  | typeof schema.flowRuns
  | typeof schema.auditLog;

/**
 * Condición de toda consulta de una ruta de proyecto: las filas de `table` que son del proyecto
 * y además cumplen `conditions`. Es el único lugar donde se escribe el filtro por proyecto: una
 * ruta nunca arma su propio `eq(tabla.projectId, …)`. Así, un id de otro proyecto no se
 * encuentra y la ruta responde el mismo 404 que con un id que no existe.
 *
 * Las tablas hijas (versiones, eventos, artefactos, pasos) no tienen `project_id`: se consultan
 * siempre después de haber encontrado a su padre con esta condición, o uniéndolas a él.
 */
export function inProject(
  table: ProjectTable,
  projectId: string,
  ...conditions: (SQL | undefined)[]
): SQL {
  const scoped = and(eq(table.projectId, projectId), ...conditions);
  if (!scoped) throw new Error('inProject sin condición');
  return scoped;
}
