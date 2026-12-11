import { sessionResponseSchema } from '@code-mill/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, apiPath, apiRequest, setCsrfToken, setCurrentProject } from './api.js';
import {
  PROJECT_STORAGE_KEY,
  SESSION_KEY,
  SESSION_NOTICE_KEY,
  createPanelQueryClient,
  panelAccess,
  pickProject,
} from './session.js';

function mockFetch(status: number, body?: unknown) {
  const fetchMock = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sentHeaders(fetchMock: ReturnType<typeof mockFetch>): Record<string, string> {
  return (fetchMock.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
  setCurrentProject(undefined);
});

describe('apiRequest', () => {
  it('envía el token CSRF en las peticiones que modifican datos y no en las lecturas', async () => {
    setCsrfToken('token-de-sesion');

    const post = mockFetch(204);
    await apiRequest('/api/auth/logout', { method: 'POST' });
    expect(sentHeaders(post)['x-csrf-token']).toBe('token-de-sesion');

    const get = mockFetch(200, {});
    await apiRequest('/api/users');
    expect(sentHeaders(get)['x-csrf-token']).toBeUndefined();
  });

  it('convierte el error de la API en un mensaje para mostrar', async () => {
    mockFetch(409, { error: 'Ya existe un usuario con ese correo', code: 'conflict' });

    const error = await apiRequest('/api/users', { method: 'POST', body: {} }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'Ya existe un usuario con ese correo',
      sessionEnded: false,
    });
  });

  it('un fallo de red no revienta sin mensaje', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('failed to fetch'))),
    );

    await expect(apiRequest('/api/users')).rejects.toThrow('No se pudo conectar con el servidor');
  });

  it('valida la respuesta contra su esquema', async () => {
    mockFetch(200, { user: { id: 'no-es-uuid' } });

    await expect(
      apiRequest('/api/auth/session', { schema: sessionResponseSchema }),
    ).rejects.toThrow();
  });
});

describe('sesión vencida', () => {
  it('un 401 en cualquier consulta saca al usuario y deja el aviso', async () => {
    const client = createPanelQueryClient();
    client.setQueryData(SESSION_KEY, { csrfToken: 'x' });
    client.setQueryData(['users'], { users: [] });
    mockFetch(401, { error: 'Inicia sesión para continuar', code: 'unauthenticated' });

    await client
      .query({ queryKey: ['otra'], queryFn: () => apiRequest('/api/users'), retry: false })
      .catch(() => undefined);

    expect(client.getQueryData(SESSION_KEY)).toBeNull();
    expect(client.getQueryData(SESSION_NOTICE_KEY)).toBe('expired');
    // Lo que el usuario anterior había cargado no queda en memoria.
    expect(client.getQueryData(['users'])).toBeUndefined();
  });

  it('un 403 por rol no cierra la sesión', async () => {
    const client = createPanelQueryClient();
    client.setQueryData(SESSION_KEY, { csrfToken: 'x' });
    mockFetch(403, { error: 'Tu rol no permite esta acción', code: 'forbidden' });

    await client
      .query({ queryKey: ['otra'], queryFn: () => apiRequest('/api/users'), retry: false })
      .catch(() => undefined);

    expect(client.getQueryData(SESSION_KEY)).toEqual({ csrfToken: 'x' });
  });

  it('credenciales incorrectas al iniciar sesión no cuentan como sesión vencida', async () => {
    const client = createPanelQueryClient();
    mockFetch(401, { error: 'Correo o contraseña incorrectos', code: 'invalid_credentials' });

    await client
      .getMutationCache()
      .build(client, {
        mutationFn: () => apiRequest('/api/auth/login', { method: 'POST', body: {} }),
      })
      .execute(undefined)
      .catch(() => undefined);

    expect(client.getQueryData(SESSION_NOTICE_KEY)).toBeUndefined();
  });
});

describe('proyecto con el que trabaja el panel', () => {
  const A = '5b0c5f0e-2a53-4a44-9d53-7d1f0f6c1a01';
  const B = '9d3c1b7a-6f0e-4c11-8a55-0e2b7c4d9f02';
  const projects = [
    { id: A, name: 'a', active: false, role: 'lector' as const },
    { id: B, name: 'b', active: true, role: 'operador' as const },
  ];

  it('antepone el proyecto a las rutas de datos de un proyecto y deja igual las globales', () => {
    setCurrentProject(A);

    expect(apiPath('/api/agents')).toBe(`/api/p/${A}/agents`);
    expect(apiPath('/api/runs/abc/stream?after=3')).toBe(`/api/p/${A}/runs/abc/stream?after=3`);
    expect(apiPath('/api/flow-runs?status=running')).toBe(`/api/p/${A}/flow-runs?status=running`);
    expect(apiPath('/api/mcp/check')).toBe(`/api/p/${A}/mcp/check`);
    expect(apiPath('/api/skill-improvements/x/apply')).toBe(
      `/api/p/${A}/skill-improvements/x/apply`,
    );
    for (const global of [
      '/api/auth/session',
      '/api/projects',
      `/api/projects/${A}`,
      // Ya lleva su proyecto: los canales y usuarios de Slack de cualquier proyecto de la lista.
      `/api/p/${A}/slack-users`,
      '/api/users',
      '/api/runners',
      '/api/settings',
      '/health',
    ]) {
      expect(apiPath(global)).toBe(global);
    }
  });

  it('sin proyecto no cambia nada', () => {
    expect(apiPath('/api/agents')).toBe('/api/agents');
  });

  it('apiRequest pide la ruta ya con el proyecto', async () => {
    setCurrentProject(B);
    const fetchMock = mockFetch(204);

    await apiRequest('/api/runs/1/cancel', { method: 'POST' });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/p/${B}/runs/1/cancel`);
  });

  it('elige el proyecto guardado si la persona lo tiene; si no, el primero activo', () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    expect(pickProject(projects)?.id).toBe(B);
    expect(pickProject([])).toBeNull();

    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === PROJECT_STORAGE_KEY ? A : null),
    });
    expect(pickProject(projects)?.id).toBe(A);

    // Un id guardado que ya no es suyo no vale.
    vi.stubGlobal('localStorage', { getItem: () => 'otro-proyecto' });
    expect(pickProject(projects)?.id).toBe(B);
  });

  it('el rol del panel es el del proyecto elegido; un superadmin es admin en todos', () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    const user = {
      id: A,
      email: 'a@example.com',
      name: '',
      isSuperadmin: false,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const base = { user, projects, csrfToken: 't', expiresAt: new Date() };

    expect(panelAccess(base)).toMatchObject({ role: 'operador', isSuperadmin: false });
    expect(panelAccess({ ...base, projects: [] })).toMatchObject({ project: null, role: 'lector' });
    expect(panelAccess({ ...base, user: { ...user, isSuperadmin: true } })).toMatchObject({
      role: 'admin',
      isSuperadmin: true,
    });
  });
});
