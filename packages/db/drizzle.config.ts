import { defineConfig } from 'drizzle-kit';

// Solo se usa para generar migraciones (`pnpm db:generate`); no necesita conexión a la base.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
});
