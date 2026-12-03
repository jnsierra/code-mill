import { resolve } from 'node:path';
import { z } from 'zod';
import { parseMasterKey } from './secrets/crypto.js';

const emptyAsUndefined = (value: unknown) => (value === '' ? undefined : value);

const envSchema = z.object({
  /** Por defecto solo escucha en la máquina local; la imagen de Docker lo cambia a 0.0.0.0. */
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Carpeta con el build del panel. Sin ella el servidor solo expone la API (modo desarrollo). */
  WEB_DIST: z.string().min(1).optional(),
  /** Carpeta de datos iniciales. Si está, una base sin proyectos, skills ni agentes se llena al arrancar. */
  SEEDS_DIR: z.string().min(1).optional(),
  /** Carpeta donde se guardan los artefactos de las ejecuciones. */
  ARTIFACTS_DIR: z.string().min(1).default('./data/artifacts'),
  /** Dirección con la que la gente abre el panel; va en los enlaces que se publican en Slack. */
  PANEL_URL: z.preprocess(emptyAsUndefined, z.url({ protocol: /^https?$/ }).optional()),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Clave maestra de cifrado de secretos: 32 bytes en base64 o hexadecimal. */
  SECRETS_MASTER_KEY: z.string().min(1),
  /** Horas que dura una sesión del panel desde que se inicia. */
  SESSION_TTL_HOURS: z.coerce
    .number()
    .min(0.01)
    .max(24 * 30)
    .default(12),
  /**
   * Primer administrador. Solo se usan si la base no tiene ningún usuario. Compose las pasa
   * vacías cuando no están en .env, por eso vacío cuenta como ausente.
   */
  ADMIN_EMAIL: z.preprocess(emptyAsUndefined, z.string().optional()),
  ADMIN_PASSWORD: z.preprocess(emptyAsUndefined, z.string().optional()),
});

export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  webDist: string | undefined;
  seedsDir: string | undefined;
  logLevel: string;
  sessionTtlMs: number;
  secretsKey: Buffer;
  artifactsDir: string;
  panelUrl: string;
  /** Credenciales del primer administrador, si están las dos variables. */
  firstAdmin: { email: string; password: string } | undefined;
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
  const { ADMIN_EMAIL: adminEmail, ADMIN_PASSWORD: adminPassword } = parsed.data;
  if ((adminEmail === undefined) !== (adminPassword === undefined)) {
    throw new Error('Configuración inválida: ADMIN_EMAIL y ADMIN_PASSWORD van juntas');
  }
  let secretsKey: Buffer;
  try {
    secretsKey = parseMasterKey(parsed.data.SECRETS_MASTER_KEY);
  } catch (error) {
    throw new Error(`Configuración inválida: SECRETS_MASTER_KEY: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return {
    secretsKey,
    artifactsDir: resolve(parsed.data.ARTIFACTS_DIR),
    panelUrl: parsed.data.PANEL_URL ?? `http://localhost:${parsed.data.PORT}`,
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    databaseUrl: parsed.data.DATABASE_URL,
    webDist: parsed.data.WEB_DIST,
    seedsDir: parsed.data.SEEDS_DIR,
    logLevel: parsed.data.LOG_LEVEL,
    sessionTtlMs: Math.round(parsed.data.SESSION_TTL_HOURS * 60 * 60 * 1000),
    firstAdmin:
      adminEmail !== undefined && adminPassword !== undefined
        ? { email: adminEmail, password: adminPassword }
        : undefined,
  };
}
