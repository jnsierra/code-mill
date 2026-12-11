import {
  GLOBAL_SECTIONS,
  PROJECT_SECTIONS,
  projectPanelPath,
  projectSectionsForRole,
  type PanelSection,
  type UserProject,
} from '@code-mill/core';

/*
 * Las direcciones del panel, sin React: qué proyecto es el actual, a dónde lleva la raíz, a dónde
 * se va al cambiar de proyecto y a qué equivalen las direcciones de antes de multi-proyecto.
 * Las pantallas de un proyecto viven en `/p/<proyecto>/<sección>`; las globales, en `/<sección>`.
 */

/** Dónde se recuerda, en este navegador, el último proyecto que la persona abrió. */
export const PROJECT_STORAGE_KEY = 'code-mill-project';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(text: string | undefined): text is string {
  return text !== undefined && UUID.test(text);
}

/** El último proyecto abierto en este navegador, si se guardó alguno. */
export function readRememberedProject(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(PROJECT_STORAGE_KEY);
  } catch {
    return null; // un navegador sin almacenamiento: vale el primero de la lista
  }
}

export function rememberProject(projectId: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PROJECT_STORAGE_KEY, projectId);
  } catch {
    // sin almacenamiento no se recuerda; el panel funciona igual
  }
}

/** El proyecto que nombra una dirección `/p/<proyecto>/…`; `undefined` si no es de un proyecto. */
export function projectIdOfPath(pathname: string): string | undefined {
  const [, prefix, projectId] = pathname.split('/');
  return prefix === 'p' && projectId !== undefined && projectId !== '' ? projectId : undefined;
}

/**
 * El proyecto por defecto: el recordado si la persona lo sigue teniendo; si no, su primer proyecto
 * activo; si no, el primero. `null`: no tiene ninguno.
 */
export function defaultProject(
  projects: readonly UserProject[],
  remembered: string | null,
): UserProject | null {
  return (
    projects.find((project) => project.id === remembered) ??
    projects.find((project) => project.active) ??
    projects[0] ??
    null
  );
}

/**
 * El proyecto actual: el de la dirección si la persona lo tiene; si no (dirección global, o un
 * proyecto que no existe o al que no tiene acceso), el proyecto por defecto.
 */
export function resolveProject(
  projects: readonly UserProject[],
  urlProjectId: string | undefined,
  remembered: string | null,
): UserProject | null {
  return (
    projects.find((project) => project.id === urlProjectId) ?? defaultProject(projects, remembered)
  );
}

export function projectSectionPath(projectId: string, section: string): string {
  return `${projectPanelPath(projectId)}/${section}`;
}

/**
 * A dónde lleva la raíz del panel: la primera pantalla del proyecto actual; sin proyecto, la
 * primera global si la persona es superadmin. `null`: no tiene nada que abrir.
 */
export function homePath(project: UserProject | null, isSuperadmin: boolean): string | null {
  const first = project === null ? undefined : projectSectionsForRole(project.role)[0];
  if (project !== null && first !== undefined) return projectSectionPath(project.id, first.path);
  return isSuperadmin ? `/${GLOBAL_SECTIONS[0].path}` : null;
}

export interface PathSection {
  scope: 'project' | 'global';
  section: PanelSection;
  /** Raíz de la pantalla: `/p/<proyecto>/<sección>` o `/<sección>`. */
  base: string;
  /** Lo que sigue a la sección (el id de un agente, `nueva`…). */
  rest: string[];
}

/** En qué pantalla está una dirección; `null` si no es de ninguna. */
export function sectionOfPath(pathname: string): PathSection | null {
  const parts = pathname.split('/').filter((part) => part !== '');
  if (parts[0] === 'p') {
    const [, projectId, path, ...rest] = parts;
    const section = PROJECT_SECTIONS.find((candidate) => candidate.path === path);
    if (projectId === undefined || section === undefined) return null;
    return { scope: 'project', section, base: projectSectionPath(projectId, section.path), rest };
  }
  const [path, ...rest] = parts;
  const section = GLOBAL_SECTIONS.find((candidate) => candidate.path === path);
  return section === undefined
    ? null
    : { scope: 'global', section, base: `/${section.path}`, rest };
}

