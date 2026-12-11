import {
  PROJECT_API_PREFIX,
  cloneProjectRequestSchema,
  type CloneProjectResponse,
} from '@code-mill/core';
import type { Db } from '@code-mill/db';
import type { FastifyInstance } from 'fastify';
import { findProjectAccess, requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { cloneIntoProject } from '../projects/clone.js';

/**
 * Clonar a este proyecto agentes, skills y flujos de otro. La ruta es del proyecto **destino** y
 * de su `admin`, que es quien cambia cosas en él; el origen va en el cuerpo.
 *
 * Es la única ruta que lee dos proyectos. El gancho de acceso solo conoce el de la dirección, así
 * que el origen se comprueba aquí con la misma consulta (`findProjectAccess`): basta con poder
 * leerlo (cualquier rol; lo que se copia es lo que un lector ya ve en sus pantallas). Un origen
 * del que la persona no es miembro, uno que no existe y un id mal formado responden el mismo 404.
 */
export function registerCloneRoutes(app: FastifyInstance, db: Db): void {
  app.post(
    `${PROJECT_API_PREFIX}/clone`,
    { config: { access: 'admin' } },
    async (request): Promise<CloneProjectResponse> => {
      const actor = requireAuth(request).user;
      const target = requireProject(request);
      const body = cloneProjectRequestSchema.parse(request.body);

      const source = await findProjectAccess(db, actor, body.sourceProjectId);
      if (!source) throw new HttpError(404, 'not_found', 'El proyecto de origen no existe');
      if (source.id === target.id) {
        throw new HttpError(400, 'invalid_request', 'El origen y el destino son el mismo proyecto');
      }
      return cloneIntoProject(db, {
        sourceProjectId: source.id,
        targetProjectId: target.id,
        actor,
        skills: body.skills,
        agents: body.agents,
        flows: body.flows,
        ifExists: body.ifExists,
      });
    },
  );
}
