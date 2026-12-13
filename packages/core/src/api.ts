import { compareText } from './text.js';
import { z } from 'zod';
import {
  auditLogEntrySchema,
  flowSchema,
  projectRepoSchema,
  projectSchema,
  projectSlackChannelSchema,
  projectSlackUserSchema,
  secretSchema,
  skillSchema,
  userSchema,
} from './entities.js';
import {
  DEFAULT_GIT_AUTHOR,
  DEFAULT_PROTECTED_PATHS,
  forbiddenBranchesSchema,
  forbiddenCommitPrefixesSchema,
  projectBranchSchema,
  projectRepoNameSchema,
  protectedPathsSchema,
  gitAuthorEmailSchema,
  gitAuthorNameSchema,
} from './branches.js';
import {
  ENGINE_PROFILE_PATTERN,
  engineSchema,
  projectRepoKindSchema,
  userRoleSchema,
} from './enums.js';
import {
  mcpHeaderSchema,
  mcpKindSchema,
  mcpServersSchema,
  mcpTypeSchema,
  mcpUrlSchema,
} from './mcp.js';
import { agentParametersSchema, externalApisSchema } from './external-apis.js';
import { FLOW_STEP_KEY_PATTERN, flowDefinitionSchema, flowProblemSchema } from './flows.js';

/*
 * Cuerpos de petición y respuesta de la API del panel. Los usan el servidor para validar lo que
 * recibe y el panel para validar lo que le llega.
 */

/** Cabecera en la que el panel envía el token CSRF en toda petición que modifica datos. */
export const CSRF_HEADER = 'x-csrf-token';

