import { FLOW_RUN_SEARCH_MAX, flowRunStatusSchema, type FlowRunStatus } from '@code-mill/core';

/** Lo que la persona fija en la lista de ejecuciones de flujo. Vive en la dirección (`?q=…`). */
export interface FlowRunFilters {
  q: string;
  status: FlowRunStatus | '';
  flowId: string;
  /** Solo la corrida más reciente de cada caso. */
  latestPerCase: boolean;
}

export const NO_FLOW_RUN_FILTERS: FlowRunFilters = {
  q: '',
  status: '',
  flowId: '',
  latestPerCase: false,
};

/** Lee los filtros de la dirección; un valor que no sirve se ignora en vez de romper la lista. */
export function readFlowRunFilters(params: URLSearchParams): FlowRunFilters {
  const status = flowRunStatusSchema.safeParse(params.get('estado'));
  return {
    q: (params.get('q') ?? '').slice(0, FLOW_RUN_SEARCH_MAX),
    status: status.success ? status.data : '',
    flowId: params.get('flujo') ?? '',
    latestPerCase: params.get('ultima') === '1',
  };
}

/** Escribe los filtros en la dirección; lo que está vacío no se escribe. */
export function writeFlowRunFilters(filters: FlowRunFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q.trim() !== '') params.set('q', filters.q);
  if (filters.status !== '') params.set('estado', filters.status);
  if (filters.flowId !== '') params.set('flujo', filters.flowId);
  if (filters.latestPerCase) params.set('ultima', '1');
  return params;
}

/** La consulta de `GET /flow-runs` para esos filtros. */
export function flowRunListQuery(filters: FlowRunFilters, limit = 100): string {
  const query = new URLSearchParams();
  const q = filters.q.trim();
  if (q !== '') query.set('q', q);
  if (filters.status !== '') query.set('status', filters.status);
  if (filters.flowId !== '') query.set('flowId', filters.flowId);
  if (filters.latestPerCase) query.set('latestPerCase', 'true');
  query.set('limit', String(limit));
  return query.toString();
}

export function hasFlowRunFilters(filters: FlowRunFilters): boolean {
  return (
    filters.q.trim() !== '' ||
    filters.status !== '' ||
    filters.flowId !== '' ||
    filters.latestPerCase
  );
}
