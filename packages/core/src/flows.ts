import { z } from 'zod';
import { repoAccessSchema } from './branches.js';

/*
 * Definición de un flujo: la lista de pasos que encadena agentes. La comparten el servidor (que
 * la impone al guardar) y el panel (que avisa antes de guardar).
 *
 * Aquí hay dos cosas: la forma de la definición (esquemas Zod) y `validateFlowDefinition`, que
 * además revisa lo que un esquema no puede ver: referencias, bucles, caminos y escrituras en
 * paralelo. El motor que ejecuta los pasos no vive aquí.
 *
 * Reglas del grafo:
 * - El flujo arranca por el primer paso de la lista.
 * - `next` con varios pasos los abre en paralelo. Las ramas de una Condición no son paralelas:
 *   se toma una sola.
 * - Un paso al que llegan varios caminos espera a todos los que se hayan abierto.
 * - Las flechas no pueden formar un ciclo. La única vuelta es la de un paso Revisión, que
 *   devuelve el trabajo a su autor como mucho `maxRounds` veces.
 */

export const FLOW_LIMITS = {
  maxSteps: 50,
  /** Pasos a los que puede seguir un paso (o una rama de una Condición). */
  maxNext: 10,
  maxOutputFields: 30,
  maxBranches: 20,
  maxOptions: 5,
  maxRounds: 10,
  maxTextLength: 3000,
  minWaitSeconds: 60,
  maxWaitSeconds: 7 * 24 * 60 * 60,
} as const;

export const FLOW_STEP_TYPES = [
  'agent',
  'condition',
  'question',
  'review',
  'recording',
  'delivery',
] as const;
export type FlowStepType = (typeof FLOW_STEP_TYPES)[number];

/** Nombre de cada tipo de paso para mostrar a la persona. */
export const FLOW_STEP_TYPE_LABELS: Record<FlowStepType, string> = {
  agent: 'Agente',
  condition: 'Condición',
  question: 'Pregunta',
  review: 'Revisión',
  recording: 'Grabación',
  delivery: 'Entrega',
};

/** Minúsculas, números y guiones. Identifica al paso dentro del flujo y en `{{paso.campo}}`. */
export const FLOW_STEP_KEY_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** Nombre de un campo de una salida estructurada. */
export const FLOW_FIELD_NAME_PATTERN = /^[a-z][A-Za-z0-9_]{0,39}$/;
/** Nombre de una prueba para un paso Grabación: ruta relativa, nada que parezca una opción. */
export const FLOW_TEST_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;

/** Campo con el que un paso Pregunta deja su respuesta. */
export const QUESTION_OUTPUT_FIELD = 'respuesta';
/** Salida fija de un paso Revisión. */
export const REVIEW_VERDICTS = ['aprobado', 'observaciones'] as const;
export const REVIEW_OUTPUT_FIELDS = {
  verdict: 'veredicto',
  observations: 'observaciones',
} as const;

const stepKey = z
  .string()
  .regex(
    FLOW_STEP_KEY_PATTERN,
    'La clave de un paso solo admite minúsculas, números y guiones, y empieza por letra (máximo 40)',
  );
const fieldName = z
  .string()
  .regex(
    FLOW_FIELD_NAME_PATTERN,
    'El nombre de un campo empieza por minúscula y solo admite letras sin acento, números y guion bajo (máximo 40)',
  );
/** Igual que el nombre de un agente al crearlo. */
const agentName = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,63}$/,
    'El nombre de un agente solo admite minúsculas, números y guiones',
  );
const stepName = z.string().trim().max(80).default('');
const nextSchema = z.array(stepKey).max(FLOW_LIMITS.maxNext).default([]);
const text = z.string().min(1, 'El texto no puede estar vacío').max(FLOW_LIMITS.maxTextLength);

// ---------- Salida estructurada ----------

