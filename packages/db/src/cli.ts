import { fileURLToPath } from 'node:url';
import { createDatabase } from './client.js';
import { runMigrations } from './migrate.js';
import { ensureDefaultSettings, seedDatabase } from './seed.js';

// Uso: cli.ts migrate | seed. Lee DATABASE_URL y, opcionalmente, SEEDS_DIR.

const command = process.argv[2];
const databaseUrl = process.env.DATABASE_URL;
const seedsDir = process.env.SEEDS_DIR ?? fileURLToPath(new URL('../../../seeds', import.meta.url));

if (command !== 'migrate' && command !== 'seed') {
  console.error('Uso: cli.ts migrate | seed');
  process.exit(2);
}
if (databaseUrl === undefined || databaseUrl === '') {
  console.error('Falta DATABASE_URL. Copia .env.example a .env y complétalo.');
  process.exit(2);
}

const database = createDatabase(databaseUrl);
try {
  await runMigrations(database);
  console.log('Migraciones al día.');
  if (command === 'seed') {
    await ensureDefaultSettings(database.db);
    const projectName = process.env.SEED_PROJECT?.trim()
      ? process.env.SEED_PROJECT.trim()
      : undefined;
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
