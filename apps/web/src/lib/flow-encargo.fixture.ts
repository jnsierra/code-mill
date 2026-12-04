import type { FlowStepType } from '@code-mill/core';
import {
  addOutputField,
  addStep,
  changeFieldType,
  newOutput,
  renameOutputField,
  replaceStep,
  setOutputRequired,
  type DraftOutput,
  type DraftStep,
  type DraftStepOf,
  type FlowDraft,
} from './flow-draft.js';

/*
 * Los dos flujos del encargo (Ayuda y Desarrollo), armados solo con las operaciones de los
 * botones del diseñador. Los usan las pruebas del borrador y las del gráfico; no son código del
 * panel.
 */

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

const empty: FlowDraft = { steps: [] };

/** El flujo de Ayuda del encargo, armado solo con las operaciones del formulario. */
export function buildHelpFlow(): FlowDraft {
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
export function buildDevelopmentFlow(): FlowDraft {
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
