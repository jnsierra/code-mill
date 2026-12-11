import {
  FLOW_STEP_KEY_PATTERN,
  PROJECT_API_PREFIX,
  createFlowRequestSchema,
  flowDefinitionSchema,
  previewFlowStepRequestSchema,
  restoreFlowRequestSchema,
  saveFlowVersionRequestSchema,
  updateFlowRequestSchema,
  type FlowDetailResponse,
  type FlowStepPreviewResponse,
  type FlowSummary,
  type FlowVersionContent,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import {
  checkFlowDefinition,
  findFlowVersion,
  latestFlowVersion,
  saveFlow,
} from '../flows/definitions.js';
import { previewFlowStep } from '../flows/preview.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import { isUniqueViolation } from '../pg-errors.js';
import { idParamsSchema } from './params.js';

const { agents, flowVersions, flows, users } = schema;

const versionParamsSchema = z.object({ id: z.uuid(), version: z.coerce.number().int().min(1) });
const exportQuerySchema = z.object({ version: z.coerce.number().int().min(1).optional() });
const stepParamsSchema = z.object({ id: z.uuid(), key: z.string().regex(FLOW_STEP_KEY_PATTERN) });

const P = PROJECT_API_PREFIX;

/** Flujos de un proyecto: cualquier miembro los consulta y exporta; solo su `admin` los cambia. */
export function registerFlowRoutes(app: FastifyInstance, db: Db): void {
  /** El flujo, si es del proyecto; si no, el mismo 404 que si no existiera. */
  async function findFlow(projectId: string, id: string) {
    const [flow] = await db
      .select()
      .from(flows)
      .where(inProject(flows, projectId, eq(flows.id, id)));
    if (!flow) throw new HttpError(404, 'not_found', 'El flujo no existe');
    return flow;
  }

  async function authorEmail(userId: string | null): Promise<string | null> {
    if (userId === null) return null;
    const [author] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    return author?.email ?? null;
  }

  // Las subconsultas van en SQL literal con alias propios (ver routes/skills.ts).
  app.get(`${P}/flows`, { config: { access: 'lector' } }, async (request) => {
    const rows = await db
      .select({
        flow: flows,
        latestVersion: sql<number>`(
          select coalesce(max(fv.version), 0)::int from flow_versions fv
          where fv.flow_id = "flows"."id")`,
        stepCount: sql<number>`coalesce((
          select jsonb_array_length(fv.definition -> 'steps') from flow_versions fv
          where fv.flow_id = "flows"."id" order by fv.version desc limit 1), 0)::int`,
        agentCount: sql<number>`(
          select count(*)::int from agents a where a.flow_id = "flows"."id")`,
      })
      .from(flows)
      .where(inProject(flows, requireProject(request).id))
      .orderBy(asc(flows.name));
    const list: FlowSummary[] = rows.map(({ flow, ...extra }) => ({ ...flow, ...extra }));
    return { flows: list };
  });

  app.get(
    `${P}/flows/:id`,
    { config: { access: 'lector' } },
    async (request): Promise<FlowDetailResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const projectId = requireProject(request).id;
      const flow = await findFlow(projectId, id);
      const versions = await db
        .select({
          id: flowVersions.id,
          version: flowVersions.version,
          createdAt: flowVersions.createdAt,
          createdByEmail: users.email,
          definition: flowVersions.definition,
        })
        .from(flowVersions)
        .leftJoin(users, eq(users.id, flowVersions.createdByUserId))
        .where(eq(flowVersions.flowId, id))
        .orderBy(desc(flowVersions.version));
      const [current] = versions;
      if (!current) throw new Error(`el flujo ${id} no tiene versiones`);
      const assigned = await db
        .select({ id: agents.id, name: agents.name, active: agents.active })
        .from(agents)
        .where(inProject(agents, projectId, eq(agents.flowId, id)))
        .orderBy(asc(agents.name));

      return {
        flow,
        current: {
          id: current.id,
          version: current.version,
          createdAt: current.createdAt,
          createdByEmail: current.createdByEmail,
          definition: current.definition,
        },
        versions: versions.map((row) => ({
          id: row.id,
          version: row.version,
          createdAt: row.createdAt,
          createdByEmail: row.createdByEmail,
          stepCount: row.definition.steps.length,
        })),
        agents: assigned,
        problems: (await checkFlowDefinition(db, projectId, current.definition)).problems,
      };
    },
  );

  app.get(
    `${P}/flows/:id/versions/:version`,
    { config: { access: 'lector' } },
    async (request): Promise<FlowVersionContent> => {
      const { id, version } = versionParamsSchema.parse(request.params);
      await findFlow(requireProject(request).id, id);
      const row = await findFlowVersion(db, id, version);
      return {
        id: row.id,
        version: row.version,
        createdAt: row.createdAt,
        createdByEmail: await authorEmail(row.createdByUserId),
        definition: row.definition,
      };
    },
  );

  // Lo que recibiría el agente de un paso Agente o Revisión de una versión guardada (la vigente
  // si no se pide otra). Ver `previewFlowStep`.
  app.get(
    `${P}/flows/:id/steps/:key/preview`,
    { config: { access: 'lector' } },
    async (request): Promise<FlowStepPreviewResponse> => {
      const { id, key } = stepParamsSchema.parse(request.params);
      const query = exportQuerySchema.parse(request.query);
      const projectId = requireProject(request).id;
      await findFlow(projectId, id);
      const row =
        query.version === undefined
          ? await latestFlowVersion(db, id)
          : await findFlowVersion(db, id, query.version);
      if (!row) throw new Error(`el flujo ${id} no tiene versiones`);
      return previewFlowStep(db, projectId, flowDefinitionSchema.parse(row.definition), key);
    },
  );

  // Lo mismo para el borrador del diseñador, que todavía no es una versión. Va por `POST` porque
  // lleva la definición entera, y por eso es de `admin` (ninguna ruta que no sea `GET` queda al
  // alcance de un lector): es quien edita borradores; los demás ven la de la versión guardada.
  // No cambia nada, así que no se audita. La definición tiene que tener la forma esperada; sus
  // demás problemas vuelven en la respuesta.
  app.post(
    `${P}/flows/preview`,
    { config: { access: 'admin' } },
    async (request): Promise<FlowStepPreviewResponse> => {
      const body = previewFlowStepRequestSchema.parse(request.body);
      const parsed = flowDefinitionSchema.safeParse(body.definition);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'invalid_request',
          'La definición no tiene la forma esperada: corrígela para ver la vista previa',
        );
      }
      return previewFlowStep(db, requireProject(request).id, parsed.data, body.step);
    },
  );

  // El mismo archivo que el panel sabe importar: nombre, descripción y definición.
  app.get(`${P}/flows/:id/export`, { config: { access: 'lector' } }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const query = exportQuerySchema.parse(request.query);
    const flow = await findFlow(requireProject(request).id, id);
    const row =
      query.version === undefined
        ? await latestFlowVersion(db, id)
        : await findFlowVersion(db, id, query.version);
    if (!row) throw new Error(`el flujo ${id} no tiene versiones`);
    const file = {
      name: flow.name,
      description: flow.description,
      version: row.version,
      definition: row.definition,
    };
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${flow.name}-v${row.version}.json"`)
      .send(`${JSON.stringify(file, null, 2)}\n`);
  });

  app.post(`${P}/flows`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { definition, ...create } = createFlowRequestSchema.parse(request.body);
    const result = await saveFlow(db, actor, definition, {
      projectId: requireProject(request).id,
      create,
      action: 'flow.create',
    });
    return reply.code(201).send(result);
  });

  app.post(`${P}/flows/:id/versions`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const { definition } = saveFlowVersionRequestSchema.parse(request.body);
    const result = await saveFlow(db, actor, definition, {
      projectId: requireProject(request).id,
      flowId: id,
      action: 'flow.update',
    });
    return reply.code(201).send(result);
  });

  app.post(`${P}/flows/:id/restore`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const { version } = restoreFlowRequestSchema.parse(request.body);
    const projectId = requireProject(request).id;
    await findFlow(projectId, id);
    const old = await findFlowVersion(db, id, version);
    const result = await saveFlow(db, actor, old.definition, {
      projectId,
      flowId: id,
      action: 'flow.restore',
      details: { restoredFrom: version },
    });
    return reply.code(201).send(result);
  });

  // Lo no versionado: nombre, descripción y activo.
  app.patch(`${P}/flows/:id`, { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const body = updateFlowRequestSchema.parse(request.body);
    const projectId = requireProject(request).id;

    try {
      return await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(flows)
          .where(inProject(flows, projectId, eq(flows.id, id)))
          .for('update');
        if (!current) throw new HttpError(404, 'not_found', 'El flujo no existe');

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        if (body.name !== undefined && body.name !== current.name) {
          changes.name = { from: current.name, to: body.name };
        }
        if (body.description !== undefined && body.description !== current.description) {
          changes.description = { from: current.description, to: body.description };
        }
        const activeChanges = body.active !== undefined && body.active !== current.active;
        if (Object.keys(changes).length === 0 && !activeChanges) return { flow: current };

        const set = Object.fromEntries(
          Object.entries(body).filter(([, value]) => value !== undefined),
        );
        const [flow] = await tx
          .update(flows)
          .set(set)
          .where(inProject(flows, projectId, eq(flows.id, id)))
          .returning();
        if (!flow) throw new Error('no se pudo actualizar el flujo');

        if (Object.keys(changes).length > 0) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId,
            action: 'flow.settings',
            entityType: 'flow',
            entityId: id,
            details: { name: current.name, changes },
          });
        }
        if (activeChanges) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId,
            action: body.active === true ? 'flow.activate' : 'flow.deactivate',
            entityType: 'flow',
            entityId: id,
            details: { name: flow.name },
          });
        }
        return { flow };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un flujo con ese nombre');
      }
      throw error;
    }
  });
}
