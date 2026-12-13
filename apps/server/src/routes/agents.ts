import {
  agentParametersSchema,
  agentVersionInputSchema,
  buildRunPrompt,
  createAgentRequestSchema,
  externalApisSchema,
  restoreAgentRequestSchema,
  updateAgentRequestSchema,
  type AgentDetailResponse,
  type AgentPreviewResponse,
  type SlackConnection,
  type User,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { PROJECT_API_PREFIX } from '@code-mill/core';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SlackControl } from '../app.js';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import {
  addAgentVersion,
  createAgent,
  describeAgentVersion,
  findAgentVersion,
  latestAgentVersion,
  loadAgentInfo,
  lockAgent,
  requireAgentInProject,
  resolveAgentSkills,
  skillFilePaths,
  type AgentVersionData,
} from '../agents/service.js';
import { HttpError } from '../http-error.js';
import { loadProjectRepo, previewReferenceRepos, workRepoProblem } from '../projects/repos.js';
import { inProject } from '../projects/scope.js';
import { isUniqueViolation } from '../pg-errors.js';
import { idParamsSchema } from './params.js';

const { agentVersions, agents, flows, secrets, users } = schema;

const versionParamsSchema = z.object({ id: z.uuid(), version: z.coerce.number().int().min(1) });
const previewQuerySchema = z.object({ instruction: z.string().max(10_000).optional() });

const PREVIEW_PLACEHOLDER = '(aquí va la instrucción de quien lanza la ejecución)';

const P = PROJECT_API_PREFIX;

