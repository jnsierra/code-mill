import {
  FLOW_ANALYST_AGENT_NAME,
  FLOW_TEST_GUIDE_AGENT_NAME,
  PROJECT_API_PREFIX,
  SKILL_IMPROVER_AGENT_NAME,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeSkillArchive } from './skills/archive.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

/*
 * Aislamiento entre proyectos, recurso por recurso. Los proyectos A y B se llenan con lo mismo
 * y con los mismos nombres (un agente, una skill, un secreto, un flujo, una ejecución, una
 * corrida, una mejora de skill): nada de uno se ve, se nombra ni se toca desde el otro.
 *
 * El 404 que da el punto de control a quien no es miembro se prueba en `access.test.ts`. Aquí
 * quien llama SÍ es miembro del proyecto de la ruta (B) y lo que no es suyo es el id (de A): eso
 * lo resuelve cada ruta con `inProject`.
 */

const { agents, auditLog, runArtifacts, runs, secrets, skillImprovements, skillVersions } = schema;

const P = PROJECT_API_PREFIX;
const MISSING = '00000000-0000-4000-8000-000000000000';

interface Seeded {
  api: string;
  projectId: string;
  admin: LoggedIn;
  operador: LoggedIn;
  lector: LoggedIn;
  secretId: string;
  skillId: string;
  agentId: string;
  flowId: string;
  faceAgentId: string;
  runId: string;
  artifactId: string;
  flowRunId: string;
  improvementId: string;
  /** Filas del canal de Slack asociado y del usuario de Slack permitido. */
  slackChannelRowId: string;
  slackUserRowId: string;
}

let ctx: TestContext;
let root: LoggedIn;
let a: Seeded;
let b: Seeded;
let fetchCalls = 0;

const SKILL_MD = '---\nname: compartida\ndescription: La misma skill en los dos\n---\nCuerpo.\n';
const agentPayload = (extra: Record<string, unknown> = {}) => ({
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: 'Eres un agente de prueba.',
  maxDurationSeconds: 600,
  maxTurns: 20,
  ...extra,
});
const flowDefinition = (agent = 'trabajador') => ({
  steps: [{ key: 'paso', type: 'agent', config: { agent } }],
});

async function ok<T>(
  session: LoggedIn,
  method: 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload: unknown,
  status = 201,
): Promise<T> {
  const response = await session.request({ method, url, payload: payload as object });
  expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
  return response.json<T>();
}

/** Lo mismo, con los mismos nombres, en cada proyecto. */
async function seed(projectId: string): Promise<Seeded> {
  const api = ctx.apiOf(projectId);
  const admin = await ctx.loginAs('admin', { projectId });
  const operador = await ctx.loginAs('operador', { projectId });
  const lector = await ctx.loginAs('lector', { projectId });

  const { secret } = await ok<{ secret: { id: string } }>(admin, 'POST', `${api}/secrets`, {
    name: 'TOKEN_COMPARTIDO',
    value: `valor-secreto-del-proyecto-${projectId}`,
  });
  const { skill } = await ok<{ skill: { id: string } }>(admin, 'POST', `${api}/skills`, {
    skillMd: SKILL_MD,
    files: [],
  });
  const worker = await ok<{ agentId: string }>(admin, 'POST', `${api}/agents`, {
    name: 'trabajador',
    ...agentPayload({ skills: [{ skillId: skill.id, version: null }] }),
  });
  const { flow } = await ok<{ flow: { id: string } }>(admin, 'POST', `${api}/flows`, {
    name: 'flujo-compartido',
    definition: flowDefinition(),
  });
  const face = await ok<{ agentId: string }>(admin, 'POST', `${api}/agents`, {
    name: 'de-cara',
    ...agentPayload(),
  });
  await ok(admin, 'PATCH', `${api}/agents/${face.agentId}`, { flowId: flow.id }, 200);

  const launched = await ok<{ run: { id: string } }>(operador, 'POST', `${api}/runs`, {
    agentId: worker.agentId,
    instruction: `pedido del proyecto ${projectId}`,
  });
  const second = await ok<{ run: { id: string } }>(operador, 'POST', `${api}/runs`, {
    agentId: worker.agentId,
    instruction: 'otra',
  });
  const flowRun = await ok<{ flowRun: { id: string } }>(operador, 'POST', `${api}/flow-runs`, {
    agentId: face.agentId,
    instruction: 'pedido del flujo',
  });

  // Un canal pertenece a un solo proyecto; el mismo usuario de Slack puede estar en los dos.
  await ok(admin, 'POST', `${api}/slack-channels`, {
    slackChannelId: `C0AISLADO${projectId === ctx.projectId ? 'A' : 'B'}`,
  });
  const slackDetail = await ok<{
    slackChannels: { id: string }[];
    slackUsers: { id: string }[];
  }>(admin, 'POST', `${api}/slack-users`, { slackUserId: 'U0COMPARTIDA' });

  const { db } = ctx.database;
  const [artifact] = await db
    .insert(runArtifacts)
    .values({ runId: launched.run.id, name: 'informe.txt', sizeBytes: 5, storageKey: 'no/existe' })
    .returning({ id: runArtifacts.id });
  const [version] = await db
    .select({ id: skillVersions.id })
    .from(skillVersions)
    .where(eq(skillVersions.skillId, skill.id));
  const [improvement] = await db
    .insert(skillImprovements)
    .values({
      runId: launched.run.id,
      improvementRunId: second.run.id,
      skillId: skill.id,
      baseSkillVersionId: version?.id ?? '',
      feedback: 'no hizo lo que debía',
    })
    .returning({ id: skillImprovements.id });

  return {
    api,
    projectId,
    admin,
    operador,
    lector,
    secretId: secret.id,
    skillId: skill.id,
    agentId: worker.agentId,
    flowId: flow.id,
    faceAgentId: face.agentId,
    runId: launched.run.id,
    artifactId: artifact?.id ?? '',
    flowRunId: flowRun.flowRun.id,
    improvementId: improvement?.id ?? '',
    slackChannelRowId: slackDetail.slackChannels[0]?.id ?? '',
    slackUserRowId: slackDetail.slackUsers[0]?.id ?? '',
  };
}

