import {
  flowDefinitionSchema,
  sameFlowDefinition,
  validateFlowDefinition,
  type FlowProblem,
  type FlowStepType,
} from '@code-mill/core';
import { describe, expect, it } from 'vitest';
import {
  addOutputField,
  addStep,
  changeFieldType,
  citableFields,
  draftOutputFields,
  duplicateStep,
  fitBranchValues,
  fitsField,
  fieldProblems,
  moveStep,
  newOutput,
  removeOutputField,
  removeStep,
  renameOutputField,
  renameStep,
  replaceStep,
  routeProblems,
  setOutputRequired,
  stepAnchors,
  stepsBefore,
  type DraftOutput,
  type DraftStep,
  type DraftStepOf,
  type FlowDraft,
} from './flow-draft.js';

/** El elemento de una lista, que la prueba sabe que existe. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`no hay elemento ${index}`);
  return item;
}

const AGENTS = [
  { name: 'validador', active: true },
  { name: 'redactor', active: true },
  { name: 'padre-desarrollo', active: true },
  { name: 'revisor', active: true },
  { name: 'retirado', active: false },
];

const validate = (draft: FlowDraft) => validateFlowDefinition(draft, { agents: AGENTS });

/** Lo que hace el formulario: agregar un paso del tipo y luego llenar sus campos. */
function add<T extends FlowStepType>(
  draft: FlowDraft,
  type: T,
  fill: (step: DraftStepOf<T>) => DraftStep,
): FlowDraft {
  const added = addStep(draft, type);
  const step = added.draft.steps[added.index] as DraftStepOf<T>;
  return replaceStep(added.draft, added.index, fill(step));
}

const keyOf = (draft: FlowDraft) => draft.steps.map((step) => step.key);
const empty: FlowDraft = { steps: [] };

/** El flujo de Ayuda del encargo, armado solo con las operaciones del formulario. */
function buildHelpFlow(): FlowDraft {
  let output: DraftOutput = newOutput();
  output = renameOutputField(output, 'resultado', 'existe') ?? output;
  output = { ...output, properties: { existe: changeFieldType({ type: 'string' }, 'boolean') } };
  output = addOutputField(output);
  output = renameOutputField(output, 'campo', 'explicacion') ?? output;
  output = addOutputField(output);
  output = renameOutputField(output, 'campo', 'prueba') ?? output;
  output = setOutputRequired(output, 'explicacion', true);

  let draft = add(empty, 'agent', (step) => ({
    ...step,
    key: 'validar',
    config: { ...step.config, agent: 'validador', output },
    next: ['existe'],
  }));
  draft = add(draft, 'condition', (step) => ({
    ...step,
    key: 'existe',
    config: {
      step: 'validar',
      field: 'existe',
      branches: [{ values: [true], next: ['preguntar'] }],
      otherwise: ['explicar'],
    },
  }));
  draft = add(draft, 'delivery', (step) => ({
    ...step,
    key: 'explicar',
    config: { kind: 'text', text: 'No existe: {{validar.explicacion}}' },
  }));
  draft = add(draft, 'question', (step) => ({
    ...step,
    key: 'preguntar',
    config: {
      ...step.config,
      text: '¿Lo quieres en manual o en video?',
      options: [
        { value: 'manual', label: 'Manual' },
        { value: 'video', label: 'Video' },
      ],
      defaultOption: 'manual',
    },
    next: ['formato'],
  }));
  draft = add(draft, 'condition', (step) => ({
    ...step,
    key: 'formato',
    config: {
      step: 'preguntar',
      field: 'respuesta',
      branches: [
        { values: ['video'], next: ['grabar'] },
        { values: ['manual'], next: ['redactar'] },
      ],
      otherwise: [],
    },
  }));
  draft = add(draft, 'recording', (step) => ({
    ...step,
    key: 'grabar',
    config: { test: { step: 'validar', field: 'prueba' }, source: 'base' },
    next: ['entregar-video'],
  }));
  draft = add(draft, 'delivery', (step) => ({
    ...step,
    key: 'entregar-video',
    config: { kind: 'files', step: 'grabar', text: 'Así se hace.' },
  }));
  draft = add(draft, 'agent', (step) => ({
    ...step,
    key: 'redactar',
    config: { ...step.config, agent: 'redactor' },
    inputs: { request: true, outputs: [{ step: 'validar', fields: ['prueba'] }], files: [] },
    next: ['entregar-manual'],
  }));
  draft = add(draft, 'delivery', (step) => ({
    ...step,
    key: 'entregar-manual',
    config: { kind: 'files', step: 'redactar' },
  }));
  return draft;
}

