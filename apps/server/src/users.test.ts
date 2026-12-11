import { userListResponseSchema, userResponseSchema } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from './auth/passwords.js';
import { TEST_PASSWORD, createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, sessions, users } = schema;

let ctx: TestContext;
let admin: LoggedIn;

// Base nueva por prueba: las del último administrador dependen de cuántos administradores hay.
beforeEach(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
});

afterEach(async () => {
  await ctx.destroy();
});

function auditFor(entityId: string) {
  return ctx.database.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityType, 'user'), eq(auditLog.entityId, entityId)))
    .orderBy(auditLog.id);
}

function patch(session: LoggedIn, id: string, payload: Record<string, unknown>) {
  return session.request({ method: 'PATCH', url: `/api/users/${id}`, payload });
}

describe('crear usuarios', () => {
  it('crea el usuario con contraseña argon2id y lo deja en auditoría', async () => {
    const response = await admin.request({
      method: 'POST',
      url: '/api/users',
      payload: {
        email: 'Nueva@Example.com',
        name: 'Nueva Persona',
        password: 'una-contraseña-larga',
        role: 'operador',
      },
    });

    expect(response.statusCode).toBe(201);
    const { user } = userResponseSchema.parse(response.json());
    expect(user).toMatchObject({ email: 'Nueva@Example.com', role: 'operador', active: true });
    expect(response.body).not.toMatch(/password|hash|argon2/i);

    const [row] = await ctx.database.db.select().from(users).where(eq(users.id, user.id));
    expect(row?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(row?.passwordHash ?? '', 'una-contraseña-larga')).toBe(true);

    const entries = await auditFor(user.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorUserId: admin.user.id,
      action: 'user.create',
      details: { email: 'Nueva@Example.com', name: 'Nueva Persona', role: 'operador' },
    });
    // Ni la contraseña ni su hash llegan a auditoría.
    expect(JSON.stringify(entries)).not.toMatch(/una-contraseña-larga|argon2/);

    // Y el usuario nuevo puede entrar.
    await expect(ctx.login('nueva@example.com', 'una-contraseña-larga')).resolves.toBeDefined();
  });

  it('rechaza un correo repetido aunque cambien las mayúsculas', async () => {
    await ctx.createUser('lector', { email: 'repetido@example.com' });
    const response = await admin.request({
      method: 'POST',
      url: '/api/users',
      payload: { email: 'REPETIDO@example.com', password: TEST_PASSWORD, role: 'lector' },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'conflict' });
  });

  it.each([
    ['contraseña corta', { email: 'a@example.com', password: 'corta', role: 'lector' }],
    ['correo inválido', { email: 'no-es-correo', password: TEST_PASSWORD, role: 'lector' }],
    ['rol desconocido', { email: 'a@example.com', password: TEST_PASSWORD, role: 'root' }],
    ['sin contraseña', { email: 'a@example.com', role: 'lector' }],
  ])('rechaza %s con 400 y no escribe nada', async (_name, payload) => {
    const response = await admin.request({ method: 'POST', url: '/api/users', payload });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
    expect(await ctx.database.db.select().from(users)).toHaveLength(1);
  });
});

describe('listar usuarios', () => {
  it('devuelve todos sin campos sensibles', async () => {
    await ctx.createUser('lector');
    const response = await admin.request({ method: 'GET', url: '/api/users' });

    expect(response.statusCode).toBe(200);
    const body = userListResponseSchema.parse(response.json());
    expect(body.users).toHaveLength(2);
    expect(Object.keys(response.json<{ users: object[] }>().users[0] ?? {}).sort()).toEqual(
      ['active', 'createdAt', 'email', 'id', 'isSuperadmin', 'name', 'role', 'updatedAt'].sort(),
    );
    expect(response.body).not.toMatch(/password|hash|argon2/i);
  });
});