beforeAll(async () => {
  ctx = await createTestContext({
    fetch: () => {
      fetchCalls += 1;
      return Promise.reject(new Error('estas pruebas no deben salir a la red'));
    },
  });
  root = await ctx.loginAs('superadmin');
  a = await seed(ctx.projectId);
  b = await seed(ctx.otherProjectId);
});

afterAll(async () => {
  await ctx.destroy();
});

/** Las rutas de proyecto que llevan el id de un recurso, con ese id puesto. */
function resourceRoutes(owner: Seeded) {
  const idOf: Record<string, string> = {
    agents: owner.agentId,
    skills: owner.skillId,
    flows: owner.flowId,
    secrets: owner.secretId,
    runs: owner.runId,
    'flow-runs': owner.flowRunId,
    'skill-improvements': owner.improvementId,
    'slack-channels': owner.slackChannelRowId,
    'slack-users': owner.slackUserRowId,
  };
  return ctx.app.accessRules
    .filter((rule) => rule.method !== 'HEAD' && rule.url.startsWith(`${P}/`))
    .filter((rule) => rule.url.includes('/:id'))
    .map((rule) => {
      const suffix = rule.url.slice(P.length);
      const resource = suffix.split('/')[1] ?? '';
      const id = idOf[resource];
      if (id === undefined) throw new Error(`ruta sin recurso conocido: ${rule.url}`);
      return {
        method: rule.method,
        access: rule.access,
        route: `${rule.method} ${suffix}`,
        path: suffix
          .replace(':id', id)
          .replace(':version', '1')
          .replace(':key', 'paso')
          .replace(':guideId', MISSING)
          .replace(':stepId', 'paso')
          .replace(':artifactId', owner.artifactId),
      };
    });
}

/** Cuerpo válido de cada ruta que modifica un recurso: así la petición llega hasta buscarlo. */
function payloadFor(route: string, owner: Seeded): object | undefined {
  const payloads: Record<string, object | null> = {
    'POST /agents/:id/versions': agentPayload({ rolePrompt: 'Otro rol.' }),
    'POST /agents/:id/restore': { version: 1 },
    'PATCH /agents/:id': { description: 'cambiada desde otro proyecto' },
    'POST /skills/:id/versions': { skillMd: `${SKILL_MD}Más.\n`, files: [] },
    'POST /skills/:id/restore': { version: 1 },
    'DELETE /skills/:id': null,
    'POST /flows/:id/versions': {
      definition: { steps: [{ key: 'otro', type: 'agent', config: { agent: 'trabajador' } }] },
    },
    'POST /flows/:id/restore': { version: 1 },
    'PATCH /flows/:id': { description: 'cambiada desde otro proyecto' },
    'PUT /secrets/:id/value': { value: 'valor-puesto-desde-otro-proyecto' },
    'DELETE /secrets/:id': null,
    'POST /runs/:id/relaunch': null,
    'POST /runs/:id/cancel': null,
    'POST /runs/:id/skill-improvements': { skillId: owner.skillId, feedback: 'mal' },
    'POST /skill-improvements/:id/apply': { expectedCurrentVersion: 1 },
    'POST /skill-improvements/:id/reject': null,
    'POST /flow-runs/:id/cancel': null,
    'POST /flow-runs/:id/feedback': { expected: 'una cosa', delivered: 'otra' },
    'POST /flow-runs/:id/test-guide': null,
    'PUT /flow-runs/:id/test-guide/:guideId/steps/:stepId': { resultado: 'paso' },
    'DELETE /slack-channels/:id': null,
    'DELETE /slack-users/:id': null,
  };
  if (!Object.hasOwn(payloads, route)) {
    throw new Error(`falta el cuerpo de ${route} en la prueba de aislamiento`);
  }
  return payloads[route] ?? undefined;
}

