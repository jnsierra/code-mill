import { hash, verify } from '@node-rs/argon2';

// Parámetros de argon2id recomendados por OWASP: 19 MiB de memoria, 2 pasadas, 1 hilo.
// `algorithm: 2` es Argon2id (el enumerado del paquete no se puede importar con verbatimModuleSyntax).
const OPTIONS = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    // Un hash con formato desconocido no autentica a nadie.
    return false;
  }
}

let decoyHash: Promise<string> | undefined;

/**
 * Gasta lo mismo que una verificación real. Se usa cuando el correo no existe o el usuario está
 * inactivo, para que el tiempo de respuesta no delate cuál de los dos casos ocurrió.
 */
export async function burnPasswordCheck(password: string): Promise<void> {
  decoyHash ??= hashPassword('code-mill:señuelo');
  await verifyPassword(await decoyHash, password);
}
