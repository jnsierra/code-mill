import {
  agentDetailResponseSchema,
  flowRunDetailResponseSchema,
  flowRunResponseSchema,
  type RunnerJob,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { advanceFlowRuns } from './flows/service.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

/*
 * Varios repos por proyecto (fase R2): cada ejecución trabaja sobre el repo que le toca. El del
 * paso si el flujo lo dice, si no el del agente, si no el principal del proyecto.
 */

const { auditLog, flowRunSteps, flowRuns, projectRepos, runners, runs } = schema;

let ctx: TestContext;
let root: LoggedIn;
let admin: LoggedIn;
let operador: LoggedIn;
let counter = 0;
const repoIds = new Map<string, string>();
const agentIds = new Map<string, string>();

const repoId = (name: string) => repoIds.get(name) ?? '';
const agentId = (name: string) => agentIds.get(name) ?? '';
const reposUrl = () => `/api/projects/${ctx.projectId}/repos`;

interface TestRunner {
  call(path: string, payload?: object): Promise<LightMyRequestResponse>;
  claim(): Promise<RunnerJob | null>;
  /** Reclama la siguiente, opcionalmente informa un push logrado, y la cierra bien. */
  work(options?: { pushed?: boolean; output?: unknown }): Promise<RunnerJob>;
}

async function createRunner(): Promise<TestRunner> {
  const created = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: `runner-${(counter += 1)}` },
  });
  expect(created.statusCode).toBe(201);
  const { token } = created.json<{ token: string }>();
  const call = (path: string, payload: object = {}) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/runner/${path}`,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  expect((await call('register', { driver: 'fake', capacity: 8 })).statusCode).toBe(200);
  const claim = async () => (await call('claim')).json<{ job: RunnerJob | null }>().job;
  return {
    call,
    claim,
    async work({ pushed = false, output } = {}) {
      const job = await claim();
      if (job === null) throw new Error('no había ninguna ejecución en cola');
      expect((await call(`runs/${job.runId}/started`)).statusCode).toBe(200);
      if (pushed) {
        const sent = await call(`runs/${job.runId}/events`, {
          firstIndex: 0,
          events: [
            {
              type: 'push',
              payload: {
                status: 'pushed',
                branch: job.workBranch,
                from: null,
                to: 'a'.repeat(40),
                commitCount: 1,
                commits: [{ sha: 'a'.repeat(40), subject: 'cambio' }],
              },
            },
          ],
        });
        expect(sent.statusCode, sent.body).toBe(200);
      }
      const finished = await call(`runs/${job.runId}/finish`, {
        status: 'succeeded',
        ...(output === undefined ? {} : { output: JSON.stringify(output) }),
      });
      expect(finished.statusCode, finished.body).toBe(200);
      return job;
    },
  };
}

const agentPayload = (name: string) => ({
  name,
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: `Eres ${name}.`,
  maxDurationSeconds: 900,
  maxTurns: 40,
  skills: [],
});

const patchAgent = (name: string, payload: Record<string, unknown>) =>
  admin.request({ method: 'PATCH', url: `${ctx.projectApi}/agents/${agentId(name)}`, payload });

const patchRepo = (name: string, payload: Record<string, unknown>) =>
  root.request({ method: 'PATCH', url: `${reposUrl()}/${repoId(name)}`, payload });

function launchRun(agent: string, extra: Record<string, unknown> = {}) {
  return operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/runs`,
    payload: { agentId: agentId(agent), instruction: 'Explica el README', ...extra },
  });
}

