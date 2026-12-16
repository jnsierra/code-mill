import {
  FLOW_TEST_GUIDE_AGENT_NAME,
  exampleTestGuide,
  flowRunResponseSchema,
  testGuideListResponseSchema,
  testGuideResponseSchema,
  type RunnerJob,
  type TestGuideView,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { advanceFlowRuns } from './flows/service.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { agents, auditLog, flowRunSteps, flowRuns, runArtifacts, runners, runs } = schema;

/*
 * La guía de pruebas de una corrida con un runner de mentira: las pruebas recorren un flujo por
 * el protocolo del runner, piden la guía y hacen de agente.
 */

const SECRET_VALUE = 'ATATT-valor-del-secreto-de-prueba';
const MCP_HOST = 'mcp.example.com';

let ctx: TestContext;
let admin: LoggedIn;
/** Superadmin: lo global (proyectos, runners, ajustes, usuarios). */
let root: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let projectId: string;
let faceAgentId: string;
let token: string;
let counter = 0;

const call = (path: string, payload: object = {}) =>
  ctx.app.inject({
    method: 'POST',
    url: `/api/runner/${path}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
const upload = (runId: string, name: string, content: string | Buffer) =>
  ctx.app.inject({
    method: 'POST',
    url: `/api/runner/runs/${runId}/artifacts/${name}`,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
    payload: Buffer.from(content),
  });
const download = (runId: string, artifactId: string) =>
  ctx.app.inject({
    method: 'GET',
    url: `/api/runner/runs/${runId}/input-files/${artifactId}`,
    headers: { authorization: `Bearer ${token}` },
  });
const claim = async () => (await call('claim')).json<{ job: RunnerJob | null }>().job;

async function advance() {
  const result = await advanceFlowRuns(ctx.database.db);
  expect(result.errors).toEqual([]);
}

const definition = {
  steps: [
    {
      key: 'clasificar',
      type: 'agent',
      config: {
        agent: 'clasificador',
        output: {
          type: 'object',
          properties: { tipo: { type: 'string', enum: ['bug', 'feature'] } },
          required: ['tipo'],
        },
      },
      next: ['decidir'],
    },
    {
      key: 'decidir',
      type: 'condition',
      config: {
        step: 'clasificar',
        field: 'tipo',
        branches: [{ values: ['bug'], next: ['arreglar'] }],
        otherwise: ['avisar'],
      },
    },
    {
      key: 'arreglar',
      type: 'agent',
      config: { agent: 'arreglador', repoAccess: 'write' },
      inputs: { outputs: [{ step: 'clasificar' }] },
      next: ['avisar'],
    },
    {
      key: 'avisar',
      type: 'delivery',
      config: { kind: 'text', text: 'Listo: {{clasificar.tipo}}' },
    },
  ],
};

/** Lanza el flujo y lo recorre entero. Con `push`, el paso que escribe sube su branch. */
async function finishedFlowRun(options: { push?: boolean } = {}): Promise<string> {
  const launched = await operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/flow-runs`,
    payload: {
      agentId: faceAgentId,
      projectId,
      instruction: 'El botón no responde',
      origin: 'panel',
    },
  });
  expect(launched.statusCode, launched.body).toBe(201);
  const { id, branchName } = flowRunResponseSchema.parse(launched.json()).flowRun;

  const first = await claim();
  if (first === null) throw new Error('no había paso en cola');
  await call(`runs/${first.runId}/started`);
  await call(`runs/${first.runId}/events`, {
    firstIndex: 0,
    events: [
      { type: 'tool_use', payload: { name: 'Bash', input: { command: 'cat mcp.json' } } },
      { type: 'tool_use', payload: { name: 'Read', input: { file_path: '/repo/README.md' } } },
      { type: 'tool_result', payload: { content: `Authorization: Bearer ${SECRET_VALUE}` } },
      { type: 'result', payload: { text: 'Es un bug.' } },
    ],
  });
  expect((await upload(first.runId, 'NOTAS.md', '# Notas del clasificador')).statusCode).toBe(201);
  expect((await upload(first.runId, 'demo.mp4', 'video')).statusCode).toBe(201);
  await call(`runs/${first.runId}/finish`, {
    status: 'succeeded',
    output: JSON.stringify({ tipo: 'bug' }),
  });
  await advance();

  const second = await claim();
  if (second === null) throw new Error('no había segundo paso en cola');
  await call(`runs/${second.runId}/started`);
  if (options.push === true) {
    await call(`runs/${second.runId}/events`, {
      firstIndex: 0,
      events: [
        {
          type: 'push',
          payload: {
            status: 'pushed',
            branch: branchName,
            from: null,
            to: 'f00dfeedf00dfeed',
            commitCount: 2,
            commits: [{ sha: 'f00dfeedf00dfeed', subject: 'Arregla el botón' }],
          },
        },
      ],
    });
  }
  await call(`runs/${second.runId}/finish`, { status: 'succeeded' });
  await advance();
  await advance();

  const [flowRun] = await ctx.database.db.select().from(flowRuns).where(eq(flowRuns.id, id));
  expect(flowRun?.status).toBe('succeeded');
  return id;
}

