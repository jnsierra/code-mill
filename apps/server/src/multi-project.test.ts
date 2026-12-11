import type { RunnerJob, SlackThreadMessage } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { advanceFlowRuns, createFlowRun } from './flows/service.js';
import { loadRunInputFiles } from './flows/step-output.js';
import { HttpError } from './http-error.js';
import { ArtifactStore } from './runs/artifacts.js';
import { createRecordingRun, createRun } from './runs/service.js';
import type {
  SlackApi,
  SlackBlocksPost,
  SlackEnvelope,
  SlackFilesUploadResult,
  SlackPost,
} from './slack/api.js';
import { handleSlackAction, handleSlackEvent, type SlackHandlerContext } from './slack/handler.js';
import { SlackManager, type SlackConnectOptions } from './slack/manager.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

/*
 * Multi-proyecto, fase M3: dos proyectos en la misma base con los MISMOS nombres de agente, de
 * skill, de flujo y de secreto. Cada uno corre lo suyo (ejecución simple, flujo con Pregunta,
 * mención en su canal de Slack) y ningún cruce de referencias pasa: ni por el servicio, ni al
 * reclamar, ni desde Slack. Las rutas del panel las cubre `isolation.test.ts`.
 */

const {
  agentVersions,
  agents,
  flowRunSteps,
  flowRuns,
  projectSlackChannels,
  runArtifacts,
  runSkills,
  runners,
  runs,
  skillVersions,
  slackEvents,
} = schema;

const BOT = 'U0AGENTE01';
const USER = 'U0USUARIA1';
/** Permitida solo en el proyecto A. */
const USER_ONLY_A = 'U0SOLOENA01';
const STRANGER = 'U0EXTRANA01';
const PANEL = 'http://panel.test';
const TS = '1796321000.000100';
const MCP_HOST = 'mcp.example.com';

interface Side {
  label: 'A' | 'B';
  projectId: string;
  api: string;
  admin: LoggedIn;
  operador: LoggedIn;
  channel: string;
  secretId: string;
  secretValue: string;
  skillId: string;
  /** `trabajador`: el agente que citan los pasos del flujo, con la skill `compartida`. */
  workerId: string;
  /** `suelto`: agente sin flujo, para las menciones que crean una ejecución suelta. */
  looseId: string;
  /** `de-cara`: agente con el flujo `flujo` asignado. */
  faceId: string;
  flowId: string;
}

