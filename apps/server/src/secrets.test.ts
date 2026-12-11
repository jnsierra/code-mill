import { randomBytes, randomUUID } from 'node:crypto';
import { secretListResponseSchema, secretResponseSchema } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, parseMasterKey, secretHint } from './secrets/crypto.js';
import { assertMasterKeyMatches, readSecretValue } from './secrets/store.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { agents, auditLog, secrets } = schema;

describe('cifrado', () => {
  const key = randomBytes(32);
  const id = randomUUID();

  it('descifra con la clave correcta', () => {
    const stored = encryptSecret(key, id, 'xoxb-valor-secreto-ñ');
    expect(decryptSecret(key, id, stored)).toBe('xoxb-valor-secreto-ñ');
    expect(stored.toString('utf8')).not.toContain('xoxb');
    expect(stored.toString('latin1')).not.toContain('valor-secreto');
  });

  it('dos cifrados del mismo valor no se parecen', () => {
    expect(encryptSecret(key, id, 'mismo')).not.toEqual(encryptSecret(key, id, 'mismo'));
  });

  it('falla con una clave incorrecta, sin decir nada del valor', () => {
    const stored = encryptSecret(key, id, 'xoxb-valor-secreto');
    expect(() => decryptSecret(randomBytes(32), id, stored)).toThrow(/clave maestra incorrecta/);
    expect(() => decryptSecret(randomBytes(32), id, stored)).not.toThrow(/xoxb/);
  });

  it('falla si el dato fue alterado o pertenece a otro secreto', () => {
    const stored = encryptSecret(key, id, 'xoxb-valor-secreto');
    const tampered = Buffer.from(stored);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => decryptSecret(key, id, tampered)).toThrow();
    expect(() => decryptSecret(key, randomUUID(), stored)).toThrow();
    expect(() => decryptSecret(key, id, Buffer.from([9, 1, 2, 3]))).toThrow(/formato/);
  });

  it('la pista muestra solo los últimos 4 caracteres, y nada si el valor es corto', () => {
    expect(secretHint('xoxb-1234567890-abcd')).toBe('abcd');
    expect(secretHint('corto')).toBe('');
  });

  it('la clave maestra debe medir 32 bytes', () => {
    expect(parseMasterKey(randomBytes(32).toString('base64'))).toHaveLength(32);
    expect(parseMasterKey(randomBytes(32).toString('hex'))).toHaveLength(32);
    expect(() => parseMasterKey('abc')).toThrow();
  });
});

