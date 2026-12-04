import type { FlowDefinition } from '@code-mill/core';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { users } from './admin.js';
import { createdAt, primaryId, updatedAt } from './columns.js';

/** Lo que no se versiona de un flujo: nombre, descripción y si está activo. */
export const flows = pgTable('flows', {
  id: primaryId(),
  name: text('name').notNull().unique(),
  description: text('description').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Las versiones no se modifican: cada guardado crea una fila nueva. La vigente es la mayor. */
export const flowVersions = pgTable(
  'flow_versions',
  {
    id: primaryId(),
    flowId: uuid('flow_id')
      .notNull()
      .references(() => flows.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    /** La lista de pasos. Su forma la define `flowDefinitionSchema` de core. */
    definition: jsonb('definition').$type<FlowDefinition>().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('flow_versions_flow_version_unique').on(t.flowId, t.version),
    // Destino de la clave foránea compuesta que atará una ejecución de flujo a su versión.
    unique('flow_versions_flow_id_id_unique').on(t.flowId, t.id),
    check('flow_versions_version_positive', sql`${t.version} > 0`),
    check('flow_versions_definition_object', sql`jsonb_typeof(${t.definition}) = 'object'`),
  ],
);