function ask(flowRunId: string, by: LoggedIn = operador) {
  return by.request({ method: 'POST', url: `${ctx.projectApi}/flow-runs/${flowRunId}/test-guide` });
}

const viewOf = (response: LightMyRequestResponse): TestGuideView =>
  testGuideResponseSchema.parse(response.json()).guide;

async function listOf(flowRunId: string): Promise<TestGuideView[]> {
  const response = await lector.request({
    method: 'GET',
    url: `${ctx.projectApi}/flow-runs/${flowRunId}/test-guide`,
  });
  expect(response.statusCode, response.body).toBe(200);
  return testGuideListResponseSchema.parse(response.json()).guides;
}

/** El agente reclama su ejecución y la termina, dejando (o no) la guía. */
async function finishGuideAgent(
  guide: string | null,
  status: 'succeeded' | 'failed' = 'succeeded',
): Promise<RunnerJob> {
  const job = await claim();
  if (job === null) throw new Error('no había guía en cola');
  await call(`runs/${job.runId}/started`);
  if (guide !== null) {
    expect((await upload(job.runId, 'guia.json', guide)).statusCode).toBe(201);
  }
  await call(`runs/${job.runId}/finish`, {
    status,
    ...(status === 'failed' ? { error: 'se cayó' } : {}),
  });
  return job;
}

