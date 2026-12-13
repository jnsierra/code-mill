import { ACTIVE_RUN_STATUSES, TERMINAL_RUN_STATUSES, type RunStatus } from '@code-mill/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentVersionSkills,
  agentVersions,
  agents,
  flowRunSteps,
  flowRuns,
  flowVersions,
  flows,
  projectRepos,
  projectSlackChannels,
  projects,
  runEvents,
  runSkills,
  runs,
  skillFiles,
  skillVersions,
  skills,
  slackEvents,
  users,
} from './schema/index.js';
import { createTestDatabase, violatedConstraint, type TestDatabase } from './testing.js';

describe('restricciones de la base', () => {
  let database: TestDatabase;
  let projectId: string;
  let repoId: string;
  let agentId: string;
  let agentVersionId: string;
  let skillId: string;
  let skillVersionId: string;
  let threadCounter = 0;

  beforeAll(async () => {
    database = await createTestDatabase();
    const { db } = database;

    const [project] = await db.insert(projects).values({ name: 'p' }).returning();
    if (!project) throw new Error('no se creó el proyecto');
    projectId = project.id;
    const [repo] = await db
      .insert(projectRepos)
      .values({
        projectId,
        name: 'principal',
        repoUrl: 'https://example.com/p.git',
        isDefault: true,
      })
      .returning();
    if (!repo) throw new Error('no se creó el repo');
    repoId = repo.id;
    const [agent] = await db.insert(agents).values({ projectId, name: 'a' }).returning();
    const [skill] = await db.insert(skills).values({ projectId, name: 's' }).returning();
    if (!agent || !skill) throw new Error('no se crearon los datos base');
    agentId = agent.id;
    skillId = skill.id;

    const [agentVersion] = await db
      .insert(agentVersions)
      .values({
        agentId,
        version: 1,
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'rol',
        maxDurationSeconds: 600,
        maxTurns: 20,
      })
      .returning();
    const [skillVersion] = await db
      .insert(skillVersions)
      .values({ skillId, version: 1, skillMd: '# s' })
      .returning();
    if (!agentVersion || !skillVersion) throw new Error('no se crearon las versiones base');
    agentVersionId = agentVersion.id;
    skillVersionId = skillVersion.id;
  });

  afterAll(async () => {
    await database.destroy();
  });

  /** Hilo de Slack nuevo en cada llamada, para que las pruebas no dependan unas de otras. */
  function newThread(): { slackChannelId: string; slackThreadTs: string } {
    threadCounter += 1;
    return { slackChannelId: 'C1', slackThreadTs: `1796314019.${String(threadCounter)}` };
  }

  function slackRun(thread: { slackChannelId: string; slackThreadTs: string }, status?: RunStatus) {
    return database.db
      .insert(runs)
      .values({
        agentId,
        agentVersionId,
        projectId,
        repoId,
        origin: 'slack',
        instruction: 'hola',
        ...thread,
        ...(status === undefined ? {} : { status }),
      })
      .returning();
  }

  function panelRun() {
    return database.db
      .insert(runs)
      .values({ agentId, agentVersionId, projectId, repoId, origin: 'panel', instruction: 'hola' })
      .returning();
  }

  describe('una sola ejecución activa por hilo de Slack y por agente', () => {
    it('rechaza la segunda ejecución activa en el mismo hilo', async () => {
      const thread = newThread();
      await slackRun(thread);

      expect(await violatedConstraint(slackRun(thread))).toBe(
        'runs_one_active_per_slack_thread_agent',
      );
    });

    it.each(ACTIVE_RUN_STATUSES)('el estado %s ocupa el hilo', async (status) => {
      const thread = newThread();
      await slackRun(thread, status);

      expect(await violatedConstraint(slackRun(thread))).toBe(
        'runs_one_active_per_slack_thread_agent',
      );
    });

    it.each(TERMINAL_RUN_STATUSES)('el estado %s libera el hilo', async (status) => {
      const thread = newThread();
      const [first] = await slackRun(thread);
      if (!first) throw new Error('no se creó la ejecución');
      await database.db.update(runs).set({ status }).where(eq(runs.id, first.id));

      const [second] = await slackRun(thread);
      expect(second?.status).toBe('queued');
    });

    it('un hilo acumula ejecuciones terminadas pero no puede reactivar dos', async () => {
      const thread = newThread();
      const [first] = await slackRun(thread, 'succeeded');
      await slackRun(thread);
      if (!first) throw new Error('no se creó la ejecución');

      const reactivate = database.db
        .update(runs)
        .set({ status: 'running' })
        .where(eq(runs.id, first.id));
      expect(await violatedConstraint(reactivate)).toBe('runs_one_active_per_slack_thread_agent');
    });

    it('hilos distintos y canales distintos no se estorban', async () => {
      const thread = newThread();
      await slackRun(thread);

      await expect(slackRun(newThread())).resolves.toHaveLength(1);
      await expect(slackRun({ ...thread, slackChannelId: 'C2' })).resolves.toHaveLength(1);
    });

    it('las ejecuciones sin hilo no tienen límite', async () => {
      await panelRun();

      await expect(panelRun()).resolves.toHaveLength(1);
    });
  });

  describe('ejecuciones', () => {
    it('una ejecución de Slack necesita su hilo', async () => {
      const insert = database.db.insert(runs).values({
        agentId,
        agentVersionId,
        projectId,
        repoId,
        origin: 'slack',
        instruction: 'hola',
      });

      expect(await violatedConstraint(insert)).toBe('runs_slack_origin_has_thread');
    });

    it('canal e hilo van juntos o no van', async () => {
      const insert = database.db.insert(runs).values({
        agentId,
        agentVersionId,
        projectId,
        repoId,
        origin: 'panel',
        instruction: 'hola',
        slackChannelId: 'C1',
      });

      expect(await violatedConstraint(insert)).toBe('runs_slack_thread_complete');
    });

    it('una ejecución lee por defecto; si escribe, necesita su branch con el prefijo', async () => {
      const base = {
        agentId,
        agentVersionId,
        projectId,
        repoId,
        origin: 'panel' as const,
        instruction: 'x',
      };
      const [reader] = await database.db.insert(runs).values(base).returning();
      expect(reader).toMatchObject({ repoAccess: 'read', workBranch: null });

      expect(
        await violatedConstraint(database.db.insert(runs).values({ ...base, repoAccess: 'write' })),
      ).toBe('runs_write_has_work_branch');
      for (const workBranch of ['main', 'code-mill/', 'otro/code-mill/x']) {
        expect(
          await violatedConstraint(
            database.db.insert(runs).values({ ...base, repoAccess: 'write', workBranch }),
          ),
        ).toBe('runs_work_branch_prefix');
      }
      const [writer] = await database.db
        .insert(runs)
        .values({ ...base, repoAccess: 'write', workBranch: 'code-mill/abc12345' })
        .returning();
      expect(writer?.workBranch).toBe('code-mill/abc12345');
    });

    it('un repo nuevo protege .github/ y no prohíbe nada más', async () => {
      const [repo] = await database.db
        .insert(projectRepos)
        .values({ projectId, name: 'barreras', repoUrl: 'https://example.com/p.git' })
        .returning();
      expect(repo).toMatchObject({
        kind: 'work',
        defaultBranch: 'main',
        isDefault: false,
        active: true,
        forbiddenBranches: [],
        protectedPaths: ['.github/'],
        forbiddenCommitPrefixes: [],
      });
    });

    it('la versión registrada debe ser del agente registrado', async () => {
      const [other] = await database.db
        .insert(agents)
        .values({ projectId, name: 'otro' })
        .returning();
      if (!other) throw new Error('no se creó el agente');
      const insert = database.db.insert(runs).values({
        agentId: other.id,
        agentVersionId,
        projectId,
        repoId,
        origin: 'panel',
        instruction: 'hola',
      });

      expect(await violatedConstraint(insert)).toBe('runs_agent_version_fk');
    });

    it('no se puede borrar un agente, proyecto o versión de skill que una ejecución usó', async () => {
      const [run] = await panelRun();
      if (!run) throw new Error('no se creó la ejecución');
      await database.db.insert(runSkills).values({ runId: run.id, skillVersionId });
      const { db } = database;

      expect(
        await violatedConstraint(db.delete(agents).where(eq(agents.id, agentId))),
      ).toBeDefined();
      expect(await violatedConstraint(db.delete(projects).where(eq(projects.id, projectId)))).toBe(
        'runs_project_id_projects_id_fk',
      );
      expect(
        await violatedConstraint(
          db.delete(skillVersions).where(eq(skillVersions.id, skillVersionId)),
        ),
      ).toBe('run_skills_skill_version_id_skill_versions_id_fk');
    });

    it('guarda el costo como número y los eventos en orden sin repetir', async () => {
      const [run] = await panelRun();
      if (!run) throw new Error('no se creó la ejecución');
      const [updated] = await database.db
        .update(runs)
        .set({ costUsd: 0.012345 })
        .where(eq(runs.id, run.id))
        .returning();
      expect(updated?.costUsd).toBe(0.012345);
      expect(updated?.updatedAt.getTime()).toBeGreaterThanOrEqual(run.updatedAt.getTime());

      await database.db.insert(runEvents).values({ runId: run.id, seq: 1, type: 'message' });
      const repeated = database.db
        .insert(runEvents)
        .values({ runId: run.id, seq: 1, type: 'message' });
      expect(await violatedConstraint(repeated)).toBe('run_events_run_seq_unique');
    });
  });

  describe('versiones', () => {
    it('un agente no repite número de versión', async () => {
      const insert = database.db.insert(agentVersions).values({
        agentId,
        version: 1,
        engine: 'codex',
        model: 'm',
        rolePrompt: '',
        maxDurationSeconds: 1,
        maxTurns: 1,
      });

      expect(await violatedConstraint(insert)).toBe('agent_versions_agent_version_unique');
    });

    it('una skill no repite número de versión', async () => {
      const insert = database.db.insert(skillVersions).values({ skillId, version: 1, skillMd: '' });

      expect(await violatedConstraint(insert)).toBe('skill_versions_skill_version_unique');
    });

    it('la versión de skill fijada en un agente debe ser de esa skill', async () => {
      const [other] = await database.db
        .insert(skills)
        .values({ projectId, name: 'otra' })
        .returning();
      if (!other) throw new Error('no se creó la skill');
      const mismatched = database.db
        .insert(agentVersionSkills)
        .values({ agentVersionId, skillId: other.id, skillVersionId });
      expect(await violatedConstraint(mismatched)).toBe('agent_version_skills_skill_version_fk');

      // Sin versión fijada ("la última") y con la versión correcta sí se puede.
      await database.db.insert(agentVersionSkills).values({ agentVersionId, skillId: other.id });
      await database.db
        .insert(agentVersionSkills)
        .values({ agentVersionId, skillId, skillVersionId });
    });
  });

  describe('archivos de skills', () => {
    const file = (path: string) =>
      database.db
        .insert(skillFiles)
        .values({ skillVersionId, path, content: Buffer.from('x'), sizeBytes: 1 });

    it.each(['../fuera.sh', '/etc/passwd', 'a/../../b', 'a/..', 'a\\b', ''])(
      'rechaza la ruta %j',
      async (path) => {
        expect(await violatedConstraint(file(path))).toBe('skill_files_path_relative');
      },
    );

    it('acepta rutas relativas, guarda el contenido binario y no repite ruta', async () => {
      const content = Buffer.from([0, 255, 10, 13]);
      const [saved] = await database.db
        .insert(skillFiles)
        .values({ skillVersionId, path: 'scripts/a..b.sh', content, sizeBytes: content.length })
        .returning();
      expect(saved?.content.equals(content)).toBe(true);

      expect(await violatedConstraint(file('scripts/a..b.sh'))).toBe(
        'skill_files_version_path_unique',
      );
    });
  });

  describe('Slack y usuarios', () => {
    it('un evento de Slack se registra una sola vez', async () => {
      await database.db.insert(slackEvents).values({ eventId: 'Ev1' });

      const duplicate = await database.db
        .insert(slackEvents)
        .values({ eventId: 'Ev1' })
        .onConflictDoNothing()
        .returning();
      expect(duplicate).toHaveLength(0);
      expect(
        await violatedConstraint(database.db.insert(slackEvents).values({ eventId: 'Ev1' })),
      ).toBe('slack_events_pkey');
    });

    it('un canal de Slack pertenece a un solo proyecto', async () => {
      const [other] = await database.db.insert(projects).values({ name: 'p2' }).returning();
      if (!other) throw new Error('no se creó el proyecto');
      await database.db.insert(projectSlackChannels).values({ projectId, slackChannelId: 'C9' });

      const insert = database.db
        .insert(projectSlackChannels)
        .values({ projectId: other.id, slackChannelId: 'C9' });
      expect(await violatedConstraint(insert)).toBe(
        'project_slack_channels_slack_channel_id_unique',
      );
    });

    it('el correo de un usuario es único sin distinguir mayúsculas', async () => {
      const user = (email: string) =>
        database.db.insert(users).values({ email, passwordHash: 'x' });
      await user('Admin@Example.com');

      expect(await violatedConstraint(user('admin@example.com'))).toBe('users_email_unique');
    });
  });

  describe('flujos', () => {
    const definition = { steps: [] };

    it('el nombre de un flujo es único', async () => {
      await database.db.insert(flows).values({ projectId, name: 'f-unico' });

      expect(
        await violatedConstraint(database.db.insert(flows).values({ projectId, name: 'f-unico' })),
      ).toBe('flows_project_name_unique');
    });

    it('una versión tiene número positivo, único dentro de su flujo, y un objeto por definición', async () => {
      const [flow] = await database.db
        .insert(flows)
        .values({ projectId, name: 'f-versiones' })
        .returning();
      if (!flow) throw new Error('no se creó el flujo');
      const version = (values: { version: number; definition?: unknown }) =>
        database.db.insert(flowVersions).values({
          flowId: flow.id,
          version: values.version,
          definition: (values.definition ?? definition) as typeof definition,
        });
      await version({ version: 1 });

      expect(await violatedConstraint(version({ version: 1 }))).toBe(
        'flow_versions_flow_version_unique',
      );
      expect(await violatedConstraint(version({ version: 0 }))).toBe(
        'flow_versions_version_positive',
      );
      expect(await violatedConstraint(version({ version: 2, definition: ['lista'] }))).toBe(
        'flow_versions_definition_object',
      );
    });

    it('no se borra un flujo que un agente tiene asignado', async () => {
      const [flow] = await database.db
        .insert(flows)
        .values({ projectId, name: 'f-asignado' })
        .returning();
      if (!flow) throw new Error('no se creó el flujo');
      await database.db.insert(agents).values({ projectId, name: 'con-flujo', flowId: flow.id });

      expect(await violatedConstraint(database.db.delete(flows).where(eq(flows.id, flow.id)))).toBe(
        'agents_project_flow_fk',
      );
    });

    it('un agente no puede apuntar a un flujo que no existe', async () => {
      const insert = database.db.insert(agents).values({
        projectId,
        name: 'flujo-fantasma',
        flowId: '7f1f0a3e-8d4c-4a57-9d0e-2a4a6a3a9b10',
      });

      expect(await violatedConstraint(insert)).toBe('agents_project_flow_fk');
    });
  });
  describe('ejecuciones de flujo', () => {
    let flowId: string;
    let flowVersionId: string;
    let otherVersionId: string;
    let flowCounter = 0;

    beforeAll(async () => {
      const definition = { steps: [] };
      const [flow] = await database.db
        .insert(flows)
        .values({ projectId, name: 'f-corre' })
        .returning();
      const [other] = await database.db
        .insert(flows)
        .values({ projectId, name: 'f-otro' })
        .returning();
      if (!flow || !other) throw new Error('no se crearon los flujos');
      const [version] = await database.db
        .insert(flowVersions)
        .values({ flowId: flow.id, version: 1, definition })
        .returning();
      const [otherVersion] = await database.db
        .insert(flowVersions)
        .values({ flowId: other.id, version: 1, definition })
        .returning();
      if (!version || !otherVersion) throw new Error('no se crearon las versiones');
      flowId = flow.id;
      flowVersionId = version.id;
      otherVersionId = otherVersion.id;
    });

    const flowRun = (values: Partial<typeof flowRuns.$inferInsert> = {}) =>
      database.db
        .insert(flowRuns)
        .values({
          flowId,
          flowVersionId,
          agentId,
          projectId,
          origin: 'panel',
          instruction: 'hola',
          branchName: `code-mill/flujo${String((flowCounter += 1))}`,
          resolved: { agents: {} },
          deadlineAt: new Date(Date.now() + 60_000),
          ...values,
        })
        .returning();

    it('nace en running, sin costo y sin fecha de cierre', async () => {
      const [row] = await flowRun();
      expect(row).toMatchObject({
        status: 'running',
        costUsd: null,
        maxCostUsd: null,
        finishedAt: null,
        error: null,
      });
    });

    it('la versión registrada tiene que ser del flujo registrado', async () => {
      expect(await violatedConstraint(flowRun({ flowVersionId: otherVersionId }))).toBe(
        'flow_runs_flow_version_fk',
      );
    });

    it('el branch lleva el prefijo, y el costo y su tope no son negativos', async () => {
      expect(await violatedConstraint(flowRun({ branchName: 'main' }))).toBe(
        'flow_runs_branch_prefix',
      );
      expect(await violatedConstraint(flowRun({ branchName: 'code-mill/' }))).toBe(
        'flow_runs_branch_prefix',
      );
      expect(await violatedConstraint(flowRun({ costUsd: -1 }))).toBe(
        'flow_runs_cost_not_negative',
      );
      expect(await violatedConstraint(flowRun({ maxCostUsd: 0 }))).toBe(
        'flow_runs_max_cost_positive',
      );
      expect(await violatedConstraint(flowRun({ resolved: [] as never }))).toBe(
        'flow_runs_resolved_object',
      );
    });

    it('no se borra la versión de un flujo que una ejecución usó', async () => {
      await flowRun();
      expect(
        await violatedConstraint(
          database.db.delete(flowVersions).where(eq(flowVersions.id, flowVersionId)),
        ),
      ).toBe('flow_runs_flow_version_fk');
    });

    it('un paso no se repite en la misma vuelta, y su vuelta empieza en 1', async () => {
      const [row] = await flowRun();
      if (!row) throw new Error('no se creó la ejecución de flujo');
      const step = (iteration?: number) =>
        database.db.insert(flowRunSteps).values({
          flowRunId: row.id,
          stepKey: 'clasificar',
          type: 'agent',
          ...(iteration === undefined ? {} : { iteration }),
        });
      await step();

      expect(await violatedConstraint(step())).toBe('flow_run_steps_step_iteration_unique');
      expect(await violatedConstraint(step(0))).toBe('flow_run_steps_iteration_positive');
      await step(2);
    });

    it('la ejecución de un paso no lleva hilo de Slack', async () => {
      const [row] = await flowRun();
      if (!row) throw new Error('no se creó la ejecución de flujo');
      const [step] = await database.db
        .insert(flowRunSteps)
        .values({ flowRunId: row.id, stepKey: 'uno', type: 'agent' })
        .returning();
      if (!step) throw new Error('no se creó el paso');
      const run = (extra: Partial<typeof runs.$inferInsert> = {}) =>
        database.db
          .insert(runs)
          .values({
            agentId,
            agentVersionId,
            projectId,
            repoId,
            origin: 'panel',
            instruction: 'hola',
            flowRunStepId: step.id,
            ...extra,
          })
          .returning();

      expect(await violatedConstraint(run(newThread()))).toBe('runs_flow_step_without_slack');
      const [created] = await run();
      expect(created).toMatchObject({ flowRunStepId: step.id, output: null });
      // Mientras una ejecución apunte al paso, el paso no se borra.
      expect(
        await violatedConstraint(
          database.db.delete(flowRunSteps).where(eq(flowRunSteps.id, step.id)),
        ),
      ).toBe('runs_flow_run_step_id_flow_run_steps_id_fk');
    });

    it('un paso no puede apuntar a una ejecución que no existe', async () => {
      const [row] = await flowRun();
      if (!row) throw new Error('no se creó la ejecución de flujo');
      const insert = database.db.insert(flowRunSteps).values({
        flowRunId: row.id,
        stepKey: 'uno',
        type: 'agent',
        runId: '7f1f0a3e-8d4c-4a57-9d0e-2a4a6a3a9b10',
      });
      expect(await violatedConstraint(insert)).toBe('flow_run_steps_run_id_runs_id_fk');
    });
  });
});
