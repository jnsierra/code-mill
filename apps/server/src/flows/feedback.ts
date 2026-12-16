import { readFile } from 'node:fs/promises';
import {
  PROJECT_API_PREFIX,
  FLOW_ANALYST_AGENT_NAME,
  FLOW_FEEDBACK_LIMITS,
  FLOW_FEEDBACK_MATERIAL_FOLDER,
  FLOW_FEEDBACK_MATERIAL_PREFIX,
  FLOW_FEEDBACK_REPORT_ARTIFACT,
  buildFlowFeedbackInstruction,
  buildFlowFeedbackMaterial,
  createFlowRunFeedbackRequestSchema,
  externalApisSchema,
  flowDefinitionSchema,
  flowFeedbackReportSchema,
  isTerminalFlowRunStatus,
  isTerminalRunStatus,
  mcpServersSchema,
  pushEventPayloadSchema,
  workBranchProblem,
  type FeedbackAgent,
  type FeedbackBranch,
  type FeedbackRun,
  type FeedbackSkill,
  type FeedbackStep,
  type FlowFeedbackInputFile,
  type FlowFeedbackReport,
  type FlowRunFeedbackView,
  type RunStatus,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { loadDefaultRepo, loadProjectRepo, workRepoProblem } from '../projects/repos.js';
import { inProject } from '../projects/scope.js';
import { HttpError } from '../http-error.js';
import { idParamsSchema } from '../routes/params.js';
import { contentTypeFor } from '../routes/runner-protocol.js';
import type { ArtifactStore } from '../runs/artifacts.js';
import { createRun } from '../runs/service.js';
import { readSecretValue } from '../secrets/store.js';

const {
  agentVersions,
  agents,
  flowRunEvents,
  flowRunFeedback,
  flowRunSteps,
  flowRuns,
  flowVersions,
  flows,
  projects,
  runArtifacts,
  runEvents,
  runSkills,
  runs,
  skillFiles,
  skillVersions,
  skills,
  users,
} = schema;

const seconds = (from: Date, to: Date | null): number | null =>
  to === null ? null : Math.max(0, (to.getTime() - from.getTime()) / 1000);

/**
 * Todo lo que el analista necesita saber de una corrida, leído de la base. Solo lecturas: se
 * hace antes de la transacción que lanza el análisis.
 */
export async function loadFeedbackRun(
  db: Db,
  projectId: string,
  flowRunId: string,
): Promise<(FeedbackRun & { branchRepoId: string | null }) | null> {
  const [row] = await db
    .select({
      flowRun: flowRuns,
      flowName: flows.name,
      flowVersion: flowVersions.version,
      definition: flowVersions.definition,
      project: projects,
      agentName: agents.name,
    })
    .from(flowRuns)
    .innerJoin(flows, eq(flows.id, flowRuns.flowId))
    .innerJoin(flowVersions, eq(flowVersions.id, flowRuns.flowVersionId))
    .innerJoin(projects, eq(projects.id, flowRuns.projectId))
    // El agente de cara se une solo por id: en una corrida anterior a multi-proyecto puede ser
    // de otro proyecto, y de él solo se lee el nombre.
    .innerJoin(agents, eq(agents.id, flowRuns.agentId))
    .where(inProject(flowRuns, projectId, eq(flowRuns.id, flowRunId)));
  if (!row) return null;
  const { flowRun } = row;

  const stepRows = await db
    .select()
    .from(flowRunSteps)
    .where(eq(flowRunSteps.flowRunId, flowRunId))
    .orderBy(asc(flowRunSteps.createdAt), asc(flowRunSteps.iteration), asc(flowRunSteps.id));

  let branch: FeedbackBranch | null = null;
  /** Repo de la ejecución que hizo el último push: el análisis lee el branch de ese repo. */
  let branchRepoId: string | null = null;
  const steps: FeedbackStep[] = [];
  for (const [position, step] of stepRows.entries()) {
    const base: FeedbackStep = {
      index: position + 1,
      key: step.stepKey,
      iteration: step.iteration,
      type: step.type,
      status: step.status,
      agentName: null,
      agentVersion: null,
      engine: null,
      model: null,
      runStatus: null,
      costUsd: null,
      durationSeconds: seconds(step.createdAt, step.finishedAt),
      input: step.input,
      output: step.output,
      error: step.error,
      answeredBy: step.answeredBySlackUserName ?? step.answeredBySlackUserId,
      skills: [],
      events: [],
      eventCount: 0,
      toolUses: [],
      toolUsesComplete: true,
      artifacts: [],
    };
    if (step.runId === null) {
      steps.push(base);
      continue;
    }
    const [run] = await db
      .select({
        status: runs.status,
        repoId: runs.repoId,
        costUsd: runs.costUsd,
        agentName: agents.name,
        agentVersion: agentVersions.version,
        engine: agentVersions.engine,
        model: agentVersions.model,
      })
      .from(runs)
      .leftJoin(agentVersions, eq(agentVersions.id, runs.agentVersionId))
      .leftJoin(agents, eq(agents.id, runs.agentId))
      .where(eq(runs.id, step.runId));
    const usedSkills = await db
      .select({ name: skills.name, version: skillVersions.version })
      .from(runSkills)
      .innerJoin(skillVersions, eq(skillVersions.id, runSkills.skillVersionId))
      .innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(eq(runSkills.runId, step.runId))
      .orderBy(asc(skills.name));
    const recent = await db
      .select({ seq: runEvents.seq, type: runEvents.type, payload: runEvents.payload })
      .from(runEvents)
      .where(eq(runEvents.runId, step.runId))
      .orderBy(desc(runEvents.seq))
      .limit(FLOW_FEEDBACK_LIMITS.maxEventsPerStep);
    const [total] = await db
      .select({ value: count() })
      .from(runEvents)
      .where(eq(runEvents.runId, step.runId));
    // Los usos de herramienta van aparte y desde el primero: de ellos sale qué leyó el agente,
    // y los insumos se leen al empezar, fuera de la cola de eventos de arriba.
    const uses = await db
      .select({ seq: runEvents.seq, type: runEvents.type, payload: runEvents.payload })
      .from(runEvents)
      .where(and(eq(runEvents.runId, step.runId), eq(runEvents.type, 'tool_use')))
      .orderBy(asc(runEvents.seq))
      .limit(FLOW_FEEDBACK_LIMITS.maxToolUsesPerStep + 1);
    const pushes = await db
      .select({ payload: runEvents.payload })
      .from(runEvents)
      .where(and(eq(runEvents.runId, step.runId), eq(runEvents.type, 'push')))
      .orderBy(asc(runEvents.seq));
    for (const push of pushes) {
      const parsed = pushEventPayloadSchema.safeParse(push.payload);
      // Los pasos vienen en orden: el último push que entró es el estado del branch.
      // El nombre del branch es el de la corrida; del evento, que lo escribe el runner, solo
      // se toma el commit, y solo si habla de ese branch.
      if (
        parsed.success &&
        parsed.data.status === 'pushed' &&
        parsed.data.branch === flowRun.branchName
      ) {
        branchRepoId = run?.repoId ?? null;
        branch = {
          name: flowRun.branchName,
          commit: parsed.data.to,
          commitCount: parsed.data.commitCount,
        };
      }
    }
    const artifacts = await db
      .select({
        artifactId: runArtifacts.id,
        name: runArtifacts.name,
        contentType: runArtifacts.contentType,
        sizeBytes: runArtifacts.sizeBytes,
      })
      .from(runArtifacts)
      .where(eq(runArtifacts.runId, step.runId))
      .orderBy(asc(runArtifacts.name));
    steps.push({
      ...base,
      agentName: run?.agentName ?? null,
      agentVersion: run?.agentVersion ?? null,
      engine: run?.engine ?? null,
      model: run?.model ?? null,
      runStatus: run?.status ?? null,
      costUsd: run?.costUsd ?? null,
      skills: usedSkills,
      events: recent.reverse(),
      eventCount: total?.value ?? recent.length,
      toolUses: uses.slice(0, FLOW_FEEDBACK_LIMITS.maxToolUsesPerStep),
      toolUsesComplete: uses.length <= FLOW_FEEDBACK_LIMITS.maxToolUsesPerStep,
      artifacts,
    });
  }

  const definition = flowDefinitionSchema.safeParse(row.definition);
  const ran = new Set(stepRows.map((step) => step.stepKey));
  const stepsNotRun = definition.success
    ? definition.data.steps
        .filter((step) => !ran.has(step.key))
        .map((step) => ({ key: step.key, type: step.type }))
    : [];

  const events = await db
    .select()
    .from(flowRunEvents)
    .where(eq(flowRunEvents.flowRunId, flowRunId))
    .orderBy(asc(flowRunEvents.id))
    .limit(1000);

  // Los agentes y las skills, en la versión que quedó resuelta al lanzar la corrida.
  const feedbackAgents: FeedbackAgent[] = [];
  const skillVersionIds = new Set<string>();
  for (const [name, resolved] of Object.entries(flowRun.resolved.agents).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const [version] = await db
      .select()
      .from(agentVersions)
      .where(eq(agentVersions.id, resolved.agentVersionId));
    if (!version) continue;
    for (const skill of resolved.skills) skillVersionIds.add(skill.skillVersionId);
    feedbackAgents.push({
      name,
      version: version.version,
      engine: version.engine,
      model: version.model,
      maxDurationSeconds: version.maxDurationSeconds,
      maxTurns: version.maxTurns,
      disallowedTools: version.disallowedTools,
      skills: resolved.skills.map((skill) => ({ name: skill.name, version: skill.version })),
      // Solo nombres: ni encabezados, ni valores de parámetros, ni identificadores de secretos.
      mcpServerNames: mcpServersSchema.parse(version.mcpServers).map((server) => server.name),
      externalApiNames: externalApisSchema.parse(version.externalApis).map((api) => api.name),
      parameterNames: version.parameters.map((parameter) => parameter.name),
      rolePrompt: version.rolePrompt,
    });
  }
  const feedbackSkills: FeedbackSkill[] = [];
  if (skillVersionIds.size > 0) {
    const versions = await db
      .select({
        id: skillVersions.id,
        name: skills.name,
        version: skillVersions.version,
        skillMd: skillVersions.skillMd,
      })
      .from(skillVersions)
      .innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(inArray(skillVersions.id, [...skillVersionIds]))
      .orderBy(asc(skills.name));
    for (const version of versions) {
      const files = await db
        .select({ path: skillFiles.path })
        .from(skillFiles)
        .where(eq(skillFiles.skillVersionId, version.id))
        .orderBy(asc(skillFiles.path));
      feedbackSkills.push({
        name: version.name,
        version: version.version,
        skillMd: version.skillMd,
        filePaths: files.map((file) => file.path),
      });
    }
  }

  // Un branch que el proyecto ya no admite no se le pasa a `createRun`: se analiza sin él.
  // Tampoco el de un repo que ya no sirve para trabajar (inactivo o pasado a referencia).
  if (branch !== null) {
    const repo =
      branchRepoId === null
        ? await loadDefaultRepo(db, projectId)
        : await loadProjectRepo(db, projectId, branchRepoId);
    if (!repo || workRepoProblem(repo) !== null || workBranchProblem(branch.name, repo) !== null) {
      branch = null;
    } else {
      branchRepoId = repo.id;
    }
  }
  if (branch === null) branchRepoId = null;

  return {
    id: flowRun.id,
    flowName: row.flowName,
    flowVersion: row.flowVersion,
    projectName: row.project.name,
    agentName: row.agentName,
    origin: flowRun.origin,
    status: flowRun.status,
    instruction: flowRun.instruction,
    error: flowRun.error,
    costUsd: flowRun.costUsd,
    maxCostUsd: flowRun.maxCostUsd,
    durationSeconds: seconds(flowRun.createdAt, flowRun.finishedAt),
    branch,
    branchRepoId,
    definition: row.definition,
    stepsNotRun,
    steps,
    events: events.map((event) => ({
      type: event.type,
      payload: event.payload,
      at: event.createdAt.toISOString(),
    })),
    agents: feedbackAgents,
    skills: feedbackSkills,
  };
}

/**
 * Los valores de los secretos que citan los agentes de la corrida, para quitarlos del material.
 * Es un uso del valor dentro del servidor: no se devuelve ni se registra. Un secreto que ya no
 * existe o no se puede leer se salta: no hay nada suyo que buscar.
 */
export async function loadSecretValues(
  db: Db,
  key: Buffer,
  projectId: string,
  flowRunId: string,
): Promise<string[]> {
  const [flowRun] = await db
    .select({ resolved: flowRuns.resolved })
    .from(flowRuns)
    .where(inProject(flowRuns, projectId, eq(flowRuns.id, flowRunId)));
  const versionIds = Object.values(flowRun?.resolved.agents ?? {}).map(
    (agent) => agent.agentVersionId,
  );
  if (versionIds.length === 0) return [];
  const versions = await db
    .select({ mcpServers: agentVersions.mcpServers, externalApis: agentVersions.externalApis })
    .from(agentVersions)
    .where(inArray(agentVersions.id, versionIds));
  const secretIds = new Set<string>();
  for (const version of versions) {
    for (const server of mcpServersSchema.parse(version.mcpServers)) {
      for (const header of server.headers) secretIds.add(header.secretId);
    }
    for (const api of externalApisSchema.parse(version.externalApis)) secretIds.add(api.secretId);
  }
  const values: string[] = [];
  for (const secretId of secretIds) {
    try {
      // Solo secretos del proyecto de la corrida: de otro proyecto no se lee ningún valor.
      const value = await readSecretValue(db, key, projectId, secretId);
      if (value !== null) values.push(value);
    } catch {
      // No se pudo descifrar: se sigue sin él.
    }
  }
  return values;
}

/** Feedback de una corrida: un operador lo da y un agente redacta el informe. Nadie aplica nada. */
export function registerFlowRunFeedbackRoutes(
  app: FastifyInstance,
  db: Db,
  artifacts: ArtifactStore,
  secretsKey: Buffer,
): void {
  async function readReport(
    analysisRunId: string,
    status: RunStatus,
  ): Promise<{ report: FlowFeedbackReport | null; reportProblem: string | null }> {
    const problem = (reportProblem: string) => ({ report: null, reportProblem });
    if (!isTerminalRunStatus(status)) return { report: null, reportProblem: null };
    if (status !== 'succeeded') {
      return problem('La ejecución del analista no terminó bien y no dejó informe');
    }
    const [artifact] = await db
      .select()
      .from(runArtifacts)
      .where(
        and(
          eq(runArtifacts.runId, analysisRunId),
          eq(runArtifacts.name, FLOW_FEEDBACK_REPORT_ARTIFACT),
        ),
      );
    if (!artifact)
      return problem(`La ejecución terminó sin dejar ${FLOW_FEEDBACK_REPORT_ARTIFACT}`);
    if (artifact.sizeBytes > FLOW_FEEDBACK_LIMITS.maxReportBytes) {
      return problem(`${FLOW_FEEDBACK_REPORT_ARTIFACT} pesa demasiado para ser un informe`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse((await readFile(artifacts.pathOf(artifact.storageKey))).toString('utf8'));
    } catch {
      return problem(`${FLOW_FEEDBACK_REPORT_ARTIFACT} no es JSON válido`);
    }
    const parsed = flowFeedbackReportSchema.safeParse(raw);
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      const where = issue === undefined ? '' : issue.path.join('.');
      return problem(
        `El informe no tiene la forma esperada${where === '' ? '' : ` (campo "${where}")`}`,
      );
    }
    return { report: parsed.data, reportProblem: null };
  }

  async function buildView(row: {
    feedback: typeof flowRunFeedback.$inferSelect;
    createdByEmail: string | null;
    runStatus: RunStatus;
    costUsd: number | null;
  }): Promise<FlowRunFeedbackView> {
    const { feedback } = row;
    return {
      id: feedback.id,
      flowRunId: feedback.flowRunId,
      analysisRunId: feedback.analysisRunId,
      expected: feedback.expected,
      delivered: feedback.delivered,
      createdByEmail: row.createdByEmail,
      createdAt: feedback.createdAt,
      runStatus: row.runStatus,
      costUsd: row.costUsd,
      ...(await readReport(feedback.analysisRunId, row.runStatus)),
    };
  }

  const selectViews = () =>
    db
      .select({
        feedback: flowRunFeedback,
        createdByEmail: users.email,
        runStatus: runs.status,
        costUsd: runs.costUsd,
      })
      .from(flowRunFeedback)
      .innerJoin(runs, eq(runs.id, flowRunFeedback.analysisRunId))
      .leftJoin(users, eq(users.id, flowRunFeedback.createdByUserId));

  // Pedir el informe: una ejecución normal del agente analista, de solo lectura, con el material
  // de la corrida como archivos de entrada.
  app.post(
    `${PROJECT_API_PREFIX}/flow-runs/:id/feedback`,
    { config: { access: 'operador' } },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const body = createFlowRunFeedbackRequestSchema.parse(request.body);
      const projectId = requireProject(request).id;

      const [flowRun] = await db
        .select({ status: flowRuns.status })
        .from(flowRuns)
        .where(inProject(flowRuns, projectId, eq(flowRuns.id, id)));
      if (!flowRun) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
      if (!isTerminalFlowRunStatus(flowRun.status)) {
        throw new HttpError(409, 'conflict', 'La ejecución del flujo todavía no terminó');
      }
      const [analyst] = await db
        .select()
        .from(agents)
        .where(inProject(agents, projectId, eq(agents.name, FLOW_ANALYST_AGENT_NAME)));
      if (!analyst?.active) {
        throw new HttpError(
          409,
          'conflict',
          `Falta el agente "${FLOW_ANALYST_AGENT_NAME}" en este proyecto o está inactivo: créalo o actívalo en Agentes`,
        );
      }

      const data = await loadFeedbackRun(db, projectId, id);
      if (!data) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
      const secretValues = await loadSecretValues(db, secretsKey, projectId, id);
      const material = buildFlowFeedbackMaterial(data, secretValues);
      const instruction = buildFlowFeedbackInstruction({
        run: data,
        expected: body.expected,
        delivered: body.delivered,
        artifacts: material.artifacts,
        secretValues,
      });

      const saved: string[] = [];
      let feedbackId: string;
      try {
        feedbackId = await db.transaction(async (tx) => {
          // Con la corrida bloqueada, dos peticiones a la vez no lanzan dos análisis.
          await tx
            .select({ id: flowRuns.id })
            .from(flowRuns)
            .where(eq(flowRuns.id, id))
            .for('update');
          const earlier = await tx
            .select({ status: runs.status })
            .from(flowRunFeedback)
            .innerJoin(runs, eq(runs.id, flowRunFeedback.analysisRunId))
            .where(eq(flowRunFeedback.flowRunId, id));
          if (earlier.some((item) => !isTerminalRunStatus(item.status))) {
            throw new HttpError(
              409,
              'conflict',
              'Ya hay un análisis de esta ejecución en curso: espera a que termine',
            );
          }
          const run = await createRun(tx, {
            agentId: analyst.id,
            projectId,
            instruction,
            origin: 'panel',
            requestedByUserId: actor.id,
            repoAccess: 'read',
            // Solo si algún paso lo subió: un branch que no existe en el remoto se clona,
            // en silencio, como el branch base.
            ...(data.branch === null ? {} : { workBranch: data.branch.name }),
            // Y del repo en el que se subió, no del que tenga asignado el analista.
            ...(data.branchRepoId === null ? {} : { repoId: data.branchRepoId }),
          });
          // El material queda como artefacto de la propia ejecución de análisis: la ruta de
          // insumos del runner sigue sirviendo solo artefactos de una lista guardada.
          const inputFiles: FlowFeedbackInputFile[] = [];
          for (const file of material.files) {
            const content = Buffer.from(file.content, 'utf8');
            const storageKey = await artifacts.save(run.id, content);
            saved.push(storageKey);
            const [artifact] = await tx
              .insert(runArtifacts)
              .values({
                runId: run.id,
                name: `${FLOW_FEEDBACK_MATERIAL_PREFIX}${file.name}`,
                sizeBytes: content.length,
                storageKey,
                contentType: contentTypeFor(file.name),
              })
              .returning({ id: runArtifacts.id });
            if (!artifact) throw new Error('no se pudo guardar el material de la corrida');
            inputFiles.push({
              artifactId: artifact.id,
              step: FLOW_FEEDBACK_MATERIAL_FOLDER,
              name: file.name,
              sizeBytes: content.length,
            });
          }
          for (const file of material.artifacts) {
            inputFiles.push({
              artifactId: file.artifactId,
              step: file.folder,
              name: file.name,
              sizeBytes: file.sizeBytes,
            });
          }
          const [row] = await tx
            .insert(flowRunFeedback)
            .values({
              flowRunId: id,
              analysisRunId: run.id,
              expected: body.expected,
              delivered: body.delivered,
              inputFiles,
              createdByUserId: actor.id,
            })
            .returning({ id: flowRunFeedback.id });
          if (!row) throw new Error('no se pudo guardar el feedback');
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId,
            action: 'flow_run_feedback.create',
            entityType: 'flow_run_feedback',
            entityId: row.id,
            // Sin los textos: pueden llevar datos del caso.
            details: { flowRun: id, analysisRun: run.id, files: inputFiles.length },
          });
          return row.id;
        });
      } catch (error) {
        await Promise.all(saved.map((key) => artifacts.remove(key)));
        throw error;
      }
      const [view] = await selectViews().where(eq(flowRunFeedback.id, feedbackId));
      if (!view) throw new Error(`el feedback ${feedbackId} quedó incompleto`);
      return reply.code(201).send({ feedback: await buildView(view) });
    },
  );

  app.get(
    `${PROJECT_API_PREFIX}/flow-runs/:id/feedback`,
    { config: { access: 'lector' } },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      // La corrida tiene que ser del proyecto; la de otro, como si no existiera.
      const [flowRun] = await db
        .select({ id: flowRuns.id })
        .from(flowRuns)
        .where(inProject(flowRuns, requireProject(request).id, eq(flowRuns.id, id)));
      if (!flowRun) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
      const rows = await selectViews()
        .where(eq(flowRunFeedback.flowRunId, id))
        .orderBy(asc(flowRunFeedback.createdAt), asc(flowRunFeedback.id));
      return { feedback: await Promise.all(rows.map(buildView)) };
    },
  );
}