const mark = (flowRunId: string, guideId: string, stepId: string, payload: object, by = operador) =>
  by.request({
    method: 'PUT',
    url: `${ctx.projectApi}/flow-runs/${flowRunId}/test-guide/${guideId}/steps/${stepId}`,
    payload,
  });

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
  root = await ctx.loginAs('superadmin');
  operador = await ctx.loginAs('operador');
  lector = await ctx.loginAs('lector');

  await ctx.setDefaultRepo(ctx.projectId, { repoUrl: 'https://github.com/example/demo.git' });
  const project = await root.request({
    method: 'PATCH',
    url: `/api/projects/${ctx.projectId}`,
    payload: {
      name: 'demo',
      allowedNetworkHosts: [MCP_HOST],
    },
  });
  expect(project.statusCode, project.body).toBe(200);
  projectId = project.json<{ project: { id: string } }>().project.id;

  const secret = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/secrets`,
    payload: { name: 'TOKEN_MCP', value: SECRET_VALUE },
  });
  expect(secret.statusCode, secret.body).toBe(201);
  const secretId = secret.json<{ secret: { id: string } }>().secret.id;

  const skill = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/skills`,
    payload: {
      skillMd:
        '---\nname: clasificar\ndescription: Clasifica pedidos\n---\nSkill en su versión uno.\n',
      files: [],
    },
  });
  expect(skill.statusCode, skill.body).toBe(201);
  const skillId = skill.json<{ skill: { id: string } }>().skill.id;

  const agent = (name: string, extra: object = {}) => ({
    name,
    engine: 'claude',
    model: 'sonnet',
    rolePrompt: `Eres ${name}, en tu rol uno.`,
    maxDurationSeconds: 900,
    maxTurns: 40,
    skills: [],
    ...extra,
  });
  const created = async (payload: object) => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload,
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ agentId: string }>().agentId;
  };
  await created(
    agent('clasificador', {
      skills: [{ skillId, version: null }],
      mcpServers: [
        {
          name: 'tablero',
          type: 'http',
          url: `https://${MCP_HOST}/mcp`,
          headers: [{ name: 'Authorization', secretId, prefix: 'Bearer ' }],
        },
      ],
    }),
  );
  await created(agent('arreglador'));
  await created(agent(FLOW_TEST_GUIDE_AGENT_NAME));
  faceAgentId = await created(agent('de-cara'));

  const flow = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/flows`,
    payload: { name: 'flujo-de-prueba', definition },
  });
  expect(flow.statusCode, flow.body).toBe(201);
  const assigned = await admin.request({
    method: 'PATCH',
    url: `${ctx.projectApi}/agents/${faceAgentId}`,
    payload: { flowId: flow.json<{ flow: { id: string } }>().flow.id },
  });
  expect(assigned.statusCode, assigned.body).toBe(200);
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  const { db } = ctx.database;
  await db.update(flowRunSteps).set({ runId: null });
  await db.delete(runs); // arrastra el feedback
  await db.delete(flowRuns);
  await db.delete(runners);
  await db.update(agents).set({ active: true }).where(eq(agents.name, FLOW_TEST_GUIDE_AGENT_NAME));
  const runner = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: `runner-${(counter += 1)}` },
  });
  token = runner.json<{ token: string }>().token;
  expect((await call('register', { driver: 'fake', capacity: 8 })).statusCode).toBe(200);
});

describe('pedir la guía', () => {
  it('lanza al agente con el pedido como dato y el material como archivos de entrada', async () => {
    const id = await finishedFlowRun({ push: true });
    const response = await ask(id);
    expect(response.statusCode, response.body).toBe(201);
    const view = viewOf(response);
    expect(view).toMatchObject({ flowRunId: id, guide: null, guideProblem: null, results: {} });

    const job = await claim();
    expect(job).not.toBeNull();
    expect(job?.runId).toBe(view.generationRunId);
    expect(job?.repoAccess).toBe('read');
    expect(job?.prompt).toContain('<pedido_original>');
    expect(job?.prompt).toContain('guia.json');
    // Solo el material de la guía: el índice y las entradas y salidas, nada de eventos ni roles.
    expect(job?.inputFiles.map((file) => file.name).sort()).toEqual([
      'ENTRADAS-Y-SALIDAS.md',
      'INDICE.md',
    ]);
    expect(job?.workBranch).toMatch(/^code-mill\//);
    for (const file of job?.inputFiles ?? []) {
      const downloaded = await download(job?.runId ?? '', file.artifactId);
      expect(downloaded.statusCode).toBe(200);
      // El valor de un secreto que un agente dejó en un evento no llega al material.
      expect(downloaded.body).not.toContain(SECRET_VALUE);
    }
  });

  it('sin push, el agente no recibe branch de trabajo', async () => {
    const id = await finishedFlowRun();
    expect((await ask(id)).statusCode).toBe(201);
    const job = await claim();
    expect(job?.workBranch ?? null).toBeNull();
  });

  it('lee la guía que dejó el agente y la valida cada vez', async () => {
    const id = await finishedFlowRun();
    const view = viewOf(await ask(id));
    await finishGuideAgent(JSON.stringify(exampleTestGuide()));
    const [read] = await listOf(id);
    expect(read?.id).toBe(view.id);
    expect(read?.runStatus).toBe('succeeded');
    expect(read?.guide?.pasos.map((step) => step.id)).toEqual([
      'cambio-con-factor',
      'cambio-sin-factor',
    ]);
  });

  it('una guía rota o ausente sale como problema, no como error', async () => {
    const id = await finishedFlowRun();
    await ask(id);
    await finishGuideAgent('no es json');
    expect((await listOf(id))[0]).toMatchObject({
      guide: null,
      guideProblem: 'guia.json no es JSON válido',
    });
    await ask(id);
    await finishGuideAgent(JSON.stringify({ resumen: 'x', pasos: [] }));
    expect((await listOf(id))[0]?.guideProblem).toContain('no tiene la forma esperada');
    await ask(id);
    await finishGuideAgent(null);
    expect((await listOf(id))[0]?.guideProblem).toBe('La ejecución terminó sin dejar guia.json');
    await ask(id);
    await finishGuideAgent(null, 'failed');
    expect((await listOf(id))[0]?.guideProblem).toContain('no terminó bien');
  });

  it('rechaza ids de pasos repetidos', async () => {
    const id = await finishedFlowRun();
    const twice = exampleTestGuide();
    twice.pasos.push({ ...twice.pasos[0], titulo: 'otro' } as never);
    await ask(id);
    await finishGuideAgent(JSON.stringify(twice));
    expect((await listOf(id))[0]?.guideProblem).toContain('no tiene la forma esperada');
  });

  it('una corrida que no terminó, un agente que falta y dos pedidos a la vez dan 409', async () => {
    const id = await finishedFlowRun();
    const running = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs`,
      payload: { agentId: faceAgentId, instruction: 'otro', origin: 'panel' },
    });
    const runningId = flowRunResponseSchema.parse(running.json()).flowRun.id;
    expect((await ask(runningId)).statusCode).toBe(409);

    await ctx.database.db
      .update(agents)
      .set({ active: false })
      .where(eq(agents.name, FLOW_TEST_GUIDE_AGENT_NAME));
    const missing = await ask(id);
    expect(missing.statusCode).toBe(409);
    expect(missing.body).toContain(FLOW_TEST_GUIDE_AGENT_NAME);
    await ctx.database.db
      .update(agents)
      .set({ active: true })
      .where(eq(agents.name, FLOW_TEST_GUIDE_AGENT_NAME));

    expect((await ask(id)).statusCode).toBe(201);
    expect((await ask(id)).statusCode).toBe(409);
  });

  it('un lector consulta pero no pide; el runner no recibe archivos de otra ejecución', async () => {
    const id = await finishedFlowRun();
    expect((await ask(id, lector)).statusCode).toBe(403);
    const view = viewOf(await ask(id));
    expect((await listOf(id)).map((item) => item.id)).toEqual([view.id]);
    await finishGuideAgent(null);
    const other = await finishedFlowRun();
    viewOf(await ask(other));
    const job = await claim();
    // Un artefacto de la guía de otra corrida no se sirve para esta ejecución.
    const foreign = await ctx.database.db
      .select({ id: runArtifacts.id })
      .from(runArtifacts)
      .where(eq(runArtifacts.runId, view.generationRunId));
    const response = await download(job?.runId ?? '', foreign[0]?.id ?? '');
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('queda en la auditoría, sin textos', async () => {
    const id = await finishedFlowRun();
    await ask(id);
    const rows = (
      await ctx.database.db
        .select({ action: auditLog.action, details: auditLog.details })
        .from(auditLog)
        .where(eq(auditLog.action, 'flow_run_test_guide.create'))
    ).filter((row) => (row.details as { flowRun?: string }).flowRun === id);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]?.details)).not.toContain('botón');
  });
});

