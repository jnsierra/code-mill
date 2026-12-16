import { z } from 'zod';
import { repoAccessSchema } from './branches.js';
import {
  engineSchema,
  projectRepoKindSchema,
  runKindSchema,
  runOriginSchema,
  runnerDriverSchema,
  userRoleSchema,
} from './enums.js';
import { flowFeedbackInputFileSchema } from './flow-feedback.js';
import { testGuideResultsSchema } from './flow-test-guide.js';
import { flowRunStatusSchema, flowStepStatusSchema } from './flow-run-status.js';
import { flowDefinitionSchema } from './flows.js';
import { agentParametersSchema, externalApisSchema } from './external-apis.js';
import { mcpServersSchema } from './mcp.js';
import { runStatusSchema } from './run-status.js';
import { skillImprovementStatusSchema } from './skill-improvements.js';
import { runVerificationSchema } from './verification.js';

/*
 * Un esquema por entidad del modelo de datos, con la forma en que la entidad sale de la base.
 *
 * Los campos sensibles (hash de contraseña, hash de tokens, valor cifrado de un secreto) no
 * forman parte de estos esquemas: nunca viajan fuera del servidor. `packages/db` comprueba al
 * compilar que cada esquema coincide con su tabla.
 *
 * Las fechas usan `z.coerce.date()` para que el mismo esquema valide una fila (Date) y una
 * respuesta JSON (texto ISO).
 */

const id = z.uuid();
const date = z.coerce.date();
const json = z.record(z.string(), z.unknown());

// ---------- Proyectos ----------

export const projectSchema = z.object({
  id,
  name: z.string().min(1),
  defaultEngine: engineSchema,
  /** Hosts que el sandbox puede alcanzar además del proveedor de su motor. */
  allowedNetworkHosts: z.array(z.string().min(1)),
  /** Autor (y committer) de los commits que hace un agente dentro del sandbox. */
  gitAuthorName: z.string().min(1),
  gitAuthorEmail: z.string().min(1),
  /** Perfil de suscripción de IA del runner (solo el nombre). `null`: el login global de `sbx`. */
  engineProfile: z.string().min(1).nullable(),
  active: z.boolean(),
  createdAt: date,
  updatedAt: date,
});
export type Project = z.infer<typeof projectSchema>;

/**
 * Un repo de git de un proyecto. `work`: un agente puede trabajar en él (y subir su branch).
 * `reference`: solo se consulta. Cada proyecto tiene un repo principal (`isDefault`), que es de
 * trabajo y está activo.
 */
export const projectRepoSchema = z.object({
  id,
  projectId: id,
  /** Único en el proyecto. Es también el nombre de su carpeta, en el host y en el sandbox. */
  name: z.string().min(1),
  kind: projectRepoKindSchema,
  repoUrl: z.string().min(1),
  /** Branch base: de él nace el branch de cada requerimiento y a él nunca sube el runner. */
  defaultBranch: z.string().min(1),
  /** Branches a los que el runner nunca sube, además del branch base. */
  forbiddenBranches: z.array(z.string().min(1)),
  /** Rutas que un commit subido por el runner no puede tocar. */
  protectedPaths: z.array(z.string().min(1)),
  /** Prefijos que el asunto de un commit subido por el runner no puede tener. */
  forbiddenCommitPrefixes: z.array(z.string().min(1)),
  /** Perfil de cuenta de git del runner (solo el nombre). `null`: la config de git del host. */
  gitAccount: z.string().min(1).nullable(),
  isDefault: z.boolean(),
  active: z.boolean(),
  createdAt: date,
  updatedAt: date,
});
export type ProjectRepo = z.infer<typeof projectRepoSchema>;

/** Rol de una persona dentro de un proyecto. */
export const projectMemberSchema = z.object({
  id,
  projectId: id,
  userId: id,
  role: userRoleSchema,
  createdAt: date,
});
export type ProjectMember = z.infer<typeof projectMemberSchema>;

export const projectSlackChannelSchema = z.object({
  id,
  projectId: id,
  slackChannelId: z.string().min(1),
  name: z.string().nullable(),
  createdAt: date,
});
export type ProjectSlackChannel = z.infer<typeof projectSlackChannelSchema>;

export const projectSlackUserSchema = z.object({
  id,
  projectId: id,
  slackUserId: z.string().min(1),
  name: z.string().nullable(),
  createdAt: date,
});
export type ProjectSlackUser = z.infer<typeof projectSlackUserSchema>;

// ---------- Skills ----------

export const skillSchema = z.object({
  id,
  projectId: id,
  name: z.string().min(1),
  description: z.string(),
  createdAt: date,
  updatedAt: date,
});
export type Skill = z.infer<typeof skillSchema>;

