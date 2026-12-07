import { z } from 'zod';
import { mcpHeaderName, networkHostsAllow } from './mcp.js';

/*
 * APIs externas y parámetros de un agente.
 *
 * Una API externa es un host al que el agente llama con un token. Lo que se guarda en la versión
 * es la referencia al secreto, nunca su valor, y el valor tampoco entra al sandbox: el runner lo
 * registra en el proxy de `sbx` para ese sandbox y el motor solo recibe, en una variable de
 * entorno, un marcador que el proxy sustituye en el encabezado al salir hacia ese host.
 *
 * Los parámetros son pares nombre y valor sin secreto (el sitio de Jira, por ejemplo) que van al
 * prompt, después del rol.
 *
 * Host, encabezado y variable acaban como argumentos de `sbx` en el runner: son estrictos.
 */

export const EXTERNAL_API_LIMITS = {
  maxApis: 5,
  maxParameters: 20,
  maxParameterValueLength: 300,
  /** `sbx` no acepta un valor más corto: no lo distinguiría de texto corriente. */
  minSecretLength: 8,
} as const;

export const EXTERNAL_API_NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const externalApiName = z
  .string()
  .trim()
  .max(32)
  .regex(
    EXTERNAL_API_NAME_PATTERN,
    'Nombre de API inválido: minúsculas, números y guiones, como figma o mi-api',
  );

/** Hosts de los motores: sus credenciales las pone `sbx` y un agente no las sustituye. */
const ENGINE_HOST_SUFFIXES = [
  'anthropic.com',
  'claude.ai',
  'claude.com',
  'openai.com',
  'chatgpt.com',
];
export const EXTERNAL_API_HOST_PATTERN =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const externalApiHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    EXTERNAL_API_HOST_PATTERN,
    'Host inválido: un nombre exacto como api.figma.com, sin https://, comodín, puerto ni ruta',
  )
  .refine(
    (host) =>
      !ENGINE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`)),
    'Ese host es de un motor: sus credenciales no se configuran aquí',
  );

/** Variables que el sandbox o el motor ya usan: una API no puede pisarlas. */
const RESERVED_ENV = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'PWD',
  'OLDPWD',
  'TERM',
  'LANG',
  'TMPDIR',
  'IFS',
  'ENV',
  'BASH_ENV',
  'HOSTNAME',
  'EDITOR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
]);
const RESERVED_ENV_PREFIXES = [
  'ANTHROPIC_',
  'CLAUDE_',
  'OPENAI_',
  'CODEX_',
  'GIT_',
  'SSH_',
  'LD_',
  'DYLD_',
  'NODE_',
  'NPM_',
  'LC_',
  'XDG_',
  'SBX_',
  'DOCKER_',
];
export const EXTERNAL_API_ENV_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const externalApiEnv = z
  .string()
  .trim()
  .regex(
    EXTERNAL_API_ENV_PATTERN,
    'Variable inválida: mayúsculas, números y guion bajo, como FIGMA_TOKEN',
  )
  .refine(
    (name) =>
      !RESERVED_ENV.has(name) && !RESERVED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix)),
    'Esa variable está reservada para el sandbox o el motor',
  );

export const externalApiSchema = z.object({
  name: externalApiName,
  host: externalApiHost,
  /** Encabezado en el que el proxy pone el valor del secreto. */
  header: mcpHeaderName,
  secretId: z.uuid(),
  /** Variable de entorno en la que el motor encuentra el marcador. */
  env: externalApiEnv,
  /**
   * Skill de la misma versión que explica cómo usar la API. Es informativa: durante la ejecución
   * cualquier parte del agente puede usar la API.
   */
  skillId: z.uuid(),
});
export type ExternalApi = z.infer<typeof externalApiSchema>;
export type ExternalApiInput = z.input<typeof externalApiSchema>;

/** Las APIs de una versión: sin nombres ni variables repetidos y en orden, para compararlas. */
export const externalApisSchema = z
  .array(externalApiSchema)
  .max(EXTERNAL_API_LIMITS.maxApis)
  .superRefine((apis, ctx) => {
    const names = new Set<string>();
    const envs = new Set<string>();
    const targets = new Set<string>();
    for (const api of apis) {
      if (names.has(api.name)) {
        ctx.addIssue({ code: 'custom', message: `La API "${api.name}" está repetida` });
      }
      names.add(api.name);
      if (envs.has(api.env)) {
        ctx.addIssue({ code: 'custom', message: `La variable ${api.env} está repetida` });
      }
      envs.add(api.env);
      const target = `${api.host} ${api.header.toLowerCase()}`;
      if (targets.has(target)) {
        ctx.addIssue({
          code: 'custom',
          message: `Dos APIs usan el encabezado ${api.header} en ${api.host}`,
        });
      }
      targets.add(target);
    }
  })
  .transform((apis) =>
    [...apis]
      .map(({ name, host, header, secretId, env, skillId }) => ({
        name,
        host,
        header,
        secretId,
        env,
        skillId,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );

/** APIs cuya skill no está asignada en la misma versión: sus nombres. */
export function externalApiSkillProblems(
  apis: readonly { name: string; skillId: string }[],
  assignedSkillIds: readonly string[],
): string[] {
  const assigned = new Set(assignedSkillIds);
  return apis.filter((api) => !assigned.has(api.skillId)).map((api) => api.name);
}

/** APIs cuyo host no está en la lista de red del proyecto: nombre y host. */
export function externalApiNetworkProblems(
  apis: readonly { name: string; host: string }[],
  allowedHosts: readonly string[],
): { name: string; host: string }[] {
  return apis
    .filter((api) => !networkHostsAllow(allowedHosts, `https://${api.host}`))
    .map((api) => ({ name: api.name, host: api.host }));
}

