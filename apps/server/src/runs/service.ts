import { randomUUID } from 'node:crypto';
import {
  DEFAULT_SETTINGS,
  MAX_RUN_ATTEMPTS,
  RECORDING_LIMITS,
  RUNNER_LOST_AFTER_SECONDS,
  SANDBOX_OUTPUT_FILE,
  VERIFY_OUTPUT_FIELD,
  assertRunTransition,
  buildRunPrompt,
  isTerminalRunStatus,
  externalApiNetworkProblems,
  mcpNetworkProblems,
  parseFlowOutput,
  recordingStepInputSchema,
  runnerExternalApiSchema,
  runnerMcpServerSchema,
  sandboxNameForRun,
  settingsSchema,
  shortIdOf,
  verificationMismatch,
  verificationResult,
  workBranchName,
  workBranchProblem,
  recordingTestNameProblem,
  type AnyRunnerJob,
  type RecordingStepOutput,
  type RepoAccess,
  type ProjectRepo,
  type Run,
  type RunKind,
  type RunOrigin,
  type RunStatus,
  type RunVerification,
  type RunnerEvent,
  type RunnerFinishRequest,
  type RunnerJob,
  type RunnerRecordingJob,
  type RunnerExternalApi,
  type RunnerMcpServer,
  type RunnerRegistration,
  type Settings,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { resolveAgentSkills, latestAgentVersion } from '../agents/service.js';
import { readSecretValue } from '../secrets/store.js';
import { recordAudit } from '../audit.js';
import { recordRateLimits } from '../engine-usage.js';
import {
  loadStepBundle,
  loadStepEvidence,
  loadRunInputFiles,
  loadStepInputFiles,
  loadStepOutputSchema,
  loadStepVerify,
} from '../flows/step-output.js';
import type { AuthenticatedRunner } from '../auth/runner-tokens.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import {
  loadDefaultRepo,
  loadProjectRepo,
  referenceReposFor,
  workRepoProblem,
} from '../projects/repos.js';
import type { DbOrTx } from '../skills/service.js';

const {
  agentVersions,
  agents,
  flowRunSteps,
  flowRuns,
  projects,
  runEvents,
  runSkills,
  runners,
  runs,
  settings,
  skillFiles,
  skillVersions,
  skills,
} = schema;

/** Estados en los que una ejecución está en manos de un runner y ocupa un cupo. */
const HELD_STATUSES = [
  'preparing',
  'running',
  'cancelling',
] as const satisfies readonly RunStatus[];

// Identificador arbitrario del candado que serializa los reclamos: así el conteo de la
// concurrencia global y el reclamo ocurren como una sola operación.
const CLAIM_LOCK_ID = 727_003;

/** Tiempo de gracia para que un runner empiece a informar una ejecución recién reclamada. */
const UNREPORTED_GRACE_MS = 30_000;

/** La conexión o una transacción abierta: dentro de una, `transaction` abre un punto de guardado. */
export type Transactional = Pick<Db, 'transaction'>;

async function lockRun(tx: DbOrTx, runId: string): Promise<Run> {
  const [run] = await tx.select().from(runs).where(eq(runs.id, runId)).for('update');
  if (!run) throw new HttpError(404, 'not_found', 'La ejecución no existe');
  return run;
}

/** Agrega un evento al final. Quien llama tiene bloqueada la fila de la ejecución. */
async function appendEvents(
  tx: DbOrTx,
  runId: string,
  events: { type: string; payload: Record<string, unknown> }[],
): Promise<void> {
  if (events.length === 0) return;
  const [last] = await tx
    .select({ seq: sql<number>`coalesce(max(${runEvents.seq}), 0)::int` })
    .from(runEvents)
    .where(eq(runEvents.runId, runId));
  const base = last?.seq ?? 0;
  await tx
    .insert(runEvents)
    .values(events.map((event, index) => ({ runId, seq: base + index + 1, ...event })));
}

/** Cambia el estado validando la transición y deja el evento `status`. */
async function transition(
  tx: DbOrTx,
  run: Run,
  to: RunStatus,
  changes: Partial<typeof runs.$inferInsert> = {},
  reason?: string,
): Promise<void> {
  assertRunTransition(run.status, to);
  await tx
    .update(runs)
    .set({ ...changes, status: to, ...(isTerminalRunStatus(to) ? { finishedAt: new Date() } : {}) })
    .where(eq(runs.id, run.id));
  await appendEvents(tx, run.id, [
    { type: 'status', payload: { status: to, from: run.status, ...(reason ? { reason } : {}) } },
  ]);
}

/** Devuelve a la cola una ejecución que perdió su runner, o la cierra si ya no se puede. */
async function recover(
  tx: DbOrTx,
  run: Run,
  reason: string,
): Promise<'requeued' | 'failed' | 'cancelled'> {
  if (run.status === 'cancelling') {
    await transition(tx, run, 'cancelled', {}, reason);
    return 'cancelled';
  }
  if (run.attempt >= MAX_RUN_ATTEMPTS) {
    await transition(
      tx,
      run,
      'failed',
      { error: `Perdió su runner ${run.attempt} veces: ${reason}` },
      reason,
    );
    return 'failed';
  }
  await transition(
    tx,
    run,
    'queued',
    { runnerId: null, claimedAt: null, startedAt: null, runnerEventCursor: 0 },
    reason,
  );
  return 'requeued';
}

export async function readSettings(db: DbOrTx): Promise<Settings> {
  const rows = await db.select().from(settings);
  // Una clave que falte toma su valor inicial.
  return settingsSchema.parse({
    ...DEFAULT_SETTINGS,
    ...Object.fromEntries(rows.map((row) => [row.key, row.value])),
  });
}

// ---------- Crear y cancelar (panel, API, Slack) ----------