export const skillVersionSchema = z.object({
  id,
  skillId: id,
  version: z.number().int().min(1),
  skillMd: z.string(),
  createdByUserId: id.nullable(),
  createdAt: date,
});
export type SkillVersion = z.infer<typeof skillVersionSchema>;

/** Metadatos de un archivo adjunto. El contenido se pide aparte. */
export const skillFileSchema = z.object({
  id,
  skillVersionId: id,
  /** Ruta relativa a la carpeta de la skill. */
  path: z.string().min(1),
  sizeBytes: z.number().int().min(0),
});
export type SkillFile = z.infer<typeof skillFileSchema>;

export const skillImprovementSchema = z.object({
  id,
  runId: id,
  improvementRunId: id,
  skillId: id,
  baseSkillVersionId: id,
  feedback: z.string(),
  status: skillImprovementStatusSchema,
  appliedVersion: z.number().int().min(1).nullable(),
  createdByUserId: id.nullable(),
  decidedByUserId: id.nullable(),
  createdAt: date,
  updatedAt: date,
});
export type SkillImprovement = z.infer<typeof skillImprovementSchema>;

// ---------- Agentes ----------

export const agentSchema = z.object({
  id,
  projectId: id,
  name: z.string().min(1),
  description: z.string(),
  active: z.boolean(),
  slackBotTokenSecretId: id.nullable(),
  slackAppTokenSecretId: id.nullable(),
  /** Flujo que lanza este agente en vez de una ejecución suelta. `null`: sin flujo. */
  flowId: id.nullable(),
  /** Repo del proyecto sobre el que trabaja. `null`: el repo principal. */
  repoId: id.nullable(),
  createdAt: date,
  updatedAt: date,
});
export type Agent = z.infer<typeof agentSchema>;

export const agentVersionSchema = z.object({
  id,
  agentId: id,
  version: z.number().int().min(1),
  engine: engineSchema,
  model: z.string().min(1),
  rolePrompt: z.string(),
  maxDurationSeconds: z.number().int().min(1),
  maxTurns: z.number().int().min(1),
  /** Herramientas del motor bloqueadas en esta versión. Vacía: ninguna. Solo aplica a Claude. */
  disallowedTools: z.array(z.string().min(1)),
  /** Servidores MCP remotos, con referencias a secretos (nunca valores). */
  mcpServers: mcpServersSchema,
  /** APIs externas, con referencias a secretos (nunca valores). */
  externalApis: externalApisSchema,
  /** Parámetros no secretos que van al prompt. */
  parameters: agentParametersSchema,
  createdByUserId: id.nullable(),
  createdAt: date,
});
export type AgentVersion = z.infer<typeof agentVersionSchema>;

export const agentVersionSkillSchema = z.object({
  agentVersionId: id,
  skillId: id,
  /** Versión fijada. `null` significa "la última al crear la ejecución". */
  skillVersionId: id.nullable(),
});
export type AgentVersionSkill = z.infer<typeof agentVersionSkillSchema>;

// ---------- Flujos ----------

export const flowSchema = z.object({
  id,
  projectId: id,
  name: z.string().min(1),
  description: z.string(),
  active: z.boolean(),
  createdAt: date,
  updatedAt: date,
});
export type Flow = z.infer<typeof flowSchema>;

export const flowVersionSchema = z.object({
  id,
  flowId: id,
  version: z.number().int().min(1),
  /** La lista de pasos, ya validada al guardar. */
  definition: flowDefinitionSchema,
  createdByUserId: id.nullable(),
  createdAt: date,
});
export type FlowVersion = z.infer<typeof flowVersionSchema>;

/** Versión exacta de cada agente y de sus skills, resuelta al crear la ejecución del flujo. */
export const flowRunResolvedSchema = z.object({
  /** Por nombre de agente, como lo citan los pasos. */
  agents: z.record(
    z.string(),
    z.object({
      agentId: id,
      agentVersionId: id,
      version: z.number().int(),
      skills: z.array(
        z.object({
          skillId: id,
          name: z.string(),
          skillVersionId: id,
          version: z.number().int(),
        }),
      ),
    }),
  ),
});
export type FlowRunResolved = z.infer<typeof flowRunResolvedSchema>;