const fieldDescription = z.string().max(500).optional();
const enumValues = z.array(z.string().min(1).max(100)).min(1).max(50);
const scalarFields = [
  z.strictObject({
    type: z.literal('string'),
    enum: enumValues.optional(),
    description: fieldDescription,
  }),
  z.strictObject({ type: z.literal('number'), description: fieldDescription }),
  z.strictObject({ type: z.literal('integer'), description: fieldDescription }),
  z.strictObject({ type: z.literal('boolean'), description: fieldDescription }),
] as const;

export const flowOutputFieldSchema = z.discriminatedUnion('type', [
  ...scalarFields,
  z.strictObject({
    type: z.literal('array'),
    items: z.discriminatedUnion('type', [...scalarFields]),
    description: fieldDescription,
  }),
]);
export type FlowOutputField = z.infer<typeof flowOutputFieldSchema>;

/**
 * Esquema de la salida de un paso Agente. Es un subconjunto de JSON Schema: un objeto con campos
 * de tipo simple, listas de tipos simples y enumerados de texto.
 */
export const flowOutputSchema = z.strictObject({
  type: z.literal('object'),
  properties: z
    .record(fieldName, flowOutputFieldSchema)
    .refine((value) => Object.keys(value).length > 0, {
      error: 'La salida necesita al menos un campo',
    })
    .refine((value) => Object.keys(value).length <= FLOW_LIMITS.maxOutputFields, {
      error: `La salida admite como mucho ${FLOW_LIMITS.maxOutputFields} campos`,
    }),
  /** Campos que el agente debe dejar siempre. */
  required: z.array(fieldName).max(FLOW_LIMITS.maxOutputFields).default([]),
});
export type FlowOutputSchema = z.infer<typeof flowOutputSchema>;

// ---------- Insumos ----------

/** Qué recibe un paso que corre un agente, además de su prompt de rol. */
const inputsSchema = z
  .strictObject({
    /** El pedido original de la persona. */
    request: z.boolean().default(true),
    /** Salidas de pasos anteriores. Sin `fields`, la salida entera. */
    outputs: z
      .array(
        z.strictObject({
          step: stepKey,
          fields: z.array(fieldName).min(1).max(FLOW_LIMITS.maxOutputFields).optional(),
        }),
      )
      .max(20)
      .default([]),
    /** Archivos que dejaron pasos anteriores. */
    files: z
      .array(z.strictObject({ step: stepKey }))
      .max(20)
      .default([]),
  })
  .default({ request: true, outputs: [], files: [] });
export type FlowStepInputs = z.infer<typeof inputsSchema>;

const fieldRefSchema = z.strictObject({ step: stepKey, field: fieldName });

// ---------- Los seis tipos de paso ----------

const agentStepSchema = z.strictObject({
  key: stepKey,
  name: stepName,
  type: z.literal('agent'),
  config: z.strictObject({
    /** Nombre del agente. La versión exacta se resuelve al crear la ejecución del flujo. */
    agent: agentName,
    /** `write`: el paso deja commits en el branch del requerimiento. */
    repoAccess: repoAccessSchema.default('read'),
    output: flowOutputSchema.optional(),
  }),
  inputs: inputsSchema,
  next: nextSchema,
});

const conditionStepSchema = z.strictObject({
  key: stepKey,
  name: stepName,
  type: z.literal('condition'),
  config: z.strictObject({
    /** Paso anterior y campo de su salida que se compara. */
    step: stepKey,
    field: fieldName,
    /** Se toma la primera rama que tenga el valor. */
    branches: z
      .array(
        z.strictObject({
          values: z
            .array(z.union([z.string().max(200), z.number(), z.boolean()]))
            .min(1, 'Una rama necesita al menos un valor')
            .max(50),
          next: nextSchema,
        }),
      )
      .max(FLOW_LIMITS.maxBranches)
      .default([]),
    /** A dónde sigue si ninguna rama coincide. Vacío: el paso falla. */
    otherwise: nextSchema,
  }),
});