export interface NewRun {
  agentId: string;
  projectId: string;
  instruction: string;
  origin: RunOrigin;
  requestedByUserId: string | null;
  /** Ejecución de la que esta es un relanzamiento. Solo queda en la auditoría. */
  relaunchOf?: string;
  /** Hilo de Slack donde se pidió. Obligatorio con `origin: 'slack'`. */
  slack?: { channelId: string; threadTs: string; userId: string };
  /** `write`: el runner sube el trabajo al branch de la ejecución. Por defecto, `read`. */
  repoAccess?: RepoAccess;
  /**
   * Branch `code-mill/<id>` sobre el que se prepara el repo. Con `write` y sin este dato se
   * crea uno nuevo a partir del id de la ejecución. Con `read` es opcional: sirve para leer lo
   * que otra ejecución ya subió.
   */
  workBranch?: string;
  /**
   * Versión del agente y de sus skills ya resuelta. La usa un paso de un flujo, que corre con lo
   * que quedó registrado al crear la ejecución del flujo. Sin este dato se toma la vigente.
   */
  resolved?: { agentVersionId: string; skillVersionIds: string[] };
  /** Paso de la ejecución de flujo al que pertenece. Solo lo pone el motor de flujos. */
  flowRunStepId?: string;
  /**
   * Repo del proyecto sobre el que trabaja. Lo pone el motor de flujos cuando el paso lo dice.
   * Sin este dato: el repo asignado al agente y, si no tiene, el principal del proyecto.
   */
  repoId?: string;
}

/**
 * Crea una ejecución en cola con la versión vigente del agente y de sus skills ya resueltas:
 * lo que se edite después no cambia lo que esta ejecución va a recibir. Un paso de un flujo
 * trae la suya en `resolved`.
 */
export async function createRun(db: Transactional, input: NewRun): Promise<Run> {
  try {
    return await insertRun(db, input);
  } catch (error) {
    // El índice único de la base garantiza una sola ejecución activa por hilo y por agente.
    if (input.slack !== undefined && isUniqueViolation(error)) {
      throw new HttpError(
        409,
        'conflict',
        'Este agente ya tiene una ejecución en curso en este hilo',
      );
    }
    throw error;
  }
}

/**
 * El repo sobre el que trabajará una ejecución nueva: el que se pide (el del paso o el del
 * agente) o, sin él, el principal del proyecto. Siempre del proyecto, de trabajo y activo: uno de
 * otro proyecto es uno que no existe.
 */
async function resolveRunRepo(
  tx: DbOrTx,
  projectId: string,
  repoId: string | null,
): Promise<ProjectRepo> {
  if (repoId === null) {
    const repo = await loadDefaultRepo(tx, projectId);
    if (!repo) throw new Error(`el proyecto ${projectId} no tiene repo principal`);
    return repo;
  }
  const repo = await loadProjectRepo(tx, projectId, repoId);
  if (!repo) throw new HttpError(400, 'invalid_request', 'El repo no existe en este proyecto');
  const problem = workRepoProblem(repo);
  if (problem !== null) throw new HttpError(409, 'conflict', problem);
  return repo;
}

async function insertRun(db: Transactional, input: NewRun): Promise<Run> {
  return db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(eq(projects.id, input.projectId));
    if (!project) throw new HttpError(400, 'invalid_request', 'El proyecto no existe');
    // El agente se busca dentro del proyecto de la ejecución: uno de otro proyecto es, para quien
    // llama (panel, Slack, motor de flujos), uno que no existe. Sin esto decidiría la clave
    // compuesta `runs_project_agent_fk`, con un error que nadie atrapa.
    const [agent] = await tx
      .select()
      .from(agents)
      .where(and(eq(agents.projectId, project.id), eq(agents.id, input.agentId)));
    if (!agent) {
      throw new HttpError(400, 'invalid_request', 'El agente no existe en este proyecto');
    }
    if (!agent.active)
      throw new HttpError(409, 'conflict', `El agente ${agent.name} está inactivo`);
    if (!project.active) {
      throw new HttpError(409, 'conflict', `El proyecto ${project.name} está inactivo`);
    }
    if (input.flowRunStepId !== undefined) {
      await assertStepInProject(tx, input.flowRunStepId, project.id);
    }

    let version: typeof agentVersions.$inferSelect | undefined;
    let skillVersionIds: string[];
    if (input.resolved === undefined) {
      version = await latestAgentVersion(tx, agent.id);
      if (!version) throw new Error(`el agente ${agent.id} no tiene versiones`);
      const resolved = await resolveAgentSkills(tx, version.id);
      skillVersionIds = resolved.map((skill) => skill.skillVersionId);
    } else {
      [version] = await tx
        .select()
        .from(agentVersions)
        .where(
          and(
            eq(agentVersions.id, input.resolved.agentVersionId),
            eq(agentVersions.agentId, agent.id),
          ),
        );
      if (!version) {
        throw new HttpError(
          400,
          'invalid_request',
          `La versión registrada del agente ${agent.name} no existe`,
        );
      }
      skillVersionIds = input.resolved.skillVersionIds;
      await assertSkillVersionsInProject(tx, skillVersionIds, project.id);
    }

    // Un servidor MCP solo funciona si su host está en la lista de red del proyecto: se dice aquí,
    // con el host que falta, y no a mitad de la ejecución con un fallo de red del motor.
    const missingHosts = mcpNetworkProblems(version.mcpServers, project.allowedNetworkHosts);
    if (missingHosts.length > 0) {
      throw new HttpError(
        409,
        'conflict',
        `El agente ${agent.name} usa MCP y falta en la lista de red del proyecto ${project.name}: ${missingHosts
          .map((problem) => `${problem.host} (${problem.name})`)
          .join(', ')}`,
      );
    }

    // Lo mismo con una API externa: sin su host en la red, el agente no llegaría a ella.
    const missingApiHosts = externalApiNetworkProblems(
      version.externalApis,
      project.allowedNetworkHosts,
    );
    if (missingApiHosts.length > 0) {
      throw new HttpError(
        409,
        'conflict',
        `El agente ${agent.name} usa APIs externas y falta en la lista de red del proyecto ${project.name}: ${missingApiHosts
          .map((problem) => `${problem.host} (${problem.name})`)
          .join(', ')}`,
      );
    }

    const repo = await resolveRunRepo(tx, project.id, input.repoId ?? agent.repoId);

    // El id se genera aquí porque el branch de una ejecución que escribe sale de él.
    const id = randomUUID();
    const repoAccess = input.repoAccess ?? 'read';
    const workBranch =
      input.workBranch ?? (repoAccess === 'write' ? workBranchName(shortIdOf(id)) : null);
    if (workBranch !== null) {
      // Regla 11: nunca el branch base ni un prohibido. El runner lo comprueba otra vez.
      const problem = workBranchProblem(workBranch, repo);
      if (problem !== null) {
        throw new HttpError(400, 'invalid_request', `Branch de trabajo inválido: ${problem}`);
      }
    }

    const [run] = await tx
      .insert(runs)
      .values({
        id,
        repoAccess,
        workBranch,
        agentId: agent.id,
        agentVersionId: version.id,
        projectId: project.id,
        repoId: repo.id,
        origin: input.origin,
        instruction: input.instruction,
        requestedByUserId: input.requestedByUserId,
        flowRunStepId: input.flowRunStepId ?? null,
        ...(input.slack === undefined
          ? {}
          : {
              slackChannelId: input.slack.channelId,
              slackThreadTs: input.slack.threadTs,
              slackUserId: input.slack.userId,
            }),
      })
      .returning();
    if (!run) throw new Error('no se pudo crear la ejecución');
    if (skillVersionIds.length > 0) {
      await tx
        .insert(runSkills)
        .values(skillVersionIds.map((skillVersionId) => ({ runId: run.id, skillVersionId })));
    }
    await appendEvents(tx, run.id, [{ type: 'status', payload: { status: 'queued' } }]);
    await recordAudit(tx, {
      actorUserId: input.requestedByUserId,
      projectId: run.projectId,
      action: 'run.create',
      entityType: 'run',
      entityId: run.id,
      details: {
        agent: agent.name,
        agentVersion: version.version,
        project: project.name,
        origin: input.origin,
        ...(workBranch === null ? {} : { repoAccess, workBranch }),
        ...(input.relaunchOf === undefined ? {} : { relaunchOf: input.relaunchOf }),
        ...(input.flowRunStepId === undefined ? {} : { flowRunStep: input.flowRunStepId }),
        ...(input.slack === undefined
          ? {}
          : { slackChannel: input.slack.channelId, slackUser: input.slack.userId }),
      },
    });
    return run;
  });
}

