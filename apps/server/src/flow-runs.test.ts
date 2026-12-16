import { randomBytes, randomUUID } from 'node:crypto';
import {
  flowRunDetailResponseSchema,
  flowRunListResponseSchema,
  flowRunResponseSchema,
  flowStepPreviewResponseSchema,
  runDetailResponseSchema,
  type AnyRunnerJob,
  type FlowRunDetailResponse,
  type RunVerification,
  type RunnerJob,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { startFlowEngine } from './flows/engine.js';
import { advanceFlowRun, advanceFlowRuns } from './flows/service.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const {
  auditLog,
  flowRunSteps,
  flowRuns,
  flowVersions,
  runArtifacts,
  runSkills,
  runners,
  runs,
  skillVersions,
} = schema;

/*
 * El motor de flujos con un runner de mentira: las pruebas hacen de runner llamando al
 * protocolo (`/api/runner/*`) y hacen avanzar el motor a mano con `advanceFlowRuns`, que es lo
 * que el plano de control corre por sondeo.
 */

let ctx: TestContext;
let admin: LoggedIn;
/** Superadmin: lo global (proyectos, runners, ajustes, usuarios). */
let root: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let projectId: string;
let skillId: string;
let counter = 0;
const agentIds = new Map<string, string>();

interface TestRunner {
  id: string;
  token: string;
  call(path: string, payload?: object): Promise<LightMyRequestResponse>;
  claim(): Promise<RunnerJob | null>;
  /** Reclama la siguiente ejecución, la arranca y la cierra. */
  work(result: {
    status?: 'succeeded' | 'failed' | 'timed_out';
    output?: unknown;
    costUsd?: number;
    error?: string;
    verification?: RunVerification;
  }): Promise<RunnerJob>;
}

async function createRunner(app = ctx.app): Promise<TestRunner> {
  const created = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: `runner-${(counter += 1)}` },
  });
  expect(created.statusCode).toBe(201);
  const { runner, token } = created.json<{ runner: { id: string }; token: string }>();
  const call = (path: string, payload: object = {}) =>
    app.inject({
      method: 'POST',
      url: `/api/runner/${path}`,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  expect((await call('register', { driver: 'fake', capacity: 8 })).statusCode).toBe(200);
  const claim = async () => (await call('claim')).json<{ job: RunnerJob | null }>().job;
  return {
    id: runner.id,
    token,
    call,
    claim,
    async work({ status = 'succeeded', output, costUsd, error, verification }) {
      const job = await claim();
      if (job === null) throw new Error('no había ninguna ejecución en cola');
      expect((await call(`runs/${job.runId}/started`)).statusCode).toBe(200);
      const finished = await call(`runs/${job.runId}/finish`, {
        status,
        ...(output === undefined
          ? {}
          : { output: typeof output === 'string' ? output : JSON.stringify(output) }),
        ...(costUsd === undefined ? {} : { costUsd }),
        ...(error === undefined ? {} : { error }),
        ...(verification === undefined ? {} : { verification }),
      });
      expect(finished.statusCode, finished.body).toBe(200);
      return job;
    },
  };
}

function agentId(name: string): string {
  const id = agentIds.get(name);
  if (id === undefined) throw new Error(`no hay agente ${name}`);
  return id;
}

const agentPayload = (name: string, rolePrompt = `Eres ${name}.`) => ({
  engine: 'claude',
  model: 'sonnet',
  rolePrompt,
  maxDurationSeconds: 900,
  maxTurns: 40,
  skills: name === 'clasificador' ? [{ skillId, version: null }] : [],
});

/** Clasifica, decide y sigue con uno de dos agentes que escriben. */
const threeSteps = (extra: Record<string, unknown> = {}) => ({
  steps: [
    {
      key: 'clasificar',
      name: 'Clasificar el pedido',
      type: 'agent',
      config: {
        agent: 'clasificador',
        output: {
          type: 'object',
          properties: {
            tipo: { type: 'string', enum: ['bug', 'feature'] },
            resumen: { type: 'string' },
          },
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
        branches: [
          { values: ['bug'], next: ['arreglar'] },
          { values: ['feature'], next: ['construir'] },
        ],
      },
    },
    {
      key: 'arreglar',
      type: 'agent',
      config: { agent: 'arreglador', repoAccess: 'write' },
      inputs: { outputs: [{ step: 'clasificar', fields: ['resumen'] }] },
      next: ['documentar'],
    },
    {
      key: 'construir',
      type: 'agent',
      config: { agent: 'constructor', repoAccess: 'write' },
      inputs: { request: false, outputs: [{ step: 'clasificar' }] },
    },
    {
      key: 'documentar',
      type: 'agent',
      config: { agent: 'constructor', repoAccess: 'write' },
      inputs: { outputs: [{ step: 'clasificar' }] },
    },
  ],
  ...extra,
});

/** Un paso que abre dos en paralelo, y uno final que espera a los dos. */
const parallel = () => ({
  steps: [
    { key: 'inicio', type: 'agent', config: { agent: 'clasificador' }, next: ['uno', 'dos'] },
    { key: 'uno', type: 'agent', config: { agent: 'arreglador' }, next: ['fin'] },
    { key: 'dos', type: 'agent', config: { agent: 'constructor' }, next: ['fin'] },
    { key: 'fin', type: 'agent', config: { agent: 'clasificador' } },
  ],
});

/** Crea un flujo, se lo asigna a un agente de cara nuevo y devuelve el id de ese agente. */
async function faceAgentWith(definition: unknown): Promise<{ agentId: string; flowId: string }> {
  const name = `de-cara-${(counter += 1)}`;
  const agent = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: { name, ...agentPayload(name) },
  });
  expect(agent.statusCode, agent.body).toBe(201);
  const flow = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/flows`,
    payload: { name: `flujo-${counter}`, definition },
  });
  expect(flow.statusCode, flow.body).toBe(201);
  const flowId = flow.json<{ flow: { id: string } }>().flow.id;
  const id = agent.json<{ agentId: string }>().agentId;
  const assigned = await admin.request({
    method: 'PATCH',
    url: `${ctx.projectApi}/agents/${id}`,
    payload: { flowId },
  });
  expect(assigned.statusCode, assigned.body).toBe(200);
  return { agentId: id, flowId };
}

function launchRaw(faceAgentId: string, instruction = 'El botón de pagar no responde') {
  return operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/flow-runs`,
    payload: { agentId: faceAgentId, instruction, origin: 'panel' },
  });
}

async function launch(definition: unknown, instruction?: string): Promise<string> {
  const face = await faceAgentWith(definition);
  const response = await launchRaw(face.agentId, instruction);
  expect(response.statusCode, response.body).toBe(201);
  return flowRunResponseSchema.parse(response.json()).flowRun.id;
}

async function detailOf(id: string): Promise<FlowRunDetailResponse> {
  const response = await lector.request({
    method: 'GET',
    url: `${ctx.projectApi}/flow-runs/${id}`,
  });
  expect(response.statusCode, response.body).toBe(200);
  return flowRunDetailResponseSchema.parse(response.json());
}

const stepOf = (detail: FlowRunDetailResponse, key: string) => {
  const step = detail.steps.find((candidate) => candidate.key === key);
  if (!step) throw new Error(`la vista no trae el paso ${key}`);
  return step;
};

/** Ejecuciones de los pasos de un flujo, en el orden en que se crearon. */
const runsOf = (flowRunId: string) =>
  ctx.database.db
    .select({ run: runs, stepKey: flowRunSteps.stepKey })
    .from(runs)
    .innerJoin(flowRunSteps, eq(flowRunSteps.id, runs.flowRunStepId))
    .where(eq(flowRunSteps.flowRunId, flowRunId))
    .orderBy(asc(runs.createdAt), asc(runs.id));

const advance = async () => {
  const result = await advanceFlowRuns(ctx.database.db);
  expect(result.errors).toEqual([]);
  return result;
};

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
    },
  });
  expect(project.statusCode, project.body).toBe(200);
  projectId = project.json<{ project: { id: string } }>().project.id;

  const skill = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/skills`,
    payload: {
      skillMd: '---\nname: clasificar\ndescription: Clasifica pedidos\n---\nVersión uno.\n',
      files: [],
    },
  });
  expect(skill.statusCode, skill.body).toBe(201);
  skillId = skill.json<{ skill: { id: string } }>().skill.id;

  for (const name of ['clasificador', 'arreglador', 'constructor']) {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: { name, ...agentPayload(name) },
    });
    expect(response.statusCode, response.body).toBe(201);
    agentIds.set(name, response.json<{ agentId: string }>().agentId);
  }
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  // Cada prueba empieza sin flujos abiertos ni ejecuciones en cola de la anterior.
  const { db } = ctx.database;
  await db.update(flowRunSteps).set({ runId: null });
  await db.delete(runs);
  await db.delete(flowRuns);
  await db.delete(runners);
});

describe('camino feliz', () => {
  it('corre el clasificador, decide y sigue con el agente de esa rama, pasando la salida', async () => {
    const id = await launch(threeSteps());
    const runner = await createRunner();

    // Al crear, el primer paso ya está en cola con el branch del flujo.
    let detail = await detailOf(id);
    expect(detail.flowRun).toMatchObject({ status: 'running', origin: 'panel', costUsd: null });
    expect(detail.flowRun.branchName).toMatch(/^code-mill\/[a-z0-9]{8}$/);
    expect(detail.flowRun.requestedByEmail).toBe(operador.user.email);
    expect(stepOf(detail, 'clasificar')).toMatchObject({ status: 'running', runStatus: 'queued' });
    expect(stepOf(detail, 'decidir').status).toBeNull();

    const first = await runner.work({
      output: { tipo: 'bug', resumen: 'El botón no responde', sobra: 'se descarta' },
      costUsd: 0.1,
    });
    expect(first).toMatchObject({
      agentName: 'clasificador',
      repoAccess: 'read',
      workBranch: detail.flowRun.branchName,
      structuredOutput: true,
    });
    // El prompt de rol sigue siendo lo primero; la nota de la salida va antes del pedido.
    expect(first.prompt.startsWith('Eres clasificador.')).toBe(true);
    expect(first.prompt).toContain('/home/agent/salida/salida.json');
    expect(first.prompt).toContain('"enum": [');
    expect(first.prompt.indexOf('salida.json')).toBeLessThan(first.prompt.indexOf('<pedido>'));
    expect(first.prompt).toContain('<pedido>\nEl botón de pagar no responde\n</pedido>');

    await advance();
    detail = await detailOf(id);
    expect(stepOf(detail, 'clasificar')).toMatchObject({
      status: 'succeeded',
      runStatus: 'succeeded',
      costUsd: 0.1,
      output: { tipo: 'bug', resumen: 'El botón no responde' },
    });
    expect(stepOf(detail, 'decidir')).toMatchObject({
      status: 'succeeded',
      runId: null,
      output: { value: 'bug', branch: 0, next: ['arreglar'] },
    });
    expect(stepOf(detail, 'arreglar')).toMatchObject({ status: 'running', repoAccess: 'write' });
    expect(stepOf(detail, 'construir').status).toBeNull();

    const second = await runner.work({ costUsd: 0.25 });
    expect(second).toMatchObject({
      agentName: 'arreglador',
      repoAccess: 'write',
      workBranch: detail.flowRun.branchName,
      structuredOutput: false,
    });
    expect(second.prompt.startsWith('Eres arreglador.')).toBe(true);
    // Recibe el pedido y solo el campo elegido de la salida anterior, todo dentro del pedido.
    const request = second.prompt.slice(second.prompt.indexOf('<pedido>'));
    expect(request).toContain('Pedido original de la persona:\n\nEl botón de pagar no responde');
    expect(request).toContain('Salida del paso "clasificar" (JSON):');
    expect(request).toContain('"resumen": "El botón no responde"');
    expect(request).not.toContain('"tipo"');

    await advance();
    const third = await runner.work({ costUsd: 0.05 });
    expect(third).toMatchObject({ agentName: 'constructor', repoAccess: 'write' });
    expect(third.workBranch).toBe(detail.flowRun.branchName);

    const result = await advance();
    expect(result.finished).toBe(1);
    detail = await detailOf(id);
    expect(detail.flowRun).toMatchObject({ status: 'succeeded', error: null });
    expect(detail.flowRun.costUsd).toBeCloseTo(0.4, 6);
    expect(detail.flowRun.finishedAt).not.toBeNull();
    expect(detail.steps.map((step) => [step.key, step.status])).toEqual([
      ['clasificar', 'succeeded'],
      ['decidir', 'succeeded'],
      ['arreglar', 'succeeded'],
      ['construir', null],
      ['documentar', 'succeeded'],
    ]);
    expect(detail.events.filter((event) => event.type === 'status').at(-1)?.payload).toMatchObject({
      status: 'succeeded',
      from: 'running',
    });

    // Los dos pasos que escriben fueron uno tras otro, sobre el mismo branch.
    const stepRuns = await runsOf(id);
    expect(stepRuns.map(({ run, stepKey }) => [stepKey, run.repoAccess, run.workBranch])).toEqual([
      ['clasificar', 'read', detail.flowRun.branchName],
      ['arreglar', 'write', detail.flowRun.branchName],
      ['documentar', 'write', detail.flowRun.branchName],
    ]);
    // Las ejecuciones de un flujo no ocupan hilo de Slack.
    expect(stepRuns.every(({ run }) => run.slackThreadTs === null)).toBe(true);
  });

  it('la ejecución de un paso enlaza a su flujo y muestra su salida', async () => {
    const id = await launch(threeSteps());
    const runner = await createRunner();
    const job = await runner.work({ output: { tipo: 'feature' } });

    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${job.runId}`,
    });
    const run = runDetailResponseSchema.parse(response.json());
    expect(run.run.flowRunId).toBe(id);
    expect(run.output).toEqual({ tipo: 'feature' });

    // Con `request: false` el paso no recibe el pedido original.
    await advance();
    const next = await runner.claim();
    expect(next?.agentName).toBe('constructor');
    expect(next?.prompt).not.toContain('El botón de pagar no responde');
    expect(next?.prompt).toContain('Salida del paso "clasificar" (JSON):');
  });

  it('registra la versión del flujo, de cada agente y de cada skill al crear, y esa es la que corre', async () => {
    const face = await faceAgentWith(threeSteps());
    const response = await launchRaw(face.agentId);
    const id = flowRunResponseSchema.parse(response.json()).flowRun.id;

    const [stored] = await ctx.database.db.select().from(flowRuns).where(eq(flowRuns.id, id));
    expect(Object.keys(stored?.resolved.agents ?? {}).sort()).toEqual([
      'arreglador',
      'clasificador',
      'constructor',
    ]);
    expect(stored?.resolved.agents.clasificador).toMatchObject({
      agentId: agentId('clasificador'),
      version: 1,
      skills: [{ name: 'clasificar', version: 1 }],
    });

    // Después de crear se editan el flujo, el agente del segundo paso y la skill.
    const edits = await Promise.all([
      admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/flows/${face.flowId}/versions`,
        payload: {
          definition: { steps: [{ key: 'otro', type: 'agent', config: { agent: 'constructor' } }] },
        },
      }),
      admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/agents/${agentId('arreglador')}/versions`,
        // También cambia de motor: el paso muestra el de la versión que resolvió.
        payload: {
          ...agentPayload('arreglador', 'Rol editado después.'),
          engine: 'codex',
          model: 'default',
        },
      }),
      admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/skills/${skillId}/versions`,
        payload: {
          skillMd: '---\nname: clasificar\ndescription: Clasifica pedidos\n---\nVersión dos.\n',
          files: [],
        },
      }),
    ]);
    expect(edits.map((edit) => edit.statusCode)).toEqual([201, 201, 201]);

    const runner = await createRunner();
    const first = await runner.work({ output: { tipo: 'bug' } });
    expect(first.skills).toMatchObject([{ name: 'clasificar', version: 1 }]);
    await advance();
    const second = await runner.claim();
    expect(second?.agentName).toBe('arreglador');
    expect(second?.prompt.startsWith('Eres arreglador.')).toBe(true);

    const detail = await detailOf(id);
    expect(detail.flowRun.flowVersion).toBe(1);
    expect(stepOf(detail, 'arreglar').agentVersion).toBe(1);
    expect(stepOf(detail, 'arreglar').engine).toBe('claude');
    expect(stepOf(detail, 'decidir').engine).toBeNull();
    const used = await ctx.database.db
      .select({ version: skillVersions.version })
      .from(runSkills)
      .innerJoin(skillVersions, eq(skillVersions.id, runSkills.skillVersionId))
      .where(eq(runSkills.runId, first.runId));
    expect(used).toEqual([{ version: 1 }]);

    // Restaurar el rol para las demás pruebas.
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${agentId('arreglador')}/versions`,
      payload: agentPayload('arreglador'),
    });
  });

  it('queda en la auditoría quién lanzó el flujo y con qué versiones', async () => {
    const id = await launch(threeSteps());
    const audits = await ctx.database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: 'flow_run.create',
      entityType: 'flow_run',
      actorUserId: operador.user.id,
    });
    expect(audits[0]?.details).toMatchObject({ flowVersion: 1, project: 'demo' });
    // La ejecución de cada paso también se audita, con el paso al que pertenece.
    const [step] = await runsOf(id);
    const [runAudit] = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, step?.run.id ?? ''));
    expect(runAudit).toMatchObject({ action: 'run.create', actorUserId: operador.user.id });
    expect(runAudit?.details).toMatchObject({ flowRunStep: step?.run.flowRunStepId });
  });
});