/** Códigos de error que el panel distingue. El texto de `error` es para mostrar a la persona. */
export const API_ERROR_CODES = [
  'invalid_request',
  'invalid_credentials',
  'too_many_attempts',
  'unauthenticated',
  'csrf',
  'forbidden',
  'not_found',
  'conflict',
  'last_admin',
  'internal',
] as const;
export const apiErrorSchema = z.object({
  error: z.string(),
  code: z.enum(API_ERROR_CODES).optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

// ---------- Sesión ----------

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;

const email = z.string().trim().max(254).pipe(z.email());
const newPassword = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`)
  .max(PASSWORD_MAX_LENGTH);

export const loginRequestSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** Un proyecto que la persona puede abrir, con su rol en él. Un superadmin es `admin` en todos. */
export const userProjectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  active: z.boolean(),
  role: userRoleSchema,
});
export type UserProject = z.infer<typeof userProjectSchema>;

/** Respuesta de iniciar sesión y de consultar la sesión vigente. */
export const sessionResponseSchema = z.object({
  user: userSchema,
  /** Proyectos de la persona, por nombre. */
  projects: z.array(userProjectSchema),
  csrfToken: z.string().min(1),
  expiresAt: z.coerce.date(),
});
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

/** `GET /api/auth/me`: quién soy, si soy superadmin y qué proyectos tengo. */
export const meResponseSchema = z.object({
  user: userSchema,
  isSuperadmin: z.boolean(),
  projects: z.array(userProjectSchema),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

// ---------- Usuarios ----------

export const createUserRequestSchema = z.object({
  email,
  name: z.string().trim().max(120).default(''),
  password: newPassword,
  /** Crea proyectos y usuarios y entra como admin a todos los proyectos. */
  isSuperadmin: z.boolean().default(false),
});
export type CreateUserRequest = z.input<typeof createUserRequestSchema>;

export const updateUserRequestSchema = z
  .object({
    isSuperadmin: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => value.isSuperadmin !== undefined || value.active !== undefined, {
    error: 'Indica isSuperadmin o active',
  });
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

/** Restablecer la contraseña de un usuario: la misma regla que al crearlo. */
export const resetPasswordRequestSchema = z.object({ password: newPassword });
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>;

export const userResponseSchema = z.object({ user: userSchema });
export const userListResponseSchema = z.object({ users: z.array(userSchema) });
export type UserListResponse = z.infer<typeof userListResponseSchema>;

// ---------- Miembros de un proyecto ----------

/** Una persona con acceso a un proyecto. Sin `password_hash` ni nada de su sesión. */
export const projectMemberViewSchema = z.object({
  userId: z.uuid(),
  email: z.string(),
  name: z.string(),
  active: z.boolean(),
  role: userRoleSchema,
  createdAt: z.coerce.date(),
});
export type ProjectMemberView = z.infer<typeof projectMemberViewSchema>;

export const projectMemberListResponseSchema = z.object({
  members: z.array(projectMemberViewSchema),
});
export type ProjectMemberListResponse = z.infer<typeof projectMemberListResponseSchema>;

export const projectMemberResponseSchema = z.object({ member: projectMemberViewSchema });

export const putProjectMemberRequestSchema = z.object({ role: userRoleSchema });
export type PutProjectMemberRequest = z.infer<typeof putProjectMemberRequestSchema>;

/**
 * Agregar a alguien por su correo exacto: es la manera en que un admin de proyecto, que no ve la
 * lista global de usuarios, suma a una persona que ya tiene cuenta.
 */
export const addProjectMemberRequestSchema = z.object({ email, role: userRoleSchema });
export type AddProjectMemberRequest = z.infer<typeof addProjectMemberRequestSchema>;

// ---------- Auditoría de un proyecto ----------

export const AUDIT_PAGE_SIZE = 100;

export const auditListQuerySchema = z.object({
  /** Solo entradas anteriores a este id (la lista va de la más nueva a la más vieja). */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_SIZE).default(AUDIT_PAGE_SIZE),
});

export const auditListResponseSchema = z.object({ entries: z.array(auditLogEntrySchema) });
export type AuditListResponse = z.infer<typeof auditListResponseSchema>;

// ---------- Proyectos ----------

/** Nombre de un proyecto. Acaba también como carpeta en el host (evidencias, recetas). */
export const PROJECT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const projectName = z
  .string()
  .trim()
  .regex(
    PROJECT_NAME_PATTERN,
    'El nombre solo admite letras sin acento, números, punto, guion y guion bajo',
  );

/**
 * URL de un repo git remoto. Solo https, ssh y la forma `git@host:ruta`: nada que git pueda
 * tomar por una opción, una ruta local o un transporte que ejecute comandos.
 */
export const projectRepoUrlSchema = z
  .string()
  .trim()
  .max(500)
  .regex(
    /^(https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[A-Za-z0-9._~/-]+|ssh:\/\/([A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+(:\d+)?\/[A-Za-z0-9._~/-]+|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+)$/,
    'Usa una URL https://, ssh:// o git@host:ruta',
  );

/**
 * Nombre de un perfil de cuenta de git del runner (`RUNNER_GIT_ACCOUNTS`). Es solo un nombre: la
 * llave vive en el host del runner y nunca pasa por el plano de control. Empieza por una letra
 * minúscula, así que no se lee como opción.
 */
export const GIT_ACCOUNT_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const gitAccountSchema = z
  .string()
  .trim()
  .regex(
    GIT_ACCOUNT_PATTERN,
    'La cuenta de git empieza por una letra minúscula y solo lleva minúsculas, números y guiones (32 como mucho)',
  );

/** Nombre de un perfil de suscripción de IA del runner; ver `ENGINE_PROFILE_PATTERN`. */
export const engineProfileSchema = z
  .string()
  .trim()
  .regex(
    ENGINE_PROFILE_PATTERN,
    'El perfil de IA empieza por una letra minúscula y solo lleva minúsculas, números y guiones (32 como mucho)',
  );

/** `true` si la URL del repo es ssh (`ssh://…` o `usuario@host:ruta`), la única que usa una llave. */
export function isSshRepoUrl(repoUrl: string): boolean {
  return /^(ssh:\/\/|[A-Za-z0-9._-]+@)/.test(repoUrl.trim());
}

/**
 * Problema de combinar una URL con una cuenta de git, o `null`. Un perfil es una llave SSH: con
 * una URL https no tendría efecto, así que se rechaza en vez de ignorarlo en silencio.
 */
export function gitAccountProblem(repoUrl: string, gitAccount: string | null): string | null {
  if (gitAccount === null || isSshRepoUrl(repoUrl)) return null;
  return 'Una cuenta de git solo se usa con una URL ssh (ssh:// o git@host:ruta): con https no tendría efecto';
}

/** Nombre del repo con el que nace un proyecto, y el del repo de un proyecto anterior a varios repos. */
export const DEFAULT_PROJECT_REPO_NAME = 'principal';

/** Repos por proyecto, activos o no. Todos acaban en la carpeta de referencia de cada sandbox. */
export const MAX_PROJECT_REPOS = 20;

/** Host de red, con comodín inicial y puerto opcionales: `api.example.com`, `*.example.com:443`. */
export const networkHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?(:\d{1,5})?$/,
    'Host inválido: usa algo como api.example.com o *.example.com',
  );

export const createProjectRequestSchema = z
  .object({
    name: projectName,
    /** Nombre de su repo principal. Los demás repos se agregan después, uno por uno. */
    repoName: projectRepoNameSchema.default(DEFAULT_PROJECT_REPO_NAME),
    repoUrl: projectRepoUrlSchema,
    defaultBranch: projectBranchSchema.default('main'),
    defaultEngine: engineSchema.default('claude'),
    allowedNetworkHosts: z.array(networkHostSchema).max(100).default([]),
    /** Branches a los que el runner nunca sube, además del branch base. */
    forbiddenBranches: forbiddenBranchesSchema.default([]),
    /** Rutas que un commit subido por el runner no puede tocar. */
    protectedPaths: protectedPathsSchema.default([...DEFAULT_PROTECTED_PATHS]),
    /** Prefijos que el asunto de un commit subido por el runner no puede tener. */
    forbiddenCommitPrefixes: forbiddenCommitPrefixesSchema.default([]),
    /** Autor (y committer) de los commits que hace un agente dentro del sandbox. */
    gitAuthorName: gitAuthorNameSchema.default(DEFAULT_GIT_AUTHOR.name),
    gitAuthorEmail: gitAuthorEmailSchema.default(DEFAULT_GIT_AUTHOR.email),
    /** Perfil de cuenta de git del runner. `null`: la configuración de git por defecto del host. */
    gitAccount: gitAccountSchema.nullable().default(null),
    /** Perfil de suscripción de IA del runner. `null`: el login global de `sbx` del host. */
    engineProfile: engineProfileSchema.nullable().default(null),
  })
  .superRefine((value, ctx) => {
    const problem = gitAccountProblem(value.repoUrl, value.gitAccount);
    if (problem !== null) ctx.addIssue({ code: 'custom', path: ['gitAccount'], message: problem });
  });
export type CreateProjectRequest = z.input<typeof createProjectRequestSchema>;

export const updateProjectRequestSchema = z
  .object({
    name: projectName,
    defaultEngine: engineSchema,
    allowedNetworkHosts: z.array(networkHostSchema).max(100),
    gitAuthorName: gitAuthorNameSchema,
    gitAuthorEmail: gitAuthorEmailSchema,
    /** `null` lo quita: el proyecto vuelve al login global del host. */
    engineProfile: engineProfileSchema.nullable(),
    active: z.boolean(),
  })
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: 'No hay ningún cambio',
  });
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

