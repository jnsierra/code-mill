import { createUserRequestSchema } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { sql } from 'drizzle-orm';
import { recordAudit } from './audit.js';
import { hashPassword } from './auth/passwords.js';

export interface FirstAdminCredentials {
  email: string;
  password: string;
}

export type FirstAdminResult = 'created' | 'users-exist' | 'not-configured';

// Identificador arbitrario del candado: dos arranques simultáneos no crean dos administradores.
const FIRST_ADMIN_LOCK_ID = 727_002;

/**
 * Crea el primer administrador (superadmin) con las credenciales de `ADMIN_EMAIL` y `ADMIN_PASSWORD`, solo
 * si la tabla de usuarios está vacía. Con algún usuario ya creado no hace nada: cambiar las
 * variables después no modifica ni resucita a nadie.
 */
export async function ensureFirstAdmin(
  db: Db,
  credentials: FirstAdminCredentials | undefined,
): Promise<FirstAdminResult> {
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).limit(1);
  if (existing) return 'users-exist';
  if (!credentials) return 'not-configured';

  const parsed = createUserRequestSchema.safeParse({
    email: credentials.email,
    password: credentials.password,
    name: 'Administrador',
    isSuperadmin: true,
  });
  if (!parsed.success) {
    // Solo qué variable falla y por qué; el valor no se escribe en el log.
    const problems = parsed.error.issues
      .map(
        (issue) =>
          `${issue.path[0] === 'email' ? 'ADMIN_EMAIL' : 'ADMIN_PASSWORD'}: ${issue.message}`,
      )
      .join('; ');
    throw new Error(`Primer administrador inválido: ${problems}`);
  }
  const passwordHash = await hashPassword(parsed.data.password);

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${FIRST_ADMIN_LOCK_ID})`);
    const [raced] = await tx.select({ id: schema.users.id }).from(schema.users).limit(1);
    if (raced) return 'users-exist';

    const [admin] = await tx
      .insert(schema.users)
      .values({
        email: parsed.data.email,
        name: parsed.data.name,
        isSuperadmin: true,
        passwordHash,
      })
      .returning({ id: schema.users.id, email: schema.users.email });
    if (!admin) throw new Error('no se pudo crear el primer administrador');
    await recordAudit(tx, {
      actorUserId: null,
      projectId: null,
      action: 'user.bootstrap_admin',
      entityType: 'user',
      entityId: admin.id,
      details: { email: admin.email, isSuperadmin: true },
    });
    return 'created';
  });
}
