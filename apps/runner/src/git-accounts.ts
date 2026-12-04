import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { GIT_ACCOUNT_PATTERN } from '@code-mill/core';
import { z } from 'zod';

/*
 * Perfiles de cuenta de git de este host (`RUNNER_GIT_ACCOUNTS`). Un proyecto nombra uno en el
 * panel (`gitAccount`) y el plano de control manda solo ese nombre en el trabajo: la llave vive
 * aquí, en el host del runner, y no viaja nunca (regla 11). El espejo del repo la usa para
 * clonar, traer y subir:
 *
 *   { "accounts": { "personal": { "sshKey": "/Users/ana/.ssh/id_personal" } } }
 */

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/** Ruta de la llave: absoluta y sin caracteres de control (acaba dentro de un comando de `sh`). */
const sshKeyPath = z
  .string()
  .min(2)
  .max(1000)
  .refine((value) => isAbsolute(value), { error: 'debe ser una ruta absoluta' })
  .refine((value) => !CONTROL_CHARS.test(value), {
    error: 'no puede llevar caracteres de control',
  });

const gitAccountsFileSchema = z.strictObject({
  accounts: z.record(
    z.string().regex(GIT_ACCOUNT_PATTERN, 'nombre de perfil inválido'),
    z.strictObject({ sshKey: sshKeyPath }),
  ),
});

export interface GitAccount {
  sshKey: string;
}
/** Perfiles por nombre. Un `Map`, para que un nombre como `constructor` no encuentre nada. */
export type GitAccounts = ReadonlyMap<string, GitAccount>;

/** Lee y valida el archivo de perfiles. Comprueba que cada llave exista, sin leerla. */
export async function loadGitAccounts(file: string): Promise<GitAccounts> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`no se pudo leer RUNNER_GIT_ACCOUNTS (${file}): ${(error as Error).message}`, {
      cause: error,
    });
  }
  const parsed = gitAccountsFileSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`RUNNER_GIT_ACCOUNTS inválido: ${problems}`);
  }
  const accounts = new Map<string, GitAccount>();
  for (const [name, account] of Object.entries(parsed.data.accounts)) {
    const info = await stat(account.sshKey).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`la llave del perfil de git "${name}" no existe: ${account.sshKey}`);
    }
    accounts.set(name, { sshKey: account.sshKey });
  }
  return accounts;
}

/** Cita un valor para `sh`: entre comillas simples, con cada `'` como `'\''`. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Valor de `GIT_SSH_COMMAND` para un perfil: solo esa llave, sin las demás del agente de SSH.
 * git lo pasa por `sh`, por eso la ruta va citada. `IdentitiesOnly` no quita las `IdentityFile`
 * que `~/.ssh/config` tenga para ese host: se ofrecen después de esta.
 */
export function gitSshCommand(account: GitAccount): string {
  if (!isAbsolute(account.sshKey) || CONTROL_CHARS.test(account.sshKey)) {
    throw new Error('ruta de llave SSH inválida');
  }
  return `ssh -i ${shellQuote(account.sshKey)} -o IdentitiesOnly=yes`;
}