describe('cambiar rol y desactivar', () => {
  it('cambia el rol y lo audita con el valor anterior y el nuevo', async () => {
    const target = await ctx.createUser('lector');
    const response = await patch(admin, target.id, { role: 'operador' });

    expect(response.statusCode).toBe(200);
    expect(userResponseSchema.parse(response.json()).user.role).toBe('operador');
    const entries = await auditFor(target.id);
    expect(entries.map((entry) => [entry.action, entry.details])).toEqual([
      ['user.change_role', { email: target.email, from: 'lector', to: 'operador' }],
    ]);
  });

  it('el nuevo rol vale de inmediato en la sesión ya abierta', async () => {
    const operador = await ctx.loginAs('operador');
    expect((await operador.request({ method: 'GET', url: '/api/users' })).statusCode).toBe(403);

    await patch(admin, operador.user.id, { role: 'admin' });

    expect((await operador.request({ method: 'GET', url: '/api/users' })).statusCode).toBe(200);
  });

  it('desactivar invalida las sesiones abiertas del usuario y lo audita', async () => {
    const target = await ctx.loginAs('operador');
    const secondDevice = await ctx.login(target.user.email);
    expect((await target.request({ method: 'GET', url: '/api/auth/session' })).statusCode).toBe(
      200,
    );

    const response = await patch(admin, target.user.id, { active: false });

    expect(response.statusCode).toBe(200);
    expect(userResponseSchema.parse(response.json()).user.active).toBe(false);
    const open = await ctx.database.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, target.user.id));
    expect(open).toHaveLength(0);
    for (const session of [target, secondDevice]) {
      const after = await session.request({ method: 'GET', url: '/api/auth/session' });
      expect(after.statusCode).toBe(401);
    }
    // Tampoco puede volver a entrar.
    const retry = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: target.user.email, password: TEST_PASSWORD },
    });
    expect(retry.statusCode).toBe(401);

    const entries = await auditFor(target.user.id);
    expect(entries.at(-1)).toMatchObject({
      actorUserId: admin.user.id,
      action: 'user.deactivate',
      details: { email: target.user.email, sessionsClosed: 2 },
    });
  });

  it('reactivar permite entrar de nuevo y queda en auditoría', async () => {
    const target = await ctx.createUser('lector', { active: false });
    const response = await patch(admin, target.id, { active: true });

    expect(response.statusCode).toBe(200);
    await expect(ctx.login(target.email)).resolves.toBeDefined();
    expect((await auditFor(target.id)).map((entry) => entry.action)).toContain('user.activate');
  });

  it('un cambio que no cambia nada no escribe auditoría', async () => {
    const target = await ctx.createUser('lector');
    const response = await patch(admin, target.id, { role: 'lector', active: true });

    expect(response.statusCode).toBe(200);
    expect(await auditFor(target.id)).toHaveLength(0);
  });

  it('responde 404 si el usuario no existe y 400 si el id no es válido', async () => {
    const missing = await patch(admin, '00000000-0000-4000-8000-000000000000', { active: false });
    const invalid = await patch(admin, 'no-es-uuid', { active: false });

    expect(missing.statusCode).toBe(404);
    expect(invalid.statusCode).toBe(400);
  });
});

describe('último administrador', () => {
  it('no se puede desactivar', async () => {
    const response = await patch(admin, admin.user.id, { active: false });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'last_admin' });
    const [row] = await ctx.database.db.select().from(users).where(eq(users.id, admin.user.id));
    expect(row).toMatchObject({ role: 'admin', active: true });
    expect(await auditFor(admin.user.id)).toHaveLength(1); // solo su auth.login
  });

  it.each(['operador', 'lector'])('no se le puede cambiar el rol a %s', async (role) => {
    const response = await patch(admin, admin.user.id, { role });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'last_admin' });
  });

  it('un administrador inactivo no cuenta como respaldo', async () => {
    await ctx.createUser('admin', { active: false });
    const response = await patch(admin, admin.user.id, { role: 'operador' });

    expect(response.statusCode).toBe(409);
  });

  it('con dos administradores activos sí se puede quitar uno, pero no el que queda', async () => {
    const second = await ctx.loginAs('admin');

    const first = await patch(second, admin.user.id, { role: 'lector' });
    expect(first.statusCode).toBe(200);

    const last = await patch(second, second.user.id, { active: false });
    expect(last.statusCode).toBe(409);
    expect(last.json()).toMatchObject({ code: 'last_admin' });
  });

  it('dos cambios simultáneos no dejan el sistema sin administrador', async () => {
    const second = await ctx.loginAs('admin');

    const results = await Promise.all([
      patch(admin, second.user.id, { active: false }),
      patch(second, admin.user.id, { active: false }),
    ]);

    const active = await ctx.database.db
      .select()
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.active, true)));
    expect(active).toHaveLength(1);
    // Una gana; la otra choca con la regla o llega con la sesión ya cerrada.
    expect(results.map((response) => response.statusCode).sort()).toContain(200);
    expect(results.filter((response) => response.statusCode === 200)).toHaveLength(1);
  });
});
