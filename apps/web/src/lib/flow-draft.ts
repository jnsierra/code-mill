import {
  FLOW_STEP_KEY_PATTERN,
  FLOW_STEP_TYPES_WITH_FILES,
  QUESTION_OUTPUT_FIELD,
  RECORDING_OUTPUT_SCHEMA,
  REVIEW_OUTPUT_SCHEMA,
  type FlowProblem,
  type FlowStepType,
} from '@code-mill/core';
import type { z } from 'zod';
import type {
  flowDefinitionSchema,
  flowOutputFieldSchema,
  flowOutputSchema,
} from '@code-mill/core';

/*
 * El borrador del diseñador de flujos y todo lo que hacen sus botones, sin React: así se prueba
 * sin DOM. El borrador es la definición tal como la acepta el esquema de `core` a la entrada
 * (`z.input`), así que puede estar a medio llenar (un agente sin elegir, una clave vacía): el
 * validador de `core` dice qué falta y el formulario lo pone junto a su campo.
 */

export type FlowDraft = z.input<typeof flowDefinitionSchema>;
export type DraftStep = FlowDraft['steps'][number];
export type DraftStepOf<T extends FlowStepType> = Extract<DraftStep, { type: T }>;
export type DraftOutput = z.input<typeof flowOutputSchema>;
export type DraftOutputField = z.input<typeof flowOutputFieldSchema>;
export type DraftInputs = NonNullable<DraftStepOf<'agent'>['inputs']>;

/** Clave sugerida para un paso nuevo de cada tipo. */
const KEY_BASE: Record<FlowStepType, string> = {
  agent: 'agente',
  condition: 'condicion',
  question: 'pregunta',
  review: 'revision',
  recording: 'grabacion',
  delivery: 'entrega',
};

/** `Omit` que reparte sobre una unión: cada variante conserva su forma. */
export type OmitFrom<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Copia de un objeto sin una de sus claves: así un campo opcional vacío no queda escrito. */
export function without<T extends object, K extends keyof T>(value: T, key: K): OmitFrom<T, K> {
  return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) as OmitFrom<
    T,
    K
  >;
}

export const EMPTY_INPUTS: DraftInputs = { request: true, outputs: [], files: [] };

