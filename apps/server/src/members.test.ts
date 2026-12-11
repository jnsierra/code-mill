import { projectMemberListResponseSchema, projectMemberResponseSchema } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, projectMembers } = schema;

let ctx: TestContext;
let admin: LoggedIn;

// Base nueva por prueba: las del último admin dependen de cuántos admins tiene el proyecto.
beforeEach(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
});

afterEach(async () => {
  await ctx.destroy();
});

const put = (session: LoggedIn, userId: string, role: string, api = ctx.projectApi) =>
  session.request({ method: 'PUT', url: `${api}/members/${userId}`, payload: { role } });
const remove = (session: LoggedIn, userId: string, api = ctx.projectApi) =>
  session.request({ method: 'DELETE', url: `${api}/members/${userId}` });

async function listMembers(session: LoggedIn = admin, api = ctx.projectApi) {
  const response = await session.request({ method: 'GET', url: `${api}/members` });
  expect(response.statusCode, response.body).toBe(200);
  return projectMemberListResponseSchema.parse(response.json()).members;
}

function auditOf(userId: string) {
  return ctx.database.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityType, 'user'), eq(auditLog.entityId, userId)))
    .orderBy(auditLog.id);
}

describe('miembros de un proyecto', () => {
  it('lista a los del proyecto, con su rol y sin campos sensibles', async () => {
    const operador = await ctx.createUser('operador');
    await ctx.createUser('lector', { projectId: ctx.otherProjectId });

    const response = await admin.request({ method: 'GET', url: `${ctx.projectApi}/members` });
    const { members } = projectMemberListResponseSchema.parse(response.json());

    expect(members.map((member) => [member.userId, member.role]).sort()).toEqual(
      [
        [admin.user.id, 'admin'],
        [operador.id, 'operador'],
      ].sort(),
    );
    expect(Object.keys(response.json<{ members: object[] }>().members[0] ?? {}).sort()).toEqual([
      'active',
      'createdAt',
      'email',
      'name',
      'role',
      'userId',
    ]);
    expect(response.body).not.toMatch(/password|hash|argon2/i);
  });

  it('agrega a una persona, le cambia el rol y lo audita en el proyecto', async () => {
    // Alguien de otro proyecto, que hasta ahora no ve este.
    const outsider = await ctx.loginAs('lector', { projectId: ctx.otherProjectId });
    const agents = { method: 'GET' as const, url: `${ctx.projectApi}/agents` };
    expect((await outsider.request(agents)).statusCode).toBe(404);

    const added = await put(admin, outsider.user.id, 'lector');
    expect(added.statusCode, added.body).toBe(200);
    expect(projectMemberResponseSchema.parse(added.json()).member).toMatchObject({
      userId: outsider.user.id,
      email: outsider.user.email,
      role: 'lector',
    });
    // Vale de inmediato en la sesión ya abierta.
    expect((await outsider.request(agents)).statusCode).toBe(200);
    const write = { method: 'POST' as const, url: `${ctx.projectApi}/runs`, payload: {} };
    expect((await outsider.request(write)).statusCode).toBe(403);

    const promoted = await put(admin, outsider.user.id, 'operador');
    expect(projectMemberResponseSchema.parse(promoted.json()).member.role).toBe('operador');
    expect((await outsider.request(write)).statusCode).toBe(400); // ya pasa el control de acceso

    // Repetir el mismo rol no cambia ni audita nada.
    expect((await put(admin, outsider.user.id, 'operador')).statusCode).toBe(200);
    const entries = (await auditOf(outsider.user.id)).filter((entry) =>
      entry.action.startsWith('member.'),
    );
    expect(
      entries.map((entry) => [entry.action, entry.projectId, entry.actorUserId, entry.details]),
    ).toEqual([
      ['member.add', ctx.projectId, admin.user.id, { email: outsider.user.email, role: 'lector' }],
      [
        'member.change_role',
        ctx.projectId,
        admin.user.id,
        { email: outsider.user.email, from: 'lector', to: 'operador' },
      ],
    ]);
    // Su rol en el otro proyecto no cambió.
    const other = await listMembers(
      await ctx.loginAs('admin', { projectId: ctx.otherProjectId }),
      ctx.otherProjectApi,
    );
    expect(other.find((member) => member.userId === outsider.user.id)?.role).toBe('lector');
  });

  it('quita a una persona: deja de ver el proyecto en el acto, y queda en auditoría', async () => {
    const operador = await ctx.loginAs('operador');
    const agents = { method: 'GET' as const, url: `${ctx.projectApi}/agents` };
    expect((await operador.request(agents)).statusCode).toBe(200);

    const removed = await remove(admin, operador.user.id);
    expect(removed.statusCode).toBe(204);
    expect((await operador.request(agents)).statusCode).toBe(404);
    expect((await listMembers()).map((member) => member.userId)).toEqual([admin.user.id]);
    expect((await auditOf(operador.user.id)).at(-1)).toMatchObject({
      action: 'member.remove',
      projectId: ctx.projectId,
      details: { email: operador.user.email, role: 'operador' },
    });

    // Quitar a quien no es miembro, o a un usuario que no existe: 404.
    expect((await remove(admin, operador.user.id)).statusCode).toBe(404);
    expect((await remove(admin, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });

  it('rechaza un rol desconocido, un usuario que no existe y un id mal formado', async () => {
    const target = await ctx.createUser('lector');
    expect((await put(admin, target.id, 'superadmin')).statusCode).toBe(400);
    expect((await put(admin, target.id, 'root')).statusCode).toBe(400);
    expect((await put(admin, '00000000-0000-4000-8000-000000000000', 'lector')).statusCode).toBe(
      404,
    );
    expect((await put(admin, 'no-es-uuid', 'lector')).statusCode).toBe(400);
  });

  it('solo el admin del proyecto administra miembros; el de otro proyecto no existe aquí', async () => {
    const target = await ctx.createUser('lector');
    for (const role of ['operador', 'lector'] as const) {
      const session = await ctx.loginAs(role);
      expect(
        (await session.request({ method: 'GET', url: `${ctx.projectApi}/members` })).statusCode,
      ).toBe(403);
      expect((await put(session, target.id, 'admin')).statusCode).toBe(403);
      expect((await remove(session, target.id)).statusCode).toBe(403);
    }
    const foreignAdmin = await ctx.loginAs('admin', { projectId: ctx.otherProjectId });
    expect((await put(foreignAdmin, foreignAdmin.user.id, 'admin')).statusCode).toBe(404);
    expect((await remove(foreignAdmin, target.id)).statusCode).toBe(404);
    expect(
      (await foreignAdmin.request({ method: 'GET', url: `${ctx.projectApi}/members` })).statusCode,
    ).toBe(404);
    expect((await listMembers()).find((member) => member.userId === target.id)?.role).toBe(
      'lector',
    );
  });

  it('un superadmin administra los miembros de cualquier proyecto sin ser miembro', async () => {
    const root = await ctx.loginAs('superadmin');
    const target = await ctx.createUser('lector', { projectId: ctx.otherProjectId });

    expect((await put(root, target.id, 'admin')).statusCode).toBe(200);
    const members = await listMembers(root);
    expect(members.map((member) => member.userId)).not.toContain(root.user.id);
    expect(members.find((member) => member.userId === target.id)?.role).toBe('admin');
  });
});

describe('último admin de un proyecto', () => {
  it('no se le puede quitar ni bajar el rol', async () => {
    for (const response of [
      await remove(admin, admin.user.id),
      await put(admin, admin.user.id, 'operador'),
      await put(admin, admin.user.id, 'lector'),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ code: 'last_admin' });
    }
    expect(await listMembers()).toMatchObject([{ userId: admin.user.id, role: 'admin' }]);
  });

  it('tampoco lo puede hacer un superadmin, que no cuenta como admin del proyecto', async () => {
    const root = await ctx.loginAs('superadmin');
    expect((await remove(root, admin.user.id)).statusCode).toBe(409);
    expect((await put(root, admin.user.id, 'lector')).statusCode).toBe(409);
  });

  it('el admin de otro proyecto no cuenta como respaldo', async () => {
    await ctx.createUser('admin', { projectId: ctx.otherProjectId });
    expect((await remove(admin, admin.user.id)).statusCode).toBe(409);
  });

  it('con dos admins sí se puede quitar uno, pero no el que queda', async () => {
    const second = await ctx.loginAs('admin');

    expect((await put(second, admin.user.id, 'lector')).statusCode).toBe(200);
    const last = await remove(second, second.user.id);
    expect(last.statusCode).toBe(409);
    expect(last.json()).toMatchObject({ code: 'last_admin' });
  });

  it('dos cambios simultáneos no dejan el proyecto sin admin', async () => {
    const second = await ctx.loginAs('admin');

    const results = await Promise.all([
      remove(admin, second.user.id),
      remove(second, admin.user.id),
    ]);

    const admins = await ctx.database.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, ctx.projectId), eq(projectMembers.role, 'admin')));
    expect(admins).toHaveLength(1);
    // Una gana; la otra choca con la regla o llega cuando ya no es miembro.
    expect(results.filter((response) => response.statusCode === 204)).toHaveLength(1);
  });
});
