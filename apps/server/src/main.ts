import {
  createDatabase,
  ensureDefaultSettings,
  runMigrations,
  seedDatabaseIfEmpty,
} from '@code-mill/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();

const database = createDatabase(config.databaseUrl, {
  onIdleError: (error) => {
    app.log.warn({ err: error }, 'postgres: se perdió una conexión inactiva');
  },
});

const app = await buildApp({
  logger: { level: config.logLevel },
  webDist: config.webDist,
  pingDatabase: () => database.ping(),
});

// La base queda lista antes de aceptar tráfico. Si esto falla, el proceso termina con error.
await runMigrations(database);
app.log.info('migraciones al día');
await ensureDefaultSettings(database.db);
if (config.seedsDir !== undefined) {
  const seeded = await seedDatabaseIfEmpty(database.db, config.seedsDir);
  if (seeded === null) {
    app.log.info('datos iniciales: la base ya tiene datos, no se carga nada');
  } else {
    app.log.info({ created: seeded.created }, 'datos iniciales cargados');
  }
}

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'cerrando');
  try {
    await app.close();
    await database.close();
    process.exitCode = 0;
  } catch (error) {
    app.log.error({ err: error }, 'error al cerrar');
    process.exitCode = 1;
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.host, port: config.port });
