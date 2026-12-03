import pg from 'pg';

export interface Database {
  /** Resuelve si Postgres responde; rechaza si no hay conexión o tarda demasiado. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

const PING_TIMEOUT_MS = 2000;

export function createDatabase(databaseUrl: string, onIdleError: (error: Error) => void): Database {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: PING_TIMEOUT_MS,
    query_timeout: PING_TIMEOUT_MS,
  });
  // Sin este manejador, perder una conexión inactiva (por ejemplo al detener db) tumba el proceso.
  pool.on('error', onIdleError);

  return {
    async ping() {
      await pool.query('SELECT 1');
    },
    async close() {
      await pool.end();
    },
  };
}
