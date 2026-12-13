import { MCP_TOOL_NAME_PATTERN, type McpCheckResponse, compareText } from '@code-mill/core';

/*
 * Prueba de conexión de un servidor MCP remoto (HTTP transmisible): `initialize`, `tools/list` y,
 * si el servidor la ofrece, una llamada de solo lectura (`READ_PROBE_TOOL`), porque un token sin
 * alcances puede listar herramientas y no poder usar ninguna. Solo se usa con `mcp.atlassian.com`, y quien llama ya validó el host.
 *
 * Lo que sale de aquí va a la API y al panel, así que nada de lo que devuelve Atlassian se copia
 * tal cual: los mensajes son texto fijo por estado y solo pasan el nombre del servidor y los
 * nombres de herramientas, ya filtrados. Con `redirect: 'error'` el encabezado `Authorization`
 * no se reenvía a otro host.
 */

export const MCP_CHECK_TIMEOUT_MS = 15_000;
export const MCP_CHECK_MAX_BODY_BYTES = 1_000_000;
const MAX_TOOLS = 200;
/** Lectura sin parámetros: los sitios a los que llega el token. No se devuelve su resultado. */
const READ_PROBE_TOOL = 'getAccessibleAtlassianResources';
/** Un error de la herramienta que habla de permisos; cualquier otro no invalida la conexión. */
const DENIED_PATTERN = /scope|unauthori[sz]ed|forbidden|permission|\b40[13]\b/i;

export interface McpCheckInput {
  fetch: typeof fetch;
  url: string;
  /** Encabezados ya resueltos (`Authorization: Basic …`). Nunca se devuelven ni se registran. */
  headers: Record<string, string>;
}

const MESSAGES: Record<McpCheckResponse['status'], string> = {
  ok: 'Conexión correcta: el servidor aceptó el token.',
  unauthorized:
    'Atlassian rechazó el token (401). Revisa el secreto, el prefijo (Basic o Bearer) y que un admin de tu organización haya habilitado la autenticación por API token para el servidor MCP.',
  forbidden:
    'Atlassian respondió 403: el token es válido pero no tiene permiso para usar el servidor MCP.',
  cannot_read:
    'El token conecta, pero Atlassian no le deja usar las herramientas. Crea un API token con alcances (aplicación «Atlassian MCP») con permisos de lectura.',
  unreachable: 'No se pudo conectar con el servidor MCP (red, tiempo agotado o redirección).',
  bad_response:
    'El servidor respondió, pero no con una respuesta MCP válida. Revisa la URL (por ejemplo /v2/mcp).',
};

function result(
  status: McpCheckResponse['status'],
  extra: Partial<Pick<McpCheckResponse, 'httpStatus' | 'serverName' | 'tools'>> = {},
): McpCheckResponse {
  return {
    ok: status === 'ok',
    status,
    httpStatus: extra.httpStatus ?? null,
    serverName: extra.serverName ?? null,
    tools: extra.tools ?? [],
    message: MESSAGES[status],
  };
}

/** Lee el cuerpo hasta un tope; `null` si lo pasa. */
async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  if (!response.body) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** El cuerpo de una respuesta MCP: JSON o un flujo SSE con líneas `data:`. */
function parseRpc(text: string, contentType: string): Rpc | null {
  const candidates = contentType.includes('text/event-stream')
    ? text
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
    : [text];
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isObject(parsed) && ('result' in parsed || 'error' in parsed)) return parsed;
    } catch {
      // Una línea que no es JSON: se sigue con la siguiente.
    }
  }
  return null;
}

interface Rpc {
  result?: unknown;
  error?: unknown;
}
interface InitResult {
  serverInfo?: { name?: unknown } | null;
}
interface ListResult {
  tools?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type Step =
  { ok: true; rpc: Rpc; sessionId: string | null } | { ok: false; outcome: McpCheckResponse };

async function post(input: McpCheckInput, body: unknown, sessionId: string | null): Promise<Step> {
  let response: Response;
  try {
    response = await input.fetch(input.url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(MCP_CHECK_TIMEOUT_MS),
      headers: {
        ...input.headers,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...(sessionId === null ? {} : { 'mcp-session-id': sessionId }),
      },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, outcome: result('unreachable') };
  }
  const httpStatus = response.status;
  if (httpStatus === 401) return { ok: false, outcome: result('unauthorized', { httpStatus }) };
  if (httpStatus === 403) return { ok: false, outcome: result('forbidden', { httpStatus }) };
  if (httpStatus < 200 || httpStatus >= 300) {
    return { ok: false, outcome: result('bad_response', { httpStatus }) };
  }
  let text: string | null;
  try {
    text = await readCapped(response, MCP_CHECK_MAX_BODY_BYTES);
  } catch {
    return { ok: false, outcome: result('unreachable', { httpStatus }) };
  }
  if (text === null) return { ok: false, outcome: result('bad_response', { httpStatus }) };
  const rpc = parseRpc(text, response.headers.get('content-type') ?? '');
  if (!rpc || 'error' in rpc) return { ok: false, outcome: result('bad_response', { httpStatus }) };
  return { ok: true, rpc, sessionId: response.headers.get('mcp-session-id') ?? sessionId };
}

/** Texto corto y sin caracteres de control, para mostrarlo en el panel. */
function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned === '' ? null : cleaned.slice(0, 100);
}

export async function checkAtlassianMcp(input: McpCheckInput): Promise<McpCheckResponse> {
  const init = await post(
    input,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'code-mill', version: '1' },
      },
    },
    null,
  );
  if (!init.ok) return init.outcome;
  const initResult = isObject(init.rpc.result) ? (init.rpc.result as InitResult) : undefined;
  const serverName = cleanName(initResult?.serverInfo?.name);

  // El protocolo pide avisar que el cliente terminó de iniciar; un fallo aquí no invalida la prueba.
  await post(input, { jsonrpc: '2.0', method: 'notifications/initialized' }, init.sessionId).catch(
    () => undefined,
  );

  const list = await post(
    input,
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    init.sessionId,
  );
  if (!list.ok) return { ...list.outcome, serverName: list.outcome.serverName ?? serverName };
  const listResult = isObject(list.rpc.result) ? (list.rpc.result as ListResult) : undefined;
  const rawTools = listResult?.tools;
  if (!Array.isArray(rawTools)) return result('bad_response', { serverName });
  const tools = [
    ...new Set(
      rawTools
        .map((tool: unknown) => (isObject(tool) ? cleanName(tool.name) : null))
        .filter((name): name is string => name !== null && MCP_TOOL_NAME_PATTERN.test(name)),
    ),
  ]
    .sort(compareText)
    .slice(0, MAX_TOOLS);

  if (tools.includes(READ_PROBE_TOOL)) {
    const probe = await post(
      input,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: READ_PROBE_TOOL, arguments: {} },
      },
      init.sessionId,
    );
    if (!probe.ok) return { ...probe.outcome, serverName, tools };
    if (isDenied(probe.rpc.result)) {
      return result('cannot_read', { httpStatus: 200, serverName, tools });
    }
  }
  return result('ok', { httpStatus: 200, serverName, tools });
}

/** ¿La herramienta respondió con un error de permisos? Su texto solo se mira, no se devuelve. */
function isDenied(value: unknown): boolean {
  return (
    isObject(value) && value.isError === true && DENIED_PATTERN.test(JSON.stringify(value.content))
  );
}