// Los repos de un proyecto. Son datos del proyecto en sí: los cambia un superadmin.

export const createProjectRepoRequestSchema = z
  .object({
    name: projectRepoNameSchema,
    kind: projectRepoKindSchema.default('work'),
    repoUrl: projectRepoUrlSchema,
    defaultBranch: projectBranchSchema.default('main'),
    forbiddenBranches: forbiddenBranchesSchema.default([]),
    protectedPaths: protectedPathsSchema.default([...DEFAULT_PROTECTED_PATHS]),
    forbiddenCommitPrefixes: forbiddenCommitPrefixesSchema.default([]),
    /** Perfil de cuenta de git del runner. `null`: la configuración de git por defecto del host. */
    gitAccount: gitAccountSchema.nullable().default(null),
  })
  .superRefine((value, ctx) => {
    const problem = gitAccountProblem(value.repoUrl, value.gitAccount);
    if (problem !== null) ctx.addIssue({ code: 'custom', path: ['gitAccount'], message: problem });
  });
export type CreateProjectRepoRequest = z.input<typeof createProjectRepoRequestSchema>;

export const updateProjectRepoRequestSchema = z
  .object({
    name: projectRepoNameSchema,
    kind: projectRepoKindSchema,
    repoUrl: projectRepoUrlSchema,
    defaultBranch: projectBranchSchema,
    forbiddenBranches: forbiddenBranchesSchema,
    protectedPaths: protectedPathsSchema,
    forbiddenCommitPrefixes: forbiddenCommitPrefixesSchema,
    /** `null` la quita. Que case con la URL lo comprueba el servidor con la fila completa. */
    gitAccount: gitAccountSchema.nullable(),
    /** Solo `true`: este repo pasa a ser el principal y el anterior deja de serlo. */
    isDefault: z.literal(true),
    active: z.boolean(),
  })
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: 'No hay ningún cambio',
  });
