import { describe, expect, it } from 'vitest';
import {
  atlassianServerProblems,
  isAtlassianMcpUrl,
  mcpEngineProblem,
  mcpNetworkProblems,
  mcpServersSchema,
  networkHostsAllow,
  runnerMcpServerSchema,
} from './mcp.js';

const SECRET = '2f6f3d0a-9d0e-4f0e-8d3a-0c1d2e3f4a5b';
const server = (over: Record<string, unknown> = {}) => ({
  name: 'figma',
  type: 'http',
  url: 'https://mcp.example.com/mcp',
  headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Bearer ' }],
  ...over,
});

describe('mcpServersSchema', () => {
  it('acepta un servidor y deja todo en forma canónica', () => {
    const parsed = mcpServersSchema.parse([
      server({ name: 'zeta', blockedTools: ['b', 'a', 'a'] }),
      server({ name: 'alfa' }),
    ]);
    expect(parsed.map((s) => s.name)).toEqual(['alfa', 'zeta']);
    expect(parsed[1]?.blockedTools).toEqual(['a', 'b']);
    expect(parsed[0]?.blockedTools).toEqual([]);
  });

  it.each([
    ['http, no https', { url: 'http://mcp.example.com' }],
    ['credenciales en la URL', { url: 'https://user:pass@mcp.example.com' }],
    ['una URL que no lo es', { url: 'no es una url' }],
    ['un token en la query', { url: 'https://mcp.example.com/sse?token=abc' }],
    ['un fragmento', { url: 'https://mcp.example.com/mcp#x' }],
    ['tipo stdio', { type: 'stdio' }],
    ['nombre con guion', { name: 'mi-servidor' }],
    ['nombre con doble guion bajo', { name: 'a__b' }],
    ['nombre que empieza con guion', { name: '-x' }],
    ['encabezado reservado', { headers: [{ name: 'Host', secretId: SECRET }] }],
    [
      'encabezado repetido',
      {
        headers: [
          { name: 'X-Key', secretId: SECRET },
          { name: 'x-key', secretId: SECRET },
        ],
      },
    ],
    ['prefijo con salto de línea', { headers: [{ name: 'X', secretId: SECRET, prefix: 'a\nb' }] }],
    ['herramienta que parece una opción', { blockedTools: ['--x'] }],
    ['herramienta con coma', { blockedTools: ['a,b'] }],
  ])('rechaza %s', (_title, over) => {
    expect(mcpServersSchema.safeParse([server(over)]).success).toBe(false);
  });

  it('rechaza nombres de servidor repetidos y más de diez', () => {
    expect(mcpServersSchema.safeParse([server(), server()]).success).toBe(false);
    const many = Array.from({ length: 11 }, (_, i) => server({ name: `s${i}` }));
    expect(mcpServersSchema.safeParse(many).success).toBe(false);
  });
});

describe('runnerMcpServerSchema', () => {
  it('no admite saltos de línea en el valor de un encabezado', () => {
    const base = {
      name: 'figma',
      type: 'http',
      url: 'https://mcp.example.com/mcp',
      blockedTools: [],
    };
    expect(
      runnerMcpServerSchema.safeParse({ ...base, headers: [{ name: 'X', value: 'ok' }] }).success,
    ).toBe(true);
    expect(
      runnerMcpServerSchema.safeParse({ ...base, headers: [{ name: 'X', value: 'a\r\nB: c' }] })
        .success,
    ).toBe(false);
  });
});

describe('mcpEngineProblem', () => {
  it('solo Claude admite servidores', () => {
    expect(mcpEngineProblem('claude', [{}])).toBeNull();
    expect(mcpEngineProblem('codex', [])).toBeNull();
    expect(mcpEngineProblem('codex', [{}])).toMatch(/Claude/);
  });
});

