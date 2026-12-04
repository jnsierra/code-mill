import { readFile } from 'node:fs/promises';
import { isAbsolute, posix } from 'node:path';
import { z } from 'zod';

/*
 * Receta de grabación: cómo se graba cada proyecto en este host. Vive en un archivo del host del
 * runner (`RUNNER_RECORDING_RECIPES`), no en el panel ni en la base: así ningún dato que venga
 * del plano de control se convierte en comando (regla 1). El paso Grabación solo aporta el
 * nombre de una prueba, que el runner valida contra la carpeta de pruebas de la receta.
 *
 * Los comandos son listas de argumentos, sin shell. Pueden citar estos valores, que se
 * reemplazan dentro de cada argumento (nunca parten uno en dos):
 *
 * - `{appId}`, `{device}`, `{brand}`, `{environment}`, `{credentialsFile}`: los de la receta.
 * - `{repo}`: carpeta del clon del branch base; `{results}`: carpeta de resultados de la prueba.
 * - `{test}`: ruta absoluta de la prueba, ya validada. Solo en el comando de la prueba.
 */

/** Ruta relativa al repo, sin salir de él. */
const repoPath = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (value) =>
      !isAbsolute(value) &&
      !value.startsWith('-') &&
      posix.normalize(value) === value &&
      !value.split('/').includes('..') &&
      !value.endsWith('/'),
    { error: 'debe ser una ruta relativa al repo, sin ".." ni "/" al final' },
  );

const PLACEHOLDER = /\{([a-zA-Z]+)\}/g;
const PLACEHOLDERS = [
  'appId',
  'device',
  'brand',
  'environment',
  'credentialsFile',
  'repo',
  'results',
  'test',
] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

const argument = z
  .string()
  .max(1000)
  .refine((value) => !value.includes('\0'), { error: 'un argumento no puede llevar NUL' })
  .refine(
    (value) =>
      [...value.matchAll(PLACEHOLDER)].every((match) =>
        (PLACEHOLDERS as readonly string[]).includes(match[1] ?? ''),
      ),
    { error: `solo se pueden citar ${PLACEHOLDERS.map((name) => `{${name}}`).join(', ')}` },
  );

/**
 * Un comando: el programa y sus argumentos. El programa es un nombre que se busca en el `PATH`
 * (`yarn`, `xcrun`) o una ruta relativa a la carpeta de la app, que debe quedar dentro del repo.
 */
const command = z
  .array(argument)
  .min(1)
  .max(60)
  .refine((value) => !(value[0] ?? '').startsWith('-') && (value[0] ?? '') !== '', {
    error: 'el primer elemento es el programa',
  })
  .refine((value) => !isAbsolute(value[0] ?? '') || !(value[0] ?? '').includes('{'), {
    error: 'el programa no puede llevar valores reemplazables',
  });

