import { z } from 'zod';
import { DEFAULT_GIT_AUTHOR, repoAccessSchema } from './branches.js';
import {
  ENGINE_PROFILE_PATTERN,
  engineSchema,
  runKindSchema,
  runOriginSchema,
  runnerDriverSchema,
  type Engine,
  type RunnerDriver,
} from './enums.js';
import { runnerExternalApiSchema } from './external-apis.js';
import { runnerMcpServerSchema } from './mcp.js';
import { MAX_STEP_OUTPUT_BYTES } from './prompt.js';
import { runStatusSchema } from './run-status.js';
import { VERIFY_LIMITS, runVerificationSchema, verifyCommandSchema } from './verification.js';

/*
 * Protocolo entre el runner y el plano de control. Todo lo inicia el runner con HTTP saliente
 * hacia `/api/runner/*`, identificándose con `Authorization: Bearer <token>`.
 */

/** Prefijo del nombre de los sandboxes de code-mill; el resto es el identificador de la ejecución. */
export const SANDBOX_NAME_PREFIX = 'cm-';
export const sandboxNameForRun = (runId: string): string => `${SANDBOX_NAME_PREFIX}${runId}`;

/** Cada cuánto late un runner y cuánto silencio hace falta para darlo por perdido. */
export const RUNNER_HEARTBEAT_SECONDS = 5;
export const RUNNER_LOST_AFTER_SECONDS = 45;
/** Veces que una ejecución puede volver a la cola por perder su runner antes de darla por fallida. */
export const MAX_RUN_ATTEMPTS = 3;

/** Nombre de un artefacto: un solo segmento, sin rutas. */
export const ARTIFACT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

/**
 * Clave que lleva el evento `log` con el que el runner avisa de que dejó fuera un artefacto por
 * pesar más del tope: `{ name, sizeBytes }`. Ese archivo no llega al plano de control; con este
 * dato, una Entrega de archivos del paso puede fallar diciendo cuál fue.
 */
export const OVERSIZED_ARTIFACT_EVENT_KEY = 'oversizedArtifact';
export const oversizedArtifactSchema = z.object({
  name: z.string(),
  sizeBytes: z.number().int().min(0),
});

// ---------- Eventos de una ejecución ----------

/**
 * Tipos de evento comunes a todos los motores:
 * - `status`: cambio de estado, lo escribe el plano de control.
 * - `log`: línea de texto del sandbox o del runner.
 * - `message`, `tool_use`, `tool_result`, `result`, `error`, `usage`: lo que hace el motor.
 * - `push`: resultado de subir el branch de una ejecución que escribe (`pushEventPayloadSchema`).
 * - `rate_limit`: límite de la suscripción que informa el motor (`rateLimitPayloadSchema`).
 */
export const RUN_EVENT_TYPES = [
  'status',
  'log',
  'message',
  'tool_use',
  'tool_result',
  'result',
  'error',
  'usage',
  'push',
  'rate_limit',
] as const;
export const runEventTypeSchema = z.enum(RUN_EVENT_TYPES);
export type RunEventType = z.infer<typeof runEventTypeSchema>;

export const runnerEventSchema = z.object({
  type: runEventTypeSchema.exclude(['status']),
  payload: z.record(z.string(), z.unknown()),
});
export type RunnerEvent = z.infer<typeof runnerEventSchema>;

// ---------- Registro y latido ----------

export interface RunnerRegistration {
  driver: RunnerDriver;
  capacity: number;
  /** Grabaciones simultáneas: 1 si el host tiene el simulador y recetas, 0 si no graba. */
  recordingCapacity?: number;
}
export const runnerRegisterRequestSchema = z.object({
  driver: runnerDriverSchema,
  capacity: z.number().int().min(1).max(64),
  recordingCapacity: z.number().int().min(0).max(1).default(0),
});
export const runnerRegisterResponseSchema = z.object({
  runnerId: z.uuid(),
  name: z.string(),
  heartbeatSeconds: z.number(),
});

export const runnerHeartbeatRequestSchema = z.object({
  /** Ejecuciones que el runner tiene en marcha ahora mismo. */
  activeRunIds: z.array(z.uuid()).max(64),
});
export const runnerHeartbeatResponseSchema = z.object({
  /** Ejecuciones que hay que detener: se pidió cancelar o ya no son de este runner. */
  stop: z.array(z.uuid()),
});

