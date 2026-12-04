import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { runnerDriverEnum } from './enums.js';

export const runners = pgTable(
  'runners',
  {
    id: primaryId(),
    name: text('name').notNull().unique(),
    /** Hash del token con el que se identifica el runner; el token no se guarda. */
    tokenHash: text('token_hash').notNull().unique(),
    driver: runnerDriverEnum('driver').notNull().default('sbx'),
    capacity: integer('capacity').notNull().default(1),
    /** Grabaciones simultáneas: 1 si el host tiene el simulador, 0 si no graba. */
    recordingCapacity: integer('recording_capacity').notNull().default(0),
    /** `false` revoca el runner. Si está en línea se deduce del último latido. */
    enabled: boolean('enabled').notNull().default(true),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('runners_capacity_positive', sql`${t.capacity} > 0`),
    // Hay un solo simulador por host: una grabación a la vez (regla 3).
    check('runners_recording_capacity_range', sql`${t.recordingCapacity} between 0 and 1`),
  ],
);