/** Agentes de un proyecto: cualquier miembro los consulta; solo un `admin` del proyecto los cambia. */
export function registerAgentRoutes(app: FastifyInstance, db: Db, slack?: SlackControl): void {
  const addVersion = (
    actor: User,
    projectId: string,
    agentId: string,
    data: AgentVersionData,
    action: 'agent.update' | 'agent.restore',
    details: Record<string, unknown> = {},
  ) => addAgentVersion(db, actor.id, projectId, agentId, data, action, details);

  app.get(`${P}/agents`, { config: { access: 'lector' } }, async (request) => {
    const projectId = requireProject(request).id;
    const rows = await db
      .select({
        id: agents.id,
        name: agents.name,
        description: agents.description,
        active: agents.active,
        version: agentVersions.version,
        engine: agentVersions.engine,
        model: agentVersions.model,
        skillCount: sql<number>`(
          select count(*)::int from agent_version_skills s where s.agent_version_id = "agent_versions"."id")`,
        slackConfigured: sql<boolean>`(
          "agents"."slack_bot_token_secret_id" is not null and "agents"."slack_app_token_secret_id" is not null)`,
        flowName: sql<string | null>`(select f.name from flows f where f.id = "agents"."flow_id")`,
        repoName: sql<
          string | null
        >`(select r.name from project_repos r where r.id = "agents"."repo_id")`,
      })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
      .where(
        inProject(
          agents,
          projectId,
          sql`"agent_versions"."version" = (
          select max(v.version) from agent_versions v where v.agent_id = "agents"."id")`,
        ),
      )
      .orderBy(asc(agents.name));
    return { agents: rows };
  });

  app.get(
    `${P}/agents/:id`,
    { config: { access: 'lector' } },
    async (request): Promise<AgentDetailResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const agent = await loadAgentInfo(db, requireProject(request).id, id);
      if (!agent) throw new HttpError(404, 'not_found', 'El agente no existe');
      const versions = await db
        .select({
          id: agentVersions.id,
          version: agentVersions.version,
          createdAt: agentVersions.createdAt,
          createdByEmail: users.email,
        })
        .from(agentVersions)
        .leftJoin(users, eq(users.id, agentVersions.createdByUserId))
        .where(eq(agentVersions.agentId, id))
        .orderBy(desc(agentVersions.version));
      const current = await latestAgentVersion(db, id);
      if (!current) throw new Error(`el agente ${id} no tiene versiones`);
      return { agent, current: await describeAgentVersion(db, current), versions };
    },
  );

  app.get(
    `${P}/agents/:id/versions/:version`,
    { config: { access: 'lector' } },
    async (request) => {
      const { id, version } = versionParamsSchema.parse(request.params);
      await requireAgentInProject(db, requireProject(request).id, id);
      return describeAgentVersion(db, await findAgentVersion(db, id, version));
    },
  );

  app.get(
    `${P}/agents/:id/preview`,
    { config: { access: 'lector' } },
    async (request): Promise<AgentPreviewResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const { instruction } = previewQuerySchema.parse(request.query);
      const agent = await requireAgentInProject(db, requireProject(request).id, id);
      const current = await latestAgentVersion(db, id);
      if (!current) throw new HttpError(404, 'not_found', 'El agente no existe');

      const resolved = await resolveAgentSkills(db, current.id);
      const parameters = agentParametersSchema.parse(current.parameters);
      return {
        agentVersion: current.version,
        engine: current.engine,
        model: current.model,
        maxDurationSeconds: current.maxDurationSeconds,
        maxTurns: current.maxTurns,
        disallowedTools: current.disallowedTools,
        mcpServers: current.mcpServers.map((server) => ({
          name: server.name,
          type: server.type,
          kind: server.kind,
          url: server.url,
          headers: server.headers.map((header) => header.name),
          blockedTools: server.blockedTools,
        })),
        externalApis: externalApisSchema.parse(current.externalApis).map((api) => ({
          name: api.name,
          host: api.host,
          header: api.header,
          env: api.env,
          skillName: resolved.find((skill) => skill.skillId === api.skillId)?.name ?? '',
        })),
        parameters,
        prompt: buildRunPrompt({
          parameters,
          // Los demás repos del proyecto, como en una ejecución de este agente.
          reference: await previewReferenceRepos(db, agent.projectId, {
            agentRepoId: agent.repoId,
          }),
          rolePrompt: current.rolePrompt,
          instruction:
            instruction === undefined || instruction.trim() === ''
              ? PREVIEW_PLACEHOLDER
              : instruction,
        }),
        skills: await Promise.all(
          resolved.map(async (skill) => ({
            name: skill.name,
            description: skill.description,
            version: skill.version,
            pinned: skill.pinned,
            files: ['SKILL.md', ...(await skillFilePaths(db, skill.skillVersionId))],
          })),
        ),
      };
    },
  );

  app.post(`${P}/agents`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const { name, description, ...data } = createAgentRequestSchema.parse(request.body);

    try {
      const result = await db.transaction((tx) =>
        createAgent(tx, projectId, { name, description }, data, actor.id),
      );
      return await reply.code(201).send(result);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un agente con ese nombre');
      }
      throw error;
    }
  });

  app.post(`${P}/agents/:id/versions`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const data = agentVersionInputSchema.parse(request.body);
    return reply
      .code(201)
      .send(await addVersion(actor, requireProject(request).id, id, data, 'agent.update'));
  });

  app.post(`${P}/agents/:id/restore`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const { version } = restoreAgentRequestSchema.parse(request.body);
    const projectId = requireProject(request).id;
    await requireAgentInProject(db, projectId, id);
    const old = await describeAgentVersion(db, await findAgentVersion(db, id, version));
    const data: AgentVersionData = {
      engine: old.engine,
      model: old.model,
      rolePrompt: old.rolePrompt,
      maxDurationSeconds: old.maxDurationSeconds,
      maxTurns: old.maxTurns,
      disallowedTools: old.disallowedTools,
      mcpServers: old.mcpServers,
      externalApis: old.externalApis,
      parameters: old.parameters,
      skills: old.skills.map((skill) => ({ skillId: skill.skillId, version: skill.pinnedVersion })),
    };
    return reply
      .code(201)
      .send(
        await addVersion(actor, projectId, id, data, 'agent.restore', { restoredFrom: version }),
      );
  });

  // Lo no versionado: nombre, descripción, activo, el flujo asignado y qué secretos usa para
  // conectarse a Slack.
  app.patch(`${P}/agents/:id`, { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const body = updateAgentRequestSchema.parse(request.body);
    const projectId = requireProject(request).id;

    try {
      await db.transaction(async (tx) => {
        const current = await lockAgent(tx, projectId, id);
        const secretName = async (secretId: string | null): Promise<string | null> => {
          if (secretId === null) return null;
          const [row] = await tx
            .select({ name: secrets.name })
            .from(secrets)
            .where(inProject(secrets, projectId, eq(secrets.id, secretId)));
          if (!row) throw new HttpError(400, 'invalid_request', 'El secreto elegido no existe');
          return row.name;
        };

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        if (body.name !== undefined && body.name !== current.name) {
          changes.name = { from: current.name, to: body.name };
        }
        if (body.description !== undefined && body.description !== current.description) {
          changes.description = { from: current.description, to: body.description };
        }
        // En auditoría va el nombre del secreto, nunca su valor. Las claves evitan la palabra
        // "token" porque `recordAudit` descarta las que parecen llevar un secreto.
        for (const [field, label] of [
          ['slackBotTokenSecretId', 'slackBot'],
          ['slackAppTokenSecretId', 'slackApp'],
        ] as const) {
          const next = body[field];
          if (next !== undefined && next !== current[field]) {
            changes[label] = { from: await secretName(current[field]), to: await secretName(next) };
          }
        }
        const activeChanges = body.active !== undefined && body.active !== current.active;

        // Asignar o quitar el flujo. Solo se asigna uno que exista y esté activo.
        let flowChange: { from: string | null; to: string | null } | undefined;
        if (body.flowId !== undefined && body.flowId !== current.flowId) {
          const flowName = async (flowId: string | null, assigning: boolean) => {
            if (flowId === null) return null;
            const [row] = await tx
              .select()
              .from(flows)
              .where(inProject(flows, projectId, eq(flows.id, flowId)));
            if (!row) throw new HttpError(400, 'invalid_request', 'El flujo elegido no existe');
            if (assigning && !row.active) {
              throw new HttpError(
                400,
                'invalid_request',
                `El flujo "${row.name}" está inactivo: actívalo antes de asignarlo`,
              );
            }
            return row.name;
          };
          flowChange = {
            from: await flowName(current.flowId, false),
            to: await flowName(body.flowId, true),
          };
        }
        // Asignar o quitar el repo. Solo uno de trabajo y activo, de este proyecto.
        if (body.repoId !== undefined && body.repoId !== current.repoId) {
          const repoName = async (repoId: string | null, assigning: boolean) => {
            if (repoId === null) return null;
            const repo = await loadProjectRepo(tx, projectId, repoId);
            if (!repo) throw new HttpError(400, 'invalid_request', 'El repo elegido no existe');
            const problem = assigning ? workRepoProblem(repo) : null;
            if (problem !== null) throw new HttpError(400, 'invalid_request', problem);
            return repo.name;
          };
          changes.repo = {
            from: await repoName(current.repoId, false),
            to: await repoName(body.repoId, true),
          };
        }
        if (Object.keys(changes).length === 0 && !activeChanges && !flowChange) return;

        const set = Object.fromEntries(
          Object.entries(body).filter(([, value]) => value !== undefined),
        );
        await tx
          .update(agents)
          .set(set)
          .where(inProject(agents, projectId, eq(agents.id, id)));

        if (Object.keys(changes).length > 0) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId,
            action: 'agent.settings',
            entityType: 'agent',
            entityId: id,
            details: { name: current.name, changes },
          });
        }
        if (flowChange) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId,
            action: flowChange.to === null ? 'agent.flow_unassign' : 'agent.flow_assign',
            entityType: 'agent',
            entityId: id,
            details: { name: current.name, from: flowChange.from, to: flowChange.to },
          });
        }
        if (activeChanges) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId,
            action: body.active === true ? 'agent.activate' : 'agent.deactivate',
            entityType: 'agent',
            entityId: id,
            details: { name: current.name },
          });
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un agente con ese nombre');
      }
      throw error;
    }
    const agent = await loadAgentInfo(db, projectId, id);
    if (!agent) throw new HttpError(404, 'not_found', 'El agente no existe');
    // Activar, desactivar o cambiar tokens abre o cierra su listener. No se espera a Slack.
    void slack?.sync();
    return { agent };
  });

  // Estado de la conexión del agente con Slack. Nunca lleva tokens.
  app.get(`${P}/agents/:id/slack`, { config: { access: 'lector' } }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    if (!(await loadAgentInfo(db, requireProject(request).id, id)))
      throw new HttpError(404, 'not_found', 'El agente no existe');
    const status: SlackConnection = slack
      ? await slack.status(id)
      : {
          state: 'not_configured',
          error: null,
          team: null,
          botUserId: null,
          botName: null,
          since: null,
        };
    return { slack: status };
  });
}
