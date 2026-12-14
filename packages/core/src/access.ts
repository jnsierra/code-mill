import type { UserRole } from './enums.js';

/*
 * Los roles son jerárquicos: admin puede todo lo de operador, y operador todo lo de lector.
 * Una ruta de la API o una pantalla del panel declara el rol mínimo que exige.
 */
const ROLE_RANK: Record<UserRole, number> = { lector: 1, operador: 2, admin: 3 };

/** `true` si `role` alcanza el rol mínimo `required`. */
export function roleAtLeast(role: UserRole, required: UserRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

/**
 * Prefijo de toda ruta de la API con datos de un proyecto. Una ruta bajo él declara el rol
 * mínimo **dentro del proyecto**; fuera de él solo hay rutas globales.
 */
export const PROJECT_API_PREFIX = '/api/p/:projectId';

/** Raíz de la API de un proyecto: `/api/p/<id>`. */
export function projectApiPath(projectId: string): string {
  return `/api/p/${projectId}`;
}

/** Raíz de las pantallas de un proyecto en el panel: `/p/<id>`. */
export function projectPanelPath(projectId: string): string {
  return `/p/${projectId}`;
}

export interface PanelSection {
  /**
   * Identificador estable y último tramo de la ruta: `/p/<proyecto>/<path>` si la pantalla es de
   * un proyecto, `/<path>` si es global. `ajustes` existe en los dos ámbitos.
   */
  path: string;
  label: string;
  /**
   * Rol mínimo **en el proyecto actual** para ver una pantalla de proyecto. La API aplica el suyo
   * aparte; esto solo decide qué se muestra. Una pantalla global no lo tiene: es de superadmin.
   */
  minRole?: UserRole;
}

/** Pantallas con los datos del proyecto elegido en el selector, en el orden de la navegación. */
export const PROJECT_SECTIONS = [
  { path: 'tablero', label: 'Tablero', minRole: 'lector' },
  { path: 'ejecuciones', label: 'Ejecuciones', minRole: 'lector' },
  { path: 'agentes', label: 'Agentes', minRole: 'lector' },
  { path: 'flujos', label: 'Flujos', minRole: 'lector' },
  { path: 'skills', label: 'Skills', minRole: 'lector' },
  { path: 'secretos', label: 'Secretos', minRole: 'admin' },
  { path: 'miembros', label: 'Miembros', minRole: 'admin' },
  { path: 'ajustes', label: 'Ajustes del proyecto', minRole: 'lector' },
] as const satisfies readonly PanelSection[];

/** Pantallas que no son de ningún proyecto. Solo las ve un superadmin. */
export const GLOBAL_SECTIONS = [
  { path: 'proyectos', label: 'Proyectos' },
  { path: 'usuarios', label: 'Usuarios' },
  { path: 'runners', label: 'Runners' },
  { path: 'cuentas-ia', label: 'Cuentas de IA' },
  { path: 'ajustes', label: 'Ajustes globales' },
] as const satisfies readonly PanelSection[];

export type ProjectSectionPath = (typeof PROJECT_SECTIONS)[number]['path'];
export type GlobalSectionPath = (typeof GLOBAL_SECTIONS)[number]['path'];

/**
 * Pantallas de proyecto que ve alguien con ese rol en el proyecto actual. `null`: no hay proyecto
 * (la persona no tiene ninguno), así que no ve ninguna. Un superadmin llega con `admin`.
 */
export function projectSectionsForRole(role: UserRole | null): PanelSection[] {
  if (role === null) return [];
  return PROJECT_SECTIONS.filter((section) => roleAtLeast(role, section.minRole));
}

/** Pantallas globales que ve la persona: todas si es superadmin, ninguna si no. */
export function globalSectionsFor(isSuperadmin: boolean): PanelSection[] {
  return isSuperadmin ? [...GLOBAL_SECTIONS] : [];
}