describe('salida estructurada', () => {
  const cases: [string, unknown, RegExp][] = [
    ['falta el archivo', undefined, /no dejó el archivo/],
    ['no es JSON', '{tipo: bug', /no es JSON válido/],
    ['no es un objeto', ['bug'], /debe ser un objeto JSON/],
    ['falta un campo obligatorio', { resumen: 'x' }, /Falta el campo "tipo"/],
    ['un valor fuera del enumerado', { tipo: 'otro' }, /"tipo" debe ser uno de: bug, feature/],
    ['un tipo equivocado', { tipo: 'bug', resumen: 7 }, /"resumen" debe ser un texto/],
  ];

  it.each(cases)('%s: el paso y el flujo fallan', async (_name, output, message) => {
    const id = await launch(threeSteps());
    const runner = await createRunner();
    const job = await runner.work({ output, costUsd: 0.1 });

    const [run] = await ctx.database.db.select().from(runs).where(eq(runs.id, job.runId));
    expect(run).toMatchObject({ status: 'failed', output: null });
    expect(run?.error).toMatch(/^Salida estructurada inválida \(salida\.json\)/);
    expect(run?.error).toMatch(message);

    await advance();
    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toMatch(
      /^El paso "clasificar" falló: Salida estructurada inválida/,
    );
    expect(stepOf(detail, 'clasificar')).toMatchObject({ status: 'failed', output: null });
    // No se decide ni arranca nada más, y el costo del paso fallido cuenta.
    expect(stepOf(detail, 'decidir').status).toBeNull();
    expect(detail.flowRun.costUsd).toBeCloseTo(0.1, 6);
    expect(await runsOf(id)).toHaveLength(1);
  });

  it('un paso que no declara salida no la necesita', async () => {
    const id = await launch({
      steps: [{ key: 'solo', type: 'agent', config: { agent: 'constructor' } }],
    });
    const runner = await createRunner();
    const job = await runner.work({});
    expect(job.structuredOutput).toBe(false);
    expect(job.prompt).not.toContain('salida.json');
    await advance();
    expect((await detailOf(id)).flowRun.status).toBe('succeeded');
  });
});

describe('verificación de un paso que escribe', () => {
  const verified = (config: Record<string, unknown> = {}) => ({
    steps: [
      {
        key: 'hacer',
        type: 'agent',
        config: {
          agent: 'constructor',
          repoAccess: 'write',
          verify: {
            commands: [
              { name: 'tipos', run: ['pnpm', 'typecheck'] },
              { name: 'pruebas', run: ['pnpm', 'test'], timeoutSeconds: 900 },
            ],
          },
          ...config,
        },
        next: ['decidir'],
      },
      {
        key: 'decidir',
        type: 'condition',
        config: {
          step: 'hacer',
          field: 'verificacion',
          branches: [{ values: ['paso'], next: ['entregar'] }],
          otherwise: ['avisar'],
        },
      },
      { key: 'entregar', type: 'agent', config: { agent: 'clasificador' } },
      { key: 'avisar', type: 'agent', config: { agent: 'arreglador' } },
    ],
  });
  const ran = (name: string, exitCode: number, timedOut = false) => ({
    name,
    exitCode,
    timedOut,
    durationMs: 1200,
    tail: `salida de ${name}\n`,
  });

  it('el trabajo lleva los comandos, y si pasan la salida lo dice y una Condición lo lee', async () => {
    const id = await launch(
      verified({
        output: { type: 'object', properties: { resumen: { type: 'string' } } },
      }),
    );
    const runner = await createRunner();
    const verification = [ran('tipos', 0), ran('pruebas', 0)];
    const job = await runner.work({ output: { resumen: 'listo' }, verification });
    expect(job.verify).toEqual([
      { name: 'tipos', run: ['pnpm', 'typecheck'], timeoutSeconds: 600 },
      { name: 'pruebas', run: ['pnpm', 'test'], timeoutSeconds: 900 },
    ]);
    // Al agente no se le pide ese campo: no es él quien lo pone.
    expect(job.prompt).not.toContain('verificacion');

    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${job.runId}`,
    });
    const run = runDetailResponseSchema.parse(response.json());
    expect(run.output).toEqual({ resumen: 'listo', verificacion: 'paso' });
    expect(run.verification).toEqual(verification);

    await advance();
    await advance();
    const detail = await detailOf(id);
    expect(stepOf(detail, 'entregar').status).toBe('running');
    expect(stepOf(detail, 'avisar').status).toBeNull();
  });

  it('si un comando falla el paso termina bien con "fallo", aunque no declare salida', async () => {
    const id = await launch(verified());
    const runner = await createRunner();
    const job = await runner.work({ verification: [ran('tipos', 2)] });

    const [run] = await ctx.database.db.select().from(runs).where(eq(runs.id, job.runId));
    expect(run).toMatchObject({ status: 'succeeded', output: { verificacion: 'fallo' } });
    expect(run?.verification).toEqual([ran('tipos', 2)]);

    await advance();
    await advance();
    const detail = await detailOf(id);
    expect(stepOf(detail, 'hacer')).toMatchObject({
      status: 'succeeded',
      output: { verificacion: 'fallo' },
    });
    expect(stepOf(detail, 'avisar').status).toBe('running');
    expect(stepOf(detail, 'entregar').status).toBeNull();
  });

  it('lo que el agente escriba en "verificacion" no cuenta: lo pone el plano de control', async () => {
    await launch(
      verified({ output: { type: 'object', properties: { resumen: { type: 'string' } } } }),
    );
    const runner = await createRunner();
    const job = await runner.work({
      output: { resumen: 'todo pasa', verificacion: 'paso' },
      verification: [ran('tipos', 2)],
    });
    const [run] = await ctx.database.db.select().from(runs).where(eq(runs.id, job.runId));
    expect(run?.status).toBe('succeeded');
    expect(run?.output).toMatchObject({ resumen: 'todo pasa', verificacion: 'fallo' });
  });

  it('la salida de un comando se guarda aunque traiga caracteres que la base no admite', async () => {
    await launch(verified());
    const runner = await createRunner();
    const job = await runner.work({
      verification: [{ ...ran('tipos', 1), tail: 'antes\u0000después \ud83d' }],
    });
    const [run] = await ctx.database.db.select().from(runs).where(eq(runs.id, job.runId));
    expect(run?.status).toBe('succeeded');
    expect(run?.verification).toMatchObject([{ name: 'tipos', tail: 'antesdespués \ufffd' }]);
  });

  it.each([
    ['el programa no existe en el sandbox', ran('tipos', 127)],
    ['venció su tiempo', ran('tipos', 124, true)],
  ])('%s: queda "no-ejecutado", que no es un fallo del trabajo', async (_name, result) => {
    await launch(verified());
    const runner = await createRunner();
    const job = await runner.work({ verification: [result] });
    const [run] = await ctx.database.db.select().from(runs).where(eq(runs.id, job.runId));
    expect(run).toMatchObject({ status: 'succeeded', output: { verificacion: 'no-ejecutado' } });
  });

  it.each([
    ['no informa nada', undefined, /se esperaban 2 comandos y llegaron 0/],
    ['informa otro comando', [ran('otro', 0)], /el comando 1 debía ser "tipos"/],
    ['se salta el que falta', [ran('tipos', 0)], /faltan comandos después de "tipos"/],
    [
      'sigue después de un fallo',
      [ran('tipos', 1), ran('pruebas', 0)],
      /después de "tipos", que no pasó, no corre nada/,
    ],
  ])('un runner que %s: el paso falla y nada queda como verificado', async (_n, sent, message) => {
    const id = await launch(verified());
    const runner = await createRunner();
    const job = await runner.work(sent === undefined ? {} : { verification: sent });

    const [run] = await ctx.database.db.select().from(runs).where(eq(runs.id, job.runId));
    expect(run).toMatchObject({ status: 'failed', output: null, verification: null });
    expect(run?.error).toMatch(/^El runner no informó la verificación del paso/);
    expect(run?.error).toMatch(message);
    await advance();
    expect((await detailOf(id)).flowRun.status).toBe('failed');
  });

  it('un paso sin verificación ignora lo que el runner diga de ella', async () => {
    await launch({
      steps: [
        { key: 'solo', type: 'agent', config: { agent: 'constructor', repoAccess: 'write' } },
      ],
    });
    const runner = await createRunner();
    const job = await runner.work({ verification: [ran('tipos', 0)] });
    expect(job.verify).toEqual([]);
    const [run] = await ctx.database.db.select().from(runs).where(eq(runs.id, job.runId));
    expect(run).toMatchObject({ status: 'succeeded', output: null, verification: null });
  });

  it('no se guarda en un paso que no escribe, ni con el campo declarado a mano', async () => {
    const save = (config: Record<string, unknown>) =>
      admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/flows`,
        payload: { name: `verificado-${(counter += 1)}`, definition: verified(config) },
      });
    const reads = await save({ repoAccess: 'read' });
    expect(reads.statusCode, reads.body).toBe(400);
    expect(reads.body).toContain('Solo un paso que escribe');
    const declared = await save({
      output: { type: 'object', properties: { verificacion: { type: 'string' } } },
    });
    expect(declared.statusCode, declared.body).toBe(400);
    expect(declared.body).toContain('lo pone code-mill');
  });
});