// ---------- Trabajo ----------

/**
 * Tiempos de una grabación, que aplica el runner. Cuentan desde que toma el trabajo: 10 minutos
 * si la app instalada sirve, 40 si hay que recompilar. El video se corta a los 5 minutos.
 */
export const RECORDING_LIMITS = {
  quickSeconds: 10 * 60,
  rebuildSeconds: 40 * 60,
  /**
   * Grabación del branch del requerimiento que compila su código nativo (con la autorización
   * dada en Slack): compila el branch, graba y vuelve a instalar la app del branch base.
   */
  nativeBuildSeconds: 80 * 60,
  videoSeconds: 5 * 60,
} as const;

/** Tope de la lista de archivos nativos cambiados que informa una grabación, y de cada ruta. */
export const MAX_NATIVE_CHANGES = 200;
export const MAX_NATIVE_CHANGE_CHARS = 300;

/** Tope de perfiles de IA que un runner puede tener y declarar al reclamar. */
export const MAX_ENGINE_PROFILES = 64;

/**
 * Servicio de `sbx` que lleva la credencial de cada motor: el nombre con que se registra el
 * secreto (`sbx secret set <servicio>`) y la clave de cada fuente en un perfil de IA.
 */
export const ENGINE_CREDENTIAL_SERVICES = {
  claude: 'anthropic',
  codex: 'openai',
} as const satisfies Record<Engine, string>;
export type EngineCredentialService = (typeof ENGINE_CREDENTIAL_SERVICES)[Engine];

/** Lo que el runner puede reclamar: qué tipos de ejecución tiene libres ahora. */
export const runnerClaimRequestSchema = z.object({
  kinds: z.array(runKindSchema).min(1).max(2).default(['agent']),
  /**
   * Nombres de los perfiles de IA que este runner tiene (`RUNNER_ENGINE_PROFILES`). Solo recibe
   * ejecuciones de agente de proyectos sin perfil o con uno de estos. Un runner que no lo envía
   * no tiene ninguno.
   */
  engineProfiles: z
    .array(z.string().regex(ENGINE_PROFILE_PATTERN))
    .max(MAX_ENGINE_PROFILES)
    .default([]),
});
export type RunnerClaimRequest = z.infer<typeof runnerClaimRequestSchema>;

