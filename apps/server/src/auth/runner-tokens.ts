import { createHash, randomBytes } from 'node:crypto';
import { schema, type Db } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';

const { runners } = schema;

export interface AuthenticatedRunner {
  id: string;
  name: string;
  capacity: number;
  /** Grabaciones simultáneas que declaró al registrarse: 0 o 1. */
  recordingCapacity: number;
}

const TOKEN_PREFIX = 'cmr_';

/** Token nuevo para un runner. Solo se muestra una vez; en la base queda su hash. */
export function generateRunnerToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function hashRunnerToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Runner habilitado al que pertenece el token, o `null`. */
export async function findRunnerByToken(
  db: Db,
  token: string,
): Promise<AuthenticatedRunner | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const [row] = await db
    .select({
      id: runners.id,
      name: runners.name,
      capacity: runners.capacity,
      recordingCapacity: runners.recordingCapacity,
    })
    .from(runners)
    .where(and(eq(runners.tokenHash, hashRunnerToken(token)), eq(runners.enabled, true)));
  return row ?? null;
}
