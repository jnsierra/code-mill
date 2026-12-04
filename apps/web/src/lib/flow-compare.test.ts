import { describe, expect, it } from 'vitest';
import { compareFlowDefinitions, hasFlowChanges } from './flow-compare.js';

const before = {
  steps: [
    {
      key: 'responder',
      type: 'agent',
      config: { agent: 'agente-question', repoAccess: 'read' },
      inputs: { request: true, outputs: [], files: [] },
      next: ['entregar'],
    },
    { key: 'entregar', type: 'delivery', config: { kind: 'text', text: 'Listo.' }, next: [] },
    { key: 'sobra', type: 'delivery', config: { kind: 'branch' }, next: [] },
  ],
};

describe('compareFlowDefinitions', () => {
  it('dos versiones iguales no tienen cambios', () => {
    expect(hasFlowChanges(compareFlowDefinitions(before, structuredClone(before)))).toBe(false);
  });

  it('dice qué pasos se agregaron y quitaron, qué campos cambiaron y si cambió el orden', () => {
    const after = {
      maxCostUsd: 5,
      steps: [
        { key: 'nuevo', type: 'delivery', config: { kind: 'branch' }, next: [] },
        {
          key: 'responder',
          type: 'agent',
          config: {
            agent: 'agente-fabric',
            repoAccess: 'read',
            output: { type: 'object', properties: { r: { type: 'string' } }, required: [] },
          },
          inputs: { request: true, outputs: [{ step: 'x' }], files: [] },
          next: ['entregar', 'nuevo'],
        },
        { key: 'entregar', type: 'delivery', config: { kind: 'text', text: 'Listo.' }, next: [] },
      ],
    };
    const result = compareFlowDefinitions(before, after);
    expect(result.added).toEqual(['nuevo']);
    expect(result.removed).toEqual(['sobra']);
    expect(result.reordered).toBe(false);
    expect(result.flow).toEqual([{ path: 'maxCostUsd', before: undefined, after: '5' }]);
    expect(result.changed).toEqual([
      {
        key: 'responder',
        fields: [
          { path: 'config.agent', before: '"agente-question"', after: '"agente-fabric"' },
          { path: 'next', before: '["entregar"]', after: '["entregar","nuevo"]' },
          { path: 'config.output.type', before: undefined, after: '"object"' },
          { path: 'config.output.properties.r.type', before: undefined, after: '"string"' },
          { path: 'config.output.required', before: undefined, after: '[]' },
          { path: 'inputs.outputs.0.step', before: undefined, after: '"x"' },
        ],
      },
    ]);
    expect(hasFlowChanges(result)).toBe(true);
  });

  it('cambiar el orden de los pasos que siguen se nota', () => {
    const [a, b, c] = before.steps;
    const swapped = { steps: [b, a, c].filter((step) => step !== undefined) };
    const result = compareFlowDefinitions(before, swapped);
    expect(result.reordered).toBe(true);
    expect(result.changed).toEqual([]);
    expect(hasFlowChanges(result)).toBe(true);
  });
});