/** El de Desarrollo: dos pasos que escriben, cada uno con su Revisión, y la Grabación del branch. */
function buildDevelopmentFlow(): FlowDraft {
  const writer = (key: string, next: string) => (step: DraftStepOf<'agent'>) => ({
    ...step,
    key,
    config: {
      agent: 'padre-desarrollo',
      repoAccess: 'write' as const,
      bundle: true,
      output: renameOutputField(newOutput(), 'resultado', 'resumen') ?? newOutput(),
    },
    next: [next],
  });
  const review = (key: string, reviews: string, next: string) => (step: DraftStepOf<'review'>) => ({
    ...step,
    key,
    config: { agent: 'revisor', reviews, maxRounds: 3 },
    next: [next],
  });
  let draft = add(empty, 'agent', writer('implementar', 'revisar'));
  draft = add(draft, 'review', review('revisar', 'implementar', 'probar'));
  draft = add(draft, 'agent', (step) => ({
    ...writer('probar', 'revisar-pruebas')(step),
    inputs: { request: true, outputs: [{ step: 'implementar' }], files: [] },
  }));
  draft = add(draft, 'review', review('revisar-pruebas', 'probar', 'grabar'));
  draft = add(draft, 'recording', (step) => ({
    ...step,
    key: 'grabar',
    config: { test: 'movimientos/lista.yaml', source: 'branch' },
    next: ['hay-video'],
  }));
  draft = add(draft, 'condition', (step) => ({
    ...step,
    key: 'hay-video',
    config: {
      step: 'grabar',
      field: 'video',
      branches: [{ values: ['grabado'], next: ['entregar-video'] }],
      otherwise: ['avisar'],
    },
  }));
  draft = add(draft, 'delivery', (step) => ({
    ...step,
    key: 'entregar-video',
    config: { kind: 'files', step: 'grabar' },
    next: ['entregar-branch'],
  }));
  draft = add(draft, 'delivery', (step) => ({
    ...step,
    key: 'entregar-branch',
    config: { kind: 'branch', text: 'Listo: {{implementar.resumen}}' },
  }));
  draft = add(draft, 'delivery', (step) => ({
    ...step,
    key: 'avisar',
    config: { kind: 'branch', text: 'Sin video: cambia lo nativo ({{grabar.cambiosNativos}}).' },
  }));
  return draft;
}

