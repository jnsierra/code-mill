import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

/** Conexión de Drizzle con el esquema completo; también es el tipo de una transacción. */
export type Db = NodePgDatabase<typeof schema>;

export interface Database {
  db: Db;
  pool: pg.Pool;
  /** Resuelve si Postgres responde; rechaza si no hay conexión o tarda demasiado. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export interface DatabaseOptions {
  /** Se llama cuando se pierde una conexión inactiva, por ejemplo al detener Postgres. */
  onIdleError?: (error: Error) => void;
}

const CONNECTION_TIMEOUT_MS = 2000;
const PING_TIMEOUT_MS = 2000;

export function createDatabase(databaseUrl: string, options: DatabaseOptions = {}): Database {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  });
  // Sin un manejador, perder una conexión inactiva tumba el proceso.
  pool.on('error', options.onIdleError ?? (() => undefined));

  return {
    db: drizzle(pool, { schema }),
    pool,
    async ping() {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Postgres no respondió en ${PING_TIMEOUT_MS} ms`));
        }, PING_TIMEOUT_MS);
      });
      try {
        await Promise.race([pool.query('SELECT 1'), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      await pool.end();
    },
  };
}