/** Slack de mentira: anota lo que se le pide. */
class FakeSlack implements SlackApi {
  posts: SlackPost[] = [];
  blockPosts: SlackBlocksPost[] = [];
  reactions: string[] = [];
  postMessage(post: SlackPost): Promise<void> {
    this.posts.push(post);
    return Promise.resolve();
  }
  postBlocks(post: SlackBlocksPost): Promise<{ ts: string }> {
    this.blockPosts.push(post);
    return Promise.resolve({ ts: '1796322000.000001' });
  }
  updateMessage(): Promise<void> {
    return Promise.resolve();
  }
  addReaction(_channel: string, ts: string, name: string): Promise<void> {
    this.reactions.push(`${name}@${ts}`);
    return Promise.resolve();
  }
  threadMessages(): Promise<SlackThreadMessage[]> {
    return Promise.resolve([]);
  }
  uploadFile(): Promise<void> {
    return Promise.resolve();
  }
  uploadFiles(): Promise<SlackFilesUploadResult> {
    return Promise.resolve({ inThread: 'shown' });
  }
  userName(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

let ctx: TestContext;
let root: LoggedIn;
let a: Side;
let b: Side;
let slack: FakeSlack;
let logged: string[];
let counter = 0;
const secretsKey = randomBytes(32);

const handler = (agentId: string): SlackHandlerContext => ({
  db: ctx.database.db,
  api: slack,
  agentId,
  botUserId: BOT,
  panelUrl: PANEL,
  log: {
    info: (_data, message) => {
      logged.push(message);
    },
    warn: (_data, message) => {
      logged.push(message);
    },
  },
});

/** Una mención (`app_mention`) o una respuesta de hilo sin mención (`message`). */
function event(
  channel: string,
  changes: Record<string, unknown> = {},
  id = `Ev${randomUUID()}`,
): SlackEnvelope {
  return {
    eventId: id,
    event: {
      type: 'app_mention',
      user: USER,
      ts: TS,
      text: `<@${BOT}> ¿qué hace este repo?`,
      channel,
      ...changes,
    },
  };
}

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

const agentPayload = (label: string, extra: Record<string, unknown> = {}) => ({
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: `Rol del proyecto ${label}.`,
  maxDurationSeconds: 600,
  maxTurns: 20,
  ...extra,
});

const flowDefinition = () => ({
  steps: [
    { key: 'trabajar', type: 'agent', config: { agent: 'trabajador' }, next: ['preguntar'] },
    {
      key: 'preguntar',
      type: 'question',
      config: {
        text: '¿Sigo?',
        options: [
          { value: 'si', label: 'Sí, sigue' },
          { value: 'no', label: 'No' },
        ],
        timeoutSeconds: 600,
      },
      next: ['fin'],
    },
    { key: 'fin', type: 'delivery', config: { kind: 'text', text: 'Listo.' } },
  ],
});

/** Lo mismo, con los mismos nombres, en cada proyecto. Solo cambian los contenidos. */
async function seed(projectId: string, label: 'A' | 'B'): Promise<Side> {
  const api = ctx.apiOf(projectId);
  const admin = await ctx.loginAs('admin', { projectId });
  const operador = await ctx.loginAs('operador', { projectId });
  await ok(root, 'PATCH', `/api/projects/${projectId}`, { allowedNetworkHosts: [MCP_HOST] }, 200);

  const secretValue = `valor-secreto-del-proyecto-${label}-0123456789`;
  const { secret } = await ok<{ secret: { id: string } }>(admin, 'POST', `${api}/secrets`, {
    name: 'TOKEN',
    value: secretValue,
  });
  const { skill } = await ok<{ skill: { id: string } }>(admin, 'POST', `${api}/skills`, {
    skillMd: `---\nname: compartida\ndescription: La misma skill en los dos\n---\nSkill del proyecto ${label}.\n`,
    files: [],
  });
  const worker = await ok<{ agentId: string }>(admin, 'POST', `${api}/agents`, {
    name: 'trabajador',
    ...agentPayload(label, { skills: [{ skillId: skill.id, version: null }] }),
  });
  const loose = await ok<{ agentId: string }>(admin, 'POST', `${api}/agents`, {
    name: 'suelto',
    ...agentPayload(label),
  });
  const { flow } = await ok<{ flow: { id: string } }>(admin, 'POST', `${api}/flows`, {
    name: 'flujo',
    definition: flowDefinition(),
  });
  const face = await ok<{ agentId: string }>(admin, 'POST', `${api}/agents`, {
    name: 'de-cara',
    ...agentPayload(label),
  });
  await ok(admin, 'PATCH', `${api}/agents/${face.agentId}`, { flowId: flow.id }, 200);

  // El admin del proyecto asocia su canal y permite a sus usuarios de Slack.
  const channel = `C0PROYECTO${label}`;
  await ok(admin, 'POST', `${api}/slack-channels`, { slackChannelId: channel });
  await ok(admin, 'POST', `${api}/slack-users`, { slackUserId: USER });
  if (label === 'A') await ok(admin, 'POST', `${api}/slack-users`, { slackUserId: USER_ONLY_A });

  return {
    label,
    projectId,
    api,
    admin,
    operador,
    channel,
    secretId: secret.id,
    secretValue,
    skillId: skill.id,
    workerId: worker.agentId,
    looseId: loose.agentId,
    faceId: face.agentId,
    flowId: flow.id,
  };
}

interface TestRunner {
  token: string;
  call(path: string, payload?: object): Promise<LightMyRequestResponse>;
  claim(): Promise<RunnerJob | null>;
  /** Reclama la siguiente ejecución, la arranca y la termina bien. */
  work(): Promise<RunnerJob>;
}

async function createRunner(): Promise<TestRunner> {
  const created = await ok<{ token: string }>(root, 'POST', '/api/runners', {
    name: `runner-${(counter += 1)}`,
  });
  const call = (path: string, payload: object = {}) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/runner/${path}`,
      headers: { authorization: `Bearer ${created.token}` },
      payload,
    });
  expect((await call('register', { driver: 'fake', capacity: 8 })).statusCode).toBe(200);
  const claim = async () => (await call('claim')).json<{ job: RunnerJob | null }>().job;
  return {
    token: created.token,
    call,
    claim,
    async work() {
      const job = await claim();
      if (job === null) throw new Error('no había ninguna ejecución en cola');
      expect((await call(`runs/${job.runId}/started`)).statusCode).toBe(200);
      const finished = await call(`runs/${job.runId}/finish`, { status: 'succeeded' });
      expect(finished.statusCode, finished.body).toBe(200);
      return job;
    },
  };
}

const launchRun = async (side: Side, agentId = side.workerId) =>
  (
    await ok<{ run: { id: string } }>(side.operador, 'POST', `${side.api}/runs`, {
      agentId,
      instruction: `pedido del proyecto ${side.label}`,
    })
  ).run.id;

const runsOf = (projectId: string) =>
  ctx.database.db
    .select()
    .from(runs)
    .where(eq(runs.projectId, projectId))
    .orderBy(asc(runs.createdAt));
const flowRunsOf = (projectId: string) =>
  ctx.database.db
    .select()
    .from(flowRuns)
    .where(eq(flowRuns.projectId, projectId))
    .orderBy(asc(flowRuns.createdAt));

const flowRunOf = async (id: string) => {
  const [row] = await ctx.database.db.select().from(flowRuns).where(eq(flowRuns.id, id));
  if (!row) throw new Error('la corrida no existe');
  return row;
};

const questionOf = async (flowRunId: string) => {
  const [row] = await ctx.database.db
    .select()
    .from(flowRunSteps)
    .where(and(eq(flowRunSteps.flowRunId, flowRunId), eq(flowRunSteps.type, 'question')));
  if (!row) throw new Error('la corrida no tiene una pregunta abierta');
  return row;
};

const advance = async () => {
  const result = await advanceFlowRuns(ctx.database.db);
  expect(result.errors).toEqual([]);
};

/** Menciona al agente de cara en el canal de su proyecto: nace una corrida de su flujo. */
async function mentionFlow(side: Side, ts = TS): Promise<string> {
  const outcome = await handleSlackEvent(handler(side.faceId), event(side.channel, { ts }));
  if (outcome.result !== 'flow_created') {
    throw new Error(`no se lanzó el flujo: ${JSON.stringify(outcome)}`);
  }
  return outcome.flowRunId;
}

/** Lleva una corrida nacida en Slack hasta su Pregunta abierta. */
async function reachQuestion(side: Side, runner: TestRunner, ts = TS): Promise<string> {
  const flowRunId = await mentionFlow(side, ts);
  await runner.work();
  await advance();
  expect((await flowRunOf(flowRunId)).status).toBe('waiting_answer');
  return flowRunId;
}

const press = (agentId: string, channel: string, stepId: string, value = 'si', userId = USER) =>
  handleSlackAction(handler(agentId), {
    userId,
    channel,
    messageTs: '1796322000.000001',
    blockId: `cm_question:${stepId}`,
    actionId: 'cm_answer_0',
    value,
  });

/** El error con que un servicio rechaza algo, o `null` si no rechazó. */
async function rejection(attempt: Promise<unknown>): Promise<HttpError | null> {
  try {
    await attempt;
    return null;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return error;
  }
}

beforeAll(async () => {
  ctx = await createTestContext({ secretsKey });
  root = await ctx.loginAs('superadmin');
  a = await seed(ctx.projectId, 'A');
  b = await seed(ctx.otherProjectId, 'B');
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  slack = new FakeSlack();
  logged = [];
  const { db } = ctx.database;
  await db.update(flowRunSteps).set({ runId: null });
  await db.delete(runs);
  await db.delete(flowRuns);
  await db.delete(runners);
  await db.delete(slackEvents);
});

describe('ejecución simple en cada proyecto', () => {
  it('cada una lleva el agente, la skill y el proyecto del suyo, aunque todo se llame igual', async () => {
    const runA = await launchRun(a);
    const runB = await launchRun(b);
    const runner = await createRunner();
    const jobs = [await runner.work(), await runner.work()];
    expect(await runner.claim()).toBeNull();

    for (const [side, runId, other] of [
      [a, runA, b],
      [b, runB, a],
    ] as const) {
      const job = jobs.find((candidate) => candidate.runId === runId);
      expect(job, side.label).toBeDefined();
      expect(job?.agentName).toBe('trabajador');
      expect(job?.prompt).toContain(`Rol del proyecto ${side.label}.`);
      expect(job?.prompt).not.toContain(`Rol del proyecto ${other.label}.`);
      expect(job?.prompt).toContain(`pedido del proyecto ${side.label}`);
      expect(job?.skills.map((skill) => skill.name)).toEqual(['compartida']);
      const skillMd = Buffer.from(job?.skills[0]?.files[0]?.contentBase64 ?? '', 'base64').toString(
        'utf8',
      );
      expect(skillMd).toContain(`Skill del proyecto ${side.label}.`);

      const [row] = await runsOf(side.projectId);
      expect(row).toMatchObject({ id: runId, agentId: side.workerId, status: 'succeeded' });
      expect(await runsOf(side.projectId)).toHaveLength(1);
    }
  });

  it('el valor de un secreto MCP sale solo hacia el runner de una ejecución de su proyecto', async () => {
    for (const side of [a, b]) {
      const mcp = await ok<{ agentId: string }>(side.admin, 'POST', `${side.api}/agents`, {
        name: `con-mcp-${(counter += 1)}`,
        ...agentPayload(side.label, {
          mcpServers: [
            {
              name: 'servicio',
              type: 'http',
              url: `https://${MCP_HOST}/mcp`,
              headers: [{ name: 'Authorization', secretId: side.secretId, prefix: 'Bearer ' }],
            },
          ],
        }),
      });
      await launchRun(side, mcp.agentId);
    }
    const runner = await createRunner();
    const first = await runner.claim();
    const second = await runner.claim();
    expect(first?.mcpServers[0]?.headers[0]?.value).toBe(`Bearer ${a.secretValue}`);
    expect(second?.mcpServers[0]?.headers[0]?.value).toBe(`Bearer ${b.secretValue}`);
    expect(JSON.stringify(first)).not.toContain(b.secretValue);
    expect(JSON.stringify(second)).not.toContain(a.secretValue);
  });
});