describe('API de secretos', () => {
  const key = randomBytes(32);
  const VALUE = 'valor-de-prueba-1111-AAAAbbbbCCCCdddd';
  const PASSWORD_FRAGMENT = 'clave-nueva-ZZZZyyyy-9999';
  const ROTATED = 'valor-de-prueba-2222-EEEEffffGGGGhhhh';
  let ctx: TestContext;
  let admin: LoggedIn;
  /** Todo lo que el servidor respondió durante estas pruebas, para buscar fugas. */
  const responses: string[] = [];
  let counter = 0;
  const nextName = () => `SECRETO_${(counter += 1)}`;

  beforeAll(async () => {
    ctx = await createTestContext({ secretsKey: key });
    ctx.app.addHook('onSend', async (_request, reply, payload) => {
      responses.push(
        JSON.stringify(reply.getHeaders()),
        typeof payload === 'string' ? payload : '',
      );
      return payload;
    });
    admin = await ctx.loginAs('admin');
  });

  afterAll(async () => {
    await ctx.destroy();
  });

  async function create(name = nextName(), value = VALUE) {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/secrets`,
      payload: { name, value },
    });
    expect(response.statusCode, response.body).toBe(201);
    return secretResponseSchema.parse(response.json()).secret;
  }

  it('crea el secreto cifrado y devuelve solo la pista', async () => {
    const secret = await create();

    expect(secret.hint).toBe('dddd');
    expect(Object.keys(secret).sort()).toEqual([
      'createdAt',
      'hint',
      'id',
      'name',
      'projectId',
      'updatedAt',
    ]);
    const [row] = await ctx.database.db.select().from(secrets).where(eq(secrets.id, secret.id));
    expect(row?.encryptedValue.toString('latin1')).not.toContain('AAAAbbbb');
    expect(await readSecretValue(ctx.database.db, key, ctx.projectId, secret.id)).toBe(VALUE);
  });

  it('recorta espacios y saltos de línea al pegar', async () => {
    const secret = await create(nextName(), `  ${VALUE}\n`);
    expect(await readSecretValue(ctx.database.db, key, ctx.projectId, secret.id)).toBe(VALUE);
  });

  it('rotar cambia el valor y conserva el identificador', async () => {
    const secret = await create();
    const response = await admin.request({
      method: 'PUT',
      url: `${ctx.projectApi}/secrets/${secret.id}/value`,
      payload: { value: ROTATED },
    });

    expect(response.statusCode).toBe(200);
    expect(secretResponseSchema.parse(response.json()).secret).toMatchObject({
      id: secret.id,
      hint: 'hhhh',
    });
    expect(await readSecretValue(ctx.database.db, key, ctx.projectId, secret.id)).toBe(ROTATED);
  });

  it('rechaza nombre repetido, nombre inválido y valor vacío', async () => {
    const secret = await create();
    const post = (payload: Record<string, unknown>) =>
      admin.request({ method: 'POST', url: `${ctx.projectApi}/secrets`, payload });

    expect((await post({ name: secret.name, value: VALUE })).statusCode).toBe(409);
    expect((await post({ name: 'con espacio', value: VALUE })).statusCode).toBe(400);
    expect((await post({ name: nextName(), value: '   ' })).statusCode).toBe(400);
  });

  it('un error de validación no devuelve el valor enviado', async () => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/secrets`,
      payload: { name: 'nombre inválido', value: VALUE },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain('AAAAbbbb');
  });

  it('lista con los agentes que lo usan y no deja borrar uno en uso', async () => {
    const used = await create();
    const free = await create();
    const [agent] = await ctx.database.db
      .insert(agents)
      .values({
        projectId: ctx.projectId,
        name: 'agente-con-token',
        slackBotTokenSecretId: used.id,
      })
      .returning();

    const list = secretListResponseSchema.parse(
      (await admin.request({ method: 'GET', url: `${ctx.projectApi}/secrets` })).json(),
    );
    expect(list.secrets.find((secret) => secret.id === used.id)?.usedBy).toEqual([
      { agentId: agent?.id, agentName: 'agente-con-token' },
    ]);

    const blocked = await admin.request({
      method: 'DELETE',
      url: `${ctx.projectApi}/secrets/${used.id}`,
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json<{ error: string }>().error).toContain('agente-con-token');

    expect(
      (await admin.request({ method: 'DELETE', url: `${ctx.projectApi}/secrets/${free.id}` }))
        .statusCode,
    ).toBe(204);
    expect(await readSecretValue(ctx.database.db, key, ctx.projectId, free.id)).toBeNull();
  });

  it('audita crear, rotar y borrar con el nombre y sin el valor', async () => {
    const secret = await create();
    await admin.request({
      method: 'PUT',
      url: `${ctx.projectApi}/secrets/${secret.id}/value`,
      payload: { value: ROTATED },
    });
    await admin.request({ method: 'DELETE', url: `${ctx.projectApi}/secrets/${secret.id}` });

    const entries = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, secret.id))
      .orderBy(auditLog.id);
    expect(entries.map((entry) => [entry.action, entry.details])).toEqual([
      ['secret.create', { name: secret.name }],
      ['secret.rotate', { name: secret.name }],
      ['secret.delete', { name: secret.name }],
    ]);
  });

  it('operador y lector no pueden ni listar', async () => {
    const secret = await create();
    for (const role of ['operador', 'lector'] as const) {
      const session = await ctx.loginAs(role);
      const attempts = [
        { method: 'GET', url: `${ctx.projectApi}/secrets` },
        {
          method: 'POST',
          url: `${ctx.projectApi}/secrets`,
          payload: { name: nextName(), value: VALUE },
        },
        {
          method: 'PUT',
          url: `${ctx.projectApi}/secrets/${secret.id}/value`,
          payload: { value: ROTATED },
        },
        { method: 'DELETE', url: `${ctx.projectApi}/secrets/${secret.id}` },
      ] as const;
      for (const attempt of attempts) {
        expect((await session.request(attempt)).statusCode, `${role} ${attempt.method}`).toBe(403);
      }
    }
  });

  it('un secreto es de su proyecto: desde otro no se lista, ni se rota, ni se borra', async () => {
    const secret = await create();
    const foreign = await ctx.loginAs('admin', { projectId: ctx.otherProjectId });

    const list = await foreign.request({ method: 'GET', url: `${ctx.otherProjectApi}/secrets` });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(secret.id);
    expect(list.body).not.toContain(secret.name);

    const rotate = await foreign.request({
      method: 'PUT',
      url: `${ctx.otherProjectApi}/secrets/${secret.id}/value`,
      payload: { value: ROTATED },
    });
    const drop = await foreign.request({
      method: 'DELETE',
      url: `${ctx.otherProjectApi}/secrets/${secret.id}`,
    });
    expect(rotate.statusCode).toBe(404);
    expect(drop.statusCode).toBe(404);
    // Tampoco entrando por el proyecto del secreto, del que no es miembro.
    const direct = await foreign.request({
      method: 'PUT',
      url: `${ctx.projectApi}/secrets/${secret.id}/value`,
      payload: { value: ROTATED },
    });
    expect(direct.statusCode).toBe(404);
    expect(await readSecretValue(ctx.database.db, key, ctx.projectId, secret.id)).toBe(VALUE);

    // El mismo nombre en el otro proyecto es otro secreto, con su propio valor.
    const twin = await foreign.request({
      method: 'POST',
      url: `${ctx.otherProjectApi}/secrets`,
      payload: { name: secret.name, value: ROTATED },
    });
    expect(twin.statusCode, twin.body).toBe(201);
    const twinId = secretResponseSchema.parse(twin.json()).secret.id;
    expect(twinId).not.toBe(secret.id);
    expect(await readSecretValue(ctx.database.db, key, ctx.otherProjectId, twinId)).toBe(ROTATED);
    // `readSecretValue` no entrega el valor de un secreto de otro proyecto.
    expect(await readSecretValue(ctx.database.db, key, ctx.otherProjectId, secret.id)).toBeNull();
    expect(await readSecretValue(ctx.database.db, key, ctx.projectId, secret.id)).toBe(VALUE);
  });

  it('el arranque detecta una clave maestra distinta', async () => {
    await create();
    await expect(assertMasterKeyMatches(ctx.database.db, key)).resolves.toBeUndefined();
    await expect(assertMasterKeyMatches(ctx.database.db, randomBytes(32))).rejects.toThrow(
      /SECRETS_MASTER_KEY no descifra/,
    );
  });

  it('ninguna respuesta de la API contiene un secreto completo', async () => {
    // Recorre además las rutas de agentes que muestran la referencia a un secreto.
    const bot = await create(nextName(), VALUE);
    const created = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: {
        name: 'agente-fugas',
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'Rol.',
        maxDurationSeconds: 60,
        maxTurns: 5,
      },
    });
    const { agentId } = created.json<{ agentId: string }>();
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${agentId}`,
      payload: { slackBotTokenSecretId: bot.id, slackAppTokenSecretId: bot.id },
    });
    for (const url of [
      `${ctx.projectApi}/secrets`,
      `${ctx.projectApi}/agents`,
      `${ctx.projectApi}/agents/${agentId}`,
      `${ctx.projectApi}/agents/${agentId}/preview`,
      `${ctx.projectApi}/audit`,
      `${ctx.projectApi}/members`,
      '/api/auth/session',
      '/api/auth/me',
      '/api/projects',
    ]) {
      await admin.request({ method: 'GET', url });
    }
    // Los canales y usuarios de Slack del proyecto, que ahora cambia su admin, y su detalle.
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/slack-channels`,
      payload: { slackChannelId: 'C0FUGAS0001' },
    });
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/slack-users`,
      payload: { slackUserId: 'U0FUGAS0001' },
    });
    await admin.request({ method: 'GET', url: `/api/projects/${ctx.projectId}` });
    // Y lo que responde a quien lo busca desde otro proyecto, o como superadmin.
    const foreign = await ctx.loginAs('admin', { projectId: ctx.otherProjectId });
    const root = await ctx.loginAs('superadmin');
    for (const session of [foreign, root]) {
      for (const base of [ctx.projectApi, ctx.otherProjectApi]) {
        await session.request({ method: 'GET', url: `${base}/secrets` });
        await session.request({ method: 'GET', url: `${base}/agents/${agentId}` });
        await session.request({ method: 'GET', url: `${base}/audit` });
        await session.request({
          method: 'PUT',
          url: `${base}/secrets/${bot.id}/value`,
          payload: { value: VALUE },
        });
      }
    }

    // Miembros por correo y clonado: lo que responden, también cuando rechazan. El agente clonado
    // tenía sus tokens de Slack en el origen; al destino no llega ni su referencia.
    for (const email of [foreign.user.email, 'nadie@example.com']) {
      await admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/members`,
        payload: { email, role: 'lector' },
      });
    }
    for (const session of [foreign, root]) {
      for (const ifExists of ['skip', 'new-version']) {
        const cloned = await session.request({
          method: 'POST',
          url: `${ctx.otherProjectApi}/clone`,
          payload: { sourceProjectId: ctx.projectId, agents: [agentId], ifExists },
        });
        expect(cloned.statusCode, cloned.body).toBe(200);
      }
    }
    await root.request({ method: 'GET', url: `${ctx.otherProjectApi}/audit` });
    await root.request({ method: 'GET', url: `${ctx.otherProjectApi}/agents` });
    const [copy] = await ctx.database.db
      .select()
      .from(agents)
      .where(eq(agents.projectId, ctx.otherProjectId));
    expect(copy).toMatchObject({
      name: 'agente-fugas',
      slackBotTokenSecretId: null,
      slackAppTokenSecretId: null,
    });

    // Restablecer una contraseña tampoco devuelve ni deja rastro de ella ni de su hash.
    const superadmin = await ctx.loginAs('superadmin');
    const target = await ctx.createUser('lector');
    const reset = await superadmin.request({
      method: 'PUT',
      url: `/api/users/${target.id}/password`,
      payload: { password: PASSWORD_FRAGMENT },
    });
    expect(reset.statusCode).toBe(204);

    expect(responses.length).toBeGreaterThan(40);
    const all = responses.join('\n');
    expect(all).not.toMatch(/argon2/);
    for (const fragment of [
      PASSWORD_FRAGMENT,
      VALUE,
      ROTATED,
      'AAAAbbbbCCCC',
      'EEEEffffGGGG',
      key.toString('base64'),
      key.toString('hex'),
    ]) {
      expect(all).not.toContain(fragment);
    }
    expect(all).not.toMatch(/encrypted|encryptedValue/i);
    // Y tampoco quedó en auditoría.
    const audit = JSON.stringify(await ctx.database.db.select().from(auditLog));
    expect(audit).not.toContain('AAAAbbbb');
    expect(audit).not.toContain('EEEEffff');
    expect(audit).not.toContain(PASSWORD_FRAGMENT);
  });
});
