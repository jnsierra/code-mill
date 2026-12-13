import {
  agentVersionInputSchema,
  atlassianServerProblems,
  flowDefinitionSchema,
  mcpNetworkProblems,
  type CloneIfExists,
  type CloneItem,
  type CloneProjectResponse,
  type User,
  compareText,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, eq, inArray } from 'drizzle-orm';
import { ZodError } from 'zod';
import { recordAudit } from '../audit.js';
import {
  addAgentVersion,
  createAgent,
  describeAgentVersion,
  latestAgentVersion,
} from '../agents/service.js';
import { latestFlowVersion, saveFlow } from '../flows/definitions.js';
import { HttpError, NoChangesError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import { createSkillSaver } from '../skills/save.js';
import { latestVersion, loadContent } from '../skills/service.js';
import { findProjectRepoByName, loadProjectRepo, workRepoProblem } from './repos.js';
import { inProject } from './scope.js';

const { agents, flows, projects, skills } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface CloneOptions {
  /** De dónde se copia. Quien llama ya comprobó que la persona puede leerlo. */
  sourceProjectId: string;
  /** A dónde se copia. Quien llama ya comprobó que la persona es su `admin`. */
  targetProjectId: string;
  actor: Pick<User, 'id'>;
  skills: readonly string[];
  agents: readonly string[];
  flows: readonly string[];
  ifExists: CloneIfExists;
}

/** Resultado de guardar un elemento en el destino sin tumbar la transacción si no se pudo. */
type Attempt<T> =
  { ok: true; value: T } | { ok: false; status: 'unchanged' | 'failed'; message: string | null };

/**
 * Corre un guardado. Los tres caminos (`saveSkill`, `createAgent`/`addAgentVersion`, `saveFlow`)
 * trabajan dentro de un punto de guardado, así que su fallo deshace solo ese elemento: se
 * informa y el clonado sigue con los demás. Lo que no es un rechazo conocido se relanza y deshace
 * todo.
 */
async function attempt<T>(run: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof NoChangesError) return { ok: false, status: 'unchanged', message: null };
    if (error instanceof HttpError) return { ok: false, status: 'failed', message: error.message };
    if (error instanceof ZodError) {
      return {
        ok: false,
        status: 'failed',
        message: `Lo que hay en el origen no pasa la validación de hoy: ${error.issues[0]?.message ?? 'dato inválido'}`,
      };
    }
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        status: 'failed',
        message: 'Otra persona creó algo con ese nombre a la vez; vuelve a intentarlo',
      };
    }
    throw error;
  }
}

const quoted = (names: readonly string[]): string => names.map((name) => `«${name}»`).join(', ');

function item(
  kind: CloneItem['kind'],
  name: string,
  status: CloneItem['status'],
  rest: Partial<Pick<CloneItem, 'version' | 'message' | 'pending'>> = {},
): CloneItem {
  return {
    kind,
    name,
    status,
    version: rest.version ?? null,
    message: rest.message ?? null,
    // Lo que falta configurar solo tiene sentido si algo quedó guardado.
    pending: status === 'created' || status === 'new_version' ? (rest.pending ?? []) : [],
  };
}

const CONFLICT_MESSAGE =
  'Ya existe con ese nombre en este proyecto y no se tocó. Para agregarle una versión con lo del origen, elige "crear versión nueva"';

