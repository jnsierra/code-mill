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
import { ApiRequestError, apiRequest, setCsrfToken } from './api.js';
import { resolveProject } from './lib/project-routes.js';

export const SESSION_KEY = ['session'] as const;
/** Aviso para la pantalla de inicio de sesión: por qué se está viendo. */
export const SESSION_NOTICE_KEY = ['session-notice'] as const;
export type SessionNotice = 'expired' | null;

/** Deja listo el token CSRF de las peticiones que modifican datos. */
function applySession(session: SessionResponse | null): void {
  setCsrfToken(session?.csrfToken);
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
  /** Los proyectos de la persona, por nombre: lo que ofrece el selector. Un superadmin, todos. */
  projects: readonly UserProject[];
  /** El proyecto actual. `null`: la persona no tiene ninguno. */
  project: UserProject | null;
  /** Rol en el proyecto actual; `null` si no hay proyecto. Un superadmin es `admin` en todos. */
  role: UserRole | null;
  isSuperadmin: boolean;
}

/**
 * El proyecto actual es el de la dirección (`/p/<proyecto>/…`) si la persona lo tiene; si no, el
 * último que abrió en este navegador o el primero de su lista (`resolveProject`).
 */
export function panelAccess(
  session: SessionResponse,
  urlProjectId: string | undefined,
  remembered: string | null,
): PanelAccess {
  const project = resolveProject(session.projects, urlProjectId, remembered);
  return {
    projects: session.projects,
    project,
    role: project === null ? null : session.user.isSuperadmin ? 'admin' : project.role,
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

function roleReaches(role: UserRole | null, required: UserRole): boolean {
  return role !== null && roleAtLeast(role, required);
}

/**
 * `true` si quien está en el panel puede cambiar la configuración del proyecto actual (skills,
 * agentes, flujos, secretos, canales y usuarios de Slack). Lo global (proyectos, usuarios,
 * runners, ajustes) es de un superadmin: ver `useIsSuperadmin`.
 */
export function useCanAdminister(): boolean {
  return roleReaches(usePanelAccess().role, 'admin');
}

/** `true` si quien está en el panel puede lanzar, cancelar y relanzar en el proyecto actual. */
export function useCanOperate(): boolean {
  return roleReaches(usePanelAccess().role, 'operador');
}

/** `true` si quien está en el panel administra lo que no es de ningún proyecto. */
export function useIsSuperadmin(): boolean {
  return usePanelAccess().isSuperadmin;
}

/** Vuelve a pedir la sesión: su lista de proyectos cambió (se creó, renombró o desactivó uno). */
export function refreshSession(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: SESSION_KEY });
}