const questionStepSchema = z.strictObject({
  key: stepKey,
  name: stepName,
  type: z.literal('question'),
  config: z.strictObject({
    /** Admite `{{paso.campo}}`. */
    text,
    options: z
      .array(
        z.strictObject({
          value: z.string().min(1).max(75),
          label: z.string().trim().min(1).max(75),
        }),
      )
      .min(2, 'Una pregunta necesita al menos dos opciones')
      .max(FLOW_LIMITS.maxOptions),
    timeoutSeconds: z
      .number()
      .int()
      .min(FLOW_LIMITS.minWaitSeconds)
      .max(FLOW_LIMITS.maxWaitSeconds),
    /** Valor que se toma si nadie responde a tiempo. Sin él, el flujo vence. */
    defaultOption: z.string().min(1).max(75).optional(),
  }),
  next: nextSchema,
});

const reviewStepSchema = z.strictObject({
  key: stepKey,
  name: stepName,
  type: z.literal('review'),
  config: z.strictObject({
    /** Agente revisor. Siempre de solo lectura. */
    agent: agentName,
    /** Paso Agente cuyo trabajo se revisa y al que se vuelve con las observaciones. */
    reviews: stepKey,
    maxRounds: z
      .number({ error: 'Una Revisión necesita su máximo de vueltas (maxRounds)' })
      .int()
      .min(1)
      .max(FLOW_LIMITS.maxRounds),
  }),
  inputs: inputsSchema,
  next: nextSchema,
});

const recordingStepSchema = z.strictObject({
  key: stepKey,
  name: stepName,
  type: z.literal('recording'),
  config: z.strictObject({
    /** Nombre fijo de una prueba del repo, o el campo de una salida anterior que lo trae. */
    test: z.union([
      z
        .string()
        .regex(FLOW_TEST_NAME_PATTERN, 'Nombre de prueba inválido')
        .refine((value) => !value.split('/').includes('..'), {
          error: 'El nombre de la prueba no puede contener ".."',
        }),
      fieldRefSchema,
    ]),
    /** Qué código se graba: el branch base o el branch del requerimiento. */
    source: z.enum(['base', 'branch']).default('base'),
  }),
  next: nextSchema,
});

const deliveryStepSchema = z.strictObject({
  key: stepKey,
  name: stepName,
  type: z.literal('delivery'),
  config: z.discriminatedUnion('kind', [
    /** Un texto; admite `{{paso.campo}}`. */
    z.strictObject({ kind: z.literal('text'), text }),
    /** El nombre del branch del requerimiento. */
    z.strictObject({ kind: z.literal('branch'), text: text.optional() }),
    /** Los archivos que dejó un paso anterior. */
    z.strictObject({ kind: z.literal('files'), step: stepKey, text: text.optional() }),
  ]),
  next: nextSchema,
});

export const flowStepSchema = z.discriminatedUnion('type', [
  agentStepSchema,
  conditionStepSchema,
  questionStepSchema,
  reviewStepSchema,
  recordingStepSchema,
  deliveryStepSchema,
]);
export type FlowStep = z.infer<typeof flowStepSchema>;

export const flowDefinitionSchema = z.strictObject({
  /** El flujo arranca por el primero. */
  steps: z
    .array(flowStepSchema)
    .min(1, 'El flujo necesita al menos un paso')
    .max(FLOW_LIMITS.maxSteps),
});
/** Definición ya validada en su forma, con los valores por defecto puestos. */
export type FlowDefinition = z.infer<typeof flowDefinitionSchema>;

// ---------- Problemas ----------

export const FLOW_PROBLEM_CODES = [
  /** La definición no tiene la forma esperada. */
  'structure',
  'duplicate_key',
  'unknown_step',
  'unknown_field',
  /** Referencia a un paso que no corre antes que este. */
  'not_before',
  /** Paso que no sigue hacia ningún lado. */
  'no_exit',
  'unreachable',
  /** Bucle sin máximo. */
  'loop',
  'parallel_write',
  'unknown_agent',
  'inactive_agent',
] as const;
export type FlowProblemCode = (typeof FLOW_PROBLEM_CODES)[number];

