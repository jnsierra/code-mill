import {
  roleAtLeast,
  sessionResponseSchema,
  type LoginRequest,
  type SessionResponse,
  type User,
  type UserProject,
  type UserRole,
} from '@code-mill/core';
import {
  MutationCache,
  QueryCache,
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { ApiRequestError, apiRequest, setCsrfToken, setCurrentProject } from './api.js';

export const SESSION_KEY = ['session'] as const;
/** Aviso para la pantalla de inicio de sesión: por qué se está viendo. */
export const SESSION_NOTICE_KEY = ['session-notice'] as const;
export type SessionNotice = 'expired' | null;

/** Dónde se recuerda el proyecto con el que trabaja el panel en este navegador. */
export const PROJECT_STORAGE_KEY = 'code-mill-project';

/**
 * TEMPORAL (multi-proyecto, fase M2; lo sustituye la M5). El panel trabaja con un solo proyecto:
 * el guardado en `localStorage` (`code-mill-project`, un id) si la persona lo tiene; si no, su
 * primer proyecto activo. Todavía no hay selector: para cambiar de proyecto se guarda otro id en
 * esa clave y se recarga. `null`: la persona no tiene ningún proyecto.
 */
export function pickProject(projects: readonly UserProject[]): UserProject | null {
  let saved: string | null = null;
  try {
    saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(PROJECT_STORAGE_KEY);
  } catch {
    saved = null; // un navegador sin almacenamiento: vale el primero
  }
  return (
    projects.find((project) => project.id === saved) ??
    projects.find((project) => project.active) ??
    projects[0] ??
    null
  );
}

/** Deja listos el token CSRF y el proyecto con el que van las peticiones. */
function applySession(session: SessionResponse | null): void {
  setCsrfToken(session?.csrfToken);
  setCurrentProject(session ? pickProject(session.projects)?.id : undefined);
}

function storeSession(client: QueryClient, session: SessionResponse | null): void {
  applySession(session);
  client.setQueryData(SESSION_KEY, session);
}

/** Saca al usuario del panel y borra lo que hubiera cargado; no llama al servidor. */
export function endSession(client: QueryClient, notice: SessionNotice): void {
  client.setQueryData(SESSION_NOTICE_KEY, notice);
  storeSession(client, null);
  client.removeQueries({
    predicate: (query) =>
      query.queryKey[0] !== SESSION_KEY[0] && query.queryKey[0] !== SESSION_NOTICE_KEY[0],
  });
}

/**
 * Cliente de TanStack Query del panel. Cualquier consulta o cambio que reciba un 401 de sesión
 * devuelve al usuario a la pantalla de inicio con el aviso de sesión vencida.
 */
export function createPanelQueryClient(): QueryClient {
  const onError = (error: unknown) => {
    if (error instanceof ApiRequestError && error.sessionEnded) endSession(client, 'expired');
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        retry: (failures, error) =>
          failures < 2 && !(error instanceof ApiRequestError && error.status < 500),
      },
    },
  });
  return client;
}

/** Sesión vigente, o `null` si no hay. Se vuelve a comprobar al regresar a la pestaña. */
export function useSessionQuery() {
  const client = useQueryClient();
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: async (): Promise<SessionResponse | null> => {
      try {
        const session = await apiRequest('/api/auth/session', { schema: sessionResponseSchema });
        applySession(session);
        return session;
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 401) {
          // Había sesión y dejó de valer: se avisa. Si nunca la hubo, no hay nada que avisar.
          if (client.getQueryData(SESSION_KEY) != null) endSession(client, 'expired');
          applySession(null);
          return null;
        }
        throw error;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function useSessionNotice(): SessionNotice {
  const { data } = useQuery<SessionNotice>({
    queryKey: SESSION_NOTICE_KEY,
    queryFn: () => null,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return data ?? null;
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (credentials: LoginRequest) =>
      apiRequest('/api/auth/login', {
        method: 'POST',
        body: credentials,
        schema: sessionResponseSchema,
      }),
    onSuccess: (session) => {
      client.setQueryData(SESSION_NOTICE_KEY, null);
      storeSession(client, session);
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest('/api/auth/logout', { method: 'POST' }),
    // Aunque el servidor falle, el panel no debe seguir mostrando datos.
    onSettled: () => {
      endSession(client, null);
    },
  });
}

const CurrentUserContext = createContext<User | null>(null);
export const CurrentUserProvider = CurrentUserContext.Provider;

/** Usuario con sesión. Solo se usa dentro del panel, que no se muestra sin sesión. */
export function useCurrentUser(): User {
  const user = useContext(CurrentUserContext);
  if (!user) throw new Error('useCurrentUser fuera del panel');
  return user;
}

/** Con qué proyecto trabaja el panel y qué puede hacer en él quien tiene la sesión. */
export interface PanelAccess {
  /** `null`: la persona no tiene ningún proyecto. */
  project: UserProject | null;
  /** Rol en ese proyecto; `lector` si no tiene ninguno. Un superadmin es `admin` en todos. */
  role: UserRole;
  isSuperadmin: boolean;
}

export function panelAccess(session: SessionResponse): PanelAccess {
  const project = pickProject(session.projects);
  return {
    project,
    role: session.user.isSuperadmin ? 'admin' : (project?.role ?? 'lector'),
    isSuperadmin: session.user.isSuperadmin,
  };
}

const PanelAccessContext = createContext<PanelAccess | null>(null);
export const PanelAccessProvider = PanelAccessContext.Provider;

export function usePanelAccess(): PanelAccess {
  const access = useContext(PanelAccessContext);
  if (!access) throw new Error('usePanelAccess fuera del panel');
  return access;
}

/**
 * `true` si quien está en el panel puede cambiar la configuración del proyecto (skills, agentes,
 * flujos, secretos). Lo global (proyectos, usuarios, runners, ajustes) es de un superadmin: la
 * API lo impide aunque el panel muestre el botón.
 */
export function useCanAdminister(): boolean {
  return roleAtLeast(usePanelAccess().role, 'admin');
}

/** `true` si quien está en el panel puede lanzar, cancelar y relanzar ejecuciones. */
export function useCanOperate(): boolean {
  return roleAtLeast(usePanelAccess().role, 'operador');
}