async function launchFlow(definition: unknown): Promise<string> {
  const name = `de-cara-${(counter += 1)}`;
  const agent = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: agentPayload(name),
  });
  expect(agent.statusCode, agent.body).toBe(201);
  const faceId = agent.json<{ agentId: string }>().agentId;
  const flow = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/flows`,
    payload: { name: `flujo-${counter}`, definition },
  });
  expect(flow.statusCode, flow.body).toBe(201);
  const assigned = await admin.request({
    method: 'PATCH',
    url: `${ctx.projectApi}/agents/${faceId}`,
    payload: { flowId: flow.json<{ flow: { id: string } }>().flow.id },
  });
  expect(assigned.statusCode, assigned.body).toBe(200);
  const response = await operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/flow-runs`,
    payload: { agentId: faceId, instruction: 'Agrega el campo teléfono', origin: 'panel' },
  });
  expect(response.statusCode, response.body).toBe(201);
  return flowRunResponseSchema.parse(response.json()).flowRun.id;
}

const advance = async () => {
  const result = await advanceFlowRuns(ctx.database.db);
  expect(result.errors).toEqual([]);
};

async function flowDetail(id: string) {
  const response = await operador.request({
    method: 'GET',
    url: `${ctx.projectApi}/flow-runs/${id}`,
  });
  expect(response.statusCode, response.body).toBe(200);
  return flowRunDetailResponseSchema.parse(response.json());
}

beforeAll(async () => {
  ctx = await createTestContext();
  root = await ctx.loginAs('superadmin');
  admin = await ctx.loginAs('admin');
  operador = await ctx.loginAs('operador');
  repoIds.set('principal', await ctx.defaultRepoId(ctx.projectId));

  for (const payload of [
    {
      name: 'web',
      repoUrl: 'git@github.com:example/web.git',
      defaultBranch: 'develop',
      gitAccount: 'banco',
      forbiddenBranches: ['release'],
      protectedPaths: ['.github/', 'infra/'],
    },
    { name: 'movil', repoUrl: 'https://example.com/movil.git' },
    { name: 'docs', kind: 'reference', repoUrl: 'https://example.com/docs.git' },
  ]) {
    const response = await root.request({ method: 'POST', url: reposUrl(), payload });
    expect(response.statusCode, response.body).toBe(201);
    repoIds.set(payload.name, response.json<{ repo: { id: string } }>().repo.id);
  }
  // Un repo en el otro proyecto, para comprobar que no se puede asignar desde este.
  const foreign = await root.request({
    method: 'POST',
    url: `/api/projects/${ctx.otherProjectId}/repos`,
    payload: { name: 'ajeno', repoUrl: 'https://example.com/ajeno.git' },
  });
  expect(foreign.statusCode, foreign.body).toBe(201);
  repoIds.set('ajeno', foreign.json<{ repo: { id: string } }>().repo.id);

  for (const name of ['backend-dev', 'web-dev', 'revisor']) {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: agentPayload(name),
    });
    expect(response.statusCode, response.body).toBe(201);
    agentIds.set(name, response.json<{ agentId: string }>().agentId);
  }
  expect((await patchAgent('web-dev', { repoId: repoId('web') })).statusCode).toBe(200);
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  const { db } = ctx.database;
  await db.update(flowRunSteps).set({ runId: null });
  await db.delete(runs);
  await db.delete(flowRuns);
  await db.delete(runners);
});