describe('marcar los pasos', () => {
  async function readyGuide() {
    const id = await finishedFlowRun();
    const view = viewOf(await ask(id));
    await finishGuideAgent(JSON.stringify(exampleTestGuide()));
    return { id, guideId: view.id };
  }

  it('guarda, cambia y quita la marca de un paso, y la audita sin la nota', async () => {
    const { id, guideId } = await readyGuide();
    const passed = await mark(id, guideId, 'cambio-con-factor', { resultado: 'paso', nota: '' });
    expect(passed.statusCode, passed.body).toBe(200);
    expect(testGuideResponseSchema.parse(passed.json()).guide.results).toEqual({
      'cambio-con-factor': { resultado: 'paso', nota: '' },
    });
    const failed = await mark(id, guideId, 'cambio-sin-factor', {
      resultado: 'fallo',
      nota: 'Devolvió 200 y cambió el correo secreto-visible',
    });
    expect(Object.keys(testGuideResponseSchema.parse(failed.json()).guide.results)).toHaveLength(2);
    const cleared = await mark(id, guideId, 'cambio-con-factor', { resultado: null });
    expect(Object.keys(testGuideResponseSchema.parse(cleared.json()).guide.results)).toEqual([
      'cambio-sin-factor',
    ]);
    const audit = (
      await ctx.database.db
        .select({ details: auditLog.details })
        .from(auditLog)
        .where(eq(auditLog.action, 'flow_run_test_guide.mark'))
    ).filter((row) => (row.details as { flowRun?: string }).flowRun === id);
    expect(audit).toHaveLength(3);
    expect(JSON.stringify(audit)).not.toContain('secreto-visible');
  });

  it('un fallo sin nota, un paso que no existe o un resultado inventado dan error', async () => {
    const { id, guideId } = await readyGuide();
    expect((await mark(id, guideId, 'cambio-sin-factor', { resultado: 'fallo' })).statusCode).toBe(
      400,
    );
    expect((await mark(id, guideId, 'inventado', { resultado: 'paso' })).statusCode).toBe(404);
    expect((await mark(id, guideId, 'cambio-sin-factor', { resultado: 'quiza' })).statusCode).toBe(
      400,
    );
    expect(
      (await mark(id, guideId, 'cambio-sin-factor', { resultado: 'paso', nota: 'x'.repeat(301) }))
        .statusCode,
    ).toBe(400);
  });

  it('un lector no marca, y una guía que no está lista no se marca', async () => {
    const { id, guideId } = await readyGuide();
    expect(
      (await mark(id, guideId, 'cambio-sin-factor', { resultado: 'paso' }, lector)).statusCode,
    ).toBe(403);
    const other = await finishedFlowRun();
    const pending = viewOf(await ask(other));
    expect(
      (await mark(other, pending.id, 'cambio-sin-factor', { resultado: 'paso' })).statusCode,
    ).toBe(409);
    // La guía es de otra corrida: no existe para esta.
    expect(
      (await mark(id, pending.id, 'cambio-sin-factor', { resultado: 'paso' })).statusCode,
    ).toBe(404);
  });

  it('dos marcas a la vez en pasos distintos no se pisan', async () => {
    const { id, guideId } = await readyGuide();
    await Promise.all([
      mark(id, guideId, 'cambio-con-factor', { resultado: 'paso' }),
      mark(id, guideId, 'cambio-sin-factor', { resultado: 'no-probe' }),
    ]);
    expect(Object.keys((await listOf(id))[0]?.results ?? {}).sort()).toEqual([
      'cambio-con-factor',
      'cambio-sin-factor',
    ]);
  });
});
