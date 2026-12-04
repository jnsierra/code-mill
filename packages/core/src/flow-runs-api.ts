import { z } from 'zod';
import { repoAccessSchema } from './branches.js';
import { engineSchema, runOriginSchema } from './enums.js';
import { flowRunStatusSchema, flowStepStatusSchema } from './flow-run-status.js';
import { FLOW_STEP_TYPES, flowProblemSchema } from './flows.js';
import { runStatusSchema } from './run-status.js';

/*
 * API del panel para las ejecuciones de flujo.
 */

/** Lanzar el flujo que tiene asignado un agente. El panel dice `panel`; la API, nada (`api`). */
export const launchFlowRunRequestSchema = z.object({
  agentId: z.uuid(),
  projectId: z.uuid(),
  instruction: z.string().trim().min(1, 'Escribe la instrucción').max(20_000),
  origin: z.enum(['panel', 'api']).default('api'),
});
export type LaunchFlowRunRequest = z.input<typeof launchFlowRunRequestSchema>;

export const flowRunListQuerySchema = z.object({
  status: flowRunStatusSchema.optional(),
  agentId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  flowId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Una ejecución de flujo como la muestra el panel, con los nombres de lo que referencia. */
export const flowRunSummarySchema = z.object({
  id: z.uuid(),
  status: flowRunStatusSchema,
  origin: runOriginSchema,
  instruction: z.string(),
  flowId: z.uuid(),
  flowName: z.string(),
  flowVersion: z.number().int(),
  /** Agente de cara. */
  agentId: z.uuid(),
  agentName: z.string(),
  projectId: z.uuid(),
  projectName: z.string(),
  branchName: z.string(),
  requestedByEmail: z.string().nullable(),
  error: z.string().nullable(),
  /** Suma de lo que informaron los pasos. `null` si ninguno informó costo. */
  costUsd: z.number().nullable(),
  maxCostUsd: z.number().nullable(),
  deadlineAt: z.coerce.date(),
  createdAt: z.coerce.date(),
  finishedAt: z.coerce.date().nullable(),
});
export type FlowRunSummary = z.infer<typeof flowRunSummarySchema>;

/** Un paso de la definición con lo que le pasó en esta ejecución. */
export const flowRunStepViewSchema = z.object({
  key: z.string(),
  name: z.string(),
  type: z.enum(FLOW_STEP_TYPES),
  /** Solo en pasos que corren un agente. */
  agentName: z.string().nullable(),
  agentVersion: z.number().int().nullable(),
  repoAccess: repoAccessSchema.nullable(),
  /** `null`: el flujo todavía no llegó a este paso, o no pasó por él. */
  status: flowStepStatusSchema.nullable(),
  /** Ejecución que corrió el paso, con su estado y su costo. */
  runId: z.uuid().nullable(),
  runStatus: runStatusSchema.nullable(),
  costUsd: z.number().nullable(),
  /** Lo que recibió: el pedido y las salidas de otros pasos. */
  input: z.record(z.string(), z.unknown()).nullable(),
  /** Su salida estructurada; en una Condición, el valor comparado y la rama tomada. */
  output: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  startedAt: z.coerce.date().nullable(),
  finishedAt: z.coerce.date().nullable(),
});
export type FlowRunStepView = z.infer<typeof flowRunStepViewSchema>;

export const flowRunEventViewSchema = z.object({
  id: z.number().int(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.coerce.date(),
});
export type FlowRunEventView = z.infer<typeof flowRunEventViewSchema>;

export const flowRunListResponseSchema = z.object({ flowRuns: z.array(flowRunSummarySchema) });
export const flowRunResponseSchema = z.object({ flowRun: flowRunSummarySchema });
export const flowRunDetailResponseSchema = z.object({
  flowRun: flowRunSummarySchema,
  steps: z.array(flowRunStepViewSchema),
  events: z.array(flowRunEventViewSchema),
});
export type FlowRunDetailResponse = z.infer<typeof flowRunDetailResponseSchema>;

/** Salida de una Condición: qué valor comparó y por dónde siguió. */
export const conditionStepOutputSchema = z.object({
  value: z.unknown().optional(),
  /** Posición de la rama tomada (desde 0), o `otherwise`. */
  branch: z.union([z.number().int(), z.literal('otherwise')]),
  next: z.array(z.string()),
});
export type ConditionStepOutput = z.infer<typeof conditionStepOutputSchema>;

/** Lo que recibiría el agente de un paso si el flujo corriera ahora. */
export const flowStepPreviewResponseSchema = z.object({
  step: z.string(),
  agentName: z.string(),
  agentVersion: z.number().int(),
  engine: engineSchema,
  model: z.string(),
  repoAccess: repoAccessSchema,
  /** Prompt completo, con un pedido y unas salidas de ejemplo en el lugar de los reales. */
  prompt: z.string(),
  skills: z.array(z.object({ name: z.string(), version: z.number().int() })),
  /** Lo que hoy impediría ejecutar el flujo. */
  problems: z.array(flowProblemSchema),
});
export type FlowStepPreviewResponse = z.infer<typeof flowStepPreviewResponseSchema>;
