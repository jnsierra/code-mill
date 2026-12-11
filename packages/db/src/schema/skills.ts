import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { users } from './admin.js';
import { bytea, createdAt, primaryId, updatedAt } from './columns.js';
import { projects } from './projects.js';

export const skills = pgTable(
  'skills',
  {
    id: primaryId(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('skills_project_name_unique').on(t.projectId, t.name),
    // Destino de claves foráneas compuestas que atan algo a la skill de su mismo proyecto.
    unique('skills_project_id_id_unique').on(t.projectId, t.id),
  ],
);

/** Las versiones no se modifican: cada guardado crea una fila nueva. La vigente es la mayor. */
export const skillVersions = pgTable(
  'skill_versions',
  {
    id: primaryId(),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    skillMd: text('skill_md').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('skill_versions_skill_version_unique').on(t.skillId, t.version),
    // Destino de las claves foráneas compuestas que atan una versión a su skill.
    unique('skill_versions_skill_id_id_unique').on(t.skillId, t.id),
    check('skill_versions_version_positive', sql`${t.version} > 0`),
  ],
);

export const skillFiles = pgTable(
  'skill_files',
  {
    id: primaryId(),
    skillVersionId: uuid('skill_version_id')
      .notNull()
      .references(() => skillVersions.id, { onDelete: 'cascade' }),
    /** Ruta relativa a la carpeta de la skill. `SKILL.md` no va aquí: vive en la versión. */
    path: text('path').notNull(),
    content: bytea('content').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
  },
  (t) => [
    unique('skill_files_version_path_unique').on(t.skillVersionId, t.path),
    // Última defensa contra rutas que salgan de la carpeta de la skill al copiarla al sandbox.
    check(
      'skill_files_path_relative',
      sql`${t.path} <> '' and ${t.path} !~ '^/' and ${t.path} !~ '(^|/)\\.\\.(/|$)' and ${t.path} !~ '\\\\'`,
    ),
    check('skill_files_size_matches', sql`${t.sizeBytes} = octet_length(${t.content})`),
  ],
);
