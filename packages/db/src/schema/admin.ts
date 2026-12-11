import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { bytea, createdAt, primaryId, updatedAt } from './columns.js';
import { userRoleEnum } from './enums.js';
import { projects } from './projects.js';

export const users = pgTable(
  'users',
  {
    id: primaryId(),
    email: text('email').notNull(),
    name: text('name').notNull().default(''),
    passwordHash: text('password_hash').notNull(),
    /** Transitorio: rige hasta la M2, que lo sustituye por `isSuperadmin` y `project_members`. */
    role: userRoleEnum('role').notNull(),
    /** Crea proyectos y usuarios; ve todos los proyectos. */
    isSuperadmin: boolean('is_superadmin').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // Un correo no se repite aunque cambien las mayúsculas.
  (t) => [uniqueIndex('users_email_unique').on(sql`lower(${t.email})`)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Hash del identificador que viaja en la cookie; el identificador no se guarda. */
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

export const secrets = pgTable(
  'secrets',
  {
    id: primaryId(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    /** Valor cifrado con AES-256-GCM; el formato está en `apps/server/src/secrets/crypto.ts`. */
    encryptedValue: bytea('encrypted_value').notNull(),
    /** Últimos caracteres del valor en claro, para reconocerlo en el panel. */
    hint: text('hint').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('secrets_project_name_unique').on(t.projectId, t.name)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    /** Queda en `null` si el usuario se borra; el registro se conserva. */
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Proyecto al que pertenece lo que se hizo. `null`: acción global (usuarios, ajustes). */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_log_created_at_idx').on(t.createdAt),
    index('audit_log_entity_idx').on(t.entityType, t.entityId),
    index('audit_log_project_id_idx').on(t.projectId),
  ],
);

/** Ajustes globales: una fila por clave. Las claves y sus tipos están en packages/core. */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedAt: updatedAt(),
});

/** Eventos de Slack ya atendidos. La clave primaria es lo que impide procesar uno dos veces. */
export const slackEvents = pgTable(
  'slack_events',
  {
    eventId: text('event_id').primaryKey(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('slack_events_received_at_idx').on(t.receivedAt)],
);
