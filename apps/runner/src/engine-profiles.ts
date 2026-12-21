import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, sep } from 'node:path';
import {
  ENGINE_PROFILE_PATTERN,
  MAX_ENGINE_PROFILES,
  type EngineCredentialService,
} from '@code-mill/core';
import { spawnProcess, type ProcessRunner } from '@code-mill/sandbox';
import { z } from 'zod';

/*
 * Perfiles de suscripción de IA de este host (`RUNNER_ENGINE_PROFILES`). Un proyecto nombra uno
 * en el panel (`engineProfile`) y el plano de control manda solo ese nombre en el trabajo: la
 * credencial de cada motor vive aquí, en el host del runner, y no pasa nunca por el plano de
 * control ni por la base (regla 5). En cada ejecución el runner la lee de su fuente y la registra
 * en el proxy de `sbx` solo para el sandbox de esa ejecución:
 *
 *   { "profiles": {
 *       "banco":    { "anthropic": { "file": "/Users/ana/.code-mill/banco.anthropic" },
 *                     "openai":    { "file": "/Users/ana/.code-mill/banco.openai" } },
 *       "personal": { "anthropic": { "command": ["/usr/local/bin/mi-token", "personal"] } } } }
 *
 * Un perfil sin fuente para el servicio del motor del agente hace fallar la ejecución: no cae al
 * login global. Solo un proyecto sin perfil usa el login global.
 */

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/** Tope del archivo o de la salida de una fuente: una credencial, no un documento. */
export const MAX_ENGINE_CREDENTIAL_BYTES = 16 * 1024;
/** Lo que se espera a una fuente `command`. */
const COMMAND_TIMEOUT_MS = 30_000;

const absolutePath = z
  .string()
  .min(2)
  .max(1000)
  .refine((value) => isAbsolute(value), { error: 'debe ser una ruta absoluta' })
  .refine((value) => !CONTROL_CHARS.test(value), {
    error: 'no puede llevar caracteres de control',
  });

const sourceSchema = z.union([
  z.strictObject({ file: absolutePath }),
  z.strictObject({
    /** Programa (ruta absoluta) y sus argumentos, en lista: nunca pasa por un shell. */
    command: z
      .tuple(
        [absolutePath],
        z
          .string()
          .max(1000)
          .refine((value) => !value.includes('\0')),
      )
      .refine((value) => value.length <= 32, { error: 'admite 32 elementos como mucho' }),
  }),
]);

const profileSchema = z
  .strictObject({ anthropic: sourceSchema.optional(), openai: sourceSchema.optional() })
  .refine((value) => value.anthropic !== undefined || value.openai !== undefined, {
    error: 'el perfil no tiene ninguna fuente (anthropic u openai)',
  });

const engineProfilesFileSchema = z.strictObject({
  profiles: z
    .record(z.string().regex(ENGINE_PROFILE_PATTERN, 'nombre de perfil inválido'), profileSchema)
    .refine((value) => Object.keys(value).length <= MAX_ENGINE_PROFILES, {
      error: `admite ${String(MAX_ENGINE_PROFILES)} perfiles como mucho`,
    }),
});

export type EngineCredentialSource = { file: string } | { command: readonly [string, ...string[]] };
export type EngineProfile = Partial<Record<EngineCredentialService, EngineCredentialSource>>;
/** Perfiles por nombre. Un `Map`, para que un nombre como `constructor` no encuentre nada. */
export type EngineProfiles = ReadonlyMap<string, EngineProfile>;

const SERVICES = ['anthropic', 'openai'] as const satisfies readonly EngineCredentialService[];

/** `true` si `path` es `dir` o está dentro. Las dos ya resueltas (`realpath`). */
function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/**
 * Problema de un archivo de credencial, o `null`: tiene que ser un archivo normal, legible solo
 * por su dueño (0600 o menos) y no pasar del tope. No lo lee.
 */
async function credentialFileProblem(file: string): Promise<string | null> {
  const info = await stat(file).catch(() => null);
  if (info === null) return 'no existe';
  if (!info.isFile()) return 'no es un archivo normal';
  if ((info.mode & 0o077) !== 0) return 'lo pueden leer otros usuarios: déjalo en 0600';
  if (info.size > MAX_ENGINE_CREDENTIAL_BYTES) {
    return `pesa más de ${String(MAX_ENGINE_CREDENTIAL_BYTES / 1024)} KiB`;
  }
  return null;
}

export interface LoadEngineProfilesOptions {
  /**
   * Carpetas donde no puede vivir una credencial: las que el runner monta o copia a un sandbox
   * (su carpeta de trabajo, con los espejos de los repos, y la de evidencias).
   */
  forbiddenDirs?: readonly string[];
}

/**
 * Lee y valida el archivo de perfiles. De cada fuente comprueba que exista y cómo está guardada,
 * **sin leer ni ejecutar nada**: ningún valor se lee al arrancar.
 */
