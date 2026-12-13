import {
  FLOW_ANALYST_AGENT_NAME,
  exampleFlowFeedbackReport,
  flowRunFeedbackListResponseSchema,
  flowRunFeedbackResponseSchema,
  flowRunResponseSchema,
  type FlowRunFeedbackView,
  type RunnerJob,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { desc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { advanceFlowRuns } from './flows/service.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { agents, auditLog, flowRunFeedback, flowRunSteps, flowRuns, runArtifacts, runners, runs } =
  schema;

/*
 * El feedback de una corrida con un runner de mentira: las pruebas recorren un flujo por el
 * protocolo del runner, piden el informe y hacen de analista.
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

function ask(flowRunId: string, by: LoggedIn = operador, payload?: object) {
  return by.request({
    method: 'POST',
    url: `${ctx.projectApi}/flow-runs/${flowRunId}/feedback`,
    payload: payload ?? {
      expected: 'Que el botón de pagar abra el formulario',
      delivered: 'El botón sigue sin responder',
    },
  });
}

const viewOf = (response: LightMyRequestResponse): FlowRunFeedbackView =>
  flowRunFeedbackResponseSchema.parse(response.json()).feedback;

async function listOf(flowRunId: string): Promise<FlowRunFeedbackView[]> {
  const response = await lector.request({
    method: 'GET',
    url: `${ctx.projectApi}/flow-runs/${flowRunId}/feedback`,
  });
  expect(response.statusCode, response.body).toBe(200);
  return flowRunFeedbackListResponseSchema.parse(response.json()).feedback;
}

/** El analista reclama su ejecución y la termina, dejando (o no) un informe. */
async function finishAnalyst(
  report: string | null,
  status: 'succeeded' | 'failed' = 'succeeded',
): Promise<RunnerJob> {
  const job = await claim();
  if (job === null) throw new Error('no había análisis en cola');
  await call(`runs/${job.runId}/started`);
  if (report !== null) {
    expect((await upload(job.runId, 'informe.json', report)).statusCode).toBe(201);
  }
  await call(`runs/${job.runId}/finish`, {
    status,
    ...(status === 'failed' ? { error: 'se cayó' } : {}),
  });
  return job;
}

const storedFiles = async () =>
  (await ctx.database.db.select({ id: runArtifacts.id }).from(runArtifacts)).length;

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
  await created(agent(FLOW_ANALYST_AGENT_NAME));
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
  await db.update(agents).set({ active: true }).where(eq(agents.name, FLOW_ANALYST_AGENT_NAME));
  const runner = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: `runner-${(counter += 1)}` },
  });
  token = runner.json<{ token: string }>().token;
  expect((await call('register', { driver: 'fake', capacity: 8 })).statusCode).toBe(200);
});