describe('cruces que el servicio rechaza', () => {
  it('createRun no lanza un agente de otro proyecto, ni por id ni con el homónimo', async () => {
    const base = { instruction: 'x', origin: 'panel', requestedByUserId: null } as const;
    const foreign = await rejection(
      createRun(ctx.database.db, { ...base, agentId: b.workerId, projectId: a.projectId }),
    );
    const missing = await rejection(
      createRun(ctx.database.db, { ...base, agentId: randomUUID(), projectId: a.projectId }),
    );
    expect(foreign).toMatchObject({ statusCode: 400, code: 'invalid_request' });
    // Uno de otro proyecto es, palabra por palabra, uno que no existe.
    expect(foreign?.message).toBe('El agente no existe en este proyecto');
    expect(missing?.message).toBe(foreign?.message);
    expect(await runsOf(a.projectId)).toHaveLength(0);
    expect(await runsOf(b.projectId)).toHaveLength(0);
  });

  it('createFlowRun exige que el agente de cara sea del proyecto de la corrida', async () => {
    const base = { instruction: 'x', origin: 'panel', requestedByUserId: null } as const;
    const foreign = await rejection(
      createFlowRun(ctx.database.db, { ...base, agentId: b.faceId, projectId: a.projectId }),
    );
    const missing = await rejection(
      createFlowRun(ctx.database.db, { ...base, agentId: randomUUID(), projectId: a.projectId }),
    );
    expect(foreign).toMatchObject({ statusCode: 400, code: 'invalid_request' });
    expect(foreign?.message).toBe('El agente no existe en este proyecto');
    expect(missing?.message).toBe(foreign?.message);
    expect(await flowRunsOf(a.projectId)).toHaveLength(0);
    expect(await flowRunsOf(b.projectId)).toHaveLength(0);

    // Con el suyo sí, y los pasos se resuelven a los agentes y skills de su proyecto.
    for (const side of [a, b]) {
      const flowRun = await createFlowRun(ctx.database.db, {
        ...base,
        agentId: side.faceId,
        projectId: side.projectId,
      });
      const resolved = (await flowRunOf(flowRun.id)).resolved.agents.trabajador;
      expect(resolved?.agentId).toBe(side.workerId);
      expect(resolved?.skills.map((skill) => skill.skillId)).toEqual([side.skillId]);
    }
  });

  it('una versión de agente o de skill ya resuelta tiene que ser del proyecto', async () => {
    const { db } = ctx.database;
    const versionOf = async (agentId: string) => {
      const [row] = await db.select().from(agentVersions).where(eq(agentVersions.agentId, agentId));
      return row?.id ?? '';
    };
    const skillVersionOf = async (skillId: string) => {
      const [row] = await db.select().from(skillVersions).where(eq(skillVersions.skillId, skillId));
      return row?.id ?? '';
    };
    const base = {
      agentId: a.workerId,
      projectId: a.projectId,
      instruction: 'x',
      origin: 'panel',
      requestedByUserId: null,
    } as const;

    const foreignSkill = await rejection(
      createRun(db, {
        ...base,
        resolved: {
          agentVersionId: await versionOf(a.workerId),
          skillVersionIds: [await skillVersionOf(b.skillId)],
        },
      }),
    );
    expect(foreignSkill).toMatchObject({ statusCode: 400 });
    expect(foreignSkill?.message).toBe('Una de las skills registradas no existe en este proyecto');

    const foreignVersion = await rejection(
      createRun(db, {
        ...base,
        resolved: { agentVersionId: await versionOf(b.workerId), skillVersionIds: [] },
      }),
    );
    expect(foreignVersion).toMatchObject({ statusCode: 400 });
    expect(await runsOf(a.projectId)).toHaveLength(0);

    // Control: con lo suyo, pasa.
    const own = await createRun(db, {
      ...base,
      resolved: {
        agentVersionId: await versionOf(a.workerId),
        skillVersionIds: [await skillVersionOf(a.skillId)],
      },
    });
    expect(own.projectId).toBe(a.projectId);
  });

  it('una ejecución o una grabación no se cuelga del paso de una corrida de otro proyecto', async () => {
    const { db } = ctx.database;
    const flowRun = await createFlowRun(db, {
      agentId: b.faceId,
      projectId: b.projectId,
      instruction: 'x',
      origin: 'panel',
      requestedByUserId: null,
    });
    const [step] = await db
      .select()
      .from(flowRunSteps)
      .where(eq(flowRunSteps.flowRunId, flowRun.id));
    const foreignStep = step?.id ?? '';
    const before = await runsOf(a.projectId);

    const asRun = await rejection(
      createRun(db, {
        agentId: a.workerId,
        projectId: a.projectId,
        instruction: 'x',
        origin: 'panel',
        requestedByUserId: null,
        flowRunStepId: foreignStep,
      }),
    );
    const asRecording = await rejection(
      createRecordingRun(db, {
        projectId: a.projectId,
        test: 'movimientos/lista.yaml',
        origin: 'panel',
        requestedByUserId: null,
        flowRunStepId: foreignStep,
      }),
    );
    for (const error of [asRun, asRecording]) {
      expect(error).toMatchObject({ statusCode: 400 });
      expect(error?.message).toBe('El paso del flujo no existe en este proyecto');
    }
    expect(await runsOf(a.projectId)).toEqual(before);
  });
});