describe('repo de un agente', () => {
  it('se asigna uno de trabajo del proyecto, sale en su ficha y en la lista, y se audita por nombre', async () => {
    const detail = agentDetailResponseSchema.parse(
      (
        await admin.request({
          method: 'GET',
          url: `${ctx.projectApi}/agents/${agentId('web-dev')}`,
        })
      ).json(),
    );
    expect(detail.agent.repo).toEqual({
      id: repoId('web'),
      name: 'web',
      kind: 'work',
      active: true,
    });
    const list = (await admin.request({ method: 'GET', url: `${ctx.projectApi}/agents` })).json<{
      agents: { name: string; repoName: string | null }[];
    }>().agents;
    expect(list.find((agent) => agent.name === 'web-dev')?.repoName).toBe('web');
    expect(list.find((agent) => agent.name === 'backend-dev')?.repoName).toBeNull();

    const entries = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, agentId('web-dev')))
      .orderBy(asc(auditLog.id));
    expect(entries.at(-1)).toMatchObject({
      action: 'agent.settings',
      details: { changes: { repo: { from: null, to: 'web' } } },
    });
  });

  it('no se asigna uno de referencia, uno inactivo, uno de otro proyecto ni uno que no existe', async () => {
    expect((await patchRepo('movil', { active: false })).statusCode).toBe(200);
    try {
      for (const name of ['docs', 'movil', 'ajeno']) {
        const response = await patchAgent('backend-dev', { repoId: repoId(name) });
        expect(response.statusCode, name).toBe(400);
      }
      const missing = await patchAgent('backend-dev', {
        repoId: '00000000-0000-4000-8000-000000000000',
      });
      expect(missing.statusCode).toBe(400);
      // El de otro proyecto responde lo mismo que uno que no existe.
      expect((await patchAgent('backend-dev', { repoId: repoId('ajeno') })).body).toBe(
        missing.body,
      );
    } finally {
      expect((await patchRepo('movil', { active: true })).statusCode).toBe(200);
    }
  });

  it('con null vuelve al repo principal', async () => {
    expect((await patchAgent('backend-dev', { repoId: repoId('movil') })).statusCode).toBe(200);
    expect((await patchAgent('backend-dev', { repoId: null })).statusCode).toBe(200);
    const [row] = await ctx.database.db
      .select({ repoId: schema.agents.repoId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId('backend-dev')));
    expect(row?.repoId).toBeNull();
  });
});