describe('pedir el informe', () => {
  it('lanza al analista con el pedido como dato y el material como archivos de entrada', async () => {
    const id = await finishedFlowRun();
    const response = await ask(id);
    expect(response.statusCode, response.body).toBe(201);
    const view = viewOf(response);
    expect(view).toMatchObject({
      flowRunId: id,
      runStatus: 'queued',
      report: null,
      reportProblem: null,
      createdByEmail: operador.user.email,
    });

    const [analysis] = await ctx.database.db
      .select()
      .from(runs)
      .where(eq(runs.id, view.analysisRunId));
    expect(analysis).toMatchObject({
      projectId,
      origin: 'panel',
      repoAccess: 'read',
      flowRunStepId: null,
      // Nadie subió el branch: el analista no lo recibe.
      workBranch: null,
    });
    expect(analysis?.instruction.length).toBeLessThanOrEqual(20_000);
    expect(analysis?.instruction).toContain('<esperado>\nQue el botón de pagar abra el formulario');
    expect(analysis?.instruction).toContain('El botón no responde');
    expect(analysis?.instruction).toContain('es el branch base');

    const job = await claim();
    expect(job).toMatchObject({ runId: view.analysisRunId, agentName: FLOW_ANALYST_AGENT_NAME });
    const paths = (job?.inputFiles ?? []).map((file) => `${file.step}/${file.name}`);
    expect(paths).toEqual([
      'corrida/INDICE.md',
      'corrida/ENTRADAS-Y-SALIDAS.md',
      'corrida/EVENTOS.md',
      'corrida/FLUJO.json',
      'corrida/AGENTES.md',
      'corrida/SKILLS.md',
      'paso-01/NOTAS.md',
    ]);

    // El runner puede bajar cada uno, y ninguno más.
    const contents: Record<string, string> = {};
    for (const file of job?.inputFiles ?? []) {
      const got = await download(view.analysisRunId, file.artifactId);
      expect(got.statusCode, got.body).toBe(200);
      contents[`${file.step}/${file.name}`] = got.body;
    }
    expect(contents['paso-01/NOTAS.md']).toBe('# Notas del clasificador');
    const index = contents['corrida/INDICE.md'] ?? '';
    expect(index).toContain('El botón no responde');
    // Los pasos sin agente también están: la Condición y la Entrega.
    expect(index).toMatch(/\| decidir \| 1 \| condition \| succeeded \|/);
    expect(index).toMatch(/\| avisar \| 1 \| delivery \| succeeded \|/);
    expect(index).toContain('demo.mp4');
    expect(index).toContain('es un video');
    expect(index).toMatch(/Herramientas: (Bash ×1, Read ×1|Read ×1, Bash ×1)/);
    expect(contents['corrida/AGENTES.md']).toContain('Eres clasificador, en tu rol uno.');
    expect(contents['corrida/AGENTES.md']).toContain('Servidores MCP: tablero');
    expect(contents['corrida/SKILLS.md']).toContain('Skill en su versión uno.');
    expect(JSON.parse(contents['corrida/FLUJO.json'] ?? '')).toHaveProperty('steps');
    expect(contents['corrida/ENTRADAS-Y-SALIDAS.md']).toContain('"tipo": "bug"');
    expect(contents['corrida/ENTRADAS-Y-SALIDAS.md']).toContain('Es un bug.');

    // El valor del secreto que un agente dejó en un resultado no llega al material.
    const all = Object.values(contents).join('\n');
    expect(all).not.toContain(SECRET_VALUE);
    expect(contents['corrida/EVENTOS.md']).toContain('[secreto quitado]');

    // Tampoco sale por el panel: ni en la vista, ni en la ejecución de análisis, ni al bajar
    // el material, que queda como artefacto suyo con el prefijo reservado.
    const analysisDetail = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${view.analysisRunId}`,
    });
    const stored = analysisDetail.json<{ artifacts: { id: string; name: string }[] }>().artifacts;
    expect(stored.map((file) => file.name).sort()).toEqual(
      [
        'material-AGENTES.md',
        'material-ENTRADAS-Y-SALIDAS.md',
        'material-EVENTOS.md',
        'material-FLUJO.json',
        'material-INDICE.md',
        'material-SKILLS.md',
      ].sort(),
    );
    const panel = [response.body, analysisDetail.body, JSON.stringify(await listOf(id))];
    for (const file of stored) {
      const got = await lector.request({
        method: 'GET',
        url: `${ctx.projectApi}/runs/${view.analysisRunId}/artifacts/${file.id}`,
      });
      expect(got.statusCode).toBe(200);
      panel.push(got.body);
    }
    expect(panel.join('\n')).not.toContain(SECRET_VALUE);

    const video = await ctx.database.db
      .select({ id: runArtifacts.id })
      .from(runArtifacts)
      .where(eq(runArtifacts.name, 'demo.mp4'));
    expect((await download(view.analysisRunId, video[0]?.id ?? '')).statusCode).toBe(404);

    const [audit] = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'flow_run_feedback.create'))
      .orderBy(desc(auditLog.id))
      .limit(1);
    expect(audit).toMatchObject({ entityId: view.id, actorUserId: operador.user.id });
    expect(JSON.stringify(audit?.details)).not.toContain('botón');
  });

  it('pasa el branch solo si algún paso lo subió', async () => {
    const id = await finishedFlowRun({ push: true });
    const view = viewOf(await ask(id));
    const [flowRun] = await ctx.database.db.select().from(flowRuns).where(eq(flowRuns.id, id));
    const [analysis] = await ctx.database.db
      .select()
      .from(runs)
      .where(eq(runs.id, view.analysisRunId));
    expect(analysis).toMatchObject({ repoAccess: 'read', workBranch: flowRun?.branchName });
    expect(analysis?.instruction).toContain('Su último commit debe ser f00dfeedf00dfeed');
  });

  it('un push que habla de otro branch no cuenta, y el pedido no lleva secretos', async () => {
    const id = await finishedFlowRun();
    const [flowRun] = await ctx.database.db.select().from(flowRuns).where(eq(flowRuns.id, id));
    const [step] = await ctx.database.db
      .select({ runId: flowRunSteps.runId })
      .from(flowRunSteps)
      .where(eq(flowRunSteps.flowRunId, id));
    await ctx.database.db.insert(schema.runEvents).values({
      runId: step?.runId ?? '',
      seq: 999,
      type: 'push',
      payload: {
        status: 'pushed',
        branch: 'code-mill/otro0000',
        from: null,
        to: 'abc',
        commitCount: 1,
        commits: [],
      },
    });
    await ctx.database.db
      .update(flowRuns)
      .set({ instruction: `Usa el token ${SECRET_VALUE}` })
      .where(eq(flowRuns.id, id));
    const view = viewOf(await ask(id));
    const [analysis] = await ctx.database.db
      .select()
      .from(runs)
      .where(eq(runs.id, view.analysisRunId));
    expect(flowRun?.branchName).not.toBe('code-mill/otro0000');
    expect(analysis?.workBranch).toBeNull();
    expect(analysis?.instruction).not.toContain(SECRET_VALUE);
    expect(analysis?.instruction).toContain('[secreto quitado]');
  });

  it('exige operador, una corrida terminada, los dos textos y al analista activo', async () => {
    const id = await finishedFlowRun();
    expect((await ask(id, lector)).statusCode).toBe(403);
    expect((await ask(id, operador, { expected: 'algo' })).statusCode).toBe(400);
    expect(
      (await ask(id, operador, { expected: 'x'.repeat(3_001), delivered: 'y' })).statusCode,
    ).toBe(400);
    expect((await ask('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);

    await ctx.database.db
      .update(agents)
      .set({ active: false })
      .where(eq(agents.name, FLOW_ANALYST_AGENT_NAME));
    const inactive = await ask(id);
    expect(inactive.statusCode).toBe(409);
    expect(inactive.json<{ error: string }>().error).toContain(FLOW_ANALYST_AGENT_NAME);
    expect(await listOf(id)).toEqual([]);
  });

  it('no analiza una corrida que sigue abierta', async () => {
    const launched = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs`,
      payload: { agentId: faceAgentId, instruction: 'Otro pedido', origin: 'panel' },
    });
    const { id } = flowRunResponseSchema.parse(launched.json()).flowRun;
    const response = await ask(id);
    expect(response.statusCode).toBe(409);
    expect(response.json<{ error: string }>().error).toContain('todavía no terminó');
  });

  it('un análisis a la vez por corrida, también con dos peticiones simultáneas', async () => {
    const id = await finishedFlowRun();
    const [a, b] = await Promise.all([ask(id), ask(id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect(await listOf(id)).toHaveLength(1);
    expect((await ask(id)).statusCode).toBe(409);

    // Cuando termina, se puede pedir otro.
    await finishAnalyst(null);
    expect((await ask(id)).statusCode).toBe(201);
    expect(await listOf(id)).toHaveLength(2);
  });

  it('si no se puede lanzar, no queda feedback ni material', async () => {
    const id = await finishedFlowRun();
    const before = await storedFiles();
    // El proyecto inactivo hace fallar `createRun`, ya dentro de la transacción.
    await ctx.database.db.update(schema.projects).set({ active: false });
    try {
      expect((await ask(id)).statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await ctx.database.db.update(schema.projects).set({ active: true });
    }
    expect(await storedFiles()).toBe(before);
    expect(await ctx.database.db.select().from(flowRunFeedback)).toEqual([]);
  });

  // Va la última de este grupo: deja al clasificador en una versión nueva, sin MCP.
  it('usa el rol y la skill de la versión que corrió, aunque ya haya otra', async () => {
    const id = await finishedFlowRun();
    const [clasificador] = await ctx.database.db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.name, 'clasificador'));
    const saved = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${clasificador?.id ?? ''}/versions`,
      payload: {
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'Eres clasificador, en tu rol dos.',
        maxDurationSeconds: 900,
        maxTurns: 40,
        skills: [],
      },
    });
    expect(saved.statusCode, saved.body).toBe(201);

    const view = viewOf(await ask(id));
    const job = await claim();
    const agentsFile = job?.inputFiles.find((file) => file.name === 'AGENTES.md');
    const body = (await download(view.analysisRunId, agentsFile?.artifactId ?? '')).body;
    expect(body).toContain('en tu rol uno');
    expect(body).not.toContain('en tu rol dos');
  });
});

describe('leer el informe', () => {
  it('lo entrega validado cuando el analista lo deja', async () => {
    const id = await finishedFlowRun();
    await ask(id);
    const report = exampleFlowFeedbackReport();
    await finishAnalyst(JSON.stringify({ ...report, sobra: '<script>alert(1)</script>' }));
    const [view] = await listOf(id);
    expect(view).toMatchObject({ runStatus: 'succeeded', reportProblem: null });
    expect(view?.report).toEqual(report);
  });

  it('dice por qué no hay informe: no lo dejó, no es JSON, no tiene la forma o el análisis falló', async () => {
    const id = await finishedFlowRun();
    const problemAfter = async (
      report: string | null,
      status: 'succeeded' | 'failed' = 'succeeded',
    ) => {
      expect((await ask(id)).statusCode).toBe(201);
      await finishAnalyst(report, status);
      const view = (await listOf(id)).at(-1);
      expect(view?.report).toBeNull();
      return view?.reportProblem ?? '';
    };
    expect(await problemAfter(null)).toContain('sin dejar informe.json');
    expect(await problemAfter('esto no es json')).toContain('no es JSON válido');
    expect(
      await problemAfter(
        JSON.stringify({ ...exampleFlowFeedbackReport(), causa: { tipo: 'mala-suerte' } }),
      ),
    ).toContain('campo "causa.tipo"');
    expect(await problemAfter(null, 'failed')).toContain('no terminó bien');
  });

  it('borrar la ejecución de análisis se lleva su feedback', async () => {
    const id = await finishedFlowRun();
    const view = viewOf(await ask(id));
    await ctx.database.db.delete(runs).where(eq(runs.id, view.analysisRunId));
    expect(await listOf(id)).toEqual([]);
  });
});

describe('insumos de otras ejecuciones', () => {
  it('una ejecución suelta sigue sin recibir archivos', async () => {
    const id = await finishedFlowRun();
    const notes = await ctx.database.db
      .select({ id: runArtifacts.id })
      .from(runArtifacts)
      .where(eq(runArtifacts.name, 'NOTAS.md'));
    const [arreglador] = await ctx.database.db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.name, 'arreglador'));
    const single = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId: arreglador?.id, instruction: 'Hola', origin: 'panel' },
    });
    expect(single.statusCode, single.body).toBe(201);
    const job = await claim();
    expect(job?.inputFiles).toEqual([]);
    expect((await download(job?.runId ?? '', notes[0]?.id ?? '')).statusCode).toBe(404);
    expect(id).toBeTruthy();
  });
});