/**
 * El paso de un flujo al que se liga una ejecución tiene que ser de una corrida del mismo
 * proyecto. Lo pone el motor, que no se equivoca; esto impide que un error suyo cruce proyectos.
 */
async function assertStepInProject(
  tx: DbOrTx,
  flowRunStepId: string,
  projectId: string,
): Promise<void> {
  const [step] = await tx
    .select({ id: flowRunSteps.id })
    .from(flowRunSteps)
    .innerJoin(flowRuns, eq(flowRuns.id, flowRunSteps.flowRunId))
    .where(and(eq(flowRunSteps.id, flowRunStepId), eq(flowRuns.projectId, projectId)));
  if (!step) {
    throw new HttpError(400, 'invalid_request', 'El paso del flujo no existe en este proyecto');
  }
}

/** Las versiones de skill ya resueltas (un paso de un flujo) son de skills del proyecto. */
async function assertSkillVersionsInProject(
  tx: DbOrTx,
  skillVersionIds: readonly string[],
  projectId: string,
): Promise<void> {
  const wanted = [...new Set(skillVersionIds)];
  if (wanted.length === 0) return;
  const found = await tx
    .select({ id: skillVersions.id })
    .from(skillVersions)
    .innerJoin(skills, eq(skills.id, skillVersions.skillId))
    .where(and(eq(skills.projectId, projectId), inArray(skillVersions.id, wanted)));
  if (found.length !== wanted.length) {
    throw new HttpError(
      400,
      'invalid_request',
      'Una de las skills registradas no existe en este proyecto',
    );
  }
}

export interface NewRecordingRun {
  projectId: string;
  /** Ruta de la prueba, relativa a la carpeta de pruebas de la receta del runner. */
  test: string;
  origin: RunOrigin;
  requestedByUserId: string | null;
  /** Paso Grabación al que pertenece. Una grabación solo existe como paso de un flujo. */
  flowRunStepId: string;
  /** Branch del requerimiento que se graba (`source: branch`); sin él, el branch base. */
  workBranch?: string | null;
  /** Repo del proyecto que se graba. Sin este dato, el principal. */
  repoId?: string;
}

/**
 * Crea en cola la ejecución de un paso Grabación. No tiene agente: la toma un runner con cupo de
 * grabación, que corre en su host la prueba indicada del branch base, según la receta del
 * proyecto. El nombre de la prueba es un dato (regla 1): aquí se comprueba su forma y el runner
 * comprueba que sea un archivo de la carpeta de pruebas.
 */
export async function createRecordingRun(db: Transactional, input: NewRecordingRun): Promise<Run> {
  const problem = recordingTestNameProblem(input.test);
  if (problem !== null) {
    throw new HttpError(400, 'invalid_request', `Nombre de prueba inválido: ${problem}`);
  }
  return db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(eq(projects.id, input.projectId));
    if (!project) throw new HttpError(400, 'invalid_request', 'El proyecto no existe');
    if (!project.active) {
      throw new HttpError(409, 'conflict', `El proyecto ${project.name} está inactivo`);
    }
    const repo = await resolveRunRepo(tx, project.id, input.repoId ?? null);
    await assertStepInProject(tx, input.flowRunStepId, project.id);
    const [run] = await tx
      .insert(runs)
      .values({
        kind: 'recording',
        projectId: project.id,
        repoId: repo.id,
        origin: input.origin,
        instruction: `Grabación de la prueba ${input.test}`,
        recordingTest: input.test,
        workBranch: input.workBranch ?? null,
        requestedByUserId: input.requestedByUserId,
        flowRunStepId: input.flowRunStepId,
      })
      .returning();
    if (!run) throw new Error('no se pudo crear la grabación');
    await appendEvents(tx, run.id, [{ type: 'status', payload: { status: 'queued' } }]);
    await recordAudit(tx, {
      actorUserId: input.requestedByUserId,
      projectId: run.projectId,
      action: 'run.create',
      entityType: 'run',
      entityId: run.id,
      details: {
        kind: 'recording',
        test: input.test,
        project: project.name,
        origin: input.origin,
        flowRunStep: input.flowRunStepId,
        ...(input.workBranch == null ? {} : { workBranch: input.workBranch }),
      },
    });
    return run;
  });
}

