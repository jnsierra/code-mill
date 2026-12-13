import { trimTrailingSlashes } from './text.js';
import { z } from 'zod';

/*
 * Branches y push. Estas reglas las usan el servidor (al guardar un proyecto y al crear una
 * ejecución), el panel y el runner, que las vuelve a aplicar antes de llamar a `git`.
 */

/** Nombre de un branch de git que además es seguro como argumento: nunca empieza con guion. */
export const projectBranchSchema = z
  .string()
  .trim()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'Nombre de rama inválido')
  .refine((value) => !value.includes('..') && !value.endsWith('/') && !value.endsWith('.lock'), {
    error: 'Nombre de rama inválido',
  });

/**
 * Prefijo de los branches que escribe la fábrica. Es una constante, no se configura: el runner
 * solo sube a branches con este prefijo (regla 11).
 */
export const WORK_BRANCH_PREFIX = 'code-mill/';

/** Si una ejecución solo lee el repo o además sube su trabajo a su branch. */
export const REPO_ACCESS = ['read', 'write'] as const;
export const repoAccessSchema = z.enum(REPO_ACCESS);
export type RepoAccess = z.infer<typeof repoAccessSchema>;

const WORK_BRANCH = /^code-mill\/[a-z0-9][a-z0-9-]{0,62}$/;

/** Branch de un requerimiento: `code-mill/<id>`, con el id en minúsculas, números y guiones. */
export const workBranchSchema = z
  .string()
  .regex(WORK_BRANCH, `El branch de trabajo debe ser ${WORK_BRANCH_PREFIX}<id>`);

export function isWorkBranch(branch: string): boolean {
  return WORK_BRANCH.test(branch);
}

/**
 * Arma el nombre del branch de un requerimiento a partir de su id corto y lo valida. Lanza si
 * el id no sirve para un nombre de branch.
 */
export function workBranchName(shortId: string): string {
  return workBranchSchema.parse(`${WORK_BRANCH_PREFIX}${shortId}`);
}

/** Id corto de un requerimiento a partir de un UUID: sus primeros 8 caracteres. */
export function shortIdOf(id: string): string {
  return id.replaceAll('-', '').slice(0, 8).toLowerCase();
}

/**
 * Ruta protegida de un repo: relativa, sin `..` y sin caracteres que git lea como patrón. Con
 * o sin barra final, protege el archivo de ese nombre y todo lo que haya debajo.
 */
export const protectedPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(
    /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/,
    'Ruta inválida: relativa al repo, solo letras sin acento, números, punto, guion, guion bajo y barra',
  )
  .refine(
    (value) =>
      !value.split('/').includes('..') && !value.split('/').includes('.') && !value.includes('//'),
    { error: 'Ruta inválida: no puede contener "..", "." ni barras dobles' },
  );

/** Prefijo que el asunto de un commit no puede tener. Texto de una línea, sin caracteres de control. */
export const commitPrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^\P{Cc}+$/u, 'El prefijo no admite saltos de línea ni caracteres de control');

export const DEFAULT_PROTECTED_PATHS: readonly string[] = ['.github/'];
export const MAX_FORBIDDEN_BRANCHES = 50;
export const MAX_PROTECTED_PATHS = 50;
export const MAX_FORBIDDEN_COMMIT_PREFIXES = 50;

export const forbiddenBranchesSchema = z.array(projectBranchSchema).max(MAX_FORBIDDEN_BRANCHES);
export const protectedPathsSchema = z.array(protectedPathSchema).max(MAX_PROTECTED_PATHS);
export const forbiddenCommitPrefixesSchema = z
  .array(commitPrefixSchema)
  .max(MAX_FORBIDDEN_COMMIT_PREFIXES);

/** `true` si `file` (ruta dentro del repo) cae en alguna ruta protegida. No distingue mayúsculas. */
export function isProtectedPath(file: string, protectedPaths: readonly string[]): boolean {
  const target = file.toLowerCase();
  return protectedPaths.some((path) => {
    const base = trimTrailingSlashes(path).toLowerCase();
    return base !== '' && (target === base || target.startsWith(`${base}/`));
  });
}