export type UpdateProjectRepoRequest = z.infer<typeof updateProjectRepoRequestSchema>;

export const projectRepoResponseSchema = z.object({ repo: projectRepoSchema });
export type ProjectRepoResponse = z.infer<typeof projectRepoResponseSchema>;

export const addSlackChannelRequestSchema = z.object({
  slackChannelId: z
    .string()
    .trim()
    .regex(/^[CG][A-Z0-9]{6,20}$/, 'El identificador de canal se ve como C0123ABCDEF'),
  name: z.string().trim().max(80).optional(),
});
export type AddSlackChannelRequest = z.infer<typeof addSlackChannelRequestSchema>;

export const addSlackUserRequestSchema = z.object({
  slackUserId: z
    .string()
    .trim()
    .regex(/^[UW][A-Z0-9]{6,20}$/, 'El identificador de usuario se ve como U0123ABCDEF'),
  name: z.string().trim().max(80).optional(),
});
export type AddSlackUserRequest = z.infer<typeof addSlackUserRequestSchema>;

export const projectListResponseSchema = z.object({
  projects: z.array(
    projectSchema.extend({
      slackChannelCount: z.number().int(),
      slackUserCount: z.number().int(),
      repoCount: z.number().int(),
      /** Su repo principal. `null` solo si la base quedó sin él, que no debería pasar. */
      defaultRepo: projectRepoSchema
        .pick({ name: true, repoUrl: true, defaultBranch: true })
        .nullable(),
    }),
  ),
});
export const projectDetailResponseSchema = z.object({
  project: projectSchema,
  /** Todos sus repos, el principal primero. */
  repos: z.array(projectRepoSchema),
  slackChannels: z.array(projectSlackChannelSchema),
  slackUsers: z.array(projectSlackUserSchema),
});
export type ProjectDetailResponse = z.infer<typeof projectDetailResponseSchema>;

// ---------- Skills ----------

export const skillFileInputSchema = z.object({
  path: z.string(),
  /** Contenido en base64. Si falta, el archivo se copia tal cual de la versión vigente. */
  contentBase64: z
    .string()
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'contentBase64 no es base64')
    .optional(),
});
export type SkillFileInput = z.infer<typeof skillFileInputSchema>;

export const saveSkillRequestSchema = z.object({
  skillMd: z.string().min(1),
  files: z.array(skillFileInputSchema).default([]),
});
export type SaveSkillRequest = z.input<typeof saveSkillRequestSchema>;

export const restoreSkillRequestSchema = z.object({ version: z.number().int().min(1) });

