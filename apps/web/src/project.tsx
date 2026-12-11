import { projectApiPath, projectPanelPath, type UserProject } from '@code-mill/core';
import { createContext, useContext } from 'react';

/**
 * El proyecto con el que trabaja una pantalla y las tres cosas que salen de él: la ruta de la API,
 * la dirección dentro del panel y la clave de TanStack Query. Todo dato de un proyecto se pide, se
 * enlaza y se guarda en caché a través de esto, así que cambiar de proyecto lo cambia todo.
 */
export interface ProjectScope {
  id: string;
  name: string;
  active: boolean;
  /** Ruta de la API del proyecto: `api('/agents')` es `/api/p/<id>/agents`. */
  api: (path: string) => string;
  /** Dirección del panel dentro del proyecto: `to('/agentes')` es `/p/<id>/agentes`. */
  to: (path: string) => string;
  /** Clave de consulta acotada al proyecto: `key('agents', id)`. */
  key: (...parts: readonly unknown[]) => readonly unknown[];
}

/** Clave de consulta de un dato de un proyecto. Las de datos globales no llevan este prefijo. */
export function projectKey(projectId: string, ...parts: readonly unknown[]): readonly unknown[] {
  return ['p', projectId, ...parts];
}

export function projectScope(project: Pick<UserProject, 'id' | 'name' | 'active'>): ProjectScope {
  return {
    id: project.id,
    name: project.name,
    active: project.active,
    api: (path) => `${projectApiPath(project.id)}${path}`,
    to: (path) => `${projectPanelPath(project.id)}${path}`,
    key: (...parts) => projectKey(project.id, ...parts),
  };
}

const ProjectScopeContext = createContext<ProjectScope | null>(null);
export const ProjectScopeProvider = ProjectScopeContext.Provider;

/** El proyecto actual. Solo se usa en pantallas de proyecto, que no se muestran sin uno. */
export function useProjectScope(): ProjectScope {
  const scope = useContext(ProjectScopeContext);
  if (!scope) throw new Error('useProjectScope fuera de un proyecto');
  return scope;
}
