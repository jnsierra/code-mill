import { z } from 'zod';
import { repoAccessSchema } from './branches.js';
import { engineSchema, runOriginSchema } from './enums.js';
import { flowRunStatusSchema, flowStepStatusSchema } from './flow-run-status.js';
import {
  FLOW_STEP_TYPES,
  QUESTION_OUTPUT_FIELD,
  RECORDING_OUTPUT_FIELDS,
  RECORDING_VIDEO_VALUES,
  REVIEW_OUTPUT_FIELDS,
  REVIEW_VERDICTS,
  flowProblemSchema,
} from './flows.js';
import { runStatusSchema } from './run-status.js';

/*
 * API del panel para las ejecuciones de flujo.
 */

/**
 * Lanzar el flujo que tiene asignado un agente. El proyecto lo pone la ruta
 * (`/api/p/:projectId/flow-runs`). El panel dice `panel`; la API, nada (`api`).
 */
export const launchFlowRunRequestSchema = z.object({
  agentId: z.uuid(),
  instruction: z.string().trim().min(1, 'Escribe la instrucción').max(20_000),
  origin: z.enum(['panel', 'api']).default('api'),
});
export type LaunchFlowRunRequest = z.input<typeof launchFlowRunRequestSchema>;

/** Largo máximo de lo que se busca en la lista de ejecuciones de flujo. */
export const FLOW_RUN_SEARCH_MAX = 100;