/** Marcador que el motor ve en lugar del token. Lo genera el runner, uno por API y ejecución. */
export const EXTERNAL_API_PLACEHOLDER_PREFIX = 'cm-api-';
export const EXTERNAL_API_PLACEHOLDER_PATTERN = /^cm-api-[0-9a-f]{32}$/;

/** Lo que recibe el runner: la API con el valor del secreto. Solo viaja del servidor al runner. */
export const runnerExternalApiSchema = z.object({
  name: externalApiName,
  host: externalApiHost,
  header: mcpHeaderName,
  env: externalApiEnv,
  // Sin saltos de línea: el valor acaba en un encabezado HTTP.
  value: z
    .string()
    .min(EXTERNAL_API_LIMITS.minSecretLength)
    .max(8192)
    .regex(/^[^\r\n\0]*$/),
});
export type RunnerExternalApi = z.infer<typeof runnerExternalApiSchema>;

// ---------- Parámetros ----------

export const AGENT_PARAMETER_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

export const agentParameterSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(
      AGENT_PARAMETER_NAME_PATTERN,
      'Nombre de parámetro inválido: minúsculas, números y guion bajo, como sitio_jira',
    ),
  /** Una línea, sin secretos: se ve en el panel y va al prompt. */
  value: z
    .string()
    .trim()
    .min(1, 'El valor de un parámetro no puede estar vacío')
    .max(EXTERNAL_API_LIMITS.maxParameterValueLength)
    // Una sola línea y sin caracteres de control.
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'El valor de un parámetro va en una sola línea'),
});
export type AgentParameter = z.infer<typeof agentParameterSchema>;

/** Los parámetros de una versión: sin nombres repetidos y en orden, para compararlos. */
export const agentParametersSchema = z
  .array(agentParameterSchema)
  .max(EXTERNAL_API_LIMITS.maxParameters)
  .superRefine((parameters, ctx) => {
    const seen = new Set<string>();
    for (const parameter of parameters) {
      if (seen.has(parameter.name)) {
        ctx.addIssue({ code: 'custom', message: `El parámetro "${parameter.name}" está repetido` });
      }
      seen.add(parameter.name);
    }
  })
  .transform((parameters) =>
    [...parameters]
      .map(({ name, value }) => ({ name, value }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