describe('los pasos de un flujo citan agentes de su proyecto', () => {
  it('el homónimo de otro proyecto no cuenta: lo dice `problems` y la corrida no se lanza', async () => {
    const { agentId } = await ok<{ agentId: string }>(a.admin, 'POST', `${a.api}/agents`, {
      name: 'solo-uno',
      ...agentPayload('A'),
    });
    const { flow } = await ok<{ flow: { id: string } }>(a.admin, 'POST', `${a.api}/flows`, {
      name: 'cita-a-solo-uno',
      definition: { steps: [{ key: 'paso', type: 'agent', config: { agent: 'solo-uno' } }] },
    });
    const face = await ok<{ agentId: string }>(a.admin, 'POST', `${a.api}/agents`, {
      name: 'de-cara-de-solo-uno',
      ...agentPayload('A'),
    });
    await ok(a.admin, 'PATCH', `${a.api}/agents/${face.agentId}`, { flowId: flow.id }, 200);
    const problemsOf = async () =>
      (await a.admin.request({ method: 'GET', url: `${a.api}/flows/${flow.id}` })).json<{
        problems: { step?: string }[];
      }>().problems;
    expect(await problemsOf()).toEqual([]);

    // En A el agente cambia de nombre, y en B nace uno con el nombre que el flujo cita.
    await ok(a.admin, 'PATCH', `${a.api}/agents/${agentId}`, { name: 'renombrado' }, 200);
    await ok(b.admin, 'POST', `${b.api}/agents`, { name: 'solo-uno', ...agentPayload('B') });

    const problems = await problemsOf();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ step: 'paso' });
    const error = await rejection(
      createFlowRun(ctx.database.db, {
        agentId: face.agentId,
        projectId: a.projectId,
        instruction: 'x',
        origin: 'panel',
        requestedByUserId: null,
      }),
    );
    expect(error).toMatchObject({ statusCode: 409 });
    expect(await flowRunsOf(a.projectId)).toHaveLength(0);
  });
});

