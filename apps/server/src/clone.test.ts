import {
  cloneProjectResponseSchema,
  type CloneItem,
  type CloneProjectRequest,
  type RunnerJob,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { asc, eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSecretValue } from './secrets/store.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

/*
 * Clonado entre proyectos y aislamiento, de punta a punta: dos proyectos, cada uno con su admin,
 * y una persona "puente" que lee el origen (lector de A) y administra el destino (admin de B).
 *
 * El origen (A) tiene de todo lo que depende de un secreto: tokens de Slack, un MCP genérico con
 * encabezado, un MCP de Atlassian, una API externa, una skill fijada en una versión y un flujo
 * asignado. Nada de eso cruza con su secreto.
 */

const {
  agentVersionSkills,
  agentVersions,
  agents,
  auditLog,
  flowVersions,
  flows,
  projectMembers,
  secrets,
  skillFiles,
  skillVersions,
  skills,
} = schema;

const key = randomBytes(32);
const MISSING = '00000000-0000-4000-8000-000000000000';
const SECRET_VALUES = {
  bot: 'xoxb-ORIGEN-1111-valor-del-bot-AAAA',
  app: 'xapp-ORIGEN-2222-valor-de-app-BBBB',
  figma: 'figd-ORIGEN-3333-valor-de-figma-CCCC',
  jira: 'jira-ORIGEN-4444-valor-de-jira-DDDD',
  mine: 'figd-DESTINO-5555-valor-propio-EEEE',
};

let ctx: TestContext;
let root: LoggedIn;
/** Admin de A; no es miembro de B. */
let ana: LoggedIn;
/** Admin de B; no es miembro de A. */
let beto: LoggedIn;
/** Lector de A y admin de B: quien puede clonar de A a B. */
let puente: LoggedIn;
let apiA: string;
let apiB: string;
const responses: string[] = [];

/** Ids de lo que hay en el origen. */
const src = {
  secrets: {} as Record<'bot' | 'app' | 'figma' | 'jira', string>,
  skillFigma: '',
  skillSuelta: '',
  worker: '',
  face: '',
  flow: '',
};

async function ok<T>(
  session: LoggedIn,
  method: 'POST' | 'PATCH',
  url: string,
  payload: object,
  status = 201,
): Promise<T> {
  const response = await session.request({ method, url, payload });
  expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
  return response.json<T>();
}

const skillMd = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`;

const workerPayload = (overrides: Record<string, unknown> = {}) => ({
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: 'Eres el trabajador del proyecto de origen.',
  maxDurationSeconds: 900,
  maxTurns: 33,
  disallowedTools: ['WebSearch'],
  parameters: [{ name: 'sitio_jira', value: 'origen.atlassian.net' }],
  skills: [
    { skillId: src.skillFigma, version: 1 },
    { skillId: src.skillSuelta, version: null },
  ],
  mcpServers: [
    {
      name: 'figma',
      type: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: [{ name: 'Authorization', secretId: src.secrets.figma, prefix: 'Bearer ' }],
      blockedTools: ['borrar'],
    },
    {
      name: 'atlassian',
      type: 'http',
      kind: 'atlassian',
      url: 'https://mcp.atlassian.com/v2/mcp',
      headers: [{ name: 'Authorization', secretId: src.secrets.jira, prefix: 'Basic ' }],
    },
  ],
  externalApis: [
    {
      name: 'figma',
      host: 'api.example.com',
      header: 'X-Figma-Token',
      secretId: src.secrets.figma,
      env: 'FIGMA_TOKEN',
      skillId: src.skillFigma,
    },
  ],
  ...overrides,
});

const flowDefinition = {
  steps: [
    { key: 'trabajar', type: 'agent', config: { agent: 'trabajador' }, next: ['fin'] },
    { key: 'fin', type: 'delivery', config: { kind: 'text', text: 'Listo.' } },
  ],
};

/** El cuerpo va sin tipar: varias pruebas envían a propósito lo que el esquema rechaza. */
async function clone(session: LoggedIn, body: Record<string, unknown>, target = apiB) {
  return session.request({
    method: 'POST',
    url: `${target}/clone`,
    payload: { sourceProjectId: ctx.projectId, ...body },
  });
}

async function cloned(
  session: LoggedIn,
  body: Partial<CloneProjectRequest>,
): Promise<Record<string, CloneItem>> {
  const response = await clone(session, body);
  expect(response.statusCode, response.body).toBe(200);
  const { items } = cloneProjectResponseSchema.parse(response.json());
  return Object.fromEntries(items.map((one) => [`${one.kind}:${one.name}`, one]));
}

/** Todo lo de un proyecto que el clonado podría tocar, tal como está en la base. */
async function contentOf(projectId: string) {
  const { db } = ctx.database;
  return {
    skills: await db
      .select({ name: skills.name, version: skillVersions.version, skillMd: skillVersions.skillMd })
      .from(skills)
      .innerJoin(skillVersions, eq(skillVersions.skillId, skills.id))
      .where(eq(skills.projectId, projectId))
      .orderBy(asc(skills.name), asc(skillVersions.version)),
    agents: await db
      .select({
        name: agents.name,
        slackBot: agents.slackBotTokenSecretId,
        slackApp: agents.slackAppTokenSecretId,
        flowId: agents.flowId,
        version: agentVersions.version,
        rolePrompt: agentVersions.rolePrompt,
        mcpServers: agentVersions.mcpServers,
        externalApis: agentVersions.externalApis,
      })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
      .where(eq(agents.projectId, projectId))
      .orderBy(asc(agents.name), asc(agentVersions.version)),
    flows: await db
      .select({
        name: flows.name,
        version: flowVersions.version,
        definition: flowVersions.definition,
      })
      .from(flows)
      .innerJoin(flowVersions, eq(flowVersions.flowId, flows.id))
      .where(eq(flows.projectId, projectId))
      .orderBy(asc(flows.name), asc(flowVersions.version)),
    audit: await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(eq(auditLog.projectId, projectId)),
  };
}

const auditOf = (projectId: string) =>
  ctx.database.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.projectId, projectId))
    .orderBy(asc(auditLog.id));

async function agentIn(projectId: string, name: string) {
  const all = await ctx.database.db.select().from(agents).where(eq(agents.projectId, projectId));
  const row = all.find((agent) => agent.name === name);
  if (!row) throw new Error(`no hay agente ${name}`);
  return row;
}

async function latestVersionOf(agentId: string) {
  const rows = await ctx.database.db
    .select()
    .from(agentVersions)
    .where(eq(agentVersions.agentId, agentId))
    .orderBy(asc(agentVersions.version));
  const row = rows.at(-1);
  if (!row) throw new Error('el agente no tiene versiones');
  return row;
}

beforeAll(async () => {
  ctx = await createTestContext({ secretsKey: key });
  ctx.app.addHook('onSend', async (_request, _reply, payload) => {
    responses.push(typeof payload === 'string' ? payload : '');
    return payload;
  });
  apiA = ctx.projectApi;
  apiB = ctx.otherProjectApi;
  root = await ctx.loginAs('superadmin');
  ana = await ctx.loginAs('admin');
  beto = await ctx.loginAs('admin', { projectId: ctx.otherProjectId });
  const bridge = await ctx.createUser('lector');
  await ctx.database.db
    .insert(projectMembers)
    .values({ projectId: ctx.otherProjectId, userId: bridge.id, role: 'admin' });
  puente = await ctx.login(bridge.email);

  for (const name of ['bot', 'app', 'figma', 'jira'] as const) {
    const { secret } = await ok<{ secret: { id: string } }>(ana, 'POST', `${apiA}/secrets`, {
      name: `SECRETO_${name.toUpperCase()}`,
      value: SECRET_VALUES[name],
    });
    src.secrets[name] = secret.id;
  }
  const figma = await ok<{ skill: { id: string } }>(ana, 'POST', `${apiA}/skills`, {
    skillMd: skillMd('leer-figma', 'Versión uno.'),
    files: [{ path: 'guia/pasos.md', contentBase64: Buffer.from('viejo').toString('base64') }],
  });
  src.skillFigma = figma.skill.id;
  // La vigente es la 2; el agente fija la 1.
  await ok(ana, 'POST', `${apiA}/skills/${src.skillFigma}/versions`, {
    skillMd: skillMd('leer-figma', 'Versión dos.'),
    files: [
      {
        path: 'guia/pasos.md',
        contentBase64: Buffer.from('nuevo \u0000 binario').toString('base64'),
      },
    ],
  });
  const suelta = await ok<{ skill: { id: string } }>(ana, 'POST', `${apiA}/skills`, {
    skillMd: skillMd('suelta', 'Sin adjuntos.'),
    files: [],
  });
  src.skillSuelta = suelta.skill.id;

  const worker = await ok<{ agentId: string }>(ana, 'POST', `${apiA}/agents`, {
    name: 'trabajador',
    description: 'El que trabaja',
    ...workerPayload(),
  });
  src.worker = worker.agentId;
  const { flow } = await ok<{ flow: { id: string } }>(ana, 'POST', `${apiA}/flows`, {
    name: 'flujo-origen',
    description: 'Flujo del origen',
    definition: flowDefinition,
  });
  src.flow = flow.id;
  const face = await ok<{ agentId: string }>(ana, 'POST', `${apiA}/agents`, {
    name: 'de-cara',
    engine: 'claude',
    model: 'sonnet',
    rolePrompt: 'Doy la cara.',
    maxDurationSeconds: 600,
    maxTurns: 20,
  });
  src.face = face.agentId;
  await ok(
    ana,
    'PATCH',
    `${apiA}/agents/${src.face}`,
    {
      flowId: src.flow,
      slackBotTokenSecretId: src.secrets.bot,
      slackAppTokenSecretId: src.secrets.app,
    },
    200,
  );
});

afterAll(async () => {
  await ctx.destroy();
});

describe('quién puede clonar', () => {
  it('un origen ajeno, uno que no existe y uno mal formado responden exactamente lo mismo', async () => {
    const before = await contentOf(ctx.otherProjectId);
    // Beto administra B y no es miembro de A.
    const foreign = await clone(beto, { agents: [src.worker] });
    const missing = await clone(beto, { sourceProjectId: MISSING, agents: [src.worker] });
    const malformed = await clone(beto, { sourceProjectId: "x' or 1=1 --", agents: [src.worker] });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual({ error: 'El proyecto de origen no existe', code: 'not_found' });
    expect(missing.statusCode).toBe(404);
    expect(malformed.statusCode).toBe(404);
    expect(missing.body).toBe(foreign.body);
    expect(malformed.body).toBe(foreign.body);
    expect(await contentOf(ctx.otherProjectId)).toEqual(before);
  });

  it('hay que ser admin del destino: ni quien solo lee el destino ni quien no es miembro', async () => {
    const before = await contentOf(ctx.otherProjectId);
    // Ana administra el origen pero no es miembro del destino: para ella B no existe.
    expect((await clone(ana, { agents: [src.worker] })).statusCode).toBe(404);
    // Puente es solo lector de A: no puede traer cosas de B hacia A.
    const reverse = await puente.request({
      method: 'POST',
      url: `${apiA}/clone`,
      payload: { sourceProjectId: ctx.otherProjectId, skills: [MISSING] },
    });
    expect(reverse.statusCode).toBe(403);
    for (const role of ['lector', 'operador'] as const) {
      const session = await ctx.loginAs(role, { projectId: ctx.otherProjectId });
      expect((await clone(session, { agents: [src.worker] })).statusCode).toBe(403);
    }
    expect(await contentOf(ctx.otherProjectId)).toEqual(before);
    expect((await contentOf(ctx.projectId)).audit).toHaveLength(
      (await auditOf(ctx.projectId)).length,
    );
  });

  it('rechaza el mismo proyecto, una selección vacía y un id que no es del origen', async () => {
    const before = await contentOf(ctx.otherProjectId);
    const same = await clone(puente, { sourceProjectId: ctx.otherProjectId, skills: [MISSING] });
    expect(same.statusCode).toBe(400);
    expect((await clone(puente, {})).statusCode).toBe(400);
    expect((await clone(puente, { skills: ['no-es-uuid'] })).statusCode).toBe(400);
    expect((await clone(puente, { ifExists: 'pisar', skills: [src.skillSuelta] })).statusCode).toBe(
      400,
    );

    // Un id que existe, pero en el destino o en ninguna parte, no es del origen.
    const own = await ok<{ skill: { id: string } }>(beto, 'POST', `${apiB}/skills`, {
      skillMd: skillMd('propia-de-b', 'Solo de B.'),
      files: [],
    });
    const fromTarget = await clone(puente, { skills: [own.skill.id] });
    const fromNowhere = await clone(puente, { skills: [MISSING] });
    expect(fromTarget.statusCode).toBe(400);
    expect(fromTarget.body).toBe(fromNowhere.body);
    // Y si un solo id falla, no se copia nada de lo demás.
    expect((await clone(puente, { skills: [src.skillSuelta, MISSING] })).statusCode).toBe(400);
    const after = await contentOf(ctx.otherProjectId);
    expect(after.skills.map((skill) => skill.name)).toEqual(['propia-de-b']);
    expect(after.agents).toEqual(before.agents);
  });
});

describe('clonar de A a B', () => {
  it('lo que le falta en el destino hace fallar a ese elemento, y los demás siguen', async () => {
    // El agente necesita sus dos skills y el flujo necesita al agente: solo va una skill.
    const result = await cloned(puente, {
      skills: [src.skillSuelta],
      agents: [src.worker],
      flows: [src.flow],
    });
    expect(result['skill:suelta']).toMatchObject({ status: 'created', version: 1 });
    expect(result['agent:trabajador']).toMatchObject({ status: 'failed', version: null });
    expect(result['agent:trabajador']?.message).toContain('«leer-figma»');
    expect(result['agent:trabajador']?.pending).toEqual([]);
    expect(result['flow:flujo-origen']).toMatchObject({ status: 'failed', version: null });
    expect(result['flow:flujo-origen']?.message).toContain('«trabajador»');

    const content = await contentOf(ctx.otherProjectId);
    expect(content.skills.map((skill) => skill.name).sort()).toEqual(['propia-de-b', 'suelta']);
    expect(content.agents).toEqual([]);
    expect(content.flows).toEqual([]);
  });

  it('copia skills, agentes y flujos por nombre, en su versión vigente y sin ningún secreto', async () => {
    const sourceBefore = await contentOf(ctx.projectId);
    const result = await cloned(puente, {
      skills: [src.skillFigma],
      agents: [src.worker, src.face],
      flows: [src.flow],
    });
    expect(
      Object.fromEntries(Object.entries(result).map(([name, one]) => [name, one.status])),
    ).toEqual({
      'skill:leer-figma': 'created',
      'agent:de-cara': 'created',
      'agent:trabajador': 'created',
      'flow:flujo-origen': 'created',
    });
    expect(Object.values(result).every((one) => one.version === 1)).toBe(true);

    const { db } = ctx.database;
    // La skill: solo la versión vigente del origen (la 2), como versión 1 y con su adjunto.
    const [skill] = (
      await db.select().from(skills).where(eq(skills.projectId, ctx.otherProjectId))
    ).filter((row) => row.name === 'leer-figma');
    const versions = await db
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, skill?.id ?? ''));
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ version: 1, createdByUserId: puente.user.id });
    expect(versions[0]?.skillMd).toBe(skillMd('leer-figma', 'Versión dos.'));
    const files = await db
      .select()
      .from(skillFiles)
      .where(eq(skillFiles.skillVersionId, versions[0]?.id ?? ''));
    expect(files.map((file) => [file.path, file.content.toString('utf8')])).toEqual([
      ['guia/pasos.md', 'nuevo \u0000 binario'],
    ]);

    // El agente: lo versionado igual, las skills reubicadas por nombre y sin fijar, y nada que
    // dependa de un secreto.
    const worker = await agentIn(ctx.otherProjectId, 'trabajador');
    expect(worker).toMatchObject({
      description: 'El que trabaja',
      active: true,
      slackBotTokenSecretId: null,
      slackAppTokenSecretId: null,
      flowId: null,
    });
    const version = await latestVersionOf(worker.id);
    expect(version).toMatchObject({
      version: 1,
      engine: 'claude',
      model: 'sonnet',
      rolePrompt: 'Eres el trabajador del proyecto de origen.',
      maxDurationSeconds: 900,
      maxTurns: 33,
      disallowedTools: ['WebSearch'],
      parameters: [{ name: 'sitio_jira', value: 'origen.atlassian.net' }],
      externalApis: [],
      createdByUserId: puente.user.id,
    });
    // El MCP genérico queda sin encabezados; el de Atlassian, que no se guarda sin uno, no está.
    expect(version.mcpServers).toEqual([
      {
        name: 'figma',
        type: 'http',
        kind: 'generic',
        url: 'https://mcp.example.com/mcp',
        headers: [],
        blockedTools: ['borrar'],
      },
    ]);
    const assigned = await db
      .select({
        name: skills.name,
        projectId: skills.projectId,
        pinned: agentVersionSkills.skillVersionId,
      })
      .from(agentVersionSkills)
      .innerJoin(skills, eq(skills.id, agentVersionSkills.skillId))
      .where(eq(agentVersionSkills.agentVersionId, version.id))
      .orderBy(asc(skills.name));
    expect(assigned).toEqual([
      { name: 'leer-figma', projectId: ctx.otherProjectId, pinned: null },
      { name: 'suelta', projectId: ctx.otherProjectId, pinned: null },
    ]);

    // Lo que falta configurar, dicho sin el nombre ni el valor de ningún secreto.
    const pending = result['agent:trabajador']?.pending.join('\n') ?? '';
    expect(pending).toContain('Skill «leer-figma»: en el origen estaba fijada en la versión 1');
    expect(pending).toContain('Servidor MCP «figma»: se copió sin el encabezado Authorization');
    expect(pending).toContain('Servidor MCP «atlassian» (Atlassian): no se copió');
    expect(pending).toContain('API externa «figma»: no se copió');
    expect(pending).toContain(
      'host api.example.com, encabezado X-Figma-Token, variable FIGMA_TOKEN',
    );
    expect(pending).toContain('necesita el host mcp.example.com en la red permitida');
    expect(pending).not.toMatch(/SECRETO_|ORIGEN/);
    const facePending = result['agent:de-cara']?.pending.join('\n') ?? '';
    expect(facePending).toContain('Slack: no se copiaron sus tokens');
    expect(facePending).toContain('tenía asignado el flujo «flujo-origen»');
    expect(result['flow:flujo-origen']?.pending).toHaveLength(1);
    expect(await agentIn(ctx.otherProjectId, 'de-cara')).toMatchObject({
      slackBotTokenSecretId: null,
      slackAppTokenSecretId: null,
      flowId: null,
    });

    // El flujo: la misma definición, y válido en el destino porque su agente ya está.
    const detail = await beto.request({ method: 'GET', url: `${apiB}/flows` });
    const flowId = detail.json<{ flows: { id: string; name: string }[] }>().flows[0]?.id ?? '';
    const flow = await beto.request({ method: 'GET', url: `${apiB}/flows/${flowId}` });
    expect(flow.json<{ problems: unknown[] }>().problems).toEqual([]);
    const sourceFlow = await ana.request({ method: 'GET', url: `${apiA}/flows/${src.flow}` });
    expect(flow.json<{ current: { definition: unknown } }>().current.definition).toEqual(
      sourceFlow.json<{ current: { definition: unknown } }>().current.definition,
    );

    // Auditoría: todo en el destino, a nombre de quien clonó; nada en el origen.
    const audit = (await auditOf(ctx.otherProjectId)).filter(
      (entry) => entry.actorUserId === puente.user.id,
    );
    expect(audit.slice(-5).map((entry) => entry.action)).toEqual([
      'skill.create',
      'agent.create',
      'agent.create',
      'flow.create',
      'project.clone',
    ]);
    for (const entry of audit.slice(-5, -1)) {
      expect(entry.details).toMatchObject({ source: 'clone', fromProjectId: ctx.projectId });
    }
    expect(audit.at(-1)).toMatchObject({
      entityType: 'project',
      entityId: ctx.otherProjectId,
      details: {
        fromProjectId: ctx.projectId,
        ifExists: 'skip',
        skills: ['leer-figma v1'],
        agents: ['de-cara v1', 'trabajador v1'],
        flows: ['flujo-origen v1'],
      },
    });
    expect(await contentOf(ctx.projectId)).toEqual(sourceBefore);
  });

  it('ningún identificador de secreto del origen queda en el destino', async () => {
    const { db } = ctx.database;
    const target = JSON.stringify({
      agents: await db.select().from(agents).where(eq(agents.projectId, ctx.otherProjectId)),
      versions: await db
        .select({ row: agentVersions })
        .from(agentVersions)
        .innerJoin(agents, eq(agents.id, agentVersions.agentId))
        .where(eq(agents.projectId, ctx.otherProjectId)),
      audit: await auditOf(ctx.otherProjectId),
      secrets: await db.select().from(secrets).where(eq(secrets.projectId, ctx.otherProjectId)),
    });
    for (const id of Object.values(src.secrets)) expect(target).not.toContain(id);
    // El clonado no crea secretos en el destino.
    expect(
      await db
        .select({ id: secrets.id })
        .from(secrets)
        .where(eq(secrets.projectId, ctx.otherProjectId)),
    ).toEqual([]);
  });

  it('lo clonado se ejecuta en el destino con lo del destino: al runner no le llega nada de A', async () => {
    await ok(
      root,
      'PATCH',
      `/api/projects/${ctx.otherProjectId}`,
      { allowedNetworkHosts: ['mcp.example.com'] },
      200,
    );
    const operador = await ctx.loginAs('operador', { projectId: ctx.otherProjectId });
    const worker = await agentIn(ctx.otherProjectId, 'trabajador');
    const launched = await ok<{ run: { id: string } }>(operador, 'POST', `${apiB}/runs`, {
      agentId: worker.id,
      instruction: 'pedido en el destino',
    });

    const created = await ok<{ token: string }>(root, 'POST', '/api/runners', {
      name: 'runner-clon',
    });
    const call = (path: string, payload: object = {}) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/runner/${path}`,
        headers: { authorization: `Bearer ${created.token}` },
        payload,
      });
    expect((await call('register', { driver: 'fake', capacity: 2 })).statusCode).toBe(200);
    const claimed = await call('claim');
    const job = claimed.json<{ job: RunnerJob | null }>().job;
    expect(job?.runId).toBe(launched.run.id);
    if (!job) throw new Error('no había ninguna ejecución en cola');
    expect(job.project.name).toBe('otro-proyecto-de-pruebas');
    expect(job.skills.map((skill) => skill.name).sort()).toEqual(['leer-figma', 'suelta']);
    expect(job.mcpServers).toEqual([
      {
        name: 'figma',
        type: 'http',
        url: 'https://mcp.example.com/mcp',
        headers: [],
        blockedTools: ['borrar'],
      },
    ]);
    expect(job.externalApis).toEqual([]);
    for (const value of Object.values(SECRET_VALUES)) expect(claimed.body).not.toContain(value);
    expect((await call(`runs/${job.runId}/started`)).statusCode).toBe(200);
    expect((await call(`runs/${job.runId}/finish`, { status: 'succeeded' })).statusCode).toBe(200);

    // Y el del origen sigue recibiendo sus secretos: clonar no le quitó nada.
    await ok(
      root,
      'PATCH',
      `/api/projects/${ctx.projectId}`,
      { allowedNetworkHosts: ['mcp.example.com', 'mcp.atlassian.com', 'api.example.com'] },
      200,
    );
    const operadorA = await ctx.loginAs('operador');
    await ok(operadorA, 'POST', `${apiA}/runs`, { agentId: src.worker, instruction: 'en A' });
    const jobA = (await call('claim')).json<{ job: RunnerJob | null }>().job;
    if (!jobA) throw new Error('no había ninguna ejecución en cola');
    expect(jobA.mcpServers.find((server) => server.name === 'figma')?.headers).toEqual([
      { name: 'Authorization', value: `Bearer ${SECRET_VALUES.figma}` },
    ]);
    expect(
      (await call(`runs/${jobA.runId}/finish`, { status: 'cancelled' })).statusCode,
    ).toBeLessThan(500);
  });
});