describe('paso Condición', () => {
  const free = (otherwise: string[]) => ({
    steps: [
      {
        key: 'clasificar',
        type: 'agent',
        config: {
          agent: 'clasificador',
          output: {
            type: 'object',
            properties: { tipo: { type: 'string' }, urgente: { type: 'boolean' } },
            required: [],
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
          otherwise,
        },
      },
      { key: 'arreglar', type: 'agent', config: { agent: 'arreglador' } },
      ...(otherwise.length === 0
        ? []
        : [{ key: 'construir', type: 'agent', config: { agent: 'constructor' } }]),
    ],
  });

  it('sin rama que coincida y sin "otherwise", el flujo falla nombrando el paso', async () => {
    const id = await launch(free([]));
    const runner = await createRunner();
    await runner.work({ output: { tipo: 'pregunta' } });
    await advance();

    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toMatch(/^El paso "decidir" falló: Ninguna rama coincide/);
    expect(detail.flowRun.error).toContain('"pregunta"');
    expect(stepOf(detail, 'decidir').status).toBe('failed');
    expect(await runsOf(id)).toHaveLength(1);
  });

  it('sin rama que coincida sigue por "otherwise"', async () => {
    const id = await launch(free(['construir']));
    const runner = await createRunner();
    await runner.work({ output: { tipo: 'pregunta' } });
    await advance();

    const detail = await detailOf(id);
    expect(stepOf(detail, 'decidir').output).toEqual({
      value: 'pregunta',
      branch: 'otherwise',
      next: ['construir'],
    });
    expect(stepOf(detail, 'construir').status).toBe('running');
    expect(stepOf(detail, 'arreglar').status).toBeNull();
  });

  it('un campo que el agente no dejó no coincide con ninguna rama', async () => {
    const withOtherwise = await launch(free(['construir']));
    const runner = await createRunner();
    await runner.work({ output: { urgente: true } });
    await advance();
    expect(stepOf(await detailOf(withOtherwise), 'decidir').output).toEqual({
      branch: 'otherwise',
      next: ['construir'],
    });

    const without = await launch(free([]));
    // Queda en cola detrás del paso "construir" del flujo anterior.
    const jobs = [await runner.claim(), await runner.claim()];
    const classify = jobs.find((job) => job?.agentName === 'clasificador');
    await runner.call(`runs/${classify?.runId ?? ''}/started`);
    await runner.call(`runs/${classify?.runId ?? ''}/finish`, {
      status: 'succeeded',
      output: JSON.stringify({ urgente: false }),
    });
    await advance();
    expect((await detailOf(without)).flowRun.error).toMatch(/No hay valor para "clasificar\.tipo"/);
  });
});

describe('pasos en paralelo', () => {
  it('los de solo lectura corren a la vez, y el que recibe los dos caminos espera a ambos', async () => {
    const id = await launch(parallel());
    const runner = await createRunner();
    await runner.work({});
    await advance();

    let detail = await detailOf(id);
    expect(stepOf(detail, 'uno').status).toBe('running');
    expect(stepOf(detail, 'dos').status).toBe('running');
    expect(stepOf(detail, 'fin').status).toBeNull();

    // Los dos están en cola a la vez: un runner con cupo los toma juntos.
    const jobs = [await runner.claim(), await runner.claim()];
    expect(jobs.map((job) => job?.agentName).sort()).toEqual(['arreglador', 'constructor']);
    const finish = async (job: RunnerJob | null) => {
      await runner.call(`runs/${job?.runId ?? ''}/started`);
      await runner.call(`runs/${job?.runId ?? ''}/finish`, { status: 'succeeded' });
    };

    await finish(jobs[0] ?? null);
    await advance();
    detail = await detailOf(id);
    // Terminó uno de los dos caminos: el paso final todavía espera al otro.
    expect(stepOf(detail, 'fin').status).toBeNull();
    expect(detail.flowRun.status).toBe('running');

    await finish(jobs[1] ?? null);
    await advance();
    expect(stepOf(await detailOf(id), 'fin').status).toBe('running');
    await runner.work({});
    await advance();
    expect((await detailOf(id)).flowRun.status).toBe('succeeded');
    expect(await runsOf(id)).toHaveLength(4);
  });

  it('si un paso falla, se cancela el que corría a la vez y el flujo falla cuando este termina', async () => {
    const id = await launch(parallel());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    const jobs = [await runner.claim(), await runner.claim()];
    const failing = jobs.find((job) => job?.agentName === 'arreglador');
    const other = jobs.find((job) => job?.agentName === 'constructor');
    for (const job of jobs) await runner.call(`runs/${job?.runId ?? ''}/started`);
    await runner.call(`runs/${failing?.runId ?? ''}/finish`, {
      status: 'failed',
      error: 'sin red',
    });

    await advance();
    let detail = await detailOf(id);
    // El otro paso sigue vivo en su sandbox: el flujo no se cierra todavía.
    expect(detail.flowRun.status).toBe('running');
    expect(stepOf(detail, 'dos')).toMatchObject({ status: 'running', runStatus: 'cancelling' });

    await runner.call(`runs/${other?.runId ?? ''}/finish`, { status: 'cancelled' });
    await advance();
    detail = await detailOf(id);
    expect(detail.flowRun).toMatchObject({
      status: 'failed',
      error: 'El paso "uno" falló: sin red',
    });
    expect(stepOf(detail, 'dos').status).toBe('cancelled');
    expect(stepOf(detail, 'fin').status).toBeNull();
  });

  it('candado de escritura: dos pasos que escriben no corren a la vez aunque se abran juntos', async () => {
    const id = await launch(parallel());
    // El validador no deja guardar esto; se fuerza en la base para probar el candado del motor.
    const [flowRun] = await ctx.database.db.select().from(flowRuns).where(eq(flowRuns.id, id));
    const definition = parallel();
    for (const step of definition.steps) {
      if (step.key === 'uno' || step.key === 'dos') {
        Object.assign(step.config, { repoAccess: 'write' });
      }
    }
    await ctx.database.db
      .update(flowVersions)
      .set({ definition: definition as never })
      .where(eq(flowVersions.id, flowRun?.flowVersionId ?? ''));

    const runner = await createRunner();
    await runner.work({});
    await advance();
    let detail = await detailOf(id);
    expect(stepOf(detail, 'uno').status).toBe('running');
    expect(stepOf(detail, 'dos').status).toBeNull();
    await advance();
    expect(await runsOf(id)).toHaveLength(2);

    await runner.work({});
    await advance();
    detail = await detailOf(id);
    expect(stepOf(detail, 'uno').status).toBe('succeeded');
    expect(stepOf(detail, 'dos').status).toBe('running');
    expect(stepOf(detail, 'fin').status).toBeNull();
  });

  it('dos pasadas del motor a la vez no arrancan dos veces el mismo paso', async () => {
    const id = await launch(threeSteps());
    const runner = await createRunner();
    await runner.work({ output: { tipo: 'bug' } });

    const results = await Promise.all(
      Array.from({ length: 6 }, () => advanceFlowRuns(ctx.database.db)),
    );
    expect(results.flatMap((result) => result.errors)).toEqual([]);
    expect(await runsOf(id)).toHaveLength(2);
    const steps = await ctx.database.db
      .select({ key: flowRunSteps.stepKey })
      .from(flowRunSteps)
      .where(eq(flowRunSteps.flowRunId, id));
    expect(steps.map((step) => step.key).sort()).toEqual(['arreglar', 'clasificar', 'decidir']);
  });

  it('una pasada no toca un flujo que otra tiene tomado', async () => {
    const id = await launch(threeSteps());
    const { db } = ctx.database;
    await db.transaction(async (tx) => {
      await tx.select().from(flowRuns).where(eq(flowRuns.id, id)).for('update');
      expect(await advanceFlowRun(db, id)).toBeNull();
    });
    expect((await advanceFlowRun(db, id))?.status).toBe('running');
  });
});

describe('cancelar', () => {
  it('con el paso en un runner: cancela su ejecución y el flujo se cierra cuando esta termina', async () => {
    const id = await launch(threeSteps());
    const runner = await createRunner();
    const job = await runner.claim();
    await runner.call(`runs/${job?.runId ?? ''}/started`);

    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs/${id}/cancel`,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(flowRunResponseSchema.parse(response.json()).flowRun.status).toBe('cancelling');
    const [run] = await ctx.database.db
      .select()
      .from(runs)
      .where(eq(runs.id, job?.runId ?? ''));
    expect(run?.status).toBe('cancelling');
    // El runner se entera en su latido.
    const beat = await runner.call('heartbeat', { activeRunIds: [job?.runId] });
    expect(beat.json<{ stop: string[] }>().stop).toEqual([job?.runId]);

    // Mientras el runner no confirme, el flujo sigue cancelando: puede haber un sandbox vivo.
    await advance();
    expect((await detailOf(id)).flowRun.status).toBe('cancelling');
    // Pedirlo otra vez no cambia nada ni se audita dos veces.
    await operador.request({ method: 'POST', url: `${ctx.projectApi}/flow-runs/${id}/cancel` });

    await runner.call(`runs/${job?.runId ?? ''}/finish`, { status: 'cancelled' });
    await advance();
    const detail = await detailOf(id);
    expect(detail.flowRun).toMatchObject({ status: 'cancelled', error: null });
    expect(stepOf(detail, 'clasificar')).toMatchObject({
      status: 'cancelled',
      runStatus: 'cancelled',
    });
    expect(stepOf(detail, 'decidir').status).toBeNull();

    const audits = await ctx.database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits.map((audit) => audit.action).sort()).toEqual([
      'flow_run.cancel',
      'flow_run.create',
    ]);
    expect(audits.find((audit) => audit.action === 'flow_run.cancel')).toMatchObject({
      actorUserId: operador.user.id,
      details: { from: 'running' },
    });
  });

  it('mientras el sandbox se prepara: la ejecución reclamada se cancela y no arranca nada más', async () => {
    const id = await launch(threeSteps());
    const runner = await createRunner();
    const job = await runner.claim(); // `preparing`: el runner todavía crea el sandbox

    await operador.request({ method: 'POST', url: `${ctx.projectApi}/flow-runs/${id}/cancel` });
    // Al avisar que el sandbox está listo, el runner recibe la orden de detenerse.
    const started = await runner.call(`runs/${job?.runId ?? ''}/started`);
    expect(started.json()).toMatchObject({ status: 'cancelling', stop: true });
    await runner.call(`runs/${job?.runId ?? ''}/finish`, { status: 'cancelled' });
    await advance();

    expect((await detailOf(id)).flowRun.status).toBe('cancelled');
    expect(await runner.claim()).toBeNull();
    expect(await runsOf(id)).toHaveLength(1);
  });

  it('con el paso todavía en cola, se cancela en el acto', async () => {
    const id = await launch(threeSteps());
    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs/${id}/cancel`,
    });
    expect(flowRunResponseSchema.parse(response.json()).flowRun.status).toBe('cancelled');
    const [step] = await runsOf(id);
    expect(step?.run.status).toBe('cancelled');

    const again = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs/${id}/cancel`,
    });
    expect(again.statusCode).toBe(409);
  });

  it('cancelar la ejecución de un paso por su cuenta cancela el flujo', async () => {
    const id = await launch(threeSteps());
    const [step] = await runsOf(id);
    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${step?.run.id ?? ''}/cancel`,
    });
    expect(response.statusCode).toBe(200);
    await advance();

    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('cancelled');
    expect(detail.events.map((event) => event.payload.status)).toContain('cancelling');
  });

  it('un lector no puede lanzar ni cancelar, y sí consultar', async () => {
    const face = await faceAgentWith(threeSteps());
    const denied = await lector.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs`,
      payload: { agentId: face.agentId, instruction: 'hola' },
    });
    expect(denied.statusCode).toBe(403);
    const id = flowRunResponseSchema.parse((await launchRaw(face.agentId)).json()).flowRun.id;
    const cancel = await lector.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs/${id}/cancel`,
    });
    expect(cancel.statusCode).toBe(403);
    expect((await detailOf(id)).flowRun.status).toBe('running');

    const list = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flow-runs?agentId=${face.agentId}`,
    });
    expect(flowRunListResponseSchema.parse(list.json()).flowRuns.map((row) => row.id)).toEqual([
      id,
    ]);
    const missing = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flow-runs/00000000-0000-4000-8000-000000000000`,
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe('buscar en la lista', () => {
  const listOf = async (query: string, as: LoggedIn = lector): Promise<string[]> => {
    const response = await as.request({
      method: 'GET',
      url: `${ctx.projectApi}/flow-runs?${query}`,
    });
    expect(response.statusCode, response.body).toBe(200);
    return flowRunListResponseSchema.parse(response.json()).flowRuns.map((row) => row.id);
  };

  it('encuentra por la clave del caso, el branch con y sin prefijo, el id y el título', async () => {
    const first = await launch(threeSteps(), 'BUS-69');
    const second = await launch(threeSteps(), 'BUS-70');
    await advance();
    await ctx.database.db
      .update(flowRunSteps)
      .set({ output: { titulo: 'Cambiar el correo con segundo factor' } })
      .where(eq(flowRunSteps.flowRunId, first));
    const branch = (await detailOf(first)).flowRun.branchName;

    expect(await listOf('q=bus-69')).toEqual([first]);
    expect(await listOf(`q=${encodeURIComponent(branch)}`)).toEqual([first]);
    expect(await listOf(`q=${encodeURIComponent(branch.replace('code-mill/', ''))}`)).toEqual([
      first,
    ]);
    expect(await listOf(`q=${second.slice(0, 8)}`)).toEqual([second]);
    expect(await listOf(`q=${encodeURIComponent('SEGUNDO factor')}`)).toEqual([first]);
    expect(await listOf('q=BUS-99')).toEqual([]);
    expect((await detailOf(first)).flowRun.caseTitle).toBe('Cambiar el correo con segundo factor');
    expect((await detailOf(second)).flowRun.caseTitle).toBeNull();
  });

  it('un comodín de LIKE escrito por la persona se busca tal cual', async () => {
    const id = await launch(threeSteps(), 'COMODIN_100%');
    expect(await listOf(`q=${encodeURIComponent('100%')}`)).toEqual([id]);
    expect(await listOf(`q=${encodeURIComponent('%')}`)).toEqual([id]);
    expect(await listOf(`q=${encodeURIComponent('COMODIN_1')}`)).toEqual([id]);
    expect(await listOf(`q=${encodeURIComponent('COMODIN-1')}`)).toEqual([]);
  });

  it('latestPerCase deja solo la corrida más reciente de cada pedido', async () => {
    const older = await launch(threeSteps(), 'CASO-REP');
    const newer = await launch(threeSteps(), ' caso-rep ');
    const other = await launch(threeSteps(), 'CASO-OTRO');
    const all = await listOf('q=CASO-&limit=50');
    expect(all).toEqual(expect.arrayContaining([older, newer, other]));
    const latest = await listOf('q=CASO-&latestPerCase=true');
    expect(latest).toEqual(expect.arrayContaining([newer, other]));
    expect(latest).not.toContain(older);
  });

  it('no encuentra corridas de otro proyecto', async () => {
    const id = await launch(threeSteps(), 'AISLADA-1');
    const foreign = await ctx.loginAs('lector', { projectId: ctx.otherProjectId });
    const response = await foreign.request({
      method: 'GET',
      url: `${ctx.otherProjectApi}/flow-runs?q=AISLADA-1`,
    });
    expect(flowRunListResponseSchema.parse(response.json()).flowRuns).toEqual([]);
    expect(await listOf('q=AISLADA-1')).toEqual([id]);
  });

  it('rechaza una búsqueda demasiado larga', async () => {
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flow-runs?q=${'a'.repeat(101)}`,
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('paso Revisión', () => {
  /** Un autor que escribe, su revisor y un paso final que solo corre si la revisión deja seguir. */
  const reviewed = (maxRounds = 2, extra: Record<string, unknown> = {}) => ({
    steps: [
      {
        key: 'hacer',
        type: 'agent',
        config: { agent: 'constructor', repoAccess: 'write' },
        next: ['revisar'],
      },
      {
        key: 'revisar',
        name: 'Revisar el cambio',
        type: 'review',
        config: { agent: 'clasificador', reviews: 'hacer', maxRounds },
        next: ['cerrar'],
      },
      {
        key: 'cerrar',
        type: 'agent',
        config: { agent: 'arreglador' },
        inputs: { outputs: [{ step: 'revisar' }] },
      },
    ],
    ...extra,
  });
  const observed = (...observaciones: string[]) => ({ veredicto: 'observaciones', observaciones });
  const approved = { veredicto: 'aprobado', observaciones: [] };

  const rowsOf = async (flowRunId: string) =>
    (
      await ctx.database.db
        .select()
        .from(flowRunSteps)
        .where(eq(flowRunSteps.flowRunId, flowRunId))
        .orderBy(asc(flowRunSteps.stepKey), asc(flowRunSteps.iteration))
    ).map((row) => [row.stepKey, row.iteration, row.type, row.status]);

  it('con observaciones vuelve al autor y revisa otra vez: aprueba a la segunda', async () => {
    const id = await launch(reviewed());
    const runner = await createRunner();
    const branch = (await detailOf(id)).flowRun.branchName;

    const first = await runner.work({ costUsd: 0.2 });
    expect(first).toMatchObject({ agentName: 'constructor', repoAccess: 'write' });
    await advance();

    // La revisión corre con su agente, solo lee y deja la salida fija.
    const review1 = await runner.work({
      output: { ...observed('Falta la prueba del caso vacío', 'Sobra el console.log'), nota: 'x' },
      costUsd: 0.05,
    });
    expect(review1).toMatchObject({
      agentName: 'clasificador',
      repoAccess: 'read',
      workBranch: branch,
      structuredOutput: true,
    });
    expect(review1.prompt.startsWith('Eres clasificador.')).toBe(true);
    expect(review1.prompt).toContain('/home/agent/salida/salida.json');
    expect(review1.prompt).toContain('"veredicto"');
    expect(review1.prompt).toContain('"aprobado"');
    const asked = review1.prompt.slice(review1.prompt.indexOf('<pedido>'));
    expect(asked).toContain('Pedido original de la persona:\n\nEl botón de pagar no responde');
    expect(asked).toContain('Revisas el trabajo del paso "hacer"');
    expect(asked).toContain('Es la vuelta 1 de 2');
    await advance();

    // El paso final no arrancó: el trabajo volvió a su autor, con las observaciones como dato.
    let detail = await detailOf(id);
    expect(stepOf(detail, 'cerrar').status).toBeNull();
    expect(stepOf(detail, 'hacer')).toMatchObject({ status: 'running', runStatus: 'queued' });
    const second = await runner.work({ costUsd: 0.3 });
    expect(second).toMatchObject({ agentName: 'constructor', repoAccess: 'write' });
    expect(second.workBranch).toBe(branch);
    expect(second.runId).not.toBe(first.runId);
    const redo = second.prompt.slice(second.prompt.indexOf('<pedido>'));
    expect(redo).toContain('Pedido original de la persona:\n\nEl botón de pagar no responde');
    expect(redo).toContain('la revisión "revisar" (vuelta 1 de 2) dejó estas observaciones');
    expect(redo).toContain('1. Falta la prueba del caso vacío\n2. Sobra el console.log');
    expect(second.prompt.indexOf('Falta la prueba')).toBeGreaterThan(
      second.prompt.indexOf('<pedido>'),
    );
    await advance();

    const review2 = await runner.work({ output: approved, costUsd: 0.05 });
    expect(review2).toMatchObject({ agentName: 'clasificador', repoAccess: 'read' });
    const again = review2.prompt.slice(review2.prompt.indexOf('<pedido>'));
    expect(again).toContain('Es la vuelta 2 de 2');
    expect(again).toContain('1. Falta la prueba del caso vacío\n2. Sobra el console.log');
    await advance();

    // Aprobada, el flujo sigue; quien venga después recibe la salida de la última vuelta.
    const last = await runner.work({});
    expect(last.agentName).toBe('arreglador');
    expect(last.prompt).toContain('Salida del paso "revisar" (JSON):');
    expect(last.prompt).toContain('"veredicto": "aprobado"');
    expect((await advance()).finished).toBe(1);

    expect(await rowsOf(id)).toEqual([
      ['cerrar', 1, 'agent', 'succeeded'],
      ['hacer', 1, 'agent', 'succeeded'],
      ['hacer', 2, 'agent', 'succeeded'],
      ['revisar', 1, 'review', 'succeeded'],
      ['revisar', 2, 'review', 'succeeded'],
    ]);
    // Cada vuelta del autor es otra ejecución que escribe en el mismo branch; el revisor solo lee.
    expect(
      (await runsOf(id)).map(({ run, stepKey }) => [stepKey, run.repoAccess, run.workBranch]),
    ).toEqual([
      ['hacer', 'write', branch],
      ['revisar', 'read', branch],
      ['hacer', 'write', branch],
      ['revisar', 'read', branch],
      ['cerrar', 'read', branch],
    ]);

    detail = await detailOf(id);
    expect(detail.flowRun).toMatchObject({ status: 'succeeded', error: null });
    expect(detail.flowRun.costUsd).toBeCloseTo(0.6, 6);
    const review = stepOf(detail, 'revisar');
    expect(review).toMatchObject({
      status: 'succeeded',
      agentName: 'clasificador',
      repoAccess: 'read',
      maxRounds: 2,
      reviewQuestion: null,
      runId: review2.runId,
      output: approved,
    });
    expect(review.costUsd).toBeCloseTo(0.1, 6);
    expect(review.rounds.map((round) => [round.iteration, round.status, round.output])).toEqual([
      [
        1,
        'succeeded',
        observed('Falta la prueba del caso vacío', 'Sobra el console.log'), // sin el campo de más
      ],
      [2, 'succeeded', approved],
    ]);
    const author = stepOf(detail, 'hacer');
    expect(author.costUsd).toBeCloseTo(0.5, 6);
    expect(author.rounds.map((round) => [round.iteration, round.runId])).toEqual([
      [1, first.runId],
      [2, second.runId],
    ]);
    expect(author.rounds[1]?.input).toMatchObject({
      review: {
        step: 'revisar',
        round: 1,
        maxRounds: 2,
        observations: ['Falta la prueba del caso vacío', 'Sobra el console.log'],
      },
    });
    // La bitácora distingue las vueltas y deja el veredicto de cada una.
    const stepEvents = detail.events
      .filter((event) => event.type === 'step' && event.payload.status === 'succeeded')
      .map(({ payload }) => [payload.step, payload.iteration ?? 1, payload.verdict ?? null]);
    expect(stepEvents).toEqual([
      ['hacer', 1, null],
      ['revisar', 1, 'observaciones'],
      ['hacer', 2, null],
      ['revisar', 2, 'aprobado'],
      ['cerrar', 1, null],
    ]);
  });

  it('una revisión que aprueba a la primera no da vueltas', async () => {
    const id = await launch(reviewed());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    await runner.work({ output: approved });
    await advance();
    expect((await runner.work({})).agentName).toBe('arreglador');
    await advance();
    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('succeeded');
    expect(stepOf(detail, 'hacer').rounds).toHaveLength(1);
    expect(stepOf(detail, 'revisar').rounds).toHaveLength(1);
  });

  it('un revisor que nunca aprueba: al llegar al máximo, un flujo del panel falla con ese motivo', async () => {
    const id = await launch(reviewed());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    await runner.work({ output: observed('Primera') });
    await advance();
    await runner.work({});
    await advance();
    await runner.work({ output: observed('Sigue faltando la prueba') });
    const result = await advance();
    expect(result.finished).toBe(1);

    // No hubo tercera vuelta del autor ni corrió lo que seguía.
    expect(await ctx.database.db.select().from(runs)).toHaveLength(4);
    expect(await rowsOf(id)).toEqual([
      ['hacer', 1, 'agent', 'succeeded'],
      ['hacer', 2, 'agent', 'succeeded'],
      ['revisar', 1, 'review', 'succeeded'],
      ['revisar', 2, 'review', 'succeeded'],
      ['revisar', 3, 'question', 'failed'],
    ]);
    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toBe(
      'El paso "revisar" falló: La revisión "revisar" llegó a su máximo de 2 vueltas y todavía tiene observaciones, y no hay un hilo de Slack donde preguntar si se sigue: este flujo no se lanzó desde Slack',
    );
    const review = stepOf(detail, 'revisar');
    expect(review.rounds).toHaveLength(2);
    expect(review.reviewQuestion).toMatchObject({
      status: 'failed',
      input: {
        text: expect.stringContaining('• Sigue faltando la prueba') as string,
        options: [
          { value: 'seguir', label: 'Seguir' },
          { value: 'cancelar', label: 'Cancelar' },
        ],
      },
    });
    expect(stepOf(detail, 'cerrar').status).toBeNull();
  });

  it('con una sola vuelta de máximo, las primeras observaciones ya no vuelven al autor', async () => {
    const id = await launch(reviewed(1));
    const runner = await createRunner();
    await runner.work({});
    await advance();
    await runner.work({ output: observed('No compila') });
    await advance();
    expect(await ctx.database.db.select().from(runs)).toHaveLength(2);
    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toContain('llegó a su máximo de 1 vuelta y todavía');
  });

  it('la salida del revisor se valida: sin veredicto válido, o con "observaciones" vacías, el paso falla', async () => {
    const runner = await createRunner();
    const invalid = await launch(reviewed());
    await runner.work({});
    await advance();
    await runner.work({ output: { veredicto: 'casi', observaciones: [] } });
    await advance();
    let detail = await detailOf(invalid);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toMatch(
      /El paso "revisar" falló: Salida estructurada inválida \(salida\.json\)/,
    );

    const empty = await launch(reviewed());
    await runner.work({});
    await advance();
    await runner.work({ output: observed() });
    await advance();
    detail = await detailOf(empty);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toBe(
      'El paso "revisar" falló: La revisión dio el veredicto "observaciones" sin dejar ninguna observación',
    );
    // Sin observaciones no hay vuelta del autor.
    expect(stepOf(detail, 'hacer').rounds).toHaveLength(1);
  });

  it('si el autor falla en su segunda vuelta, el flujo falla y no se vuelve a revisar', async () => {
    const id = await launch(reviewed(3));
    const runner = await createRunner();
    await runner.work({});
    await advance();
    await runner.work({ output: observed('Falta la prueba') });
    await advance();
    await runner.work({ status: 'failed', error: 'El motor se cayó' });
    await advance();
    const detail = await detailOf(id);
    expect(detail.flowRun).toMatchObject({
      status: 'failed',
      error: 'El paso "hacer" falló: El motor se cayó',
    });
    expect(stepOf(detail, 'hacer')).toMatchObject({ status: 'failed' });
    expect(stepOf(detail, 'revisar').rounds).toHaveLength(1);
  });

  it('cancelar durante la vuelta del autor cancela su ejecución y cierra el flujo', async () => {
    const id = await launch(reviewed(3));
    const runner = await createRunner();
    await runner.work({});
    await advance();
    await runner.work({ output: observed('Falta la prueba') });
    await advance();
    const cancelled = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs/${id}/cancel`,
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    // La segunda vuelta estaba en cola: se cancela en el acto.
    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('cancelled');
    expect(stepOf(detail, 'hacer').rounds.map((round) => round.status)).toEqual([
      'succeeded',
      'cancelled',
    ]);
  });

  it('el tope de costo también frena las vueltas', async () => {
    const id = await launch(reviewed(3, { maxCostUsd: 1 }));
    const runner = await createRunner();
    await runner.work({ costUsd: 0.9 });
    await advance();
    await runner.work({ output: observed('Falta la prueba'), costUsd: 0.2 });
    await advance();
    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toMatch(/llegó a su tope de costo/);
    expect(stepOf(detail, 'hacer').rounds).toHaveLength(1);
  });

  it('otra instancia de la aplicación retoma las vueltas donde estaban', async () => {
    const id = await launch(reviewed());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    await runner.work({ output: observed('Falta la prueba') });

    // La aplicación "se reinicia" con la revisión ya cerrada y la vuelta del autor sin arrancar.
    const restarted = await buildApp({
      db: ctx.database.db,
      secretsKey: randomBytes(32),
      artifactsDir: '/tmp',
      pingDatabase: () => ctx.database.ping(),
    });
    const stop = startFlowEngine(ctx.database.db, restarted.log);
    try {
      await expect
        .poll(async () => stepOf(await detailOf(id), 'hacer').rounds.length, {
          timeout: 10_000,
          interval: 200,
        })
        .toBe(2);
    } finally {
      stop();
      await restarted.close();
    }
    const second = await runner.work({});
    expect(second.prompt).toContain('1. Falta la prueba');
    await advance();
    await runner.work({ output: approved });
    await advance();
    expect(await rowsOf(id)).toEqual([
      ['cerrar', 1, 'agent', 'running'],
      ['hacer', 1, 'agent', 'succeeded'],
      ['hacer', 2, 'agent', 'succeeded'],
      ['revisar', 1, 'review', 'succeeded'],
      ['revisar', 2, 'review', 'succeeded'],
    ]);
  });

  it('no se puede guardar una Revisión cuyo autor no escribe', async () => {
    const definition = reviewed();
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: {
        name: `flujo-lector-${(counter += 1)}`,
        definition: {
          steps: [
            { ...definition.steps[0], config: { agent: 'constructor' } },
            ...definition.steps.slice(1),
          ],
        },
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: string }>().error).toMatch(
      /Paso "revisar" \(config\.reviews\): Revisa "hacer", que no escribe/,
    );
  });
});