/** Todo lo que se puede leer de un proyecto, para comprobar que no cambió. */
async function snapshot(owner: Seeded): Promise<string> {
  const urls = [
    '/agents',
    `/agents/${owner.agentId}`,
    '/skills',
    `/skills/${owner.skillId}`,
    '/flows',
    `/flows/${owner.flowId}`,
    '/secrets',
    '/runs',
    `/runs/${owner.runId}`,
    '/flow-runs',
    `/flow-runs/${owner.flowRunId}`,
    `/skill-improvements/${owner.improvementId}`,
    '/members',
    '/audit',
  ];
  const bodies = [];
  for (const url of urls) {
    const response = await owner.admin.request({ method: 'GET', url: `${owner.api}${url}` });
    expect(response.statusCode, url).toBe(200);
    bodies.push(response.body);
  }
  // Los canales y usuarios de Slack se leen con el detalle del proyecto, que es una ruta global.
  const detail = await owner.admin.request({
    method: 'GET',
    url: `/api/projects/${owner.projectId}`,
  });
  expect(detail.statusCode).toBe(200);
  bodies.push(detail.body);
  return bodies.join('\n');
}

describe('un id de otro proyecto no existe', () => {
  it('cada ruta con un id de A, llamada en B por su admin, responde 404 y no toca nada', async () => {
    const before = await snapshot(a);
    const routes = resourceRoutes(a);
    expect(routes.length).toBeGreaterThan(30);

    for (const { method, route, path } of routes) {
      const payload = method === 'GET' ? undefined : payloadFor(route, a);
      const response = await b.admin.request({
        method: method,
        url: `${b.api}${path}`,
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.statusCode, `${route}: ${response.body}`).toBe(404);
      expect(response.json(), route).toMatchObject({ code: 'not_found' });
      // Ni el nombre ni el valor de nada de A viajan en el error.
      expect(response.body, route).not.toMatch(/trabajador|compartid|TOKEN|valor-secreto/);
    }

    expect(await snapshot(a)).toBe(before);
    // El secreto de A conserva su valor: la rotación desde B no llegó.
    const [secret] = await ctx.database.db.select().from(secrets).where(eq(secrets.id, a.secretId));
    expect(secret?.hint).toBe(a.projectId.slice(-4));
  });

  it('responde lo mismo que con un id que no existe', async () => {
    for (const path of ['agents', 'skills', 'flows', 'runs', 'flow-runs', 'skill-improvements']) {
      const foreign = await b.lector.request({
        method: 'GET',
        url: `${b.api}/${path}/${resourceId(a, path)}`,
      });
      const missing = await b.lector.request({ method: 'GET', url: `${b.api}/${path}/${MISSING}` });
      expect(foreign.statusCode, path).toBe(404);
      expect(foreign.body, path).toBe(missing.body);
    }
  });

  it('con esas mismas rutas y sus propios ids, cada proyecto sí lee lo suyo', async () => {
    // Control: el 404 de arriba es por el proyecto, no porque las rutas estén mal armadas.
    for (const owner of [a, b]) {
      const reads = resourceRoutes(owner).filter(
        (item) =>
          item.method === 'GET' &&
          // El flujo SSE de una ejecución en cola no termina y el artefacto no tiene archivo.
          !item.route.endsWith('/stream') &&
          !item.route.includes('/artifacts/'),
      );
      expect(reads.length).toBeGreaterThan(12);
      for (const { route, path, access } of reads) {
        const session = access === 'admin' ? owner.admin : owner.lector;
        const response = await session.request({ method: 'GET', url: `${owner.api}${path}` });
        expect(response.statusCode, `${route}: ${response.body}`).toBe(200);
      }
    }
  });

  it('el artefacto y el flujo en vivo de una ejecución de A no se abren desde B', async () => {
    for (const path of [`/runs/${a.runId}/artifacts/${a.artifactId}`, `/runs/${a.runId}/stream`]) {
      const response = await b.admin.request({ method: 'GET', url: `${b.api}${path}` });
      expect(response.statusCode, path).toBe(404);
      expect(response.json()).toEqual({ error: 'La ejecución no existe', code: 'not_found' });
    }
    // Ni con la ejecución propia y el artefacto ajeno.
    const mixed = await b.admin.request({
      method: 'GET',
      url: `${b.api}/runs/${b.runId}/artifacts/${a.artifactId}`,
    });
    expect(mixed.statusCode).toBe(404);
  });
});

function resourceId(owner: Seeded, path: string): string {
  const ids: Record<string, string> = {
    agents: owner.agentId,
    skills: owner.skillId,
    flows: owner.flowId,
    runs: owner.runId,
    'flow-runs': owner.flowRunId,
    'skill-improvements': owner.improvementId,
  };
  return ids[path] ?? '';
}

describe('las listas son del proyecto', () => {
  it('cada proyecto lista solo lo suyo, aunque los nombres se repitan', async () => {
    const lists: [string, string, (owner: Seeded) => string[]][] = [
      ['/agents', 'agents', (owner) => [owner.faceAgentId, owner.agentId]],
      ['/skills', 'skills', (owner) => [owner.skillId]],
      ['/flows', 'flows', (owner) => [owner.flowId]],
      ['/secrets', 'secrets', (owner) => [owner.secretId]],
      ['/flow-runs', 'flowRuns', (owner) => [owner.flowRunId]],
    ];
    for (const owner of [a, b]) {
      for (const [url, key, expected] of lists) {
        const response = await owner.admin.request({ method: 'GET', url: `${owner.api}${url}` });
        const ids = response.json<Record<string, { id: string }[]>>()[key]?.map((row) => row.id);
        expect(ids?.sort(), `${url} de ${owner.projectId}`).toEqual(expected(owner).sort());
      }
      const runList = await owner.lector.request({ method: 'GET', url: `${owner.api}/runs` });
      const listed = runList.json<{ runs: { id: string; projectId: string }[] }>().runs;
      expect(listed.length).toBeGreaterThan(1);
      expect(listed.every((run) => run.projectId === owner.projectId)).toBe(true);
    }
  });

  it('el tablero cuenta solo las ejecuciones del proyecto', async () => {
    const { db } = ctx.database;
    const total = (await db.select({ id: runs.id }).from(runs)).length;
    for (const owner of [a, b]) {
      const own = (
        await db.select({ id: runs.id }).from(runs).where(eq(runs.projectId, owner.projectId))
      ).map((run) => run.id);
      const response = await owner.lector.request({
        method: 'GET',
        url: `${owner.api}/dashboard`,
      });
      expect(response.statusCode).toBe(200);
      const board = response.json<{
        queued: { id: string }[];
        active: { id: string }[];
        queuedCount: number;
        today: { runs: number };
      }>();
      expect(own.length).toBeLessThan(total);
      expect(board.today.runs).toBe(own.length);
      expect(board.queuedCount).toBeLessThanOrEqual(own.length);
      for (const run of [...board.queued, ...board.active]) expect(own).toContain(run.id);
    }
  });

  it('el mismo nombre de agente, skill, secreto y flujo vive en los dos proyectos', async () => {
    // `seed` ya los creó con los mismos nombres en A y en B; un tercero en el mismo proyecto no.
    const again = await b.admin.request({
      method: 'POST',
      url: `${b.api}/agents`,
      payload: { name: 'trabajador', ...agentPayload() },
    });
    expect(again.statusCode).toBe(409);
    const secret = await b.admin.request({
      method: 'POST',
      url: `${b.api}/secrets`,
      payload: { name: 'TOKEN_COMPARTIDO', value: 'otro-valor-cualquiera' },
    });
    expect(secret.statusCode).toBe(409);
    const flow = await b.admin.request({
      method: 'POST',
      url: `${b.api}/flows`,
      payload: { name: 'flujo-compartido', definition: flowDefinition() },
    });
    expect(flow.statusCode).toBe(409);
    const skill = await b.admin.request({
      method: 'POST',
      url: `${b.api}/skills`,
      payload: { skillMd: SKILL_MD, files: [] },
    });
    expect(skill.statusCode).toBe(409);
  });

  it('importar un zip con el nombre de una skill que existe en los dos agrega la versión a la del proyecto', async () => {
    // Importar es la única ruta que busca una skill por nombre para agregarle una versión.
    const { db } = ctx.database;
    const versionsOf = async (skillId: string) =>
      (await db.select().from(skillVersions).where(eq(skillVersions.skillId, skillId))).length;
    const before = { a: await versionsOf(a.skillId), b: await versionsOf(b.skillId) };

    const zip = writeSkillArchive('compartida', {
      skillMd: `${SKILL_MD}Importada solo en B.\n`,
      files: [],
    });
    const imported = await b.admin.request({
      method: 'POST',
      url: `${b.api}/skills/import`,
      payload: zip,
      headers: { 'content-type': 'application/zip' },
    });
    expect(imported.statusCode, imported.body).toBe(201);
    expect(
      imported.json<{ created: boolean; skill: { id: string; projectId: string } }>(),
    ).toMatchObject({ created: false, skill: { id: b.skillId, projectId: b.projectId } });
    expect(await versionsOf(b.skillId)).toBe(before.b + 1);
    expect(await versionsOf(a.skillId)).toBe(before.a);

    // Y con un nombre que solo existe en A, en B nace una skill nueva: la de A no se toca.
    await ok(a.admin, 'POST', `${a.api}/skills`, {
      skillMd: '---\nname: solo-de-a\ndescription: Vive en A\n---\nCuerpo.\n',
      files: [],
    });
    const fresh = await b.admin.request({
      method: 'POST',
      url: `${b.api}/skills/import`,
      payload: writeSkillArchive('solo-de-a', {
        skillMd: '---\nname: solo-de-a\ndescription: Ahora también en B\n---\nOtro cuerpo.\n',
        files: [],
      }),
      headers: { 'content-type': 'application/zip' },
    });
    expect(fresh.statusCode, fresh.body).toBe(201);
    expect(fresh.json<{ created: boolean; skill: { projectId: string } }>()).toMatchObject({
      created: true,
      skill: { projectId: b.projectId },
    });
    const inA = await a.lector.request({ method: 'GET', url: `${a.api}/skills` });
    const fromA = inA
      .json<{ skills: { name: string; description: string; latestVersion: number }[] }>()
      .skills.find((skill) => skill.name === 'solo-de-a');
    expect(fromA).toMatchObject({ description: 'Vive en A', latestVersion: 1 });
  });
});

describe('un id de otro proyecto en el cuerpo tampoco existe', () => {
  const newAgent = (extra: Record<string, unknown>) =>
    b.admin.request({
      method: 'POST',
      url: `${b.api}/agents`,
      payload: {
        name: `cruzado-${Math.random().toString(36).slice(2, 8)}`,
        ...agentPayload(extra),
      },
    });

  it('un agente no se guarda con una skill de otro proyecto', async () => {
    const foreign = await newAgent({ skills: [{ skillId: a.skillId, version: null }] });
    const missing = await newAgent({ skills: [{ skillId: MISSING, version: null }] });
    expect(foreign.statusCode, foreign.body).toBe(400);
    expect(foreign.json<{ error: string }>().error).toBe(missing.json<{ error: string }>().error);

    const version = await b.admin.request({
      method: 'POST',
      url: `${b.api}/agents/${b.agentId}/versions`,
      payload: agentPayload({ skills: [{ skillId: a.skillId, version: null }] }),
    });
    expect(version.statusCode, version.body).toBe(400);
  });

  it('ni con un secreto de otro proyecto en un MCP o en una API externa', async () => {
    // Es lo que impide que el valor de un secreto de A llegue al sandbox de una ejecución de B.
    const mcp = (secretId: string) =>
      newAgent({
        mcpServers: [
          {
            name: 'figma',
            type: 'http',
            url: 'https://mcp.example.com/mcp',
            headers: [{ name: 'Authorization', secretId, prefix: 'Bearer ' }],
          },
        ],
      });
    const api = (secretId: string) =>
      newAgent({
        skills: [{ skillId: b.skillId, version: null }],
        externalApis: [
          {
            name: 'figma',
            host: 'api.example.com',
            header: 'X-Token',
            secretId,
            env: 'FIGMA_TOKEN',
            skillId: b.skillId,
          },
        ],
      });
    for (const build of [mcp, api]) {
      const foreign = await build(a.secretId);
      const missing = await build(MISSING);
      expect(foreign.statusCode, foreign.body).toBe(400);
      expect(foreign.json<{ error: string }>().error).toBe(missing.json<{ error: string }>().error);
      // Con el propio sí.
      expect((await build(b.secretId)).statusCode).toBe(201);
    }
  });

  it('ni se conecta a Slack con un secreto de otro proyecto, ni se le asigna un flujo ajeno', async () => {
    const patch = (payload: object) =>
      b.admin.request({ method: 'PATCH', url: `${b.api}/agents/${b.agentId}`, payload });

    for (const [foreign, missing] of [
      [{ slackBotTokenSecretId: a.secretId }, { slackBotTokenSecretId: MISSING }],
      [{ flowId: a.flowId }, { flowId: MISSING }],
    ]) {
      const first = await patch(foreign ?? {});
      const second = await patch(missing ?? {});
      expect(first.statusCode, first.body).toBe(400);
      expect(first.body).toBe(second.body);
    }
    const [row] = await ctx.database.db.select().from(agents).where(eq(agents.id, b.agentId));
    expect(row).toMatchObject({ slackBotTokenSecretId: null, flowId: null });
  });

  it('no se lanza una ejecución ni un flujo con un agente de otro proyecto', async () => {
    const before = (await ctx.database.db.select({ id: runs.id }).from(runs)).length;
    for (const [url, agentId] of [
      ['/runs', a.agentId],
      ['/flow-runs', a.faceAgentId],
    ] as const) {
      const foreign = await b.operador.request({
        method: 'POST',
        url: `${b.api}${url}`,
        payload: { agentId, instruction: 'x' },
      });
      const missing = await b.operador.request({
        method: 'POST',
        url: `${b.api}${url}`,
        payload: { agentId: MISSING, instruction: 'x' },
      });
      expect(foreign.statusCode, foreign.body).toBe(400);
      expect(foreign.body).toBe(missing.body);
    }
    expect((await ctx.database.db.select({ id: runs.id }).from(runs)).length).toBe(before);
  });

  it('no se clona desde un proyecto del que no se es miembro, ni con ids que no son del origen', async () => {
    const before = await snapshot(b);
    const clone = (session: LoggedIn, payload: object) =>
      session.request({ method: 'POST', url: `${b.api}/clone`, payload });
    // El admin de B no es miembro de A: el origen no existe para él, igual que uno inventado.
    const foreign = await clone(b.admin, { sourceProjectId: a.projectId, agents: [a.agentId] });
    const missing = await clone(b.admin, { sourceProjectId: MISSING, agents: [a.agentId] });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(missing.body);
    expect(foreign.body).not.toMatch(/trabajador|compartid|proyecto-de-pruebas/);

    // Con acceso a los dos (superadmin), un id del destino o de ninguna parte no es del origen.
    for (const payload of [
      { agents: [b.agentId] },
      { skills: [b.skillId] },
      { flows: [b.flowId] },
      { agents: [MISSING] },
      // Un secreto no es clonable: su id no es de ninguna de las tres clases.
      { agents: [a.secretId] },
      { skills: [a.secretId] },
    ]) {
      const response = await clone(root, { sourceProjectId: a.projectId, ...payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(await snapshot(b)).toBe(before);
  });

  it('agregar un miembro por correo es del proyecto de la ruta: el admin de otro no entra así', async () => {
    const add = (session: LoggedIn, api: string, email: string) =>
      session.request({
        method: 'POST',
        url: `${api}/members`,
        payload: { email, role: 'admin' },
      });
    // El admin de B no puede agregarse a A (ni a nadie): A no existe para él.
    expect((await add(b.admin, a.api, b.admin.user.email)).statusCode).toBe(404);
    // Agregar en B a alguien de A le da B, no cambia nada de A.
    const membersOfA = await a.admin.request({ method: 'GET', url: `${a.api}/members` });
    const added = await add(b.admin, b.api, a.lector.user.email);
    expect(added.statusCode, added.body).toBe(201);
    expect((await a.admin.request({ method: 'GET', url: `${a.api}/members` })).body).toBe(
      membersOfA.body,
    );
    const removed = await b.admin.request({
      method: 'DELETE',
      url: `${b.api}/members/${a.lector.user.id}`,
    });
    expect(removed.statusCode).toBe(204);
  });

  it('la prueba de conexión MCP no lee un secreto de otro proyecto', async () => {
    fetchCalls = 0;
    const check = (secretId: string) =>
      b.admin.request({
        method: 'POST',
        url: `${b.api}/mcp/check`,
        payload: {
          url: 'https://mcp.atlassian.com/v1/mcp',
          headers: [{ name: 'Authorization', secretId, prefix: 'Basic ' }],
        },
      });
    const foreign = await check(a.secretId);
    const missing = await check(MISSING);
    expect(foreign.statusCode, foreign.body).toBe(400);
    expect(foreign.body).toBe(missing.body);
    expect(fetchCalls).toBe(0);
    // Con el propio se llega a salir a la red (aquí, cortada).
    await check(b.secretId);
    expect(fetchCalls).toBeGreaterThan(0);
  });

  it('un flujo no cita agentes de otro proyecto, aunque existan con ese nombre', async () => {
    await ok(a.admin, 'POST', `${a.api}/agents`, { name: 'solo-en-a', ...agentPayload() });

    const inB = await b.admin.request({
      method: 'POST',
      url: `${b.api}/flows`,
      payload: { name: 'cita-a-otro', definition: flowDefinition('solo-en-a') },
    });
    expect(inB.statusCode, inB.body).toBe(400);
    const inA = await a.admin.request({
      method: 'POST',
      url: `${a.api}/flows`,
      payload: { name: 'cita-al-suyo', definition: flowDefinition('solo-en-a') },
    });
    expect(inA.statusCode, inA.body).toBe(201);

    // La vista previa de un borrador tampoco lo encuentra desde B.
    const preview = (owner: Seeded) =>
      owner.admin.request({
        method: 'POST',
        url: `${owner.api}/flows/preview`,
        payload: { definition: flowDefinition('solo-en-a'), step: 'paso' },
      });
    expect((await preview(b)).statusCode).toBe(409);
    expect((await preview(a)).statusCode).toBe(200);
  });

  it('el mejorador, el analista y la guía se buscan en el proyecto: los de A no trabajan para B', async () => {
    for (const name of [
      SKILL_IMPROVER_AGENT_NAME,
      FLOW_ANALYST_AGENT_NAME,
      FLOW_TEST_GUIDE_AGENT_NAME,
    ]) {
      await ok(a.admin, 'POST', `${a.api}/agents`, { name, ...agentPayload() });
    }
    // Las dos corridas tienen que haber terminado para poder analizarlas.
    for (const owner of [a, b]) {
      await ok(owner.operador, 'POST', `${owner.api}/runs/${owner.runId}/cancel`, undefined, 200);
      await ctx.database.db
        .update(schema.flowRuns)
        .set({ status: 'cancelled', finishedAt: new Date() })
        .where(eq(schema.flowRuns.id, owner.flowRunId));
    }
    const improve = (owner: Seeded) =>
      owner.operador.request({
        method: 'POST',
        url: `${owner.api}/runs/${owner.runId}/skill-improvements`,
        payload: { skillId: owner.skillId, feedback: 'mal' },
      });
    const analyze = (owner: Seeded) =>
      owner.operador.request({
        method: 'POST',
        url: `${owner.api}/flow-runs/${owner.flowRunId}/feedback`,
        payload: { expected: 'una cosa', delivered: 'otra' },
      });

    const guide = (owner: Seeded) =>
      owner.operador.request({
        method: 'POST',
        url: `${owner.api}/flow-runs/${owner.flowRunId}/test-guide`,
      });

    for (const launch of [improve, analyze, guide]) {
      const inB = await launch(b);
      expect(inB.statusCode, inB.body).toBe(409);
      expect(inB.json<{ error: string }>().error).toMatch(/en este proyecto/);
      const inA = await launch(a);
      expect(inA.statusCode, inA.body).toBe(201);
    }
    // Lo que se lanzó quedó en A, con el agente de A.
    const launched = await ctx.database.db
      .select({ projectId: runs.projectId, agentProject: agents.projectId, name: agents.name })
      .from(runs)
      .innerJoin(agents, eq(agents.id, runs.agentId))
      .where(eq(runs.origin, 'panel'));
    const special = launched.filter((run) =>
      [SKILL_IMPROVER_AGENT_NAME, FLOW_ANALYST_AGENT_NAME, FLOW_TEST_GUIDE_AGENT_NAME].includes(
        run.name,
      ),
    );
    expect(special).toHaveLength(3);
    for (const run of special) {
      expect(run.projectId).toBe(a.projectId);
      expect(run.agentProject).toBe(a.projectId);
    }
  });
});

describe('roles dentro del proyecto', () => {
  it('un lector no escribe: toda ruta que modifica datos le responde 403', async () => {
    const mutations = ctx.app.accessRules.filter(
      (rule) => rule.url.startsWith(`${P}/`) && !['GET', 'HEAD'].includes(rule.method),
    );
    expect(mutations.length).toBeGreaterThan(25);
    const before = await snapshot(a);
    for (const rule of mutations) {
      const url = rule.url
        .replace(':projectId', a.projectId)
        .replace(':userId', a.lector.user.id)
        .replace(/:[A-Za-z]+/g, a.agentId);
      const response = await a.lector.request({
        method: rule.method,
        url,
        ...(rule.method === 'DELETE' ? {} : { payload: {} }),
      });
      expect(response.statusCode, `${rule.method} ${rule.url}`).toBe(403);
      expect(response.json()).toMatchObject({ code: 'forbidden' });
    }
    expect(await snapshot(a)).toBe(before);
  });

  it('un operador lanza y cancela, pero no administra', async () => {
    const adminOnly = ctx.app.accessRules.filter(
      (rule) => rule.url.startsWith(`${P}/`) && rule.access === 'admin' && rule.method !== 'HEAD',
    );
    expect(adminOnly.length).toBeGreaterThan(20);
    for (const rule of adminOnly) {
      const url = rule.url.replace(':projectId', a.projectId).replace(/:[A-Za-z]+/g, a.agentId);
      const response = await a.operador.request({
        method: rule.method,
        url,
        ...(['GET', 'DELETE'].includes(rule.method) ? {} : { payload: {} }),
      });
      expect(response.statusCode, `${rule.method} ${rule.url}`).toBe(403);
    }
    const launched = await a.operador.request({
      method: 'POST',
      url: `${a.api}/runs`,
      payload: { agentId: a.agentId, instruction: 'la lanza un operador' },
    });
    expect(launched.statusCode).toBe(201);
  });

  it('un superadmin ve y cambia todo en los dos proyectos sin ser miembro', async () => {
    for (const owner of [a, b]) {
      for (const url of ['/agents', '/secrets', '/members', '/audit', `/runs/${owner.runId}`]) {
        const response = await root.request({ method: 'GET', url: `${owner.api}${url}` });
        expect(response.statusCode, url).toBe(200);
      }
      const changed = await root.request({
        method: 'PATCH',
        url: `${owner.api}/agents/${owner.faceAgentId}`,
        payload: { description: 'la cambió un superadmin' },
      });
      expect(changed.statusCode).toBe(200);
    }
    // Y sigue sin poder cruzar ids: el aislamiento es del proyecto, no del rol.
    const crossed = await root.request({ method: 'GET', url: `${b.api}/agents/${a.agentId}` });
    expect(crossed.statusCode).toBe(404);
  });
});

describe('auditoría por proyecto', () => {
  it('cada entrada lleva el proyecto, y la lista de un proyecto no trae las de otro ni las globales', async () => {
    const { db } = ctx.database;
    const all = await db.select().from(auditLog);
    const byProject = (projectId: string | null) =>
      all.filter((entry) => entry.projectId === projectId);

    // Lo global (iniciar sesión, usuarios) no tiene proyecto; todo lo demás, el suyo.
    expect(byProject(null).length).toBeGreaterThan(0);
    expect(
      byProject(null).every((entry) => /^(auth|user|runner|settings)\./.test(entry.action)),
    ).toBe(true);
    for (const owner of [a, b]) {
      expect(byProject(owner.projectId).length).toBeGreaterThan(5);
      const response = await owner.admin.request({
        method: 'GET',
        url: `${owner.api}/audit?limit=100`,
      });
      expect(response.statusCode).toBe(200);
      const { entries } = response.json<{
        entries: { id: number; projectId: string; action: string }[];
      }>();
      expect(entries.length).toBeGreaterThan(5);
      expect(entries.every((entry) => entry.projectId === owner.projectId)).toBe(true);
      // De la más nueva a la más vieja, y se pagina con `before`.
      const ids = entries.map((entry) => entry.id);
      expect(ids).toEqual([...ids].sort((left, right) => right - left));
      const older = await owner.admin.request({
        method: 'GET',
        url: `${owner.api}/audit?limit=2&before=${ids[2] ?? 0}`,
      });
      expect(older.json<{ entries: { id: number }[] }>().entries.map((entry) => entry.id)).toEqual(
        ids.slice(3, 5),
      );
      // Acciones de cada recurso del proyecto.
      const actions = new Set(entries.map((entry) => entry.action));
      for (const action of ['agent.create', 'skill.create', 'secret.create', 'flow.create']) {
        expect(actions, action).toContain(action);
      }
      expect(response.body).not.toMatch(/valor-secreto|password|argon2/);
    }
    // Lanzar una ejecución también queda con su proyecto.
    const created = all.filter((entry) => entry.action === 'run.create');
    expect(created.length).toBeGreaterThan(3);
    expect(created.every((entry) => entry.projectId !== null)).toBe(true);
  });

  it('solo el admin del proyecto la consulta', async () => {
    for (const session of [a.operador, a.lector]) {
      expect((await session.request({ method: 'GET', url: `${a.api}/audit` })).statusCode).toBe(
        403,
      );
    }
    expect((await b.admin.request({ method: 'GET', url: `${a.api}/audit` })).statusCode).toBe(404);
  });
});

describe('los repos de un proyecto', () => {
  it('el repo de A no existe por la ruta de B, ni para asignarlo a un agente de B', async () => {
    const repoOfA = await ctx.defaultRepoId(a.projectId);
    const before = await snapshot(a);
    // Por la ruta global de repos, con el proyecto B en la dirección (superadmin).
    const patched = await root.request({
      method: 'PATCH',
      url: `/api/projects/${b.projectId}/repos/${repoOfA}`,
      payload: { defaultBranch: 'otro', active: false },
    });
    const missing = await root.request({
      method: 'PATCH',
      url: `/api/projects/${b.projectId}/repos/00000000-0000-4000-8000-000000000000`,
      payload: { defaultBranch: 'otro', active: false },
    });
    expect(patched.statusCode).toBe(404);
    expect(patched.body).toBe(missing.body);

    // Como repo de un agente de B: igual que uno que no existe.
    const agents = (await b.admin.request({ method: 'GET', url: `${b.api}/agents` })).json<{
      agents: { id: string }[];
    }>().agents;
    const assigned = await b.admin.request({
      method: 'PATCH',
      url: `${b.api}/agents/${agents[0]?.id ?? ''}`,
      payload: { repoId: repoOfA },
    });
    expect(assigned.statusCode, assigned.body).toBe(400);
    expect(await snapshot(a)).toBe(before);

    // Y quien no es superadmin no cambia repos, ni siendo admin del proyecto.
    for (const session of [a.admin, a.operador, a.lector]) {
      const denied = await session.request({
        method: 'PATCH',
        url: `/api/projects/${a.projectId}/repos/${repoOfA}`,
        payload: { defaultBranch: 'otro' },
      });
      expect(denied.statusCode).toBe(403);
    }
    expect(await snapshot(a)).toBe(before);
  });
});
