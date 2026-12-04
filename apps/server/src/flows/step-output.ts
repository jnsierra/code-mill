import { flowDefinitionSchema, type FlowOutputSchema } from '@code-mill/core';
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
    .select({ stepKey: flowRunSteps.stepKey, definition: flowVersions.definition })
    .from(flowRunSteps)
    .innerJoin(flowRuns, eq(flowRuns.id, flowRunSteps.flowRunId))
    .innerJoin(flowVersions, eq(flowVersions.id, flowRuns.flowVersionId))
    .where(eq(flowRunSteps.id, flowRunStepId));
  if (!row) return null;
  const definition = flowDefinitionSchema.parse(row.definition);
  const step = definition.steps.find((candidate) => candidate.key === row.stepKey);
  return step?.type === 'agent' ? (step.config.output ?? null) : null;
}