/**
 * Copia skills, agentes y flujos elegidos de un proyecto a otro. Reglas, todas con su prueba en
 * `clone.test.ts`:
 *
 * - **Por los caminos de siempre.** Cada cosa nace por `saveSkill`, `createAgent` /
 *   `addAgentVersion` o `saveFlow`, con sus validaciones y su auditoría en el destino
 *   (`details.source = 'clone'`). Aquí no se inserta ninguna versión.
 * - **Solo la versión vigente.** No se copia el historial: en el destino nace la versión 1, o una
 *   versión más si el elemento ya existía y se pidió.
 * - **Orden fijo**: skills, agentes, flujos. Un agente necesita sus skills en el destino y un
 *   flujo, sus agentes.
 * - **Referencias por nombre.** Las skills de un agente, la skill de una API externa y los
 *   agentes que cita un flujo se buscan por nombre en el destino. Si falta alguno, ese elemento
 *   falla con un mensaje que lo nombra: no se copia nada que no se haya elegido.
 * - **Nombre repetido.** Lo que ya existe en el destino no se toca (`conflict`), salvo
 *   `ifExists: 'new-version'`, que le agrega una versión; si ya era igual, `unchanged`.
 * - **Nunca un secreto.** Ni valores ni referencias: los tokens de Slack del agente no se copian,
 *   un servidor MCP pierde sus encabezados (o se omite entero si su tipo exige uno, como
 *   Atlassian) y una API externa se omite, porque no se puede guardar sin secreto. Todo sale en
 *   `pending`, sin el nombre del secreto del origen. La única referencia que sobrevive es la que
 *   el agente del destino **ya tenía** para lo mismo: un servidor con ese nombre, esa URL y ese
 *   encabezado, o una API con ese nombre, ese host y ese encabezado. Es un secreto del destino
 *   que sigue yendo a donde el destino lo mandaba; si el origen apunta a otro sitio, se quita.
 * - **Versiones fijadas.** Una skill fijada en una versión queda en "la última": los números de
 *   versión del destino no son los del origen.
 * - **Lo no versionado** del agente (flujo asignado, estado activo) no se copia; se avisa.
 *
 * Todo ocurre en una transacción con el proyecto destino bloqueado; el fallo de un elemento
 * deshace solo ese elemento.
 */
