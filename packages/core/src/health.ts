import { z } from 'zod';

/** Respuesta de `GET /health`. La comparten el servidor, el panel y, más adelante, el runner. */
export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'error']),
  db: z.enum(['up', 'down']),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