/** Pide cancelar. En cola se cancela ya; con runner, queda en `cancelling` hasta que él confirme. */
export async function requestCancel(
  db: Transactional,
  runId: string,
  actorUserId: string | null,
  reason = 'cancelada por un usuario',
): Promise<Run> {
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, runId);
    if (isTerminalRunStatus(run.status)) {
      throw new HttpError(409, 'conflict', 'La ejecución ya terminó');
    }
    if (run.status !== 'cancelling') {
      await transition(tx, run, run.status === 'queued' ? 'cancelled' : 'cancelling', {}, reason);
      await recordAudit(tx, {
        actorUserId,
        projectId: run.projectId,
        action: 'run.cancel',
        entityType: 'run',
        entityId: run.id,
        details: { from: run.status },
      });
    }
    return lockRun(tx, runId);
  });
}

// ---------- Protocolo del runner ----------

/** Holgura sobre el tope de una grabación con recompilación: el runner corta antes. */
const RECORDING_MARGIN_SECONDS = 5 * 60;

async function buildRecordingJob(tx: DbOrTx, run: Run): Promise<RunnerRecordingJob> {
  const [project] = await tx.select().from(projects).where(eq(projects.id, run.projectId));
  const repo = await loadProjectRepo(tx, run.projectId, run.repoId);
  if (!repo) throw new ProjectScopeError('el repo de la grabación no existe en su proyecto');
  assertRepoStillUsable(repo);
  if (!project || run.recordingTest === null || run.flowRunStepId === null) {
    throw new Error(`la grabación ${run.id} apunta a datos que no existen`);
  }
  // Lo que el motor eligió al arrancar el paso: de dónde sale el código, el bundle y, en la
  // vuelta que compila lo nativo del branch, quién lo autorizó.
  const [step] = await tx
    .select({ input: flowRunSteps.input })
    .from(flowRunSteps)
    .where(eq(flowRunSteps.id, run.flowRunStepId));
  const input = recordingStepInputSchema.safeParse(step?.input ?? {});
  const source = input.success ? input.data.source : 'base';
  const [bundle] = source === 'branch' ? await loadStepInputFiles(tx, run.flowRunStepId) : [];
  const approval = input.success ? input.data.nativeBuild : undefined;
  return {
    kind: 'recording',
    runId: run.id,
    attempt: run.attempt,
    project: {
      name: project.name,
      repoName: repo.name,
      repoUrl: repo.repoUrl,
      defaultBranch: repo.defaultBranch,
      forbiddenBranches: repo.forbiddenBranches,
      gitAccount: repo.gitAccount,
    },
    test: run.recordingTest,
    source,
    workBranch: source === 'branch' ? run.workBranch : null,
    bundle:
      bundle === undefined
        ? null
        : { artifactId: bundle.artifactId, step: bundle.step, sizeBytes: bundle.sizeBytes },
    nativeBuild:
      source === 'branch' && approval !== undefined
        ? { approvedBy: approval.slackUserName ?? approval.slackUserId }
        : null,
    maxDurationSeconds:
      (source === 'branch' && approval !== undefined
        ? RECORDING_LIMITS.nativeBuildSeconds
        : RECORDING_LIMITS.rebuildSeconds) + RECORDING_MARGIN_SECONDS,
  };
}

/**
 * Lo que la ejecución va a usar (su agente o una de sus skills) no es de su proyecto. No debería
 * pasar: `createRun` lo comprueba y la base tiene sus claves. Si pasa, la ejecución se cierra con
 * el motivo en vez de lanzar: la cola es de todos los proyectos y una ejecución que revienta al
 * reclamarse se quedaría al frente, frenándolos a todos.
 */
class ProjectScopeError extends Error {}

/**
 * El repo se comprobó al crear la ejecución, pero pudo desactivarse o pasar a referencia mientras
 * esperaba en la cola: entonces no se trabaja ni se sube nada a él. Se cierra con el motivo.
 */
function assertRepoStillUsable(repo: ProjectRepo): void {
  const problem = workRepoProblem(repo);
  if (problem !== null) throw new ProjectScopeError(problem);
}

/**
 * La configuración MCP de la versión no se puede entregar: un secreto ya no existe, no hay clave
 * para abrirlo o su valor no sirve como encabezado HTTP. El mensaje nunca lleva el valor.
 */
class McpConfigError extends Error {}

/**
 * Los servidores MCP de la versión con el valor de cada encabezado, para el runner. Es el único
 * lugar donde un secreto sale del servidor hacia el motor: viaja en la respuesta del claim, al
 * runner autenticado, y nunca por una ruta del panel.
 */
async function resolveMcpServers(
  tx: DbOrTx,
  projectId: string,
  version: typeof agentVersions.$inferSelect,
  secretsKey: Buffer | undefined,
): Promise<RunnerMcpServer[]> {
  const resolved: RunnerMcpServer[] = [];
  for (const server of version.mcpServers) {
    const headers: RunnerMcpServer['headers'] = [];
    for (const header of server.headers) {
      if (secretsKey === undefined) {
        throw new McpConfigError('el servidor no tiene la clave para abrir los secretos MCP');
      }
      // Solo en el proyecto del agente: un secreto de otro es uno que no existe.
      const value = await readSecretValue(tx, secretsKey, projectId, header.secretId);
      if (value === null) {
        throw new McpConfigError(
          `el secreto del encabezado ${header.name} del MCP ${server.name} ya no existe`,
        );
      }
      headers.push({ name: header.name, value: `${header.prefix}${value}` });
    }
    // El runner valida el trabajo entero: un valor que no pasa (saltos de línea, demasiado largo)
    // dejaría la ejecución colgada en `preparing`. Se comprueba aquí y se falla con el motivo.
    const checked = runnerMcpServerSchema.safeParse({
      name: server.name,
      type: server.type,
      url: server.url,
      headers,
      blockedTools: server.blockedTools,
    });
    if (!checked.success) {
      throw new McpConfigError(
        `el valor de un encabezado del MCP ${server.name} no sirve como encabezado HTTP (¿salto de línea o demasiado largo?)`,
      );
    }
    resolved.push(checked.data);
  }
  return resolved;
}

