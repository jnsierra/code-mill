function hasPgCode(error: unknown, code: string): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === code) return true;
  }
  return false;
}

/** `true` si el error, aunque Drizzle lo haya envuelto, es una violación de unicidad de Postgres. */
export function isUniqueViolation(error: unknown): boolean {
  return hasPgCode(error, '23505');
}

/** `true` si el error es una violación de clave foránea (algo todavía apunta a la fila). */
export function isForeignKeyViolation(error: unknown): boolean {
  return hasPgCode(error, '23503');
}
