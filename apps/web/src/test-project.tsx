import type { ReactNode } from 'react';
import { ProjectScopeProvider, projectKey, projectScope } from './project.js';

/** El proyecto de las pruebas que pintan una pantalla de proyecto suelta. */
export const TEST_PROJECT = {
  id: '5b0c5f0e-2a53-4a44-9d53-7d1f0f6c1a01',
  name: 'proyecto-de-la-sesion',
  active: true,
};

/** La clave con la que una pantalla del proyecto de pruebas busca un dato en la caché. */
export function testKey(...parts: readonly unknown[]): readonly unknown[] {
  return projectKey(TEST_PROJECT.id, ...parts);
}

/** Pone un componente dentro del proyecto de pruebas, como lo estaría dentro del panel. */
export function InTestProject({ children }: { children: ReactNode }) {
  return <ProjectScopeProvider value={projectScope(TEST_PROJECT)}>{children}</ProjectScopeProvider>;
}
