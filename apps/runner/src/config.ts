import { trimTrailingSlashes } from '@code-mill/core';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  /** Dirección del plano de control. El runner solo hace conexiones salientes hacia ella. */
  CODE_MILL_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:3100'),
  /** Token creado en la pantalla Runners del panel. */
  RUNNER_TOKEN: z.string().min(1),
  /** `sbx`: Docker Sandboxes reales. `fake`: los simula, para probar la cola sin `sbx` ni motores. */
  RUNNER_DRIVER: z.enum(['sbx', 'fake']).default('sbx'),
  /** Ejecuciones simultáneas que acepta este runner. */
  RUNNER_CAPACITY: z.coerce.number().int().min(1).max(64).default(2),
  /** Carpeta de trabajo: copia local de los repos y archivos de cada ejecución mientras corre. */
  RUNNER_WORK_DIR: z.string().min(1).default('./data/runner'),
  /** Segundos entre dos consultas a la cola cuando no hay trabajo. */
  RUNNER_POLL_SECONDS: z.coerce.number().min(0.2).max(60).default(2),
  /** Memoria de cada sandbox, como `4g` o `512m`. */
  RUNNER_SANDBOX_MEMORY: z
    .string()
    .regex(/^\d{1,4}[mg]$/)
    .default('4g'),
  RUNNER_SANDBOX_CPUS: z.coerce.number().int().min(1).max(64).default(2),
  /** Solo con el driver `fake`: cuánto dura cada ejecución simulada. */
  RUNNER_FAKE_SECONDS: z.coerce.number().min(0).max(3600).default(3),
  /** Solo con el driver `fake`: `1` para que cada ejecución simulada deje una imagen y un documento. */
  RUNNER_FAKE_ARTIFACTS: z.enum(['0', '1']).default('0'),
  /** Solo con el driver `fake`: `1` para que la verificación de un paso falle. */
  RUNNER_FAKE_VERIFY_FAILS: z.enum(['0', '1']).default('0'),
  /**
   * `1`: este host graba (fase 20). Necesita el simulador de iOS, Maestro, `ffmpeg` y el
   * archivo de recetas. Con el driver `fake`, la grabación también se simula.
   */
  RUNNER_RECORDING: z.enum(['0', '1']).default('0'),
  /** Archivo de recetas de grabación (JSON). Obligatorio con `RUNNER_RECORDING=1` y `sbx`. */
  RUNNER_RECORDING_RECIPES: z.string().min(1).optional(),
  /** Programas para recortar, recomprimir y sacar pantallazos del video. */
  RUNNER_FFMPEG: z.string().min(1).default('ffmpeg'),
  RUNNER_FFPROBE: z.string().min(1).default('ffprobe'),
  /**
   * Archivo de perfiles de cuenta de git (JSON, fuera del repo): el nombre que un proyecto elige
   * en el panel y la llave SSH con la que el runner clona, trae y sube. Sin él, solo sirven los
   * proyectos sin cuenta, con la config de git del host.
   */
  RUNNER_GIT_ACCOUNTS: z.string().min(1).optional(),
  /**
   * Archivo de perfiles de suscripción de IA (JSON, ruta absoluta, fuera del repo): el nombre
   * que un proyecto elige y de dónde saca el runner la credencial de cada motor. Sin él, solo
   * sirven los proyectos sin perfil, con el login global de `sbx` del host.
   */
  RUNNER_ENGINE_PROFILES: z
    .string()
    .refine((value) => isAbsolute(value) && !value.includes('\0'), {
      error: 'debe ser una ruta absoluta',
    })
    .optional(),
  /**
   * Carpeta de evidencias (ruta absoluta, sin dos puntos): una subcarpeta por proyecto con
   * videos de grabaciones ya hechas. Un paso que la pide recibe la de su proyecto, de solo
   * lectura. Sin ella, no se copia ni se monta nada.
   */
  RUNNER_EVIDENCE_DIR: z
    .string()
    .refine((value) => isAbsolute(value) && !value.includes(':') && !value.includes('\0'), {
      error: 'debe ser una ruta absoluta, sin ":"',
    })
    .optional(),
  /**
   * Carpeta de referencia (ruta absoluta, sin dos puntos; debe existir): una subcarpeta por
   * proyecto con una copia del branch base de cada uno de sus repos, que el runner mantiene al
   * día. Cada ejecución recibe la de su proyecto, de solo lectura. Sin ella, no se copia ni se
   * monta nada.
   */
  RUNNER_REFERENCE_DIR: z
    .string()
    .refine((value) => isAbsolute(value) && !value.includes(':') && !value.includes('\0'), {
      error: 'debe ser una ruta absoluta, sin ":"',
    })
    .optional(),
});

