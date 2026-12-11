import { dashboardResponseSchema } from '@code-mill/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { apiRequest } from '../api.js';
import { useProjectScope } from '../project.js';

/** Medianoche de hoy en la hora local de quien mira. */
function startOfToday(): string {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}

/**
 * Estado de la fábrica. Lo usan el Tablero y la barra lateral con la misma clave, así que
 * comparten una sola consulta; cada uno dice cada cuánto quiere refrescarla.
 */
export function useDashboard(refetchInterval: number) {
  const scope = useProjectScope();
  const [since] = useState(startOfToday);
  return useQuery({
    queryKey: scope.key('dashboard', since),
    queryFn: () =>
      apiRequest(scope.api(`/dashboard?since=${encodeURIComponent(since)}`), {
        schema: dashboardResponseSchema,
      }),
    refetchInterval,
  });
}
