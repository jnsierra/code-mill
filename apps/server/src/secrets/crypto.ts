import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/*
 * Cifrado de secretos con AES-256-GCM. Lo que se guarda en `secrets.encrypted_value`:
 *
 *   versión (1 byte = 1) | vector de inicialización (12) | etiqueta (16) | texto cifrado
 *
 * El identificador del secreto entra como dato autenticado: un valor cifrado copiado a otra
 * fila no se puede descifrar.
 */

const FORMAT_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const MASTER_KEY_BYTES = 32;

/** Lee la clave maestra de su variable de entorno: 32 bytes en base64 o en hexadecimal. */
export function parseMasterKey(value: string): Buffer {
  const trimmed = value.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  if (key.length !== MASTER_KEY_BYTES) {
    throw new Error('la clave maestra debe ser de 32 bytes, en base64 o en hexadecimal');
  }
  return key;
}

export function encryptSecret(key: Buffer, secretId: string, value: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`secret:${secretId}`));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([FORMAT_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

/** Falla si la clave no es la que cifró, si el dato fue alterado o si pertenece a otro secreto. */
export function decryptSecret(key: Buffer, secretId: string, stored: Buffer): string {
  if (stored.length < 1 + IV_BYTES + TAG_BYTES || stored[0] !== FORMAT_VERSION) {
    throw new Error('formato de secreto cifrado desconocido');
  }
  const iv = stored.subarray(1, 1 + IV_BYTES);
  const tag = stored.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const ciphertext = stored.subarray(1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(`secret:${secretId}`));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // El error de Node no dice nada útil y este mensaje no debe llevar datos del secreto.
    throw new Error('no se pudo descifrar el secreto: clave maestra incorrecta o dato alterado');
  }
}

/** Últimos caracteres para reconocer el secreto en el panel. Los valores cortos no muestran nada. */
export function secretHint(value: string): string {
  return value.length >= 12 ? value.slice(-4) : '';
}