/** Una clave que no usa ningún paso del borrador: `base`, `base-2`, `base-3`… */
export function uniqueStepKey(draft: FlowDraft, base: string): string {
  const used = new Set(draft.steps.map((step) => step.key));
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** Un paso nuevo con lo mínimo de su tipo. Lo que falta elegir lo señala el validador. */
export function newStep(type: FlowStepType, key: string, agent = ''): DraftStep {
  switch (type) {
    case 'agent':
      return {
        key,
        name: '',
        type,
        config: { agent, repoAccess: 'read' },
        inputs: { ...EMPTY_INPUTS },
        next: [],
      };
    case 'condition':
      return {
        key,
        name: '',
        type,
        config: { step: '', field: '', branches: [{ values: [], next: [] }], otherwise: [] },
      };
    case 'question':
      return {
        key,
        name: '',
        type,
        config: {
          text: '',
          options: [
            { value: 'si', label: 'Sí' },
            { value: 'no', label: 'No' },
          ],
          timeoutSeconds: 60 * 60,
        },
        next: [],
      };
    case 'review':
      return {
        key,
        name: '',
        type,
        config: { agent, reviews: '', maxRounds: 2 },
        inputs: { ...EMPTY_INPUTS },
        next: [],
      };
    case 'recording':
      return { key, name: '', type, config: { test: '', source: 'base' }, next: [] };
    case 'delivery':
      return { key, name: '', type, config: { kind: 'text', text: '' }, next: [] };
  }
}

/** Agrega un paso del tipo dado después de `after` (o al final). Devuelve su posición. */
export function addStep(
  draft: FlowDraft,
  type: FlowStepType,
  options: { after?: number; agent?: string } = {},
): { draft: FlowDraft; index: number } {
  const step = newStep(type, uniqueStepKey(draft, KEY_BASE[type]), options.agent);
  const index =
    options.after === undefined
      ? draft.steps.length
      : Math.min(options.after + 1, draft.steps.length);
  const steps = [...draft.steps];
  steps.splice(index, 0, step);
  return { draft: { ...draft, steps }, index };
}

/** Copia del paso, justo después, con otra clave y los mismos destinos. Nadie llega a ella todavía. */
export function duplicateStep(
  draft: FlowDraft,
  index: number,
): { draft: FlowDraft; index: number } {
  const step = draft.steps[index];
  if (!step) return { draft, index };
  const copy = structuredClone(step);
  copy.key = uniqueStepKey(draft, `${step.key}-copia`.slice(0, 40));
  const steps = [...draft.steps];
  steps.splice(index + 1, 0, copy);
  return { draft: { ...draft, steps }, index: index + 1 };
}

/** Sube o baja un paso en la lista. El primero de la lista es el que arranca el flujo. */
export function moveStep(draft: FlowDraft, index: number, delta: -1 | 1): FlowDraft {
  const target = index + delta;
  const step = draft.steps[index];
  const other = draft.steps[target];
  if (!step || !other) return draft;
  const steps = [...draft.steps];
  steps[index] = other;
  steps[target] = step;
  return { ...draft, steps };
}

export function replaceStep(draft: FlowDraft, index: number, step: DraftStep): FlowDraft {
  return { ...draft, steps: draft.steps.map((current, i) => (i === index ? step : current)) };
}

const countKey = (draft: FlowDraft, key: string): number =>
  draft.steps.filter((step) => step.key === key).length;

/** Cambia los destinos y los insumos que nombran a `from` por `to` (o los quita, con `null`). */
function retarget(step: DraftStep, from: string, to: string | null): DraftStep {
  const swap = (keys: readonly string[] | undefined): string[] => {
    const out: string[] = [];
    for (const key of keys ?? []) {
      const next = key === from ? to : key;
      if (next !== null && !out.includes(next)) out.push(next);
    }
    return out;
  };
  const swapInputs = (inputs: DraftInputs | undefined): DraftInputs | undefined => {
    if (inputs === undefined) return undefined;
    const keep = <T extends { step: string }>(list: T[] | undefined): T[] =>
      (list ?? []).flatMap((item) =>
        item.step !== from ? [item] : to === null ? [] : [{ ...item, step: to }],
      );
    return { ...inputs, outputs: keep(inputs.outputs), files: keep(inputs.files) };
  };
  const swapText = (text: string): string =>
    to === null
      ? text
      : text.replace(/\{\{(\s*)([^{}\s.]+)\./g, (match, space: string, key: string) =>
          key === from ? `{{${space}${to}.` : match,
        );
  const swapRef = (key: string): string => (key === from && to !== null ? to : key);

  switch (step.type) {
    case 'agent':
      return { ...step, inputs: swapInputs(step.inputs), next: swap(step.next) };
    case 'condition':
      return {
        ...step,
        config: {
          ...step.config,
          step: swapRef(step.config.step),
          branches: (step.config.branches ?? []).map((branch) => ({
            ...branch,
            next: swap(branch.next),
          })),
          otherwise: swap(step.config.otherwise),
        },
      };
    case 'question':
      return {
        ...step,
        config: { ...step.config, text: swapText(step.config.text) },
        next: swap(step.next),
      };
    case 'review':
      return {
        ...step,
        config: { ...step.config, reviews: swapRef(step.config.reviews) },
        inputs: swapInputs(step.inputs),
        next: swap(step.next),
      };
    case 'recording': {
      const { test } = step.config;
      return {
        ...step,
        config: {
          ...step.config,
          test: typeof test === 'string' ? test : { ...test, step: swapRef(test.step) },
        },
        next: swap(step.next),
      };
    }
    case 'delivery': {
      const { config } = step;
      const text = config.text === undefined ? {} : { text: swapText(config.text) };
      return {
        ...step,
        config:
          config.kind === 'files'
            ? { ...config, ...text, step: swapRef(config.step) }
            : { ...config, ...text },
        next: swap(step.next),
      };
    }
  }
}

/**
 * Cambia la clave de un paso. Si la nueva es válida, no la usa otro paso y la vieja era solo suya, todo lo
 * que lo nombraba (destinos, insumos, condiciones, revisiones, textos con `{{paso.campo}}`) lo
 * sigue. Si la nueva choca con otra, solo cambia la clave: el validador avisa de la repetida y no
 * se mezclan las referencias de dos pasos.
 */
export function renameStep(draft: FlowDraft, index: number, key: string): FlowDraft {
  const step = draft.steps[index];
  if (!step || step.key === key) return draft;
  // Una clave inválida tampoco se propaga: `{{validar .campo}}` ya no sería una referencia, y
  // volver a la clave de antes no la arreglaría.
  const follow =
    countKey(draft, step.key) === 1 &&
    countKey(draft, key) === 0 &&
    FLOW_STEP_KEY_PATTERN.test(key) &&
    FLOW_STEP_KEY_PATTERN.test(step.key);
  const steps = draft.steps.map((current, i) => {
    const renamed = i === index ? { ...current, key } : current;
    return follow ? retarget(renamed, step.key, key) : renamed;
  });
  return { ...draft, steps };
}

/**
 * Quita un paso. Si su clave era solo suya, se quita también de los destinos y de los insumos
 * de los demás; lo que lo nombraba de otra forma (una Condición, una Revisión, una Entrega de sus
 * archivos, un texto) queda y el validador lo señala.
 */
export function removeStep(draft: FlowDraft, index: number): FlowDraft {
  const step = draft.steps[index];
  if (!step) return draft;
  const follow = countKey(draft, step.key) === 1;
  const steps = draft.steps
    .filter((_, i) => i !== index)
    .map((current) => (follow ? retarget(current, step.key, null) : current));
  return { ...draft, steps };
}

// ---------- Lectura del grafo sobre el borrador ----------

/** Destinos de un paso del borrador: los de `next` o, en una Condición, los de todas sus ramas. */
export function draftTargets(step: DraftStep): string[] {
  if (step.type !== 'condition') return step.next ?? [];
  return [
    ...(step.config.branches ?? []).flatMap((branch) => branch.next ?? []),
    ...(step.config.otherwise ?? []),
  ];
}

/**
 * Pasos que corren antes que el de la posición dada: desde ellos se llega a él siguiendo las
 * flechas. Es la misma regla que usa el validador para las referencias, calculada sobre el
 * borrador aunque todavía no tenga la forma esperada. Cada clave cuenta una vez (su primer paso).
 */
export function stepsBefore(draft: FlowDraft, index: number): DraftStep[] {
  const target = draft.steps[index];
  if (!target) return [];
  const byKey = new Map<string, DraftStep>();
  for (const step of draft.steps) if (!byKey.has(step.key)) byKey.set(step.key, step);
  const reaches = (from: DraftStep): boolean => {
    const seen = new Set<string>();
    const pending = [...draftTargets(from)];
    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
      if (key === target.key) return true;
      if (seen.has(key)) continue;
      seen.add(key);
      const next = byKey.get(key);
      if (next) pending.push(...draftTargets(next));
    }
    return false;
  };
  return [...byKey.values()].filter((step) => step.key !== target.key && reaches(step));
}

/** Campos de la salida de un paso del borrador, o `null` si no declara salida. */
export function draftOutputFields(step: DraftStep): Record<string, DraftOutputField> | null {
  switch (step.type) {
    case 'agent':
      return step.config.output?.properties ?? null;
    case 'question':
      return {
        [QUESTION_OUTPUT_FIELD]: {
          type: 'string',
          enum: step.config.options.map((option) => option.value),
        },
      };
    case 'review':
      return REVIEW_OUTPUT_SCHEMA.properties;
    case 'recording':
      return RECORDING_OUTPUT_SCHEMA.properties;
    default:
      return null;
  }
}

/** `true` si el paso puede dejar archivos para otro paso o para una Entrega. */
export const leavesFiles = (step: DraftStep): boolean =>
  (FLOW_STEP_TYPES_WITH_FILES as readonly FlowStepType[]).includes(step.type);

/** Campos que se pueden citar como `{{paso.campo}}` desde el paso dado. */
export function citableFields(draft: FlowDraft, index: number): { step: string; field: string }[] {
  return stepsBefore(draft, index).flatMap((step) =>
    Object.keys(draftOutputFields(step) ?? {}).map((field) => ({ step: step.key, field })),
  );
}

// ---------- Valores de una rama ----------

export type BranchValue = string | number | boolean;

/**
 * `true` si un valor de una rama es del tipo del campo que compara la Condición. La comparación
 * es estricta: `"5"` nunca es igual a `5`, ni `"true"` a `true`. Sin campo conocido, vale todo.
 */
export function fitsField(value: BranchValue, field: DraftOutputField | undefined): boolean {
  switch (field?.type) {
    case undefined:
      return true;
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'string':
      return typeof value === 'string';
    case 'array':
      // Una lista nunca es igual a un valor simple: ninguna rama coincidiría.
      return false;
  }
}

/**
 * Los valores de una rama llevados al tipo de un campo nuevo: `"true"` pasa a `true`, `"5"` a
 * `5`, un número a texto. Lo que no se puede llevar se deja: el formulario lo muestra aparte, como
 * un valor que el campo no puede tomar.
 */
export function fitBranchValues(
  values: readonly BranchValue[],
  field: DraftOutputField | undefined,
): BranchValue[] {
  const fit = (value: BranchValue): BranchValue => {
    if (fitsField(value, field)) return value;
    const text = String(value).trim();
    switch (field?.type) {
      case 'boolean':
        return text === 'true' ? true : text === 'false' ? false : value;
      case 'number':
      case 'integer': {
        const number = text === '' ? Number.NaN : Number(text);
        return fitsField(number, field) && Number.isFinite(number) ? number : value;
      }
      case 'string':
        return String(value);
      default:
        return value;
    }
  };
  const out: BranchValue[] = [];
  for (const value of values.map(fit)) if (!out.includes(value)) out.push(value);
  return out;
}

// ---------- Salida estructurada ----------

export const OUTPUT_FIELD_TYPES = ['string', 'number', 'integer', 'boolean', 'array'] as const;
export type OutputFieldType = (typeof OUTPUT_FIELD_TYPES)[number];
export const OUTPUT_FIELD_TYPE_LABELS: Record<OutputFieldType, string> = {
  string: 'Texto',
  number: 'Número',
  integer: 'Número entero',
  boolean: 'Sí o no',
  array: 'Lista',
};

/** Salida con un campo, para empezar. */
export function newOutput(): DraftOutput {
  return { type: 'object', properties: { resultado: { type: 'string' } }, required: ['resultado'] };
}

function uniqueFieldName(output: DraftOutput, base: string): string {
  if (!Object.hasOwn(output.properties, base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}${n}`;
    if (!Object.hasOwn(output.properties, candidate)) return candidate;
  }
}

export function addOutputField(output: DraftOutput): DraftOutput {
  const name = uniqueFieldName(output, 'campo');
  return { ...output, properties: { ...output.properties, [name]: { type: 'string' } } };
}

export function removeOutputField(output: DraftOutput, name: string): DraftOutput {
  const properties = Object.fromEntries(
    Object.entries(output.properties).filter(([key]) => key !== name),
  );
  return { ...output, properties, required: (output.required ?? []).filter((key) => key !== name) };
}

/**
 * Cambia el nombre de un campo sin moverlo de su lugar. `null` si ya hay otro con ese nombre: un
 * objeto no puede tener dos campos iguales, así que no se aplica.
 */
export function renameOutputField(
  output: DraftOutput,
  from: string,
  to: string,
): DraftOutput | null {
  if (from === to) return output;
  if (Object.hasOwn(output.properties, to)) return null;
  const properties = Object.fromEntries(
    Object.entries(output.properties).map(([key, field]) => [key === from ? to : key, field]),
  );
  return {
    ...output,
    properties,
    required: (output.required ?? []).map((key) => (key === from ? to : key)),
  };
}

export function setOutputField(
  output: DraftOutput,
  name: string,
  field: DraftOutputField,
): DraftOutput {
  return {
    ...output,
    properties: Object.fromEntries(
      Object.entries(output.properties).map(([key, current]) => [
        key,
        key === name ? field : current,
      ]),
    ),
  };
}

export function setOutputRequired(
  output: DraftOutput,
  name: string,
  required: boolean,
): DraftOutput {
  const rest = (output.required ?? []).filter((key) => key !== name);
  return { ...output, required: required ? [...rest, name] : rest };
}

/** El tipo de un campo, cambiado; conserva la descripción y, entre texto y lista de texto, los valores. */
export function changeFieldType(field: DraftOutputField, type: OutputFieldType): DraftOutputField {
  const description = field.description === undefined ? {} : { description: field.description };
  const values =
    field.type === 'string'
      ? field.enum
      : field.type === 'array' && field.items.type === 'string'
        ? field.items.enum
        : undefined;
  const withValues = values === undefined ? {} : { enum: values };
  switch (type) {
    case 'string':
      return { type, ...withValues, ...description };
    case 'array':
      return { type, items: { type: 'string', ...withValues }, ...description };
    default:
      return { type, ...description };
  }
}

// ---------- Problemas junto a su campo ----------

/**
 * Reparte los problemas del validador entre el flujo entero y cada paso, por su posición. Un
 * problema nombra el paso por su clave (o `#n` si la clave no se pudo leer). Con dos pasos de la
 * misma clave, el validador habla del primero, salvo `duplicate_key`, que señala cada repetido.
 */
export function routeProblems(
  draft: FlowDraft,
  problems: readonly FlowProblem[],
): { flow: FlowProblem[]; steps: FlowProblem[][] } {
  const flow: FlowProblem[] = [];
  const steps = draft.steps.map((): FlowProblem[] => []);
  const duplicatesSeen = new Map<string, number>();
  for (const problem of problems) {
    let index = -1;
    if (problem.step !== null) {
      const position = /^#(\d+)$/.exec(problem.step);
      if (position) {
        index = Number(position[1]) - 1;
      } else if (problem.code === 'duplicate_key') {
        const seen = (duplicatesSeen.get(problem.step) ?? 0) + 1;
        duplicatesSeen.set(problem.step, seen);
        index =
          draft.steps.map((step, i) => (step.key === problem.step ? i : -1)).filter((i) => i >= 0)[
            seen
          ] ?? -1;
      } else {
        index = draft.steps.findIndex((step) => step.key === problem.step);
      }
    }
    const list = steps[index];
    if (list) list.push(problem);
    else flow.push(problem);
  }
  return { flow, steps };
}

/**
 * Los lugares del formulario de un paso donde se muestran problemas: una ruta de campo cada uno.
 * Un problema va al lugar más específico que lo contiene (`config.branches.0.values` antes que
 * `config.branches`); el que no cae en ninguno se muestra arriba del paso.
 */
export function stepAnchors(step: DraftStep): string[] {
  const common = ['key', 'name', 'type'];
  const inputs = (value: DraftInputs | undefined) => [
    'inputs',
    'inputs.request',
    'inputs.outputs',
    'inputs.files',
    ...(value?.outputs ?? []).map((_, i) => `inputs.outputs.${i}`),
    ...(value?.files ?? []).map((_, i) => `inputs.files.${i}`),
  ];
  switch (step.type) {
    case 'agent':
      return [
        ...common,
        'config.agent',
        'config.repoAccess',
        'config.repo',
        'config.bundle',
        'config.evidence',
        'config.output',
        'config.output.required',
        ...Object.keys(step.config.output?.properties ?? {}).map(
          (name) => `config.output.properties.${name}`,
        ),
        ...inputs(step.inputs),
        'next',
      ];
    case 'condition':
      return [
        ...common,
        'config.step',
        'config.field',
        'config.branches',
        ...(step.config.branches ?? []).flatMap((_, i) => [
          `config.branches.${i}`,
          `config.branches.${i}.values`,
          `config.branches.${i}.next`,
        ]),
        'config.otherwise',
      ];
    case 'question':
      return [
        ...common,
        'config.text',
        'config.options',
        ...step.config.options.map((_, i) => `config.options.${i}`),
        'config.timeoutSeconds',
        'config.defaultOption',
        'next',
      ];
    case 'review':
      return [
        ...common,
        'config.agent',
        'config.reviews',
        'config.maxRounds',
        ...inputs(step.inputs),
        'next',
      ];
    case 'recording':
      return [...common, 'config.test', 'config.source', 'config.repo', 'next'];
    case 'delivery':
      return [...common, 'config.kind', 'config.text', 'config.step', 'next'];
  }
}

export interface FieldProblems {
  /** Los problemas que se muestran en el lugar `anchor`. */
  at: (anchor: string) => FlowProblem[];
  /** Los que no caen en ningún lugar del formulario: se muestran arriba del paso. */
  rest: FlowProblem[];
}

export function fieldProblems(
  problems: readonly FlowProblem[],
  anchors: readonly string[],
): FieldProblems {
  const placed = new Map<string, FlowProblem[]>();
  const rest: FlowProblem[] = [];
  for (const problem of problems) {
    const field = problem.field;
    const anchor =
      field === null
        ? undefined
        : anchors
            .filter((candidate) => field === candidate || field.startsWith(`${candidate}.`))
            .sort((a, b) => b.length - a.length)[0];
    if (anchor === undefined) {
      rest.push(problem);
      continue;
    }
    placed.set(anchor, [...(placed.get(anchor) ?? []), problem]);
  }
  return { at: (anchor) => placed.get(anchor) ?? [], rest };
}