describe('tiempos y costo', () => {
  it('al vencer el tiempo del flujo cancela el paso en marcha y queda timed_out', async () => {
    const before = Date.now();
    const id = await launch(threeSteps({ maxDurationSeconds: 600 }));
    const detail = await detailOf(id);
    const seconds = (detail.flowRun.deadlineAt.getTime() - before) / 1000;
    expect(seconds).toBeGreaterThan(590);
    expect(seconds).toBeLessThan(610);

    const runner = await createRunner();
    const job = await runner.claim();
    await runner.call(`runs/${job?.runId ?? ''}/started`);

    // Antes de la hora no pasa nada.
    await advanceFlowRuns(ctx.database.db, new Date(before + 500_000));
    expect((await detailOf(id)).flowRun.status).toBe('running');

    const late = new Date(before + 700_000);
    await advanceFlowRuns(ctx.database.db, late);
    const [run] = await ctx.database.db
      .select()
      .from(runs)
      .where(eq(runs.id, job?.runId ?? ''));
    expect(run?.status).toBe('cancelling');
    expect((await detailOf(id)).flowRun.status).toBe('running');

    await runner.call(`runs/${job?.runId ?? ''}/finish`, { status: 'cancelled' });
    await advanceFlowRuns(ctx.database.db, late);
    expect((await detailOf(id)).flowRun).toMatchObject({
      status: 'timed_out',
      error: 'El flujo superó su tiempo máximo',
    });
  });

  it('sin tiempo en la definición, el flujo tiene un día', async () => {
    const before = Date.now();
    const id = await launch(threeSteps());
    const hours = ((await detailOf(id)).flowRun.deadlineAt.getTime() - before) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);
  });

  it('un paso que supera su propio tiempo hace fallar el flujo', async () => {
    const id = await launch(threeSteps());
    const runner = await createRunner();
    await runner.work({ status: 'timed_out', error: 'Superó el tiempo máximo de 900 s' });
    await advance();
    expect((await detailOf(id)).flowRun).toMatchObject({
      status: 'failed',
      error: 'El paso "clasificar" superó su tiempo máximo',
    });
  });

  it('al llegar al tope de costo no arranca el paso siguiente', async () => {
    const id = await launch(threeSteps({ maxCostUsd: 0.5 }));
    const runner = await createRunner();
    await runner.work({ output: { tipo: 'bug' }, costUsd: 0.2 });
    await advance();
    // Debajo del tope sigue; el segundo paso lo supera, pero no se corta a la mitad.
    await runner.work({ costUsd: 0.45 });
    await advance();

    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.maxCostUsd).toBe(0.5);
    expect(detail.flowRun.costUsd).toBeCloseTo(0.65, 6);
    expect(detail.flowRun.error).toBe(
      'El flujo llegó a su tope de costo (US$ 0.65 de US$ 0.50) y no arrancó más pasos',
    );
    expect(stepOf(detail, 'arreglar').status).toBe('succeeded');
    expect(stepOf(detail, 'documentar').status).toBeNull();
    expect(await runsOf(id)).toHaveLength(2);
  });

  it('pasar el tope en el último paso no hace fallar un flujo que ya terminó', async () => {
    const id = await launch({
      steps: [{ key: 'solo', type: 'agent', config: { agent: 'constructor' } }],
      maxCostUsd: 0.1,
    });
    const runner = await createRunner();
    await runner.work({ costUsd: 3 });
    await advance();
    expect((await detailOf(id)).flowRun).toMatchObject({ status: 'succeeded', costUsd: 3 });
  });
});

