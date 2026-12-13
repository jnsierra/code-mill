import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  agentVersionSkills,
  agentVersions,
  agents,
  flowRuns,
  flowVersions,
  flows,
  projectMembers,
  projectRepos,
  projects,
  runs,
  secrets,
  skillVersions,
  skills,
  users,
} from './schema/index.js';
import { createTestDatabase, violatedConstraint, type TestDatabase } from './testing.js';

describe('multi-proyecto: restricciones', () => {
  let database: TestDatabase;
  let a: string;
  let b: string;
  /** Repo principal de cada proyecto, por id de proyecto. */
  const repoOf = new Map<string, string>();

  beforeAll(async () => {
    database = await createTestDatabase();
    const rows = await database.db
      .insert(projects)
      .values([{ name: 'a' }, { name: 'b' }])
      .returning();
    a = rows.find((row) => row.name === 'a')?.id ?? '';
    b = rows.find((row) => row.name === 'b')?.id ?? '';
    const repos = await database.db
      .insert(projectRepos)
      .values(
        [a, b].map((projectId) => ({
          projectId,
          name: 'principal',
          repoUrl: 'https://example.com/r.git',
          isDefault: true,
        })),
      )
      .returning();
    for (const repo of repos) repoOf.set(repo.projectId, repo.id);
  });

  afterAll(async () => {
    await database.destroy();
  });

  async function agentIn(projectId: string, name: string, extra: object = {}) {
    const [row] = await database.db
      .insert(agents)
      .values({ projectId, name, ...extra })
      .returning();
    if (!row) throw new Error('no se creó el agente');
    return row;
  }

  it('el mismo nombre vale en dos proyectos y no se repite dentro de uno', async () => {
    const { db } = database;
    await agentIn(a, 'igual');
    await agentIn(b, 'igual');
    await db.insert(skills).values([
      { projectId: a, name: 'igual' },
      { projectId: b, name: 'igual' },
    ]);
    await db.insert(flows).values([
      { projectId: a, name: 'igual' },
      { projectId: b, name: 'igual' },
    ]);
    const secret = (projectId: string) => ({
      projectId,
      name: 'igual',
      encryptedValue: Buffer.from('x'),
    });
    await db.insert(secrets).values([secret(a), secret(b)]);

    expect(await violatedConstraint(agentIn(a, 'igual'))).toBe('agents_project_name_unique');
    expect(
      await violatedConstraint(db.insert(skills).values({ projectId: a, name: 'igual' })),
    ).toBe('skills_project_name_unique');
    expect(await violatedConstraint(db.insert(flows).values({ projectId: a, name: 'igual' }))).toBe(
      'flows_project_name_unique',
    );
    expect(await violatedConstraint(db.insert(secrets).values(secret(a)))).toBe(
      'secrets_project_name_unique',
    );
  });

  it('un agente solo apunta a un flujo de su proyecto', async () => {
    const [flow] = await database.db
      .insert(flows)
      .values({ projectId: b, name: 'flujo-de-b' })
      .returning();
    if (!flow) throw new Error('no se creó el flujo');

    expect(await violatedConstraint(agentIn(a, 'con-flujo-ajeno', { flowId: flow.id }))).toBe(
      'agents_project_flow_fk',
    );
    await agentIn(b, 'con-flujo-propio', { flowId: flow.id });
  });

  it('un agente solo cita secretos de Slack de su proyecto', async () => {
    const [secret] = await database.db
      .insert(secrets)
      .values({ projectId: b, name: 'slack-de-b', encryptedValue: Buffer.from('x') })
      .returning();
    if (!secret) throw new Error('no se creó el secreto');

    expect(
      await violatedConstraint(agentIn(a, 'slack-ajeno', { slackBotTokenSecretId: secret.id })),
    ).toBe('agents_slack_secrets_same_project');
    expect(
      await violatedConstraint(agentIn(a, 'slack-ajeno-2', { slackAppTokenSecretId: secret.id })),
    ).toBe('agents_slack_secrets_same_project');
    await agentIn(b, 'slack-propio', { slackBotTokenSecretId: secret.id });
  });

  it('una ejecución solo usa agentes de su proyecto y una corrida, flujos del suyo', async () => {
    const { db } = database;
    const agent = await agentIn(b, 'agente-b');
    const [version] = await db
      .insert(agentVersions)
      .values({
        agentId: agent.id,
        version: 1,
        engine: 'claude',
        model: 'm',
        rolePrompt: 'rol',
        maxDurationSeconds: 60,
        maxTurns: 1,
      })
      .returning();
    const [flow] = await db.insert(flows).values({ projectId: b, name: 'flujo-b2' }).returning();
    if (!version || !flow) throw new Error('faltan datos');
    const [flowVersion] = await db
      .insert(flowVersions)
      .values({ flowId: flow.id, version: 1, definition: { steps: [] } })
      .returning();
    if (!flowVersion) throw new Error('falta la versión del flujo');

    const run = (projectId: string) =>
      db.insert(runs).values({
        agentId: agent.id,
        agentVersionId: version.id,
        projectId,
        repoId: repoOf.get(projectId) ?? '',
        origin: 'panel',
        instruction: 'x',
      });
    expect(await violatedConstraint(run(a))).toBe('runs_project_agent_fk');
    await run(b);

    const flowRun = (projectId: string, agentId: string, flowId: string) =>
      db.insert(flowRuns).values({
        flowId,
        flowVersionId: flowVersion.id,
        agentId,
        projectId,
        origin: 'panel',
        instruction: 'x',
        branchName: 'code-mill/abc',
        resolved: {} as never,
        deadlineAt: new Date(Date.now() + 60_000),
      });
    const agentA = await agentIn(a, 'agente-a');
    expect(await violatedConstraint(flowRun(a, agent.id, flow.id))).toBe(
      'flow_runs_project_flow_fk',
    );
    await flowRun(b, agent.id, flow.id);
    // El agente de cara no lleva clave compuesta: la historia anterior a multi-proyecto puede
    // tener uno de otro proyecto. Que una corrida nueva no lo haga es validación del servicio.
    await flowRun(b, agentA.id, flow.id);
  });

  it('una skill asignada a un agente es del proyecto del agente', async () => {
    const { db } = database;
    const agent = await agentIn(a, 'agente-skills');
    const [version] = await db
      .insert(agentVersions)
      .values({
        agentId: agent.id,
        version: 1,
        engine: 'claude',
        model: 'm',
        rolePrompt: 'rol',
        maxDurationSeconds: 60,
        maxTurns: 1,
      })
      .returning();
    const [own] = await db.insert(skills).values({ projectId: a, name: 'propia' }).returning();
    const [foreign] = await db.insert(skills).values({ projectId: b, name: 'ajena' }).returning();
    if (!version || !own || !foreign) throw new Error('faltan datos');

    expect(
      await violatedConstraint(
        db.insert(agentVersionSkills).values({ agentVersionId: version.id, skillId: foreign.id }),
      ),
    ).toBe('agent_version_skills_same_project');
    await db.insert(agentVersionSkills).values({ agentVersionId: version.id, skillId: own.id });
  });

  it('agentes, skills, flujos y secretos no cambian de proyecto', async () => {
    const { db } = database;
    const agent = await agentIn(a, 'inmovil');
    const [skill] = await db.insert(skills).values({ projectId: a, name: 'inmovil' }).returning();
    const [flow] = await db.insert(flows).values({ projectId: a, name: 'inmovil' }).returning();
    const [secret] = await db
      .insert(secrets)
      .values({ projectId: a, name: 'inmovil', encryptedValue: Buffer.from('x') })
      .returning();
    if (!skill || !flow || !secret) throw new Error('faltan datos');

    expect(
      await violatedConstraint(
        db.update(agents).set({ projectId: b }).where(eq(agents.id, agent.id)),
      ),
    ).toBe('agents_project_immutable');
    expect(
      await violatedConstraint(
        db.update(skills).set({ projectId: b }).where(eq(skills.id, skill.id)),
      ),
    ).toBe('skills_project_immutable');
    expect(
      await violatedConstraint(db.update(flows).set({ projectId: b }).where(eq(flows.id, flow.id))),
    ).toBe('flows_project_immutable');
    expect(
      await violatedConstraint(
        db.update(secrets).set({ projectId: b }).where(eq(secrets.id, secret.id)),
      ),
    ).toBe('secrets_project_immutable');
  });

  it('un proyecto con datos no se borra', async () => {
    expect(
      await violatedConstraint(database.db.delete(projects).where(eq(projects.id, a))),
    ).toMatch(/_project_id_projects_id_fk$/);
  });

  it('la membresía es única por persona y proyecto y se va con ellos', async () => {
    const { db } = database;
    const [user] = await db
      .insert(users)
      .values({ email: 'm@example.com', passwordHash: 'x' })
      .returning();
    if (!user) throw new Error('no se creó el usuario');
    await db.insert(projectMembers).values({ projectId: a, userId: user.id, role: 'lector' });

    expect(
      await violatedConstraint(
        db.insert(projectMembers).values({ projectId: a, userId: user.id, role: 'admin' }),
      ),
    ).toBe('project_members_project_user_unique');
    await db.insert(projectMembers).values({ projectId: b, userId: user.id, role: 'admin' });

    await db.delete(users).where(eq(users.id, user.id));
    expect(
      await db.select().from(projectMembers).where(eq(projectMembers.userId, user.id)),
    ).toEqual([]);
  });
});

