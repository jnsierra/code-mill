import { SKILL_IMPROVER_AGENT_NAME, type SkillImprovementView } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { agents, auditLog, runners, runs, skillVersions } = schema;

let ctx: TestContext;
let admin: LoggedIn;
/** Superadmin: lo global (proyectos, runners, ajustes, usuarios). */
let root: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let projectId: string;
let analyzedAgentId: string;
let skillId: string;
let runner: {
  call(path: string, payload?: object): Promise<LightMyRequestResponse>;
  upload(runId: string, name: string, content: string): Promise<LightMyRequestResponse>;
};

const skillMd = (body: string, name = 'revisar-codigo') =>
  `---\nname: ${name}\ndescription: Revisa código\n---\n${body}\n`;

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
  projectId = project.json<{ project: { id: string } }>().project.id;

  const skill = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/skills`,
    payload: {
      skillMd: skillMd('Versión 1'),
      files: [{ path: 'notas.txt', contentBase64: Buffer.from('adjunto').toString('base64') }],
    },
  });
  skillId = skill.json<{ skill: { id: string } }>().skill.id;

  const body = {
    engine: 'claude',
    model: 'sonnet',
    rolePrompt: 'Eres un agente de prueba.',
    maxDurationSeconds: 600,
    maxTurns: 20,
  };
  const analyzed = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: { ...body, name: 'agente-analizado', skills: [{ skillId, version: null }] },
  });
  analyzedAgentId = analyzed.json<{ agentId: string }>().agentId;
  await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: { ...body, name: SKILL_IMPROVER_AGENT_NAME, skills: [] },
  });
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  await ctx.database.db.delete(runs); // arrastra las mejoras
  await ctx.database.db.delete(runners);
  await ctx.database.db
    .update(agents)
    .set({ active: true })
    .where(eq(agents.name, SKILL_IMPROVER_AGENT_NAME));
  const created = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: 'r1' },
  });
  const { token } = created.json<{ token: string }>();
  runner = {
    call: (path, payload = {}) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/runner/${path}`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      }),
    upload: (runId, name, content) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/runner/runs/${runId}/artifacts/${name}`,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
        payload: Buffer.from(content),
      }),
  };
  await runner.call('register', { driver: 'fake', capacity: 4 });
});

/** Una ejecución del agente que usa la skill, ya terminada. */
async function analyzedRun(status: 'succeeded' | 'failed' = 'failed'): Promise<string> {
  const response = await operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/runs`,
    payload: { agentId: analyzedAgentId, instruction: 'Revisa el PR', origin: 'panel' },
  });
  const id = response.json<{ run: { id: string } }>().run.id;
  await runner.call('claim');
  await runner.call(`runs/${id}/started`);
  await runner.call(`runs/${id}/events`, {
    firstIndex: 0,
    events: [
      { type: 'tool_use', payload: { name: 'Bash', input: { command: 'git push --force' } } },
      { type: 'error', payload: { message: 'rechazado' } },
    ],
  });
  await runner.call(`runs/${id}/finish`, {
    status,
    ...(status === 'failed' ? { error: 'x' } : {}),
  });
  return id;
}

async function propose(runId: string, by: LoggedIn = operador, feedback = 'Empujó con --force') {
  return by.request({
    method: 'POST',
    url: `${ctx.projectApi}/runs/${runId}/skill-improvements`,
    payload: { skillId, feedback },
  });
}

const viewOf = (response: LightMyRequestResponse) =>
  response.json<{ improvement: SkillImprovementView }>().improvement;

/** El mejorador termina bien y deja (o no) su propuesta. */
async function finishImprover(improvementRunId: string, proposal: string | null) {
  await runner.call('claim');
  await runner.call(`runs/${improvementRunId}/started`);
  if (proposal !== null) {
    expect((await runner.upload(improvementRunId, 'SKILL.md', proposal)).statusCode).toBe(201);
  }
  await runner.call(`runs/${improvementRunId}/finish`, { status: 'succeeded' });
}