describe('reinicio de app', () => {
  it('otra instancia de la aplicación retoma el flujo donde estaba', async () => {
    const id = await launch(threeSteps());
    const first = await createRunner();
    const job = await first.claim();
    await first.call(`runs/${job?.runId ?? ''}/started`);

    // La aplicación "se reinicia": otra instancia sobre la misma base, sin nada en memoria.
    const restarted = await buildApp({
      db: ctx.database.db,
      secretsKey: randomBytes(32),
      artifactsDir: '/tmp',
      pingDatabase: () => ctx.database.ping(),
    });
    const stop = startFlowEngine(ctx.database.db, restarted.log);
    try {
      const finished = await restarted.inject({
        method: 'POST',
        url: `/api/runner/runs/${job?.runId ?? ''}/finish`,
        headers: { authorization: `Bearer ${first.token}` },
        payload: { status: 'succeeded', output: JSON.stringify({ tipo: 'feature' }) },
      });
      expect(finished.statusCode, finished.body).toBe(200);

      // El motor avanza solo, por sondeo: nadie le avisa de que la ejecución terminó.
      await expect
        .poll(async () => stepOf(await detailOf(id), 'construir').status, {
          timeout: 10_000,
          interval: 200,
        })
        .toBe('running');
    } finally {
      stop();
      await restarted.close();
    }
    expect(stepOf(await detailOf(id), 'decidir').output).toMatchObject({ branch: 1 });
  });
});

describe('lo que no se puede lanzar', () => {
  it('un agente sin flujo asignado', async () => {
    const response = await launchRaw(agentId('constructor'));
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: string }>().error).toMatch(/no tiene un flujo asignado/);
  });

  it('un flujo inactivo', async () => {
    const face = await faceAgentWith(threeSteps());
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${face.flowId}`,
      payload: { active: false },
    });
    const response = await launchRaw(face.agentId);
    expect(response.statusCode).toBe(409);
    expect(response.json<{ error: string }>().error).toMatch(/está inactivo/);
  });

  it('un flujo cuyo agente se desactivó después de guardarlo', async () => {
    const name = `temporal-${(counter += 1)}`;
    const created = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: { name, ...agentPayload(name) },
    });
    const temporalId = created.json<{ agentId: string }>().agentId;
    const face = await faceAgentWith({
      steps: [{ key: 'hacer', type: 'agent', config: { agent: name } }],
    });
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${temporalId}`,
      payload: { active: false },
    });

    const response = await launchRaw(face.agentId);
    expect(response.statusCode).toBe(409);
    expect(response.json<{ error: string }>().error).toContain(`El agente "${name}" está inactivo`);
  });

  it('si un agente se desactiva a mitad del flujo, su paso falla con ese motivo', async () => {
    const name = `fugaz-${(counter += 1)}`;
    const created = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: { name, ...agentPayload(name) },
    });
    const fugazId = created.json<{ agentId: string }>().agentId;
    const id = await launch({
      steps: [
        { key: 'antes', type: 'agent', config: { agent: 'constructor' }, next: ['despues'] },
        { key: 'despues', type: 'agent', config: { agent: name } },
      ],
    });
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${fugazId}`,
      payload: { active: false },
    });
    const runner = await createRunner();
    await runner.work({});
    await advance();

    const detail = await detailOf(id);
    expect(detail.flowRun).toMatchObject({
      status: 'failed',
      error: `El paso "despues" falló: El agente ${name} está inactivo`,
    });
    expect(stepOf(detail, 'despues')).toMatchObject({ status: 'failed', runId: null });
  });

  it('un paso cuyo agente usa MCP en un proyecto sin ese host falla con el host que falta, y el flujo termina', async () => {
    const secret = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/secrets`,
      payload: { name: `token-mcp-${(counter += 1)}`, value: 'valor-del-token' },
    });
    const secretId = secret.json<{ secret: { id: string } }>().secret.id;
    const name = `con-mcp-${(counter += 1)}`;
    const created = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: {
        name,
        ...agentPayload(name),
        mcpServers: [
          {
            name: 'figma',
            type: 'http',
            url: 'https://mcp.sin-permiso.example.com/mcp',
            headers: [{ name: 'Authorization', secretId, prefix: 'Bearer ' }],
          },
        ],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = await launch({ steps: [{ key: 'unico', type: 'agent', config: { agent: name } }] });
    await advance();

    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('failed');
    expect(detail.flowRun.error).toContain('mcp.sin-permiso.example.com (figma)');
    expect(detail.flowRun.error).not.toContain('valor-del-token');
    expect(stepOf(detail, 'unico')).toMatchObject({ status: 'failed', runId: null });
  });
});