describe('cuando el nombre ya existe en el destino', () => {
  it('por defecto no lo toca y lo informa como conflicto', async () => {
    const before = await contentOf(ctx.otherProjectId);
    const result = await cloned(puente, {
      skills: [src.skillFigma, src.skillSuelta],
      agents: [src.worker, src.face],
      flows: [src.flow],
    });
    expect(Object.values(result)).toHaveLength(5);
    for (const one of Object.values(result)) {
      expect(one).toMatchObject({ status: 'conflict', version: null, pending: [] });
      expect(one.message).toContain('no se tocó');
    }
    // Ni una versión, ni una entrada de auditoría.
    expect(await contentOf(ctx.otherProjectId)).toEqual(before);
  });

  it('con "versión nueva", lo que ya es igual no crea versión', async () => {
    const before = await contentOf(ctx.otherProjectId);
    const result = await cloned(puente, {
      skills: [src.skillFigma, src.skillSuelta],
      agents: [src.worker, src.face],
      flows: [src.flow],
      ifExists: 'new-version',
    });
    for (const one of Object.values(result)) {
      expect(one, one.name).toMatchObject({ status: 'unchanged', version: null });
    }
    expect(await contentOf(ctx.otherProjectId)).toEqual(before);
  });

  it('con "versión nueva" conserva el secreto del destino solo si sigue yendo al mismo sitio', async () => {
    // B configura lo suyo sobre el agente clonado: su propio secreto en el MCP y en la API, con
    // la misma URL, el mismo host y el mismo encabezado que usa el origen.
    const { secret } = await ok<{ secret: { id: string } }>(beto, 'POST', `${apiB}/secrets`, {
      name: 'FIGMA_DE_B',
      value: SECRET_VALUES.mine,
    });
    const worker = await agentIn(ctx.otherProjectId, 'trabajador');
    const targetSkills = await ctx.database.db
      .select()
      .from(skills)
      .where(eq(skills.projectId, ctx.otherProjectId));
    const figmaSkill = targetSkills.find((skill) => skill.name === 'leer-figma')?.id ?? '';
    const sueltaSkill = targetSkills.find((skill) => skill.name === 'suelta')?.id ?? '';
    const configured = (mcpUrl: string, apiHost: string) =>
      workerPayload({
        rolePrompt: `Rol que B ajustó a su manera (${apiHost}).`,
        skills: [
          { skillId: figmaSkill, version: null },
          { skillId: sueltaSkill, version: null },
        ],
        mcpServers: [
          {
            name: 'figma',
            type: 'http',
            url: mcpUrl,
            headers: [{ name: 'authorization', secretId: secret.id, prefix: 'Token ' }],
          },
        ],
        externalApis: [
          {
            name: 'figma',
            host: apiHost,
            header: 'x-figma-token',
            secretId: secret.id,
            env: 'OTRA_VAR',
            skillId: sueltaSkill,
          },
        ],
      });
    await ok(
      beto,
      'POST',
      `${apiB}/agents/${worker.id}/versions`,
      configured('https://mcp.example.com/mcp', 'api.example.com'),
    );

    // El origen cambia: rol nuevo, skill nueva versión, flujo con otro texto.
    await ok(ana, 'POST', `${apiA}/agents/${src.worker}/versions`, {
      ...workerPayload({ rolePrompt: 'Rol mejorado en el origen.' }),
    });
    await ok(ana, 'POST', `${apiA}/skills/${src.skillSuelta}/versions`, {
      skillMd: skillMd('suelta', 'Mejorada en el origen.'),
      files: [],
    });
    await ok(ana, 'POST', `${apiA}/flows/${src.flow}/versions`, {
      definition: {
        steps: [
          { key: 'trabajar', type: 'agent', config: { agent: 'trabajador' }, next: ['fin'] },
          { key: 'fin', type: 'delivery', config: { kind: 'text', text: 'Listo, versión dos.' } },
        ],
      },
    });

    const result = await cloned(puente, {
      skills: [src.skillFigma, src.skillSuelta],
      agents: [src.worker],
      flows: [src.flow],
      ifExists: 'new-version',
    });
    expect(result['skill:leer-figma']).toMatchObject({ status: 'unchanged' });
    expect(result['skill:suelta']).toMatchObject({ status: 'new_version', version: 2 });
    expect(result['agent:trabajador']).toMatchObject({ status: 'new_version', version: 3 });
    expect(result['flow:flujo-origen']).toMatchObject({ status: 'new_version', version: 2 });

    const version = await latestVersionOf(worker.id);
    expect(version.rolePrompt).toBe('Rol mejorado en el origen.');
    // La forma es la del origen; la referencia al secreto, la que B ya tenía para ese mismo
    // servidor y esa misma API. Atlassian sigue fuera: B nunca lo configuró.
    expect(version.mcpServers).toEqual([
      expect.objectContaining({
        name: 'figma',
        url: 'https://mcp.example.com/mcp',
        blockedTools: ['borrar'],
        headers: [{ name: 'Authorization', secretId: secret.id, prefix: 'Bearer ' }],
      }),
    ]);
    expect(version.externalApis).toEqual([
      {
        name: 'figma',
        host: 'api.example.com',
        header: 'X-Figma-Token',
        secretId: secret.id,
        env: 'FIGMA_TOKEN',
        skillId: figmaSkill,
      },
    ]);
    const pending = result['agent:trabajador']?.pending.join('\n') ?? '';
    expect(pending).not.toContain('Servidor MCP «figma»');
    expect(pending).not.toContain('API externa');
    expect(pending).toContain('Servidor MCP «atlassian» (Atlassian): no se copió');
    // El valor que usará una ejecución del destino es el del destino.
    expect(await readSecretValue(ctx.database.db, key, ctx.otherProjectId, secret.id)).toBe(
      SECRET_VALUES.mine,
    );
    for (const id of Object.values(src.secrets)) {
      expect(JSON.stringify(version)).not.toContain(id);
    }

    const audit = (await auditOf(ctx.otherProjectId)).slice(-4);
    expect(audit.map((entry) => entry.action)).toEqual([
      'skill.update',
      'agent.update',
      'flow.update',
      'project.clone',
    ]);
    expect(audit.at(-1)?.details).toMatchObject({
      ifExists: 'new-version',
      skills: ['suelta v2'],
      agents: ['trabajador v3'],
      flows: ['flujo-origen v2'],
    });
  });

  it('si el destino mandaba ese secreto a otro sitio, no se reengancha al que define el origen', async () => {
    // B usa los mismos nombres («figma») para un servidor y una API que apuntan a otro lado.
    const worker = await agentIn(ctx.otherProjectId, 'trabajador');
    const before = await latestVersionOf(worker.id);
    const mine = before.mcpServers[0]?.headers[0]?.secretId ?? '';
    const targetSkills = await ctx.database.db
      .select()
      .from(skills)
      .where(eq(skills.projectId, ctx.otherProjectId));
    const skillId = (name: string) => targetSkills.find((skill) => skill.name === name)?.id ?? '';
    await ok(beto, 'POST', `${apiB}/agents/${worker.id}/versions`, {
      ...workerPayload({
        rolePrompt: 'Rol de B con otros destinos.',
        skills: [
          { skillId: skillId('leer-figma'), version: null },
          { skillId: skillId('suelta'), version: null },
        ],
        mcpServers: [
          {
            name: 'figma',
            type: 'http',
            url: 'https://mcp.de-b.example.org/mcp',
            headers: [{ name: 'Authorization', secretId: mine, prefix: 'Bearer ' }],
          },
        ],
        externalApis: [
          {
            name: 'figma',
            host: 'api.de-b.example.org',
            header: 'X-Figma-Token',
            secretId: mine,
            env: 'FIGMA_TOKEN',
            skillId: skillId('leer-figma'),
          },
        ],
      }),
    });

    const result = await cloned(puente, { agents: [src.worker], ifExists: 'new-version' });
    expect(result['agent:trabajador']).toMatchObject({ status: 'new_version', version: 5 });

    // La versión nueva apunta a donde dice el origen, y por eso va sin el secreto de B.
    const version = await latestVersionOf(worker.id);
    expect(version.mcpServers).toEqual([
      expect.objectContaining({ name: 'figma', url: 'https://mcp.example.com/mcp', headers: [] }),
    ]);
    expect(version.externalApis).toEqual([]);
    expect(JSON.stringify(version)).not.toContain(mine);
    const pending = result['agent:trabajador']?.pending.join('\n') ?? '';
    expect(pending).toContain('Servidor MCP «figma»: se copió sin el encabezado Authorization');
    expect(pending).toContain('API externa «figma»: no se copió');
    // Lo que B tenía sigue en su historial: la versión anterior no se tocó.
    const previous = (
      await ctx.database.db
        .select()
        .from(agentVersions)
        .where(eq(agentVersions.agentId, worker.id))
        .orderBy(asc(agentVersions.version))
    ).at(-2);
    expect(previous?.externalApis[0]).toMatchObject({
      host: 'api.de-b.example.org',
      secretId: mine,
    });
  });
});