/** Una API externa de la versión no se puede entregar. El mensaje nunca lleva el valor. */
class ExternalApiConfigError extends Error {}

/**
 * Las APIs externas de la versión con el valor de su secreto, para el runner. Como en MCP, el
 * valor solo viaja en la respuesta del claim, al runner autenticado; el runner lo registra en el
 * proxy de `sbx` y no entra al sandbox.
 */
async function resolveExternalApis(
  tx: DbOrTx,
  projectId: string,
  version: typeof agentVersions.$inferSelect,
  secretsKey: Buffer | undefined,
): Promise<RunnerExternalApi[]> {
  const resolved: RunnerExternalApi[] = [];
  for (const api of version.externalApis) {
    if (secretsKey === undefined) {
      throw new ExternalApiConfigError('el servidor no tiene la clave para abrir los secretos');
    }
    const value = await readSecretValue(tx, secretsKey, projectId, api.secretId);
    if (value === null) {
      throw new ExternalApiConfigError(`el secreto de la API ${api.name} ya no existe`);
    }
    // Un valor que el runner o `sbx` rechazarían dejaría la ejecución colgada en `preparing`.
    const checked = runnerExternalApiSchema.safeParse({
      name: api.name,
      host: api.host,
      header: api.header,
      env: api.env,
      value,
    });
    if (!checked.success) {
      throw new ExternalApiConfigError(
        `el valor del secreto de la API ${api.name} no sirve (menos de 8 caracteres, un salto de línea o demasiado largo)`,
      );
    }
    resolved.push(checked.data);
  }
  return resolved;
}

async function buildJob(
  tx: DbOrTx,
  run: Run,
  secretsKey: Buffer | undefined,
): Promise<AnyRunnerJob> {
  if (run.kind === 'recording') return buildRecordingJob(tx, run);
  return buildAgentJob(tx, run, secretsKey);
}

async function buildAgentJob(
  tx: DbOrTx,
  run: Run,
  secretsKey: Buffer | undefined,
): Promise<RunnerJob> {
  if (run.agentVersionId === null) throw new Error(`la ejecución ${run.id} no tiene agente`);
  const [row] = await tx
    .select({ version: agentVersions, agentName: agents.name, project: projects })
    .from(agentVersions)
    // El agente tiene que ser del proyecto de la ejecución.
    .innerJoin(
      agents,
      and(eq(agents.id, agentVersions.agentId), eq(agents.projectId, run.projectId)),
    )
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .where(eq(agentVersions.id, run.agentVersionId));
  if (!row) {
    throw new ProjectScopeError('el agente de la ejecución no existe en su proyecto');
  }
  // El repo sobre el que trabaja quedó fijado al crearla; se busca dentro de su proyecto.
  const repo = await loadProjectRepo(tx, run.projectId, run.repoId);
  if (!repo) throw new ProjectScopeError('el repo de la ejecución no existe en su proyecto');
  assertRepoStillUsable(repo);
  // Un paso de un flujo puede declarar una salida estructurada: el prompt le dice dónde dejarla.
  const outputSchema =
    run.flowRunStepId === null ? null : await loadStepOutputSchema(tx, run.flowRunStepId);
  // Y puede recibir archivos de pasos anteriores: el runner los descarga y los deja en el sandbox.
  // El análisis de una corrida también recibe archivos: el material de esa corrida.
  const inputFiles = await loadRunInputFiles(tx, run);
  // Un paso que escribe puede generar el bundle de JavaScript para una Grabación del branch.
  const bundle =
    run.flowRunStepId !== null &&
    run.repoAccess === 'write' &&
    (await loadStepBundle(tx, run.flowRunStepId));
  // Y declarar comandos de verificación, que el runner corre sobre su trabajo antes del push.
  const verify =
    run.flowRunStepId !== null && run.repoAccess === 'write'
      ? await loadStepVerify(tx, run.flowRunStepId)
      : [];
  // Y puede pedir la carpeta de evidencias del proyecto, que el runner monta de solo lectura.
  const evidence = run.flowRunStepId !== null && (await loadStepEvidence(tx, run.flowRunStepId));
  // Los demás repos del proyecto, de solo lectura: los recibe toda ejecución de agente.
  const referenceRepos = await referenceReposFor(tx, run.projectId, repo.id);

  const versions = await tx
    .select({
      id: skillVersions.id,
      name: skills.name,
      version: skillVersions.version,
      skillMd: skillVersions.skillMd,
    })
    .from(runSkills)
    .innerJoin(skillVersions, eq(skillVersions.id, runSkills.skillVersionId))
    // Y cada skill, también: de otro proyecto no se copia nada al sandbox.
    .innerJoin(
      skills,
      and(eq(skills.id, skillVersions.skillId), eq(skills.projectId, run.projectId)),
    )
    .where(eq(runSkills.runId, run.id))
    .orderBy(asc(skills.name));
  const [registered] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(runSkills)
    .where(eq(runSkills.runId, run.id));
  if ((registered?.total ?? 0) !== versions.length) {
    throw new ProjectScopeError('una de las skills de la ejecución no es de su proyecto');
  }
  const jobSkills: RunnerJob['skills'] = [];
  for (const version of versions) {
    const files = await tx
      .select({ path: skillFiles.path, content: skillFiles.content })
      .from(skillFiles)
      .where(eq(skillFiles.skillVersionId, version.id))
      .orderBy(asc(skillFiles.path));
    jobSkills.push({
      name: version.name,
      version: version.version,
      files: [
        {
          path: 'SKILL.md',
          contentBase64: Buffer.from(version.skillMd, 'utf8').toString('base64'),
        },
        ...files.map((file) => ({
          path: file.path,
          contentBase64: file.content.toString('base64'),
        })),
      ],
    });
  }

  return {
    runId: run.id,
    attempt: run.attempt,
    sandboxName: sandboxNameForRun(run.id),
    project: {
      name: row.project.name,
      repoName: repo.name,
      repoUrl: repo.repoUrl,
      defaultBranch: repo.defaultBranch,
      allowedNetworkHosts: row.project.allowedNetworkHosts,
      // Se leen al reclamar: valen las barreras vigentes del repo, no las de cuando se creó.
      forbiddenBranches: repo.forbiddenBranches,
      protectedPaths: repo.protectedPaths,
      forbiddenCommitPrefixes: repo.forbiddenCommitPrefixes,
      gitAuthor: { name: row.project.gitAuthorName, email: row.project.gitAuthorEmail },
      gitAccount: repo.gitAccount,
      // Solo el nombre: la credencial vive en el host del runner.
      engineProfile: row.project.engineProfile,
    },
    repoAccess: run.repoAccess,
    workBranch: run.workBranch,
    agentName: row.agentName,
    engine: row.version.engine,
    model: row.version.model,
    // El pedido del usuario solo viaja dentro del prompt, marcado como dato.
    prompt: buildRunPrompt({
      parameters: row.version.parameters,
      rolePrompt: row.version.rolePrompt,
      instruction: run.instruction,
      writeBranch: run.repoAccess === 'write' ? run.workBranch : null,
      outputSchema,
      bundle,
      evidence: evidence ? { baseBranch: repo.defaultBranch } : null,
      reference: referenceRepos,
    }),
    maxDurationSeconds: row.version.maxDurationSeconds,
    maxTurns: row.version.maxTurns,
    disallowedTools: row.version.disallowedTools,
    mcpServers: await resolveMcpServers(tx, row.project.id, row.version, secretsKey),
    externalApis: await resolveExternalApis(tx, row.project.id, row.version, secretsKey),
    structuredOutput: outputSchema !== null,
    bundle,
    verify,
    evidence,
    referenceRepos,
    inputFiles,
    skills: jobSkills,
  };
}

