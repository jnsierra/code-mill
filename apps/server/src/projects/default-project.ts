import { desc, eq } from 'drizzle-orm';
import { schema, type Db } from '@code-mill/db';
import { HttpError } from '../http-error.js';

const { projects } = schema;

/** Algo con lo que se puede consultar: la base o una transacción. */
type Queryable = Pick<Db, 'select'>;

/**
 * TEMPORAL (fase M1, se elimina en la M2). Desde la M1 agentes, skills, flujos y secretos
 * pertenecen a un proyecto, pero las rutas todavía no lo reciben: lo que se crea por la API cae
 * en este proyecto. Es el que nombra `DEFAULT_PROJECT` (por nombre) o, sin ese valor, el único
 * proyecto activo o, si hay varios, el creado más recientemente (así lo que crea una prueba
 * cae en el proyecto que ella misma acaba de crear). La M2 lo sustituye por el proyecto de la ruta
 * (`/api/p/:projectId/...`).
 */
export async function resolveDefaultProject(db: Queryable): Promise<string> {
  const name = process.env.DEFAULT_PROJECT;
  if (name !== undefined && name !== '') {
    const [named] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.name, name));
    if (!named) {
      throw new HttpError(500, 'internal', `DEFAULT_PROJECT apunta a "${name}", que no existe`);
    }
    return named.id;
  }
  const [first] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.active, true))
    .orderBy(desc(projects.createdAt))
    .limit(1);
  if (!first) {
    throw new HttpError(409, 'conflict', 'No hay ningún proyecto activo: crea uno antes');
  }
  return first.id;
}
