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

export interface PanelSection {
  /** Identificador estable; también es la ruta bajo `/`. */
  path: string;
  label: string;
  /** Rol mínimo para ver la pantalla. La API aplica el suyo aparte; esto solo decide qué se muestra. */
  minRole: UserRole;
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
  { path: 'usuarios', label: 'Usuarios', minRole: 'admin' },
  { path: 'ajustes', label: 'Ajustes', minRole: 'admin' },
] as const satisfies readonly PanelSection[];

export type PanelSectionPath = (typeof PANEL_SECTIONS)[number]['path'];

/** Pantallas que un rol puede ver. */
export function sectionsForRole(role: UserRole): PanelSection[] {
  return PANEL_SECTIONS.filter((section) => roleAtLeast(role, section.minRole));
}
