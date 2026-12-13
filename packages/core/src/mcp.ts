import { compareText } from './text.js';
import { z } from 'zod';
import type { Engine } from './enums.js';

/*
 * Servidores MCP de un agente (solo remotos: `http` y `sse`). Lo que se guarda en una versión del
 * agente son referencias a secretos, nunca sus valores; el servidor los resuelve al reclamar el
 * trabajo y solo el runner los ve (`runnerMcpServerSchema`).
 *
 * Todo lo que llega aquí acaba en un archivo de configuración del motor y en argumentos de su
 * línea de comandos, así que los nombres son estrictos: nada que pueda leerse como opción, como
 * regla con patrón o como un segmento de URL.
 */

export const MCP_TYPES = ['http', 'sse'] as const;
export const mcpTypeSchema = z.enum(MCP_TYPES);
export type McpType = z.infer<typeof mcpTypeSchema>;

/**
 * Tipo de servidor. `atlassian` (Jira / Rovo MCP) activa validaciones propias al guardar y la
 * prueba de conexión; `generic` no valida nada extra.
 */
export const MCP_KINDS = ['generic', 'atlassian'] as const;
export const mcpKindSchema = z.enum(MCP_KINDS);
export type McpKind = z.infer<typeof mcpKindSchema>;

/** Único host al que el plano de control hace la prueba de conexión (con el token del secreto). */
export const ATLASSIAN_MCP_HOST = 'mcp.atlassian.com';
/** URL sugerida al elegir el tipo Atlassian. */
export const ATLASSIAN_MCP_DEFAULT_URL = `https://${ATLASSIAN_MCP_HOST}/v2/mcp`;
/** Prefijos válidos del encabezado `Authorization` de Atlassian: token personal o clave de cuenta de servicio. */
export const ATLASSIAN_AUTH_PREFIXES = ['Basic ', 'Bearer '] as const;

export const MCP_LIMITS = {
  maxServers: 10,
  maxHeaders: 10,
  maxBlockedTools: 100,
  maxUrlLength: 500,
  maxPrefixLength: 30,
} as const;

/** Carpeta y archivo del sandbox con la configuración MCP del motor. Fuera del repo y de los artefactos. */
export const SANDBOX_MCP_CONFIG_PATH = '/home/agent/.code-mill/mcp/mcp.json';
export const SANDBOX_MCP_CONFIG_DIR = '/home/agent/.code-mill/mcp';

/** Nombre del servidor: forma parte de `mcp__<servidor>__<herramienta>`, sin guion ni doble guion bajo. */
export const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const mcpServerName = z
  .string()
  .trim()
  .max(32)
  .regex(
    MCP_SERVER_NAME_PATTERN,
    'Nombre de servidor inválido: minúsculas, números y guion bajo simple, como figma o jira_cloud',
  );

/** Herramienta de un servidor MCP que se bloquea. */
export const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const mcpToolName = z
  .string()
  .trim()
  .regex(
    MCP_TOOL_NAME_PATTERN,
    'Nombre de herramienta inválido: letras, números, guion y guion bajo',
  );

/** Argumento completo de `--disallowedTools` para una herramienta MCP. */
export const MCP_BLOCKED_ARG_PATTERN =
  /^mcp__[a-z][a-z0-9_]{0,31}__[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
export const mcpBlockedToolArg = (server: string, tool: string): string =>
  `mcp__${server}__${tool}`;

/** Encabezados que el cliente HTTP fija por su cuenta: cambiarlos rompe la petición. */
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);
export const mcpHeaderName = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/, 'Nombre de encabezado inválido')
  .refine((name) => !RESERVED_HEADERS.has(name.toLowerCase()), 'Ese encabezado no se puede fijar');

/** Texto fijo antes del valor del secreto, como `Bearer `. Sin saltos de línea ni caracteres raros. */
const mcpHeaderPrefix = z
  .string()
  .max(MCP_LIMITS.maxPrefixLength)
  .regex(/^[A-Za-z0-9 _.-]*$/, 'Prefijo inválido');

