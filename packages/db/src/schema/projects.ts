import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { users } from './admin.js';
import { engineEnum, projectRepoKindEnum, userRoleEnum } from './enums.js';

export const projects = pgTable('projects', {
  id: primaryId(),
  name: text('name').notNull().unique(),
  defaultEngine: engineEnum('default_engine').notNull().default('claude'),
  /** Hosts que el sandbox puede alcanzar además del proveedor de su motor. */
  allowedNetworkHosts: text('allowed_network_hosts')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  /** Autor (y committer) de los commits que hace un agente dentro del sandbox. */
  gitAuthorName: text('git_author_name').notNull().default('code-mill'),
  gitAuthorEmail: text('git_author_email').notNull().default('code-mill@localhost'),
  /**
   * Perfil de suscripción de IA del runner (`RUNNER_ENGINE_PROFILES`): solo el nombre; las
   * credenciales viven en el host del runner. Nulo: el login global de `sbx`. Lo valida la M4.
   */
  engineProfile: text('engine_profile'),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Los repos de git de un proyecto. Cada ejecución trabaja sobre uno. `work`: un agente puede
 * trabajar en él; `reference`: solo se consulta. El principal (`is_default`) es el que se usa
 * cuando nada dice otro: siempre de trabajo y activo. Un repo no se borra, se desactiva.
 */
export const projectRepos = pgTable(
  'project_repos',
  {
    id: primaryId(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    /** Único en el proyecto; también es el nombre de su carpeta en el host y en el sandbox. */
    name: text('name').notNull(),
    kind: projectRepoKindEnum('kind').notNull().default('work'),
    repoUrl: text('repo_url').notNull(),
    /** Branch base: de él nace el branch de cada requerimiento y a él nunca sube el runner. */
    defaultBranch: text('default_branch').notNull().default('main'),
    /** Branches a los que el runner nunca sube, además del branch base. */
    forbiddenBranches: text('forbidden_branches')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Rutas que un commit subido por el runner no puede tocar. */
    protectedPaths: text('protected_paths')
      .array()
      .notNull()
      .default(sql`'{.github/}'::text[]`),
    /** Prefijos que el asunto de un commit subido por el runner no puede tener. */
    forbiddenCommitPrefixes: text('forbidden_commit_prefixes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * Perfil de cuenta de git del runner (`RUNNER_GIT_ACCOUNTS`): solo el nombre; la llave vive
     * en el host del runner. Nulo: la configuración de git por defecto del host.
     */
    gitAccount: text('git_account'),
    isDefault: boolean('is_default').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('project_repos_project_name_unique').on(t.projectId, t.name),
    // Destino de las claves foráneas compuestas (el repo de un agente y el de una ejecución).
    unique('project_repos_project_id_id_unique').on(t.projectId, t.id),
    // Un solo repo principal por proyecto.
    uniqueIndex('project_repos_one_default_per_project')
      .on(t.projectId)
      .where(sql`${t.isDefault}`),
    check(
      'project_repos_default_is_active_work',
      sql`not ${t.isDefault} or (${t.kind} = 'work' and ${t.active})`,
    ),
  ],
);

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

/** Quién ve un proyecto y con qué rol. Un superadmin entra a todos sin estar aquí. */
export const projectMembers = pgTable(
  'project_members',
  {
    id: primaryId(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: userRoleEnum('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('project_members_project_user_unique').on(t.projectId, t.userId),
    index('project_members_user_id_idx').on(t.userId),
  ],
);