export const runnerJobSchema = z.object({
  /** Las ejecuciones de agente pueden omitirlo: es el tipo de siempre. */
  kind: z.literal('agent').optional(),
  runId: z.uuid(),
  attempt: z.number().int(),
  sandboxName: z.string(),
  project: z.object({
    name: z.string(),
    /**
     * Nombre, dentro del proyecto, del repo sobre el que trabaja: los datos de repo de este objeto
     * (URL, branch base, barreras, cuenta de git) son los de ese repo. Va al log y al evento `push`.
     */
    repoName: z.string().default('principal'),
    repoUrl: z.string(),
    /** Branch base. */
    defaultBranch: z.string(),
    allowedNetworkHosts: z.array(z.string()),
    forbiddenBranches: z.array(z.string()),
    protectedPaths: z.array(z.string()),
    forbiddenCommitPrefixes: z.array(z.string()),
    /** Autor (y committer) de los commits del agente. El runner lo fija en el sandbox. */
    gitAuthor: z.object({ name: z.string(), email: z.string() }).default({ ...DEFAULT_GIT_AUTHOR }),
    /**
     * Perfil de cuenta de git del runner con el que se clona, se trae y se sube. Solo el nombre:
     * la llave vive en el host del runner (`RUNNER_GIT_ACCOUNTS`). `null`: la config del host.
     */
    gitAccount: z.string().nullable().default(null),
    /**
     * Perfil de suscripción de IA del runner (`RUNNER_ENGINE_PROFILES`). Solo el nombre: la
     * credencial vive en el host del runner, que la registra en el proxy de `sbx` para este
     * sandbox. `null`: el login global del host.
     */
    engineProfile: z.string().nullable().default(null),
  }),
  /** `write`: al terminar el motor, el runner trae el branch del sandbox y lo sube. */
  repoAccess: repoAccessSchema,
  /** Branch sobre el que se prepara el repo. `null`: el branch base. Obligatorio con `write`. */
  workBranch: z.string().nullable(),
  agentName: z.string(),
  engine: engineSchema,
  model: z.string(),
  /** Prompt completo: rol del agente y pedido del usuario marcado como dato. */
  prompt: z.string(),
  maxDurationSeconds: z.number().int(),
  maxTurns: z.number().int(),
  /** Herramientas que el motor no puede usar (`--disallowedTools` en Claude). Codex la ignora. */
  disallowedTools: z.array(z.string()).default([]),
  /**
   * Servidores MCP del agente, con los encabezados ya resueltos (el valor del secreto). Solo
   * viaja al runner autenticado; el runner lo escribe en un archivo del sandbox, nunca en un
   * argumento ni en un evento. Solo con Claude; vacío: el motor no carga ninguno.
   */
  mcpServers: z.array(runnerMcpServerSchema).default([]),
  /**
   * APIs externas del agente, con el valor del secreto. Solo viaja al runner autenticado, que lo
   * registra en el proxy de `sbx` para este sandbox por la entrada estándar: el valor no entra al
   * sandbox ni va en un argumento, evento o registro. El motor recibe un marcador en `env`.
   */
  externalApis: z.array(runnerExternalApiSchema).default([]),
  /**
   * `true`: es un paso de un flujo que declara una salida estructurada. Al terminar bien el
   * motor, el runner recoge `SANDBOX_OUTPUT_DIR/SANDBOX_OUTPUT_FILE` y lo envía al cerrar.
   */
  structuredOutput: z.boolean().default(false),
  /**
   * `true`: el paso genera el bundle de JavaScript (fase 21). Al terminar bien el motor, el
   * runner recoge `SANDBOX_BUNDLE_DIR`, comprueba que el repo no tenga cambios sin commit, lo
   * empaqueta con el commit y lo sube como `BUNDLE_ARTIFACT_NAME`. Solo con `write`.
   */
  bundle: z.boolean().default(false),
  /**
   * Comandos de verificación del paso (fase V1). Cuando el motor terminó bien, el runner los
   * corre en el repo del sandbox, en orden y hasta el primero que no pase, antes del push; lo que
   * resulte va en el cierre. Solo con `write`. Vacío: el paso no se verifica.
   */
  verify: z.array(verifyCommandSchema).max(VERIFY_LIMITS.maxCommands).default([]),
  /**
   * `true`: el paso pide la carpeta de evidencias del proyecto. El runner monta, de solo
   * lectura, `RUNNER_EVIDENCE_DIR/<proyecto>` en `SANDBOX_EVIDENCE_DIR`. Solo un booleano: la
   * ruta la decide el host del runner, nunca el plano de control.
   */
  evidence: z.boolean().default(false),
  /**
   * Los demás repos del proyecto (de trabajo y de referencia), que el runner deja al día en
   * `RUNNER_REFERENCE_DIR/<proyecto>/<nombre>` y monta, de solo lectura, en
   * `SANDBOX_REFERENCE_DIR`. Viajan el nombre, la URL, el branch base y el nombre de la cuenta de
   * git; nunca una ruta del host ni una credencial. El runner valida cada dato otra vez: acaban
   * como carpetas del host y como argumentos de `git`.
   */
  referenceRepos: z
    .array(
      z.object({
        name: z.string(),
        repoUrl: z.string(),
        branch: z.string(),
        gitAccount: z.string().nullable(),
      }),
    )
    .default([]),
  /**
   * Archivos de pasos anteriores del mismo flujo que este paso recibe. El runner los descarga
   * (`GET /api/runner/runs/:id/input-files/:artifactId`) y los deja en
   * `SANDBOX_INPUTS_DIR/<step>/<name>`, fuera del repo.
   */
  inputFiles: z
    .array(
      z.object({
        artifactId: z.uuid(),
        /** Clave del paso que lo dejó. */
        step: z.string(),
        name: z.string(),
        sizeBytes: z.number().int().min(0),
      }),
    )
    .default([]),
  skills: z.array(
    z.object({
      name: z.string(),
      version: z.number().int(),
      /** Todos los archivos de la skill, `SKILL.md` incluido, con su contenido en base64. */
      files: z.array(z.object({ path: z.string(), contentBase64: z.string() })),
    }),
  ),
});
export type RunnerJob = z.infer<typeof runnerJobSchema>;

