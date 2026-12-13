import {
  describeFlowProblem,
  flowDefinitionSchema,
  sameFlowDefinition,
  validateFlowDefinition,
  type FlowDefinition,
  type FlowProblem,
  type FlowSaveResponse,
  type FlowValidation,
  type User,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, desc, eq } from 'drizzle-orm';
import { recordAudit } from '../audit.js';
import { HttpError, NoChangesError } from '../http-error.js';
import { listProjectRepos } from '../projects/repos.js';
import { inProject } from '../projects/scope.js';
import { isUniqueViolation } from '../pg-errors.js';
import type { DbOrTx } from '../skills/service.js';

const { agents, flowVersions, flows, projectRepos } = schema;

export type FlowVersionRow = typeof flowVersions.$inferSelect;

/** Cuántos problemas se nombran en el texto del error; el panel ya los muestra todos antes de guardar. */
const PROBLEMS_IN_MESSAGE = 5;

export async function latestFlowVersion(
  db: DbOrTx,
  flowId: string,
): Promise<FlowVersionRow | undefined> {
  const [row] = await db
    .select()
    .from(flowVersions)
    .where(eq(flowVersions.flowId, flowId))
    .orderBy(desc(flowVersions.version))
    .limit(1);
  return row;
}

export async function findFlowVersion(
  db: DbOrTx,
  flowId: string,
  version: number,
): Promise<FlowVersionRow> {
  const [row] = await db
    .select()
    .from(flowVersions)
    .where(and(eq(flowVersions.flowId, flowId), eq(flowVersions.version, version)));
  if (!row) throw new HttpError(404, 'not_found', `El flujo no tiene la versión ${version}`);
  return row;
}

/**
 * Valida una definición contra los agentes que existen ahora **en su proyecto**: un flujo solo
 * cita agentes del mismo proyecto, y el de otro con el mismo nombre no cuenta.
 */
export async function checkFlowDefinition(
  db: DbOrTx,
  projectId: string,
  definition: unknown,
): Promise<FlowValidation> {
  const known = await db
    .select({ name: agents.name, active: agents.active, repo: projectRepos.name })
    .from(agents)
    .leftJoin(projectRepos, eq(projectRepos.id, agents.repoId))
    .where(inProject(agents, projectId));
  // Y contra los repos del proyecto: un paso cita el suyo por nombre.
  const repos = await listProjectRepos(db, projectId);
  return validateFlowDefinition(definition, { agents: known, repos });
}

/** Los primeros problemas en una línea, nombrando el paso y el campo, y cuántos quedan sin nombrar. */
export function summarizeFlowProblems(problems: FlowProblem[]): string {
  const shown = problems.slice(0, PROBLEMS_IN_MESSAGE).map(describeFlowProblem);
  const rest = problems.length - shown.length;
  return `${shown.join(' ')}${rest > 0 ? ` (y ${rest} más)` : ''}`;
}

function rejection(problems: FlowProblem[]): HttpError {
  const count =
    problems.length === 1
      ? 'La definición tiene 1 problema.'
      : `La definición tiene ${problems.length} problemas.`;
  return new HttpError(400, 'invalid_request', `${count} ${summarizeFlowProblems(problems)}`);
}

export interface SaveFlowOptions {
  /** Proyecto del flujo: ahí se busca y ahí se crea. */
  projectId: string;
  /** Flujo al que se le agrega la versión. Sin él, se crea uno con `create`. */
  flowId?: string;
  create?: { name: string; description: string };
  action: 'flow.create' | 'flow.update' | 'flow.restore';
  details?: Record<string, unknown>;
}

/**
 * Único camino por el que nace una versión de un flujo: crear, editar, restaurar y el clonado
 * entre proyectos pasan por aquí. Valida la definición, rechaza un guardado sin cambios y deja la
 * auditoría. Acepta la conexión o una transacción abierta (abre un punto de guardado).
 */
export async function saveFlow(
  db: Pick<Db, 'transaction'>,
  actor: Pick<User, 'id'>,
  definition: unknown,
  options: SaveFlowOptions,
): Promise<FlowSaveResponse> {
  try {
    return await db.transaction(async (tx) => {
      let flow: typeof flows.$inferSelect | undefined;
      if (options.flowId !== undefined) {
        // El bloqueo evita que dos guardados calculen el mismo número de versión.
        [flow] = await tx
          .select()
          .from(flows)
          .where(inProject(flows, options.projectId, eq(flows.id, options.flowId)))
          .for('update');
        if (!flow) throw new HttpError(404, 'not_found', 'El flujo no existe');
      }

      const checked = await checkFlowDefinition(tx, options.projectId, definition);
      if (checked.definition === null || checked.problems.length > 0) {
        throw rejection(checked.problems);
      }
      const next: FlowDefinition = checked.definition;

      const previous = flow ? await latestFlowVersion(tx, flow.id) : undefined;
      if (previous) {
        // Se compara con la vigente leída con el esquema de hoy, por si ganó valores por defecto.
        const current = flowDefinitionSchema.safeParse(previous.definition);
        if (sameFlowDefinition(current.success ? current.data : previous.definition, next)) {
          throw new NoChangesError();
        }
      }

      if (flow === undefined) {
        if (options.create === undefined) throw new Error('saveFlow: falta el flujo o sus datos');
        [flow] = await tx
          .insert(flows)
          .values({ ...options.create, projectId: options.projectId })
          .returning();
        if (!flow) throw new Error('no se pudo crear el flujo');
      }

      const version = (previous?.version ?? 0) + 1;
      await tx
        .insert(flowVersions)
        .values({ flowId: flow.id, version, definition: next, createdByUserId: actor.id });
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: options.projectId,
        action: options.action,
        entityType: 'flow',
        entityId: flow.id,
        details: {
          name: flow.name,
          version,
          steps: next.steps.map((step) => `${step.key}:${step.type}`),
          ...options.details,
        },
      });
      return { flow, version };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HttpError(
        409,
        'conflict',
        options.flowId === undefined
          ? 'Ya existe un flujo con ese nombre'
          : 'Otra persona guardó este flujo a la vez; recarga',
      );
    }
    throw error;
  }
}
