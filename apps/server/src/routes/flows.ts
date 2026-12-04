import {
  FLOW_STEP_KEY_PATTERN,
  WORK_BRANCH_PREFIX,
  buildFlowStepInstruction,
  buildRunPrompt,
  createFlowRequestSchema,
  exampleFlowOutput,
  flowDefinitionSchema,
  flowExecutionProblems,
  flowStepOutputFields,
  selectFlowStepInputs,
  restoreFlowRequestSchema,
  saveFlowVersionRequestSchema,
  updateFlowRequestSchema,
  type FlowDetailResponse,
  type FlowOutputValue,
  type FlowStepPreviewResponse,
  type FlowSummary,
  type FlowVersionContent,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { latestAgentVersion, resolveAgentSkills } from '../agents/service.js';
import { requireAuth } from '../auth/access-control.js';
import {
  checkFlowDefinition,
  findFlowVersion,
  latestFlowVersion,
  saveFlow,
} from '../flows/definitions.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import { idParamsSchema } from './params.js';

const { agents, flowVersions, flows, users } = schema;

const versionParamsSchema = z.object({ id: z.uuid(), version: z.coerce.number().int().min(1) });
const exportQuerySchema = z.object({ version: z.coerce.number().int().min(1).optional() });
const stepParamsSchema = z.object({ id: z.uuid(), key: z.string().regex(FLOW_STEP_KEY_PATTERN) });

const PREVIEW_REQUEST = '(aquí va el pedido de quien lanza el flujo)';

/** Flujos: cualquier sesión los consulta y exporta; solo `admin` los cambia. */
export function registerFlowRoutes(app: FastifyInstance, db: Db): void {
  async function findFlow(id: string) {
    const [flow] = await db.select().from(flows).where(eq(flows.id, id));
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
  app.get('/api/flows', { config: { access: 'lector' } }, async () => {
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
      .orderBy(asc(flows.name));
    const list: FlowSummary[] = rows.map(({ flow, ...extra }) => ({ ...flow, ...extra }));
    return { flows: list };
  });

  app.get(
    '/api/flows/:id',
    { config: { access: 'lector' } },
    async (request): Promise<FlowDetailResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const flow = await findFlow(id);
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
        .where(eq(agents.flowId, id))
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
        problems: (await checkFlowDefinition(db, current.definition)).problems,
      };
    },
  );

  app.get(
    '/api/flows/:id/versions/:version',
    { config: { access: 'lector' } },
    async (request): Promise<FlowVersionContent> => {
      const { id, version } = versionParamsSchema.parse(request.params);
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

  // Lo que recibiría el agente de un paso. Arma el pedido y el prompt con las mismas funciones
  // que el motor (`selectFlowStepInputs`, `buildFlowStepInstruction`, `buildRunPrompt`); en el
  // lugar del pedido y de las salidas anteriores van unos de ejemplo.
  app.get(
    '/api/flows/:id/steps/:key/preview',
    { config: { access: 'lector' } },
    async (request): Promise<FlowStepPreviewResponse> => {
      const { id, key } = stepParamsSchema.parse(request.params);
      const query = exportQuerySchema.parse(request.query);
      await findFlow(id);
      const row =
        query.version === undefined
          ? await latestFlowVersion(db, id)
          : await findFlowVersion(db, id, query.version);
      if (!row) throw new Error(`el flujo ${id} no tiene versiones`);
      const definition = flowDefinitionSchema.parse(row.definition);
      const step = definition.steps.find((candidate) => candidate.key === key);
      if (!step) throw new HttpError(404, 'not_found', `El flujo no tiene el paso "${key}"`);
      if (step.type !== 'agent') {
        throw new HttpError(
          400,
          'invalid_request',
          'Solo los pasos Agente tienen vista previa del prompt',
        );
      }
      const [agent] = await db.select().from(agents).where(eq(agents.name, step.config.agent));
      const version = agent ? await latestAgentVersion(db, agent.id) : undefined;
      if (!agent || !version) {
        throw new HttpError(409, 'conflict', `El agente "${step.config.agent}" no existe`);
      }

      const examples = new Map<string, FlowOutputValue>();
      for (const other of definition.steps) {
        const fields = flowStepOutputFields(other);
        if (fields !== null) examples.set(other.key, exampleFlowOutput(fields));
      }
      const checked = await checkFlowDefinition(db, definition);
      const skills = await resolveAgentSkills(db, version.id);
      return {
        step: step.key,
        agentName: agent.name,
        agentVersion: version.version,
        engine: version.engine,
        model: version.model,
        repoAccess: step.config.repoAccess,
        prompt: buildRunPrompt({
          rolePrompt: version.rolePrompt,
          instruction: buildFlowStepInstruction({
            ...selectFlowStepInputs(step.inputs, PREVIEW_REQUEST, examples),
            // Un archivo de ejemplo por cada paso del que recibe archivos.
            files: [...new Set(step.inputs.files.map((input) => input.step))].map((source) => ({
              step: source,
              files: [
                {
                  artifactId: '00000000-0000-4000-8000-000000000000',
                  name: 'archivo-de-ejemplo.png',
                  sizeBytes: 48_000,
                },
              ],
            })),
          }),
          writeBranch: step.config.repoAccess === 'write' ? `${WORK_BRANCH_PREFIX}<id>` : null,
          outputSchema: step.config.output ?? null,
          bundle: step.config.repoAccess === 'write' && step.config.bundle === true,
        }),
        skills: skills.map((skill) => ({ name: skill.name, version: skill.version })),
        problems: [...checked.problems, ...flowExecutionProblems(definition)],
      };
    },
  );

  // El mismo archivo que el panel sabe importar: nombre, descripción y definición.
  app.get('/api/flows/:id/export', { config: { access: 'lector' } }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const query = exportQuerySchema.parse(request.query);
    const flow = await findFlow(id);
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

  app.post('/api/flows', { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { definition, ...create } = createFlowRequestSchema.parse(request.body);
    const result = await saveFlow(db, actor, definition, { create, action: 'flow.create' });
    return reply.code(201).send(result);
  });

  app.post('/api/flows/:id/versions', { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const { definition } = saveFlowVersionRequestSchema.parse(request.body);
    const result = await saveFlow(db, actor, definition, { flowId: id, action: 'flow.update' });
    return reply.code(201).send(result);
  });

  app.post('/api/flows/:id/restore', { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const { version } = restoreFlowRequestSchema.parse(request.body);
    const old = await findFlowVersion(db, id, version);
    const result = await saveFlow(db, actor, old.definition, {
      flowId: id,
      action: 'flow.restore',
      details: { restoredFrom: version },
    });
    return reply.code(201).send(result);
  });

  // Lo no versionado: nombre, descripción y activo.
  app.patch('/api/flows/:id', { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const body = updateFlowRequestSchema.parse(request.body);

    try {
      return await db.transaction(async (tx) => {
        const [current] = await tx.select().from(flows).where(eq(flows.id, id)).for('update');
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
        const [flow] = await tx.update(flows).set(set).where(eq(flows.id, id)).returning();
        if (!flow) throw new Error('no se pudo actualizar el flujo');

        if (Object.keys(changes).length > 0) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            action: 'flow.settings',
            entityType: 'flow',
            entityId: id,
            details: { name: current.name, changes },
          });
        }
        if (activeChanges) {
          await recordAudit(tx, {
            actorUserId: actor.id,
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