describe('repos al clonar (varios repos por proyecto)', () => {
  const addRepo = (projectId: string, payload: Record<string, unknown>) =>
    ok<{ repo: { id: string } }>(root, 'POST', `/api/projects/${projectId}/repos`, payload);
  let webOfA = '';

  beforeAll(async () => {
    webOfA = (
      await addRepo(ctx.projectId, { name: 'web', repoUrl: 'git@github.com:origen/web.git' })
    ).repo.id;
    await addRepo(ctx.projectId, { name: 'solo-en-a', repoUrl: 'https://example.com/solo.git' });
  });

  async function agentWithRepo(name: string, repoId: string): Promise<string> {
    const created = await ok<{ agentId: string }>(ana, 'POST', `${apiA}/agents`, {
      ...workerPayload({ mcpServers: [], externalApis: [], skills: [] }),
      name,
    });
    await ok(ana, 'PATCH', `${apiA}/agents/${created.agentId}`, { repoId }, 200);
    return created.agentId;
  }

  it('el repo de un agente se reubica por nombre si el destino tiene uno de trabajo igual; no se copia ningún repo', async () => {
    const mine = await addRepo(ctx.otherProjectId, {
      name: 'web',
      repoUrl: 'git@github.com:destino/web.git',
    });
    const agentId = await agentWithRepo('con-repo-web', webOfA);
    const reposBefore = await ctx.database.db
      .select()
      .from(schema.projectRepos)
      .where(eq(schema.projectRepos.projectId, ctx.otherProjectId));

    const items = await cloned(puente, { agents: [agentId] });
    expect(items['agent:con-repo-web']).toMatchObject({ status: 'created', pending: [] });
    // El repo del destino, nunca el id del origen.
    const copy = await agentIn(ctx.otherProjectId, 'con-repo-web');
    expect(copy.repoId).toBe(mine.repo.id);
    expect(copy.repoId).not.toBe(webOfA);
    // Y queda en la auditoría del destino, con el nombre.
    const entries = (await auditOf(ctx.otherProjectId)).filter(
      (entry) => entry.entityId === copy.id,
    );
    expect(entries.map((entry) => entry.action)).toEqual(['agent.create', 'agent.settings']);
    expect(entries[1]?.details).toMatchObject({
      source: 'clone',
      changes: { repo: { from: null, to: 'web' } },
    });
    // Los repos del destino son los mismos: clonar no crea ni cambia repos.
    expect(
      await ctx.database.db
        .select()
        .from(schema.projectRepos)
        .where(eq(schema.projectRepos.projectId, ctx.otherProjectId)),
    ).toEqual(reposBefore);
  });

  it('si el destino no tiene ese repo, o lo tiene de referencia, el agente nace sobre el principal y lo avisa', async () => {
    const missing = await ctx.database.db
      .select()
      .from(schema.projectRepos)
      .where(eq(schema.projectRepos.projectId, ctx.projectId));
    const soloEnA = missing.find((repo) => repo.name === 'solo-en-a')?.id ?? '';
    const first = await agentWithRepo('con-repo-ausente', soloEnA);
    const items = await cloned(puente, { agents: [first] });
    expect(items['agent:con-repo-ausente']?.status).toBe('created');
    expect(items['agent:con-repo-ausente']?.pending.join(' ')).toMatch(
      /«solo-en-a».*repo principal/,
    );
    expect((await agentIn(ctx.otherProjectId, 'con-repo-ausente')).repoId).toBeNull();

    // Mismo nombre, pero en el destino es de referencia: no sirve para trabajar.
    await addRepo(ctx.otherProjectId, {
      name: 'solo-en-a',
      kind: 'reference',
      repoUrl: 'https://example.com/otra-cosa.git',
    });
    const second = await agentWithRepo('con-repo-de-referencia', soloEnA);
    const again = await cloned(puente, { agents: [second] });
    expect(again['agent:con-repo-de-referencia']?.pending.join(' ')).toMatch(/«solo-en-a»/);
    expect((await agentIn(ctx.otherProjectId, 'con-repo-de-referencia')).repoId).toBeNull();
  });

  it('un flujo que cita un repo que falta en el destino falla y lo dice; con el repo, se copia', async () => {
    await addRepo(ctx.projectId, { name: 'tercer-repo', repoUrl: 'https://example.com/3.git' });
    const saved = await ok<{ flow: { id: string } }>(ana, 'POST', `${apiA}/flows`, {
      name: 'con-repo',
      definition: {
        steps: [
          { key: 'trabajar', type: 'agent', config: { agent: 'trabajador', repo: 'tercer-repo' } },
        ],
      },
    });

    const failed = await cloned(puente, { flows: [saved.flow.id] });
    expect(failed['flow:con-repo']?.status).toBe('failed');
    expect(failed['flow:con-repo']?.message).toMatch(/tercer-repo/);

    await addRepo(ctx.otherProjectId, {
      name: 'tercer-repo',
      repoUrl: 'https://example.com/3b.git',
    });
    const copied = await cloned(puente, { flows: [saved.flow.id] });
    expect(copied['flow:con-repo']).toMatchObject({ status: 'created', version: 1 });
  });
});

