import {
  ATLASSIAN_MCP_DEFAULT_URL,
  atlassianServerProblems,
  type McpCheckRequest,
  type McpKind,
  type McpServer,
  type McpServerInput,
  type McpType,
  compareText,
} from '@code-mill/core';

/*
 * Borrador de los servidores MCP de una versión de agente: lo que el formulario edita, a medio
 * llenar, sin React. La lista de herramientas bloqueadas se escribe como texto y se interpreta
 * al convertir. Nada de aquí lleva el valor de un secreto: solo la referencia (`secretId`).
 */

export interface McpHeaderDraft {
  name: string;
  secretId: string;
  prefix: string;
}

export interface McpDraft {
  name: string;
  type: McpType;
  /** `atlassian` activa las validaciones de Jira y la prueba de conexión; `generic`, ninguna. */
  kind: McpKind;
  url: string;
  headers: McpHeaderDraft[];
  /** Nombres de herramientas separados por comas, espacios o saltos de línea. */
  blockedText: string;
}

export function emptyMcpDraft(): McpDraft {
  return { name: '', type: 'http', kind: 'generic', url: 'https://', headers: [], blockedText: '' };
}

export function emptyHeaderDraft(): McpHeaderDraft {
  return { name: 'Authorization', secretId: '', prefix: 'Bearer ' };
}

