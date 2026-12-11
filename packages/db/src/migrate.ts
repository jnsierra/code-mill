import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Database } from './client.js';

/** Carpeta de migraciones del paquete; la ruta vale igual desde `src/` y desde `dist/`. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

// Identificador arbitrario del candado: evita que dos procesos migren a la vez.
const MIGRATION_LOCK_ID = 727_001;

export interface MigrateOptions {
  /**
   * Proyecto (nombre o id) que recibe lo que ninguna ejecución ata a otro: agentes sin
   * ejecuciones, skills y secretos sin uso, flujos sin corridas (migración `multi_proyecto`).
   * Por defecto, `MIGRATION_DEFAULT_PROJECT`. Sin valor y con un solo proyecto, ese.
   */
  defaultProject?: string;
  /** Recibe los avisos que emite una migración (el reparto de `multi_proyecto`). */
  onNotice?: (message: string) => void;
}

/** Aplica las migraciones pendientes. No hace nada si la base ya está al día. */
export async function runMigrations(
  database: Database,
  options: MigrateOptions = {},
): Promise<void> {
  const defaultProject = options.defaultProject ?? process.env.MIGRATION_DEFAULT_PROJECT ?? '';
  const onNotice =
    options.onNotice ??
    ((message: string) => {
      console.log(message);
    });
  const client = await database.pool.connect();
  const listener = (notice: { message?: string | undefined }): void => {
    if (notice.message !== undefined) onNotice(notice.message);
  };
  client.on('notice', listener);
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    try {
      // Parámetro de sesión que lee la migración `multi_proyecto`; vale para esta conexión.
      await client.query("SELECT set_config('code_mill.default_project', $1, false)", [
        defaultProject,
      ]);
      await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
    }
  } finally {
    client.off('notice', listener);
    client.release();
  }
}
