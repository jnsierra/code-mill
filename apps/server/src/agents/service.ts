import {
  agentParametersSchema,
  externalApiSkillProblems,
  externalApisSchema,
  mcpEngineProblem,
  mcpServersSchema,
  type AgentInfo,
  type AgentVersionContent,
  type AgentParameter,
  type AgentVersionInput,
  type ExternalApi,
  type McpServer,
  compareText,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { agentVersionInputSchema } from '@code-mill/core';
import { recordAudit } from '../audit.js';
import { HttpError, NoChangesError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import type { DbOrTx } from '../skills/service.js';

const {
  agentVersionSkills,
  agentVersions,
  agents,
  flows,
  projectRepos,
  secrets,
  skillFiles,
  skillVersions,
  skills,
  users,
} = schema;

export type AgentVersionRow = typeof agentVersions.$inferSelect;
/** Entrada ya validada (con los valores por defecto aplicados). */
export type AgentVersionData = z.output<typeof agentVersionInputSchema>;

const botSecret = alias(secrets, 'bot_secret');
const appSecret = alias(secrets, 'app_secret');

/**
 * Identidad de un agente del proyecto con sus secretos de Slack como referencia (id y nombre).
 * `null` si no existe o es de otro proyecto.
 */
export async function loadAgentInfo(
  db: DbOrTx,
  projectId: string,
  agentId: string,
): Promise<AgentInfo | null> {
  const [row] = await db
    .select({
      agent: agents,
      botName: botSecret.name,
      appName: appSecret.name,
      flowName: flows.name,
      flowActive: flows.active,
      repo: projectRepos,
    })
    .from(agents)
    .leftJoin(botSecret, eq(botSecret.id, agents.slackBotTokenSecretId))
    .leftJoin(appSecret, eq(appSecret.id, agents.slackAppTokenSecretId))
    .leftJoin(flows, eq(flows.id, agents.flowId))
    .leftJoin(projectRepos, eq(projectRepos.id, agents.repoId))
    .where(inProject(agents, projectId, eq(agents.id, agentId)));
  if (!row) return null;
  const { agent } = row;
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    active: agent.active,
    slackBotTokenSecret:
      agent.slackBotTokenSecretId !== null && row.botName !== null
        ? { id: agent.slackBotTokenSecretId, name: row.botName }
        : null,
    slackAppTokenSecret:
      agent.slackAppTokenSecretId !== null && row.appName !== null
        ? { id: agent.slackAppTokenSecretId, name: row.appName }
        : null,
    flow:
      agent.flowId !== null && row.flowName !== null && row.flowActive !== null
        ? { id: agent.flowId, name: row.flowName, active: row.flowActive }
        : null,
    repo:
      row.repo === null
        ? null
        : { id: row.repo.id, name: row.repo.name, kind: row.repo.kind, active: row.repo.active },
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
  };
}

/** Falla con 404 si el agente no existe en el proyecto. Las versiones se leen después de esto. */
export async function requireAgentInProject(
  db: DbOrTx,
  projectId: string,
  agentId: string,
): Promise<typeof agents.$inferSelect> {
  const [row] = await db
    .select()
    .from(agents)
    .where(inProject(agents, projectId, eq(agents.id, agentId)));
  if (!row) throw new HttpError(404, 'not_found', 'El agente no existe');
  return row;
}

export async function latestAgentVersion(
  db: DbOrTx,
  agentId: string,
): Promise<AgentVersionRow | undefined> {
  const [row] = await db
    .select()
    .from(agentVersions)
    .where(eq(agentVersions.agentId, agentId))
    .orderBy(desc(agentVersions.version))
    .limit(1);
  return row;
}

export async function findAgentVersion(
  db: DbOrTx,
  agentId: string,
  version: number,
): Promise<AgentVersionRow> {
  const [row] = await db
    .select()
    .from(agentVersions)
    .where(and(eq(agentVersions.agentId, agentId), eq(agentVersions.version, version)));
  if (!row) throw new HttpError(404, 'not_found', `El agente no tiene la versión ${version}`);
  return row;
}

export async function describeAgentVersion(
  db: DbOrTx,
  row: AgentVersionRow,
): Promise<AgentVersionContent> {
  const assigned = await db
    .select({
      skillId: skills.id,
      skillName: skills.name,
      pinnedVersion: skillVersions.version,
    })
    .from(agentVersionSkills)
    .innerJoin(skills, eq(skills.id, agentVersionSkills.skillId))
    .leftJoin(skillVersions, eq(skillVersions.id, agentVersionSkills.skillVersionId))
    .where(eq(agentVersionSkills.agentVersionId, row.id))
    .orderBy(asc(skills.name));
  const [author] =
    row.createdByUserId === null
      ? []
      : await db
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, row.createdByUserId));
  return {
    id: row.id,
    version: row.version,
    createdAt: row.createdAt,
    createdByEmail: author?.email ?? null,
    engine: row.engine,
    model: row.model,
    rolePrompt: row.rolePrompt,
    maxDurationSeconds: row.maxDurationSeconds,
    maxTurns: row.maxTurns,
    disallowedTools: row.disallowedTools,
    // Una versión guardada antes de existir `kind` no lo trae: el esquema lo completa.
    mcpServers: mcpServersSchema.parse(row.mcpServers),
    externalApis: externalApisSchema.parse(row.externalApis),
    parameters: agentParametersSchema.parse(row.parameters),
    skills: assigned,
  };
}