export const flowRunSchema = z.object({
  id,
  flowId: id,
  /** Versión exacta del flujo con la que corre. */
  flowVersionId: id,
  /** Agente de cara: el que tenía asignado el flujo cuando se lanzó. */
  agentId: id,
  projectId: id,
  origin: runOriginSchema,
  /** El pedido original. Viaja como dato a los pasos que lo reciben. */
  instruction: z.string(),
  requestedByUserId: id.nullable(),
  status: flowRunStatusSchema,
  /** Branch `code-mill/<id>` del requerimiento: todos los pasos trabajan sobre él. */
  branchName: z.string().min(1),
  resolved: flowRunResolvedSchema,
  costUsd: z.number().min(0).nullable(),
  maxCostUsd: z.number().min(0).nullable(),
  deadlineAt: date,
  error: z.string().nullable(),
  /** Hilo de Slack donde se pidió. Las ejecuciones de sus pasos no lo llevan. */
  slackChannelId: z.string().nullable(),
  slackThreadTs: z.string().nullable(),
  slackUserId: z.string().nullable(),
  /** Cuándo se publicó el final en el hilo. `null`: todavía falta publicarlo. */
  slackReportedAt: date.nullable(),
  /** Cuándo salió en el hilo el último informe de avance. `null`: todavía ninguno. */
  slackProgressAt: date.nullable(),
  createdAt: date,
  updatedAt: date,
  finishedAt: date.nullable(),
});
export type FlowRun = z.infer<typeof flowRunSchema>;

export const flowRunStepSchema = z.object({
  id,
  flowRunId: id,
  stepKey: z.string().min(1),
  /** Vuelta del paso, desde 1. Solo una Revisión hará repetir un paso. */
  iteration: z.number().int().min(1),
  type: z.string().min(1),
  status: flowStepStatusSchema,
  /** Ejecución que corre el paso. `null` si el paso no usa runner. */
  runId: id.nullable(),
  input: json.nullable(),
  output: json.nullable(),
  error: z.string().nullable(),
  /**
   * Cuándo se publicó en el hilo lo que este paso tenía que decir: una entrega, su fallo o, en
   * una Pregunta, cómo se cerró.
   */
  slackReportedAt: date.nullable(),
  /** Pregunta: hasta cuándo espera la respuesta. */
  waitingUntil: date.nullable(),
  /** Pregunta: cuándo se publicó en el hilo, y el mensaje de Slack que lleva los botones. */
  slackAskedAt: date.nullable(),
  slackMessageTs: z.string().nullable(),
  /** Pregunta: usuario de Slack que respondió. `null` si venció o se cerró sin respuesta. */
  answeredBySlackUserId: z.string().nullable(),
  /** Pregunta: nombre de quien respondió, si Slack lo dio. */
  answeredBySlackUserName: z.string().nullable(),
  createdAt: date,
  updatedAt: date,
  finishedAt: date.nullable(),
});
export type FlowRunStep = z.infer<typeof flowRunStepSchema>;

export const flowRunEventSchema = z.object({
  id: z.number().int(),
  flowRunId: id,
  type: z.string().min(1),
  payload: json,
  createdAt: date,
});
export type FlowRunEvent = z.infer<typeof flowRunEventSchema>;

export const flowRunFeedbackSchema = z.object({
  id,
  /** Corrida analizada. */
  flowRunId: id,
  /** Ejecución del analista que redacta el informe. */
  analysisRunId: id,
  /** Qué esperaba la persona y qué dice que se entregó. */
  expected: z.string(),
  delivered: z.string(),
  /** Lo único que el runner puede pedir como insumo de la ejecución de análisis. */
  inputFiles: z.array(flowFeedbackInputFileSchema),
  createdByUserId: id.nullable(),
  createdAt: date,
  updatedAt: date,
});
export type FlowRunFeedback = z.infer<typeof flowRunFeedbackSchema>;

export const flowRunTestGuideSchema = z.object({
  id,
  /** Corrida cuyo branch se prueba. */
  flowRunId: id,
  /** Ejecución del agente que redacta la guía. */
  generationRunId: id,
  /** Lo único que el runner puede pedir como insumo de esa ejecución. */
  inputFiles: z.array(flowFeedbackInputFileSchema),
  /** Marcas de la persona por identificador de paso de la guía. */
  results: testGuideResultsSchema,
  createdByUserId: id.nullable(),
  createdAt: date,
  updatedAt: date,
});
export type FlowRunTestGuide = z.infer<typeof flowRunTestGuideSchema>;

// ---------- Runners ----------

export const runnerSchema = z.object({
  id,
  name: z.string().min(1),
  driver: runnerDriverSchema,
  /** Ejecuciones simultáneas que acepta este runner. */
  capacity: z.number().int().min(1),
  /** Grabaciones simultáneas: 1 si el host tiene el simulador, 0 si no graba. */
  recordingCapacity: z.number().int().min(0).max(1),
  enabled: z.boolean(),
  lastHeartbeatAt: date.nullable(),
  createdAt: date,
  updatedAt: date,
});
export type Runner = z.infer<typeof runnerSchema>;

// ---------- Ejecuciones ----------