/** URL del servidor: https, sin usuario ni contraseña incrustados. */
export const mcpUrlSchema = z
  .string()
  .trim()
  .max(MCP_LIMITS.maxUrlLength)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        url.username === '' &&
        url.password === '' &&
        // Un token en la URL se vería en claro en el panel: va en un encabezado con secreto.
        url.search === '' &&
        url.hash === ''
      );
    } catch {
      return false;
    }
  }, 'La URL debe ser https, sin usuario, contraseña, parámetros (?…) ni #: el token va en un encabezado con secreto')
  .refine((value) => !/[\s"\\]/.test(value), 'La URL tiene caracteres no admitidos');

export const mcpHeaderSchema = z.object({
  name: mcpHeaderName,
  /** Secreto cuyo valor va en el encabezado, detrás de `prefix`. */
  secretId: z.uuid(),
  prefix: mcpHeaderPrefix.default(''),
});

const sortedUnique = (items: string[]): string[] => [...new Set(items)].sort(compareText);

const mcpServerBase = z.object({
  name: mcpServerName,
  type: mcpTypeSchema,
  /** Las versiones guardadas antes de este campo no lo traen: se leen como `generic`. */
  kind: mcpKindSchema.default('generic'),
  url: mcpUrlSchema,
  headers: z.array(mcpHeaderSchema).max(MCP_LIMITS.maxHeaders).default([]),
  /** Herramientas del servidor que el motor no puede usar. Vacía: todas las que el servidor ofrezca. */
  blockedTools: z.array(mcpToolName).max(MCP_LIMITS.maxBlockedTools).default([]),
});

export const mcpServerSchema = mcpServerBase
  .superRefine((server, ctx) => {
    const seen = new Set<string>();
    for (const header of server.headers) {
      const key = header.name.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', message: `El encabezado "${header.name}" está repetido` });
      }
      seen.add(key);
    }
    if (server.kind === 'atlassian') {
      for (const problem of atlassianServerProblems(server)) {
        ctx.addIssue({ code: 'custom', message: problem });
      }
    }
  })
  .transform((server) => ({
    ...server,
    headers: [...server.headers].sort((a, b) => a.name.localeCompare(b.name)),
    blockedTools: sortedUnique(server.blockedTools),
  }));
export type McpServer = z.output<typeof mcpServerSchema>;
export type McpServerInput = z.input<typeof mcpServerSchema>;

/** ¿Es la URL del servidor MCP de Atlassian? (https, host exacto y puerto 443). */
export function isAtlassianMcpUrl(url: string): boolean {
  try {
    const { hostname, port } = mcpUrlHost(url);
    return new URL(url).protocol === 'https:' && hostname === ATLASSIAN_MCP_HOST && port === 443;
  } catch {
    return false;
  }
}

/**
 * Reglas de un servidor de tipo Atlassian, sin red: host exacto, un encabezado `Authorization`
 * con secreto y su prefijo `Basic ` o `Bearer `. Lista vacía si está bien.
 */
export function atlassianServerProblems(server: {
  url: string;
  headers: readonly { name: string; prefix: string }[];
}): string[] {
  const problems: string[] = [];
  if (!isAtlassianMcpUrl(server.url)) {
    problems.push(`Un servidor Atlassian debe usar el host ${ATLASSIAN_MCP_HOST} (puerto 443)`);
  }
  const auth = server.headers.find((header) => header.name.toLowerCase() === 'authorization');
  if (!auth) {
    problems.push('Un servidor Atlassian necesita un encabezado Authorization con un secreto');
  } else if (!(ATLASSIAN_AUTH_PREFIXES as readonly string[]).includes(auth.prefix)) {
    problems.push(
      'El prefijo de Authorization debe ser "Basic " (token personal en base64) o "Bearer " (clave de cuenta de servicio), con el espacio al final',
    );
  }
  return problems;
}

/** Los servidores de una versión: sin nombres repetidos y en orden, para compararlos. */
export const mcpServersSchema = z
  .array(mcpServerSchema)
  .max(MCP_LIMITS.maxServers)
  .superRefine((servers, ctx) => {
    const seen = new Set<string>();
    for (const server of servers) {
      if (seen.has(server.name)) {
        ctx.addIssue({ code: 'custom', message: `El servidor "${server.name}" está repetido` });
      }
      seen.add(server.name);
    }
  })
  .transform((servers) => [...servers].sort((a, b) => a.name.localeCompare(b.name)));

/** Lo que el motor recibe: los encabezados ya con su valor. Solo viaja del servidor al runner. */
export const runnerMcpServerSchema = z.object({
  name: mcpServerName,
  type: mcpTypeSchema,
  url: mcpUrlSchema,
  headers: z
    .array(
      z.object({
        name: mcpHeaderName,
        // Sin saltos de línea: el valor acaba en un encabezado HTTP.
        value: z
          .string()
          // Un secreto admite 8192 caracteres; el prefijo se suma.
          .max(8192 + MCP_LIMITS.maxPrefixLength)
          .regex(/^[^\r\n\0]*$/),
      }),
    )
    .max(MCP_LIMITS.maxHeaders),
  blockedTools: z.array(mcpToolName).max(MCP_LIMITS.maxBlockedTools),
});
export type RunnerMcpServer = z.infer<typeof runnerMcpServerSchema>;

/** Por qué un agente de este motor no puede llevar estos servidores, o `null` si puede. */
export function mcpEngineProblem(engine: Engine, servers: readonly unknown[]): string | null {
  if (servers.length > 0 && engine !== 'claude') {
    return 'Los servidores MCP solo funcionan con el motor Claude en esta versión';
  }
  return null;
}

/** Host (y puerto, si no es el 443 de https) de la URL de un servidor. */
export function mcpUrlHost(url: string): { hostname: string; port: number } {
  const parsed = new URL(url);
  return {
    hostname: parsed.hostname.toLowerCase(),
    port: parsed.port === '' ? 443 : Number(parsed.port),
  };
}

/**
 * ¿Cubre la lista de red del proyecto el host de este servidor? Una entrada es un host, con
 * comodín inicial (`*.example.com`) y puerto opcionales; sin puerto vale cualquiera.
 */
export function networkHostsAllow(allowed: readonly string[], url: string): boolean {
  const { hostname, port } = mcpUrlHost(url);
  return allowed.some((entry) => {
    const [pattern = '', entryPort] = entry.toLowerCase().split(':');
    if (entryPort !== undefined && Number(entryPort) !== port) return false;
    return pattern.startsWith('*.')
      ? hostname.endsWith(pattern.slice(1)) && hostname.length > pattern.length - 1
      : hostname === pattern;
  });
}

/** Servidores cuyo host no está en la lista de red del proyecto: nombre y host. */
export function mcpNetworkProblems(
  servers: readonly { name: string; url: string }[],
  allowedHosts: readonly string[],
): { name: string; host: string }[] {
  return servers
    .filter((server) => !networkHostsAllow(allowedHosts, server.url))
    .map((server) => ({ name: server.name, host: mcpUrlHost(server.url).hostname }));
}