/*
 * Backfill de la migración 0018. Se parte de una base en el esquema anterior (migraciones 0000 a
 * 0017), se llena con SQL a mano y se aplica la 0018 con el proyecto por defecto que toque.
 */
describe('migración multi_proyecto: backfill', () => {
  let legacyDir: string;

  beforeAll(async () => {
    legacyDir = await mkdtemp(join(tmpdir(), 'code-mill-migrations-'));
    await cp(MIGRATIONS_FOLDER, legacyDir, { recursive: true });
    const journalPath = join(legacyDir, 'meta/_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.tag < '0018');
    await writeFile(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    await rm(legacyDir, { recursive: true, force: true });
  });

  /** Base en el esquema anterior, con un puñado de ayudas para llenarla. */
  async function legacy() {
    const database = await createTestDatabase({ migrate: false });
    await migrate(drizzle(database.pool), { migrationsFolder: legacyDir });
    const q = async (text: string, params: unknown[] = []): Promise<string> => {
      const { rows } = await database.pool.query<{ id: string }>(text, params);
      return rows[0]?.id ?? '';
    };
    return {
      database,
      q,
      project: (name: string, active = true) =>
        q('INSERT INTO projects (name, repo_url, active) VALUES ($1, $2, $3) RETURNING id', [
          name,
          `https://example.com/${name}.git`,
          active,
        ]),
      user: (email: string, role: string) =>
        q(
          "INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2::user_role) RETURNING id",
          [email, role],
        ),
      agent: async (name: string, extra: { flowId?: string; bot?: string } = {}) => {
        const id = await q(
          'INSERT INTO agents (name, flow_id, slack_bot_token_secret_id) VALUES ($1, $2, $3) RETURNING id',
          [name, extra.flowId ?? null, extra.bot ?? null],
        );
        const version = await q(
          `INSERT INTO agent_versions (agent_id, version, engine, model, role_prompt, max_duration_seconds, max_turns)
           VALUES ($1, 1, 'claude', 'm', 'rol', 60, 1) RETURNING id`,
          [id],
        );
        return { id, version };
      },
      run: (project: string, agent: { id: string; version: string }) =>
        q(
          `INSERT INTO runs (agent_id, agent_version_id, project_id, origin, instruction)
           VALUES ($1, $2, $3, 'panel', 'x') RETURNING id`,
          [agent.id, agent.version, project],
        ),
      skill: (name: string) =>
        q('INSERT INTO skills (name) VALUES ($1) RETURNING id', [name]).then(async (id) => ({
          id,
          version: await q(
            "INSERT INTO skill_versions (skill_id, version, skill_md) VALUES ($1, 1, 'md') RETURNING id",
            [id],
          ),
        })),
      assignSkill: (agent: { version: string }, skill: { id: string }) =>
        q(
          'INSERT INTO agent_version_skills (agent_version_id, skill_id) VALUES ($1, $2) RETURNING $2::uuid AS id',
          [agent.version, skill.id],
        ),
      secret: (name: string) =>
        q("INSERT INTO secrets (name, encrypted_value) VALUES ($1, '\\x00') RETURNING id", [name]),
      flow: async (name: string, steps: object[] = []) => {
        const id = await q('INSERT INTO flows (name) VALUES ($1) RETURNING id', [name]);
        const version = await q(
          'INSERT INTO flow_versions (flow_id, version, definition) VALUES ($1, 1, $2::jsonb) RETURNING id',
          [id, JSON.stringify({ steps })],
        );
        return { id, version };
      },
      flowRun: (project: string, flow: { id: string; version: string }, agent: { id: string }) =>
        q(
          `INSERT INTO flow_runs (flow_id, flow_version_id, agent_id, project_id, origin, instruction, branch_name, resolved, deadline_at)
           VALUES ($1, $2, $3, $4, 'panel', 'x', 'code-mill/abc', '{}'::jsonb, now() + interval '1 hour') RETURNING id`,
          [flow.id, flow.version, agent.id, project],
        ),
    };
  }

  async function names(database: TestDatabase, table: string): Promise<Record<string, string>> {
    const { rows } = await database.pool.query<{ name: string; project: string }>(
      `SELECT t.name, p.name AS project FROM ${table} t JOIN projects p ON p.id = t.project_id`,
    );
    return Object.fromEntries(rows.map((row) => [row.name, row.project]));
  }

  async function failure(database: TestDatabase, defaultProject?: string): Promise<string> {
    try {
      await runMigrations(database, {
        ...(defaultProject === undefined ? {} : { defaultProject }),
        onNotice: () => undefined,
      });
    } catch (error) {
      let message = '';
      for (let current = error; current instanceof Error; current = current.cause) {
        message += `${current.message}\n`;
      }
      return message;
    }
    throw new Error('la migración debía abortar');
  }

  it('con un solo proyecto, todo va a él sin indicarlo, y los usuarios pasan a miembros', async () => {
    const ctx = await legacy();
    try {
      const project = await ctx.project('unico');
      const admin = await ctx.user('admin@example.com', 'admin');
      await ctx.user('op@example.com', 'operador');
      const secret = await ctx.secret('slack');
      const agent = await ctx.agent('agente', { bot: secret });
      await ctx.run(project, agent);
      const skill = await ctx.skill('skill');
      await ctx.assignSkill(agent, skill);
      await ctx.flow('flujo');
      await ctx.q(
        "INSERT INTO audit_log (action, entity_type, entity_id) VALUES ('agent.update', 'agent', $1) RETURNING 1::text AS id",
        [agent.id],
      );
      await ctx.q(
        "INSERT INTO audit_log (action, entity_type) VALUES ('user.create', 'user') RETURNING 1::text AS id",
      );

      const notices: string[] = [];
      await runMigrations(ctx.database, { onNotice: (message) => notices.push(message) });

      for (const table of ['agents', 'skills', 'flows', 'secrets']) {
        expect(Object.values(await names(ctx.database, table)), table).toEqual(['unico']);
      }
      const members = await ctx.database.db.select().from(projectMembers);
      expect(members.map((member) => member.role).sort()).toEqual(['admin', 'operador']);
      const flagged = await ctx.database.db.select().from(users);
      expect(flagged.map((user) => [user.id === admin, user.isSuperadmin])).toEqual(
        expect.arrayContaining([
          [true, true],
          [false, false],
        ]),
      );
      const { rows: audit } = await ctx.database.pool.query<{
        action: string;
        project_id: string | null;
      }>('SELECT action, project_id FROM audit_log ORDER BY id');
      expect(audit).toEqual([
        { action: 'agent.update', project_id: project },
        { action: 'user.create', project_id: null },
      ]);
      expect(notices.join('\n')).toContain('reparto final por proyecto');
      expect(notices.join('\n')).toContain('agente agente -> unico');
    } finally {
      await ctx.database.destroy();
    }
  });

  it('con varios proyectos reparte por ejecuciones, usos y corridas, y deja lo demás en el defecto', async () => {
    const ctx = await legacy();
    try {
      const ejemplo = await ctx.project('ejemplo');
      const hnba = await ctx.project('hnba');
      const vacio = await ctx.project('vacio', false);

      const slackEjemplo = await ctx.secret('slack-ejemplo');
      const slackHnba = await ctx.secret('slack-hnba');
      await ctx.secret('huerfano');
      const preguntas = await ctx.agent('preguntas', { bot: slackEjemplo });
      const refinador = await ctx.agent('refinador', { bot: slackHnba });
      await ctx.agent('sin-uso');
      const dev = await ctx.agent('dev');
      const runPreguntas = await ctx.run(ejemplo, preguntas);
      await ctx.run(hnba, refinador);
      await ctx.run(hnba, dev);
      const skillHnba = await ctx.skill('skill-hnba');
      await ctx.skill('skill-suelta');
      await ctx.assignSkill(refinador, skillHnba);
      const flow = await ctx.flow('flujo', [
        { key: 'a', type: 'agent', config: { agent: 'dev' } },
        { key: 'b', type: 'agent', config: { agent: 'sin-uso' } },
      ]);
      await ctx.flowRun(hnba, flow, refinador);
      await ctx.flow('flujo-suelto');

      const notices: string[] = [];
      await runMigrations(ctx.database, {
        defaultProject: 'hnba',
        onNotice: (message) => notices.push(message),
      });

      expect(await names(ctx.database, 'agents')).toEqual({
        preguntas: 'ejemplo',
        refinador: 'hnba',
        dev: 'hnba',
        'sin-uso': 'hnba',
      });
      expect(await names(ctx.database, 'secrets')).toEqual({
        'slack-ejemplo': 'ejemplo',
        'slack-hnba': 'hnba',
        huerfano: 'hnba',
      });
      expect(await names(ctx.database, 'skills')).toEqual({
        'skill-hnba': 'hnba',
        'skill-suelta': 'hnba',
      });
      expect(await names(ctx.database, 'flows')).toEqual({ flujo: 'hnba', 'flujo-suelto': 'hnba' });

      // Regla 6: las ejecuciones no se tocan y el proyecto inactivo no recibe nada.
      const { rows } = await ctx.database.pool.query<{ project_id: string }>(
        'SELECT project_id FROM runs WHERE id = $1',
        [runPreguntas],
      );
      expect(rows[0]?.project_id).toBe(ejemplo);
      const { rows: count } = await ctx.database.pool.query<{ n: string }>(
        `SELECT (SELECT count(*) FROM agents WHERE project_id = $1)
              + (SELECT count(*) FROM skills WHERE project_id = $1)
              + (SELECT count(*) FROM flows WHERE project_id = $1)
              + (SELECT count(*) FROM secrets WHERE project_id = $1) AS n`,
        [vacio],
      );
      expect(count[0]?.n).toBe('0');

      const report = notices.join('\n');
      expect(report).toContain('reparto final por proyecto');
      expect(report).toMatch(/ejemplo\s+agentes 1 \(0 por defecto\)/);
      expect(report).toMatch(/hnba\s+agentes 3 \(1 por defecto\)/);
      expect(report).toContain('agente preguntas -> ejemplo');
      expect(report).toContain('secreto huerfano -> hnba (por defecto)');
    } finally {
      await ctx.database.destroy();
    }
  });

  it('aborta, lista y no cambia nada si un agente tiene ejecuciones en dos proyectos', async () => {
    const ctx = await legacy();
    try {
      const uno = await ctx.project('uno');
      const dos = await ctx.project('dos');
      const agent = await ctx.agent('compartido');
      await ctx.run(uno, agent);
      await ctx.run(dos, agent);

      const message = await failure(ctx.database, 'uno');

      expect(message).toContain('Regla 1');
      expect(message).toContain('agente compartido tiene ejecuciones en dos, uno');
      const { rows } = await ctx.database.pool.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'agents' AND column_name = 'project_id'`,
      );
      expect(rows).toHaveLength(0);
    } finally {
      await ctx.database.destroy();
    }
  });

  it('un agente con ejecuciones en un proyecto y de cara en otro se queda en el de sus ejecuciones, sin flujo', async () => {
    const ctx = await legacy();
    try {
      const ejemplo = await ctx.project('ejemplo');
      const hnba = await ctx.project('hnba');
      const dev = await ctx.agent('dev');
      await ctx.run(hnba, dev);
      const flow = await ctx.flow('desarrollo', [
        { key: 'a', type: 'agent', config: { agent: 'dev' } },
      ]);
      const fabric = await ctx.agent('fabric', { flowId: flow.id });
      await ctx.run(ejemplo, fabric);
      const flowRun = await ctx.flowRun(hnba, flow, fabric);
      // Un agente de cara del mismo proyecto que el flujo conserva la asignación.
      const propio = await ctx.agent('propio', { flowId: flow.id });
      await ctx.run(hnba, propio);

      const notices: string[] = [];
      await runMigrations(ctx.database, {
        defaultProject: 'hnba',
        onNotice: (message) => notices.push(message),
      });

      expect(await names(ctx.database, 'agents')).toEqual({
        dev: 'hnba',
        fabric: 'ejemplo',
        propio: 'hnba',
      });
      expect(await names(ctx.database, 'flows')).toEqual({ desarrollo: 'hnba' });
      const { rows: assigned } = await ctx.database.pool.query<{
        name: string;
        flow_id: string | null;
      }>('SELECT name, flow_id FROM agents ORDER BY name');
      expect(assigned).toEqual([
        { name: 'dev', flow_id: null },
        { name: 'fabric', flow_id: null },
        { name: 'propio', flow_id: flow.id },
      ]);
      // La historia no se reescribe: la corrida conserva su proyecto y su agente de cara.
      const { rows: history } = await ctx.database.pool.query<{
        agent_id: string;
        project_id: string;
      }>('SELECT agent_id, project_id FROM flow_runs WHERE id = $1', [flowRun]);
      expect(history).toEqual([{ agent_id: fabric.id, project_id: hnba }]);
      expect(notices.join('\n')).toContain(
        'flujos desasignados: agente fabric, flujo desarrollo (proyecto hnba)',
      );
      expect(notices.join('\n')).not.toContain('agente propio, flujo');
    } finally {
      await ctx.database.destroy();
    }
  });

  it('sin flujos que desasignar, el aviso no lo menciona', async () => {
    const ctx = await legacy();
    try {
      const uno = await ctx.project('uno');
      const flow = await ctx.flow('f');
      const agent = await ctx.agent('a', { flowId: flow.id });
      await ctx.run(uno, agent);

      const notices: string[] = [];
      await runMigrations(ctx.database, { onNotice: (message) => notices.push(message) });

      expect(notices.join('\n')).not.toContain('flujos desasignados');
      const { rows } = await ctx.database.pool.query<{ flow_id: string | null }>(
        'SELECT flow_id FROM agents',
      );
      expect(rows).toEqual([{ flow_id: flow.id }]);
    } finally {
      await ctx.database.destroy();
    }
  });

  it('un agente sin ejecuciones va al proyecto donde fue agente de cara; en dos, aborta', async () => {
    const ctx = await legacy();
    try {
      const uno = await ctx.project('uno');
      await ctx.project('dos');
      const flowUno = await ctx.flow('flujo-uno');
      const cara = await ctx.agent('cara', { flowId: flowUno.id });
      await ctx.flowRun(uno, flowUno, cara);

      const copy = await legacy();
      try {
        const copyUno = await copy.project('uno');
        const copyDos = await copy.project('dos');
        const f1 = await copy.flow('flujo-uno');
        const f2 = await copy.flow('flujo-dos');
        const both = await copy.agent('cara');
        await copy.flowRun(copyUno, f1, both);
        await copy.flowRun(copyDos, f2, both);

        const message = await failure(copy.database, 'dos');

        expect(message).toContain('Regla 1');
        expect(message).toContain(
          'agente cara no tiene ejecuciones y fue agente de cara de corridas en dos, uno',
        );
      } finally {
        await copy.database.destroy();
      }

      const notices: string[] = [];
      await runMigrations(ctx.database, {
        defaultProject: 'dos',
        onNotice: (message) => notices.push(message),
      });

      expect(await names(ctx.database, 'agents')).toEqual({ cara: 'uno' });
      expect(notices.join('\n')).toContain('agente cara -> uno');
      expect(notices.join('\n')).not.toContain('agente cara -> uno (por defecto)');
    } finally {
      await ctx.database.destroy();
    }
  });

  it('un agente citado en un paso de un flujo de otro proyecto aborta aunque también lo tenga asignado', async () => {
    const ctx = await legacy();
    try {
      const uno = await ctx.project('uno');
      const dos = await ctx.project('dos');
      const flow = await ctx.flow('f', [{ key: 'x', type: 'agent', config: { agent: 'citado' } }]);
      const citado = await ctx.agent('citado', { flowId: flow.id });
      await ctx.run(dos, citado);
      const cara = await ctx.agent('cara');
      await ctx.run(uno, cara);
      await ctx.flowRun(uno, flow, cara);

      const message = await failure(ctx.database, 'uno');

      expect(message).toContain('Regla 4');
      expect(message).toContain('flujo f (uno) cita al agente citado, que queda en dos');
    } finally {
      await ctx.database.destroy();
    }
  });

  it('un flujo sin corridas ni agentes citados sigue a quien lo tiene asignado; si son de dos proyectos, aborta', async () => {
    const ctx = await legacy();
    try {
      const uno = await ctx.project('uno');
      const dos = await ctx.project('dos');
      const solo = await ctx.flow('de-uno');
      const a1 = await ctx.agent('a1', { flowId: solo.id });
      await ctx.run(uno, a1);
      const shared = await ctx.flow('disputado');
      const a2 = await ctx.agent('a2', { flowId: shared.id });
      const a3 = await ctx.agent('a3', { flowId: shared.id });
      await ctx.run(uno, a2);
      await ctx.run(dos, a3);

      const message = await failure(ctx.database, 'dos');

      expect(message).toContain('Regla 4');
      expect(message).toContain('flujo disputado sin corridas');
      expect(message).toContain('dos, uno');
      expect(message).not.toContain('flujo de-uno');

      await ctx.database.pool.query('UPDATE agents SET flow_id = NULL WHERE id = $1', [a3.id]);
      await runMigrations(ctx.database, { defaultProject: 'dos', onNotice: () => undefined });
      expect(await names(ctx.database, 'flows')).toEqual({ 'de-uno': 'uno', disputado: 'uno' });
    } finally {
      await ctx.database.destroy();
    }
  });

  it('con varios proyectos y sin proyecto por defecto, lo que no tiene uso aborta y lo pide', async () => {
    const ctx = await legacy();
    try {
      await ctx.project('uno');
      await ctx.project('dos');
      await ctx.agent('sin-ejecuciones');
      await ctx.skill('sin-uso');
      await ctx.secret('sin-uso');

      const message = await failure(ctx.database);

      expect(message).toContain('MIGRATION_DEFAULT_PROJECT');
      expect(message).toContain('sin-ejecuciones');
      expect(message).toContain('skills sin uso');
      expect(message).toContain('secretos sin uso');
      expect(await failure(ctx.database, 'no-existe')).toContain('"no-existe" no existe');
    } finally {
      await ctx.database.destroy();
    }
  });

  it('una skill, un secreto o un flujo que cruzan proyectos abortan con la lista, sin duplicar', async () => {
    const ctx = await legacy();
    try {
      const uno = await ctx.project('uno');
      const dos = await ctx.project('dos');
      const a1 = await ctx.agent('a1');
      const a2 = await ctx.agent('a2');
      await ctx.run(uno, a1);
      await ctx.run(dos, a2);
      const skill = await ctx.skill('compartida');
      await ctx.assignSkill(a1, skill);
      await ctx.assignSkill(a2, skill);
      const secret = await ctx.secret('token');
      await ctx.database.pool.query(
        'UPDATE agents SET slack_bot_token_secret_id = $1 WHERE id = ANY($2::uuid[])',
        [secret, [a1.id, a2.id]],
      );
      const flow = await ctx.flow('cruzado', [
        { key: 'x', type: 'agent', config: { agent: 'a1' } },
        { key: 'y', type: 'agent', config: { agent: 'a2' } },
      ]);
      await ctx.flowRun(uno, flow, a1);

      const message = await failure(ctx.database, 'uno');

      expect(message).toContain('Regla 5');
      expect(message).toContain('skill compartida la usan');
      expect(message).toContain('Regla 3');
      expect(message).toContain('secreto token lo usan agentes de');
      expect(message).toContain('Regla 4');
      expect(message).toContain('flujo cruzado (uno) cita al agente a2, que queda en dos');
      // No se duplicó nada: la skill sigue siendo una sola.
      const { rows: left } = await ctx.database.pool.query<{ n: string }>(
        'SELECT count(*) AS n FROM skills',
      );
      expect(left[0]?.n).toBe('1');
    } finally {
      await ctx.database.destroy();
    }
  });

  it('el reparto deja la base consistente: sin filas sin proyecto y con las claves compuestas', async () => {
    const ctx = await legacy();
    try {
      const uno = await ctx.project('uno');
      await ctx.project('dos');
      const agent = await ctx.agent('a');
      await ctx.run(uno, agent);
      const flow = await ctx.flow('f');
      await ctx.flowRun(uno, flow, agent);
      await ctx.skill('s');

      await runMigrations(ctx.database, { defaultProject: 'uno', onNotice: () => undefined });

      for (const table of ['agents', 'skills', 'flows', 'secrets']) {
        const { rows } = await ctx.database.pool.query<{ n: string }>(
          `SELECT count(*) AS n FROM ${table} WHERE project_id IS NULL`,
        );
        expect(rows[0]?.n, table).toBe('0');
      }
      expect(await ctx.database.db.select().from(skillVersions)).toHaveLength(1);
      // Volver a correr es inocuo.
      await runMigrations(ctx.database, { onNotice: () => undefined });
    } finally {
      await ctx.database.destroy();
    }
  });
});