describe('borrador del diseñador', () => {
  it('los dos flujos del encargo se arman con las operaciones del formulario, sin problemas', () => {
    for (const draft of [buildHelpFlow(), buildDevelopmentFlow()]) {
      expect(validate(draft).problems).toEqual([]);
    }
    expect(keyOf(buildHelpFlow())).toEqual([
      'validar',
      'existe',
      'explicar',
      'preguntar',
      'formato',
      'grabar',
      'entregar-video',
      'redactar',
      'entregar-manual',
    ]);
  });

  it('una definición guardada vuelve igual tras pasar por el borrador', () => {
    const saved = flowDefinitionSchema.parse(buildDevelopmentFlow());
    const draft: FlowDraft = saved;
    const again = validate(draft).definition;
    expect(again).not.toBeNull();
    expect(sameFlowDefinition(again, saved)).toBe(true);
  });

  it('agregar pone claves únicas y lo mínimo de cada tipo, después del paso abierto', () => {
    let draft: FlowDraft = { steps: [] };
    for (const type of ['agent', 'agent', 'delivery'] as const) {
      draft = addStep(draft, type).draft;
    }
    expect(keyOf(draft)).toEqual(['agente', 'agente-2', 'entrega']);
    const after = addStep(draft, 'question', { after: 0 });
    expect(after.index).toBe(1);
    expect(keyOf(after.draft)).toEqual(['agente', 'pregunta', 'agente-2', 'entrega']);
    const withAgent = addStep(draft, 'review', { agent: 'revisor' });
    expect(withAgent.draft.steps[3]).toMatchObject({
      type: 'review',
      config: { agent: 'revisor', maxRounds: 2 },
    });
    // Lo que falta elegir lo dice el validador.
    expect(validate(addStep({ steps: [] }, 'condition').draft).problems.length).toBeGreaterThan(0);
  });

  it('duplicar copia el paso con otra clave y sus destinos; subir y bajar cambian el orden', () => {
    const draft = buildHelpFlow();
    const copy = duplicateStep(draft, 0);
    expect(copy.index).toBe(1);
    expect(copy.draft.steps[1]).toMatchObject({ key: 'validar-copia', next: ['existe'] });
    expect(duplicateStep(copy.draft, 0).draft.steps[1]?.key).toBe('validar-copia-2');

    expect(keyOf(moveStep(draft, 1, -1)).slice(0, 2)).toEqual(['existe', 'validar']);
    expect(moveStep(draft, 0, -1)).toBe(draft);
    expect(moveStep(draft, draft.steps.length - 1, 1)).toBe(draft);
  });

  it('renombrar un paso lleva consigo destinos, insumos, condiciones y textos', () => {
    const draft = renameStep(buildHelpFlow(), 0, 'comprobar');
    expect(validate(draft).problems).toEqual([]);
    expect(draft.steps.find((step) => step.key === 'explicar')).toMatchObject({
      config: { text: 'No existe: {{comprobar.explicacion}}' },
    });
    expect(draft.steps.find((step) => step.key === 'grabar')).toMatchObject({
      config: { test: { step: 'comprobar', field: 'prueba' } },
    });
    expect(draft.steps.find((step) => step.key === 'redactar')).toMatchObject({
      inputs: { outputs: [{ step: 'comprobar', fields: ['prueba'] }] },
    });

    const dev = renameStep(buildDevelopmentFlow(), 0, 'construir');
    expect(validate(dev).problems).toEqual([]);
    expect(dev.steps[1]).toMatchObject({ config: { reviews: 'construir' } });
  });

  it('renombrar a una clave que ya existe no mezcla las referencias: el validador lo señala', () => {
    const draft = renameStep(buildHelpFlow(), 2, 'preguntar');
    expect(draft.steps[1]).toMatchObject({ config: { otherwise: ['explicar'] } });
    expect(validate(draft).problems).toContainEqual(
      expect.objectContaining({ code: 'duplicate_key', step: 'preguntar' }),
    );
  });

  it('renombrar a una clave inválida no toca las referencias, que siguen sirviendo al corregirla', () => {
    const draft = renameStep(buildHelpFlow(), 0, 'validar ');
    expect(draft.steps[0]?.key).toBe('validar ');
    expect(draft.steps.find((step) => step.key === 'explicar')).toMatchObject({
      config: { text: 'No existe: {{validar.explicacion}}' },
    });
    expect(draft.steps[0]).toMatchObject({ next: ['existe'] });
    expect(validate(renameStep(draft, 0, 'validar')).problems).toEqual([]);
  });

  it('los valores de una rama pasan al tipo del campo nuevo; lo que no se puede, queda', () => {
    expect(fitBranchValues(['true', 'false', 'x', 5], { type: 'boolean' })).toEqual([
      true,
      false,
      'x',
      5,
    ]);
    expect(fitBranchValues(['5', ' 7 ', true, 'a', 5], { type: 'number' })).toEqual([
      5,
      7,
      true,
      'a',
    ]);
    expect(fitBranchValues(['2.5', '3'], { type: 'integer' })).toEqual(['2.5', 3]);
    expect(fitBranchValues([5, true], { type: 'string' })).toEqual(['5', 'true']);
    expect(fitBranchValues(['x', 1], undefined)).toEqual(['x', 1]);
    expect(fitsField('5', { type: 'number' })).toBe(false);
    expect(fitsField(5, { type: 'array', items: { type: 'number' } })).toBe(false);
  });

  it('quitar un paso lo saca de destinos e insumos; lo demás que lo nombra queda señalado', () => {
    const help = buildHelpFlow();
    const removed = removeStep(
      help,
      help.steps.findIndex((step) => step.key === 'explicar'),
    );
    expect(removed.steps[1]).toMatchObject({ config: { otherwise: [] } });

    const noValidator = removeStep(help, 0);
    expect(noValidator.steps.find((step) => step.key === 'redactar')).toMatchObject({
      inputs: { outputs: [] },
    });
    const problems = validate(noValidator).problems;
    expect(problems).toContainEqual(
      expect.objectContaining({ step: 'existe', field: 'config.field', code: 'unknown_step' }),
    );
  });

  it('solo corren antes los pasos desde los que se llega por las flechas', () => {
    const draft = buildHelpFlow();
    const at = (key: string) => draft.steps.findIndex((step) => step.key === key);
    expect(keyOf({ steps: stepsBefore(draft, at('redactar')) })).toEqual([
      'validar',
      'existe',
      'preguntar',
      'formato',
    ]);
    // `explicar` está en la otra rama: no corre antes de `grabar`.
    expect(keyOf({ steps: stepsBefore(draft, at('grabar')) })).not.toContain('explicar');
    expect(stepsBefore(draft, 0)).toEqual([]);
    expect(citableFields(draft, at('entregar-video'))).toEqual([
      { step: 'validar', field: 'existe' },
      { step: 'validar', field: 'explicacion' },
      { step: 'validar', field: 'prueba' },
      { step: 'preguntar', field: 'respuesta' },
      { step: 'grabar', field: 'video' },
      { step: 'grabar', field: 'cambiosNativos' },
    ]);
    expect(draftOutputFields(nth(draft.steps, at('preguntar')))).toEqual({
      respuesta: { type: 'string', enum: ['manual', 'video'] },
    });
  });

  it('los campos de la salida se renombran sin moverse y no se pisan', () => {
    let output = addOutputField(newOutput());
    expect(Object.keys(output.properties)).toEqual(['resultado', 'campo']);
    output = renameOutputField(output, 'resultado', 'titulo') ?? output;
    expect(Object.keys(output.properties)).toEqual(['titulo', 'campo']);
    expect(output.required).toEqual(['titulo']);
    expect(renameOutputField(output, 'campo', 'titulo')).toBeNull();
    expect(removeOutputField(output, 'titulo')).toMatchObject({
      properties: { campo: { type: 'string' } },
      required: [],
    });
    // Entre texto y lista de texto se conservan los valores posibles.
    expect(
      changeFieldType({ type: 'string', enum: ['a', 'b'], description: 'd' }, 'array'),
    ).toEqual({ type: 'array', items: { type: 'string', enum: ['a', 'b'] }, description: 'd' });
    expect(changeFieldType({ type: 'string', enum: ['a'] }, 'boolean')).toEqual({
      type: 'boolean',
    });
  });
});

