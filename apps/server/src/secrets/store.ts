import { schema, type Db } from '@code-mill/db';
import { and, asc, eq } from 'drizzle-orm';
import { decryptSecret } from './crypto.js';

const { secrets } = schema;

/**
 * Valor en claro de un secreto, para uso interno del servidor (por ejemplo conectar un listener
 * de Slack). Ninguna ruta de la API devuelve lo que sale de aquí.
 */
export async function readSecretValue(
  db: Pick<Db, 'select'>,
  key: Buffer,
  secretId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: secrets.id, encryptedValue: secrets.encryptedValue })
    .from(secrets)
    .where(eq(secrets.id, secretId));
  return row ? decryptSecret(key, row.id, row.encryptedValue) : null;
}

/**
 * Lo mismo, pero solo si el secreto es de ese proyecto: es lo que usa una ruta de
 * `/api/p/:projectId`, donde el id viene de quien llama. Uno de otro proyecto no existe.
 */
export async function readProjectSecretValue(
  db: Pick<Db, 'select'>,
  key: Buffer,
  projectId: string,
  secretId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: secrets.id, encryptedValue: secrets.encryptedValue })
    .from(secrets)
    .where(and(eq(secrets.projectId, projectId), eq(secrets.id, secretId)));
  return row ? decryptSecret(key, row.id, row.encryptedValue) : null;
}

/**
 * Comprueba al arrancar que la clave maestra abre lo que ya está guardado. Con una clave
 * distinta el servidor no debe seguir: los secretos nuevos quedarían cifrados con otra clave.
 */
export async function assertMasterKeyMatches(db: Db, key: Buffer): Promise<void> {
  const [row] = await db
    .select({ id: secrets.id, name: secrets.name, encryptedValue: secrets.encryptedValue })
    .from(secrets)
    .orderBy(asc(secrets.createdAt))
    .limit(1);
  if (!row) return;
  try {
    decryptSecret(key, row.id, row.encryptedValue);
  } catch {
    throw new Error(
      `SECRETS_MASTER_KEY no descifra los secretos guardados (falló "${row.name}"). ` +
        'Restaura la clave con la que se crearon.',
    );
  }
}