export const runSchema = z.object({
  id,
  /** `agent` o `recording`. Una grabación no tiene agente: sus dos columnas van vacías. */
  kind: runKindSchema,
  agentId: id.nullable(),
  agentVersionId: id.nullable(),
  projectId: id,
  /** Repo del proyecto sobre el que trabaja; se fija al crearla. */
  repoId: id,
  origin: runOriginSchema,
  /** Lo que pidió el usuario. Viaja como dato al prompt; nunca se ejecuta en el host. */
  instruction: z.string(),
  status: runStatusSchema,
  /** `write`: al terminar, el runner sube el trabajo a `workBranch`. */
  repoAccess: repoAccessSchema,
  /** Branch `code-mill/<id>` sobre el que trabaja. `null`: el branch base, solo lectura. */
  workBranch: z.string().nullable(),
  slackChannelId: z.string().nullable(),
  slackThreadTs: z.string().nullable(),
  slackUserId: z.string().nullable(),
  /** Cuándo se publicó el final en el hilo de Slack. */
  slackReportedAt: date.nullable(),
  requestedByUserId: id.nullable(),
  runnerId: id.nullable(),
  /** Veces que un runner la reclamó. */
  attempt: z.number().int().min(0),
  /** Eventos del runner aceptados en el intento actual; uso interno del protocolo. */
  runnerEventCursor: z.number().int().min(0),
  error: z.string().nullable(),
  costUsd: z.number().min(0).nullable(),
  /** Paso de una ejecución de flujo al que pertenece. `null`: es una ejecución suelta. */
  flowRunStepId: id.nullable(),
  /** Salida estructurada del paso, ya validada contra su esquema. */
  output: json.nullable(),
  /** Lo que informó el runner de los comandos de verificación del paso. `null`: no se verifica. */
  verification: runVerificationSchema.nullable(),
  /**
   * Prueba que graba una ejecución `recording`: ruta relativa a la carpeta de pruebas de la
   * receta. Es un dato: el runner comprueba que sea un archivo de esa carpeta.
   */
  recordingTest: z.string().nullable(),
  createdAt: date,
  updatedAt: date,
  claimedAt: date.nullable(),
  startedAt: date.nullable(),
  finishedAt: date.nullable(),
});
export type Run = z.infer<typeof runSchema>;

/** Versión exacta de cada skill que recibió una ejecución. */
export const runSkillSchema = z.object({
  runId: id,
  skillVersionId: id,
});
export type RunSkill = z.infer<typeof runSkillSchema>;

export const runEventSchema = z.object({
  id: z.number().int(),
  runId: id,
  /** Orden dentro de la ejecución, desde 1. Sirve para reanudar el flujo en vivo. */
  seq: z.number().int().min(1),
  type: z.string().min(1),
  payload: json,
  createdAt: date,
});
export type RunEvent = z.infer<typeof runEventSchema>;

export const runArtifactSchema = z.object({
  id,
  runId: id,
  name: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  /** Clave del contenido en el almacén de artefactos (`ARTIFACTS_DIR`): `<ejecución>/<uuid>`. */
  storageKey: z.string().min(1),
  createdAt: date,
});
export type RunArtifact = z.infer<typeof runArtifactSchema>;

// ---------- Administración ----------

/** Un secreto tal como lo ve el panel: sin su valor. */
export const secretSchema = z.object({
  id,
  projectId: id,
  name: z.string().min(1),
  /** Últimos caracteres del valor, para reconocerlo. */
  hint: z.string(),
  createdAt: date,
  updatedAt: date,
});
export type Secret = z.infer<typeof secretSchema>;

export const userSchema = z.object({
  id,
  email: z.email(),
  name: z.string(),
  /** Crea proyectos y usuarios; ve todos los proyectos. */
  isSuperadmin: z.boolean(),
  active: z.boolean(),
  createdAt: date,
  updatedAt: date,
});
export type User = z.infer<typeof userSchema>;

export const sessionSchema = z.object({
  id,
  userId: id,
  createdAt: date,
  lastSeenAt: date,
  expiresAt: date,
});
export type Session = z.infer<typeof sessionSchema>;

export const auditLogEntrySchema = z.object({
  id: z.number().int(),
  actorUserId: id.nullable(),
  /** Proyecto al que pertenece lo que se hizo. `null`: acción global. */
  projectId: id.nullable(),
  /** Qué se hizo, por ejemplo `agent.update`. */
  action: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().nullable(),
  details: json,
  createdAt: date,
});
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;

export const settingRowSchema = z.object({
  key: z.string().min(1),
  value: z.unknown(),
  updatedAt: date,
});
export type SettingRow = z.infer<typeof settingRowSchema>;

export const slackEventSchema = z.object({
  eventId: z.string().min(1),
  receivedAt: date,
});
export type SlackEvent = z.infer<typeof slackEventSchema>;