/** El prefijo prohibido con el que empieza el asunto de un commit, si lo hay. No distingue mayúsculas. */
export function forbiddenPrefixOf(subject: string, prefixes: readonly string[]): string | null {
  const target = subject.trimStart().toLowerCase();
  return prefixes.find((prefix) => target.startsWith(prefix.trim().toLowerCase())) ?? null;
}

/**
 * Por qué no se puede usar `branch` como branch de trabajo en un proyecto, o `null` si se
 * puede. La misma comprobación corre al crear la ejecución y, otra vez, en el runner.
 */
export function workBranchProblem(
  branch: string,
  project: { defaultBranch: string; forbiddenBranches: readonly string[] },
): string | null {
  if (!isWorkBranch(branch)) return `el branch ${branch} no empieza por ${WORK_BRANCH_PREFIX}`;
  if (branch === project.defaultBranch) return `${branch} es el branch base del proyecto`;
  if (project.forbiddenBranches.includes(branch)) return `${branch} es un branch prohibido`;
  return null;
}

// ---------- Resultado del push ----------

/** Lo que el runner informa en el evento `push` de una ejecución que escribe. */
export const pushEventPayloadSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('pushed'),
    branch: z.string(),
    /** Commit del remoto antes del push; `null` si el branch no existía. */
    from: z.string().nullable(),
    to: z.string(),
    commitCount: z.number().int(),
    /** Los más recientes primero; como mucho 50. */
    commits: z.array(z.object({ sha: z.string(), subject: z.string() })),
  }),
  /** El agente no dejó commits nuevos en su branch: no hay nada que subir. */
  z.object({ status: z.literal('unchanged'), branch: z.string() }),
  z.object({ status: z.literal('rejected'), branch: z.string(), reason: z.string() }),
]);
export type PushEventPayload = z.infer<typeof pushEventPayloadSchema>;

/*
 * Autor de los commits del agente. El runner los fija dentro del sandbox con
 * `git config --global user.name <nombre>` y `user.email <correo>`: van como argumentos y como
 * valores de configuración, así que no pueden empezar con guion, ni llevar saltos de línea ni
 * otros caracteres de control. Tampoco `<` ni `>`, que git usa para delimitar el correo.
 */

/** Autor que tienen los proyectos que no eligieron otro. */
export const DEFAULT_GIT_AUTHOR = { name: 'code-mill', email: 'code-mill@localhost' } as const;

export const gitAuthorNameSchema = z
  .string()
  .trim()
  .min(1, 'El nombre del autor no puede estar vacío')
  .max(100)
  .regex(
    /^[^\p{Cc}<>-][^\p{Cc}<>]*$/u,
    'Nombre de autor inválido: sin saltos de línea, sin "<" ni ">" y sin guion al comienzo',
  );

export const gitAuthorEmailSchema = z
  .string()
  .trim()
  .max(200)
  .regex(
    /^[A-Za-z0-9_+][A-Za-z0-9._+-]*@[A-Za-z0-9][A-Za-z0-9.-]*$/,
    'Correo de autor inválido: algo como nombre@dominio, sin espacios',
  );

// ---------- Repos de un proyecto ----------

/**
 * Nombre de un repo dentro de su proyecto. Acaba como carpeta en el host del runner y en el
 * sandbox, y los pasos de un flujo citan el repo por él: empieza por una letra minúscula, así que
 * no se lee como opción ni es `.` o `..`.
 */
export const PROJECT_REPO_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
export const projectRepoNameSchema = z
  .string()
  .trim()
  .regex(
    PROJECT_REPO_NAME_PATTERN,
    'El nombre del repo empieza por una letra minúscula y solo lleva minúsculas, números y guiones (40 como mucho)',
  );