export interface RunnerConfig {
  baseUrl: string;
  token: string;
  driver: 'sbx' | 'fake';
  sandbox: { memory: string; cpus: number };
  capacity: number;
  workDir: string;
  pollMs: number;
  fakeSeconds: number;
  fakeArtifacts: boolean;
  fakeVerifyFails: boolean;
  /** Archivo de perfiles de cuenta de git, o `null`. */
  gitAccountsFile: string | null;
  /** Archivo de perfiles de suscripción de IA, o `null`. */
  engineProfilesFile: string | null;
  /** Carpeta de evidencias del host, o `null`. */
  evidenceDir: string | null;
  /** Carpeta de referencia del host, o `null`. */
  referenceDir: string | null;
  recording: {
    enabled: boolean;
    recipesFile: string | null;
    ffmpeg: string;
    ffprobe: string;
  };
}

export function loadRunnerConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    // Solo nombres de variables y motivos; nunca valores.
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Configuración inválida: ${problems}`);
  }
  return {
    baseUrl: trimTrailingSlashes(parsed.data.CODE_MILL_URL),
    token: parsed.data.RUNNER_TOKEN,
    driver: parsed.data.RUNNER_DRIVER,
    sandbox: { memory: parsed.data.RUNNER_SANDBOX_MEMORY, cpus: parsed.data.RUNNER_SANDBOX_CPUS },
    capacity: parsed.data.RUNNER_CAPACITY,
    workDir: resolve(parsed.data.RUNNER_WORK_DIR),
    pollMs: parsed.data.RUNNER_POLL_SECONDS * 1000,
    fakeSeconds: parsed.data.RUNNER_FAKE_SECONDS,
    fakeArtifacts: parsed.data.RUNNER_FAKE_ARTIFACTS === '1',
    fakeVerifyFails: parsed.data.RUNNER_FAKE_VERIFY_FAILS === '1',
    gitAccountsFile:
      parsed.data.RUNNER_GIT_ACCOUNTS === undefined
        ? null
        : resolve(parsed.data.RUNNER_GIT_ACCOUNTS),
    engineProfilesFile:
      parsed.data.RUNNER_ENGINE_PROFILES === undefined
        ? null
        : resolve(parsed.data.RUNNER_ENGINE_PROFILES),
    evidenceDir:
      parsed.data.RUNNER_EVIDENCE_DIR === undefined
        ? null
        : resolve(parsed.data.RUNNER_EVIDENCE_DIR),
    referenceDir:
      parsed.data.RUNNER_REFERENCE_DIR === undefined
        ? null
        : resolve(parsed.data.RUNNER_REFERENCE_DIR),
    recording: {
      enabled: parsed.data.RUNNER_RECORDING === '1',
      recipesFile:
        parsed.data.RUNNER_RECORDING_RECIPES === undefined
          ? null
          : resolve(parsed.data.RUNNER_RECORDING_RECIPES),
      ffmpeg: parsed.data.RUNNER_FFMPEG,
      ffprobe: parsed.data.RUNNER_FFPROBE,
    },
  };
}
