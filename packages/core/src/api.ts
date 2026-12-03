import { z } from 'zod';
import {
  projectSchema,
  projectSlackChannelSchema,
  projectSlackUserSchema,
  skillSchema,
  userSchema,
} from './entities.js';
import { engineSchema, userRoleSchema } from './enums.js';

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

/** Respuesta de iniciar sesión y de consultar la sesión vigente. */
export const sessionResponseSchema = z.object({
  user: userSchema,
  csrfToken: z.string().min(1),
  expiresAt: z.coerce.date(),
});
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

// ---------- Usuarios ----------

export const createUserRequestSchema = z.object({
  email,
  name: z.string().trim().max(120).default(''),
  password: newPassword,
  role: userRoleSchema,
});
export type CreateUserRequest = z.input<typeof createUserRequestSchema>;

export const updateUserRequestSchema = z
  .object({
    role: userRoleSchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => value.role !== undefined || value.active !== undefined, {
    error: 'Indica role o active',
  });
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

export const userResponseSchema = z.object({ user: userSchema });
export const userListResponseSchema = z.object({ users: z.array(userSchema) });
export type UserListResponse = z.infer<typeof userListResponseSchema>;

// ---------- Proyectos ----------

const projectName = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
    'El nombre solo admite letras sin acento, números, punto, guion y guion bajo',
  );

/**
 * URL de un repo git remoto. Solo https, ssh y la forma `git@host:ruta`: nada que git pueda
 * tomar por una opción, una ruta local o un transporte que ejecute comandos.
 */
const repoUrl = z
  .string()
  .trim()
  .max(500)
  .regex(
    /^(https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[A-Za-z0-9._~/-]+|ssh:\/\/([A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+(:\d+)?\/[A-Za-z0-9._~/-]+|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+)$/,
    'Usa una URL https://, ssh:// o git@host:ruta',
  );

const branchName = z
  .string()
  .trim()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'Nombre de rama inválido')
  .refine((value) => !value.includes('..') && !value.endsWith('/') && !value.endsWith('.lock'), {
    error: 'Nombre de rama inválido',
  });

/** Host de red, con comodín inicial y puerto opcionales: `api.example.com`, `*.example.com:443`. */
const networkHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?(:\d{1,5})?$/,
    'Host inválido: usa algo como api.example.com o *.example.com',
  );

export const createProjectRequestSchema = z.object({
  name: projectName,
  repoUrl,
  defaultBranch: branchName.default('main'),
  defaultEngine: engineSchema.default('claude'),
  allowedNetworkHosts: z.array(networkHost).max(100).default([]),
});
export type CreateProjectRequest = z.input<typeof createProjectRequestSchema>;

export const updateProjectRequestSchema = z
  .object({
    name: projectName,
    repoUrl,
    defaultBranch: branchName,
    defaultEngine: engineSchema,
    allowedNetworkHosts: z.array(networkHost).max(100),
    active: z.boolean(),
  })
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: 'No hay ningún cambio',
  });
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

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
    }),
  ),
});
export const projectDetailResponseSchema = z.object({
  project: projectSchema,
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
