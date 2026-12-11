import {
  agentDetailResponseSchema,
  agentListResponseSchema,
  agentPreviewResponseSchema,
  agentVersionContentSchema,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog } = schema;

let ctx: TestContext;
let admin: LoggedIn;
let lector: LoggedIn;
let counter = 0;
let skillA: { id: string; name: string };
let skillB: { id: string; name: string };

const md = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: Skill ${name}.\n---\n${body}\n`;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
  lector = await ctx.loginAs('lector');

  const createSkill = async (name: string) => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills`,
      payload: { skillMd: md(name, 'v1'), files: [{ path: 'ref.txt', contentBase64: 'eA==' }] },
    });
    return response.json<{ skill: { id: string; name: string } }>().skill;
  };
  skillA = await createSkill('skill-a');
  skillB = await createSkill('skill-b');
  // skill-a llega a la versión 2.
  await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/skills/${skillA.id}/versions`,
    payload: { skillMd: md('skill-a', 'v2') },
  });
});

afterAll(async () => {
  await ctx.destroy();
});

const base = () => ({
  name: `agente-${(counter += 1)}`,
  description: 'De prueba',
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: 'Eres un agente de prueba.',
  maxDurationSeconds: 900,
  maxTurns: 40,
});

async function createAgent(overrides: Record<string, unknown> = {}) {
  const payload = { ...base(), ...overrides };
  const response = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload,
  });
  expect(response.statusCode, response.body).toBe(201);
  return { id: response.json<{ agentId: string }>().agentId, payload };
}

async function detail(id: string) {
  const response = await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` });
  expect(response.statusCode, response.body).toBe(200);
  return agentDetailResponseSchema.parse(response.json());
}

const versionBody = (payload: Record<string, unknown>, changes: Record<string, unknown>) => ({
  ...Object.fromEntries(
    Object.entries(payload).filter(([key]) => key !== 'name' && key !== 'description'),
  ),
  ...changes,
});

function audit(entityId: string) {
  return ctx.database.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(auditLog.id);
}

