import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { User } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, eq, gt, lt } from 'drizzle-orm';

const { sessions, users } = schema;

export const SESSION_COOKIE = 'codemill_session';

/** Columnas de un usuario que pueden salir del servidor. `password_hash` nunca está aquí. */
export const publicUserColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  isSuperadmin: users.isSuperadmin,
  active: users.active,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
};

/** En la base solo queda el hash del identificador de la cookie. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Token CSRF de una sesión. Se deriva del identificador de la cookie, así que no hay que
 * guardarlo: solo quien puede leer las respuestas del mismo origen llega a conocerlo.
 */
export function csrfTokenFor(token: string): string {
  return createHmac('sha256', token).update('code-mill:csrf').digest('base64url');
}

export function csrfTokenMatches(token: string, candidate: unknown): boolean {
  if (typeof candidate !== 'string') return false;
  const expected = Buffer.from(csrfTokenFor(token));
  const received = Buffer.from(candidate);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export interface NewSession {
  /** Identificador que viaja en la cookie. No se guarda en ningún lado. */
  token: string;
  id: string;
  expiresAt: Date;
}

export async function createSession(db: Db, userId: string, ttlMs: number): Promise<NewSession> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlMs);
  const [row] = await db
    .insert(sessions)
    .values({ userId, tokenHash: hashSessionToken(token), expiresAt })
    .returning({ id: sessions.id });
  if (!row) throw new Error('no se pudo crear la sesión');
  return { token, id: row.id, expiresAt };
}

export interface ActiveSession {
  id: string;
  expiresAt: Date;
  user: User;
}

const TOUCH_INTERVAL_MS = 60_000;

/** Sesión vigente de un usuario activo, o `null`. Una sesión vencida no sirve aunque siga en la base. */
export async function findActiveSession(db: Db, token: string): Promise<ActiveSession | null> {
  const now = new Date();
  const [row] = await db
    .select({
      id: sessions.id,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      user: publicUserColumns,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, hashSessionToken(token)),
        gt(sessions.expiresAt, now),
        eq(users.active, true),
      ),
    )
    .limit(1);
  if (!row) return null;

  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.id));
  }
  return { id: row.id, expiresAt: row.expiresAt, user: row.user };
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function deleteSessionByToken(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashSessionToken(token)));
}

export async function deleteExpiredSessions(db: Db): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
