import { z } from 'zod';

const envSchema = z.object({
  /** Por defecto solo escucha en la máquina local; la imagen de Docker lo cambia a 0.0.0.0. */
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Carpeta con el build del panel. Sin ella el servidor solo expone la API (modo desarrollo). */
  WEB_DIST: z.string().min(1).optional(),
  /** Carpeta de datos iniciales. Si está, una base sin proyectos, skills ni agentes se llena al arrancar. */
  SEEDS_DIR: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  webDist: string | undefined;
  seedsDir: string | undefined;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    // Solo nombres de variables y motivos; nunca valores, para no filtrar secretos al log.
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Configuración inválida: ${problems}`);
  }
  return {
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    databaseUrl: parsed.data.DATABASE_URL,
    webDist: parsed.data.WEB_DIST,
    seedsDir: parsed.data.SEEDS_DIR,
    logLevel: parsed.data.LOG_LEVEL,
  };
}
