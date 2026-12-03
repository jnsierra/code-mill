import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { engineEnum } from './enums.js';

export const projects = pgTable('projects', {
  id: primaryId(),
  name: text('name').notNull().unique(),
  repoUrl: text('repo_url').notNull(),
  defaultBranch: text('default_branch').notNull().default('main'),
  defaultEngine: engineEnum('default_engine').notNull().default('claude'),
  /** Hosts que el sandbox puede alcanzar además del proveedor de su motor. */
  allowedNetworkHosts: text('allowed_network_hosts')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const projectSlackChannels = pgTable(
  'project_slack_channels',
  {
    id: primaryId(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** Un canal pertenece a un solo proyecto: así una mención se resuelve sin ambigüedad. */
    slackChannelId: text('slack_channel_id').notNull().unique(),
    name: text('name'),
    createdAt: createdAt(),
  },
  (t) => [index('project_slack_channels_project_id_idx').on(t.projectId)],
);

/** Usuarios de Slack que pueden lanzar ejecuciones en un proyecto. */
export const projectSlackUsers = pgTable(
  'project_slack_users',
  {
    id: primaryId(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    slackUserId: text('slack_user_id').notNull(),
    name: text('name'),
    createdAt: createdAt(),
  },
  (t) => [unique('project_slack_users_project_user_unique').on(t.projectId, t.slackUserId)],
);