/** Clave del evento `status` que dice qué perfil de IA espera una ejecución en cola. */
export const WAITING_ENGINE_PROFILE_EVENT_KEY = 'waitingEngineProfile';

/**
 * Deja dicho, en las ejecuciones de agente en cola que este runner no puede tomar porque no
 * tiene el perfil de IA de su proyecto, por qué siguen en cola: un evento `status` (`queued`)
 * con el motivo. Una sola vez por estancia en la cola: si el último evento de la ejecución ya
 * lo dice para ese perfil, no se repite (un runner pregunta cada pocos segundos). La fila se
 * bloquea, como pide `appendEvents`; una que otro tiene tomada (la están cancelando) se deja
 * para el reclamo siguiente. Solo nombra
 * el perfil y el runner; el plano de control no conoce nada más de un perfil.
 */
async function noteRunsWaitingForProfile(
  tx: DbOrTx,
  runner: AuthenticatedRunner,
  engineProfiles: readonly string[],
): Promise<void> {
  const has =
    engineProfiles.length === 0
      ? sql`false`
      : sql`p.engine_profile in (${sql.join(
          engineProfiles.map((name) => sql`${name}`),
          sql`, `,
        )})`;
  const waiting = await tx.execute<{ id: string; profile: string }>(sql`
    select r.id, p.engine_profile as profile
    from runs r
    join projects p on p.id = r.project_id
    where r.status = 'queued'
      and r.kind = 'agent'
      and p.engine_profile is not null
      and not (${has})
      and not exists (
        select 1 from run_events e
        where e.run_id = r.id
          and e.seq = (select max(l.seq) from run_events l where l.run_id = r.id)
          and e.payload->>${WAITING_ENGINE_PROFILE_EVENT_KEY} = p.engine_profile
      )
    order by r.created_at, r.id
    limit 50
    for update of r skip locked
  `);
  for (const run of waiting.rows) {
    await appendEvents(tx, run.id, [
      {
        type: 'status',
        payload: {
          status: 'queued',
          reason: `el runner ${runner.name} no tiene el perfil de IA «${run.profile}»: sigue en cola hasta que la pida un runner que lo declare`,
          [WAITING_ENGINE_PROFILE_EVENT_KEY]: run.profile,
        },
      },
    ]);
  }
}

/**
 * Entrega a un runner la ejecución más antigua en cola de los tipos que pide, o `null` si no le
 * toca ninguna: pausa general, cupo lleno o cola vacía.
 *
 * Los dos tipos tienen cupos separados (regla 3). Las de agente cuentan para la concurrencia
 * global, que cuenta sandboxes, y para la capacidad del runner. Las grabaciones no ocupan
 * sandbox: solo las toma un runner con cupo de grabación, una a la vez por runner (un
 * simulador). Cada tipo se busca por separado, así que una grabación en cola no frena a los
 * agentes ni al revés.
 *
 * `engineProfiles` son los perfiles de IA que el runner declara tener: de las ejecuciones de
 * agente solo recibe las de proyectos sin perfil o con uno de esos. Las grabaciones no usan
 * motor y no se filtran.
 */