/**
 * Trabajo de un paso Grabación. No trae comandos: solo el proyecto, de dónde sale el código y el
 * nombre de la prueba (regla 1). Qué se ejecuta lo dice la receta del proyecto, que vive en el
 * host del runner, y el runner comprueba que la prueba sea un archivo de su carpeta de pruebas.
 */
export const runnerRecordingJobSchema = z.object({
  kind: z.literal('recording'),
  runId: z.uuid(),
  attempt: z.number().int(),
  project: z.object({
    name: z.string(),
    /**
     * Nombre, dentro del proyecto, del repo sobre el que trabaja: los datos de repo de este objeto
     * (URL, branch base, barreras, cuenta de git) son los de ese repo. Va al log y al evento `push`.
     */
    repoName: z.string().default('principal'),
    repoUrl: z.string(),
    /** Branch base: de él salen siempre los scripts de soporte y los subflujos de Maestro. */
    defaultBranch: z.string(),
    forbiddenBranches: z.array(z.string()),
    /** Perfil de cuenta de git del runner, como en el trabajo de un agente. */
    gitAccount: z.string().nullable().default(null),
  }),
  /** Ruta de la prueba, relativa a la carpeta de pruebas de la receta. */
  test: z.string(),
  /**
   * `base`: se graba el branch base (fase 20). `branch`: el branch del requerimiento (fase 21):
   * del branch solo se toman el bundle generado en el sandbox, la prueba indicada y la huella de
   * lo nativo.
   */
  source: z.enum(['base', 'branch']).default('base'),
  /** Branch del requerimiento (`code-mill/…`). Solo con `source: branch`. */
  workBranch: z.string().nullable().default(null),
  /**
   * El bundle que se sirve a la app, un artefacto del último paso que escribió. Se descarga por
   * la misma ruta que los archivos entre pasos. Solo con `source: branch`.
   */
  bundle: z
    .object({ artifactId: z.uuid(), step: z.string(), sizeBytes: z.number().int().min(0) })
    .nullable()
    .default(null),
  /**
   * Autorización para compilar en el host el código nativo del branch: la dio esta persona en
   * Slack. `null`: si lo nativo cambió, no se compila y se informa la lista de archivos.
   */
  nativeBuild: z.object({ approvedBy: z.string() }).nullable().default(null),
  /** Tope total, por encima de los de `RECORDING_LIMITS`, que aplica el runner. */
  maxDurationSeconds: z.number().int(),
});
export type RunnerRecordingJob = z.infer<typeof runnerRecordingJobSchema>;

export const anyRunnerJobSchema = z.union([runnerRecordingJobSchema, runnerJobSchema]);
export type AnyRunnerJob = RunnerJob | RunnerRecordingJob;

export const runnerClaimResponseSchema = z.object({ job: anyRunnerJobSchema.nullable() });

export const runnerEventsRequestSchema = z.object({
  /** Posición del primer evento del lote dentro de este intento, desde 0. */
  firstIndex: z.number().int().min(0),
  events: z.array(runnerEventSchema).min(1).max(500),
});
export const runnerRunStateSchema = z.object({
  status: runStatusSchema,
  /** `true` si el runner debe detener la ejecución y eliminar el sandbox. */
  stop: z.boolean(),
});

