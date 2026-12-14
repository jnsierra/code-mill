import type { RateLimitStatus } from '@code-mill/core';
import { doublePrecision, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { primaryId } from './columns.js';
import { engineEnum } from './enums.js';
import { runs } from './runs.js';

/**
 * Lo último que se vio del límite de una cuenta de IA, por motor y ventana (`five_hour`,
 * `seven_day`…). Es una foto, no un historial. Lo escribe `appendRunnerEvents` con los eventos
 * `rate_limit` que informan los motores durante una ejecución; nada la consulta por su cuenta.
 */
export const engineUsage = pgTable(
  'engine_usage',
  {
    id: primaryId(),
    /** Nombre del perfil de IA del runner. Vacío: el login global de `sbx`. */
    profile: text('profile').notNull().default(''),
    engine: engineEnum('engine').notNull(),
    window: text('window').notNull(),
    status: text('status').$type<RateLimitStatus>().notNull(),
    /** Fracción usada, de 0 a 1; nula si el motor no la dio. */
    utilization: doublePrecision('utilization'),
    resetsAt: timestamp('resets_at', { withTimezone: true }),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
  },
  (t) => [unique('engine_usage_account_window_unique').on(t.profile, t.engine, t.window)],
);
