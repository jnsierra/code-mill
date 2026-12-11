import { schema } from '@code-mill/db';
import { createTestDatabase, type TestDatabase } from '@code-mill/db/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from './auth/passwords.js';
import { ensureFirstAdmin } from './first-admin.js';

const credentials = { email: 'primera@example.com', password: 'contraseña-inicial-1' };

let database: TestDatabase;

beforeEach(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  await database.destroy();
});

describe('primer administrador', () => {
  it('se crea si no hay ningún usuario, con auditoría y sin la contraseña en claro', async () => {
    expect(await ensureFirstAdmin(database.db, credentials)).toBe('created');

    const users = await database.db.select().from(schema.users);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      email: credentials.email,
      isSuperadmin: true,
      active: true,
    });
    expect(users[0]?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(users[0]?.passwordHash ?? '', credentials.password)).toBe(true);

    const audit = await database.db.select().from(schema.auditLog);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: null, action: 'user.bootstrap_admin' });
    expect(JSON.stringify(audit)).not.toMatch(/contraseña-inicial-1|argon2/);
  });

  it('no hace nada si ya existe algún usuario, aunque cambien las variables', async () => {
    await ensureFirstAdmin(database.db, credentials);
    const again = await ensureFirstAdmin(database.db, {
      email: 'otra@example.com',
      password: 'otra-contraseña-larga',
    });

    expect(again).toBe('users-exist');
    const users = await database.db.select().from(schema.users);
    expect(users.map((user) => user.email)).toEqual([credentials.email]);
    expect(await verifyPassword(users[0]?.passwordHash ?? '', credentials.password)).toBe(true);
  });

  it('sin variables no crea nada y lo avisa', async () => {
    expect(await ensureFirstAdmin(database.db, undefined)).toBe('not-configured');
    expect(await database.db.select().from(schema.users)).toHaveLength(0);
  });

  it('dos arranques a la vez crean un solo administrador', async () => {
    const results = await Promise.all([
      ensureFirstAdmin(database.db, credentials),
      ensureFirstAdmin(database.db, credentials),
    ]);

    expect(results.sort()).toEqual(['created', 'users-exist']);
    expect(await database.db.select().from(schema.users)).toHaveLength(1);
  });

  it('rechaza una contraseña corta sin escribirla en el error', async () => {
    const attempt = ensureFirstAdmin(database.db, { email: 'a@example.com', password: 'corta-1' });

    await expect(attempt).rejects.toThrow(/ADMIN_PASSWORD/);
    await expect(attempt).rejects.not.toThrow(/corta-1/);
    expect(await database.db.select().from(schema.users)).toHaveLength(0);
  });
});