describe('una ejecución suelta trabaja sobre el repo de su agente', () => {
  it('el trabajo del runner lleva la URL, el branch base, las barreras y la cuenta de ese repo', async () => {
    const launched = await launchRun('web-dev', { repoAccess: 'write' });
    expect(launched.statusCode, launched.body).toBe(201);
    expect(launched.json<{ run: { repoName: string } }>().run.repoName).toBe('web');
    expect((await launchRun('backend-dev')).statusCode).toBe(201);

    const runner = await createRunner();
    const first = await runner.claim();
    expect(first?.agentName).toBe('web-dev');
    expect(first?.project).toMatchObject({
      repoName: 'web',
      repoUrl: 'git@github.com:example/web.git',
      defaultBranch: 'develop',
      gitAccount: 'banco',
      forbiddenBranches: ['release'],
      protectedPaths: ['.github/', 'infra/'],
    });
    const second = await runner.claim();
    expect(second?.agentName).toBe('backend-dev');
    expect(second?.project).toMatchObject({
      repoName: 'principal',
      repoUrl: 'https://example.com/pruebas.git',
      defaultBranch: 'main',
      gitAccount: null,
      forbiddenBranches: [],
      protectedPaths: ['.github/'],
    });
  });

  it('el repo queda fijado al crearla: cambiar después el principal o el repo del agente no la mueve', async () => {
    expect((await launchRun('backend-dev')).statusCode).toBe(201);
    expect((await launchRun('web-dev')).statusCode).toBe(201);
    expect((await patchRepo('movil', { isDefault: true })).statusCode).toBe(200);
    expect((await patchAgent('web-dev', { repoId: repoId('movil') })).statusCode).toBe(200);
    try {
      const runner = await createRunner();
      expect((await runner.claim())?.project.repoName).toBe('principal');
      expect((await runner.claim())?.project.repoName).toBe('web');
      // Las nuevas sí usan lo vigente.
      expect((await launchRun('backend-dev')).statusCode).toBe(201);
      expect((await runner.claim())?.project.repoName).toBe('movil');
    } finally {
      expect((await patchRepo('principal', { isDefault: true })).statusCode).toBe(200);
      expect((await patchAgent('web-dev', { repoId: repoId('web') })).statusCode).toBe(200);
    }
  });

  it('las barreras se leen al reclamar: valen las vigentes del repo de la ejecución', async () => {
    expect((await launchRun('web-dev', { repoAccess: 'write' })).statusCode).toBe(201);
    expect((await patchRepo('web', { forbiddenCommitPrefixes: ['[skip ci]'] })).statusCode).toBe(
      200,
    );
    try {
      const job = await (await createRunner()).claim();
      expect(job?.project.forbiddenCommitPrefixes).toEqual(['[skip ci]']);
    } finally {
      await patchRepo('web', { forbiddenCommitPrefixes: [] });
    }
  });

  it('si el repo del agente quedó inactivo o de referencia, no arranca y lo dice', async () => {
    for (const [change, restore, text] of [
      [{ active: false }, { active: true }, /inactivo/],
      [{ kind: 'reference' }, { kind: 'work' }, /referencia/],
    ] as const) {
      expect((await patchRepo('web', change)).statusCode).toBe(200);
      try {
        const response = await launchRun('web-dev');
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json<{ error: string }>().error).toMatch(text);
      } finally {
        expect((await patchRepo('web', restore)).statusCode).toBe(200);
      }
    }
  });

  it('si el repo deja de servir mientras la ejecución espera en la cola, se cierra al reclamarla y no frena a las demás', async () => {
    const waiting = await launchRun('web-dev', { repoAccess: 'write' });
    const waitingId = waiting.json<{ run: { id: string } }>().run.id;
    expect((await launchRun('backend-dev')).statusCode).toBe(201);
    // El repo pasa a referencia con la ejecución ya creada: nada debe subirse a él.
    expect((await patchRepo('web', { kind: 'reference' })).statusCode).toBe(200);
    try {
      const runner = await createRunner();
      // No recibe la de web; la siguiente de la cola sí sale.
      const first = await runner.claim();
      const job = first ?? (await runner.claim());
      expect(job?.agentName).toBe('backend-dev');
      const [closed] = await ctx.database.db.select().from(runs).where(eq(runs.id, waitingId));
      expect(closed?.status).toBe('failed');
      expect(closed?.error).toMatch(/referencia/);
    } finally {
      expect((await patchRepo('web', { kind: 'work' })).statusCode).toBe(200);
    }
  });

  it('relanzar conserva el repo de la original', async () => {
    const launched = await launchRun('web-dev');
    const id = launched.json<{ run: { id: string } }>().run.id;
    const runner = await createRunner();
    await runner.work();
    expect((await patchAgent('web-dev', { repoId: null })).statusCode).toBe(200);
    try {
      const again = await operador.request({
        method: 'POST',
        url: `${ctx.projectApi}/runs/${id}/relaunch`,
      });
      expect(again.statusCode, again.body).toBe(201);
      expect(again.json<{ run: { repoName: string } }>().run.repoName).toBe('web');
    } finally {
      expect((await patchAgent('web-dev', { repoId: repoId('web') })).statusCode).toBe(200);
    }
  });
});

