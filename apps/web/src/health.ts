import { healthResponseSchema, type HealthResponse } from '@code-mill/core';

/** `/health` responde 503 con el mismo cuerpo cuando la base está caída: no es un error de red. */
export async function fetchHealth(): Promise<HealthResponse> {
  const response = await fetch('/health');
  return healthResponseSchema.parse(await response.json());
}