export const flowProblemSchema = z.object({
  code: z.enum(FLOW_PROBLEM_CODES),
  /** Clave del paso, o `null` si el problema es de la definición entera. */
  step: z.string().nullable(),
  /** Ruta del campo dentro del paso, por ejemplo `config.agent`. */
  field: z.string().nullable(),
  message: z.string(),
});
export type FlowProblem = z.infer<typeof flowProblemSchema>;

/** Lo que el validador necesita saber de fuera de la definición. */
export interface FlowValidationContext {
  agents: readonly { name: string; active: boolean }[];
}

export interface FlowValidation {
  /** La definición con sus valores por defecto; `null` si ni siquiera tiene la forma esperada. */
  definition: FlowDefinition | null;
  problems: FlowProblem[];
}

/** Un problema en una línea, nombrando el paso y el campo. */
export function describeFlowProblem(problem: FlowProblem): string {
  const where =
    problem.step === null
      ? ''
      : `Paso "${problem.step}"${problem.field === null ? '' : ` (${problem.field})`}: `;
  return `${where}${problem.message}`;
}

// ---------- Lectura de la definición ----------

interface TargetGroup {
  /** Campo del paso donde están escritos estos destinos. */
  field: string;
  keys: string[];
}

/** Destinos de un paso, agrupados: los de un mismo grupo se abren a la vez. */
export function flowStepTargets(step: FlowStep): TargetGroup[] {
  if (step.type !== 'condition') return [{ field: 'next', keys: step.next }];
  return [
    ...step.config.branches.map((branch, index) => ({
      field: `config.branches.${index}.next`,
      keys: branch.next,
    })),
    { field: 'config.otherwise', keys: step.config.otherwise },
  ];
}

/** Campos de la salida de un paso, o `null` si ese paso no deja salida estructurada. */
export function flowStepOutputFields(step: FlowStep): Record<string, FlowOutputField> | null {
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
      return {
        [REVIEW_OUTPUT_FIELDS.verdict]: { type: 'string', enum: [...REVIEW_VERDICTS] },
        [REVIEW_OUTPUT_FIELDS.observations]: { type: 'array', items: { type: 'string' } },
      };
    default:
      return null;
  }
}

const PLACEHOLDER = /\{\{\s*([^{}\s.]+)\.([^{}\s]+?)\s*\}\}/g;

/** Referencias `{{paso.campo}}` de un texto. */
export function flowTextReferences(value: string): { step: string; field: string }[] {
  return [...value.matchAll(PLACEHOLDER)].map((match) => ({
    step: match[1] ?? '',
    field: match[2] ?? '',
  }));
}

// ---------- Validador ----------

function structureProblems(input: unknown, error: z.ZodError): FlowProblem[] {
  const steps: unknown =
    typeof input === 'object' && input !== null ? (input as { steps?: unknown }).steps : undefined;
  return error.issues.map((issue) => {
    const [root, index, ...rest] = issue.path;
    if (root !== 'steps' || typeof index !== 'number') {
      return {
        code: 'structure',
        step: null,
        field: issue.path.length > 0 ? issue.path.join('.') : null,
        message: issue.message,
      };
    }
    const raw: unknown = Array.isArray(steps) ? steps[index] : undefined;
    const key =
      typeof raw === 'object' && raw !== null ? (raw as { key?: unknown }).key : undefined;
    return {
      code: 'structure',
      // Sin una clave legible se nombra por su posición.
      step: typeof key === 'string' && key !== '' ? key : `#${index + 1}`,
      field: rest.length > 0 ? rest.join('.') : null,
      message: issue.message,
    };
  });
}

/**
 * Revisa una definición y devuelve todos sus problemas, cada uno con el paso y el campo. Sin
 * problemas, la definición se puede guardar.
 */
