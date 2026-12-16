import { describe, expect, it } from 'vitest';
import {
  NO_FLOW_RUN_FILTERS,
  flowRunListQuery,
  hasFlowRunFilters,
  readFlowRunFilters,
  writeFlowRunFilters,
} from './flow-run-search.js';

describe('filtros de la lista de ejecuciones de flujo', () => {
  it('sin filtros, la consulta solo lleva el límite', () => {
    expect(flowRunListQuery(NO_FLOW_RUN_FILTERS)).toBe('limit=100');
    expect(hasFlowRunFilters(NO_FLOW_RUN_FILTERS)).toBe(false);
  });

  it('arma la consulta con la búsqueda recortada y escapada', () => {
    const query = flowRunListQuery({
      q: '  code-mill/c69319a8 ',
      status: 'succeeded',
      flowId: 'f1',
      latestPerCase: true,
    });
    const params = new URLSearchParams(query);
    expect(params.get('q')).toBe('code-mill/c69319a8');
    expect(params.get('status')).toBe('succeeded');
    expect(params.get('flowId')).toBe('f1');
    expect(params.get('latestPerCase')).toBe('true');
  });

  it('ida y vuelta por la dirección', () => {
    const filters = { q: 'DA-69', status: 'failed', flowId: 'x', latestPerCase: true } as const;
    expect(readFlowRunFilters(writeFlowRunFilters(filters))).toEqual(filters);
    expect(writeFlowRunFilters(NO_FLOW_RUN_FILTERS).toString()).toBe('');
  });

  it('ignora un estado inventado y recorta una búsqueda demasiado larga', () => {
    const read = readFlowRunFilters(new URLSearchParams({ estado: 'nada', q: 'a'.repeat(300) }));
    expect(read.status).toBe('');
    expect(read.q).toHaveLength(100);
  });
});