/** Los nombres escritos a mano, sin vacíos. */
export function parseNames(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

export function draftFromServer(server: McpServer): McpDraft {
  return {
    name: server.name,
    type: server.type,
    kind: server.kind,
    url: server.url,
    headers: server.headers.map((header) => ({
      name: header.name,
      secretId: header.secretId,
      prefix: header.prefix,
    })),
    blockedText: server.blockedTools.join(', '),
  };
}

/** La entrada de la API. Un encabezado sin secreto elegido no se envía: el servidor lo rechazaría. */
export function draftToInput(draft: McpDraft): McpServerInput {
  return {
    name: draft.name.trim(),
    type: draft.type,
    kind: draft.kind,
    url: draft.url.trim(),
    headers: draft.headers.map((header) => ({
      name: header.name.trim(),
      secretId: header.secretId,
      prefix: header.prefix,
    })),
    blockedTools: parseNames(draft.blockedText),
  };
}

/** Para saber si cambió algo, sin depender del orden de los servidores ni de las listas. */
export function canonicalDrafts(drafts: readonly McpDraft[]): string {
  return JSON.stringify(
    [...drafts]
      .map((draft) => ({
        name: draft.name.trim(),
        type: draft.type,
        kind: draft.kind,
        url: draft.url.trim(),
        headers: draft.headers
          .map((header) => [header.name.trim(), header.secretId, header.prefix])
          .sort(([a = ''], [b = '']) => a.localeCompare(b)),
        blocked: [...new Set(parseNames(draft.blockedText))].sort(compareText),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
}

/** Problemas que se pueden decir antes de enviar; el servidor vuelve a validar todo. */
export function draftProblems(drafts: readonly McpDraft[]): string[] {
  const problems: string[] = [];
  drafts.forEach((draft, index) => {
    const label = draft.name.trim() === '' ? `Servidor ${index + 1}` : draft.name.trim();
    if (draft.name.trim() === '') problems.push(`${label}: falta el nombre`);
    if (!draft.url.trim().startsWith('https://')) problems.push(`${label}: la URL debe ser https`);
    if (/[?#]/.test(draft.url)) {
      problems.push(
        `${label}: la URL no puede llevar ? ni #; el token va en un encabezado con secreto`,
      );
    }
    for (const header of draft.headers) {
      if (header.secretId === '') {
        problems.push(`${label}: elige el secreto del encabezado ${header.name || '(sin nombre)'}`);
      }
    }
    if (draft.kind === 'atlassian') {
      for (const problem of atlassianServerProblems({
        url: draft.url.trim(),
        headers: draft.headers.map((header) => ({
          name: header.name.trim(),
          prefix: header.prefix,
        })),
      })) {
        problems.push(`${label}: ${problem}`);
      }
    }
  });
  const names = drafts.map((draft) => draft.name.trim()).filter((name) => name !== '');
  for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i))) {
    problems.push(`El servidor "${name}" está repetido`);
  }
  return problems;
}

/**
 * Cambia el tipo de un servidor. Al pasar a Atlassian completa lo que falta (nombre, URL y un
 * encabezado Authorization con prefijo `Basic `) sin pisar lo que la persona ya escribió, salvo un
 * prefijo de Authorization que no valdría.
 */
export function applyKind(draft: McpDraft, kind: McpKind): McpDraft {
  if (kind === 'generic') return { ...draft, kind };
  const url = draft.url.trim();
  const headers = draft.headers.some(
    (header) => header.name.trim().toLowerCase() === 'authorization',
  )
    ? draft.headers.map((header) =>
        header.name.trim().toLowerCase() === 'authorization' &&
        header.prefix !== 'Basic ' &&
        header.prefix !== 'Bearer '
          ? { ...header, prefix: 'Basic ' }
          : header,
      )
    : [...draft.headers, { name: 'Authorization', secretId: '', prefix: 'Basic ' }];
  return {
    ...draft,
    kind,
    name: draft.name.trim() === '' ? 'jira' : draft.name,
    url: url === '' || url === 'https://' ? ATLASSIAN_MCP_DEFAULT_URL : draft.url,
    headers,
  };
}

/** ¿Se puede probar la conexión? Solo Atlassian, sin problemas que decir y con todos los secretos elegidos. */
export function canCheckMcp(draft: McpDraft): boolean {
  return (
    draft.kind === 'atlassian' && draftProblems([draft]).length === 0 && draft.headers.length > 0
  );
}

/** Lo que recibe `POST /api/mcp/check`: la URL y las referencias a secretos, nunca valores. */
export function mcpCheckRequest(draft: McpDraft): McpCheckRequest {
  return {
    url: draft.url.trim(),
    headers: draft.headers.map((header) => ({
      name: header.name.trim(),
      secretId: header.secretId,
      prefix: header.prefix,
    })),
  };
}

/** Agrega una herramienta a la lista de bloqueadas sin repetirla. */
export function addBlockedTool(draft: McpDraft, tool: string): McpDraft {
  const names = parseNames(draft.blockedText);
  if (names.includes(tool)) return draft;
  return { ...draft, blockedText: [...names, tool].join(', ') };
}

/** Por qué este correo y token no sirven para armar la credencial, o `null` si sirven. */
export function atlassianCredentialProblem(email: string, token: string): string | null {
  const mail = email.trim();
  const key = token.trim();
  if (mail === '' || key === '') return 'Escribe el correo y el token';
  if (!/^[^\s:@]+@[^\s:@]+$/.test(mail)) return 'El correo no parece válido';
  if (/\s/.test(key)) return 'El token no puede llevar espacios ni saltos de línea';
  return null;
}

/**
 * Valor del secreto para `Authorization: Basic …` con un API token personal de Atlassian:
 * base64 de `correo:token`. Es codificación, no cifrado: va directo a `/api/secrets`.
 */
export function atlassianBasicValue(email: string, token: string): string {
  const bytes = new TextEncoder().encode(`${email.trim()}:${token.trim()}`);
  return btoa(String.fromCharCode(...bytes));
}

/** Pone ese secreto en el encabezado `Authorization` con prefijo `Basic `, creándolo si falta. */
export function withBasicSecret(draft: McpDraft, secretId: string): McpDraft {
  const isAuth = (header: McpHeaderDraft) => header.name.trim().toLowerCase() === 'authorization';
  const headers = draft.headers.some(isAuth)
    ? draft.headers.map((header) =>
        isAuth(header) ? { ...header, secretId, prefix: 'Basic ' } : header,
      )
    : [...draft.headers, { name: 'Authorization', secretId, prefix: 'Basic ' }];
  return { ...draft, headers };
}