export const recordingRecipeSchema = z.strictObject({
  /** Carpeta de la app dentro del repo: ahí corren todos los comandos. `.` es la raíz. */
  appDir: repoPath.or(z.literal('.')).default('.'),
  /** Carpeta de las pruebas de Maestro dentro del repo. El nombre de la prueba es relativo a ella. */
  testsDir: repoPath,
  /** Extensiones admitidas para una prueba. */
  testExtensions: z
    .array(z.string().regex(/^\.[A-Za-z0-9]{1,10}$/))
    .min(1)
    .default(['.yaml', '.yml']),
  /** Identificador de la app de depuración en el simulador. */
  appId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/),
  /** Marca y ambiente de la variante, para los comandos que los necesiten. */
  brand: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  environment: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  /** UDID del simulador. Obligatorio: con varios encendidos, "el primero" no es estable. */
  device: z
    .string()
    .regex(/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/, {
      error: 'el dispositivo es el UDID del simulador (xcrun simctl list devices)',
    }),
  /**
   * Archivo de credenciales de pruebas, fuera del repo. El runner nunca lo copia ni lo sube: lo
   * pasa por su ruta a los comandos (por ejemplo, en `env`) y lee sus valores solo para que no
   * aparezcan en los eventos.
   */
  credentialsFile: z.string().refine((value) => isAbsolute(value) && !value.includes('\0'), {
    error: 'debe ser una ruta absoluta',
  }),
  /**
   * Huella de lo nativo: archivos o carpetas (relativos al repo) cuyo contenido, si cambia,
   * obliga a recompilar la app. Lo demás es JavaScript y lo sirve Metro.
   */
  fingerprint: z.array(repoPath).min(1).max(100),
  /** Dentro de las carpetas de la huella, lo que no cuenta (artefactos de compilación). */
  fingerprintExclude: z.array(repoPath).max(100).default([]),
  /** Instalar dependencias en el clon (para Metro y para compilar). Corre en cada grabación. */
  install: z.array(command).max(10).default([]),
  /** Servidor de JavaScript. Se arranca antes de compilar y de la prueba, y se detiene al final. */
  metro: z.strictObject({
    command,
    port: z.number().int().min(1024).max(65535).default(8081),
  }),
  /** Compilar e instalar la app en el simulador. Solo si cambió la huella. */
  build: z.array(command).min(1).max(10),
  /**
   * La prueba: un solo comando que hace el ingreso y corre la prueba. El video sale de
   * `videoDir`, sin los que nombra `excludeVideos` (el del ingreso, por ejemplo).
   */
  test: z.strictObject({
    command,
    videoDir: argument,
    excludeVideos: z.array(z.string().min(1).max(200)).max(20).default([]),
  }),
  /** Variables de entorno extra de todos los comandos. Admiten los valores reemplazables. */
  env: z
    .record(z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/), argument)
    .default({})
    .refine((value) => !Object.keys(value).some((key) => FORBIDDEN_ENV.has(key)), {
      error: 'no se puede fijar PATH, HOME ni TMPDIR, ni nada que empiece por RUNNER_',
    })
    .refine((value) => !Object.keys(value).some((key) => key.startsWith('RUNNER_')), {
      error: 'no se puede fijar nada que empiece por RUNNER_',
    }),
  /** Cada cuántos segundos del video se saca un pantallazo. */
  screenshotEverySeconds: z.number().int().min(1).max(300).default(10),
});
export type RecordingRecipe = z.infer<typeof recordingRecipeSchema>;

const FORBIDDEN_ENV = new Set(['PATH', 'HOME', 'TMPDIR', 'CODE_MILL_URL']);

/** El archivo: una receta por nombre de proyecto (el nombre que tiene en el panel). */
export const recordingRecipesFileSchema = z.strictObject({
  projects: z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), recordingRecipeSchema),
});
export type RecordingRecipes = z.infer<typeof recordingRecipesFileSchema>['projects'];

/** Lee y valida el archivo de recetas. Un error dice qué campo falla, nunca su valor. */
export async function loadRecordingRecipes(path: string): Promise<RecordingRecipes> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`no se pudo leer el archivo de recetas ${path}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return parseRecordingRecipes(data);
}

export function parseRecordingRecipes(data: unknown): RecordingRecipes {
  const parsed = recordingRecipesFileSchema.safeParse(data);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`receta de grabación inválida: ${problems}`);
  }
  return parsed.data.projects;
}

export type RecipeValues = Partial<Record<Placeholder, string>>;

/**
 * Reemplaza los valores citados en un argumento. Un valor que falta es un error de la receta
 * (por ejemplo, `{test}` fuera del comando de la prueba).
 */
export function expandArgument(value: string, values: RecipeValues): string {
  return value.replace(PLACEHOLDER, (_whole, name: string) => {
    const found = values[name as Placeholder];
    if (found === undefined) throw new Error(`la receta cita {${name}} donde no tiene valor`);
    return found;
  });
}

export function expandCommand(value: readonly string[], values: RecipeValues): string[] {
  return value.map((item) => expandArgument(item, values));
}
