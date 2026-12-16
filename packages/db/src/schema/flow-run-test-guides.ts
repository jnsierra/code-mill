import type { FlowFeedbackInputFile, TestGuideResults } from '@code-mill/core';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, uuid } from 'drizzle-orm/pg-core';
import { users } from './admin.js';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { flowRuns } from './flow-runs.js';
import { runs } from './runs.js';

/**
 * La guía de pruebas de una corrida: qué debe probar una persona en su branch. La ejecución del
 * agente (`generation_run_id`) guarda el estado de la IA y deja la guía como artefacto; aquí solo
 * viven los archivos que el runner puede pedir y lo que la persona fue marcando paso a paso. La
 * guía solo sugiere pruebas: nadie ejecuta nada desde aquí.
 */
export const flowRunTestGuides = pgTable(
  'flow_run_test_guides',
  {
    id: primaryId(),
    /** Corrida cuyo branch se prueba. */
    flowRunId: uuid('flow_run_id')
      .notNull()
      .references(() => flowRuns.id, { onDelete: 'cascade' }),
    /** Ejecución del agente que redacta la guía. */
    generationRunId: uuid('generation_run_id')
      .notNull()
      .unique()
      .references(() => runs.id, { onDelete: 'cascade' }),
    /** Los archivos que el runner puede pedir para esa ejecución, y solo esos. */
    inputFiles: jsonb('input_files').$type<FlowFeedbackInputFile[]>().notNull(),
    /** Marcas de la persona por identificador de paso de la guía. */
    results: jsonb('results').$type<TestGuideResults>().notNull().default({}),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('flow_run_test_guides_flow_run_idx').on(t.flowRunId),
    check('flow_run_test_guides_input_files_shape', sql`jsonb_typeof(${t.inputFiles}) = 'array'`),
    check('flow_run_test_guides_results_shape', sql`jsonb_typeof(${t.results}) = 'object'`),
  ],
);
