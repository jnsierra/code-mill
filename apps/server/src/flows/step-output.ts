import { REVIEW_OUTPUT_SCHEMA, flowDefinitionSchema, type FlowOutputSchema } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../skills/service.js';

const { flowRunSteps, flowRuns, flowVersions } = schema;

/**
 * Esquema de la salida estructurada que declara el paso de un flujo, o `null` si no declara
 * ninguna. Sale de la versión del flujo que quedó registrada en su ejecución, no de la vigente.
 *
 * Vive aparte de `flows/service.ts` porque lo necesita `runs/service.ts` (para armar el prompt
 * y para validar la salida al cerrar), y el servicio de flujos depende del de ejecuciones.
 */
export async function loadStepOutputSchema(
  db: DbOrTx,
  flowRunStepId: string,
): Promise<FlowOutputSchema | null> {
  const [row] = await db
    .select({
      stepKey: flowRunSteps.stepKey,
      type: flowRunSteps.type,
      definition: flowVersions.definition,
    })
    .from(flowRunSteps)
    .innerJoin(flowRuns, eq(flowRuns.id, flowRunSteps.flowRunId))
    .innerJoin(flowVersions, eq(flowVersions.id, flowRuns.flowVersionId))
    .where(eq(flowRunSteps.id, flowRunStepId));
  if (!row) return null;
  const definition = flowDefinitionSchema.parse(row.definition);
  // Una Revisión deja siempre la misma salida. La fila dice qué corre: la vuelta de un autor
  // lleva la clave de su paso Agente, y la pregunta de una Revisión no tiene ejecución.
  if (row.type === 'review') return REVIEW_OUTPUT_SCHEMA;
  const step = definition.steps.find((candidate) => candidate.key === row.stepKey);
  return step?.type === 'agent' ? (step.config.output ?? null) : null;
}
