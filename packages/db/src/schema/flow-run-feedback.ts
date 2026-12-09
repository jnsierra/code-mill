import type { FlowFeedbackInputFile } from '@code-mill/core';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './admin.js';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { flowRuns } from './flow-runs.js';
import { runs } from './runs.js';

/**
 * El feedback de una persona sobre una corrida terminada: qué esperaba y qué se entregó. La
 * ejecución del analista (`analysis_run_id`) guarda el estado de la IA y deja el informe como
 * artefacto; aquí no hay estado propio. El informe solo sugiere: nadie aplica nada desde aquí.
 */
export const flowRunFeedback = pgTable(
  'flow_run_feedback',
  {
    id: primaryId(),
    /** Corrida analizada. */
    flowRunId: uuid('flow_run_id')
      .notNull()
      .references(() => flowRuns.id, { onDelete: 'cascade' }),
    /** Ejecución del agente analista que redacta el informe. */
    analysisRunId: uuid('analysis_run_id')
      .notNull()
      .unique()
      .references(() => runs.id, { onDelete: 'cascade' }),
    expected: text('expected').notNull(),
    delivered: text('delivered').notNull(),
    /**
     * Los archivos que el runner puede pedir para la ejecución de análisis, y solo esos: el
     * material que generó el servidor y los artefactos elegidos de los pasos de la corrida.
     */
    inputFiles: jsonb('input_files').$type<FlowFeedbackInputFile[]>().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('flow_run_feedback_flow_run_idx').on(t.flowRunId),
    check('flow_run_feedback_input_files_shape', sql`jsonb_typeof(${t.inputFiles}) = 'array'`),
  ],
);
