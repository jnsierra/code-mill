import { fileURLToPath } from 'node:url';
import { createDatabase } from './client.js';
import { runMigrations } from './migrate.js';
import { ensureDefaultSettings, seedDatabase, seedProjectFromArgs } from './seed.js';

// Uso: cli.ts migrate | seed [--project <nombre>]. Lee DATABASE_URL y, opcionalmente, SEEDS_DIR.
// El proyecto al que entran las skills y los agentes de los seeds se dice con `--project` o con
// SEED_PROJECT (gana el argumento); sin ninguno vale solo si no hay dudas (ver `seedDatabase`).

const command = process.argv[2];
const databaseUrl = process.env.DATABASE_URL;
const seedsDir = process.env.SEEDS_DIR ?? fileURLToPath(new URL('../../../seeds', import.meta.url));

if (command !== 'migrate' && command !== 'seed') {
  console.error('Uso: cli.ts migrate | seed [--project <nombre>]');
  process.exit(2);
}
if (databaseUrl === undefined || databaseUrl === '') {
  console.error('Falta DATABASE_URL. Copia .env.example a .env y complétalo.');
  process.exit(2);
}

// Los argumentos se leen antes de abrir la base: un `--project` mal escrito no migra nada.
let projectName: string | undefined;
try {
  projectName =
    command === 'seed' ? seedProjectFromArgs(process.argv.slice(3), process.env) : undefined;
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}

const database = createDatabase(databaseUrl);
try {
  await runMigrations(database);
  console.log('Migraciones al día.');
  if (command === 'seed') {
    await ensureDefaultSettings(database.db);
    if (projectName !== undefined) console.log(`Proyecto destino de los seeds: ${projectName}`);
    const { created } = await seedDatabase(database.db, seedsDir, {
      ...(projectName === undefined ? {} : { projectName }),
    });
    console.log(`Proyectos creados: ${created.projects.join(', ') || 'ninguno'}`);
    console.log(`Skills creadas: ${created.skills.join(', ') || 'ninguna'}`);
    console.log(`Agentes creados: ${created.agents.join(', ') || 'ninguno'}`);
  }
} finally {
  await database.close();
}
