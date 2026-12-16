import {
  REVIEW_OUTPUT_SCHEMA,
  flowDefinitionSchema,
  flowFeedbackInputFilesSchema,
  flowStepInputFilesSchema,
  type FlowOutputSchema,
  type RunnerJob,
  type VerifyCommand,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../skills/service.js';

const { flowRunFeedback, flowRunSteps, flowRunTestGuides, flowRuns, flowVersions } = schema;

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

/**
 * Si el paso de un flujo genera el bundle de JavaScript al terminar (fase 21): un paso Agente
 * que escribe con `config.bundle`. La vuelta de un autor que vuelve de una Revisión también.
 */
export async function loadStepBundle(db: DbOrTx, flowRunStepId: string): Promise<boolean> {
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
  if (row?.type !== 'agent') return false;
  const definition = flowDefinitionSchema.parse(row.definition);
  const step = definition.steps.find((candidate) => candidate.key === row.stepKey);
  return (
    step?.type === 'agent' && step.config.repoAccess === 'write' && step.config.bundle === true
  );
}

/**
 * Los comandos de verificación del paso de un flujo (fase V1): los de un paso Agente que
 * escribe con `config.verify`. La vuelta de un autor que vuelve de una Revisión también. Salen
 * de la versión del flujo que quedó registrada en su ejecución. Vacío: el paso no se verifica.
 */
export async function loadStepVerify(db: DbOrTx, flowRunStepId: string): Promise<VerifyCommand[]> {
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
  if (row?.type !== 'agent') return [];
  const definition = flowDefinitionSchema.parse(row.definition);
  const step = definition.steps.find((candidate) => candidate.key === row.stepKey);
  if (step?.type !== 'agent' || step.config.repoAccess !== 'write') return [];
  return step.config.verify?.commands ?? [];
}

/**
 * Si el paso de un flujo pide la carpeta de evidencias del proyecto: un paso Agente con
 * `config.evidence`, escriba o no (el montaje es de solo lectura). La vuelta de un autor que
 * vuelve de una Revisión también.
 */
export async function loadStepEvidence(db: DbOrTx, flowRunStepId: string): Promise<boolean> {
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
  if (row?.type !== 'agent') return false;
  const definition = flowDefinitionSchema.parse(row.definition);
  const step = definition.steps.find((candidate) => candidate.key === row.stepKey);
  return step?.type === 'agent' && step.config.evidence === true;
}

/**
 * Los archivos de pasos anteriores que recibe el paso de un flujo: los que el motor eligió y
 * guardó en `flow_run_steps.input.files` al arrancarlo. De aquí sale lo que el trabajo le dice
 * al runner que descargue, y es también lo único que la ruta de descarga le entrega: artefactos
 * de pasos de esa misma ejecución de flujo, y solo los elegidos para este paso.
 */
export async function loadStepInputFiles(
  db: DbOrTx,
  flowRunStepId: string,
): Promise<RunnerJob['inputFiles']> {
  const [row] = await db
    .select({ input: flowRunSteps.input })
    .from(flowRunSteps)
    .where(eq(flowRunSteps.id, flowRunStepId));
  const parsed = flowStepInputFilesSchema.safeParse(row?.input?.files);
  if (!parsed.success) return [];
  return parsed.data.flatMap((source) =>
    (source.files ?? []).map((file) => ({ ...file, step: source.step })),
  );
}

/**
 * Los archivos de entrada de una ejecución, sea lo que sea: lo que el trabajo le dice al runner
 * que descargue y lo único que la ruta de descarga le entrega. Es el único sitio que lo decide.
 *
 * - El paso de un flujo recibe los que el motor eligió (`loadStepInputFiles`).
 * - La ejecución que analiza una corrida recibe los de `flow_run_feedback.input_files`: el
 *   material que generó el servidor y los artefactos elegidos de los pasos de esa corrida.
 * - La que redacta la guía de pruebas de una corrida recibe los de `flow_run_test_guides.input_files`
 *   (el material que generó el servidor).
 * - Cualquier otra, ninguno.
 */
export async function loadRunInputFiles(
  db: DbOrTx,
  run: { id: string; flowRunStepId: string | null },
): Promise<RunnerJob['inputFiles']> {
  if (run.flowRunStepId !== null) return loadStepInputFiles(db, run.flowRunStepId);
  const [row] = await db
    .select({ inputFiles: flowRunFeedback.inputFiles })
    .from(flowRunFeedback)
    .where(eq(flowRunFeedback.analysisRunId, run.id));
  if (row) {
    const parsed = flowFeedbackInputFilesSchema.safeParse(row.inputFiles);
    return parsed.success ? parsed.data : [];
  }
  const [guide] = await db
    .select({ inputFiles: flowRunTestGuides.inputFiles })
    .from(flowRunTestGuides)
    .where(eq(flowRunTestGuides.generationRunId, run.id));
  const parsed = flowFeedbackInputFilesSchema.safeParse(guide?.inputFiles);
  return parsed.success ? parsed.data : [];
}
