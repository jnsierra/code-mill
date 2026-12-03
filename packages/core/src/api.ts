import { z } from 'zod';
import { userSchema } from './entities.js';
import { userRoleSchema } from './enums.js';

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