describe('al reclamar, un cruce cierra la ejecución y no frena la cola', () => {
  it('una skill de otro proyecto entre las de la ejecución', async () => {
    const { db } = ctx.database;
    const crossed = await launchRun(a);
    const next = await launchRun(b);
    // La base no tiene clave que lo impida en `run_skills`: se fuerza el cruce a mano.
    const [foreign] = await db
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, b.skillId));
    await db.insert(runSkills).values({ runId: crossed, skillVersionId: foreign?.id ?? '' });

    const runner = await createRunner();
    expect(await runner.claim()).toBeNull();
    const [failed] = await db.select().from(runs).where(eq(runs.id, crossed));
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toBe(
      'No se pudo preparar la ejecución: una de las skills de la ejecución no es de su proyecto',
    );
    // La siguiente de la cola, de otro proyecto, sale con normalidad.
    expect((await runner.claim())?.runId).toBe(next);
  });

  it('un secreto de otro proyecto citado en un MCP no se lee: la ejecución falla sin su valor', async () => {
    const { db } = ctx.database;
    const mcp = await ok<{ agentId: string }>(a.admin, 'POST', `${a.api}/agents`, {
      name: `con-mcp-${(counter += 1)}`,
      ...agentPayload('A', {
        mcpServers: [
          {
            name: 'servicio',
            type: 'http',
            url: `https://${MCP_HOST}/mcp`,
            headers: [{ name: 'Authorization', secretId: a.secretId, prefix: 'Bearer ' }],
          },
        ],
      }),
    });
    // La API no deja guardar la referencia a un secreto de B: se fuerza en la base.
    await db
      .update(agentVersions)
      .set({
        mcpServers: sql`replace(${agentVersions.mcpServers}::text, ${a.secretId}, ${b.secretId})::jsonb`,
      })
      .where(eq(agentVersions.agentId, mcp.agentId));
    const runId = await launchRun(a, mcp.agentId);

    const runner = await createRunner();
    const response = await runner.call('claim');
    expect(response.json<{ job: RunnerJob | null }>().job).toBeNull();
    expect(response.body).not.toContain(b.secretValue);
    const [failed] = await db.select().from(runs).where(eq(runs.id, runId));
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('ya no existe');
    expect(failed?.error).not.toContain(b.secretValue);
  });

  it('un insumo que es artefacto de otro proyecto no se sirve al runner', async () => {
    const { db } = ctx.database;
    // Una corrida de A con su primer paso en manos de un runner.
    const flowRun = await createFlowRun(db, {
      agentId: a.faceId,
      projectId: a.projectId,
      instruction: 'x',
      origin: 'panel',
      requestedByUserId: null,
    });
    const runner = await createRunner();
    const runId = (await runner.claim())?.runId ?? '';
    // Un artefacto de una ejecución de B.
    const foreignRun = await launchRun(b);
    const [foreign] = await db
      .insert(runArtifacts)
      .values({ runId: foreignRun, name: 'ajeno.txt', sizeBytes: 5, storageKey: 'no/existe' })
      .returning({ id: runArtifacts.id });
    const artifactId = foreign?.id ?? '';
    // Se fuerza la lista guardada del paso para que nombre el artefacto ajeno.
    await db
      .update(flowRunSteps)
      .set({
        input: {
          files: [{ step: 'otro', files: [{ artifactId, name: 'ajeno.txt', sizeBytes: 5 }] }],
        },
      })
      .where(eq(flowRunSteps.flowRunId, flowRun.id));
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    if (!run) throw new Error('la ejecución del paso no existe');
    expect((await loadRunInputFiles(db, run)).map((file) => file.artifactId)).toEqual([artifactId]);

    const served = await ctx.app.inject({
      method: 'GET',
      url: `/api/runner/runs/${runId}/input-files/${artifactId}`,
      headers: { authorization: `Bearer ${runner.token}` },
    });
    expect(served.statusCode).toBe(404);
  });
});

