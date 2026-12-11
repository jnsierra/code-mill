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
      url: '/api/secrets',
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
    expect(await readSecretValue(ctx.database.db, key, secret.id)).toBe(VALUE);
  });

  it('recorta espacios y saltos de línea al pegar', async () => {
    const secret = await create(nextName(), `  ${VALUE}\n`);
    expect(await readSecretValue(ctx.database.db, key, secret.id)).toBe(VALUE);
  });

  it('rotar cambia el valor y conserva el identificador', async () => {
    const secret = await create();
    const response = await admin.request({
      method: 'PUT',
      url: `/api/secrets/${secret.id}/value`,
      payload: { value: ROTATED },
    });

    expect(response.statusCode).toBe(200);
    expect(secretResponseSchema.parse(response.json()).secret).toMatchObject({
      id: secret.id,
      hint: 'hhhh',
    });
    expect(await readSecretValue(ctx.database.db, key, secret.id)).toBe(ROTATED);
  });

  it('rechaza nombre repetido, nombre inválido y valor vacío', async () => {
    const secret = await create();
    const post = (payload: Record<string, unknown>) =>
      admin.request({ method: 'POST', url: '/api/secrets', payload });

    expect((await post({ name: secret.name, value: VALUE })).statusCode).toBe(409);
    expect((await post({ name: 'con espacio', value: VALUE })).statusCode).toBe(400);
    expect((await post({ name: nextName(), value: '   ' })).statusCode).toBe(400);
  });

  it('un error de validación no devuelve el valor enviado', async () => {
    const response = await admin.request({
      method: 'POST',
      url: '/api/secrets',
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
      (await admin.request({ method: 'GET', url: '/api/secrets' })).json(),
    );
    expect(list.secrets.find((secret) => secret.id === used.id)?.usedBy).toEqual([
      { agentId: agent?.id, agentName: 'agente-con-token' },
    ]);

    const blocked = await admin.request({ method: 'DELETE', url: `/api/secrets/${used.id}` });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json<{ error: string }>().error).toContain('agente-con-token');

    expect(
      (await admin.request({ method: 'DELETE', url: `/api/secrets/${free.id}` })).statusCode,
    ).toBe(204);
    expect(await readSecretValue(ctx.database.db, key, free.id)).toBeNull();
  });

  it('audita crear, rotar y borrar con el nombre y sin el valor', async () => {
    const secret = await create();
    await admin.request({
      method: 'PUT',
      url: `/api/secrets/${secret.id}/value`,
      payload: { value: ROTATED },
    });
    await admin.request({ method: 'DELETE', url: `/api/secrets/${secret.id}` });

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
        { method: 'GET', url: '/api/secrets' },
        { method: 'POST', url: '/api/secrets', payload: { name: nextName(), value: VALUE } },
        { method: 'PUT', url: `/api/secrets/${secret.id}/value`, payload: { value: ROTATED } },
        { method: 'DELETE', url: `/api/secrets/${secret.id}` },
      ] as const;
      for (const attempt of attempts) {
        expect((await session.request(attempt)).statusCode, `${role} ${attempt.method}`).toBe(403);
      }
    }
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
      url: '/api/agents',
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
      url: `/api/agents/${agentId}`,
      payload: { slackBotTokenSecretId: bot.id, slackAppTokenSecretId: bot.id },
    });
    for (const url of [
      '/api/secrets',
      '/api/agents',
      `/api/agents/${agentId}`,
      `/api/agents/${agentId}/preview`,
      '/api/auth/session',
    ]) {
      await admin.request({ method: 'GET', url });
    }

    expect(responses.length).toBeGreaterThan(40);
    const all = responses.join('\n');
    for (const fragment of [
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
  });
});