export const runnerFinishRequestSchema = z.object({
  status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']),
  error: z.string().max(4000).optional(),
  costUsd: z.number().min(0).optional(),
  /**
   * Contenido de `salida.json`, tal cual lo dejó el agente. El runner solo mira su tamaño; lo
   * interpreta y lo valida el plano de control.
   */
  output: z.string().max(MAX_STEP_OUTPUT_BYTES).optional(),
  /**
   * Resultado de los comandos de verificación, si el trabajo los traía. El runner no decide si
   * el trabajo pasó: informa códigos de salida y el plano de control saca la conclusión.
   */
  verification: runVerificationSchema.optional(),
  /**
   * Solo de una grabación: si hubo video y los archivos nativos que el branch del requerimiento
   * cambia respecto del base. `video: false` con la lista: lo nativo cambió y no se compiló.
   */
  recording: z
    .object({
      video: z.boolean(),
      nativeChanges: z
        .array(z.string().max(MAX_NATIVE_CHANGE_CHARS))
        .max(MAX_NATIVE_CHANGES)
        .default([]),
      /** Hay más archivos cambiados que los de la lista. */
      truncated: z.boolean().default(false),
    })
    .optional(),
});
export type RunnerFinishRequest = z.infer<typeof runnerFinishRequestSchema>;

// ---------- API del panel: runners y ejecuciones ----------

export const createRunnerRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
      'El nombre solo admite letras, números, punto y guiones',
    ),
});
export const updateRunnerRequestSchema = z.object({ enabled: z.boolean() });

export const runnerSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  driver: runnerDriverSchema,
  capacity: z.number().int(),
  recordingCapacity: z.number().int(),
  enabled: z.boolean(),
  lastHeartbeatAt: z.coerce.date().nullable(),
  /** Latió hace poco. */
  online: z.boolean(),
  activeRuns: z.number().int(),
  createdAt: z.coerce.date(),
});
export type RunnerSummary = z.infer<typeof runnerSummarySchema>;
export const runnerListResponseSchema = z.object({ runners: z.array(runnerSummarySchema) });
/** El token solo viaja en esta respuesta, al crear el runner o al regenerarlo. */
export const runnerTokenResponseSchema = z.object({
  runner: runnerSummarySchema,
  token: z.string(),
});

/** Una ejecución como la muestra el panel, con los nombres de lo que referencia. */
export const runSummarySchema = z.object({
  id: z.uuid(),
  /** `recording`: un paso Grabación; no tiene agente, motor ni modelo. */
  kind: runKindSchema,
  status: runStatusSchema,
  origin: runOriginSchema,
  instruction: z.string(),
  agentId: z.uuid().nullable(),
  agentName: z.string().nullable(),
  agentVersion: z.number().int().nullable(),
  engine: engineSchema.nullable(),
  model: z.string().nullable(),
  /** La prueba que graba, si es una grabación. */
  recordingTest: z.string().nullable(),
  projectId: z.uuid(),
  projectName: z.string(),
  /** Nombre del repo del proyecto sobre el que trabaja. */
  repoName: z.string(),
  repoAccess: repoAccessSchema,
  workBranch: z.string().nullable(),
  /** Ejecución de flujo de la que es un paso, o `null` si es una ejecución suelta. */
  flowRunId: z.uuid().nullable(),
  runnerName: z.string().nullable(),
  requestedByEmail: z.string().nullable(),
  attempt: z.number().int(),
  error: z.string().nullable(),
  costUsd: z.number().nullable(),
  createdAt: z.coerce.date(),
  claimedAt: z.coerce.date().nullable(),
  startedAt: z.coerce.date().nullable(),
  finishedAt: z.coerce.date().nullable(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

export const runEventViewSchema = z.object({
  seq: z.number().int(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.coerce.date(),
});
export type RunEventView = z.infer<typeof runEventViewSchema>;

export const runArtifactViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  createdAt: z.coerce.date(),
});
export type RunArtifactView = z.infer<typeof runArtifactViewSchema>;

export const runListResponseSchema = z.object({ runs: z.array(runSummarySchema) });
export const runResponseSchema = z.object({ run: runSummarySchema });
export const runDetailResponseSchema = z.object({
  run: runSummarySchema,
  /** Salida estructurada, si es un paso de un flujo que la declara y ya la dejó. */
  output: z.record(z.string(), z.unknown()).nullable(),
  /** Resultado de los comandos de verificación, si el paso los declara y ya corrieron. */
  verification: runVerificationSchema.nullable(),
  skills: z.array(z.object({ id: z.uuid(), name: z.string(), version: z.number().int() })),
  artifacts: z.array(runArtifactViewSchema),
});
export type RunDetailResponse = z.infer<typeof runDetailResponseSchema>;
export const runEventsResponseSchema = z.object({ events: z.array(runEventViewSchema) });
