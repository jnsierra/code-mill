import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineProject } from 'vitest/config';

// Las pruebas de API usan el Postgres de Docker (`pnpm db:up`), igual que las de packages/db:
// DATABASE_URL del .env de la raíz, y una base temporal por archivo de pruebas.
const env = loadEnv('test', fileURLToPath(new URL('../..', import.meta.url)), '');
const databaseUrl = process.env.TEST_DATABASE_URL ?? env.TEST_DATABASE_URL ?? env.DATABASE_URL;

export default defineProject({
  // Resuelve los paquetes internos desde su código fuente, sin compilarlos antes.
  resolve: { conditions: ['@code-mill/source'] },
  ssr: { resolve: { conditions: ['@code-mill/source'] } },
  test: {
    name: 'server',
    environment: 'node',
    env: databaseUrl === undefined ? {} : { TEST_DATABASE_URL: databaseUrl },
  },
});
