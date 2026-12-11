import {
  PROJECT_API_PREFIX,
  addSlackChannelRequestSchema,
  addSlackUserRequestSchema,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import { idParamsSchema } from './params.js';
import { loadProjectDetail } from './projects.js';

const { projectSlackChannels, projectSlackUsers } = schema;

const P = PROJECT_API_PREFIX;

/**
 * Canales de Slack asociados a un proyecto y usuarios de Slack permitidos en él: quién puede
 * lanzar desde Slack y dónde (regla 3). Los cambia el `admin` del proyecto (un superadmin cuenta
 * como tal). Se leen con el detalle del proyecto, `GET /api/projects/:id`.
 *
 * Un canal pertenece a un solo proyecto, y eso es lo que decide el proyecto de una mención: el
 * agente mencionado tiene que ser de ese mismo proyecto, y se comprueba al llegar el evento
 * (`slack/handler.ts`). Aquí no hay nada que comparar con un agente: la app de Slack de un agente
 * no está ligada a ningún canal hasta que alguien la invita.
 */
export function registerProjectSlackRoutes(app: FastifyInstance, db: Db): void {
  app.post(`${P}/slack-channels`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const project = requireProject(request);
    const body = addSlackChannelRequestSchema.parse(request.body);

    try {
      await db.transaction(async (tx) => {
        await tx.insert(projectSlackChannels).values({
          projectId: project.id,
          slackChannelId: body.slackChannelId,
          name: body.name === undefined || body.name === '' ? null : body.name,
        });
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: project.id,
          action: 'project.slack_channel_add',
          entityType: 'project',
          entityId: project.id,
          details: { name: project.name, slackChannelId: body.slackChannelId },
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        // No se dice de qué proyecto: quien pregunta puede no ser miembro del otro.
        throw new HttpError(
          409,
          'conflict',
          'Ese canal ya está asociado a un proyecto; un canal pertenece a uno solo',
        );
      }
      throw error;
    }
    return reply.code(201).send(await loadProjectDetail(db, project.id));
  });

  app.delete(`${P}/slack-channels/:id`, { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const project = requireProject(request);
    const { id } = idParamsSchema.parse(request.params);

    await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(projectSlackChannels)
        .where(and(eq(projectSlackChannels.id, id), eq(projectSlackChannels.projectId, project.id)))
        .returning();
      if (!removed) throw new HttpError(404, 'not_found', 'Ese canal no está en el proyecto');
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: project.id,
        action: 'project.slack_channel_remove',
        entityType: 'project',
        entityId: project.id,
        details: { slackChannelId: removed.slackChannelId },
      });
    });
    return loadProjectDetail(db, project.id);
  });

  app.post(`${P}/slack-users`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const project = requireProject(request);
    const body = addSlackUserRequestSchema.parse(request.body);

    try {
      await db.transaction(async (tx) => {
        await tx.insert(projectSlackUsers).values({
          projectId: project.id,
          slackUserId: body.slackUserId,
          name: body.name === undefined || body.name === '' ? null : body.name,
        });
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: project.id,
          action: 'project.slack_user_add',
          entityType: 'project',
          entityId: project.id,
          details: { name: project.name, slackUserId: body.slackUserId },
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ese usuario ya está permitido en el proyecto');
      }
      throw error;
    }
    return reply.code(201).send(await loadProjectDetail(db, project.id));
  });

  app.delete(`${P}/slack-users/:id`, { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const project = requireProject(request);
    const { id } = idParamsSchema.parse(request.params);

    await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(projectSlackUsers)
        .where(and(eq(projectSlackUsers.id, id), eq(projectSlackUsers.projectId, project.id)))
        .returning();
      if (!removed) throw new HttpError(404, 'not_found', 'Ese usuario no está en el proyecto');
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: project.id,
        action: 'project.slack_user_remove',
        entityType: 'project',
        entityId: project.id,
        details: { slackUserId: removed.slackUserId },
      });
    });
    return loadProjectDetail(db, project.id);
  });
}
