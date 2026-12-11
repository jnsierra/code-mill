import {
  CLONE_LIMITS,
  CLONE_STATUSES,
  type CloneIfExists,
  type CloneItem,
  type CloneKind,
  type CloneProjectRequest,
  type CloneStatus,
  type UserProject,
} from '@code-mill/core';

/*
 * Lo que hace el formulario de "Traer de otro proyecto", sin React: qué proyectos se ofrecen como
 * origen, qué hay elegido, el cuerpo de la petición y el resumen del resultado.
 */

/** Lo elegido en el origen, por clase. Son ids del proyecto de origen. */
export type CloneSelection = Record<CloneKind, readonly string[]>;

export const EMPTY_SELECTION: CloneSelection = { skill: [], agent: [], flow: [] };

/**
 * De dónde se puede copiar: los demás proyectos de la persona. Con cualquier rol: para clonar
 * basta leer el origen (el servidor lo vuelve a comprobar). Un proyecto inactivo también sirve.
 */
export function cloneSources(
  projects: readonly UserProject[],
  currentProjectId: string,
): UserProject[] {
  return projects.filter((project) => project.id !== currentProjectId);
}

export function toggleSelected(
  selection: CloneSelection,
  kind: CloneKind,
  id: string,
): CloneSelection {
  const current = selection[kind];
  return {
    ...selection,
    [kind]: current.includes(id) ? current.filter((one) => one !== id) : [...current, id],
  };
}

/** Marca o desmarca de una vez todo lo de una clase. */
export function selectAll(
  selection: CloneSelection,
  kind: CloneKind,
  ids: readonly string[],
): CloneSelection {
  const all = ids.length > 0 && ids.every((id) => selection[kind].includes(id));
  return { ...selection, [kind]: all ? [] : [...ids] };
}

export function selectionCount(selection: CloneSelection): number {
  return selection.skill.length + selection.agent.length + selection.flow.length;
}

/** Por qué no se puede enviar todavía, o `null` si se puede. */
export function selectionProblem(selection: CloneSelection): string | null {
  if (selectionCount(selection) === 0) return 'Elige al menos una skill, un agente o un flujo.';
  const over = (['skill', 'agent', 'flow'] as const).some(
    (kind) => selection[kind].length > CLONE_LIMITS.maxPerKind,
  );
  return over ? `Como mucho ${CLONE_LIMITS.maxPerKind} de cada clase por vez.` : null;
}

export function cloneRequest(
  sourceProjectId: string,
  selection: CloneSelection,
  ifExists: CloneIfExists,
): CloneProjectRequest {
  return {
    sourceProjectId,
    skills: [...selection.skill],
    agents: [...selection.agent],
    flows: [...selection.flow],
    ifExists,
  };
}

/** Cuántos elementos quedaron en cada estado, en el orden de `CLONE_STATUSES` y sin los ceros. */
export function cloneSummary(
  items: readonly CloneItem[],
): { status: CloneStatus; count: number }[] {
  return CLONE_STATUSES.map((status) => ({
    status,
    count: items.filter((item) => item.status === status).length,
  })).filter((entry) => entry.count > 0);
}

export const CLONE_KIND_LABELS: Record<CloneKind, string> = {
  skill: 'Skill',
  agent: 'Agente',
  flow: 'Flujo',
};

/** Clase visual de cada estado: una de las de `.badge`, que ya llevan color y texto. */
export const CLONE_STATUS_BADGE: Record<CloneStatus, string> = {
  created: 'ok',
  new_version: 'ok',
  conflict: 'wait',
  unchanged: 'off',
  failed: 'bad',
};
