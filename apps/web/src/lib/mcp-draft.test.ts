import { describe, expect, it } from 'vitest';
import {
  addBlockedTool,
  applyKind,
  atlassianBasicValue,
  atlassianCredentialProblem,
  canCheckMcp,
  canonicalDrafts,
  draftFromServer,
  draftProblems,
  draftToInput,
  emptyHeaderDraft,
  emptyMcpDraft,
  mcpCheckRequest,
  parseNames,
  withBasicSecret,
} from './mcp-draft.js';

const SECRET = '2f6f3d0a-9d0e-4f0e-8d3a-0c1d2e3f4a5b';
const draft = () => ({
  ...emptyMcpDraft(),
  name: 'figma',
  url: 'https://mcp.example.com/mcp',
  headers: [{ ...emptyHeaderDraft(), secretId: SECRET }],
  blockedText: 'b, a\nb',
});

describe('borrador de servidores MCP', () => {
  it('convierte a la entrada de la API y de vuelta sin perder nada', () => {
    const input = draftToInput(draft());
    expect(input).toEqual({
      name: 'figma',
      type: 'http',
      kind: 'generic',
      url: 'https://mcp.example.com/mcp',
      headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Bearer ' }],
      blockedTools: ['b', 'a', 'b'],
    });
    const back = draftFromServer({
      ...input,
      headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Bearer ' }],
      blockedTools: ['a', 'b'],
      type: 'http',
      kind: 'generic',
      name: 'figma',
      url: 'https://mcp.example.com/mcp',
    });
    expect(canonicalDrafts([back])).toBe(canonicalDrafts([draft()]));
  });

  it('no marca como cambio el orden de servidores ni de herramientas', () => {
    const a = { ...draft(), name: 'a', blockedText: 'x, y' };
    const b = { ...draft(), name: 'b', blockedText: 'y x' };
    expect(canonicalDrafts([a, b])).toBe(canonicalDrafts([b, a]));
    expect(canonicalDrafts([a])).not.toBe(canonicalDrafts([{ ...a, url: 'https://otro.dev' }]));
  });

  it('dice lo que falta antes de enviar', () => {
    expect(draftProblems([draft()])).toEqual([]);
    const bad = { ...emptyMcpDraft(), url: 'http://x', headers: [emptyHeaderDraft()] };
    const problems = draftProblems([bad, { ...bad, name: 'x' }, { ...bad, name: 'x' }]);
    expect(problems.join('\n')).toContain('falta el nombre');
    expect(problems.join('\n')).toContain('la URL debe ser https');
    expect(problems.join('\n')).toContain('elige el secreto');
    expect(problems.join('\n')).toContain('repetido');
  });

  it('parseNames separa por comas, espacios y saltos de línea', () => {
    expect(parseNames(' a,b  c\nd ')).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('servidor de tipo Atlassian en el borrador', () => {
  const jira = () => ({
    ...emptyMcpDraft(),
    kind: 'atlassian' as const,
    name: 'jira',
    url: 'https://mcp.atlassian.com/v2/mcp',
    headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Basic ' }],
  });

  it('al elegir Atlassian completa nombre, URL y un Authorization con Basic', () => {
    const next = applyKind(emptyMcpDraft(), 'atlassian');
    expect(next).toMatchObject({
      kind: 'atlassian',
      name: 'jira',
      url: 'https://mcp.atlassian.com/v2/mcp',
      headers: [{ name: 'Authorization', secretId: '', prefix: 'Basic ' }],
    });
  });

  it('no pisa lo que ya había, salvo un prefijo que no valdría', () => {
    const before = { ...draft(), name: 'mi-jira', url: 'https://mcp.atlassian.com/v1/mcp' };
    // Bearer es válido: se conserva.
    const kept = applyKind(before, 'atlassian');
    expect(kept.name).toBe('mi-jira');
    expect(kept.url).toBe('https://mcp.atlassian.com/v1/mcp');
    expect(kept.headers).toEqual([{ name: 'Authorization', secretId: SECRET, prefix: 'Bearer ' }]);
    // Token no lo acepta Atlassian: pasa a Basic y conserva el secreto elegido.
    const fixed = applyKind(
      { ...before, headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Token ' }] },
      'atlassian',
    );
    expect(fixed.headers).toEqual([{ name: 'Authorization', secretId: SECRET, prefix: 'Basic ' }]);
  });

  it('volver a Otro no cambia nada más', () => {
    const back = applyKind(jira(), 'generic');
    expect(back).toEqual({ ...jira(), kind: 'generic' });
    expect(draftProblems([back])).toEqual([]);
  });

  it('solo Atlassian valida: host, Authorization y prefijo', () => {
    expect(draftProblems([jira()])).toEqual([]);
    const wrongHost = { ...jira(), url: 'https://mcp.example.com/mcp' };
    expect(draftProblems([wrongHost]).join(' ')).toMatch(/mcp\.atlassian\.com/);
    // El mismo servidor como Otro no se valida.
    expect(draftProblems([{ ...wrongHost, kind: 'generic' }])).toEqual([]);
    const noAuth = { ...jira(), headers: [] };
    expect(draftProblems([noAuth]).join(' ')).toMatch(/Authorization/);
    const badPrefix = {
      ...jira(),
      headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Token ' }],
    };
    expect(draftProblems([badPrefix]).join(' ')).toMatch(/Basic/);
  });

  it('cambiar el tipo cuenta como un cambio del borrador', () => {
    expect(canonicalDrafts([jira()])).not.toBe(canonicalDrafts([{ ...jira(), kind: 'generic' }]));
  });

  it('canCheckMcp: solo Atlassian, sin problemas y con el secreto elegido', () => {
    expect(canCheckMcp(jira())).toBe(true);
    expect(canCheckMcp({ ...jira(), kind: 'generic' })).toBe(false);
    expect(canCheckMcp({ ...jira(), headers: [] })).toBe(false);
    expect(
      canCheckMcp({
        ...jira(),
        headers: [{ name: 'Authorization', secretId: '', prefix: 'Basic ' }],
      }),
    ).toBe(false);
    expect(canCheckMcp({ ...jira(), url: 'https://mcp.example.com/mcp' })).toBe(false);
  });

  it('la petición de prueba lleva referencias a secretos y ningún valor', () => {
    expect(mcpCheckRequest(jira())).toEqual({
      url: 'https://mcp.atlassian.com/v2/mcp',
      headers: [{ name: 'Authorization', secretId: SECRET, prefix: 'Basic ' }],
    });
  });

  it('addBlockedTool agrega sin repetir', () => {
    const once = addBlockedTool(jira(), 'create-issue');
    expect(once.blockedText).toBe('create-issue');
    expect(addBlockedTool(once, 'create-issue')).toBe(once);
    expect(addBlockedTool(once, 'edit-issue').blockedText).toBe('create-issue, edit-issue');
  });
});

describe('credencial de Atlassian desde correo y token', () => {
  it('codifica correo:token en base64, sin espacios sobrantes', () => {
    const value = atlassianBasicValue('  ana@example.com ', ' ATATT3x=AB12 \n');
    expect(Buffer.from(value, 'base64').toString('utf8')).toBe('ana@example.com:ATATT3x=AB12');
  });

  it('un correo con acentos se codifica en UTF-8', () => {
    const value = atlassianBasicValue('josé@example.com', 'abc');
    expect(Buffer.from(value, 'base64').toString('utf8')).toBe('josé@example.com:abc');
  });

  it.each([
    ['', 'abc'],
    ['ana@example.com', ''],
    ['sin-arroba', 'abc'],
    ['ana:x@example.com', 'abc'],
    ['ana@example.com', 'con espacio'],
  ])('rechaza correo %j y token %j', (email, token) => {
    expect(atlassianCredentialProblem(email, token)).not.toBeNull();
  });

  it('acepta un correo y un token normales', () => {
    expect(atlassianCredentialProblem('ana@example.com', 'ATATT3x=AB12')).toBeNull();
  });

  it('withBasicSecret usa el Authorization que haya o lo agrega', () => {
    const added = withBasicSecret(emptyMcpDraft(), SECRET);
    expect(added.headers).toEqual([{ name: 'Authorization', secretId: SECRET, prefix: 'Basic ' }]);
    const replaced = withBasicSecret(draft(), 'otro');
    expect(replaced.headers).toEqual([
      { name: 'Authorization', secretId: 'otro', prefix: 'Basic ' },
    ]);
  });
});