export const skillSummarySchema = skillSchema.extend({
  latestVersion: z.number().int(),
  /** Agentes cuya versión vigente usa esta skill. */
  agentCount: z.number().int(),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;

export const skillVersionInfoSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  createdAt: z.coerce.date(),
  /** Correo de quien la guardó; `null` si vino de los datos iniciales o el usuario ya no existe. */
  createdByEmail: z.string().nullable(),
  fileCount: z.number().int(),
});
export type SkillVersionInfo = z.infer<typeof skillVersionInfoSchema>;

export const skillVersionContentSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  createdAt: z.coerce.date(),
  skillMd: z.string(),
  files: z.array(
    z.object({
      path: z.string(),
      sizeBytes: z.number().int(),
      sha256: z.string(),
      /** Contenido si es texto y no es enorme; `null` para binarios. */
      text: z.string().nullable(),
    }),
  ),
});
export type SkillVersionContent = z.infer<typeof skillVersionContentSchema>;

export const skillAgentUsageSchema = z.object({
  agentId: z.uuid(),
  agentName: z.string(),
  agentVersion: z.number().int(),
  /** Versión de la skill que el agente tiene fijada; `null` si usa "la última". */
  pinnedVersion: z.number().int().nullable(),
});

export const skillListResponseSchema = z.object({ skills: z.array(skillSummarySchema) });
export const skillDetailResponseSchema = z.object({
  skill: skillSchema,
  versions: z.array(skillVersionInfoSchema),
  current: skillVersionContentSchema,
  agents: z.array(skillAgentUsageSchema),
});
export type SkillDetailResponse = z.infer<typeof skillDetailResponseSchema>;

export const skillSaveResponseSchema = z.object({
  skill: skillSchema,
  version: z.number().int(),
  /** `true` si la skill no existía (solo puede pasar al crear o importar). */
  created: z.boolean(),
});
export type SkillSaveResponse = z.infer<typeof skillSaveResponseSchema>;

// ---------- Secretos ----------

const secretName = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/,
    'El nombre solo admite letras sin acento, números, punto, guion y guion bajo',
  );
/** Se recorta: al pegar un token suelen colarse espacios o un salto de línea. */
const secretValue = z.string().trim().min(1, 'El valor no puede estar vacío').max(8192);

export const createSecretRequestSchema = z.object({ name: secretName, value: secretValue });
export type CreateSecretRequest = z.infer<typeof createSecretRequestSchema>;
export const rotateSecretRequestSchema = z.object({ value: secretValue });

/** Un secreto tal como sale de la API: nunca el valor, solo sus últimos caracteres. */
export const secretSummarySchema = secretSchema.extend({
  /** Agentes que lo usan para conectarse a Slack. */
  usedBy: z.array(z.object({ agentId: z.uuid(), agentName: z.string() })),
});
export type SecretSummary = z.infer<typeof secretSummarySchema>;
export const secretListResponseSchema = z.object({ secrets: z.array(secretSummarySchema) });
export const secretResponseSchema = z.object({ secret: secretSchema });

// ---------- Agentes ----------

export const AGENT_LIMITS = {
  minDurationSeconds: 30,
  maxDurationSeconds: 4 * 60 * 60,
  maxTurns: 500,
} as const;

/**
 * Nombre de una herramienta del motor que se puede bloquear. Va a `--disallowedTools` de Claude
 * como argumento: solo letras, números y guion bajo, sin comas, espacios, paréntesis ni guion
 * inicial, así que no puede leerse como opción ni como una regla con patrón (`Bash(git *)`).
 */
export const ENGINE_TOOL_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;

export const engineToolNameSchema = z
  .string()
  .trim()
  .regex(
    ENGINE_TOOL_NAME_PATTERN,
    'Nombre de herramienta inválido: letras, números y guion bajo, como WebSearch',
  );

/**
 * Herramientas propias de Claude Code que actúan con la cuenta de Claude del host o salen por el
 * proveedor sin pasar por la lista de red. Son las candidatas a bloquear; el panel las sugiere.
 */