describe('problemas junto a su campo', () => {
  const problem = (step: string | null, field: string | null, code = 'structure') =>
    ({ code, step, field, message: `${step ?? 'flujo'}:${field ?? '-'}` }) as FlowProblem;

  it('cada problema va a su paso por la clave, `#n` o, si es una repetida, a cada repetido', () => {
    const draft: FlowDraft = {
      steps: [
        { key: 'a', type: 'delivery', config: { kind: 'branch' } },
        { key: 'a', type: 'delivery', config: { kind: 'branch' } },
        { key: 'a', type: 'delivery', config: { kind: 'branch' } },
        { key: '', type: 'delivery', config: { kind: 'branch' } },
      ],
    };
    const routed = routeProblems(draft, [
      problem(null, 'maxCostUsd'),
      problem('a', 'next', 'unknown_step'),
      problem('a', 'key', 'duplicate_key'),
      problem('a', 'key', 'duplicate_key'),
      problem('#4', 'key'),
      problem('fantasma', null),
    ]);
    expect(routed.flow.map((item) => item.message)).toEqual(['flujo:maxCostUsd', 'fantasma:-']);
    expect(routed.steps.map((list) => list.map((item) => item.code))).toEqual([
      ['unknown_step'],
      ['duplicate_key'],
      ['duplicate_key'],
      ['structure'],
    ]);
  });

  it('un problema va al lugar más específico que lo contiene; el resto, arriba del paso', () => {
    const draft = buildHelpFlow();
    const slots = fieldProblems(
      [
        problem('formato', 'config.branches.1.values'),
        problem('formato', 'config.branches.1'),
        problem('formato', 'config.branches'),
        problem('formato', 'config'),
        problem('formato', null),
      ],
      stepAnchors(nth(draft.steps, 4)),
    );
    expect(slots.at('config.branches.1.values')).toHaveLength(1);
    expect(slots.at('config.branches.1')).toHaveLength(1);
    expect(slots.at('config.branches')).toHaveLength(1);
    expect(slots.rest).toHaveLength(2);
  });

  it('ningún problema de un borrador roto se pierde: todos tienen un lugar', () => {
    const broken = [
      // Sin forma: claves y nombres inválidos, números vacíos.
      replaceStep(buildHelpFlow(), 3, {
        key: 'Preguntar',
        type: 'question',
        config: { text: '', options: [{ value: 'x', label: 'X' }], timeoutSeconds: Number.NaN },
      }),
      // Con forma pero con referencias rotas, bucles y agentes inactivos.
      replaceStep(
        replaceStep(buildDevelopmentFlow(), 0, {
          key: 'implementar',
          type: 'agent',
          config: { agent: 'retirado', repoAccess: 'read', bundle: true },
          next: ['revisar', 'implementar'],
        }),
        5,
        {
          key: 'hay-video',
          type: 'condition',
          config: {
            step: 'grabar',
            field: 'video',
            branches: [{ values: ['quizas'], next: [] }],
          },
        },
      ),
    ];
    for (const draft of broken) {
      const problems = validate(draft).problems;
      expect(problems.length).toBeGreaterThan(0);
      const routed = routeProblems(draft, problems);
      const placed = routed.steps.flatMap((list, index) => {
        const slots = fieldProblems(list, stepAnchors(nth(draft.steps, index)));
        const anchors = stepAnchors(nth(draft.steps, index));
        return [...anchors.flatMap((anchor) => slots.at(anchor)), ...slots.rest];
      });
      expect(placed.length + routed.flow.length).toBe(problems.length);
    }
  });
});
