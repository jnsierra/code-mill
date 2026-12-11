import { randomUUID } from 'node:crypto';
import {
  createSecretRequestSchema,
  rotateSecretRequestSchema,
  type Secret,
  type SecretSummary,
} from '@code-mill/core';
import { PROJECT_API_PREFIX } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, eq, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { SlackControl } from '../app.js';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import { isUniqueViolation } from '../pg-errors.js';
import { encryptSecret, secretHint } from '../secrets/crypto.js';
import { versionSecretUsage } from '../agents/service.js';
import { idParamsSchema } from './params.js';

const { agents, secrets } = schema;

/** Columnas que pueden salir del servidor. `encrypted_value` nunca está aquí. */
const publicSecretColumns = {
  id: secrets.id,
  projectId: secrets.projectId,
  name: secrets.name,
  hint: secrets.hint,
  createdAt: secrets.createdAt,
  updatedAt: secrets.updatedAt,
};

const P = PROJECT_API_PREFIX;

/**
 * Secretos de un proyecto: todo es de un `admin` del proyecto, también listarlos. Ninguna
 * respuesta lleva el valor.
 */
export function registerSecretRoutes(
  app: FastifyInstance,
  db: Db,
  masterKey: Buffer,
  slack?: SlackControl,
): void {
  app.get(`${P}/secrets`, { config: { access: 'admin' } }, async (request) => {
    const projectId = requireProject(request).id;
    const [rows, users] = await Promise.all([
      db
        .select(publicSecretColumns)
        .from(secrets)
        .where(inProject(secrets, projectId))
        .orderBy(asc(secrets.name)),
      db
        .select({
          agentId: agents.id,
          agentName: agents.name,
          bot: agents.slackBotTokenSecretId,
          app: agents.slackAppTokenSecretId,
        })
        .from(agents)
        .where(inProject(agents, projectId))
        .orderBy(asc(agents.name)),
    ]);
    const mcp = await versionSecretUsage(db, projectId);
    const list: SecretSummary[] = rows.map((row) => ({
      ...row,
      usedBy: [
        ...users
          .filter((agent) => agent.bot === row.id || agent.app === row.id)
          .map(({ agentId, agentName }) => ({ agentId, agentName })),
        ...mcp
          .filter((use) => use.secretId === row.id)
          .map(({ agentId, agentName }) => ({ agentId, agentName })),
      ].filter(
        (agent, index, all) => all.findIndex((other) => other.agentId === agent.agentId) === index,
      ),
    }));
    return { secrets: list };
  });

  app.post(`${P}/secrets`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const body = createSecretRequestSchema.parse(request.body);
    const id = randomUUID();

    let secret: Secret;
    try {
      secret = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(secrets)
          .values({
            id,
            projectId,
            name: body.name,
            encryptedValue: encryptSecret(masterKey, id, body.value),
            hint: secretHint(body.value),
          })
          .returning(publicSecretColumns);
        if (!row) throw new Error('no se pudo crear el secreto');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId,
          action: 'secret.create',
          entityType: 'secret',
          entityId: id,
          details: { name: body.name },
        });
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un secreto con ese nombre');
      }
      throw error;
    }
    return reply.code(201).send({ secret });
  });

  // Rotar: mismo secreto (y mismos agentes que lo usan), valor nuevo.
  app.put(`${P}/secrets/:id/value`, { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const { id } = idParamsSchema.parse(request.params);
    const body = rotateSecretRequestSchema.parse(request.body);

    const secret = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(secrets)
        .set({
          encryptedValue: encryptSecret(masterKey, id, body.value),
          hint: secretHint(body.value),
        })
        .where(inProject(secrets, projectId, eq(secrets.id, id)))
        .returning(publicSecretColumns);
      if (!row) throw new HttpError(404, 'not_found', 'El secreto no existe');
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId,
        action: 'secret.rotate',
        entityType: 'secret',
        entityId: id,
        details: { name: row.name },
      });
      return row;
    });
    // Si era el token de un agente, su listener se reabre con el valor nuevo. No se espera.
    void slack?.sync();
    return { secret };
  });

  app.delete(`${P}/secrets/:id`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const { id } = idParamsSchema.parse(request.params);

    await db.transaction(async (tx) => {
      const [row] = await tx
        .select(publicSecretColumns)
        .from(secrets)
        .where(inProject(secrets, projectId, eq(secrets.id, id)))
        .for('update');
      if (!row) throw new HttpError(404, 'not_found', 'El secreto no existe');
      const users = await tx
        .select({ name: agents.name })
        .from(agents)
        .where(
          inProject(
            agents,
            projectId,
            or(eq(agents.slackBotTokenSecretId, id), eq(agents.slackAppTokenSecretId, id)),
          ),
        );
      const mcpUsers = (await versionSecretUsage(tx, projectId)).filter(
        (use) => use.secretId === id,
      );
      const names = [
        ...new Set([...users.map((agent) => agent.name), ...mcpUsers.map((use) => use.agentName)]),
      ];
      if (names.length > 0) {
        throw new HttpError(
          409,
          'conflict',
          `Lo usa ${names.join(', ')}: quítalo de ese agente antes de borrarlo`,
        );
      }
      await tx.delete(secrets).where(inProject(secrets, projectId, eq(secrets.id, id)));
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId,
        action: 'secret.delete',
        entityType: 'secret',
        entityId: id,
        details: { name: row.name },
      });
    });
    return reply.code(204).send();
  });
}