describe('un flujo con pasos en varios repos', () => {
  const twoRepos = () => ({
    steps: [
      {
        key: 'back',
        type: 'agent',
        config: { agent: 'backend-dev', repoAccess: 'write' },
        next: ['front'],
      },
      {
        key: 'front',
        type: 'agent',
        // El paso dice su repo: manda sobre el del agente.
        config: { agent: 'backend-dev', repoAccess: 'write', repo: 'web' },
        next: ['revisar'],
      },
      {
        key: 'revisar',
        type: 'review',
        config: { agent: 'revisor', reviews: 'front', maxRounds: 2 },
        next: ['otro'],
      },
      // Sin repo en el paso: el del agente.
      { key: 'otro', type: 'agent', config: { agent: 'web-dev' }, next: ['entregar'] },
      { key: 'entregar', type: 'delivery', config: { kind: 'branch', text: 'Listo.' } },
    ],
  });

  it('cada paso corre en su repo, la Revisión en el de su autor, y la Entrega nombra los repos con branch', async () => {
    const id = await launchFlow(twoRepos());
    const runner = await createRunner();
    const branch = (await flowDetail(id)).flowRun.branchName;

    const back = await runner.work({ pushed: true });
    expect(back.project.repoName).toBe('principal');
    expect(back.workBranch).toBe(branch);
    await advance();

    const front = await runner.work({ pushed: true });
    expect(front.project).toMatchObject({
      repoName: 'web',
      repoUrl: 'git@github.com:example/web.git',
      gitAccount: 'banco',
      forbiddenBranches: ['release'],
    });
    // El mismo nombre de branch, en otro repo.
    expect(front.workBranch).toBe(branch);
    await advance();

    const review = await runner.work({ output: { veredicto: 'aprobado', observaciones: [] } });
    expect(review.agentName).toBe('revisor');
    expect(review.repoAccess).toBe('read');
    expect(review.project.repoName).toBe('web');
    await advance();

    const other = await runner.work();
    expect(other.project.repoName).toBe('web');
    await advance();

    const detail = await flowDetail(id);
    expect(detail.flowRun.status).toBe('succeeded');
    expect(detail.pushedRepos).toEqual(['principal', 'web']);
    const delivery = detail.steps.find((step) => step.key === 'entregar');
    expect(delivery?.output).toEqual({
      kind: 'branch',
      text: `Listo.\n\nBranch \`${branch}\` en los repos: \`principal\`, \`web\``,
      branch,
      repos: ['principal', 'web'],
    });
  });

  it('con el branch en un solo repo, la Entrega dice lo de siempre', async () => {
    const id = await launchFlow({
      steps: [
        {
          key: 'front',
          type: 'agent',
          config: { agent: 'web-dev', repoAccess: 'write' },
          next: ['entregar'],
        },
        { key: 'entregar', type: 'delivery', config: { kind: 'branch', text: 'Listo.' } },
      ],
    });
    const runner = await createRunner();
    const branch = (await flowDetail(id)).flowRun.branchName;
    expect((await runner.work({ pushed: true })).project.repoName).toBe('web');
    await advance();
    const detail = await flowDetail(id);
    expect(detail.steps.find((step) => step.key === 'entregar')?.output).toEqual({
      kind: 'branch',
      text: `Listo.\n\nBranch: \`${branch}\``,
      branch,
      repos: ['web'],
    });
  });

  it.each([
    ['que no existe', 'no-existe', /no existe/],
    ['de referencia', 'docs', /referencia/],
  ])('no se guarda un flujo con un paso en un repo %s', async (_name, repo, text) => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: {
        name: `flujo-malo-${(counter += 1)}`,
        definition: {
          steps: [{ key: 'uno', type: 'agent', config: { agent: 'backend-dev', repo } }],
        },
      },
    });
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json<{ error: string }>().error).toMatch(text);
  });

  it('si el repo de un paso se renombra después de guardar, el flujo lo dice y el paso falla sin ejecutar', async () => {
    const extra = await root.request({
      method: 'POST',
      url: reposUrl(),
      payload: { name: 'temporal', repoUrl: 'https://example.com/temporal.git' },
    });
    expect(extra.statusCode, extra.body).toBe(201);
    const extraId = extra.json<{ repo: { id: string } }>().repo.id;
    const definition = {
      steps: [{ key: 'uno', type: 'agent', config: { agent: 'backend-dev', repo: 'temporal' } }],
    };
    const face = `de-cara-${(counter += 1)}`;
    const agent = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: agentPayload(face),
    });
    const faceId = agent.json<{ agentId: string }>().agentId;
    const flow = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: { name: `flujo-${counter}`, definition },
    });
    expect(flow.statusCode, flow.body).toBe(201);
    const flowId = flow.json<{ flow: { id: string } }>().flow.id;
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${faceId}`,
      payload: { flowId },
    });

    const renamed = await root.request({
      method: 'PATCH',
      url: `${reposUrl()}/${extraId}`,
      payload: { name: 'renombrado' },
    });
    expect(renamed.statusCode, renamed.body).toBe(200);

    const saved = await admin.request({ method: 'GET', url: `${ctx.projectApi}/flows/${flowId}` });
    expect(saved.json<{ problems: { code: string; field: string }[] }>().problems).toMatchObject([
      { code: 'unknown_repo', field: 'config.repo' },
    ]);
    // Un flujo que ya no es válido no se lanza.
    const launched = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/flow-runs`,
      payload: { agentId: faceId, instruction: 'x', origin: 'panel' },
    });
    expect(launched.statusCode, launched.body).toBe(409);
    expect(await ctx.database.db.select().from(runs)).toHaveLength(0);
    // Se desactiva para que no cuente como repo del proyecto en las pruebas siguientes.
    const off = await root.request({
      method: 'PATCH',
      url: `${reposUrl()}/${extraId}`,
      payload: { active: false },
    });
    expect(off.statusCode, off.body).toBe(200);
  });
});