/** Lo que distingue una versión de otra, en una forma comparable. */
function fingerprint(
  data: Pick<
    AgentVersionInput,
    'engine' | 'model' | 'rolePrompt' | 'maxDurationSeconds' | 'maxTurns'
  > & {
    disallowedTools: string[];
    mcpServers: McpServer[];
    externalApis: ExternalApi[];
    parameters: AgentParameter[];
    skills: { skillId: string; version: number | null }[];
  },
): string {
  return JSON.stringify([
    data.engine,
    data.model,
    data.rolePrompt,
    data.maxDurationSeconds,
    data.maxTurns,
    [...data.disallowedTools].sort(compareText),
    // Postgres reordena las claves de un `jsonb`: se vuelven a pasar por el esquema, que fija el
    // orden de las claves y de las listas, para que lo guardado y lo recibido se comparen igual.
    mcpServersSchema.parse(data.mcpServers),
    externalApisSchema.parse(data.externalApis),
    agentParametersSchema.parse(data.parameters),
    data.skills
      .map((skill) => [skill.skillId, skill.version])
      .sort(([a = ''], [b = '']) => String(a).localeCompare(String(b))),
  ]);
}

export function sameAgentVersion(current: AgentVersionContent, next: AgentVersionData): boolean {
  return (
    fingerprint({
      ...current,
      skills: current.skills.map((skill) => ({
        skillId: skill.skillId,
        version: skill.pinnedVersion,
      })),
    }) === fingerprint(next)
  );
}

/**
 * Falla con 400 si alguno de los secretos referenciados no existe **en el proyecto del agente**.
 * Es lo único que impide que el valor de un secreto de otro proyecto llegue al sandbox: al
 * reclamar, el secreto se resuelve solo por su id.
 */
async function assertSecretsExist(
  tx: DbOrTx,
  projectId: string,
  ids: readonly string[],
): Promise<void> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return;
  const found = await tx
    .select({ id: secrets.id })
    .from(secrets)
    .where(inProject(secrets, projectId, inArray(secrets.id, wanted)));
  if (found.length !== wanted.length) {
    throw new HttpError(
      400,
      'invalid_request',
      'Uno de los secretos de los encabezados MCP o de las APIs externas no existe',
    );
  }
}

/**
 * Agentes del proyecto que usan cada secreto en los encabezados de un servidor MCP o en una API externa de su
 * versión vigente. Una versión vieja que lo conserve no lo retiene: si una ejecución de esa
 * versión llega a reclamarse sin el secreto, falla con un mensaje claro.
 */
