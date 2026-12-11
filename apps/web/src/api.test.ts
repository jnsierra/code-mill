import { sessionResponseSchema } from '@code-mill/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, apiRequest, setCsrfToken } from './api.js';
import { projectKey, projectScope } from './project.js';
import { SESSION_KEY, SESSION_NOTICE_KEY, createPanelQueryClient, panelAccess } from './session.js';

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
  const first = { id: A, name: 'a', active: false, role: 'lector' as const };
  const second = { id: B, name: 'b', active: true, role: 'operador' as const };
  const projects = [first, second];

  it('el proyecto da la ruta de la API, la dirección del panel y la clave de consulta', () => {
    const scope = projectScope(first);

    expect(scope.api('/agents')).toBe(`/api/p/${A}/agents`);
    expect(scope.api('/runs/abc/stream?after=3')).toBe(`/api/p/${A}/runs/abc/stream?after=3`);
    expect(scope.api('/slack-users')).toBe(`/api/p/${A}/slack-users`);
    expect(scope.to('/ejecuciones/abc')).toBe(`/p/${A}/ejecuciones/abc`);
    expect(scope.key('agents', 'x')).toEqual(['p', A, 'agents', 'x']);
    expect(scope.key('agents')).toEqual(projectKey(A, 'agents'));
    // El mismo dato de otro proyecto es otra entrada de la caché.
    expect(projectScope(second).key('agents')).not.toEqual(scope.key('agents'));
  });

  it('apiRequest pide la ruta tal como llega, sin anteponer ningún proyecto', async () => {
    const fetchMock = mockFetch(204);

    await apiRequest(projectScope(second).api('/runs/1/cancel'), { method: 'POST' });
    await apiRequest('/api/runners');

    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/p/${B}/runs/1/cancel`);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/runners');
  });

  it('el rol del panel es el del proyecto actual; un superadmin es admin en todos', () => {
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

    // Sin proyecto en la dirección ni recordado: el primero activo.
    expect(panelAccess(base, undefined, null)).toMatchObject({
      project: { id: B },
      role: 'operador',
      isSuperadmin: false,
    });
    // El de la dirección manda sobre el recordado, y el rol es el de ese proyecto.
    expect(panelAccess(base, A, B)).toMatchObject({ project: { id: A }, role: 'lector' });
    expect(panelAccess(base, undefined, A)).toMatchObject({ project: { id: A }, role: 'lector' });
    expect(panelAccess(base, undefined, null).projects).toBe(projects);
    // Sin proyectos no hay rol: no se ve ninguna pantalla de proyecto.
    expect(panelAccess({ ...base, projects: [] }, A, A)).toMatchObject({
      project: null,
      role: null,
    });
    expect(panelAccess({ ...base, user: { ...user, isSuperadmin: true } }, A, null)).toMatchObject({
      role: 'admin',
      isSuperadmin: true,
    });
  });
});
