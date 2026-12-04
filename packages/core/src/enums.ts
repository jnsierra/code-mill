import { z } from 'zod';

/** Motores que pueden correr dentro de un sandbox. */
export const ENGINES = ['claude', 'codex'] as const;
export const engineSchema = z.enum(ENGINES);
export type Engine = z.infer<typeof engineSchema>;

/** Por dónde entró el pedido de una ejecución. */
export const RUN_ORIGINS = ['slack', 'panel', 'api'] as const;
export const runOriginSchema = z.enum(RUN_ORIGINS);
export type RunOrigin = z.infer<typeof runOriginSchema>;

/** Roles de los usuarios del panel. */
export const USER_ROLES = ['admin', 'operador', 'lector'] as const;
export const userRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof userRoleSchema>;

/** Cómo aísla un runner sus ejecuciones. `fake` no aísla nada: simula el sandbox, para pruebas. */
export const RUNNER_DRIVERS = ['sbx', 'docker', 'fake'] as const;
export const runnerDriverSchema = z.enum(RUNNER_DRIVERS);
export type RunnerDriver = z.infer<typeof runnerDriverSchema>;

/**
 * Qué hace una ejecución. `agent`: un agente en un sandbox. `recording`: un paso Grabación, que
 * corre en el host del runner una prueba del repo y no tiene agente.
 */
export const RUN_KINDS = ['agent', 'recording'] as const;
export const runKindSchema = z.enum(RUN_KINDS);
export type RunKind = z.infer<typeof runKindSchema>;
