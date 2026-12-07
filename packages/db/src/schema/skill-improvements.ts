import { SKILL_IMPROVEMENT_STATUSES } from '@code-mill/core';
import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './admin.js';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { runs } from './runs.js';
import { skillVersions, skills } from './skills.js';

/**
 * Una propuesta de mejora de una skill. La ejecución del mejorador (`improvement_run_id`) guarda
 * el estado de la IA; aquí solo queda la decisión de las personas. Aplicar crea una versión por
 * `saveSkill`, nunca la IA.
 */
export const skillImprovements = pgTable(
  'skill_improvements',
  {
    id: primaryId(),
    /** Ejecución analizada, donde el agente hizo algo mal. */
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    /** Ejecución del agente mejorador que genera la propuesta. */
    improvementRunId: uuid('improvement_run_id')
      .notNull()
      .unique()
      .references(() => runs.id, { onDelete: 'cascade' }),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    /** Versión de la skill que usó la ejecución analizada. */
    baseSkillVersionId: uuid('base_skill_version_id')
      .notNull()
      .references(() => skillVersions.id, { onDelete: 'restrict' }),
    feedback: text('feedback').notNull(),
    status: text('status', { enum: SKILL_IMPROVEMENT_STATUSES }).notNull().default('proposed'),
    appliedVersion: integer('applied_version'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'skill_improvements_applied_shape',
      sql`(${t.status} = 'applied') = (${t.appliedVersion} is not null)`,
    ),
  ],
);