export async function versionSecretUsage(
  db: DbOrTx,
  projectId: string,
): Promise<{ secretId: string; agentId: string; agentName: string }[]> {
  const rows = await db
    .select({
      agentId: agents.id,
      agentName: agents.name,
      mcpServers: agentVersions.mcpServers,
      externalApis: agentVersions.externalApis,
    })
    .from(agentVersions)
    .innerJoin(agents, eq(agents.id, agentVersions.agentId))
    .where(
      sql`${agents.projectId} = ${projectId}
        and (jsonb_array_length(${agentVersions.mcpServers}) > 0
          or jsonb_array_length(${agentVersions.externalApis}) > 0)
        and "agent_versions"."version" = (
          select max(v.version) from agent_versions v where v.agent_id = "agent_versions"."agent_id")`,
    );
  const seen = new Set<string>();
  const usage: { secretId: string; agentId: string; agentName: string }[] = [];
  for (const row of rows) {
    const secretIds = [
      ...row.mcpServers.flatMap((server) => server.headers.map((header) => header.secretId)),
      ...row.externalApis.map((api) => api.secretId),
    ];
    for (const secretId of secretIds) {
      const key = `${secretId}:${row.agentId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      usage.push({ secretId, agentId: row.agentId, agentName: row.agentName });
    }
  }
  return usage;
}

/** Inserta una versión de agente con sus skills. El número lo decide quien llama, con el agente bloqueado. */
export async function insertAgentVersion(
  tx: DbOrTx,
  projectId: string,
  agentId: string,
  version: number,
  data: AgentVersionData,
  userId: string | null,
): Promise<void> {
  const engineProblem = mcpEngineProblem(data.engine, data.mcpServers);
  if (engineProblem !== null) throw new HttpError(400, 'invalid_request', engineProblem);
  await assertSecretsExist(tx, projectId, [
    ...data.mcpServers.flatMap((server) => server.headers.map((header) => header.secretId)),
    ...data.externalApis.map((api) => api.secretId),
  ]);
  const withoutSkill = externalApiSkillProblems(
    data.externalApis,
    data.skills.map((skill) => skill.skillId),
  );
  if (withoutSkill.length > 0) {
    throw new HttpError(
      400,
      'invalid_request',
      `La skill que usa la API ${withoutSkill.join(', ')} no está asignada en esta versión`,
    );
  }

  const seen = new Set<string>();
  const assignments: { skillId: string; skillVersionId: string | null }[] = [];
  for (const skill of data.skills) {
    if (seen.has(skill.skillId)) {
      throw new HttpError(400, 'invalid_request', 'Una skill está asignada dos veces');
    }
    seen.add(skill.skillId);
    const [exists] = await tx
      .select({ name: skills.name })
      .from(skills)
      .where(inProject(skills, projectId, eq(skills.id, skill.skillId)));
    if (!exists)
      throw new HttpError(400, 'invalid_request', 'Una de las skills asignadas no existe');
    if (skill.version === null) {
      assignments.push({ skillId: skill.skillId, skillVersionId: null });
      continue;
    }
    const [pinned] = await tx
      .select({ id: skillVersions.id })
      .from(skillVersions)
      .where(
        and(eq(skillVersions.skillId, skill.skillId), eq(skillVersions.version, skill.version)),
      );
    if (!pinned) {
      throw new HttpError(
        400,
        'invalid_request',
        `La skill "${exists.name}" no tiene la versión ${skill.version}`,
      );
    }
    assignments.push({ skillId: skill.skillId, skillVersionId: pinned.id });
  }

  const [row] = await tx
    .insert(agentVersions)
    .values({
      agentId,
      version,
      engine: data.engine,
      model: data.model,
      rolePrompt: data.rolePrompt,
      maxDurationSeconds: data.maxDurationSeconds,
      maxTurns: data.maxTurns,
      disallowedTools: data.disallowedTools,
      mcpServers: data.mcpServers,
      externalApis: data.externalApis,
      parameters: data.parameters,
      createdByUserId: userId,
    })
    .returning({ id: agentVersions.id });
  if (!row) throw new Error('no se pudo crear la versión del agente');
  if (assignments.length > 0) {
    await tx
      .insert(agentVersionSkills)
      .values(assignments.map((assignment) => ({ agentVersionId: row.id, ...assignment })));
  }
}

/**
 * Crea un agente con su versión 1 y deja la auditoría. Es el único camino por el que nace un
 * agente: lo usan la ruta de crear, el alta de un proyecto (`bootstrapProject`) y el clonado
 * entre proyectos. Las versiones siguientes nacen en `addAgentVersion`; las dos pasan por
 * `insertAgentVersion`. Un nombre repetido en el proyecto sale como violación de unicidad: la
 * atrapa quien llama.
 */
export async function createAgent(
  tx: DbOrTx,
  projectId: string,
  identity: { name: string; description: string },
  data: AgentVersionData,
  actorUserId: string | null,
  details: Record<string, unknown> = {},
): Promise<{ agentId: string; version: number }> {
  const [agent] = await tx
    .insert(agents)
    .values({ projectId, name: identity.name, description: identity.description })
    .returning();
  if (!agent) throw new Error('no se pudo crear el agente');
  await insertAgentVersion(tx, projectId, agent.id, 1, data, actorUserId);
  await recordAudit(tx, {
    actorUserId,
    projectId,
    action: 'agent.create',
    entityType: 'agent',
    entityId: agent.id,
    details: {
      name: identity.name,
      version: 1,
      engine: data.engine,
      model: data.model,
      skills: data.skills.length,
      disallowedTools: data.disallowedTools,
      // Solo nombres: nunca URL con datos ni referencias a secretos.
      mcpServers: data.mcpServers.map((server) => server.name),
      externalApis: data.externalApis.map((api) => api.name),
      parameters: data.parameters.map((parameter) => parameter.name),
      ...details,
    },
  });
  return { agentId: agent.id, version: 1 };
}

export interface ResolvedSkill {
  skillId: string;
  name: string;
  description: string;
  /** Versión concreta que se usaría: la fijada, o la última si no hay fijada. */
  skillVersionId: string;
  version: number;
  pinned: boolean;
  skillMd: string;
}

/**
 * Skills de una versión de agente resueltas a versiones concretas. Es lo que usa la vista previa
 * y lo que debe usar la creación de una ejecución para llenar `run_skills`.
 *
 * Solo valen las skills del proyecto del agente: la consulta las une por proyecto, y una
 * asignación que apunte a una skill de otro (la base lo impide con un trigger; esto es la segunda
 * barrera) hace fallar la resolución en vez de copiar al sandbox algo ajeno.
 */
export async function resolveAgentSkills(
  db: DbOrTx,
  agentVersionId: string,
): Promise<ResolvedSkill[]> {
  const rows = await db
    .select({
      skillId: skills.id,
      name: skills.name,
      description: skills.description,
      pinnedId: agentVersionSkills.skillVersionId,
    })
    .from(agentVersionSkills)
    .innerJoin(agentVersions, eq(agentVersions.id, agentVersionSkills.agentVersionId))
    .innerJoin(agents, eq(agents.id, agentVersions.agentId))
    .innerJoin(
      skills,
      and(eq(skills.id, agentVersionSkills.skillId), eq(skills.projectId, agents.projectId)),
    )
    .where(eq(agentVersionSkills.agentVersionId, agentVersionId))
    .orderBy(asc(skills.name));
  const [assigned] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(agentVersionSkills)
    .where(eq(agentVersionSkills.agentVersionId, agentVersionId));
  if ((assigned?.total ?? 0) !== rows.length) {
    throw new HttpError(
      409,
      'conflict',
      'El agente tiene asignada una skill que no es de su proyecto',
    );
  }

  const resolved: ResolvedSkill[] = [];
  for (const row of rows) {
    const [version] = await db
      .select()
      .from(skillVersions)
      .where(
        row.pinnedId === null
          ? eq(skillVersions.skillId, row.skillId)
          : // La versión fijada tiene que ser de esa misma skill.
            and(eq(skillVersions.id, row.pinnedId), eq(skillVersions.skillId, row.skillId)),
      )
      .orderBy(desc(skillVersions.version))
      .limit(1);
    if (!version) throw new Error(`la skill ${row.name} no tiene versiones`);
    resolved.push({
      skillId: row.skillId,
      name: row.name,
      description: row.description,
      skillVersionId: version.id,
      version: version.version,
      pinned: row.pinnedId !== null,
      skillMd: version.skillMd,
    });
  }
  return resolved;
}

export async function skillFilePaths(db: DbOrTx, skillVersionId: string): Promise<string[]> {
  const rows = await db
    .select({ path: skillFiles.path })
    .from(skillFiles)
    .where(eq(skillFiles.skillVersionId, skillVersionId))
    .orderBy(asc(skillFiles.path));
  return rows.map((row) => row.path);
}

/** Bloquea la fila del agente para que dos guardados no calculen el mismo número de versión. */
export async function lockAgent(tx: DbOrTx, projectId: string, agentId: string) {
  const [row] = await tx
    .select()
    .from(agents)
    .where(inProject(agents, projectId, eq(agents.id, agentId)))
    .for('update');
  if (!row) throw new HttpError(404, 'not_found', 'El agente no existe');
  return row;
}

/**
 * Único camino por el que nace una versión de un agente que ya existe: editar, restaurar y el
 * clonado sobre un agente que ya está en el destino. Acepta la conexión o una transacción
 * abierta (abre un punto de guardado). Guardar sin cambios da 409.
 */
export async function addAgentVersion(
  db: Pick<Db, 'transaction'>,
  actorUserId: string,
  projectId: string,
  agentId: string,
  data: AgentVersionData,
  action: 'agent.update' | 'agent.restore',
  details: Record<string, unknown> = {},
): Promise<{ agentId: string; version: number }> {
  return db.transaction(async (tx) => {
    const agent = await lockAgent(tx, projectId, agentId);
    const previous = await latestAgentVersion(tx, agentId);
    if (previous && sameAgentVersion(await describeAgentVersion(tx, previous), data)) {
      throw new NoChangesError();
    }
    const version = (previous?.version ?? 0) + 1;
    await insertAgentVersion(tx, projectId, agentId, version, data, actorUserId);
    await recordAudit(tx, {
      actorUserId,
      projectId,
      action,
      entityType: 'agent',
      entityId: agentId,
      details: {
        name: agent.name,
        version,
        engine: data.engine,
        model: data.model,
        skills: data.skills.length,
        disallowedTools: data.disallowedTools,
        // Solo los nombres de los servidores: nunca URL con datos ni referencias a secretos.
        mcpServers: data.mcpServers.map((server) => server.name),
        // De las APIs y los parámetros, también solo los nombres.
        externalApis: data.externalApis.map((api) => api.name),
        parameters: data.parameters.map((parameter) => parameter.name),
        ...details,
      },
    });
    return { agentId, version };
  });
}