export const CLAUDE_HOST_ACCOUNT_TOOLS = [
  'WebSearch',
  'WebFetch',
  'RemoteTrigger',
  'CronCreate',
  'Workflow',
  'PushNotification',
  'DesignSync',
] as const;

/** Herramientas bloqueadas de una versión de agente: sin repetir y en orden, para compararlas. */
export const disallowedToolsSchema = z
  .array(engineToolNameSchema)
  .max(50)
  .transform((tools) => [...new Set(tools)].sort(compareText));

const agentName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'El nombre solo admite minúsculas, números y guiones');

/** Lo que se versiona de un agente. */
export const agentVersionInputSchema = z.object({
  engine: engineSchema,
  /** Se pasa al CLI del motor como argumento: nada que pueda leerse como una opción. */
  model: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/, 'Nombre de modelo inválido'),
  rolePrompt: z.string().min(1, 'El prompt de rol no puede estar vacío').max(100_000),
  maxDurationSeconds: z
    .number()
    .int()
    .min(AGENT_LIMITS.minDurationSeconds)
    .max(AGENT_LIMITS.maxDurationSeconds),
  maxTurns: z.number().int().min(1).max(AGENT_LIMITS.maxTurns),
  /**
   * Herramientas del motor que esta versión no puede usar. Vacía (lo que se asume si no viene):
   * todas permitidas. Solo aplica a Claude; Codex no tiene un equivalente por herramienta.
   */
  disallowedTools: disallowedToolsSchema.default([]),
  /** Servidores MCP remotos. Solo con Claude. Vacía (lo que se asume si no viene): ninguno. */
  mcpServers: mcpServersSchema.default([]),
  /**
   * APIs externas: host, encabezado, secreto, variable y la skill que la usa (que debe estar
   * asignada en esta versión). Vacía (lo que se asume si no viene): ninguna.
   */
  externalApis: externalApisSchema.default([]),
  /** Parámetros no secretos que van al prompt. Vacía (lo que se asume si no viene): ninguno. */
  parameters: agentParametersSchema.default([]),
  skills: z
    .array(
      z.object({
        skillId: z.uuid(),
        /** Versión fijada, o `null` para "la última al crear la ejecución". */
        version: z.number().int().min(1).nullable(),
      }),
    )
    .max(50)
    .default([]),
});
export type AgentVersionInput = z.input<typeof agentVersionInputSchema>;

export const createAgentRequestSchema = agentVersionInputSchema.extend({
  name: agentName,
  description: z.string().trim().max(500).default(''),
});
export type CreateAgentRequest = z.input<typeof createAgentRequestSchema>;

/** Lo que no se versiona: identidad, si está activo y la conexión con Slack. */
export const updateAgentRequestSchema = z
  .object({
    name: agentName,
    description: z.string().trim().max(500),
    active: z.boolean(),
    slackBotTokenSecretId: z.uuid().nullable(),
    slackAppTokenSecretId: z.uuid().nullable(),
    /** Flujo asignado, o `null` para quitarlo. */
    flowId: z.uuid().nullable(),
    /** Repo del proyecto sobre el que trabaja, o `null` para volver al principal. */
    repoId: z.uuid().nullable(),
  })
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: 'No hay ningún cambio',
  });
export type UpdateAgentRequest = z.infer<typeof updateAgentRequestSchema>;

export const restoreAgentRequestSchema = z.object({ version: z.number().int().min(1) });

const secretRefSchema = z.object({ id: z.uuid(), name: z.string() });

export const agentVersionContentSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  createdAt: z.coerce.date(),
  createdByEmail: z.string().nullable(),
  engine: engineSchema,
  model: z.string(),
  rolePrompt: z.string(),
  maxDurationSeconds: z.number().int(),
  maxTurns: z.number().int(),
  disallowedTools: z.array(z.string()),
  mcpServers: mcpServersSchema,
  externalApis: externalApisSchema,
  parameters: agentParametersSchema,
  skills: z.array(
    z.object({
      skillId: z.uuid(),
      skillName: z.string(),
      pinnedVersion: z.number().int().nullable(),
    }),
  ),
});
export type AgentVersionContent = z.infer<typeof agentVersionContentSchema>;

