import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineProject } from 'vitest/config';

// Las pruebas usan el Postgres de Docker (`pnpm db:up`): toman DATABASE_URL del .env de la raíz
// y crean ahí una base temporal por archivo de pruebas. TEST_DATABASE_URL tiene prioridad.
const env = loadEnv('test', fileURLToPath(new URL('../..', import.meta.url)), '');
const databaseUrl = process.env.TEST_DATABASE_URL ?? env.TEST_DATABASE_URL ?? env.DATABASE_URL;

export default defineProject({
  resolve: { conditions: ['@code-mill/source'] },
  ssr: { resolve: { conditions: ['@code-mill/source'] } },
  test: {
    name: 'db',
    environment: 'node',
    env: databaseUrl === undefined ? {} : { TEST_DATABASE_URL: databaseUrl },
  },
});