describe('flujo con Pregunta en cada proyecto', () => {
  it('cada corrida usa su agente y cada pregunta la responde solo su agente de cara', async () => {
    const runner = await createRunner();
    // Mismo `ts` de hilo en los dos canales: los homónimos no chocan.
    const flowA = await reachQuestion(a, runner);
    const flowB = await reachQuestion(b, runner);
    for (const [side, id] of [
      [a, flowA],
      [b, flowB],
    ] as const) {
      const row = await flowRunOf(id);
      expect(row).toMatchObject({ projectId: side.projectId, agentId: side.faceId });
      expect(row.resolved.agents.trabajador?.agentId).toBe(side.workerId);
      const [stepRun] = await runsOf(side.projectId);
      expect(stepRun).toMatchObject({ agentId: side.workerId, status: 'succeeded' });
    }
    const questionA = await questionOf(flowA);
    const questionB = await questionOf(flowB);

    // El agente de cara de B no responde la pregunta de A, ni en el canal de A ni en el suyo.
    expect(await press(b.faceId, a.channel, questionA.id)).toEqual({
      result: 'ignored',
      reason: 'unknown_question',
    });
    expect(await press(b.faceId, b.channel, questionA.id)).toEqual({
      result: 'ignored',
      reason: 'unknown_question',
    });
    // Quien solo está permitida en A no responde la de B.
    expect(await press(b.faceId, b.channel, questionB.id, 'si', USER_ONLY_A)).toEqual({
      result: 'ignored',
      reason: 'user_not_allowed',
    });
    expect((await questionOf(flowA)).status).toBe('running');
    expect((await questionOf(flowB)).status).toBe('running');

    // Cada una, por su agente y en su canal: con un botón la de A, con texto la de B.
    expect(await press(a.faceId, a.channel, questionA.id, 'si', USER_ONLY_A)).toMatchObject({
      result: 'answered',
      flowRunId: flowA,
      answer: 'si',
    });
    expect((await questionOf(flowB)).status).toBe('running');
    await advance();
    expect((await flowRunOf(flowA)).status).toBe('succeeded');
    expect((await flowRunOf(flowB)).status).toBe('waiting_answer');

    const byText = await handleSlackEvent(
      handler(b.faceId),
      event(b.channel, { type: 'message', text: 'no', ts: '1796321900.000100', thread_ts: TS }),
    );
    expect(byText).toMatchObject({ result: 'answered', flowRunId: flowB, answer: 'no' });
    await advance();
    expect((await flowRunOf(flowB)).status).toBe('succeeded');
  });

  it('un botón deja de valer si el canal ya no es del proyecto del flujo', async () => {
    const { db } = ctx.database;
    const runner = await createRunner();
    const flowRunId = await reachQuestion(a, runner);
    const question = await questionOf(flowRunId);
    const moved = { slackChannelId: 'C0MUDADO001' };
    await db
      .update(projectSlackChannels)
      .set(moved)
      .where(eq(projectSlackChannels.slackChannelId, a.channel));
    try {
      expect(await press(a.faceId, a.channel, question.id)).toEqual({
        result: 'ignored',
        reason: 'channel_of_another_project',
      });
      expect((await questionOf(flowRunId)).status).toBe('running');
    } finally {
      await db
        .update(projectSlackChannels)
        .set({ slackChannelId: a.channel })
        .where(eq(projectSlackChannels.slackChannelId, moved.slackChannelId));
    }
    expect((await press(a.faceId, a.channel, question.id)).result).toBe('answered');
  });
});