export function validateFlowDefinition(
  input: unknown,
  context: FlowValidationContext,
): FlowValidation {
  const parsed = flowDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    return { definition: null, problems: structureProblems(input, parsed.error) };
  }
  const definition = parsed.data;
  const { steps } = definition;
  const problems: FlowProblem[] = [];
  const add = (code: FlowProblemCode, step: FlowStep, field: string | null, message: string) => {
    problems.push({ code, step: step.key, field, message });
  };

  // Claves repetidas. De aquí en adelante cada clave nombra al primer paso que la usa.
  const byKey = new Map<string, FlowStep>();
  for (const step of steps) {
    if (byKey.has(step.key)) {
      add('duplicate_key', step, 'key', `Hay más de un paso con la clave "${step.key}".`);
    } else {
      byKey.set(step.key, step);
    }
  }
  const unique = [...byKey.values()];

  // Destinos que no existen, y la lista de flechas válidas.
  const edges = new Map<string, { to: string; field: string }[]>();
  for (const step of unique) {
    const out: { to: string; field: string }[] = [];
    for (const group of flowStepTargets(step)) {
      for (const key of group.keys) {
        if (!byKey.has(key)) {
          add('unknown_step', step, group.field, `Sigue hacia "${key}", que no existe.`);
        } else if (!out.some((edge) => edge.to === key)) {
          out.push({ to: key, field: group.field });
        }
      }
    }
    edges.set(step.key, out);
  }

  // Pasos sin salida hacia ningún lado.
  for (const step of unique) {
    if (step.type === 'condition') {
      if (step.config.branches.length === 0) {
        add(
          'no_exit',
          step,
          'config.branches',
          'La condición no tiene ramas: no sigue hacia ningún lado.',
        );
      }
      step.config.branches.forEach((branch, index) => {
        if (branch.next.length === 0) {
          add(
            'no_exit',
            step,
            `config.branches.${index}.next`,
            `La rama ${index + 1} no sigue hacia ningún paso.`,
          );
        }
      });
    } else if (step.type === 'question' && step.next.length === 0) {
      add(
        'no_exit',
        step,
        'next',
        'La pregunta no sigue hacia ningún paso: nadie usaría la respuesta.',
      );
    }
  }

  // Bucles: cualquier ciclo de flechas es un bucle sin máximo.
  const state = new Map<string, 'open' | 'done'>();
  const visit = (key: string): void => {
    state.set(key, 'open');
    for (const edge of edges.get(key) ?? []) {
      const seen = state.get(edge.to);
      if (seen === 'open') {
        const step = byKey.get(key);
        if (step) {
          add(
            'loop',
            step,
            edge.field,
            edge.to === key
              ? 'Bucle sin máximo: el paso sigue hacia sí mismo. La única vuelta permitida es la de un paso Revisión, con su máximo.'
              : `Bucle sin máximo: desde aquí se vuelve a "${edge.to}". La única vuelta permitida es la de un paso Revisión, con su máximo.`,
          );
        }
      } else if (seen === undefined) {
        visit(edge.to);
      }
    }
    state.set(key, 'done');
  };
  for (const step of unique) if (!state.has(step.key)) visit(step.key);

  // A qué pasos se llega desde cada uno (sin contarse a sí mismo, salvo que haya un ciclo).
  const reach = new Map<string, Set<string>>();
  for (const step of unique) {
    const found = new Set<string>();
    const pending = (edges.get(step.key) ?? []).map((edge) => edge.to);
    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
      if (found.has(key)) continue;
      found.add(key);
      for (const edge of edges.get(key) ?? []) pending.push(edge.to);
    }
    reach.set(step.key, found);
  }
  const reaches = (from: string, to: string): boolean => reach.get(from)?.has(to) ?? false;

  // Pasos a los que no se llega desde el primero.
  const [first] = unique;
  for (const step of unique.slice(1)) {
    if (first && !reaches(first.key, step.key)) {
      add(
        'unreachable',
        step,
        null,
        `Ningún camino llega a este paso desde el primero ("${first.key}").`,
      );
    }
  }

  /** Comprueba una referencia a un paso anterior y, si se da, a un campo de su salida. */
  const checkRef = (
    step: FlowStep,
    field: string,
    refKey: string,
    refField?: string,
  ): FlowOutputField | null => {
    const target = byKey.get(refKey);
    if (!target) {
      add('unknown_step', step, field, `Se refiere al paso "${refKey}", que no existe.`);
      return null;
    }
    if (!reaches(target.key, step.key) || target.key === step.key) {
      add(
        'not_before',
        step,
        field,
        `Se refiere al paso "${refKey}", que no corre antes que este.`,
      );
      return null;
    }
    if (refField === undefined) return null;
    const fields = flowStepOutputFields(target);
    const found = fields && Object.hasOwn(fields, refField) ? fields[refField] : undefined;
    if (found === undefined) {
      add(
        'unknown_field',
        step,
        field,
        fields === null
          ? `Usa el campo "${refField}" del paso "${refKey}", que no declara una salida.`
          : `El paso "${refKey}" no tiene el campo "${refField}" en su salida.`,
      );
      return null;
    }
    return found;
  };
  const checkText = (step: FlowStep, field: string, value: string | undefined) => {
    for (const ref of flowTextReferences(value ?? '')) {
      checkRef(step, field, ref.step, ref.field);
    }
  };
  const checkInputs = (step: FlowStep, inputs: FlowStepInputs) => {
    inputs.outputs.forEach((input, index) => {
      const field = `inputs.outputs.${index}`;
      if (input.fields === undefined) {
        const target = byKey.get(input.step);
        checkRef(step, field, input.step);
        if (target && reaches(target.key, step.key) && flowStepOutputFields(target) === null) {
          add(
            'unknown_field',
            step,
            field,
            `Recibe la salida del paso "${input.step}", que no declara una salida.`,
          );
        }
        return;
      }
      // Con el primer campo se comprueba también el paso; los demás solo si el paso sirve.
      const [head, ...rest] = input.fields;
      const before = problems.length;
      checkRef(step, field, input.step, head);
      const stepIsUsable = problems
        .slice(before)
        .every((problem) => problem.code === 'unknown_field');
      if (stepIsUsable) for (const name of rest) checkRef(step, field, input.step, name);
    });
    inputs.files.forEach((input, index) => {
      checkRef(step, `inputs.files.${index}`, input.step);
    });
  };

  const agents = new Map(context.agents.map((agent) => [agent.name, agent.active]));
  const checkAgent = (step: FlowStep, name: string) => {
    const active = agents.get(name);
    if (active === undefined) {
      add('unknown_agent', step, 'config.agent', `El agente "${name}" no existe.`);
    } else if (!active) {
      add('inactive_agent', step, 'config.agent', `El agente "${name}" está inactivo.`);
    }
  };

  // Referencias y agentes, paso por paso.
  for (const step of unique) {
    switch (step.type) {
      case 'agent': {
        checkAgent(step, step.config.agent);
        checkInputs(step, step.inputs);
        const { output } = step.config;
        for (const name of output?.required ?? []) {
          if (output && !Object.hasOwn(output.properties, name)) {
            add(
              'unknown_field',
              step,
              'config.output.required',
              `"${name}" está en "required" y no es un campo de la salida.`,
            );
          }
        }
        break;
      }
      case 'condition': {
        const found = checkRef(step, 'config.field', step.config.step, step.config.field);
        const allowed = found?.type === 'string' ? found.enum : undefined;
        if (allowed) {
          step.config.branches.forEach((branch, index) => {
            for (const value of branch.values) {
              if (typeof value !== 'string' || !allowed.includes(value)) {
                add(
                  'unknown_field',
                  step,
                  `config.branches.${index}.values`,
                  `"${String(value)}" no es uno de los valores de "${step.config.step}.${step.config.field}" (${allowed.join(', ')}).`,
                );
              }
            }
          });
        }
        break;
      }
      case 'question': {
        checkText(step, 'config.text', step.config.text);
        const values = step.config.options.map((option) => option.value);
        if (new Set(values).size !== values.length) {
          add('structure', step, 'config.options', 'Dos opciones tienen el mismo valor.');
        }
        const fallback = step.config.defaultOption;
        if (fallback !== undefined && !values.includes(fallback)) {
          add(
            'unknown_field',
            step,
            'config.defaultOption',
            `"${fallback}" no es el valor de ninguna opción.`,
          );
        }
        break;
      }
      case 'review': {
        checkAgent(step, step.config.agent);
        checkInputs(step, step.inputs);
        const before = problems.length;
        checkRef(step, 'config.reviews', step.config.reviews);
        const author = byKey.get(step.config.reviews);
        if (problems.length === before && author && author.type !== 'agent') {
          add(
            'unknown_step',
            step,
            'config.reviews',
            `Revisa "${author.key}", que no es un paso Agente.`,
          );
        }
        break;
      }
      case 'recording':
        if (typeof step.config.test !== 'string') {
          checkRef(step, 'config.test', step.config.test.step, step.config.test.field);
        }
        break;
      case 'delivery':
        checkText(step, 'config.text', step.config.text);
        if (step.config.kind === 'files') checkRef(step, 'config.step', step.config.step);
        break;
    }
  }

  // Escrituras en paralelo. Una Revisión cuenta como escritura si su autor escribe: al
  // devolverle el trabajo lo pone a escribir otra vez.
  const writes = (step: FlowStep): boolean => {
    if (step.type === 'agent') return step.config.repoAccess === 'write';
    if (step.type !== 'review') return false;
    const author = byKey.get(step.config.reviews);
    return author?.type === 'agent' && author.config.repoAccess === 'write';
  };
  const writersFrom = (key: string): FlowStep[] =>
    [key, ...(reach.get(key) ?? [])].flatMap((candidate) => {
      const step = byKey.get(candidate);
      return step && writes(step) ? [step] : [];
    });
  const reported = new Set<string>();
  for (const fork of unique) {
    for (const group of flowStepTargets(fork)) {
      const branches = [...new Set(group.keys)].filter((key) => byKey.has(key));
      branches.forEach((left, index) => {
        for (const right of branches.slice(index + 1)) {
          for (const a of writersFrom(left)) {
            for (const b of writersFrom(right)) {
              if (a.key === b.key || reaches(a.key, b.key) || reaches(b.key, a.key)) continue;
              const pair = [a.key, b.key].sort().join(' ');
              if (reported.has(pair)) continue;
              reported.add(pair);
              add(
                'parallel_write',
                a,
                a.type === 'agent' ? 'config.repoAccess' : 'config.reviews',
                `Escribe y puede correr a la vez que "${b.key}", que también escribe: los dos se abren en paralelo desde "${fork.key}". Los pasos que escriben van uno tras otro.`,
              );
            }
          }
        }
      });
    }
  }

  return { definition, problems };
}

// ---------- Comparar, exportar e importar ----------

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]),
  );
}

/** `true` si dos definiciones dicen lo mismo, sin importar el orden de sus claves. */
export function sameFlowDefinition(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Archivo con el que se exporta un flujo. */
export const flowFileSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  definition: z.unknown(),
});

export type FlowFileResult =
  | { ok: true; name: string | null; description: string | null; definition: unknown }
  | { ok: false; error: string };

/**
 * Lee un archivo JSON con un flujo: el que produce "Exportar" (nombre, descripción y definición)
 * o una definición suelta. No valida la definición; eso lo hace `validateFlowDefinition`.
 */
export function parseFlowFile(content: string): FlowFileResult {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return { ok: false, error: 'El archivo no es JSON válido' };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, error: 'El archivo debe contener un objeto JSON' };
  }
  if ('steps' in data) return { ok: true, name: null, description: null, definition: data };
  const file = flowFileSchema.safeParse(data);
  if (!file.success || file.data.definition === undefined) {
    return {
      ok: false,
      error: 'El archivo no trae una definición: se espera "definition" o "steps"',
    };
  }
  return {
    ok: true,
    name: file.data.name ?? null,
    description: file.data.description ?? null,
    definition: file.data.definition,
  };
}