export async function loadEngineProfiles(
  file: string,
  options: LoadEngineProfilesOptions = {},
): Promise<EngineProfiles> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(
      `no se pudo leer RUNNER_ENGINE_PROFILES (${file}): ${(error as Error).message}`,
      { cause: error },
    );
  }
  const parsed = engineProfilesFileSchema.safeParse(raw);
  if (!parsed.success) {
    // Solo rutas del JSON y motivos: el archivo no lleva valores, y aun así no se copian.
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`RUNNER_ENGINE_PROFILES inválido: ${problems}`);
  }
  const forbidden: string[] = [];
  for (const dir of options.forbiddenDirs ?? []) {
    // Una carpeta que todavía no existe no puede contener nada.
    const resolved = await realpath(dir).catch(() => null);
    if (resolved !== null) forbidden.push(resolved);
  }
  const profiles = new Map<string, EngineProfile>();
  for (const [name, entry] of Object.entries(parsed.data.profiles)) {
    const profile: EngineProfile = {};
    for (const service of SERVICES) {
      const source = entry[service];
      if (source === undefined) continue;
      const where = `perfil de IA "${name}", ${service}`;
      if ('file' in source) {
        const problem = await credentialFileProblem(source.file);
        if (problem !== null) throw new Error(`${where}: el archivo ${source.file} ${problem}`);
        const resolved = await realpath(source.file);
        if (forbidden.some((dir) => isInside(resolved, dir))) {
          throw new Error(
            `${where}: el archivo ${source.file} está en una carpeta que el runner usa para los sandboxes; guárdalo fuera`,
          );
        }
        profile[service] = { file: source.file };
      } else {
        const [program, ...args] = source.command;
        const info = await stat(program).catch(() => null);
        if (!info?.isFile()) throw new Error(`${where}: el programa ${program} no existe`);
        profile[service] = { command: [program, ...args] };
      }
    }
    profiles.set(name, profile);
  }
  return profiles;
}

/** Variables del runner que pasan a una fuente `command`. Su token y lo demás, no. */
const INHERITED_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR'];

/** Entorno de una fuente `command`: mínimo, sin el token del runner. */
export function engineProfileCommandEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of INHERITED_ENV) {
    const value = env[name];
    if (value !== undefined) result[name] = value;
  }
  return result;
}

/** La credencial no se pudo obtener. El mensaje nunca lleva el valor ni la salida de la fuente. */
export class EngineCredentialError extends Error {}

export interface ReadEngineCredentialOptions {
  /** Para las pruebas. Por defecto, `spawnProcess`. */
  run?: ProcessRunner;
  env?: Readonly<Record<string, string>>;
}

/**
 * Obtiene la credencial de una fuente, **en cada ejecución**: una renovación del archivo, o lo
 * que devuelva el programa, vale desde la siguiente sin reiniciar el runner. Quita el salto de
 * línea final. Los errores dicen qué pasó, nunca el contenido del archivo ni la salida del
 * programa.
 */
export async function readEngineCredential(
  source: EngineCredentialSource,
  options: ReadEngineCredentialOptions = {},
): Promise<string> {
  let raw: string;
  if ('file' in source) {
    const problem = await credentialFileProblem(source.file);
    if (problem !== null) throw new EngineCredentialError(`el archivo de la credencial ${problem}`);
    try {
      raw = await readFile(source.file, 'utf8');
    } catch {
      throw new EngineCredentialError('no se pudo leer el archivo de la credencial');
    }
  } else {
    const [program, ...args] = source.command;
    if (!isAbsolute(program))
      throw new EngineCredentialError('el programa no es una ruta absoluta');
    let result: Awaited<ReturnType<ProcessRunner>>;
    try {
      // Sin shell, con los argumentos en lista y sin el entorno del runner (lleva su token).
      result = await (options.run ?? spawnProcess)(program, args, {
        timeoutMs: COMMAND_TIMEOUT_MS,
        env: options.env ?? engineProfileCommandEnv(),
      });
    } catch {
      throw new EngineCredentialError('no se pudo ejecutar el programa de la credencial');
    }
    // Ni la salida ni el error del programa se copian: pueden llevar el valor.
    if (result.exitCode !== 0) {
      throw new EngineCredentialError(
        `el programa de la credencial terminó con el código ${String(result.exitCode)}`,
      );
    }
    raw = result.stdout;
  }
  const value = withoutTrailingNewlines(raw);
  if (value.trim() === '') throw new EngineCredentialError('la credencial está vacía');
  if (Buffer.byteLength(value, 'utf8') > MAX_ENGINE_CREDENTIAL_BYTES) {
    throw new EngineCredentialError('la credencial es demasiado larga');
  }
  // Va en una sola línea por la entrada estándar de `sbx secret set`.
  if (/[\0\r\n]/.test(value)) {
    throw new EngineCredentialError('la credencial tiene más de una línea');
  }
  return value;
}

/**
 * `true` si el texto con que falló el motor parece un rechazo de la credencial (401, clave o
 * token inválido o caducado, sin sesión). Es una heurística sobre textos de Claude Code y de
 * Codex: solo decide qué mensaje se muestra, nunca si la ejecución falló.
 */
export function looksLikeAuthFailure(text: string): boolean {
  return /\b401\b|unauthori[sz]ed|authentication[_ ]error|invalid (x-)?api[-_ ]key|api_key_not_supported|invalid bearer token|invalid[_ ]grant|(token|credential)s? (has |have |is |are )?(expired|revoked|invalid)|please run \/login|not logged in|couldn't verify your sign-in|sign in again|claude auth login/i.test(
    text,
  );
}

/**
 * Lo que se informa cuando el motor rechaza la credencial de un perfil: nombra el perfil y el
 * servicio, nunca el valor, y no repite el texto del motor (un proveedor puede devolver la
 * clave a medio tapar).
 */
export function engineAuthFailureMessage(
  profile: string,
  service: EngineCredentialService,
): string {
  return `El motor rechazó la credencial del perfil de IA «${profile}» (${service}): puede haber caducado o no servir para este motor. Renueva la fuente de ese perfil en el host del runner (RUNNER_ENGINE_PROFILES; ver docs/guias/perfiles-ia.md) y vuelve a lanzar. El detalle que dio el motor está en los eventos de la ejecución.`;
}

/** Quita los saltos de línea del final (un archivo o un programa suelen terminar con uno). */
function withoutTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === '\n' || text[end - 1] === '\r')) end -= 1;
  return text.slice(0, end);
}