export async function cloneIntoProject(
  db: Pick<Db, 'transaction'>,
  options: CloneOptions,
): Promise<CloneProjectResponse> {
  const { sourceProjectId, targetProjectId, actor, ifExists } = options;
  const details = { source: 'clone', fromProjectId: sourceProjectId };

  return db.transaction(async (tx) => {
    // El bloqueo ordena dos clonados (o un clonado y el alta de sistema) sobre el mismo destino.
    const [target] = await tx
      .select({ id: projects.id, allowedNetworkHosts: projects.allowedNetworkHosts })
      .from(projects)
      .where(eq(projects.id, targetProjectId))
      .for('update');
    if (!target) throw new Error(`cloneIntoProject: el proyecto ${targetProjectId} no existe`);

    // Lo elegido se busca solo en el origen: un id de otro proyecto es uno que no existe.
    const pick = async <T extends typeof skills | typeof agents | typeof flows>(
      table: T,
      wanted: readonly string[],
      label: string,
    ) => {
      const unique = [...new Set(wanted)];
      if (unique.length === 0) return [];
      const rows = await tx
        .select()
        .from(table as typeof skills)
        .where(inProject(table, sourceProjectId, inArray(table.id, unique)))
        .orderBy(asc(table.name));
      if (rows.length !== unique.length) {
        throw new HttpError(400, 'invalid_request', `${label} no existe en el proyecto de origen`);
      }
      return rows as unknown as T['$inferSelect'][];
    };
    const sourceSkills = await pick(skills, options.skills, 'Una de las skills elegidas');
    const sourceAgents = await pick(agents, options.agents, 'Uno de los agentes elegidos');
    const sourceFlows = await pick(flows, options.flows, 'Uno de los flujos elegidos');

    const items: CloneItem[] = [];
    for (const skill of sourceSkills) items.push(await cloneSkill(tx, skill));
    for (const agent of sourceAgents) {
      items.push(await cloneAgent(tx, agent, target.allowedNetworkHosts));
    }
    for (const flow of sourceFlows) items.push(await cloneFlow(tx, flow));

    const saved = items.filter((one) => one.status === 'created' || one.status === 'new_version');
    if (saved.length > 0) {
      const names = (kind: CloneItem['kind']) =>
        saved.filter((one) => one.kind === kind).map((one) => `${one.name} v${one.version ?? 0}`);
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: targetProjectId,
        action: 'project.clone',
        entityType: 'project',
        entityId: targetProjectId,
        details: {
          fromProjectId: sourceProjectId,
          ifExists,
          skills: names('skill'),
          agents: names('agent'),
          flows: names('flow'),
        },
      });
    }
    return { items };
  });

  async function cloneSkill(tx: Tx, source: typeof skills.$inferSelect): Promise<CloneItem> {
    const [existing] = await tx
      .select({ id: skills.id })
      .from(skills)
      .where(inProject(skills, targetProjectId, eq(skills.name, source.name)));
    if (existing && ifExists === 'skip') {
      return item('skill', source.name, 'conflict', { message: CONFLICT_MESSAGE });
    }
    const version = await latestVersion(tx, source.id);
    if (!version) throw new Error(`la skill ${source.id} no tiene versiones`);
    const content = await loadContent(tx, version.id, version.skillMd);
    const saved = await attempt(() =>
      createSkillSaver(tx)(actor, () => content, {
        projectId: targetProjectId,
        ...(existing ? { skillId: existing.id } : {}),
        ifNameExists: 'reject',
        action: existing ? 'skill.update' : 'skill.create',
        details,
      }),
    );
    if (!saved.ok) return item('skill', source.name, saved.status, { message: saved.message });
    return item('skill', source.name, existing ? 'new_version' : 'created', {
      version: saved.value.version,
    });
  }

  async function cloneAgent(
    tx: Tx,
    source: typeof agents.$inferSelect,
    allowedNetworkHosts: readonly string[],
  ): Promise<CloneItem> {
    const [existing] = await tx
      .select()
      .from(agents)
      .where(inProject(agents, targetProjectId, eq(agents.name, source.name)));
    if (existing && ifExists === 'skip') {
      return item('agent', source.name, 'conflict', { message: CONFLICT_MESSAGE });
    }
    const sourceRow = await latestAgentVersion(tx, source.id);
    if (!sourceRow) throw new Error(`el agente ${source.id} no tiene versiones`);
    const pending: string[] = [];

    const prepared = await attempt(async () => {
      const content = await describeAgentVersion(tx, sourceRow);
      // Lo que el agente del destino ya tiene configurado: sus referencias son a secretos suyos.
      const currentRow = existing ? await latestAgentVersion(tx, existing.id) : undefined;
      const current = currentRow ? await describeAgentVersion(tx, currentRow) : null;

      // Skills: por nombre, en el destino, y sin fijar versión.
      const targetSkillId = new Map<string, string>();
      const missing: string[] = [];
      for (const skill of content.skills) {
        const [found] = await tx
          .select({ id: skills.id })
          .from(skills)
          .where(inProject(skills, targetProjectId, eq(skills.name, skill.skillName)));
        if (!found) {
          missing.push(skill.skillName);
          continue;
        }
        targetSkillId.set(skill.skillId, found.id);
        if (skill.pinnedVersion !== null) {
          pending.push(
            `Skill «${skill.skillName}»: en el origen estaba fijada en la versión ${skill.pinnedVersion}; aquí queda en "la última".`,
          );
        }
      }
      if (missing.length > 0) {
        throw new HttpError(
          400,
          'invalid_request',
          `Falta en este proyecto la skill ${quoted(missing)}: clónala también o créala aquí antes`,
        );
      }

      // Una referencia del destino se conserva solo si el secreto sigue yendo al mismo sitio: la
      // misma URL del servidor, o el mismo host y encabezado de la API. Si el origen apunta a otro
      // lado, conservarla mandaría un secreto del destino a un destinatario que eligió otro
      // proyecto: se quita y se avisa, como si el destino no la tuviera.
      const mcpServers = [];
      for (const server of content.mcpServers) {
        const mine = current?.mcpServers.find(
          (candidate) => candidate.name === server.name && candidate.url === server.url,
        );
        const headers = [];
        const lost: string[] = [];
        for (const header of server.headers) {
          const kept = mine?.headers.find(
            (candidate) => candidate.name.toLowerCase() === header.name.toLowerCase(),
          );
          if (kept) {
            headers.push({ name: header.name, secretId: kept.secretId, prefix: header.prefix });
          } else {
            lost.push(header.name);
          }
        }
        const candidate = { ...server, headers };
        if (server.kind === 'atlassian' && atlassianServerProblems(candidate).length > 0) {
          pending.push(
            `Servidor MCP «${server.name}» (Atlassian): no se copió, porque no se puede guardar sin un encabezado Authorization con secreto. Crea el secreto en este proyecto y agrega el servidor en la pestaña MCP (${server.url}).`,
          );
          continue;
        }
        if (lost.length > 0) {
          pending.push(
            `Servidor MCP «${server.name}»: se copió sin el encabezado ${lost.join(', ')}. Crea el secreto en este proyecto y agrégalo en la pestaña MCP.`,
          );
        }
        mcpServers.push(candidate);
      }
      for (const problem of mcpNetworkProblems(mcpServers, allowedNetworkHosts)) {
        pending.push(
          `Red del proyecto: el servidor MCP «${problem.name}» necesita el host ${problem.host} en la red permitida de este proyecto.`,
        );
      }

      const externalApis = [];
      for (const api of content.externalApis) {
        const mine = current?.externalApis.find(
          (candidate) =>
            candidate.name === api.name &&
            candidate.host === api.host &&
            candidate.header.toLowerCase() === api.header.toLowerCase(),
        );
        const skillId = targetSkillId.get(api.skillId);
        if (!mine || skillId === undefined) {
          const skillName =
            content.skills.find((skill) => skill.skillId === api.skillId)?.skillName ?? '';
          pending.push(
            `API externa «${api.name}»: no se copió, porque no se puede guardar sin su secreto. Crea el secreto en este proyecto y agrégala en la pestaña APIs (host ${api.host}, encabezado ${api.header}, variable ${api.env}, skill «${skillName}»).`,
          );
          continue;
        }
        externalApis.push({ ...api, secretId: mine.secretId, skillId });
      }

      return agentVersionInputSchema.parse({
        engine: content.engine,
        model: content.model,
        rolePrompt: content.rolePrompt,
        maxDurationSeconds: content.maxDurationSeconds,
        maxTurns: content.maxTurns,
        disallowedTools: content.disallowedTools,
        mcpServers,
        externalApis,
        parameters: content.parameters,
        skills: [...targetSkillId.values()].map((skillId) => ({ skillId, version: null })),
      });
    });
    if (!prepared.ok) {
      return item('agent', source.name, prepared.status, { message: prepared.message });
    }
    const data = prepared.value;

    const saved = await attempt(() =>
      existing
        ? addAgentVersion(tx, actor.id, targetProjectId, existing.id, data, 'agent.update', details)
        : tx.transaction((savepoint) =>
            createAgent(
              savepoint,
              targetProjectId,
              { name: source.name, description: source.description },
              data,
              actor.id,
              details,
            ),
          ),
    );
    if (!saved.ok) return item('agent', source.name, saved.status, { message: saved.message });

    // Lo no versionado no se copia. Un agente que ya existía conserva lo suyo: no hay nada que avisar.
    if (!existing) {
      if (source.slackBotTokenSecretId !== null || source.slackAppTokenSecretId !== null) {
        pending.push(
          'Slack: no se copiaron sus tokens. Para que atienda menciones, crea su propia app de Slack, guarda sus dos tokens como secretos de este proyecto y elígelos en la pestaña Slack del agente.',
        );
      }
      if (source.flowId !== null) {
        const [flow] = await tx
          .select({ name: flows.name })
          .from(flows)
          .where(inProject(flows, sourceProjectId, eq(flows.id, source.flowId)));
        pending.push(
          `Flujo: en el origen tenía asignado el flujo «${flow?.name ?? ''}». Aquí nace sin flujo: asígnaselo en su ficha.`,
        );
      }
      if (source.repoId !== null && 'agentId' in saved.value) {
        // El repo se reubica por nombre: solo si este proyecto tiene uno igual en el que se
        // pueda trabajar. Si no, el agente nace sobre el repo principal y se avisa.
        const repo = await loadProjectRepo(tx, sourceProjectId, source.repoId);
        const mine =
          repo === null ? null : await findProjectRepoByName(tx, targetProjectId, repo.name);
        if (mine !== null && workRepoProblem(mine) === null) {
          await tx
            .update(agents)
            .set({ repoId: mine.id })
            .where(inProject(agents, targetProjectId, eq(agents.id, saved.value.agentId)));
          // Asignar un repo es un cambio del agente: queda en la auditoría del destino.
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId: targetProjectId,
            action: 'agent.settings',
            entityType: 'agent',
            entityId: saved.value.agentId,
            details: {
              name: source.name,
              changes: { repo: { from: null, to: mine.name } },
              ...details,
            },
          });
        } else {
          pending.push(
            `Repo: en el origen trabajaba sobre el repo «${repo?.name ?? ''}», que aquí no existe como repo de trabajo activo. Nace sobre el repo principal: asígnale su repo en su ficha.`,
          );
        }
      }
      if (!source.active) {
        pending.push('En el origen estaba inactivo; aquí nace activo.');
      }
    }
    return item('agent', source.name, existing ? 'new_version' : 'created', {
      version: saved.value.version,
      pending,
    });
  }

  async function cloneFlow(tx: Tx, source: typeof flows.$inferSelect): Promise<CloneItem> {
    const [existing] = await tx
      .select({ id: flows.id })
      .from(flows)
      .where(inProject(flows, targetProjectId, eq(flows.name, source.name)));
    if (existing && ifExists === 'skip') {
      return item('flow', source.name, 'conflict', { message: CONFLICT_MESSAGE });
    }
    const version = await latestFlowVersion(tx, source.id);
    if (!version) throw new Error(`el flujo ${source.id} no tiene versiones`);

    // Los agentes que cita, por nombre: tienen que estar ya en el destino.
    const parsed = flowDefinitionSchema.safeParse(version.definition);
    if (parsed.success) {
      const cited = [
        ...new Set(
          parsed.data.steps.flatMap((step) =>
            step.type === 'agent' || step.type === 'review' ? [step.config.agent] : [],
          ),
        ),
      ].sort(compareText);
      const known =
        cited.length === 0
          ? []
          : await tx
              .select({ name: agents.name })
              .from(agents)
              .where(inProject(agents, targetProjectId, inArray(agents.name, cited)));
      const missing = cited.filter((name) => !known.some((agent) => agent.name === name));
      if (missing.length > 0) {
        return item('flow', source.name, 'failed', {
          message: `Falta en este proyecto el agente ${quoted(missing)}: clónalo también o créalo aquí antes`,
        });
      }
    }

    const saved = await attempt(() =>
      saveFlow(tx, actor, version.definition, {
        projectId: targetProjectId,
        ...(existing
          ? { flowId: existing.id, action: 'flow.update' as const }
          : {
              create: { name: source.name, description: source.description },
              action: 'flow.create' as const,
            }),
        details,
      }),
    );
    if (!saved.ok) return item('flow', source.name, saved.status, { message: saved.message });
    return item('flow', source.name, existing ? 'new_version' : 'created', {
      version: saved.value.version,
      pending: existing
        ? []
        : ['Para lanzarlo, asígnalo a un agente de este proyecto (en la ficha del agente).'],
    });
  }
}