describe('aislamiento después de clonar', () => {
  it('cada admin sigue viendo solo lo suyo y no cruza ids, aunque los nombres ya coincidan', async () => {
    const targetWorker = await agentIn(ctx.otherProjectId, 'trabajador');
    // Beto no abre lo de A ni con el id del agente original.
    expect((await beto.request({ method: 'GET', url: `${apiA}/agents` })).statusCode).toBe(404);
    expect(
      (await beto.request({ method: 'GET', url: `${apiB}/agents/${src.worker}` })).statusCode,
    ).toBe(404);
    // Ana no abre lo de B, ni el clon por su id desde su proyecto.
    expect((await ana.request({ method: 'GET', url: `${apiB}/agents` })).statusCode).toBe(404);
    expect(
      (await ana.request({ method: 'GET', url: `${apiA}/agents/${targetWorker.id}` })).statusCode,
    ).toBe(404);
    // Un cambio en el clon no toca al original, y al revés.
    await ok(
      beto,
      'PATCH',
      `${apiB}/agents/${targetWorker.id}`,
      { description: 'cambiado en B' },
      200,
    );
    expect((await agentIn(ctx.projectId, 'trabajador')).description).toBe('El que trabaja');
    // Puente, lector de A, sigue sin poder escribir en A.
    const write = await puente.request({
      method: 'PATCH',
      url: `${apiA}/agents/${src.worker}`,
      payload: { description: 'no debería' },
    });
    expect(write.statusCode).toBe(403);
  });

  it('un superadmin clona entre dos proyectos sin ser miembro de ninguno', async () => {
    const created = await ok<{ project: { id: string } }>(root, 'POST', '/api/projects', {
      name: 'tercero',
      repoUrl: 'https://example.com/tercero.git',
    });
    const response = await clone(
      root,
      { skills: [src.skillSuelta] },
      ctx.apiOf(created.project.id),
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(cloneProjectResponseSchema.parse(response.json()).items).toMatchObject([
      { kind: 'skill', name: 'suelta', status: 'created', version: 1 },
    ]);
  });

  it('ninguna respuesta ni entrada de auditoría de estas pruebas lleva el valor de un secreto', async () => {
    expect(responses.length).toBeGreaterThan(40);
    const all = responses.join('\n');
    const audit = JSON.stringify(await ctx.database.db.select().from(auditLog));
    for (const value of Object.values(SECRET_VALUES)) {
      // El único lugar donde un valor viaja es el trabajo que recibe el runner autenticado.
      const outsideRunner = all.split('\n').filter((line) => !line.includes('"job"'));
      expect(outsideRunner.join('\n')).not.toContain(value);
      expect(audit).not.toContain(value);
    }
    expect(all).not.toMatch(/encryptedValue/i);
  });
});
