/** `true` si el error, aunque Drizzle lo haya envuelto, es una violación de unicidad de Postgres. */
export function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === '23505') return true;
  }
  return false;
}