/** Identidad de un agente. Los secretos de Slack salen como referencia (id y nombre), nunca su valor. */
export const agentInfoSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  active: z.boolean(),
  slackBotTokenSecret: secretRefSchema.nullable(),
  slackAppTokenSecret: secretRefSchema.nullable(),
  /** Flujo asignado. Puede estar inactivo: se desactivó después de asignarlo. */
  flow: z.object({ id: z.uuid(), name: z.string(), active: z.boolean() }).nullable(),
  /**
   * Repo asignado. `null`: trabaja sobre el principal del proyecto. Puede haber quedado inactivo
   * o de referencia después de asignarlo: entonces sus ejecuciones no arrancan y lo dicen.
   */
  repo: z
    .object({ id: z.uuid(), name: z.string(), kind: projectRepoKindSchema, active: z.boolean() })
    .nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type AgentInfo = z.infer<typeof agentInfoSchema>;

export const agentListResponseSchema = z.object({
  agents: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      description: z.string(),
      active: z.boolean(),
      version: z.number().int(),
      engine: engineSchema,
      model: z.string(),
      skillCount: z.number().int(),
      /** Tiene los dos tokens de Slack asignados. */
      slackConfigured: z.boolean(),
      /** Nombre del flujo asignado, o `null`. */
      flowName: z.string().nullable(),
      /** Nombre del repo asignado, o `null`: trabaja sobre el principal del proyecto. */
      repoName: z.string().nullable(),
    }),
  ),
});

export const agentDetailResponseSchema = z.object({
  agent: agentInfoSchema,
  current: agentVersionContentSchema,
  versions: z.array(
    z.object({
      id: z.uuid(),
      version: z.number().int(),
      createdAt: z.coerce.date(),
      createdByEmail: z.string().nullable(),
    }),
  ),
});
export type AgentDetailResponse = z.infer<typeof agentDetailResponseSchema>;

export const agentSaveResponseSchema = z.object({ agentId: z.uuid(), version: z.number().int() });

/** Lo que recibiría una ejecución lanzada ahora con este agente. */
export const agentPreviewResponseSchema = z.object({
  agentVersion: z.number().int(),
  engine: engineSchema,
  model: z.string(),
  maxDurationSeconds: z.number().int(),
  maxTurns: z.number().int(),
  /** Herramientas que el motor no podrá usar. Con Codex no se aplican. */
  disallowedTools: z.array(z.string()),
  /** Servidores MCP que tendría el motor. Los encabezados salen solo por nombre, sin secretos. */
  mcpServers: z.array(
    z.object({
      name: z.string(),
      type: mcpTypeSchema,
      kind: mcpKindSchema,
      url: z.string(),
      headers: z.array(z.string()),
      blockedTools: z.array(z.string()),
    }),
  ),
  /** APIs externas que tendría el motor: sin secreto, y con la skill por su nombre. */
  externalApis: z.array(
    z.object({
      name: z.string(),
      host: z.string(),
      header: z.string(),
      env: z.string(),
      skillName: z.string(),
    }),
  ),
  parameters: agentParametersSchema,
  prompt: z.string(),
  skills: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      /** Versión que se copiaría al sandbox. */
      version: z.number().int(),
      pinned: z.boolean(),
      files: z.array(z.string()),
    }),
  ),
});
export type AgentPreviewResponse = z.infer<typeof agentPreviewResponseSchema>;

// ---------- Flujos ----------

const flowName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'El nombre solo admite minúsculas, números y guiones');
const flowDescription = z.string().trim().max(500);

/**
 * La definición viaja sin forma fija: la revisa `validateFlowDefinition`, que responde con la
 * lista de problemas en vez de con el primer fallo de un esquema.
 */