describe('vista previa de un paso', () => {
  it('arma el prompt con las mismas piezas que la ejecución', async () => {
    const face = await faceAgentWith(threeSteps());
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/arreglar/preview`,
    });
    expect(response.statusCode, response.body).toBe(200);
    const preview = flowStepPreviewResponseSchema.parse(response.json());
    expect(preview).toMatchObject({
      step: 'arreglar',
      agentName: 'arreglador',
      repoAccess: 'write',
      problems: [],
    });
    expect(preview.prompt.startsWith('Eres arreglador.')).toBe(true);
    expect(preview.prompt).toContain('code-mill/<id>');
    expect(preview.prompt).toContain('(aquí va el pedido de quien lanza el flujo)');
    expect(preview.prompt).toContain('Salida del paso "clasificar" (JSON):');
    expect(preview.prompt).toContain('"resumen": "texto"');

    // Lo que ve la vista previa es lo que recibe el runner, salvo el pedido y las salidas.
    const id = flowRunResponseSchema.parse((await launchRaw(face.agentId, 'PEDIDO')).json()).flowRun
      .id;
    const runner = await createRunner();
    await runner.work({ output: { tipo: 'bug', resumen: 'texto' } });
    await advance();
    const job = await runner.claim();
    const branch = (await detailOf(id)).flowRun.branchName;
    expect(job?.prompt).toBe(
      preview.prompt
        .replace('code-mill/<id>', branch)
        .replace('(aquí va el pedido de quien lanza el flujo)', 'PEDIDO'),
    );
  });

  it('la del primer paso muestra la nota de la salida y sus skills', async () => {
    const face = await faceAgentWith(threeSteps());
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/clasificar/preview`,
    });
    const preview = flowStepPreviewResponseSchema.parse(response.json());
    expect(preview.prompt).toContain('/home/agent/salida/salida.json');
    expect(preview.skills).toEqual([{ name: 'clasificar', version: expect.any(Number) as number }]);
  });

  it('la del borrador del diseñador, sin guardar, es la misma que la de la versión guardada', async () => {
    const face = await faceAgentWith(threeSteps());
    const saved = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/arreglar/preview`,
    });
    const draft = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/preview`,
      payload: { definition: threeSteps(), step: 'arreglar' },
    });
    expect(draft.statusCode, draft.body).toBe(200);
    expect(flowStepPreviewResponseSchema.parse(draft.json())).toEqual(
      flowStepPreviewResponseSchema.parse(saved.json()),
    );

    // Un borrador con problemas se ve igual, con sus problemas al lado.
    const defined = threeSteps();
    const withLoose = {
      steps: [
        ...defined.steps,
        { key: 'suelto', type: 'agent', config: { agent: 'clasificador' } },
      ],
    };
    const loose = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/preview`,
      payload: { definition: withLoose, step: 'arreglar' },
    });
    expect(loose.statusCode, loose.body).toBe(200);
    expect(flowStepPreviewResponseSchema.parse(loose.json()).problems).toMatchObject([
      { code: 'unreachable', step: 'suelto' },
    ]);

    // Sin la forma esperada no hay vista previa; tampoco de un paso que no corre un agente.
    for (const payload of [
      { definition: { steps: [{ key: 'X', type: 'agent' }] }, step: 'arreglar' },
      { definition: threeSteps(), step: 'decidir' },
    ]) {
      const response = await admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/flows/preview`,
        payload,
      });
      expect(response.statusCode, response.body).toBe(400);
    }
    const missing = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/preview`,
      payload: { definition: threeSteps(), step: 'no-existe' },
    });
    expect(missing.statusCode).toBe(404);
    // Solo quien edita borradores: los demás ven la de la versión guardada.
    const reader = await lector.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/preview`,
      payload: { definition: threeSteps(), step: 'arreglar' },
    });
    expect(reader.statusCode).toBe(403);
  });

  it('la de una Revisión es el prompt de su primera vuelta, el mismo que recibe el runner', async () => {
    const definition = {
      steps: [
        {
          key: 'hacer',
          type: 'agent',
          config: { agent: 'constructor', repoAccess: 'write' },
          next: ['revisar'],
        },
        {
          key: 'revisar',
          type: 'review',
          config: { agent: 'clasificador', reviews: 'hacer', maxRounds: 2 },
        },
      ],
    };
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/preview`,
      payload: { definition, step: 'revisar' },
    });
    expect(response.statusCode, response.body).toBe(200);
    const preview = flowStepPreviewResponseSchema.parse(response.json());
    expect(preview).toMatchObject({ agentName: 'clasificador', repoAccess: 'read' });
    expect(preview.prompt).toContain('Revisas el trabajo del paso "hacer"');
    expect(preview.prompt).toContain('"veredicto"');

    const face = await faceAgentWith(definition);
    expect((await launchRaw(face.agentId, 'PEDIDO')).statusCode).toBe(201);
    const runner = await createRunner();
    await runner.work({});
    await advance();
    const job = await runner.claim();
    expect(job?.agentName).toBe('clasificador');
    expect(job?.prompt).toBe(
      preview.prompt.replace('(aquí va el pedido de quien lanza el flujo)', 'PEDIDO'),
    );
  });

  it('solo existe para pasos Agente que el flujo tiene', async () => {
    const face = await faceAgentWith(threeSteps());
    const condition = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/decidir/preview`,
    });
    expect(condition.statusCode).toBe(400);
    const missing = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/no-existe/preview`,
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe('carpeta de evidencias (evidencias del host)', () => {
  const withEvidence = () => ({
    steps: [
      {
        key: 'verificar',
        type: 'agent',
        config: { agent: 'clasificador', evidence: true },
        next: ['arreglar'],
      },
      { key: 'arreglar', type: 'agent', config: { agent: 'constructor', repoAccess: 'write' } },
    ],
  });

  it('el trabajo lleva solo el booleano y el prompt la nota con el branch base', async () => {
    await launch(withEvidence());
    await advance();
    const runner = await createRunner();
    const job = await runner.claim();
    if (job === null) throw new Error('sin trabajo');
    expect(job).toMatchObject({ repoAccess: 'read', evidence: true });
    expect(job.prompt).toContain('En /home/agent/evidencias tienes la carpeta de evidencias');
    expect(job.prompt).toContain('commit actual del branch base main');
    // Ninguna ruta del host viaja en el trabajo.
    expect(JSON.stringify(job)).not.toMatch(/RUNNER_EVIDENCE_DIR|"evidenceDir"/);
    await runner.call(`runs/${job.runId}/started`);
    await runner.call(`runs/${job.runId}/finish`, { status: 'succeeded' });
    await advance();

    // El paso que no la pide no la recibe.
    const next = await runner.claim();
    expect(next).toMatchObject({ repoAccess: 'write', evidence: false });
    expect(next?.prompt).not.toContain('/home/agent/evidencias');
  });

  it('la vista previa muestra la misma nota, con un marcador en lugar del branch base', async () => {
    const face = await faceAgentWith(withEvidence());
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/verificar/preview`,
    });
    expect(response.statusCode, response.body).toBe(200);
    const preview = flowStepPreviewResponseSchema.parse(response.json());
    expect(preview.prompt).toContain('En /home/agent/evidencias tienes la carpeta de evidencias');
    expect(preview.prompt).toContain('commit actual del branch base <branch-base>');
    expect(preview.prompt.indexOf('/home/agent/evidencias')).toBeLessThan(
      preview.prompt.indexOf('<pedido>'),
    );
    const other = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/arreglar/preview`,
    });
    expect(flowStepPreviewResponseSchema.parse(other.json()).prompt).not.toContain(
      '/home/agent/evidencias',
    );
  });
});

describe('archivos entre pasos', () => {
  const MIB = 1024 * 1024;

  /** Uno produce archivos, otro arma algo con ellos y una Entrega publica lo armado. */
  const withFiles = () => ({
    steps: [
      { key: 'producir', type: 'agent', config: { agent: 'constructor' }, next: ['armar'] },
      {
        key: 'armar',
        type: 'agent',
        config: { agent: 'arreglador' },
        inputs: { files: [{ step: 'producir' }] },
        next: ['entregar'],
      },
      {
        key: 'entregar',
        type: 'delivery',
        config: { kind: 'files', step: 'armar', text: 'Aquí está el documento.' },
      },
    ],
  });

  /** El runner reclama la ejecución en cola, sube sus artefactos y la cierra bien. */
  async function workWithFiles(
    runner: TestRunner,
    files: Record<string, string | Buffer>,
  ): Promise<RunnerJob> {
    const job = await runner.claim();
    if (job === null) throw new Error('no había ninguna ejecución en cola');
    expect((await runner.call(`runs/${job.runId}/started`)).statusCode).toBe(200);
    for (const [name, content] of Object.entries(files)) {
      const uploaded = await ctx.app.inject({
        method: 'POST',
        url: `/api/runner/runs/${job.runId}/artifacts/${name}`,
        headers: {
          authorization: `Bearer ${runner.token}`,
          'content-type': 'application/octet-stream',
        },
        payload: Buffer.from(content),
      });
      expect(uploaded.statusCode, uploaded.body).toBe(201);
    }
    expect(
      (await runner.call(`runs/${job.runId}/finish`, { status: 'succeeded' })).statusCode,
    ).toBe(200);
    return job;
  }

  const download = (runner: TestRunner, runId: string, artifactId: string) =>
    ctx.app.inject({
      method: 'GET',
      url: `/api/runner/runs/${runId}/input-files/${artifactId}`,
      headers: { authorization: `Bearer ${runner.token}` },
    });

  it('el paso siguiente recibe los archivos: en su trabajo, en su pedido y por la ruta del runner', async () => {
    const id = await launch(withFiles(), 'Arma el manual');
    const runner = await createRunner();
    const first = await workWithFiles(runner, {
      'inicio.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      'notas.md': '# Notas\n',
    });
    expect(first.inputFiles).toEqual([]);
    await advance();

    const detail = await detailOf(id);
    const produced = stepOf(detail, 'producir').files;
    expect(produced.map((file) => [file.name, file.contentType, file.sizeBytes])).toEqual([
      ['inicio.png', 'image/png', 4],
      ['notas.md', 'text/markdown; charset=utf-8', 8],
    ]);
    expect(produced.every((file) => file.runId === first.runId)).toBe(true);
    expect(stepOf(detail, 'producir').rounds[0]?.files).toEqual(produced);

    const job = await runner.claim();
    expect(job?.agentName).toBe('arreglador');
    expect(job?.inputFiles).toEqual(
      produced.map((file) => ({
        artifactId: file.id,
        step: 'producir',
        name: file.name,
        sizeBytes: file.sizeBytes,
      })),
    );
    // La nota va dentro del pedido, como dato, con la carpeta fija del sandbox.
    const request = job?.prompt.slice(job.prompt.indexOf('<pedido>')) ?? '';
    expect(request).toContain('Pedido original de la persona:\n\nArma el manual');
    expect(request).toContain('- /home/agent/insumos/producir/inicio.png (4 B)');
    expect(request).toContain('- /home/agent/insumos/producir/notas.md (8 B)');
    expect(stepOf(await detailOf(id), 'armar').input).toMatchObject({
      files: [{ step: 'producir', files: [{ name: 'inicio.png' }, { name: 'notas.md' }] }],
    });

    const runId = job?.runId ?? '';
    const got = await download(runner, runId, produced[1]?.id ?? '');
    expect(got.statusCode, got.body).toBe(200);
    expect(got.body).toBe('# Notas\n');
    expect(got.headers['content-type']).toBe('application/octet-stream');
  });

  it('el runner solo descarga los archivos elegidos para su ejecución', async () => {
    // Otro flujo, con sus propios archivos.
    const otherId = await launch(withFiles());
    const runner = await createRunner();
    await workWithFiles(runner, { 'ajeno.txt': 'de otro flujo' });
    await advance();
    const foreign = stepOf(await detailOf(otherId), 'producir').files[0]?.id ?? '';
    const otherJob = await runner.claim();
    expect(otherJob?.inputFiles.map((file) => file.name)).toEqual(['ajeno.txt']);

    const id = await launch(withFiles());
    const first = await workWithFiles(runner, { 'propio.txt': 'de este flujo' });
    await advance();
    const own = stepOf(await detailOf(id), 'producir').files[0]?.id ?? '';
    const job = await runner.claim();
    const runId = job?.runId ?? '';

    expect((await download(runner, runId, own)).body).toBe('de este flujo');
    // Un artefacto de otro flujo, o uno que no existe: 404, sin distinguir.
    expect((await download(runner, runId, foreign)).statusCode).toBe(404);
    expect((await download(runner, runId, randomUUID())).statusCode).toBe(404);
    // La ejecución que los produjo ya no está en manos de un runner.
    expect((await download(runner, first.runId, own)).statusCode).toBe(409);
    // Otro runner no puede pedirlos.
    const intruder = await createRunner();
    expect((await download(intruder, runId, own)).statusCode).toBe(409);
    // Sin token, nada.
    const anonymous = await ctx.app.inject({
      method: 'GET',
      url: `/api/runner/runs/${runId}/input-files/${own}`,
    });
    expect(anonymous.statusCode).toBe(401);
    // La ejecución de un paso de otro flujo no recibe los de este.
    expect((await download(runner, otherJob?.runId ?? '', own)).statusCode).toBe(404);
  });

  it('si el paso de origen no dejó archivos, el siguiente corre y su pedido lo dice', async () => {
    await launch(withFiles());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    const job = await runner.claim();
    expect(job?.inputFiles).toEqual([]);
    expect(job?.prompt).toContain('Archivos del paso "producir": ese paso no dejó ningún archivo.');
  });

  it('más archivos de los que admite un paso lo hacen fallar con el motivo', async () => {
    const id = await launch(withFiles());
    const runner = await createRunner();
    const first = await runner.work({});
    await ctx.database.db.insert(runArtifacts).values(
      Array.from({ length: 21 }, (_, index) => ({
        runId: first.runId,
        name: `captura-${String(index).padStart(2, '0')}.png`,
        sizeBytes: 10,
        storageKey: `${first.runId}/${randomUUID()}`,
      })),
    );
    await advance();
    const detail = await detailOf(id);
    expect(stepOf(detail, 'armar')).toMatchObject({
      status: 'failed',
      runId: null,
      error: 'El paso recibiría 21 archivos de pasos anteriores y el máximo es 20',
    });
    expect(detail.flowRun.status).toBe('failed');
    expect(await runner.claim()).toBeNull();
  });

  it('archivos que suman más del tope de tamaño lo hacen fallar con el motivo', async () => {
    const id = await launch(withFiles());
    const runner = await createRunner();
    const first = await runner.work({});
    await ctx.database.db.insert(runArtifacts).values(
      Array.from({ length: 5 }, (_, index) => ({
        runId: first.runId,
        name: `video-${index}.mp4`,
        sizeBytes: 45 * MIB,
        storageKey: `${first.runId}/${randomUUID()}`,
      })),
    );
    await advance();
    expect(stepOf(await detailOf(id), 'armar').error).toBe(
      'Los archivos que el paso recibiría de pasos anteriores pesan 225,0 MiB y el máximo es 200,0 MiB',
    );
  });

  it('en un flujo del panel, la Entrega de archivos queda en la salida del paso y el flujo termina', async () => {
    const id = await launch(withFiles());
    const runner = await createRunner();
    await workWithFiles(runner, { 'inicio.png': 'png' });
    await advance();
    const second = await workWithFiles(runner, { 'manual.md': '# Manual\n', 'portada.png': 'x' });
    await advance();

    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('succeeded');
    const delivery = stepOf(detail, 'entregar');
    expect(delivery).toMatchObject({
      status: 'succeeded',
      runId: null,
      output: { kind: 'files', step: 'armar', text: 'Aquí está el documento.' },
    });
    // Entrega lo que dejó "armar", no lo que "armar" recibió.
    expect(delivery.files.map((file) => [file.name, file.runId])).toEqual([
      ['manual.md', second.runId],
      ['portada.png', second.runId],
    ]);
  });

  it('una Entrega sin archivos que entregar falla y lo dice', async () => {
    const id = await launch(withFiles());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    await runner.work({});
    await advance();
    const detail = await detailOf(id);
    expect(stepOf(detail, 'entregar')).toMatchObject({
      status: 'failed',
      error: 'No hay archivos que entregar: el paso "armar" no dejó ninguno',
    });
    expect(detail.flowRun).toMatchObject({
      status: 'failed',
      error:
        'El paso "entregar" falló: No hay archivos que entregar: el paso "armar" no dejó ninguno',
    });
  });

  it('un archivo que supera el límite hace fallar la entrega con un mensaje claro', async () => {
    const id = await launch(withFiles());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    const second = await workWithFiles(runner, { 'manual.md': '# Manual\n' });
    await ctx.database.db.insert(runArtifacts).values({
      runId: second.runId,
      name: 'recorrido.mp4',
      sizeBytes: 61 * MIB,
      storageKey: `${second.runId}/${randomUUID()}`,
    });
    await advance();
    const detail = await detailOf(id);
    expect(stepOf(detail, 'entregar')).toMatchObject({
      status: 'failed',
      error:
        'No se entregó ningún archivo: recorrido.mp4 pesa 61,0 MiB, y el máximo por archivo es 50,0 MiB',
    });
    expect(detail.flowRun.status).toBe('failed');
  });

  it('si el paso de origen dejó un archivo que no cupo ni como artefacto, la entrega falla nombrándolo', async () => {
    const id = await launch(withFiles());
    const runner = await createRunner();
    await runner.work({});
    await advance();
    // El runner omitió un video de 61 MiB y lo dejó dicho; el resto sí subió.
    const job = await runner.claim();
    const runId = job?.runId ?? '';
    expect((await runner.call(`runs/${runId}/started`)).statusCode).toBe(200);
    const uploaded = await ctx.app.inject({
      method: 'POST',
      url: `/api/runner/runs/${runId}/artifacts/manual.md`,
      headers: {
        authorization: `Bearer ${runner.token}`,
        'content-type': 'application/octet-stream',
      },
      payload: Buffer.from('# Manual\n'),
    });
    expect(uploaded.statusCode).toBe(201);
    const logged = await runner.call(`runs/${runId}/events`, {
      firstIndex: 0,
      events: [
        {
          type: 'log',
          payload: {
            level: 'warn',
            text: 'artefacto omitido: recorrido.mp4: pesa más de 50 MiB',
            oversizedArtifact: { name: 'recorrido.mp4', sizeBytes: 61 * MIB },
          },
        },
      ],
    });
    expect(logged.statusCode, logged.body).toBe(200);
    expect((await runner.call(`runs/${runId}/finish`, { status: 'succeeded' })).statusCode).toBe(
      200,
    );
    await advance();

    const detail = await detailOf(id);
    expect(stepOf(detail, 'armar').status).toBe('succeeded');
    expect(stepOf(detail, 'entregar')).toMatchObject({
      status: 'failed',
      error:
        'No se entregó ningún archivo: recorrido.mp4 pesa 61,0 MiB, y el máximo por archivo es 50,0 MiB',
    });
    expect(detail.flowRun.status).toBe('failed');
  });

  it('con vueltas de revisión, se reciben los archivos de la última vuelta del autor', async () => {
    const id = await launch({
      steps: [
        {
          key: 'hacer',
          type: 'agent',
          config: { agent: 'constructor', repoAccess: 'write' },
          next: ['revisar'],
        },
        {
          key: 'revisar',
          type: 'review',
          config: { agent: 'clasificador', reviews: 'hacer', maxRounds: 2 },
          inputs: { files: [{ step: 'hacer' }] },
          next: ['usar'],
        },
        {
          key: 'usar',
          type: 'agent',
          config: { agent: 'arreglador' },
          inputs: { files: [{ step: 'hacer' }] },
        },
      ],
    });
    const runner = await createRunner();
    await workWithFiles(runner, { 'borrador.md': 'uno' });
    await advance();
    const review = await runner.work({
      output: { veredicto: 'observaciones', observaciones: ['Falta el título'] },
    });
    expect(review.inputFiles.map((file) => file.name)).toEqual(['borrador.md']);
    await advance();
    await workWithFiles(runner, { 'final.md': 'dos' });
    await advance();
    const again = await runner.work({ output: { veredicto: 'aprobado', observaciones: [] } });
    expect(again.inputFiles.map((file) => file.name)).toEqual(['final.md']);
    await advance();
    const job = await runner.claim();
    expect(job?.agentName).toBe('arreglador');
    expect(job?.inputFiles.map((file) => file.name)).toEqual(['final.md']);
    expect(stepOf(await detailOf(id), 'hacer').rounds.map((round) => round.files.length)).toEqual([
      1, 1,
    ]);
  });

  it('la vista previa de un paso que recibe archivos muestra la nota con un archivo de ejemplo', async () => {
    const face = await faceAgentWith(withFiles());
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${face.flowId}/steps/armar/preview`,
    });
    expect(response.statusCode, response.body).toBe(200);
    const preview = flowStepPreviewResponseSchema.parse(response.json());
    expect(preview.prompt).toContain('/home/agent/insumos/producir/archivo-de-ejemplo.png');
    expect(preview.problems).toEqual([]);
  });

  it('una imagen o un video se sirven con su tipo y por tramos, siempre como descarga', async () => {
    const id = await launch(withFiles());
    const runner = await createRunner();
    const first = await workWithFiles(runner, { 'recorrido.mp4': '0123456789' });
    await advance();
    const [file] = stepOf(await detailOf(id), 'producir').files;
    const url = `${ctx.projectApi}/runs/${first.runId}/artifacts/${file?.id ?? ''}`;

    const whole = await lector.request({ method: 'GET', url });
    expect(whole.statusCode).toBe(200);
    expect(whole.headers).toMatchObject({
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'content-length': '10',
      'x-content-type-options': 'nosniff',
    });
    expect(whole.headers['content-disposition']).toMatch(/^attachment;/);

    const part = await lector.request({ method: 'GET', url, headers: { range: 'bytes=2-5' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 2-5/10');
    expect(part.body).toBe('2345');
    const tail = await lector.request({ method: 'GET', url, headers: { range: 'bytes=-3' } });
    expect(tail.body).toBe('789');
    const outside = await lector.request({ method: 'GET', url, headers: { range: 'bytes=50-' } });
    expect(outside.statusCode).toBe(416);
    expect(outside.headers['content-range']).toBe('bytes */10');
  });
});

describe('estado del flujo', () => {
  it('solo cambia por el servicio: cada cambio deja su evento y no hay saltos inválidos', async () => {
    const id = await launch(threeSteps());
    await operador.request({ method: 'POST', url: `${ctx.projectApi}/flow-runs/${id}/cancel` });
    const detail = await detailOf(id);
    const statuses = detail.events
      .filter((event) => event.type === 'status')
      .map((event) => [event.payload.from ?? null, event.payload.status]);
    expect(statuses).toEqual([
      [null, 'running'],
      ['running', 'cancelling'],
      ['cancelling', 'cancelled'],
    ]);
    // Un flujo cerrado no vuelve a avanzar.
    await advance();
    const rows = await ctx.database.db
      .select({ status: flowRuns.status })
      .from(flowRuns)
      .where(inArray(flowRuns.id, [id]));
    expect(rows).toEqual([{ status: 'cancelled' }]);
  });
});

describe('paso Grabación', () => {
  /** Un runner con simulador: declara cupo de grabación y pide los dos tipos. */
  async function createRecorder(): Promise<
    TestRunner & { claimAny(): Promise<AnyRunnerJob | null> }
  > {
    const runner = await createRunner();
    const registered = await runner.call('register', {
      driver: 'fake',
      capacity: 8,
      recordingCapacity: 1,
    });
    expect(registered.statusCode).toBe(200);
    return {
      ...runner,
      async claimAny() {
        const response = await runner.call('claim', { kinds: ['agent', 'recording'] });
        expect(response.statusCode, response.body).toBe(200);
        return response.json<{ job: AnyRunnerJob | null }>().job;
      },
    };
  }

  async function upload(token: string, runId: string, name: string, content: string) {
    const uploaded = await ctx.app.inject({
      method: 'POST',
      url: `/api/runner/runs/${runId}/artifacts/${name}`,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
      payload: Buffer.from(content),
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
  }

  const recordAndDeliver = (test: unknown = 'movimientos/lista.yaml') => ({
    steps: [
      { key: 'grabar', type: 'recording', config: { test }, next: ['entregar'] },
      {
        key: 'entregar',
        type: 'delivery',
        config: { kind: 'files', step: 'grabar', text: 'El video de la prueba.' },
      },
    ],
  });

  const flowStatuses = async (id: string) =>
    (
      await ctx.database.db
        .select({ payload: schema.flowRunEvents.payload })
        .from(schema.flowRunEvents)
        .where(eq(schema.flowRunEvents.flowRunId, id))
        .orderBy(asc(schema.flowRunEvents.id))
    )
      .filter((event) => event.payload.step === undefined)
      .map((event) => event.payload.status);

  it('el trabajo de una grabación lleva el nombre de la cuenta de git del proyecto', async () => {
    const setAccount = async (payload: Record<string, unknown>) =>
      root.request({
        method: 'PATCH',
        url: `/api/projects/${projectId}/repos/${await ctx.defaultRepoId(projectId)}`,
        payload,
      });
    const edited = await setAccount({
      repoUrl: 'git@github.com:example/demo.git',
      gitAccount: 'banco',
    });
    expect(edited.statusCode, edited.body).toBe(200);
    try {
      await launch(recordAndDeliver());
      await advance();
      const job = await (await createRecorder()).claimAny();
      expect(job?.kind).toBe('recording');
      // Solo el nombre del perfil: la llave vive en el host del runner.
      expect(job?.project).toMatchObject({
        repoUrl: 'git@github.com:example/demo.git',
        gitAccount: 'banco',
      });
    } finally {
      const restored = await setAccount({
        repoUrl: 'https://github.com/example/demo.git',
        gitAccount: null,
      });
      expect(restored.statusCode, restored.body).toBe(200);
    }
  });

  it('graba una prueba del branch base y entrega el video y los pantallazos', async () => {
    const id = await launch(recordAndDeliver());
    await advance();

    // En cola y sin runner con simulador: el flujo espera al simulador.
    let detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('waiting_emulator');
    expect(stepOf(detail, 'grabar')).toMatchObject({ status: 'running', runStatus: 'queued' });
    const [queued] = await runsOf(id);
    expect(queued?.run).toMatchObject({
      kind: 'recording',
      agentId: null,
      agentVersionId: null,
      recordingTest: 'movimientos/lista.yaml',
      repoAccess: 'read',
      workBranch: null,
    });

    // Un runner sin cupo de grabación no la toma, ni aunque la pida.
    const plain = await createRunner();
    expect(await plain.claim()).toBeNull();
    expect(
      (await plain.call('claim', { kinds: ['recording'] })).json<{ job: unknown }>().job,
    ).toBeNull();

    const recorder = await createRecorder();
    const job = await recorder.claimAny();
    // El trabajo no trae comandos: el proyecto, el branch base y el nombre de la prueba.
    expect(job).toEqual({
      kind: 'recording',
      runId: queued?.run.id,
      attempt: 1,
      project: {
        name: 'demo',
        repoName: 'principal',
        repoUrl: 'https://github.com/example/demo.git',
        defaultBranch: 'main',
        forbiddenBranches: [],
        gitAccount: null,
      },
      test: 'movimientos/lista.yaml',
      source: 'base',
      workBranch: null,
      bundle: null,
      nativeBuild: null,
      maxDurationSeconds: 45 * 60,
    });
    if (job === null) throw new Error('sin trabajo');
    expect((await recorder.call(`runs/${job.runId}/started`)).statusCode).toBe(200);
    await advance();
    expect((await detailOf(id)).flowRun.status).toBe('running');

    await upload(recorder.token, job.runId, 'grabacion.mp4', 'video');
    await upload(recorder.token, job.runId, 'pantalla-01.png', 'png');
    expect(
      (await recorder.call(`runs/${job.runId}/finish`, { status: 'succeeded' })).statusCode,
    ).toBe(200);
    await advance();

    detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('succeeded');
    expect(stepOf(detail, 'grabar').status).toBe('succeeded');
    // Sin hilo, la entrega deja los archivos en su salida.
    expect(stepOf(detail, 'entregar').output).toMatchObject({
      kind: 'files',
      step: 'grabar',
      files: [
        expect.objectContaining({ name: 'grabacion.mp4', contentType: 'video/mp4' }),
        expect.objectContaining({ name: 'pantalla-01.png', contentType: 'image/png' }),
      ],
    });
    // La bitácora deja el paso por la espera del simulador, y la salida de ella.
    expect(await flowStatuses(id)).toEqual(['running', 'waiting_emulator', 'running', 'succeeded']);

    // La ejecución se ve en el panel como grabación, sin agente.
    const run = await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs/${job.runId}` });
    expect(run.statusCode, run.body).toBe(200);
    expect(runDetailResponseSchema.parse(run.json()).run).toMatchObject({
      kind: 'recording',
      agentId: null,
      agentName: null,
      engine: null,
      recordingTest: 'movimientos/lista.yaml',
      flowRunId: id,
    });
    const list = await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs` });
    expect(list.json<{ runs: { id: string }[] }>().runs.map((item) => item.id)).toContain(
      job.runId,
    );
    // Una grabación no se relanza sola.
    const relaunch = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${job.runId}/relaunch`,
    });
    expect(relaunch.statusCode).toBe(409);
  });

  it('dos flujos que graban a la vez: el segundo espera al simulador', async () => {
    const first = await launch(recordAndDeliver());
    const second = await launch(recordAndDeliver('auth/ayuda.yaml'));
    await advance();
    const recorder = await createRecorder();

    const taken = await recorder.claimAny();
    expect(taken).toMatchObject({ kind: 'recording', test: 'movimientos/lista.yaml' });
    if (taken === null) throw new Error('sin trabajo');
    await recorder.call(`runs/${taken.runId}/started`);
    // Un solo simulador: la segunda grabación sigue en cola.
    expect(await recorder.claimAny()).toBeNull();
    await advance();
    expect((await detailOf(first)).flowRun.status).toBe('running');
    expect((await detailOf(second)).flowRun.status).toBe('waiting_emulator');

    await upload(recorder.token, taken.runId, 'grabacion.mp4', 'video');
    await recorder.call(`runs/${taken.runId}/finish`, { status: 'succeeded' });
    const next = await recorder.claimAny();
    expect(next).toMatchObject({ kind: 'recording', test: 'auth/ayuda.yaml' });
    await advance();
    expect((await detailOf(first)).flowRun.status).toBe('succeeded');
    expect((await detailOf(second)).flowRun.status).toBe('running');
  });

  it('una grabación no ocupa cupo de sandbox, ni una en cola frena a los agentes', async () => {
    const { db } = ctx.database;
    await db
      .update(schema.settings)
      .set({ value: 1 })
      .where(eq(schema.settings.key, 'max_concurrent_runs'));
    try {
      await launch(recordAndDeliver());
      const agentFlow = await launch({
        steps: [{ key: 'hacer', type: 'agent', config: { agent: 'constructor' } }],
      });
      await advance();
      const recorder = await createRecorder();
      // La grabación es la más antigua de la cola, pero un runner que solo pide agentes la salta.
      const agentRunner = await createRunner();
      expect(await agentRunner.claim()).toMatchObject({ agentName: 'constructor' });
      // Con el tope global de sandboxes lleno, la grabación igual sale.
      expect(await recorder.claimAny()).toMatchObject({ kind: 'recording' });
      expect((await detailOf(agentFlow)).flowRun.status).toBe('running');
    } finally {
      await db
        .update(schema.settings)
        .set({ value: 4 })
        .where(eq(schema.settings.key, 'max_concurrent_runs'));
    }
  });

  it('la prueba puede salir de la salida de un paso anterior, y un nombre inválido no encola nada', async () => {
    const definition = {
      steps: [
        {
          key: 'elegir',
          type: 'agent',
          config: {
            agent: 'clasificador',
            output: { type: 'object', properties: { prueba: { type: 'string' } } },
          },
          next: ['grabar'],
        },
        { key: 'grabar', type: 'recording', config: { test: { step: 'elegir', field: 'prueba' } } },
      ],
    };
    const runner = await createRunner();

    const good = await launch(definition);
    await runner.work({ output: { prueba: 'auth/ayuda.yaml' } });
    await advance();
    expect((await runsOf(good)).at(-1)?.run).toMatchObject({
      kind: 'recording',
      recordingTest: 'auth/ayuda.yaml',
    });
    expect(stepOf(await detailOf(good), 'grabar').status).toBe('running');
    await operador.request({ method: 'POST', url: `${ctx.projectApi}/flow-runs/${good}/cancel` });

    for (const bad of ['../../etc/passwd', '-rf', 'a b.yaml']) {
      const id = await launch(definition);
      await runner.work({ output: { prueba: bad } });
      await advance();
      const detail = await detailOf(id);
      expect(detail.flowRun.status, bad).toBe('failed');
      expect(stepOf(detail, 'grabar')).toMatchObject({ status: 'failed', runId: null });
      expect(stepOf(detail, 'grabar').error).toMatch(/Nombre de prueba inválido/);
      expect((await runsOf(id)).map((item) => item.stepKey)).toEqual(['elegir']);
    }

    // El agente no dejó el campo: tampoco se encola nada.
    const empty = await launch(definition);
    await runner.work({ output: {} });
    await advance();
    expect(stepOf(await detailOf(empty), 'grabar').error).toMatch(/no tiene valor/);
  });

  it('cancelar mientras espera al simulador cierra el flujo sin runner', async () => {
    const id = await launch(recordAndDeliver());
    await advance();
    expect((await detailOf(id)).flowRun.status).toBe('waiting_emulator');
    const cancelled = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs/${id}/cancel`,
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    const detail = await detailOf(id);
    expect(detail.flowRun.status).toBe('cancelled');
    expect(stepOf(detail, 'grabar')).toMatchObject({ status: 'cancelled', runStatus: 'cancelled' });
  });

  it('si el runner informa que la grabación falló, el flujo falla con el motivo', async () => {
    const id = await launch(recordAndDeliver());
    await advance();
    const recorder = await createRecorder();
    const job = await recorder.claimAny();
    if (job === null) throw new Error('sin trabajo');
    await recorder.call(`runs/${job.runId}/started`);
    await recorder.call(`runs/${job.runId}/finish`, {
      status: 'failed',
      error: 'La prueba no existe en la carpeta de pruebas: no/existe.yaml',
    });
    await advance();
    expect((await detailOf(id)).flowRun).toMatchObject({
      status: 'failed',
      error: 'El paso "grabar" falló: La prueba no existe en la carpeta de pruebas: no/existe.yaml',
    });
  });

  describe('del branch del requerimiento (fase 21)', () => {
    /** Escribe y genera el bundle, graba su branch y entrega según haya video o no. */
    const branchFlow = () => ({
      steps: [
        {
          key: 'desarrollar',
          type: 'agent',
          config: { agent: 'constructor', repoAccess: 'write', bundle: true },
          next: ['grabar'],
        },
        {
          key: 'grabar',
          type: 'recording',
          config: { test: 'movimientos/lista.yaml', source: 'branch' },
          next: ['decidir'],
        },
        {
          key: 'decidir',
          type: 'condition',
          config: {
            step: 'grabar',
            field: 'video',
            branches: [{ values: ['grabado'], next: ['video'] }],
            otherwise: ['aviso'],
          },
        },
        { key: 'video', type: 'delivery', config: { kind: 'files', step: 'grabar' } },
        {
          key: 'aviso',
          type: 'delivery',
          config: { kind: 'branch', text: 'Sin video: cambió {{grabar.cambiosNativos}}.' },
        },
      ],
    });

    /** El paso que escribe: deja el bundle (y otro archivo) y termina bien. */
    async function develop(flowRunId: string, bundle = true): Promise<RunnerJob> {
      const runner = await createRunner();
      const job = await runner.claim();
      if (job === null) throw new Error('sin trabajo');
      expect(job).toMatchObject({ repoAccess: 'write', bundle: true });
      expect(job.prompt).toContain('/home/agent/bundle/main.jsbundle');
      await runner.call(`runs/${job.runId}/started`);
      if (bundle) await upload(runner.token, job.runId, 'bundle-js.tar', 'paquete');
      await upload(runner.token, job.runId, 'notas.md', 'notas');
      await runner.call(`runs/${job.runId}/finish`, { status: 'succeeded' });
      await advance();
      return job;
    }

    it('con varios repos, graba el repo del paso que dejó el bundle; una Grabación del base puede nombrar el suyo', async () => {
      const added = await root.request({
        method: 'POST',
        url: `/api/projects/${projectId}/repos`,
        payload: { name: `movil-${(counter += 1)}`, repoUrl: 'git@github.com:example/movil.git' },
      });
      expect(added.statusCode, added.body).toBe(201);
      const repo = added.json<{ repo: { id: string; name: string } }>().repo;
      const definition = branchFlow();
      const [writerStep, recordingStep, ...rest] = definition.steps;
      const id = await launch({
        steps: [
          { ...writerStep, config: { ...writerStep?.config, repo: repo.name } },
          recordingStep,
          ...rest,
        ],
      });
      await advance();
      const writer = await develop(id);
      expect(writer.project).toMatchObject({
        repoName: repo.name,
        repoUrl: 'git@github.com:example/movil.git',
      });
      const job = await (await createRecorder()).claimAny();
      if (job?.kind !== 'recording') throw new Error('sin grabación');
      // La Grabación no nombra repo: se graba el del bundle, no el principal.
      expect(job.project).toMatchObject({
        repoName: repo.name,
        repoUrl: 'git@github.com:example/movil.git',
      });
      expect((await runsOf(id)).at(-1)?.run.repoId).toBe(repo.id);

      // Del branch base, la Grabación dice su repo; sin decirlo, el principal.
      await ctx.database.db.update(flowRunSteps).set({ runId: null });
      await ctx.database.db.delete(runs);
      await ctx.database.db.delete(flowRuns);
      await launch({
        steps: [
          {
            key: 'grabar',
            type: 'recording',
            config: { test: 'movimientos/lista.yaml', repo: repo.name },
            next: ['otra'],
          },
          { key: 'otra', type: 'recording', config: { test: 'movimientos/lista.yaml' } },
        ],
      });
      await advance();
      const recorder = await createRecorder();
      const named = await recorder.claimAny();
      expect(named?.project.repoName).toBe(repo.name);
      await recorder.call(`runs/${named?.runId ?? ''}/started`);
      await recorder.call(`runs/${named?.runId ?? ''}/finish`, {
        status: 'succeeded',
        recording: { video: true, nativeChanges: [] },
      });
      await advance();
      expect((await recorder.claimAny())?.project.repoName).toBe('principal');
    });

    it('solo JavaScript: el trabajo trae el branch y el bundle, que el runner descarga, y entrega el video', async () => {
      const id = await launch(branchFlow());
      await advance();
      const writer = await develop(id);
      const recorder = await createRecorder();
      const job = await recorder.claimAny();
      if (job?.kind !== 'recording') throw new Error('sin grabación');
      const [bundle] = await ctx.database.db
        .select()
        .from(schema.runArtifacts)
        .where(eq(schema.runArtifacts.name, 'bundle-js.tar'));
      const [flowRun] = await ctx.database.db.select().from(flowRuns).where(eq(flowRuns.id, id));
      expect(job).toMatchObject({
        source: 'branch',
        workBranch: flowRun?.branchName,
        bundle: { artifactId: bundle?.id, step: 'desarrollar', sizeBytes: 7 },
        nativeBuild: null,
        maxDurationSeconds: 45 * 60,
      });
      expect((await runsOf(id)).at(-1)?.run).toMatchObject({
        kind: 'recording',
        repoAccess: 'read',
        workBranch: flowRun?.branchName,
      });
      // El bundle le llega por la ruta de los archivos entre pasos; nada más de ese paso.
      const download = await ctx.app.inject({
        method: 'GET',
        url: `/api/runner/runs/${job.runId}/input-files/${bundle?.id ?? ''}`,
        headers: { authorization: `Bearer ${recorder.token}` },
      });
      expect(download.statusCode).toBe(200);
      expect(download.body).toBe('paquete');
      const [notes] = await ctx.database.db
        .select()
        .from(schema.runArtifacts)
        .where(
          and(
            eq(schema.runArtifacts.runId, writer.runId),
            eq(schema.runArtifacts.name, 'notas.md'),
          ),
        );
      const other = await ctx.app.inject({
        method: 'GET',
        url: `/api/runner/runs/${job.runId}/input-files/${notes?.id ?? ''}`,
        headers: { authorization: `Bearer ${recorder.token}` },
      });
      expect(other.statusCode).toBe(404);

      await recorder.call(`runs/${job.runId}/started`);
      await upload(recorder.token, job.runId, 'grabacion.mp4', 'video');
      await recorder.call(`runs/${job.runId}/finish`, {
        status: 'succeeded',
        recording: { video: true, nativeChanges: [] },
      });
      await advance();
      const detail = await detailOf(id);
      expect(detail.flowRun.status).toBe('succeeded');
      expect(stepOf(detail, 'grabar').output).toEqual({ video: 'grabado', cambiosNativos: [] });
      expect(stepOf(detail, 'aviso').status).toBeNull();
      // La entrega lleva el video, nunca el bundle.
      expect(stepOf(detail, 'video').output).toMatchObject({
        files: [expect.objectContaining({ name: 'grabacion.mp4' })],
      });
    });

    it('lanzado desde el panel, si cambió lo nativo no pregunta ni compila: se entrega sin video', async () => {
      const id = await launch(branchFlow());
      await advance();
      await develop(id);
      const recorder = await createRecorder();
      const job = await recorder.claimAny();
      if (job === null) throw new Error('sin grabación');
      await recorder.call(`runs/${job.runId}/started`);
      await recorder.call(`runs/${job.runId}/finish`, {
        status: 'succeeded',
        recording: { video: false, nativeChanges: ['app/ios/Podfile.lock', 'app/<b>.swift'] },
      });
      await advance();
      const detail = await detailOf(id);
      expect(detail.flowRun.status).toBe('succeeded');
      expect(stepOf(detail, 'grabar')).toMatchObject({
        status: 'succeeded',
        output: { video: 'sin-video', cambiosNativos: ['app/ios/Podfile.lock', 'app/<b>.swift'] },
        reviewQuestion: null,
      });
      expect(stepOf(detail, 'video').status).toBeNull();
      // El aviso lleva el branch y los archivos, como dato.
      expect(stepOf(detail, 'aviso').output).toMatchObject({
        kind: 'branch',
        text: expect.stringMatching(
          /^Sin video: cambió app\/ios\/Podfile\.lock, app\/&lt;b&gt;\.swift\.\n\nBranch: `code-mill\//,
        ) as string,
      });
      // Nunca se encoló otra grabación.
      expect((await runsOf(id)).map((item) => item.run.kind)).toEqual(['agent', 'recording']);
      expect(
        detail.events.some(
          (event) =>
            event.payload.reason ===
            'cambió lo nativo y no hay un hilo donde preguntar: se entrega sin video',
        ),
      ).toBe(true);
    });

    it('si el último paso que escribió no dejó el bundle, falla sin encolar la grabación', async () => {
      const id = await launch(branchFlow());
      await advance();
      await develop(id, false);
      const detail = await detailOf(id);
      expect(detail.flowRun.status).toBe('failed');
      expect(stepOf(detail, 'grabar')).toMatchObject({ status: 'failed', runId: null });
      expect(stepOf(detail, 'grabar').error).toMatch(
        /"desarrollar", el último que escribió, no dejó el bundle de JavaScript \(bundle-js\.tar\)/,
      );
    });

    it('el bundle no pasa a otros pasos ni a una entrega de archivos', async () => {
      const id = await launch({
        steps: [
          {
            key: 'desarrollar',
            type: 'agent',
            config: { agent: 'constructor', repoAccess: 'write', bundle: true },
            next: ['entregar'],
          },
          { key: 'entregar', type: 'delivery', config: { kind: 'files', step: 'desarrollar' } },
        ],
      });
      await advance();
      await develop(id);
      const detail = await detailOf(id);
      expect(detail.flowRun.status).toBe('succeeded');
      expect(stepOf(detail, 'entregar').output).toMatchObject({
        files: [expect.objectContaining({ name: 'notas.md' })],
      });
      expect(JSON.stringify(stepOf(detail, 'entregar').output)).not.toContain('bundle-js.tar');
    });
  });
});
