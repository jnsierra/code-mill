import {
  FLOW_ANALYST_AGENT_NAME,
  FLOW_TEST_GUIDE_AGENT_NAME,
  SKILL_IMPROVER_AGENT_NAME,
} from '@code-mill/core';
import { schema, seedDatabase } from '@code-mill/db';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_AGENT_NAMES, bootstrapProject, bootstrapProjects } from './projects/bootstrap.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

/*
 * `bootstrapProject`: un proyecto nace con sus agentes de sistema (mejorador de skills y analista
 * de corridas) y las skills que necesitan, a partir de `seeds/`. Lo corre crear un proyecto y,
 * para los que ya existían, el arranque del servidor.
 */

const {
  agentVersionSkills,
  agentVersions,
  agents,
  auditLog,
  projects,
  skillFiles,
  skillVersions,
  skills,
} = schema;

const REPO_SEEDS = fileURLToPath(new URL('../../../seeds', import.meta.url));
const SYSTEM_SKILLS = ['analizar-corrida', 'guiar-pruebas', 'mejorar-skill'];

let ctx: TestContext;
let root: LoggedIn;
let counter = 0;
const quiet = { info: () => undefined, warn: () => undefined };

const db = () => ctx.database.db;

async function insertProject(active = true): Promise<string> {
  const [row] = await db()
    .insert(projects)
    .values({
      name: `proyecto-${(counter += 1)}`,
      active,
    })
    .returning({ id: projects.id });
  if (!row) throw new Error('no se creó el proyecto');
  return row.id;
}

/** Todo lo que se versiona de los agentes de sistema de un proyecto y de sus skills. */
async function systemContent(projectId: string) {
  const agentRows = await db()
    .select({
      name: agents.name,
      description: agents.description,
      active: agents.active,
      versionId: agentVersions.id,
      version: agentVersions.version,
      engine: agentVersions.engine,
      model: agentVersions.model,
      rolePrompt: agentVersions.rolePrompt,
      maxDurationSeconds: agentVersions.maxDurationSeconds,
      maxTurns: agentVersions.maxTurns,
      disallowedTools: agentVersions.disallowedTools,
      mcpServers: agentVersions.mcpServers,
      externalApis: agentVersions.externalApis,
      parameters: agentVersions.parameters,
    })
    .from(agents)
    .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
    .where(and(eq(agents.projectId, projectId), inArray(agents.name, [...SYSTEM_AGENT_NAMES])))
    .orderBy(asc(agents.name), asc(agentVersions.version));
  const result = [];
  for (const { versionId, ...agent } of agentRows) {
    const assigned = await db()
      .select({
        name: skills.name,
        description: skills.description,
        projectId: skills.projectId,
        pinned: agentVersionSkills.skillVersionId,
        skillId: skills.id,
      })
      .from(agentVersionSkills)
      .innerJoin(skills, eq(skills.id, agentVersionSkills.skillId))
      .where(eq(agentVersionSkills.agentVersionId, versionId))
      .orderBy(asc(skills.name));
    const skillContent = [];
    for (const skill of assigned) {
      const versions = await db()
        .select()
        .from(skillVersions)
        .where(eq(skillVersions.skillId, skill.skillId))
        .orderBy(asc(skillVersions.version));
      const files = await db()
        .select({ path: skillFiles.path, content: skillFiles.content })
        .from(skillFiles)
        .where(eq(skillFiles.skillVersionId, versions[0]?.id ?? ''))
        .orderBy(asc(skillFiles.path));
      skillContent.push({
        name: skill.name,
        description: skill.description,
        inProject: skill.projectId === projectId,
        pinned: skill.pinned,
        versions: versions.map((version) => version.version),
        skillMd: versions[0]?.skillMd,
        files: files.map((file) => ({ path: file.path, content: file.content.toString('base64') })),
      });
    }
    result.push({ ...agent, skills: skillContent });
  }
  return result;
}