export const createFlowRequestSchema = z.object({
  name: flowName,
  description: flowDescription.default(''),
  definition: z.unknown(),
});
export type CreateFlowRequest = z.input<typeof createFlowRequestSchema>;

export const saveFlowVersionRequestSchema = z.object({ definition: z.unknown() });

/** Lo que no se versiona: nombre, descripción y si está activo. */
export const updateFlowRequestSchema = z
  .object({ name: flowName, description: flowDescription, active: z.boolean() })
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: 'No hay ningún cambio',
  });
export type UpdateFlowRequest = z.infer<typeof updateFlowRequestSchema>;

export const restoreFlowRequestSchema = z.object({ version: z.number().int().min(1) });

/**
 * Vista previa de un paso de una definición todavía sin guardar (el borrador del diseñador). La
 * definición tiene que tener la forma esperada; sus demás problemas vuelven con la respuesta.
 */
export const previewFlowStepRequestSchema = z.object({
  definition: z.unknown(),
  step: z.string().regex(FLOW_STEP_KEY_PATTERN),
});
export type PreviewFlowStepRequest = z.input<typeof previewFlowStepRequestSchema>;

export const flowSummarySchema = flowSchema.extend({
  latestVersion: z.number().int(),
  /** Pasos de la versión vigente. */
  stepCount: z.number().int(),
  /** Agentes que lo tienen asignado. */
  agentCount: z.number().int(),
});
export type FlowSummary = z.infer<typeof flowSummarySchema>;
export const flowListResponseSchema = z.object({ flows: z.array(flowSummarySchema) });

export const flowVersionContentSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  createdAt: z.coerce.date(),
  createdByEmail: z.string().nullable(),
  definition: flowDefinitionSchema,
});
export type FlowVersionContent = z.infer<typeof flowVersionContentSchema>;

export const flowDetailResponseSchema = z.object({
  flow: flowSchema,
  current: flowVersionContentSchema,
  versions: z.array(
    z.object({
      id: z.uuid(),
      version: z.number().int(),
      createdAt: z.coerce.date(),
      createdByEmail: z.string().nullable(),
      stepCount: z.number().int(),
    }),
  ),
  /** Agentes que lo tienen asignado. */
  agents: z.array(z.object({ id: z.uuid(), name: z.string(), active: z.boolean() })),
  /**
   * Problemas de la versión vigente contra los agentes de hoy. Al guardar no tenía ninguno;
   * aparecen si después se renombró o desactivó un agente que usa.
   */
  problems: z.array(flowProblemSchema),
});
export type FlowDetailResponse = z.infer<typeof flowDetailResponseSchema>;

export const flowSaveResponseSchema = z.object({ flow: flowSchema, version: z.number().int() });
export type FlowSaveResponse = z.infer<typeof flowSaveResponseSchema>;

/**
 * Prueba de conexión de un servidor MCP de Atlassian con lo que hay en el editor (aunque no esté
 * guardado). Solo `mcp.atlassian.com`; los secretos se leen en el servidor, el valor nunca vuelve.
 */
export const mcpCheckRequestSchema = z.object({
  url: mcpUrlSchema,
  headers: z.array(mcpHeaderSchema).min(1).max(10),
});
export type McpCheckRequest = z.input<typeof mcpCheckRequestSchema>;

export const MCP_CHECK_STATUSES = [
  'ok',
  'unauthorized',
  'forbidden',
  'cannot_read',
  'unreachable',
  'bad_response',
] as const;
export const mcpCheckResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(MCP_CHECK_STATUSES),
  httpStatus: z.number().int().nullable(),
  serverName: z.string().nullable(),
  /** Nombres de las herramientas que el servidor ofrece, para llenar las bloqueadas sin adivinar. */
  tools: z.array(z.string()),
  /** Texto fijo por estado: nunca el cuerpo ni los encabezados de la respuesta de Atlassian. */
  message: z.string(),
});
export type McpCheckResponse = z.infer<typeof mcpCheckResponseSchema>;
