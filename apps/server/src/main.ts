import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db.js';

const config = loadConfig();

const app = await buildApp({
  logger: { level: config.logLevel },
  webDist: config.webDist,
  pingDatabase: () => database.ping(),
});

const database = createDatabase(config.databaseUrl, (error) => {
  app.log.warn({ err: error }, 'postgres: se perdió una conexión inactiva');
});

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