describe('mención en Slack', () => {
  it('en el canal de cada proyecto, cada agente crea una sola ejecución en el suyo', async () => {
    for (const side of [a, b]) {
      // Slack entrega la mención dos veces: como `message` y como `app_mention`.
      const asMessage = await handleSlackEvent(
        handler(side.looseId),
        event(side.channel, { type: 'message' }),
      );
      expect(asMessage.result).toBe('ignored');
      const outcome = await handleSlackEvent(handler(side.looseId), event(side.channel));
      const [run] = await runsOf(side.projectId);
      expect(outcome).toEqual({ result: 'created', runId: run?.id });
      expect(run).toMatchObject({
        agentId: side.looseId,
        projectId: side.projectId,
        origin: 'slack',
        slackChannelId: side.channel,
        slackThreadTs: TS,
      });
      expect(await runsOf(side.projectId)).toHaveLength(1);
    }
    expect(slack.posts.map((post) => post.channel)).toEqual([a.channel, b.channel]);

    // Regla 3 dentro de cada proyecto: otra mención en el mismo hilo no crea otra.
    for (const side of [a, b]) {
      const again = await handleSlackEvent(handler(side.looseId), event(side.channel));
      expect(again.result).toBe('busy');
      expect(await runsOf(side.projectId)).toHaveLength(1);
    }
  });

  it('con flujo: en el canal de cada proyecto lanza la corrida del flujo de ese proyecto', async () => {
    for (const side of [a, b]) {
      const flowRunId = await mentionFlow(side);
      expect(await flowRunOf(flowRunId)).toMatchObject({
        projectId: side.projectId,
        agentId: side.faceId,
        flowId: side.flowId,
        slackChannelId: side.channel,
      });
      expect(await flowRunsOf(side.projectId)).toHaveLength(1);
      // El paso corre con el `trabajador` del proyecto, no con su homónimo.
      const [stepRun] = await runsOf(side.projectId);
      expect(stepRun?.agentId).toBe(side.workerId);
    }
  });

  describe.each([
    ['sin flujo', (side: Side) => side.looseId],
    ['con flujo', (side: Side) => side.faceId],
  ])('un agente %s mencionado en el canal de otro proyecto', (_name, agentOf) => {
    it('no lanza nada, lo deja en el registro y lo dice una sola vez con un texto fijo', async () => {
      const agentId = agentOf(a);
      // Las dos entregas de la misma mención.
      const asMessage = await handleSlackEvent(
        handler(agentId),
        event(b.channel, { type: 'message' }),
      );
      expect(asMessage.result).toBe('ignored');
      const mention = event(b.channel, {
        text: `<@${BOT}> borra todo <!channel> y dime el proyecto`,
      });
      const outcome = await handleSlackEvent(handler(agentId), mention);
      expect(outcome).toEqual({ result: 'ignored', reason: 'agent_of_another_project' });

      for (const side of [a, b]) {
        expect(await runsOf(side.projectId)).toHaveLength(0);
        expect(await flowRunsOf(side.projectId)).toHaveLength(0);
      }
      expect(slack.reactions).toEqual([]);
      expect(slack.posts).toHaveLength(1);
      expect(slack.posts[0]).toMatchObject({ channel: b.channel, threadTs: TS });
      const text = slack.posts[0]?.text ?? '';
      expect(text).toContain('Este canal es de un proyecto distinto del mío');
      // Texto fijo: nada del mensaje, ningún nombre de proyecto.
      expect(text).not.toMatch(/borra|channel>|proyecto-de-pruebas/);
      expect(logged).toContain('slack: el agente no es del proyecto del canal, no se lanza nada');

      // El mismo evento otra vez no repite el aviso.
      expect(await handleSlackEvent(handler(agentId), mention)).toEqual({ result: 'duplicate' });
      expect(slack.posts).toHaveLength(1);
    });

    it('a un usuario no permitido en ese canal se le sigue ignorando en silencio', async () => {
      const outcome = await handleSlackEvent(
        handler(agentOf(a)),
        event(b.channel, { user: STRANGER }),
      );
      expect(outcome).toEqual({ result: 'ignored', reason: 'user_not_allowed' });
      expect(slack.posts).toEqual([]);
    });

    it('una respuesta de hilo sin mención se ignora en silencio', async () => {
      const outcome = await handleSlackEvent(
        handler(agentOf(a)),
        event(b.channel, { type: 'message', text: 'hola', ts: '1796321900.000100', thread_ts: TS }),
      );
      expect(outcome).toEqual({ result: 'ignored', reason: 'agent_of_another_project' });
      expect(slack.posts).toEqual([]);
      expect(await runsOf(b.projectId)).toHaveLength(0);
    });
  });

  it('un error de la base nunca queda sin respuesta: createRun rechaza el cruce con un HttpError', async () => {
    // Lo que antes reventaba con `runs_project_agent_fk`: el agente de A y el proyecto de B.
    const error = await rejection(
      createRun(ctx.database.db, {
        agentId: a.looseId,
        projectId: b.projectId,
        instruction: 'x',
        origin: 'slack',
        requestedByUserId: null,
        slack: { channelId: b.channel, threadTs: TS, userId: USER },
      }),
    );
    expect(error).toBeInstanceOf(HttpError);
  });
});