describe('crear y versionar agentes', () => {
  it('crea el agente con su versión 1 y sus skills', async () => {
    const { id, payload } = await createAgent({
      skills: [
        { skillId: skillA.id, version: 1 },
        { skillId: skillB.id, version: null },
      ],
    });
    const data = await detail(id);

    expect(data.agent).toMatchObject({
      name: payload.name,
      active: true,
      slackBotTokenSecret: null,
    });
    expect(data.current).toMatchObject({
      version: 1,
      engine: 'claude',
      model: 'sonnet',
      maxTurns: 40,
      createdByEmail: admin.user.email,
    });
    expect(data.current.skills).toEqual([
      { skillId: skillA.id, skillName: 'skill-a', pinnedVersion: 1 },
      { skillId: skillB.id, skillName: 'skill-b', pinnedVersion: null },
    ]);
  });

  it('editar crea una versión nueva y la anterior sigue consultable', async () => {
    const { id, payload } = await createAgent({ skills: [{ skillId: skillA.id, version: null }] });
    const saved = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: versionBody(payload, {
        engine: 'codex',
        model: 'gpt-5.5',
        rolePrompt: 'Otro rol.',
        skills: [],
      }),
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json()).toEqual({ agentId: id, version: 2 });

    const data = await detail(id);
    expect(data.versions.map((version) => version.version)).toEqual([2, 1]);
    expect(data.current).toMatchObject({
      engine: 'codex',
      model: 'gpt-5.5',
      rolePrompt: 'Otro rol.',
      skills: [],
    });

    const first = agentVersionContentSchema.parse(
      (
        await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/versions/1` })
      ).json(),
    );
    expect(first).toMatchObject({ engine: 'claude', rolePrompt: 'Eres un agente de prueba.' });
    expect(first.skills).toHaveLength(1);
  });

  it('guardar sin cambios responde 409', async () => {
    const { id, payload } = await createAgent({ skills: [{ skillId: skillA.id, version: 2 }] });
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: versionBody(payload, {}),
    });

    expect(response.statusCode).toBe(409);
    expect((await detail(id)).versions).toHaveLength(1);
  });

  it('cambiar solo la versión fijada de una skill sí cuenta como cambio', async () => {
    const { id, payload } = await createAgent({ skills: [{ skillId: skillA.id, version: 1 }] });
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: versionBody(payload, { skills: [{ skillId: skillA.id, version: null }] }),
    });

    expect(response.statusCode).toBe(201);
  });

  it('restaurar crea una versión nueva con lo de la anterior, incluidas sus skills', async () => {
    const { id, payload } = await createAgent({ skills: [{ skillId: skillA.id, version: 1 }] });
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: versionBody(payload, { rolePrompt: 'Cambiado.', skills: [] }),
    });
    const restored = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/restore`,
      payload: { version: 1 },
    });

    expect(restored.json()).toEqual({ agentId: id, version: 3 });
    const data = await detail(id);
    expect(data.current.rolePrompt).toBe('Eres un agente de prueba.');
    expect(data.current.skills).toEqual([
      { skillId: skillA.id, skillName: 'skill-a', pinnedVersion: 1 },
    ]);
    expect((await audit(id)).map((entry) => [entry.action, entry.details.version])).toEqual([
      ['agent.create', 1],
      ['agent.update', 2],
      ['agent.restore', 3],
    ]);
  });

  it('las herramientas bloqueadas se versionan: por defecto ninguna, cambiarlas crea versión y se restauran', async () => {
    const { id, payload } = await createAgent();
    expect((await detail(id)).current.disallowedTools).toEqual([]);

    const saved = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: versionBody(payload, { disallowedTools: ['WebSearch', 'RemoteTrigger'] }),
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await detail(id)).current.disallowedTools).toEqual(['RemoteTrigger', 'WebSearch']);

    // El mismo conjunto en otro orden no es un cambio.
    const same = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: versionBody(payload, { disallowedTools: ['WebSearch', 'RemoteTrigger'].reverse() }),
    });
    expect(same.statusCode).toBe(409);

    const bad = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: versionBody(payload, { disallowedTools: ['--model=opus'] }),
    });
    expect(bad.statusCode).toBe(400);

    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/restore`,
      payload: { version: 1 },
    });
    expect((await detail(id)).current).toMatchObject({ version: 3, disallowedTools: [] });
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/restore`,
      payload: { version: 2 },
    });
    expect((await detail(id)).current).toMatchObject({
      version: 4,
      disallowedTools: ['RemoteTrigger', 'WebSearch'],
    });
    expect((await audit(id)).at(1)?.details).toMatchObject({
      disallowedTools: ['RemoteTrigger', 'WebSearch'],
    });

    const preview = agentPreviewResponseSchema.parse(
      (
        await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/preview` })
      ).json(),
    );
    expect(preview.disallowedTools).toEqual(['RemoteTrigger', 'WebSearch']);
  });

  it('dos guardados simultáneos no repiten número de versión', async () => {
    const { id, payload } = await createAgent();
    const results = await Promise.all(
      ['uno', 'dos', 'tres'].map((rolePrompt) =>
        admin.request({
          method: 'POST',
          url: `${ctx.projectApi}/agents/${id}/versions`,
          payload: versionBody(payload, { rolePrompt }),
        }),
      ),
    );

    expect(results.map((response) => response.statusCode)).toEqual([201, 201, 201]);
    expect((await detail(id)).versions.map((version) => version.version)).toEqual([4, 3, 2, 1]);
  });

  it.each([
    ['nombre con mayúsculas', { name: 'Agente Uno' }],
    ['motor desconocido', { engine: 'gemini' }],
    ['modelo que parece opción', { model: '--dangerously-skip-permissions' }],
    ['modelo con espacios', { model: 'sonnet; rm -rf /' }],
    ['prompt vacío', { rolePrompt: '' }],
    ['tiempo de cero', { maxDurationSeconds: 0 }],
    ['tiempo desmedido', { maxDurationSeconds: 999_999 }],
    ['turnos negativos', { maxTurns: -1 }],
    [
      'skill inexistente',
      { skills: [{ skillId: '00000000-0000-4000-8000-000000000000', version: null }] },
    ],
  ])('rechaza %s', async (_name, overrides) => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: { ...base(), ...overrides },
    });

    expect(response.statusCode, response.body).toBe(400);
  });

  it('rechaza una versión de skill que no existe y una skill repetida, sin crear nada', async () => {
    const before = (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents` })).body;
    const missing = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: { ...base(), skills: [{ skillId: skillB.id, version: 7 }] },
    });
    const twice = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: {
        ...base(),
        skills: [
          { skillId: skillA.id, version: 1 },
          { skillId: skillA.id, version: null },
        ],
      },
    });

    expect(missing.statusCode).toBe(400);
    expect(missing.json<{ error: string }>().error).toContain('no tiene la versión 7');
    expect(twice.statusCode).toBe(400);
    expect((await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents` })).body).toBe(
      before,
    );
  });

  it('no deja repetir el nombre', async () => {
    const { payload } = await createAgent();
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: { ...base(), name: payload.name },
    });

    expect(response.statusCode).toBe(409);
  });
});

describe('ajustes no versionados y conexión con Slack', () => {
  it('desactiva, cambia la descripción y asigna los tokens sin crear versión', async () => {
    const { id } = await createAgent();
    const secret = async (name: string) =>
      (
        await admin.request({
          method: 'POST',
          url: `${ctx.projectApi}/secrets`,
          payload: { name, value: 'xoxb-000000000000-zzzzYYYYxxxx' },
        })
      ).json<{ secret: { id: string } }>().secret.id;
    const bot = await secret(`BOT_${id.slice(0, 8)}`);
    const appToken = await secret(`APP_${id.slice(0, 8)}`);

    const response = await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${id}`,
      payload: {
        description: 'Nueva',
        active: false,
        slackBotTokenSecretId: bot,
        slackAppTokenSecretId: appToken,
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain('zzzzYYYY');

    const data = await detail(id);
    expect(data.agent).toMatchObject({
      description: 'Nueva',
      active: false,
      slackBotTokenSecret: { id: bot, name: `BOT_${id.slice(0, 8)}` },
      slackAppTokenSecret: { id: appToken, name: `APP_${id.slice(0, 8)}` },
    });
    expect(data.versions).toHaveLength(1);

    const list = agentListResponseSchema.parse(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents` })).json(),
    );
    expect(list.agents.find((agent) => agent.id === id)).toMatchObject({
      active: false,
      slackConfigured: true,
      version: 1,
    });

    const entries = await audit(id);
    expect(entries.map((entry) => entry.action)).toEqual([
      'agent.create',
      'agent.settings',
      'agent.deactivate',
    ]);
    expect(entries[1]?.details).toMatchObject({
      changes: {
        description: { from: 'De prueba', to: 'Nueva' },
        slackBot: { from: null, to: `BOT_${id.slice(0, 8)}` },
        slackApp: { from: null, to: `APP_${id.slice(0, 8)}` },
      },
    });

    // Quitar la conexión.
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${id}`,
      payload: { slackBotTokenSecretId: null },
    });
    expect((await detail(id)).agent.slackBotTokenSecret).toBeNull();
  });

  it('rechaza un secreto que no existe', async () => {
    const { id } = await createAgent();
    const response = await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${id}`,
      payload: { slackBotTokenSecretId: '00000000-0000-4000-8000-000000000000' },
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('vista previa', () => {
  it('muestra el prompt final y las skills resueltas a su versión concreta', async () => {
    const { id } = await createAgent({
      rolePrompt: 'Eres agente-question.',
      skills: [
        { skillId: skillA.id, version: 1 },
        { skillId: skillB.id, version: null },
      ],
    });
    const preview = agentPreviewResponseSchema.parse(
      (
        await lector.request({
          method: 'GET',
          url: `${ctx.projectApi}/agents/${id}/preview?instruction=${encodeURIComponent('¿Qué hace el repo?')}`,
        })
      ).json(),
    );

    expect(preview).toMatchObject({
      agentVersion: 1,
      engine: 'claude',
      model: 'sonnet',
      maxDurationSeconds: 900,
      maxTurns: 40,
    });
    expect(preview.prompt.startsWith('Eres agente-question.')).toBe(true);
    expect(preview.prompt).toContain('<pedido>\n¿Qué hace el repo?\n</pedido>');
    expect(preview.skills).toEqual([
      {
        name: 'skill-a',
        description: 'Skill skill-a.',
        version: 1,
        pinned: true,
        files: ['SKILL.md', 'ref.txt'],
      },
      {
        name: 'skill-b',
        description: 'Skill skill-b.',
        version: 1,
        pinned: false,
        files: ['SKILL.md', 'ref.txt'],
      },
    ]);
  });

  it('"la última" sigue a la skill cuando esta recibe una versión nueva', async () => {
    const { id } = await createAgent({ skills: [{ skillId: skillA.id, version: null }] });
    const get = async () =>
      agentPreviewResponseSchema.parse(
        (
          await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/preview` })
        ).json(),
      );

    expect((await get()).skills[0]).toMatchObject({
      version: 2,
      pinned: false,
      files: ['SKILL.md'],
    });
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills/${skillA.id}/versions`,
      payload: { skillMd: md('skill-a', 'v3') },
    });
    expect((await get()).skills[0]).toMatchObject({ version: 3 });
    expect((await get()).prompt).toContain('(aquí va la instrucción');
  });
});

describe('permisos de agentes', () => {
  it('operador y lector consultan pero no cambian nada', async () => {
    const { id, payload } = await createAgent();
    for (const role of ['operador', 'lector'] as const) {
      const session = await ctx.loginAs(role);
      for (const url of [
        `${ctx.projectApi}/agents`,
        `${ctx.projectApi}/agents/${id}`,
        `${ctx.projectApi}/agents/${id}/versions/1`,
        `${ctx.projectApi}/agents/${id}/preview`,
      ]) {
        expect((await session.request({ method: 'GET', url })).statusCode, url).toBe(200);
      }
      const attempts = [
        { method: 'POST', url: `${ctx.projectApi}/agents`, payload: base() },
        {
          method: 'POST',
          url: `${ctx.projectApi}/agents/${id}/versions`,
          payload: versionBody(payload, { rolePrompt: 'x' }),
        },
        { method: 'POST', url: `${ctx.projectApi}/agents/${id}/restore`, payload: { version: 1 } },
        { method: 'PATCH', url: `${ctx.projectApi}/agents/${id}`, payload: { active: false } },
      ] as const;
      for (const attempt of attempts) {
        expect(
          (await session.request(attempt)).statusCode,
          `${role} ${attempt.method} ${attempt.url}`,
        ).toBe(403);
      }
    }
    expect(await audit(id)).toHaveLength(1);
  });
});