const auditOf = (projectId: string) =>
  db()
    .select({
      action: auditLog.action,
      actorUserId: auditLog.actorUserId,
      details: auditLog.details,
    })
    .from(auditLog)
    .where(eq(auditLog.projectId, projectId))
    .orderBy(asc(auditLog.id));

beforeAll(async () => {
  ctx = await createTestContext({ seedsDir: REPO_SEEDS });
  root = await ctx.loginAs('superadmin');
});

afterAll(async () => {
  await ctx.destroy();
});

describe('crear un proyecto', () => {
  it('nace con el mejorador, el analista y la guía de pruebas, iguales a los que carga `seedDatabase`', async () => {
    const created = await root.request({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'recien-creado', repoUrl: 'https://example.com/nuevo.git' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { project } = created.json<{ project: { id: string } }>();

    const content = await systemContent(project.id);
    expect(content.map((agent) => agent.name)).toEqual([
      FLOW_ANALYST_AGENT_NAME,
      FLOW_TEST_GUIDE_AGENT_NAME,
      SKILL_IMPROVER_AGENT_NAME,
    ]);
    expect(content.flatMap((agent) => agent.skills.map((skill) => skill.name))).toEqual(
      SYSTEM_SKILLS,
    );
    // Los adjuntos de la skill y los límites del agente llegan enteros.
    const analyst = content[0];
    expect(analyst?.disallowedTools).toEqual(['WebFetch', 'WebSearch']);
    expect(analyst?.skills[0]?.files.map((file) => file.path)).toEqual(['informe-ejemplo.json']);
    for (const agent of content) {
      expect(agent).toMatchObject({ active: true, version: 1 });
      for (const skill of agent.skills) {
        expect(skill).toMatchObject({ inProject: true, pinned: null, versions: [1] });
      }
    }

    // Lo mismo que deja la carga inicial en otro proyecto de la misma base.
    await seedDatabase(db(), REPO_SEEDS, { projectName: 'otro-proyecto-de-pruebas' });
    expect(content).toEqual(await systemContent(ctx.otherProjectId));

    // Con su auditoría, a nombre de quien creó el proyecto.
    const audit = await auditOf(project.id);
    expect(audit.map((entry) => entry.action)).toEqual([
      'project.create',
      'skill.create',
      'agent.create',
      'skill.create',
      'agent.create',
      'skill.create',
      'agent.create',
    ]);
    expect(new Set(audit.map((entry) => entry.actorUserId))).toEqual(new Set([root.user.id]));
    expect(audit[1]?.details).toMatchObject({ name: 'mejorar-skill', source: 'bootstrap' });
    expect(audit[2]?.details).toMatchObject({
      name: SKILL_IMPROVER_AGENT_NAME,
      source: 'bootstrap',
    });

    // Y el proyecto queda usable: la API lo ve como cualquier agente.
    const list = await root.request({ method: 'GET', url: `${ctx.apiOf(project.id)}/agents` });
    expect(list.json<{ agents: { name: string }[] }>().agents.map((agent) => agent.name)).toEqual([
      FLOW_ANALYST_AGENT_NAME,
      FLOW_TEST_GUIDE_AGENT_NAME,
      SKILL_IMPROVER_AGENT_NAME,
    ]);
  });

  it('si el nombre del proyecto está repetido no queda nada a medias', async () => {
    const before = await db().select({ id: agents.id }).from(agents);
    const repeated = await root.request({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'recien-creado', repoUrl: 'https://example.com/nuevo.git' },
    });
    expect(repeated.statusCode).toBe(409);
    expect(await db().select({ id: agents.id }).from(agents)).toHaveLength(before.length);
  });

  it('sin carpeta de datos iniciales el proyecto nace vacío', async () => {
    const bare = await createTestContext();
    try {
      const admin = await bare.loginAs('superadmin');
      const created = await admin.request({
        method: 'POST',
        url: '/api/projects',
        payload: { name: 'sin-seeds', repoUrl: 'https://example.com/nuevo.git' },
      });
      expect(created.statusCode, created.body).toBe(201);
      expect(await bare.database.db.select().from(agents)).toEqual([]);
      expect(await bare.database.db.select().from(skills)).toEqual([]);
    } finally {
      await bare.destroy();
    }
  });
});

describe('bootstrapProject', () => {
  it('es idempotente: la segunda pasada no crea, no versiona y no audita', async () => {
    const projectId = await insertProject();
    const first = await bootstrapProject(db(), projectId, { seedsDir: REPO_SEEDS, actor: null });
    expect(first.created).toEqual({
      agents: [...SYSTEM_AGENT_NAMES],
      skills: ['mejorar-skill', 'analizar-corrida', 'guiar-pruebas'],
    });
    const content = await systemContent(projectId);
    const audit = await auditOf(projectId);
    // Lo que hace el sistema queda sin actor.
    expect(audit.map((entry) => entry.actorUserId)).toEqual([null, null, null, null, null, null]);

    const second = await bootstrapProject(db(), projectId, { seedsDir: REPO_SEEDS, actor: null });
    expect(second.created).toEqual({ agents: [], skills: [] });
    expect(await systemContent(projectId)).toEqual(content);
    expect(await auditOf(projectId)).toEqual(audit);
  });

  it('no pisa un agente de sistema que ya existe, aunque esté editado o inactivo', async () => {
    const projectId = await insertProject();
    const api = ctx.apiOf(projectId);
    const created = await root.request({
      method: 'POST',
      url: `${api}/agents`,
      payload: {
        name: SKILL_IMPROVER_AGENT_NAME,
        engine: 'codex',
        model: 'default',
        rolePrompt: 'Un mejorador hecho a mano.',
        maxDurationSeconds: 300,
        maxTurns: 10,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { agentId } = created.json<{ agentId: string }>();
    const off = await root.request({
      method: 'PATCH',
      url: `${api}/agents/${agentId}`,
      payload: { active: false },
    });
    expect(off.statusCode).toBe(200);

    const result = await bootstrapProject(db(), projectId, { seedsDir: REPO_SEEDS, actor: null });
    // Solo crea lo que falta: el analista, la guía y sus skills. Ni siquiera la skill del mejorador.
    expect(result.created).toEqual({
      agents: [FLOW_ANALYST_AGENT_NAME, FLOW_TEST_GUIDE_AGENT_NAME],
      skills: ['analizar-corrida', 'guiar-pruebas'],
    });
    const mine = (await systemContent(projectId)).filter(
      (agent) => agent.name === SKILL_IMPROVER_AGENT_NAME,
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      active: false,
      version: 1,
      engine: 'codex',
      rolePrompt: 'Un mejorador hecho a mano.',
      skills: [],
    });
  });

  it('usa, sin versionarla, una skill del proyecto que ya se llama como la que necesita', async () => {
    const projectId = await insertProject();
    const own = '---\nname: mejorar-skill\ndescription: La del proyecto\n---\nHecha a mano.\n';
    const saved = await root.request({
      method: 'POST',
      url: `${ctx.apiOf(projectId)}/skills`,
      payload: { skillMd: own, files: [] },
    });
    expect(saved.statusCode, saved.body).toBe(201);

    const result = await bootstrapProject(db(), projectId, { seedsDir: REPO_SEEDS, actor: null });
    expect(result.created).toEqual({
      agents: [...SYSTEM_AGENT_NAMES],
      skills: ['analizar-corrida', 'guiar-pruebas'],
    });
    const improver = (await systemContent(projectId)).find(
      (agent) => agent.name === SKILL_IMPROVER_AGENT_NAME,
    );
    expect(improver?.skills).toMatchObject([
      { name: 'mejorar-skill', inProject: true, versions: [1], skillMd: own },
    ]);
  });

  it('cada proyecto tiene sus propias copias: nada se comparte entre dos', async () => {
    const first = await insertProject();
    const second = await insertProject();
    for (const projectId of [first, second]) {
      await bootstrapProject(db(), projectId, { seedsDir: REPO_SEEDS, actor: null });
    }
    const idsOf = async (projectId: string) => [
      ...(await db().select({ id: agents.id }).from(agents).where(eq(agents.projectId, projectId))),
      ...(await db().select({ id: skills.id }).from(skills).where(eq(skills.projectId, projectId))),
    ];
    const mine = (await idsOf(first)).map((row) => row.id);
    const theirs = (await idsOf(second)).map((row) => row.id);
    expect(mine).toHaveLength(6);
    expect(theirs).toHaveLength(6);
    expect(mine.filter((id) => theirs.includes(id))).toEqual([]);
  });
});

describe('reactivar un proyecto', () => {
  it('recibe los agentes de sistema que le falten, a nombre de quien lo reactiva', async () => {
    // Inactivo desde antes de que existiera el alta: el arranque no lo atiende.
    const projectId = await insertProject(false);
    await bootstrapProjects(db(), REPO_SEEDS, quiet);
    expect(await systemContent(projectId)).toEqual([]);

    const activated = await root.request({
      method: 'PATCH',
      url: `/api/projects/${projectId}`,
      payload: { active: true },
    });
    expect(activated.statusCode, activated.body).toBe(200);
    expect((await systemContent(projectId)).map((agent) => agent.name)).toEqual([
      FLOW_ANALYST_AGENT_NAME,
      FLOW_TEST_GUIDE_AGENT_NAME,
      SKILL_IMPROVER_AGENT_NAME,
    ]);
    const audit = await auditOf(projectId);
    expect(audit.map((entry) => entry.action)).toEqual([
      'project.activate',
      'skill.create',
      'agent.create',
      'skill.create',
      'agent.create',
      'skill.create',
      'agent.create',
    ]);
    expect(audit.every((entry) => entry.actorUserId === root.user.id)).toBe(true);

    // Desactivar y volver a activar no crea ni versiona nada más.
    for (const active of [false, true]) {
      await root.request({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        payload: { active },
      });
    }
    expect(
      (await auditOf(projectId)).filter((entry) => entry.action.endsWith('.create')),
    ).toHaveLength(6);
  });
});

describe('al arrancar el servidor', () => {
  it('los proyectos activos que no los tenían los reciben; los inactivos y los completos, no', async () => {
    const missing = await insertProject();
    const inactive = await insertProject(false);
    const complete = await insertProject();
    await bootstrapProject(db(), complete, { seedsDir: REPO_SEEDS, actor: null });
    const completeAudit = await auditOf(complete);

    const done = await bootstrapProjects(db(), REPO_SEEDS, quiet);
    const [row] = await db().select().from(projects).where(eq(projects.id, missing));
    expect(done.map((item) => item.project)).toContain(row?.name);
    expect(done.find((item) => item.project === row?.name)?.created.agents).toEqual([
      ...SYSTEM_AGENT_NAMES,
    ]);
    expect((await systemContent(missing)).map((agent) => agent.name)).toEqual([
      FLOW_ANALYST_AGENT_NAME,
      FLOW_TEST_GUIDE_AGENT_NAME,
      SKILL_IMPROVER_AGENT_NAME,
    ]);
    expect(await systemContent(inactive)).toEqual([]);
    expect(await auditOf(complete)).toEqual(completeAudit);

    // Otro arranque no hace nada en ningún proyecto.
    expect(await bootstrapProjects(db(), REPO_SEEDS, quiet)).toEqual([]);
  });

  it('el fallo de un proyecto queda en el log y no frena a los demás', async () => {
    const projectId = await insertProject();
    const warnings: string[] = [];
    const done = await bootstrapProjects(db(), '/carpeta/que/no/existe', {
      info: () => undefined,
      warn: (_data, message) => {
        warnings.push(message);
      },
    });
    expect(done).toEqual([]);
    expect(warnings).toContain('no se pudieron crear los agentes de sistema de un proyecto');
    expect(await systemContent(projectId)).toEqual([]);
  });
});