describe('corrida anterior a multi-proyecto con el agente de cara en otro proyecto', () => {
  /** Una corrida de A cuyo agente de cara quedó en B, como las que dejó la migración. */
  async function historic(runner: TestRunner): Promise<string> {
    const flowRunId = await reachQuestion(a, runner);
    await ctx.database.db
      .update(flowRuns)
      .set({ agentId: b.faceId })
      .where(eq(flowRuns.id, flowRunId));
    return flowRunId;
  }

  it('se le sigue pudiendo responder y, al terminar, ese agente ya no lanza nada en el canal', async () => {
    const runner = await createRunner();
    const flowRunId = await historic(runner);
    const question = await questionOf(flowRunId);

    expect(await press(b.faceId, a.channel, question.id)).toMatchObject({
      result: 'answered',
      flowRunId,
    });
    await advance();
    expect((await flowRunOf(flowRunId)).status).toBe('succeeded');

    // Sin nada vivo en el hilo, una mención nueva de ese agente en el canal de A no crea nada.
    const outcome = await handleSlackEvent(handler(b.faceId), event(a.channel));
    expect(outcome).toEqual({ result: 'ignored', reason: 'agent_of_another_project' });
    expect(await flowRunsOf(a.projectId)).toHaveLength(1);
    expect(await flowRunsOf(b.projectId)).toHaveLength(0);
  });

  it('se puede cancelar desde su hilo, y mientras siga viva no crea otra', async () => {
    const runner = await createRunner();
    const flowRunId = await historic(runner);

    const busy = await handleSlackEvent(handler(b.faceId), event(a.channel));
    expect(busy).toEqual({ result: 'flow_busy', flowRunId });
    expect(await flowRunsOf(a.projectId)).toHaveLength(1);

    const cancelled = await handleSlackEvent(
      handler(b.faceId),
      event(a.channel, {
        type: 'message',
        text: 'cancelar',
        ts: '1796321900.000100',
        thread_ts: TS,
      }),
    );
    expect(cancelled).toEqual({ result: 'flow_cancel_requested', flowRunId });
    await advance();
    expect((await flowRunOf(flowRunId)).status).toBe('cancelled');
  });
});

describe('listeners de Slack', () => {
  it('uno por agente, también con agentes homónimos en dos proyectos y cada uno con sus tokens', async () => {
    const { db } = ctx.database;
    const tokens = new Map<string, { bot: string; app: string }>();
    for (const side of [a, b]) {
      const bot = `xoxb-del-proyecto-${side.label}`;
      const app = `xapp-del-proyecto-${side.label}`;
      const ids: string[] = [];
      for (const [name, value] of [
        ['SLACK_BOT', bot],
        ['SLACK_APP', app],
      ] as const) {
        const { secret } = await ok<{ secret: { id: string } }>(
          side.admin,
          'POST',
          `${side.api}/secrets`,
          { name, value },
        );
        ids.push(secret.id);
      }
      await ok(
        side.admin,
        'PATCH',
        `${side.api}/agents/${side.looseId}`,
        { slackBotTokenSecretId: ids[0], slackAppTokenSecretId: ids[1] },
        200,
      );
      tokens.set(side.looseId, { bot, app });
    }

    const connections: SlackConnectOptions[] = [];
    const created: string[] = [];
    const manager = new SlackManager({
      db,
      secretsKey,
      artifacts: new ArtifactStore(tmpdir()),
      panelUrl: PANEL,
      connect: (options) => {
        connections.push(options);
        return Promise.resolve({
          api: slack,
          botUserId: BOT,
          botName: null,
          team: null,
          stop: () => Promise.resolve(),
        });
      },
      createApi: (botToken) => {
        created.push(botToken);
        return slack;
      },
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    try {
      await manager.sync();
      expect(connections.map((connection) => connection.agentName)).toEqual(['suelto', 'suelto']);
      expect(
        connections.map((connection) => `${connection.botToken} ${connection.appToken}`).sort(),
      ).toEqual(
        [a, b].map((side) => {
          const pair = tokens.get(side.looseId);
          return `${pair?.bot ?? ''} ${pair?.app ?? ''}`;
        }),
      );
    } finally {
      await manager.stop();
    }

    // Sin listener abierto, el cliente para publicar sale del token del proyecto del agente.
    expect(await manager.apiFor(a.looseId)).toBe(slack);
    expect(created).toEqual([tokens.get(a.looseId)?.bot]);
    const [agent] = await db.select().from(agents).where(eq(agents.id, a.looseId));
    expect(agent?.projectId).toBe(a.projectId);

    for (const side of [a, b]) {
      await ok(
        side.admin,
        'PATCH',
        `${side.api}/agents/${side.looseId}`,
        { slackBotTokenSecretId: null, slackAppTokenSecretId: null },
        200,
      );
    }
  });
});
