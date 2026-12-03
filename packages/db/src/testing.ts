import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDatabase, type Database } from './client.js';
import { runMigrations } from './migrate.js';

export interface TestDatabase extends Database {
  /** Cierra las conexiones y borra la base temporal. */
  destroy(): Promise<void>;
}

/**
 * Crea una base temporal vacía en el Postgres de pruebas y, salvo que se pida lo contrario,
 * le aplica las migraciones. Cada archivo de pruebas usa la suya, así no se pisan entre sí.
 */
export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (adminUrl === undefined || adminUrl === '') {
    throw new Error(
      'Las pruebas de packages/db necesitan Postgres: define DATABASE_URL en .env y ejecuta "pnpm db:up".',
    );
  }

  const name = `codemill_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    throw new Error(
      'No se pudo crear la base de pruebas. ¿Está Postgres arriba? Ejecuta "pnpm db:up".',
      { cause: error },
    );
  } finally {
    await admin.end().catch(() => undefined);
  }

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const database = createDatabase(url.toString());
  if (options.migrate !== false) await runMigrations(database);

  return {
    ...database,
    async destroy() {
      await database.close();
      const cleaner = new pg.Client({ connectionString: adminUrl });
      await cleaner.connect();
      try {
        await cleaner.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await cleaner.end();
      }
    },
  };
}

/** Código SQLSTATE del error de Postgres, aunque Drizzle lo haya envuelto. */
export function pgErrorCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

/** Nombre de la restricción que falló, aunque Drizzle haya envuelto el error. */
export function pgConstraint(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const constraint = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
  }
  return undefined;
}

/** Ejecuta algo que debe fallar por una restricción y devuelve el nombre de esa restricción. */
export async function violatedConstraint(action: Promise<unknown>): Promise<string | undefined> {
  try {
    await action;
  } catch (error) {
    const constraint = pgConstraint(error);
    if (constraint === undefined) throw error;
    return constraint;
  }
  return undefined;
}