export const flowRunListQuerySchema = z.object({
  status: flowRunStatusSchema.optional(),
  agentId: z.uuid().optional(),
  flowId: z.uuid().optional(),
  /**
   * Búsqueda libre: el pedido (la clave del caso, `DA-69`), el branch (`code-mill/c69319a8`, con o
   * sin el prefijo), el comienzo del id o el título del caso. Sin distinguir mayúsculas.
   */
  q: z.string().trim().max(FLOW_RUN_SEARCH_MAX).optional(),
  /** Solo la corrida más reciente de cada pedido (cada caso corre varias veces). */
  latestPerCase: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type FlowRunListQuery = z.input<typeof flowRunListQuerySchema>;

/** Una ejecución de flujo como la muestra el panel, con los nombres de lo que referencia. */
export const flowRunSummarySchema = z.object({
  id: z.uuid(),
  status: flowRunStatusSchema,
  origin: runOriginSchema,
  instruction: z.string(),
  /** Título del caso, si algún paso lo dejó en su salida (`titulo`). */
  caseTitle: z.string().nullable(),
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

/** Un archivo que dejó un paso: un artefacto de su ejecución. Se descarga por la ruta de ella. */
export const flowRunStepFileViewSchema = z.object({
  id: z.uuid(),
  /** Ejecución a la que pertenece: `/api/p/<proyecto>/runs/<runId>/artifacts/<id>`. */
  runId: z.uuid(),
  name: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
});
export type FlowRunStepFileView = z.infer<typeof flowRunStepFileViewSchema>;

/** Una vuelta de un paso que corre un agente: su ejecución, lo que recibió y lo que dejó. */
export const flowRunRoundViewSchema = z.object({
  /** Vuelta del paso, desde 1. */
  iteration: z.number().int(),
  status: flowStepStatusSchema,
  runId: z.uuid().nullable(),
  runStatus: runStatusSchema.nullable(),
  costUsd: z.number().nullable(),
  input: z.record(z.string(), z.unknown()).nullable(),
  output: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  /** Archivos que dejó esta vuelta. */
  files: z.array(flowRunStepFileViewSchema),
  startedAt: z.coerce.date(),
  finishedAt: z.coerce.date().nullable(),
});
export type FlowRunRoundView = z.infer<typeof flowRunRoundViewSchema>;

/** La pregunta que abre una Revisión al llegar a su máximo de vueltas con observaciones. */
export const flowRunReviewQuestionViewSchema = z.object({
  status: flowStepStatusSchema,
  input: z.record(z.string(), z.unknown()).nullable(),
  output: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  waitingUntil: z.coerce.date().nullable(),
  answeredBySlackUserId: z.string().nullable(),
  /** Nombre de quien respondió, si Slack lo dio; si no, se muestra el identificador. */
  answeredBySlackUserName: z.string().nullable().default(null),
  startedAt: z.coerce.date(),
  finishedAt: z.coerce.date().nullable(),
});
export type FlowRunReviewQuestionView = z.infer<typeof flowRunReviewQuestionViewSchema>;

/**
 * Un paso de la definición con lo que le pasó en esta ejecución. Si el paso dio varias vueltas
 * (una Revisión y su autor), los campos de arriba son los de la última y `rounds` las trae todas.
 */
export const flowRunStepViewSchema = z.object({
  key: z.string(),
  name: z.string(),
  type: z.enum(FLOW_STEP_TYPES),
  /** Solo en pasos que corren un agente. */
  agentName: z.string().nullable(),
  agentVersion: z.number().int().nullable(),
  /** Motor de esa versión del agente (la que resolvió la ejecución, no la vigente). */
  engine: engineSchema.nullable().default(null),
  repoAccess: repoAccessSchema.nullable(),
  /** `null`: el flujo todavía no llegó a este paso, o no pasó por él. */
  status: flowStepStatusSchema.nullable(),
  /** Ejecución que corrió el paso, con su estado y su costo. */
  runId: z.uuid().nullable(),
  runStatus: runStatusSchema.nullable(),
  /** Costo del paso: la suma de sus vueltas. */
  costUsd: z.number().nullable(),
  /** Lo que recibió: el pedido y las salidas de otros pasos. */
  input: z.record(z.string(), z.unknown()).nullable(),
  /** Su salida estructurada; en una Condición, el valor comparado y la rama tomada. */
  output: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  /** Pregunta: hasta cuándo espera, y el usuario de Slack que respondió. */
  waitingUntil: z.coerce.date().nullable(),
  answeredBySlackUserId: z.string().nullable(),
  answeredBySlackUserName: z.string().nullable().default(null),
  startedAt: z.coerce.date().nullable(),
  finishedAt: z.coerce.date().nullable(),
  /**
   * Archivos del paso: los que dejó su última vuelta o, en una Entrega de archivos, los que
   * entrega.
   */
  files: z.array(flowRunStepFileViewSchema),
  /** Vueltas del paso, de la primera a la última. Vacía si no arrancó. */
  rounds: z.array(flowRunRoundViewSchema),
  /**
   * Solo en una Revisión: tope de vueltas y la pregunta que abrió al llegar a él. En una
   * Grabación del branch, `reviewQuestion` es la pregunta de lo nativo, si la hubo.
   */
  maxRounds: z.number().int().nullable(),
  reviewQuestion: flowRunReviewQuestionViewSchema.nullable(),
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
  /** Repos del proyecto en los que algún paso subió el branch del requerimiento. */
  pushedRepos: z.array(z.string()).default([]),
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

/** Lo que un paso guarda de los archivos que recibe de otros (`flow_run_steps.input.files`). */
export const flowStepInputFilesSchema = z.array(
  z.object({
    step: z.string(),
    files: z
      .array(z.object({ artifactId: z.uuid(), name: z.string(), sizeBytes: z.number().int() }))
      .nullable(),
  }),
);

/**
 * Lo que un paso Grabación guarda al arrancar (`flow_run_steps.input`). Con `source: branch`
 * lleva además el bundle que se sirve a la app (en `files`, el mismo camino que los archivos
 * entre pasos) y, en la vuelta que compila lo nativo del branch, quién lo autorizó en Slack.
 */
export const recordingStepInputSchema = z.object({
  source: z.enum(['base', 'branch']).default('base'),
  test: z.string().optional(),
  /** Campo de una salida anterior del que salió la prueba. */
  ref: z.string().optional(),
  files: flowStepInputFilesSchema.optional(),
  nativeBuild: z
    .object({ slackUserId: z.string(), slackUserName: z.string().nullable() })
    .optional(),
});
export type RecordingStepInput = z.infer<typeof recordingStepInputSchema>;

/** Salida de una Grabación: si hubo video y qué archivos nativos cambió el branch. */
export const recordingStepOutputSchema = z.object({
  [RECORDING_OUTPUT_FIELDS.video]: z.enum(RECORDING_VIDEO_VALUES),
  [RECORDING_OUTPUT_FIELDS.nativeChanges]: z.array(z.string()),
});
export type RecordingStepOutput = z.infer<typeof recordingStepOutputSchema>;

/** Un archivo de una Entrega de archivos. */
export const deliveryFileSchema = z.object({
  artifactId: z.uuid(),
  runId: z.uuid(),
  name: z.string(),
  sizeBytes: z.number().int(),
  contentType: z.string(),
});
export type DeliveryFile = z.infer<typeof deliveryFileSchema>;

/**
 * Lo que una Entrega de archivos guarda al abrirse (`flow_run_steps.input`) y deja como salida
 * al cerrarse bien: el texto ya armado y los archivos, que son artefactos del paso de origen.
 */
export const fileDeliverySchema = z.object({
  kind: z.literal('files'),
  /** Paso del que salen los archivos. */
  step: z.string(),
  text: z.string(),
  files: z.array(deliveryFileSchema),
});
export type FileDelivery = z.infer<typeof fileDeliverySchema>;

/** Cuánto espera una Entrega de archivos a que Slack los reciba. Después, el paso falla. */
export const FILE_DELIVERY_TIMEOUT_SECONDS = 15 * 60;

/** Una opción de una Pregunta: el valor fijo que deja como respuesta y lo que dice su botón. */
export const questionOptionSchema = z.object({ value: z.string(), label: z.string() });
export type QuestionOption = z.infer<typeof questionOptionSchema>;

/**
 * Lo que una Pregunta guarda al abrirse (`flow_run_steps.input`): el texto ya armado, con los
 * campos de otros pasos insertados como dato, y las opciones.
 */
export const questionStepInputSchema = z.object({
  text: z.string(),
  options: z.array(questionOptionSchema),
  /** Valor que se toma si nadie responde a tiempo. */
  defaultOption: z.string().optional(),
});
export type QuestionStepInput = z.infer<typeof questionStepInputSchema>;

/** Cómo se respondió una Pregunta: con un botón, con un texto en el hilo o por vencimiento. */
export const QUESTION_ANSWER_SOURCES = ['button', 'text', 'default'] as const;
export type QuestionAnswerSource = (typeof QUESTION_ANSWER_SOURCES)[number];

/** Salida de una Pregunta: el valor de la opción elegida y cómo llegó. */
export const questionStepOutputSchema = z.object({
  [QUESTION_OUTPUT_FIELD]: z.string(),
  via: z.enum(QUESTION_ANSWER_SOURCES).optional(),
});
export type QuestionStepOutput = z.infer<typeof questionStepOutputSchema>;

/**
 * Salida de una Revisión: el veredicto y lo que el autor debe corregir. Con "observaciones"
 * tiene que haber al menos una: sin ellas el autor no tendría nada que hacer.
 */
export const reviewStepOutputSchema = z
  .object({
    [REVIEW_OUTPUT_FIELDS.verdict]: z.enum(REVIEW_VERDICTS),
    [REVIEW_OUTPUT_FIELDS.observations]: z.array(z.string()),
  })
  .refine((output) => output.veredicto === 'aprobado' || output.observaciones.length > 0, {
    error: 'La revisión dio el veredicto "observaciones" sin dejar ninguna observación',
  });
export type ReviewStepOutput = z.infer<typeof reviewStepOutputSchema>;

/**
 * La opción que un texto escrito en el hilo elige, o `null`. No se interpreta nada: el texto
 * solo se compara con el valor y con la etiqueta de cada opción, sin distinguir mayúsculas ni
 * los espacios de los extremos. Si coincide con más de una opción, no elige ninguna.
 */
export function matchQuestionOption(
  options: readonly QuestionOption[],
  text: string,
): QuestionOption | null {
  const wanted = text.trim().toLowerCase();
  if (wanted === '') return null;
  const matches = options.filter(
    (option) =>
      option.value.trim().toLowerCase() === wanted || option.label.trim().toLowerCase() === wanted,
  );
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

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
