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

export interface PanelSection {
  /** Identificador estable; también es la ruta bajo `/`. */
  path: string;
  label: string;
  /** Rol mínimo para ver la pantalla. La API aplica el suyo aparte; esto solo decide qué se muestra. */
  minRole: UserRole;
  /** Pantalla global: solo la ve un superadmin, sea cual sea su rol en el proyecto. */
  superadmin?: boolean;
}

/** Pantallas del panel, en el orden de la navegación. */
export const PANEL_SECTIONS = [
  { path: 'tablero', label: 'Tablero', minRole: 'lector' },
  { path: 'ejecuciones', label: 'Ejecuciones', minRole: 'lector' },
  { path: 'agentes', label: 'Agentes', minRole: 'lector' },
  { path: 'flujos', label: 'Flujos', minRole: 'lector' },
  { path: 'skills', label: 'Skills', minRole: 'lector' },
  { path: 'proyectos', label: 'Proyectos', minRole: 'lector' },
  { path: 'runners', label: 'Runners', minRole: 'lector' },
  { path: 'secretos', label: 'Secretos', minRole: 'admin' },
  { path: 'usuarios', label: 'Usuarios', minRole: 'admin', superadmin: true },
  { path: 'ajustes', label: 'Ajustes', minRole: 'admin', superadmin: true },
] as const satisfies readonly PanelSection[];

export type PanelSectionPath = (typeof PANEL_SECTIONS)[number]['path'];

/** `true` si alguien con ese rol en el proyecto (y siendo o no superadmin) ve la pantalla. */
export function canSeeSection(
  section: PanelSection,
  role: UserRole,
  isSuperadmin: boolean,
): boolean {
  if (section.superadmin === true) return isSuperadmin;
  return isSuperadmin || roleAtLeast(role, section.minRole);
}

/** Pantallas que ve alguien con ese rol en el proyecto. Un superadmin las ve todas. */
export function sectionsForRole(role: UserRole, isSuperadmin = false): PanelSection[] {
  return PANEL_SECTIONS.filter((section) => canSeeSection(section, role, isSuperadmin));
}