describe('networkHostsAllow', () => {
  const url = 'https://mcp.example.com/mcp';
  it('exacto, con comodín y con puerto', () => {
    expect(networkHostsAllow(['mcp.example.com'], url)).toBe(true);
    expect(networkHostsAllow(['*.example.com'], url)).toBe(true);
    expect(networkHostsAllow(['mcp.example.com:443'], url)).toBe(true);
    expect(networkHostsAllow(['mcp.example.com:8443'], url)).toBe(false);
    expect(networkHostsAllow(['MCP.Example.com'], url)).toBe(true);
  });
  it('el comodín no cubre el dominio base ni uno parecido', () => {
    expect(networkHostsAllow(['*.example.com'], 'https://example.com/x')).toBe(false);
    expect(networkHostsAllow(['*.example.com'], 'https://evilexample.com/x')).toBe(false);
    expect(networkHostsAllow([], url)).toBe(false);
  });
  it('lista los servidores sin host permitido', () => {
    expect(
      mcpNetworkProblems(
        [
          { name: 'a', url },
          { name: 'b', url: 'https://otro.dev/x' },
        ],
        ['mcp.example.com'],
      ),
    ).toEqual([{ name: 'b', host: 'otro.dev' }]);
  });
});

describe('tipo de servidor (kind)', () => {
  const jira = (over: Record<string, unknown> = {}) =>
    server({
      name: 'jira',
      kind: 'atlassian',
      url: 'https://mcp.atlassian.com/v2/mcp',
      headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Basic ' }],
      ...over,
    });

  it('sin kind (versiones viejas) es generic y no se valida nada extra', () => {
    const [parsed] = mcpServersSchema.parse([server()]);
    expect(parsed?.kind).toBe('generic');
    // Un servidor genérico puede usar cualquier host, encabezado y prefijo.
    expect(
      mcpServersSchema.safeParse([server({ headers: [], url: 'https://x.dev/mcp' })]).success,
    ).toBe(true);
  });

  it('un servidor atlassian correcto pasa, con Basic o con Bearer', () => {
    expect(mcpServersSchema.safeParse([jira()]).success).toBe(true);
    const bearer = jira({
      headers: [{ name: 'authorization', secretId: SECRET, prefix: 'Bearer ' }],
    });
    expect(mcpServersSchema.safeParse([bearer]).success).toBe(true);
  });

  it.each([
    ['otro host', { url: 'https://mcp.example.com/mcp' }],
    ['host parecido', { url: 'https://mcp.atlassian.com.evil.com/mcp' }],
    ['otro puerto', { url: 'https://mcp.atlassian.com:8443/v2/mcp' }],
    ['sin encabezados', { headers: [] }],
    [
      'otro encabezado que no es Authorization',
      { headers: [{ name: 'X-Token', secretId: SECRET, prefix: 'Basic ' }] },
    ],
    ['prefijo Token', { headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Token ' }] }],
    [
      'prefijo sin espacio',
      { headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Basic' }] },
    ],
    ['sin prefijo', { headers: [{ name: 'Authorization', secretId: SECRET, prefix: '' }] }],
  ])('un servidor atlassian con %s se rechaza', (_label, over) => {
    expect(mcpServersSchema.safeParse([jira(over)]).success).toBe(false);
  });

  it('el mismo servidor con kind generic sí se acepta (no valida)', () => {
    expect(
      mcpServersSchema.safeParse([
        jira({ kind: 'generic', url: 'https://mcp.example.com/mcp', headers: [] }),
      ]).success,
    ).toBe(true);
  });

  it('un kind desconocido se rechaza', () => {
    expect(mcpServersSchema.safeParse([server({ kind: 'jira' })]).success).toBe(false);
  });

  it('el runner no recibe kind', () => {
    const parsed = runnerMcpServerSchema.parse({
      name: 'jira',
      type: 'http',
      url: 'https://mcp.atlassian.com/v2/mcp',
      kind: 'atlassian',
      headers: [{ name: 'Authorization', value: 'Basic abc' }],
      blockedTools: [],
    });
    expect('kind' in parsed).toBe(false);
  });

  it('isAtlassianMcpUrl y atlassianServerProblems', () => {
    expect(isAtlassianMcpUrl('https://mcp.atlassian.com/v1/mcp')).toBe(true);
    expect(isAtlassianMcpUrl('https://mcp.atlassian.com:443/v2/mcp')).toBe(true);
    expect(isAtlassianMcpUrl('http://mcp.atlassian.com/v2/mcp')).toBe(false);
    expect(isAtlassianMcpUrl('https://MCP.Atlassian.com./v2/mcp')).toBe(false);
    expect(isAtlassianMcpUrl('no es una url')).toBe(false);
    expect(
      atlassianServerProblems({
        url: 'https://mcp.atlassian.com/v2/mcp',
        headers: [{ name: 'Authorization', prefix: 'Basic ' }],
      }),
    ).toEqual([]);
  });
});
