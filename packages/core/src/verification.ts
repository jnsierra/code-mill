import { z } from 'zod';

/*
 * Verificación de un paso que escribe (fase V1). El flujo declara comandos (compilar, pruebas);
 * el runner los corre dentro del sandbox cuando el motor ya terminó y antes del push, sin motor
 * de por medio, y el plano de control decide con sus códigos de salida si el trabajo pasó.
 *
 * Los comandos son datos de un flujo (los guarda un admin del proyecto) y acaban como
 * argumentos de un programa dentro del sandbox: van siempre como lista, nunca como línea de
 * shell. Su salida es texto del sandbox: se guarda y se muestra, no se interpreta.
 */

export const VERIFY_LIMITS = {
  maxCommands: 5,
  maxArgs: 30,
  maxArgLength: 500,
  minTimeoutSeconds: 10,
  maxTimeoutSeconds: 60 * 60,
  defaultTimeoutSeconds: 10 * 60,
  /** Caracteres del final de la salida de un comando que se conservan. */
  tailChars: 4000,
} as const;

/** Campo que la verificación agrega a la salida del paso. Lo pone el plano de control. */
export const VERIFY_OUTPUT_FIELD = 'verificacion';

/**
 * `paso`: todos los comandos terminaron con código 0. `fallo`: alguno corrió y terminó mal.
 * `no-ejecutado`: alguno no llegó a correr (no existe en el sandbox) o venció su tiempo; no
 * dice nada del trabajo del agente.
 */
export const VERIFY_RESULTS = ['paso', 'fallo', 'no-ejecutado'] as const;
export const verifyResultSchema = z.enum(VERIFY_RESULTS);
export type VerifyResult = z.infer<typeof verifyResultSchema>;

const commandName = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,39}$/,
    'El nombre de un comando admite minúsculas, números y guiones (hasta 40 caracteres)',
  );

const commandArg = z
  .string()
  .min(1, 'Un argumento no puede estar vacío')
  .max(VERIFY_LIMITS.maxArgLength)
  .regex(/^\P{Cc}+$/u, 'Un argumento no admite saltos de línea ni caracteres de control');

export const verifyCommandSchema = z.strictObject({
  /** Cómo se nombra en el panel, en los eventos y en el pedido de la vuelta siguiente. */
  name: commandName,
  /** Programa y argumentos, en lista. El programa no puede empezar por `-`. */
  run: z
    .array(commandArg)
    .min(1, 'Un comando necesita al menos el programa')
    .max(VERIFY_LIMITS.maxArgs)
    .refine((args) => !(args[0] ?? '').startsWith('-'), {
      error: 'El programa de un comando no puede empezar por "-"',
    }),
  timeoutSeconds: z
    .number()
    .int()
    .min(VERIFY_LIMITS.minTimeoutSeconds)
    .max(VERIFY_LIMITS.maxTimeoutSeconds)
    .default(VERIFY_LIMITS.defaultTimeoutSeconds),
});
export type VerifyCommand = z.infer<typeof verifyCommandSchema>;

const verifyCommandsSchema = z
  .array(verifyCommandSchema)
  .min(1, 'La verificación necesita al menos un comando')
  .max(VERIFY_LIMITS.maxCommands)
  .refine((commands) => new Set(commands.map((command) => command.name)).size === commands.length, {
    error: 'Dos comandos de la verificación no pueden llamarse igual',
  });

/** `config.verify` de un paso Agente que escribe. */
export const verifyConfigSchema = z.strictObject({ commands: verifyCommandsSchema });
export type VerifyConfig = z.infer<typeof verifyConfigSchema>;

/**
 * Deja la salida de un comando en un texto que la base puede guardar: sin el carácter nulo y
 * sin medios pares sustitutos (un recorte puede partir uno), que `jsonb` rechaza.
 */
export function cleanVerificationTail(text: string): string {
  return text.replaceAll('\u0000', '').replace(LONE_SURROGATE, '\uFFFD');
}
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Códigos con los que un comando no llegó a correr: sin sandbox, sin permiso o sin programa. */
const NOT_RUN_EXIT_CODES: ReadonlySet<number> = new Set([125, 126, 127]);

/** Lo que el runner informa de un comando. Corre en orden y se detiene en el primero que no pasa. */
export const verificationCommandResultSchema = z.object({
  name: commandName,
  exitCode: z.number().int(),
  /** Se cortó por su tiempo máximo. */
  timedOut: z.boolean(),
  durationMs: z.number().int().min(0),
  /** El final de su salida, recortado. Texto del sandbox: es un dato. */
  tail: z.string().max(VERIFY_LIMITS.tailChars).transform(cleanVerificationTail),
});
export type VerificationCommandResult = z.infer<typeof verificationCommandResultSchema>;

export const runVerificationSchema = z
  .array(verificationCommandResultSchema)
  .max(VERIFY_LIMITS.maxCommands);
export type RunVerification = z.infer<typeof runVerificationSchema>;

const passed = (result: VerificationCommandResult): boolean =>
  !result.timedOut && result.exitCode === 0;

/** El resultado de la verificación a partir de lo que informó el runner. */
export function verificationResult(results: readonly VerificationCommandResult[]): VerifyResult {
  const ran = (result: VerificationCommandResult): boolean =>
    !result.timedOut && !NOT_RUN_EXIT_CODES.has(result.exitCode);
  if (results.some((result) => ran(result) && result.exitCode !== 0)) return 'fallo';
  return results.every(passed) ? 'paso' : 'no-ejecutado';
}

/**
 * Comprueba que lo informado corresponde a lo pedido: los mismos comandos, en orden, hasta el
 * primero que no pasó. Devuelve el problema, o `null` si corresponde.
 */
export function verificationMismatch(
  expected: readonly Pick<VerifyCommand, 'name'>[],
  reported: readonly VerificationCommandResult[],
): string | null {
  if (reported.length === 0 || reported.length > expected.length) {
    return `se esperaban ${String(expected.length)} comandos y llegaron ${String(reported.length)}`;
  }
  for (const [index, result] of reported.entries()) {
    if (result.name !== expected[index]?.name) {
      return `el comando ${String(index + 1)} debía ser "${expected[index]?.name ?? ''}"`;
    }
    const last = index === reported.length - 1;
    if (!last && !passed(result)) return `después de "${result.name}", que no pasó, no corre nada`;
    if (last && passed(result) && reported.length < expected.length) {
      return `faltan comandos después de "${result.name}"`;
    }
  }
  return null;
}