/**
 * A dónde se va al elegir otro proyecto en el selector: a la misma pantalla en ese proyecto, pero
 * a su listado (el agente o la ejecución que se estaba viendo son del proyecto anterior). Si la
 * persona no ve esa pantalla en el proyecto nuevo, o estaba en una global, a la primera del
 * proyecto.
 */
export function switchProjectPath(pathname: string, target: UserProject): string {
  const visible = projectSectionsForRole(target.role);
  const current = sectionOfPath(pathname);
  const same =
    current?.scope === 'project'
      ? visible.find((section) => section.path === current.section.path)
      : undefined;
  const section = same ?? visible[0] ?? PROJECT_SECTIONS[0];
  return projectSectionPath(target.id, section.path);
}

/** Secciones que antes de multi-proyecto vivían en `/<sección>` y ahora son de un proyecto. */
const LEGACY_PROJECT_PATHS = ['tablero', 'ejecuciones', 'agentes', 'flujos', 'skills', 'secretos'];

/**
 * La dirección nueva de una dirección de antes de multi-proyecto (`/agentes/<id>`,
 * `/ejecuciones/nueva`…): la misma, dentro del proyecto actual. `/proyectos` es ahora una pantalla
 * global de superadmin; lo que tenía para los demás (canales y usuarios de Slack) está en los
 * ajustes del proyecto, y ahí lleva. `null`: la dirección no es una de las viejas, o no hay
 * proyecto al que llevarla.
 *
 * Las de una ejecución o de una corrida concretas no pasan por aquí: llegan en enlaces de Slack y
 * pueden ser de otro proyecto; ver `legacyRunTarget` y `findProjectOf`.
 */
export function legacyRedirect(
  location: { pathname: string; search?: string },
  project: UserProject | null,
  isSuperadmin: boolean,
): string | null {
  const [first, ...rest] = location.pathname.split('/').filter((part) => part !== '');
  const search = location.search ?? '';
  if (first === 'proyectos') {
    // La ficha de un proyecto, que era de esta pantalla, es ahora los ajustes de ese proyecto.
    if (isUuid(rest[0])) return `${projectSectionPath(rest[0], 'ajustes')}${search}`;
    if (isSuperadmin || project === null) return null;
    return `${projectSectionPath(project.id, 'ajustes')}${search === '' ? '?tab=canales' : search}`;
  }
  if (first === undefined || !LEGACY_PROJECT_PATHS.includes(first) || project === null) return null;
  return `${projectPanelPath(project.id)}/${[first, ...rest].join('/')}${search}`;
}

export interface LegacyRunTarget {
  /** El recurso de la API donde se busca. */
  resource: 'runs' | 'flow-runs';
  id: string;
  /** La dirección dentro del proyecto donde aparezca. */
  path: string;
}

/**
 * Si la dirección es la vieja de una ejecución (`/ejecuciones/<id>`) o de una corrida de flujo
 * (`/ejecuciones/flujos/<id>`), qué hay que buscar. Son las que el servidor publica en Slack.
 */
export function legacyRunTarget(pathname: string): LegacyRunTarget | null {
  const [first, second, third, ...more] = pathname.split('/').filter((part) => part !== '');
  if (first !== 'ejecuciones' || more.length > 0) return null;
  if (isUuid(second) && third === undefined) {
    return { resource: 'runs', id: second, path: `ejecuciones/${second}` };
  }
  if (second === 'flujos' && isUuid(third)) {
    return { resource: 'flow-runs', id: third, path: `ejecuciones/flujos/${third}` };
  }
  return null;
}

/**
 * En cuál de los proyectos de la persona existe eso: pregunta a cada uno, empezando por
 * `projectIds[0]`, y devuelve el primero que responde. Un proyecto que no lo tiene responde 404, y
 * es lo esperado; `exists` dice `true` o `false` y lanza ante cualquier otro fallo.
 */
export async function findProjectOf(
  projectIds: readonly string[],
  exists: (projectId: string) => Promise<boolean>,
): Promise<string | null> {
  for (const projectId of projectIds) {
    if (await exists(projectId)) return projectId;
  }
  return null;
}
