import type { CloneItem, UserProject } from '@code-mill/core';
import { cloneProjectRequestSchema } from '@code-mill/core';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_SELECTION,
  cloneRequest,
  cloneSources,
  cloneSummary,
  selectAll,
  selectionCount,
  selectionProblem,
  toggleSelected,
} from './clone.js';

const A = '5b0c5f0e-2a53-4a44-9d53-7d1f0f6c1a01';
const B = '9d3c1b7a-6f0e-4c11-8a55-0e2b7c4d9f02';
const C = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

const project = (id: string, role: UserProject['role'], active = true): UserProject => ({
  id,
  name: `p-${id.slice(0, 4)}`,
  active,
  role,
});

const item = (status: CloneItem['status'], name = 'x'): CloneItem => ({
  kind: 'agent',
  name,
  status,
  version: null,
  message: null,
  pending: [],
});

describe('clonar: de dónde', () => {
  it('ofrece los demás proyectos de la persona, con cualquier rol y aunque estén inactivos', () => {
    const projects = [project(A, 'admin'), project(B, 'lector'), project(C, 'operador', false)];
    expect(cloneSources(projects, A).map((one) => one.id)).toEqual([B, C]);
    expect(cloneSources([project(A, 'admin')], A)).toEqual([]);
  });
});

describe('clonar: qué', () => {
  it('marca y desmarca un elemento sin tocar las otras clases', () => {
    const one = toggleSelected(EMPTY_SELECTION, 'agent', A);
    const two = toggleSelected(one, 'skill', B);
    expect(two).toEqual({ skill: [B], agent: [A], flow: [] });
    expect(toggleSelected(two, 'agent', A)).toEqual({ skill: [B], agent: [], flow: [] });
    expect(EMPTY_SELECTION).toEqual({ skill: [], agent: [], flow: [] });
  });

  it('"todos" marca los que faltan y, si ya estaban todos, los quita', () => {
    const some = toggleSelected(EMPTY_SELECTION, 'flow', A);
    const all = selectAll(some, 'flow', [A, B]);
    expect(all.flow).toEqual([A, B]);
    expect(selectAll(all, 'flow', [A, B]).flow).toEqual([]);
    expect(selectAll(EMPTY_SELECTION, 'flow', []).flow).toEqual([]);
  });

  it('no deja enviar sin nada elegido ni con más de la cuenta', () => {
    expect(selectionProblem(EMPTY_SELECTION)).toContain('al menos');
    const one = toggleSelected(EMPTY_SELECTION, 'skill', A);
    expect(selectionProblem(one)).toBeNull();
    expect(selectionCount(one)).toBe(1);
    const many = { ...EMPTY_SELECTION, agent: Array.from({ length: 51 }, () => A) };
    expect(selectionProblem(many)).toContain('50');
  });

  it('el cuerpo que arma pasa el esquema de la API', () => {
    const selection = { skill: [A], agent: [B], flow: [] };
    const body = cloneRequest(C, selection, 'new-version');
    expect(cloneProjectRequestSchema.parse(body)).toEqual({
      sourceProjectId: C,
      skills: [A],
      agents: [B],
      flows: [],
      ifExists: 'new-version',
    });
  });
});

describe('clonar: resultado', () => {
  it('cuenta por estado, en orden y sin ceros', () => {
    expect(
      cloneSummary([item('failed'), item('created'), item('conflict'), item('created')]),
    ).toEqual([
      { status: 'created', count: 2 },
      { status: 'conflict', count: 1 },
      { status: 'failed', count: 1 },
    ]);
    expect(cloneSummary([])).toEqual([]);
  });
});
