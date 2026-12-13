import type { AgentParameter, ExternalApi, McpServer } from '@code-mill/core';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { secrets, users } from './admin.js';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { engineEnum } from './enums.js';
import { flows } from './flows.js';
import { projectRepos, projects } from './projects.js';
import { skillVersions, skills } from './skills.js';

/** Lo que no se versiona de un agente: identidad, si está activo y su conexión con Slack. */
export const agents = pgTable(
  'agents',
  {
    id: primaryId(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    active: boolean('active').notNull().default(true),
    slackBotTokenSecretId: uuid('slack_bot_token_secret_id').references(() => secrets.id, {
      onDelete: 'set null',
    }),
    slackAppTokenSecretId: uuid('slack_app_token_secret_id').references(() => secrets.id, {
      onDelete: 'set null',
    }),
    /** Flujo asignado, del mismo proyecto. Los flujos no se borran, se desactivan. */
    flowId: uuid('flow_id'),
    /** Repo del proyecto sobre el que trabaja. Nulo: el repo principal del proyecto. */
    repoId: uuid('repo_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('agents_project_name_unique').on(t.projectId, t.name),
    // Destino de las claves foráneas compuestas de runs y flow_runs.
    unique('agents_project_id_id_unique').on(t.projectId, t.id),
    // El flujo asignado es del mismo proyecto que el agente.
    foreignKey({
      name: 'agents_project_flow_fk',
      columns: [t.projectId, t.flowId],
      foreignColumns: [flows.projectId, flows.id],
    }).onDelete('restrict'),
    // El repo asignado es del mismo proyecto que el agente.
    foreignKey({
      name: 'agents_project_repo_fk',
      columns: [t.projectId, t.repoId],
      foreignColumns: [projectRepos.projectId, projectRepos.id],
    }).onDelete('restrict'),
  ],
);

/** Las versiones no se modifican: cada guardado crea una fila nueva. La vigente es la mayor. */
export const agentVersions = pgTable(
  'agent_versions',
  {
    id: primaryId(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    engine: engineEnum('engine').notNull(),
    model: text('model').notNull(),
    rolePrompt: text('role_prompt').notNull(),
    maxDurationSeconds: integer('max_duration_seconds').notNull(),
    maxTurns: integer('max_turns').notNull(),
    /**
     * Herramientas propias del motor que esta versión no puede usar. Vacía: todas, como antes
     * de existir la columna. Solo Claude tiene cómo bloquearlas.
     */
    disallowedTools: text('disallowed_tools')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * Servidores MCP remotos, con referencias a secretos (nunca valores). Vacía: ninguno, como
     * antes de existir la columna.
     */
    mcpServers: jsonb('mcp_servers')
      .$type<McpServer[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /**
     * APIs externas, con referencias a secretos (nunca valores). Vacía: ninguna, como antes de
     * existir la columna.
     */
    externalApis: jsonb('external_apis')
      .$type<ExternalApi[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Parámetros no secretos que van al prompt. Vacía: ninguno. */
    parameters: jsonb('parameters')
      .$type<AgentParameter[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('agent_versions_agent_version_unique').on(t.agentId, t.version),
    // Destino de la clave foránea compuesta de runs.
    unique('agent_versions_agent_id_id_unique').on(t.agentId, t.id),
    check('agent_versions_version_positive', sql`${t.version} > 0`),
    check('agent_versions_max_duration_positive', sql`${t.maxDurationSeconds} > 0`),
    check('agent_versions_max_turns_positive', sql`${t.maxTurns} > 0`),
  ],
);

export const agentVersionSkills = pgTable(
  'agent_version_skills',
  {
    agentVersionId: uuid('agent_version_id')
      .notNull()
      .references(() => agentVersions.id, { onDelete: 'cascade' }),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'restrict' }),
    /** Versión fijada. `null` significa "la última al crear la ejecución". */
    skillVersionId: uuid('skill_version_id'),
  },
  (t) => [
    primaryKey({ columns: [t.agentVersionId, t.skillId] }),
    // Si se fija una versión, tiene que ser de esa misma skill.
    foreignKey({
      name: 'agent_version_skills_skill_version_fk',
      columns: [t.skillId, t.skillVersionId],
      foreignColumns: [skillVersions.skillId, skillVersions.id],
    }).onDelete('restrict'),
  ],
);
