import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Columna binaria de Postgres; Drizzle no trae una. */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const primaryId = () => uuid('id').primaryKey().defaultRandom();

export const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** La actualiza la aplicación en cada escritura; Drizzle la rellena con `$onUpdate`. */
export const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
