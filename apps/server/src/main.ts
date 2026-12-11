import {
  createDatabase,
  ensureDefaultSettings,
  runMigrations,
  seedDatabaseIfEmpty,
} from '@code-mill/db';
import { buildApp } from './app.js';
import { deleteExpiredSessions } from './auth/sessions.js';
import { loadConfig } from './config.js';
import { ensureFirstAdmin } from './first-admin.js';
import { startFlowEngine } from './flows/engine.js';
import { bootstrapProjects } from './projects/bootstrap.js';
import { ArtifactStore } from './runs/artifacts.js';
import { startRunSweeper } from './runs/sweeper.js';
import { assertMasterKeyMatches } from './secrets/store.js';
import { boltConnect, createWebSlackApi } from './slack/bolt.js';
import { SlackManager, type SlackManagerOptions } from './slack/manager.js';

const config = loadConfig();

const database = createDatabase(config.databaseUrl, {
  onIdleError: (error) => {
    app.log.warn({ err: error }, 'postgres: se perdió una conexión inactiva');
  },
});

// El gestor de Slack escribe en el log de la aplicación, que se crea después.
const slackLog: SlackManagerOptions['log'] = {
  info: (data, message) => {
    app.log.info(data, message);
  },
  warn: (data, message) => {
    app.log.warn(data, message);
  },
  error: (data, message) => {
    app.log.error(data, message);
  },
};
const slack = new SlackManager({
  db: database.db,
  secretsKey: config.secretsKey,
  artifacts: new ArtifactStore(config.artifactsDir),
  panelUrl: config.panelUrl,
  connect: boltConnect(slackLog),
  createApi: createWebSlackApi,
  log: slackLog,
});

const app = await buildApp({
  slack,
  logger: { level: config.logLevel },
  webDist: config.webDist,
  seedsDir: config.seedsDir,
  db: database.db,
  secretsKey: config.secretsKey,
  artifactsDir: config.artifactsDir,
  sessionTtlMs: config.sessionTtlMs,
  pingDatabase: () => database.ping(),
});

// La base queda lista antes de aceptar tráfico. Si esto falla, el proceso termina con error.
await runMigrations(database, {
  onNotice: (message) => {
    app.log.info(message);
  },
});
app.log.info('migraciones al día');
await assertMasterKeyMatches(database.db, config.secretsKey);
await ensureDefaultSettings(database.db);
if (config.seedsDir !== undefined) {
  const seeded = await seedDatabaseIfEmpty(database.db, config.seedsDir);
  if (seeded === null) {
    app.log.info('datos iniciales: la base ya tiene datos, no se carga nada');
  } else {
    app.log.info({ created: seeded.created }, 'datos iniciales cargados');
  }
  // Todo proyecto activo tiene sus agentes de sistema: a los que ya existían se les crean aquí.
  await bootstrapProjects(database.db, config.seedsDir, {
    info: (data, message) => {
      app.log.info(data, message);
    },
    warn: (data, message) => {
      app.log.warn(data, message);
    },
  });
}

const firstAdmin = await ensureFirstAdmin(database.db, config.firstAdmin);
if (firstAdmin === 'created') {
  app.log.info('primer administrador creado desde ADMIN_EMAIL');
} else if (firstAdmin === 'not-configured') {
  app.log.warn(
    'no hay usuarios y faltan ADMIN_EMAIL y ADMIN_PASSWORD: nadie puede iniciar sesión en el panel',
  );
}
await deleteExpiredSessions(database.db);
const stopSweeper = startRunSweeper(database.db, app.log);
const stopFlowEngine = startFlowEngine(database.db, app.log);
slack.start();

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'cerrando');
  try {
    stopSweeper();
    stopFlowEngine();
    await slack.stop();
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