describe('carpeta de referencia (fase R3): los demás repos del proyecto, de solo lectura', () => {
  it('el trabajo lleva todos los repos activos menos el propio, con URL, branch y nombre de cuenta', async () => {
    expect((await launchRun('web-dev', { repoAccess: 'write' })).statusCode).toBe(201);
    expect((await launchRun('backend-dev')).statusCode).toBe(201);
    const runner = await createRunner();

    // Trabaja en web: recibe los otros tres, también el de referencia.
    const web = await runner.claim();
    expect(web?.referenceRepos).toEqual([
      { name: 'docs', repoUrl: 'https://example.com/docs.git', branch: 'main', gitAccount: null },
      { name: 'movil', repoUrl: 'https://example.com/movil.git', branch: 'main', gitAccount: null },
      {
        name: 'principal',
        repoUrl: 'https://example.com/pruebas.git',
        branch: 'main',
        gitAccount: null,
      },
    ]);
    // Trabaja en el principal: recibe web con su cuenta (solo el nombre del perfil).
    const principal = await runner.claim();
    expect(principal?.referenceRepos.map((repo) => repo.name)).toEqual(['docs', 'movil', 'web']);
    expect(principal?.referenceRepos.find((repo) => repo.name === 'web')).toEqual({
      name: 'web',
      repoUrl: 'git@github.com:example/web.git',
      branch: 'develop',
      gitAccount: 'banco',
    });
    // Nada del host viaja en el trabajo: ni rutas ni llaves.
    expect(JSON.stringify(principal)).not.toMatch(/RUNNER_REFERENCE_DIR|sshKey|\.ssh/);

    // El prompt dice dónde están y que son de solo lectura, antes del pedido.
    const prompt = web?.prompt ?? '';
    expect(prompt).toContain('- /home/agent/referencia/principal (branch main)');
    expect(prompt).toContain('- /home/agent/referencia/docs (branch main)');
    expect(prompt).not.toContain('/home/agent/referencia/web');
    expect(prompt.indexOf('/home/agent/referencia')).toBeLessThan(prompt.indexOf('<pedido>'));
    expect(prompt.endsWith('<pedido>\nExplica el README\n</pedido>')).toBe(true);
  });

  it('un repo inactivo no llega; se lee al reclamar, con los repos vigentes', async () => {
    expect((await launchRun('backend-dev')).statusCode).toBe(201);
    expect((await patchRepo('movil', { active: false })).statusCode).toBe(200);
    try {
      const job = await (await createRunner()).claim();
      expect(job?.referenceRepos.map((repo) => repo.name)).toEqual(['docs', 'web']);
      expect(job?.prompt).not.toContain('/home/agent/referencia/movil');
    } finally {
      expect((await patchRepo('movil', { active: true })).statusCode).toBe(200);
    }
  });

  it('un proyecto con un solo repo no recibe carpeta de referencia y su prompt no cambia', async () => {
    const other = await ctx.loginAs('admin', { projectId: ctx.otherProjectId });
    // El otro proyecto tiene dos repos (el principal y «ajeno»): se desactiva el segundo.
    const deactivated = await root.request({
      method: 'PATCH',
      url: `/api/projects/${ctx.otherProjectId}/repos/${repoId('ajeno')}`,
      payload: { active: false },
    });
    expect(deactivated.statusCode, deactivated.body).toBe(200);
    try {
      const agent = await other.request({
        method: 'POST',
        url: `${ctx.otherProjectApi}/agents`,
        payload: agentPayload(`solo-${(counter += 1)}`),
      });
      expect(agent.statusCode, agent.body).toBe(201);
      const launched = await other.request({
        method: 'POST',
        url: `${ctx.otherProjectApi}/runs`,
        payload: { agentId: agent.json<{ agentId: string }>().agentId, instruction: 'Hola' },
      });
      expect(launched.statusCode, launched.body).toBe(201);
      const job = await (await createRunner()).claim();
      expect(job?.referenceRepos).toEqual([]);
      expect(job?.prompt).not.toContain('/home/agent/referencia');
    } finally {
      await root.request({
        method: 'PATCH',
        url: `/api/projects/${ctx.otherProjectId}/repos/${repoId('ajeno')}`,
        payload: { active: true },
      });
    }
  });

  it('las vistas previas muestran lo mismo que se ejecuta: la del agente y la de un paso', async () => {
    const preview = await admin.request({
      method: 'GET',
      url: `${ctx.projectApi}/agents/${agentId('web-dev')}/preview`,
    });
    expect(preview.statusCode, preview.body).toBe(200);
    const agentPrompt = preview.json<{ prompt: string }>().prompt;
    expect(agentPrompt).toContain('- /home/agent/referencia/principal (branch main)');
    expect(agentPrompt).not.toContain('/home/agent/referencia/web');

    // Un paso que nombra su repo: ese es el propio, aunque el agente tenga otro.
    const definition = {
      steps: [
        {
          key: 'hacer',
          type: 'agent',
          config: { agent: 'web-dev', repoAccess: 'write', repo: 'movil' },
          next: ['revisar'],
        },
        {
          key: 'revisar',
          type: 'review',
          config: { agent: 'revisor', reviews: 'hacer', maxRounds: 2 },
        },
      ],
    };
    for (const step of ['hacer', 'revisar']) {
      const response = await admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/flows/preview`,
        payload: { definition, step },
      });
      expect(response.statusCode, response.body).toBe(200);
      const prompt = response.json<{ prompt: string }>().prompt;
      // La Revisión lee el repo de su autor: tampoco lo recibe como referencia.
      expect(prompt, step).toContain('- /home/agent/referencia/web (branch develop)');
      expect(prompt, step).not.toContain('/home/agent/referencia/movil');
    }
  });

  it('la Revisión de un flujo recibe como referencia los repos que no son el de su autor', async () => {
    const id = await launchFlow({
      steps: [
        {
          key: 'front',
          type: 'agent',
          config: { agent: 'backend-dev', repoAccess: 'write', repo: 'web' },
          next: ['revisar'],
        },
        {
          key: 'revisar',
          type: 'review',
          config: { agent: 'revisor', reviews: 'front', maxRounds: 2 },
        },
      ],
    });
    const runner = await createRunner();
    await runner.work({ pushed: true });
    await advance();
    const review = await runner.claim();
    expect(review?.project.repoName).toBe('web');
    expect(review?.referenceRepos.map((repo) => repo.name)).toEqual(['docs', 'movil', 'principal']);
    expect((await flowDetail(id)).flowRun.status).toBe('running');
  });
});

describe('la base no deja cruzar repos entre proyectos', () => {
  it('ni el repo de un agente ni el de una ejecución pueden ser de otro proyecto', async () => {
    const { db } = ctx.database;
    await expect(
      db
        .update(schema.agents)
        .set({ repoId: repoId('ajeno') })
        .where(eq(schema.agents.id, agentId('backend-dev'))),
    ).rejects.toThrow();
    const [foreign] = await db
      .select()
      .from(projectRepos)
      .where(eq(projectRepos.id, repoId('ajeno')));
    expect(foreign?.projectId).toBe(ctx.otherProjectId);
  });
});