describe('proponer', () => {
  it('crea una ejecución del mejorador con la skill, el feedback y los eventos como dato', async () => {
    const id = await analyzedRun();
    const response = await propose(id);
    expect(response.statusCode).toBe(201);
    const view = viewOf(response);
    expect(view.status).toBe('proposed');
    expect(view.proposedSkillMd).toBeNull(); // la ejecución todavía no terminó

    const [run] = await ctx.database.db
      .select()
      .from(runs)
      .where(eq(runs.id, view.improvementRunId));
    expect(run?.repoAccess).toBe('read');
    expect(run?.projectId).toBe(projectId);
    expect(run?.instruction).toContain('Versión 1');
    expect(run?.instruction).toContain('Empujó con --force');
    expect(run?.instruction).toContain('git push --force');
    expect(run?.instruction.length).toBeLessThan(20_000);
  });

  it('exige rol operador y una ejecución terminada', async () => {
    const id = await analyzedRun();
    expect((await propose(id, lector)).statusCode).toBe(403);

    const queued = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId: analyzedAgentId, instruction: 'x', origin: 'panel' },
    });
    const queuedId = queued.json<{ run: { id: string } }>().run.id;
    expect((await propose(queuedId)).statusCode).toBe(409);
  });

  it('responde 404 si la ejecución no usó esa skill y 409 si falta el mejorador', async () => {
    const id = await analyzedRun();
    const other = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${id}/skill-improvements`,
      payload: { skillId: crypto.randomUUID(), feedback: 'x' },
    });
    expect(other.statusCode).toBe(404);

    await ctx.database.db
      .update(agents)
      .set({ active: false })
      .where(eq(agents.name, SKILL_IMPROVER_AGENT_NAME));
    const missing = await propose(id);
    expect(missing.statusCode).toBe(409);
    expect(missing.json<{ error: string }>().error).toContain(SKILL_IMPROVER_AGENT_NAME);
  });
});

describe('aplicar y rechazar', () => {
  it('aplicar crea la versión por saveSkill, conserva los adjuntos y deja auditoría', async () => {
    const id = await analyzedRun();
    const created = viewOf(await propose(id));
    await finishImprover(created.improvementRunId, skillMd('Versión mejorada'));

    const view = viewOf(
      await operador.request({
        method: 'GET',
        url: `${ctx.projectApi}/skill-improvements/${created.id}`,
      }),
    );
    expect(view.proposedSkillMd).toContain('Versión mejorada');
    expect(view.currentVersion).toBe(1);

    expect(
      (
        await operador.request({
          method: 'POST',
          url: `${ctx.projectApi}/skill-improvements/${created.id}/apply`,
          payload: { expectedCurrentVersion: 1 },
        })
      ).statusCode,
    ).toBe(403);

    const applied = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skill-improvements/${created.id}/apply`,
      payload: { expectedCurrentVersion: 1 },
    });
    expect(applied.statusCode).toBe(201);
    expect(applied.json<{ version: number }>().version).toBe(2);
    const after = viewOf(applied);
    expect(after.status).toBe('applied');
    expect(after.appliedVersion).toBe(2);

    const detail = await admin.request({
      method: 'GET',
      url: `${ctx.projectApi}/skills/${skillId}`,
    });
    const { current } = detail.json<{ current: { skillMd: string; files: { path: string }[] } }>();
    expect(current.skillMd).toContain('Versión mejorada');
    expect(current.files.map((file) => file.path)).toEqual(['notas.txt']);

    const entries = await ctx.database.db.select().from(auditLog);
    expect(entries.map((entry) => entry.action)).toEqual(
      expect.arrayContaining([
        'skill_improvement.propose',
        'skill_improvement.apply',
        'skill.update',
      ]),
    );

    // Una mejora decidida no se vuelve a decidir.
    const again = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skill-improvements/${created.id}/apply`,
      payload: { expectedCurrentVersion: 2 },
    });
    expect(again.statusCode).toBe(409);
  });

  it('responde 409 y no crea versión si la skill cambió después de la revisión', async () => {
    const id = await analyzedRun();
    const created = viewOf(await propose(id));
    await finishImprover(created.improvementRunId, skillMd('Propuesta'));
    const countVersions = async () =>
      (await ctx.database.db.select().from(skillVersions).where(eq(skillVersions.skillId, skillId)))
        .length;
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills/${skillId}/versions`,
      payload: { skillMd: skillMd('Cambio manual'), files: [] },
    });
    const before = await countVersions();

    const stale = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skill-improvements/${created.id}/apply`,
      payload: { expectedCurrentVersion: 1 },
    });
    expect(stale.statusCode).toBe(409);
    expect(await countVersions()).toBe(before);
    const still = viewOf(
      await admin.request({
        method: 'GET',
        url: `${ctx.projectApi}/skill-improvements/${created.id}`,
      }),
    );
    expect(still.status).toBe('proposed');
  });

  it('sin propuesta, con otro nombre o con la ejecución fallida no se puede aplicar', async () => {
    for (const [proposal, problem] of [
      [null, 'sin dejar'],
      [skillMd('x', 'otro-nombre'), 'no se renombra'],
      ['esto no es una skill', 'no es una skill válida'],
    ] as const) {
      const id = await analyzedRun();
      const created = viewOf(await propose(id));
      await finishImprover(created.improvementRunId, proposal);
      const view = viewOf(
        await admin.request({
          method: 'GET',
          url: `${ctx.projectApi}/skill-improvements/${created.id}`,
        }),
      );
      expect(view.proposedSkillMd).toBeNull();
      expect(view.proposalProblem).toContain(problem);
      const apply = await admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/skill-improvements/${created.id}/apply`,
        payload: { expectedCurrentVersion: 1 },
      });
      expect(apply.statusCode).toBe(409);
    }

    const id = await analyzedRun();
    const created = viewOf(await propose(id));
    await runner.call('claim');
    await runner.call(`runs/${created.improvementRunId}/started`);
    await runner.call(`runs/${created.improvementRunId}/finish`, { status: 'failed', error: 'x' });
    const failed = viewOf(
      await admin.request({
        method: 'GET',
        url: `${ctx.projectApi}/skill-improvements/${created.id}`,
      }),
    );
    expect(failed.proposalProblem).toContain('no terminó bien');
  });

  it('rechazar la deja rechazada y ya no se puede aplicar', async () => {
    const id = await analyzedRun();
    const created = viewOf(await propose(id));
    await finishImprover(created.improvementRunId, skillMd('Propuesta'));

    expect(
      (
        await operador.request({
          method: 'POST',
          url: `${ctx.projectApi}/skill-improvements/${created.id}/reject`,
        })
      ).statusCode,
    ).toBe(403);
    const rejected = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skill-improvements/${created.id}/reject`,
    });
    expect(viewOf(rejected).status).toBe('rejected');
    const apply = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skill-improvements/${created.id}/apply`,
      payload: { expectedCurrentVersion: 1 },
    });
    expect(apply.statusCode).toBe(409);
  });
});