export async function claimRun(
  db: Db,
  runner: AuthenticatedRunner,
  kinds: readonly RunKind[] = ['agent'],
  options: { secretsKey?: Buffer | undefined; engineProfiles?: readonly string[] } = {},
): Promise<AnyRunnerJob | null> {
  const engineProfiles = [...new Set(options.engineProfiles ?? [])];
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${CLAIM_LOCK_ID})`);

    const config = await readSettings(tx);
    if (config.paused) return null;

    const held = await tx
      .select({ runnerId: runs.runnerId, kind: runs.kind })
      .from(runs)
      .where(inArray(runs.status, [...HELD_STATUSES]));
    const agentRuns = held.filter((run) => run.kind === 'agent');
    const recordingRuns = held.filter((run) => run.kind === 'recording');
    const open: RunKind[] = [];
    if (
      kinds.includes('recording') &&
      recordingRuns.filter((run) => run.runnerId === runner.id).length < runner.recordingCapacity
    ) {
      open.push('recording');
    }
    if (
      kinds.includes('agent') &&
      agentRuns.length < config.max_concurrent_runs &&
      agentRuns.filter((run) => run.runnerId === runner.id).length < runner.capacity
    ) {
      open.push('agent');
    }

    // Una ejecución de agente de un proyecto con perfil de IA solo va a un runner que lo tiene:
    // la credencial vive en ese host. Las que este runner no puede tomar se saltan (no frenan a
    // las de detrás) y quedan en cola con el motivo a la vista.
    const servable = tx
      .select({ id: projects.id })
      .from(projects)
      .where(
        engineProfiles.length === 0
          ? isNull(projects.engineProfile)
          : or(isNull(projects.engineProfile), inArray(projects.engineProfile, engineProfiles)),
      );
    if (open.includes('agent')) await noteRunsWaitingForProfile(tx, runner, engineProfiles);

    let next: Run | undefined;
    for (const kind of open) {
      [next] = await tx
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.status, 'queued'),
            eq(runs.kind, kind),
            kind === 'agent' ? inArray(runs.projectId, servable) : undefined,
          ),
        )
        .orderBy(asc(runs.createdAt), asc(runs.id))
        .limit(1)
        .for('update', { skipLocked: true });
      if (next) break;
    }
    if (!next) return null;

    const claimed = { runnerId: runner.id, claimedAt: new Date(), attempt: next.attempt + 1 };
    await transition(
      tx,
      next,
      'preparing',
      { ...claimed, runnerEventCursor: 0 },
      `runner ${runner.name}`,
    );
    try {
      return await buildJob(tx, { ...next, ...claimed }, options.secretsKey);
    } catch (error) {
      // Un secreto MCP que falta no debe dejar la cola atascada con esta ejecución al frente:
      // se cierra con el motivo y el runner no recibe nada.
      const api = error instanceof ExternalApiConfigError;
      const scope = error instanceof ProjectScopeError;
      if (!(error instanceof McpConfigError) && !api && !scope) throw error;
      const what = scope ? 'la ejecución' : api ? 'la API externa' : 'el MCP';
      await transition(
        tx,
        { ...next, ...claimed, status: 'preparing' },
        'failed',
        { error: `No se pudo preparar ${what}: ${error.message}` },
        scope
          ? 'referencia fuera del proyecto'
          : api
            ? 'configuración de APIs externas'
            : 'configuración MCP',
      );
      return null;
    }
  });
}

/** La ejecución, bloqueada, si sigue en manos de este runner. Si no, el runner debe soltarla. */
async function lockOwnedRun(tx: DbOrTx, runner: AuthenticatedRunner, runId: string): Promise<Run> {
  const run = await lockRun(tx, runId);
  if (run.runnerId !== runner.id || !(HELD_STATUSES as readonly RunStatus[]).includes(run.status)) {
    throw new HttpError(409, 'conflict', 'Esta ejecución ya no está asignada a este runner');
  }
  return run;
}

/** Falla con 409 si la ejecución no está en manos de este runner. */
export async function assertRunHeldBy(
  db: Db,
  runner: AuthenticatedRunner,
  runId: string,
): Promise<void> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new HttpError(404, 'not_found', 'La ejecución no existe');
  if (run.runnerId !== runner.id || !(HELD_STATUSES as readonly RunStatus[]).includes(run.status)) {
    throw new HttpError(409, 'conflict', 'Esta ejecución ya no está asignada a este runner');
  }
}

export interface RunState {
  status: RunStatus;
  stop: boolean;
}

/** El runner avisa que el sandbox está listo y el motor arranca. */
export async function markRunStarted(
  db: Db,
  runner: AuthenticatedRunner,
  runId: string,
): Promise<RunState> {
  return db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, runner, runId);
    if (run.status === 'preparing') {
      await transition(tx, run, 'running', { startedAt: new Date() });
      return { status: 'running', stop: false };
    }
    return { status: run.status, stop: run.status === 'cancelling' };
  });
}

/**
 * Guarda un lote de eventos del runner. `firstIndex` es la posición del primer evento dentro
 * del intento: si el lote (o parte) ya se había guardado, esa parte se ignora.
 */
export async function appendRunnerEvents(
  db: Db,
  runner: AuthenticatedRunner,
  runId: string,
  firstIndex: number,
  events: RunnerEvent[],
): Promise<RunState> {
  return db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, runner, runId);
    if (firstIndex > run.runnerEventCursor) {
      throw new HttpError(
        409,
        'conflict',
        `Faltan eventos: se esperaba el ${run.runnerEventCursor}`,
      );
    }
    const fresh = events.slice(run.runnerEventCursor - firstIndex);
    if (fresh.length > 0) {
      await appendEvents(tx, run.id, fresh);
      await recordRateLimits(tx, run.id, fresh);
      await tx
        .update(runs)
        .set({ runnerEventCursor: run.runnerEventCursor + fresh.length })
        .where(eq(runs.id, run.id));
    }
    return { status: run.status, stop: run.status === 'cancelling' };
  });
}

/** Cierre de una ejecución por su runner, con el estado final. */
export async function finishRun(
  db: Db,
  runner: AuthenticatedRunner,
  runId: string,
  result: RunnerFinishRequest,
): Promise<RunStatus> {
  return db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, runner, runId);
    let final: RunStatus = result.status;
    let error = result.error ?? null;
    if (run.status === 'cancelling') {
      // Se había pedido cancelar: salvo que el runner informe un fallo, queda cancelada.
      final = result.status === 'failed' ? 'failed' : 'cancelled';
    } else if (
      result.status === 'cancelled' ||
      (run.status === 'preparing' && result.status === 'succeeded')
    ) {
      // El runner no cancela por su cuenta, y nada termina bien sin haber empezado.
      final = 'failed';
      error = error ?? `El runner informó "${result.status}" con la ejecución en ${run.status}`;
    }
    // Un paso de un flujo que declara una salida solo termina bien si la dejó y es válida.
    let output: Record<string, unknown> | null = null;
    if (final === 'succeeded' && run.kind === 'recording') {
      // La de una grabación es fija: si hubo video y qué cambió de lo nativo. Son rutas que
      // escribió un agente en su branch: datos, que se publican escapados.
      const recording = result.recording ?? { video: true, nativeChanges: [], truncated: false };
      const recorded: RecordingStepOutput = {
        video: recording.video ? 'grabado' : 'sin-video',
        cambiosNativos: [
          ...recording.nativeChanges,
          ...(recording.truncated ? ['… (hay más archivos; la lista se recortó)'] : []),
        ],
      };
      output = recorded;
    } else if (final === 'succeeded' && run.flowRunStepId !== null) {
      const outputSchema = await loadStepOutputSchema(tx, run.flowRunStepId);
      if (outputSchema !== null) {
        const checked =
          result.output === undefined
            ? { ok: false as const, problems: ['El agente no dejó el archivo.'] }
            : parseFlowOutput(outputSchema, result.output);
        if (checked.ok) {
          output = checked.output;
        } else {
          final = 'failed';
          error = `Salida estructurada inválida (${SANDBOX_OUTPUT_FILE}): ${checked.problems.join(' ')}`;
        }
      }
    }
    // Un paso que declara verificación solo termina bien si el runner informó sus comandos. La
    // conclusión la saca el plano de control con los códigos de salida y pisa lo que el agente
    // haya escrito en ese campo: `paso` no lo puede decir quien hizo el trabajo.
    let verification: RunVerification | null = null;
    if (final === 'succeeded' && run.flowRunStepId !== null && run.repoAccess === 'write') {
      const commands = await loadStepVerify(tx, run.flowRunStepId);
      if (commands.length > 0) {
        const mismatch = verificationMismatch(commands, result.verification ?? []);
        if (mismatch === null) {
          verification = result.verification ?? [];
          output = { ...output, [VERIFY_OUTPUT_FIELD]: verificationResult(verification) };
        } else {
          final = 'failed';
          error = `El runner no informó la verificación del paso: ${mismatch}`;
          output = null;
        }
      }
    }
    await transition(tx, run, final, {
      output: final === 'succeeded' ? output : null,
      verification,
      error: final === 'succeeded' || final === 'cancelled' ? null : error,
      ...(result.costUsd === undefined ? {} : { costUsd: result.costUsd }),
    });
    return final;
  });
}

/** El runner se detiene con orden y devuelve lo que tenía: vuelve a la cola sin contar como intento. */
export async function releaseRun(
  db: Db,
  runner: AuthenticatedRunner,
  runId: string,
): Promise<RunStatus> {
  return db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, runner, runId);
    if (run.status === 'cancelling') {
      await transition(tx, run, 'cancelled', {}, 'runner detenido');
      return 'cancelled';
    }
    await transition(
      tx,
      run,
      'queued',
      {
        runnerId: null,
        claimedAt: null,
        startedAt: null,
        runnerEventCursor: 0,
        attempt: Math.max(0, run.attempt - 1),
      },
      'runner detenido',
    );
    return 'queued';
  });
}

/**
 * Latido. Devuelve qué ejecuciones debe detener el runner, y recupera las que el plano de
 * control cree que tiene pero él ya no informa.
 */
export async function heartbeat(
  db: Db,
  runner: AuthenticatedRunner,
  activeRunIds: string[],
  now = new Date(),
): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.update(runners).set({ lastHeartbeatAt: now }).where(eq(runners.id, runner.id));

    const owned = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.runnerId, runner.id), inArray(runs.status, [...HELD_STATUSES])))
      .for('update');
    const ownedById = new Map(owned.map((run) => [run.id, run]));

    // El runner informa algo que ya no es suyo (se reasignó o terminó) o que hay que cancelar.
    const stop = activeRunIds.filter((id) => {
      const run = ownedById.get(id);
      return run === undefined || run.status === 'cancelling';
    });

    // El plano de control cree que el runner tiene algo que él no informa: lo perdió.
    for (const run of owned) {
      const claimedAgo = now.getTime() - (run.claimedAt?.getTime() ?? 0);
      if (!activeRunIds.includes(run.id) && claimedAgo > UNREPORTED_GRACE_MS) {
        await recover(tx, run, `el runner ${runner.name} dejó de informarla`);
      }
    }
    return stop;
  });
}

/** Un runner que se registra acaba de arrancar: no tiene nada en marcha, así que lo suyo se recupera. */
export async function registerRunner(
  db: Db,
  runner: AuthenticatedRunner,
  info: RunnerRegistration,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(runners)
      .set({
        driver: info.driver,
        capacity: info.capacity,
        recordingCapacity: info.recordingCapacity ?? 0,
        lastHeartbeatAt: new Date(),
      })
      .where(eq(runners.id, runner.id));
    const owned = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.runnerId, runner.id), inArray(runs.status, [...HELD_STATUSES])))
      .for('update');
    for (const run of owned) await recover(tx, run, `el runner ${runner.name} se reinició`);
  });
}

export interface RecoveryResult {
  requeued: number;
  failed: number;
  cancelled: number;
}

/**
 * Recupera las ejecuciones cuyo runner dejó de latir, fue revocado o ya no existe. La corre el
 * plano de control cada pocos segundos.
 */
export async function recoverLostRuns(db: Db, now = new Date()): Promise<RecoveryResult> {
  const result: RecoveryResult = { requeued: 0, failed: 0, cancelled: 0 };
  const deadline = new Date(now.getTime() - RUNNER_LOST_AFTER_SECONDS * 1000);
  await db.transaction(async (tx) => {
    const lost = await tx
      .select({ run: runs, runnerName: runners.name, enabled: runners.enabled })
      .from(runs)
      .leftJoin(runners, eq(runners.id, runs.runnerId))
      .where(
        and(
          inArray(runs.status, [...HELD_STATUSES]),
          or(
            isNull(runs.runnerId),
            eq(runners.enabled, false),
            isNull(runners.lastHeartbeatAt),
            lt(runners.lastHeartbeatAt, deadline),
          ),
        ),
      )
      .for('update', { of: runs, skipLocked: true });
    for (const { run, runnerName, enabled } of lost) {
      const reason =
        runnerName === null
          ? 'su runner ya no existe'
          : enabled === false
            ? `el runner ${runnerName} fue revocado`
            : `el runner ${runnerName} dejó de latir`;
      const outcome = await recover(tx, run, reason);
      result[outcome] += 1;
    }
  });
  return result;
}
