import { compareText } from './text.js';
import { z } from 'zod';
import { projectRepoNameSchema, repoAccessSchema } from './branches.js';
import type { ProjectRepoKind } from './enums.js';
import { SANDBOX_INPUTS_DIR } from './prompt.js';
import { escapeSlackText } from './slack.js';
import { VERIFY_OUTPUT_FIELD, VERIFY_RESULTS, verifyConfigSchema } from './verification.js';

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
 *   devuelve el trabajo a su autor: revisa como mucho `maxRounds` veces.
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
  /** Tiempo máximo de un flujo completo, esperas incluidas, si la definición no fija otro. */
  defaultDurationSeconds: 24 * 60 * 60,
  minDurationSeconds: 60,
  maxDurationSeconds: 30 * 24 * 60 * 60,
  maxCostUsd: 10_000,
  /** Elementos que admite una lista dentro de una salida estructurada. */
  maxOutputArrayItems: 500,
  /** Archivos de pasos anteriores que puede recibir un paso, entre todos sus orígenes. */
  maxInputFiles: 20,
  /** Lo que pueden pesar, sumados, los archivos que recibe un paso. */
  maxInputFilesBytes: 200 * 1024 * 1024,
  /** Lo que puede pesar cada archivo que una Entrega sube al hilo. */
  maxDeliveryFileBytes: 50 * 1024 * 1024,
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

/**
 * `null` si el nombre de una prueba tiene forma válida, o el motivo. Solo mira la forma: que sea
 * un archivo de la carpeta de pruebas, sin enlaces, lo comprueba el runner sobre el repo.
 */
export function recordingTestNameProblem(name: string): string | null {
  if (!FLOW_TEST_NAME_PATTERN.test(name)) {
    return 'solo admite letras sin acento, números, punto, guion, guion bajo y "/", y no empieza por "." ni "-" (máximo 200)';
  }
  const parts = name.split('/');
  if (parts.includes('..') || parts.includes('.'))
    return 'no puede contener "." ni ".." como carpeta';
  if (parts.includes('')) return 'no puede terminar en "/" ni tener "//"';
  if (parts.some((part) => part.startsWith('-'))) return 'ninguna parte puede empezar por "-"';
  return null;
}

/** Campo con el que un paso Pregunta deja su respuesta. */
export const QUESTION_OUTPUT_FIELD = 'respuesta';
/** Salida fija de un paso Revisión. */
export const REVIEW_VERDICTS = ['aprobado', 'observaciones'] as const;
export const REVIEW_OUTPUT_FIELDS = {
  verdict: 'veredicto',
  observations: 'observaciones',
} as const;
/**
 * Al llegar a `maxRounds` con observaciones, la Revisión pregunta en el hilo. Estas son las dos
 * respuestas: seguir con el flujo tal como quedó el trabajo, o cancelarlo.
 */
export const REVIEW_QUESTION_ANSWERS = { continue: 'seguir', cancel: 'cancelar' } as const;
/** Cuánto espera esa pregunta. Sin respuesta, el flujo vence (regla 6). */
export const REVIEW_QUESTION_TIMEOUT_SECONDS = 24 * 60 * 60;

/** Salida fija de un paso Grabación (fase 21): si hubo video y qué archivos nativos cambiaron. */
export const RECORDING_VIDEO_VALUES = ['grabado', 'sin-video'] as const;
export const RECORDING_OUTPUT_FIELDS = { video: 'video', nativeChanges: 'cambiosNativos' } as const;
/**
 * Cuando el branch del requerimiento cambia lo nativo, la Grabación pregunta en el hilo si se
 * compila en el host o se entrega sin video. Compilar exige que alguien lo elija (botón o
 * texto); el vencimiento toma "sin video", que no compila nada.
 */
export const NATIVE_BUILD_ANSWERS = { build: 'compilar', skip: 'sin-video' } as const;
export const NATIVE_BUILD_QUESTION_TIMEOUT_SECONDS = 24 * 60 * 60;

// Vacío es lo que deja el diseñador cuando falta elegir algo: se dice eso, y nada más.
const stepKey = z
  .string()
  .min(1, { error: 'Falta la clave del paso', abort: true })
  .regex(
    FLOW_STEP_KEY_PATTERN,
    'La clave de un paso solo admite minúsculas, números y guiones, y empieza por letra (máximo 40)',
  );
/** Un paso citado desde otro (destinos, insumos, condiciones…): misma forma que una clave. */
const stepRef = z
  .string()
  .min(1, { error: 'Falta elegir el paso', abort: true })
  .regex(
    FLOW_STEP_KEY_PATTERN,
    'La clave de un paso solo admite minúsculas, números y guiones, y empieza por letra (máximo 40)',
  );
const fieldName = z
  .string()
  .min(1, { error: 'Falta el campo', abort: true })
  .regex(
    FLOW_FIELD_NAME_PATTERN,
    'El nombre de un campo empieza por minúscula y solo admite letras sin acento, números y guion bajo (máximo 40)',
  );
/** Igual que el nombre de un agente al crearlo. */
const agentName = z
  .string()
  .min(1, { error: 'Falta elegir el agente', abort: true })
  .regex(
    /^[a-z0-9][a-z0-9-]{0,63}$/,
    'El nombre de un agente solo admite minúsculas, números y guiones',
  );
const stepName = z.string().trim().max(80).default('');
const nextSchema = z.array(stepRef).max(FLOW_LIMITS.maxNext).default([]);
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
          step: stepRef,
          fields: z.array(fieldName).min(1).max(FLOW_LIMITS.maxOutputFields).optional(),
        }),
      )
      .max(20)
      .default([]),
    /** Archivos que dejaron pasos anteriores. */
    files: z
      .array(z.strictObject({ step: stepRef }))
      .max(20)
      .default([]),
  })
  .default({ request: true, outputs: [], files: [] });
export type FlowStepInputs = z.infer<typeof inputsSchema>;

const fieldRefSchema = z.strictObject({ step: stepRef, field: fieldName });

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
    /**
     * Repo del proyecto sobre el que trabaja el paso, por nombre. Sin este dato: el repo
     * asignado al agente y, si no tiene, el principal del proyecto.
     */
    repo: projectRepoNameSchema.optional(),
    output: flowOutputSchema.optional(),
    /**
     * Solo en un paso que escribe: al terminar, el agente genera el bundle de JavaScript de la
     * app y el runner lo deja como artefacto, para que una Grabación del branch lo sirva.
     */
    bundle: z.boolean().optional(),
    /**
     * El paso recibe, de solo lectura, la carpeta de evidencias del proyecto en el host del
     * runner (videos de grabaciones ya hechas). Vale también en un paso que escribe: el montaje
     * es de solo lectura.
     */
    evidence: z.boolean().optional(),
    /**
     * Solo en un paso que escribe: comandos (compilar, pruebas) que el runner corre en el
     * sandbox cuando el motor terminó y antes del push. La salida del paso gana el campo
     * `verificacion`, que pone el plano de control.
     */
    verify: verifyConfigSchema.optional(),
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
    step: stepRef,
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
      .number({ error: 'Falta cuánto espera la pregunta, en segundos' })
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
    reviews: stepRef,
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
        .min(1, { error: 'Falta el nombre de la prueba', abort: true })
        .regex(FLOW_TEST_NAME_PATTERN, 'Nombre de prueba inválido')
        .refine((value) => !value.split('/').includes('..'), {
          error: 'El nombre de la prueba no puede contener ".."',
        })
        .refine((value) => recordingTestNameProblem(value) === null, {
          error: 'Nombre de prueba inválido',
        }),
      fieldRefSchema,
    ]),
    /** Qué código se graba: el branch base o el branch del requerimiento. */
    source: z.enum(['base', 'branch']).default('base'),
    /**
     * Repo del proyecto que se graba, por nombre. Sin este dato: con `branch`, el del paso que
     * dejó el bundle; con `base`, el principal del proyecto.
     */
    repo: projectRepoNameSchema.optional(),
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
    z.strictObject({ kind: z.literal('files'), step: stepRef, text: text.optional() }),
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
  /**
   * Tope de costo del flujo en dólares. Se comprueba entre pasos: no corta uno a la mitad. Sin
   * él, no hay tope.
   */
  maxCostUsd: z.number().positive().max(FLOW_LIMITS.maxCostUsd).optional(),
  /** Tiempo máximo del flujo completo, esperas incluidas. Sin él, `defaultDurationSeconds`. */
  maxDurationSeconds: z
    .number()
    .int()
    .min(FLOW_LIMITS.minDurationSeconds)
    .max(FLOW_LIMITS.maxDurationSeconds)
    .optional(),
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
  /** Revisión cuyo autor no escribe, o que ya tiene otro revisor. */
  'review_author',
  /** Bundle pedido a un paso que no escribe, o Grabación del branch sin quien genere el bundle. */
  'recording_bundle',
  /** Verificación pedida a un paso que no escribe, o salida que declara el campo reservado. */
  'verify_step',
  'unknown_agent',
  'inactive_agent',
  /** Repo que no existe en el proyecto, está inactivo o es solo de referencia. */
  'unknown_repo',
  /** La definición es válida, pero el motor todavía no ejecuta ese paso. */
  'not_runnable',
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
  /** `repo`: nombre del repo asignado al agente; `null` o ausente, el principal del proyecto. */
  agents: readonly { name: string; active: boolean; repo?: string | null }[];
  /**
   * Los repos del proyecto. Sin este dato no se comprueba nada de repos (un borrador que todavía
   * no los cargó); el servidor siempre lo pasa.
   */
  repos?: readonly { name: string; kind: ProjectRepoKind; active: boolean; isDefault: boolean }[];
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

/**
 * Salida fija de un paso Revisión, con la forma de cualquier salida estructurada: el revisor la
 * deja en `salida.json` y se valida igual que la de un paso Agente.
 */
export const REVIEW_OUTPUT_SCHEMA: FlowOutputSchema = {
  type: 'object',
  properties: {
    [REVIEW_OUTPUT_FIELDS.verdict]: {
      type: 'string',
      enum: [...REVIEW_VERDICTS],
      description:
        '"aprobado" si el trabajo se puede dar por bueno; "observaciones" si hay algo que su autor debe corregir.',
    },
    [REVIEW_OUTPUT_FIELDS.observations]: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Cada cosa que el autor debe corregir, una por elemento, concreta y con el archivo si aplica. Lista vacía si el veredicto es "aprobado".',
    },
  },
  required: [REVIEW_OUTPUT_FIELDS.verdict, REVIEW_OUTPUT_FIELDS.observations],
};

/**
 * Salida fija de un paso Grabación. `video` dice si se grabó: "sin-video" cuando el branch
 * cambió lo nativo y no se compiló (se respondió así, venció la pregunta o no había hilo). Una
 * Condición puede elegir el camino por ese campo; una Entrega de archivos de una Grabación sin
 * video falla, porque no hay archivos.
 */
export const RECORDING_OUTPUT_SCHEMA: FlowOutputSchema = {
  type: 'object',
  properties: {
    [RECORDING_OUTPUT_FIELDS.video]: { type: 'string', enum: [...RECORDING_VIDEO_VALUES] },
    [RECORDING_OUTPUT_FIELDS.nativeChanges]: { type: 'array', items: { type: 'string' } },
  },
  required: [RECORDING_OUTPUT_FIELDS.video, RECORDING_OUTPUT_FIELDS.nativeChanges],
};

/** Campos de la salida de un paso, o `null` si ese paso no deja salida estructurada. */
export function flowStepOutputFields(step: FlowStep): Record<string, FlowOutputField> | null {
  switch (step.type) {
    case 'agent': {
      const declared = step.config.output?.properties ?? null;
      if (step.config.verify === undefined) return declared;
      // El campo de la verificación lo pone el plano de control, declare o no una salida.
      return {
        ...declared,
        [VERIFY_OUTPUT_FIELD]: { type: 'string', enum: [...VERIFY_RESULTS] },
      };
    }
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

const PLACEHOLDER = /\{\{\s*([^{}\s.]+)\.([^{}\s]+?)\s*\}\}/g;

/** Referencias `{{paso.campo}}` de un texto. */
export function flowTextReferences(value: string): { step: string; field: string }[] {
  return [...value.matchAll(PLACEHOLDER)].map((match) => ({
    step: match[1] ?? '',
    field: match[2] ?? '',
  }));
}

/**
 * A qué pasos se puede llegar desde cada uno siguiendo las flechas (todas las ramas de una
 * Condición cuentan). Lo usa el motor para saber si un paso todavía puede recibir otro camino.
 */
export function flowReachability(definition: FlowDefinition): Map<string, Set<string>> {
  const edges = new Map<string, string[]>();
  for (const step of definition.steps) {
    if (edges.has(step.key)) continue;
    edges.set(
      step.key,
      flowStepTargets(step).flatMap((group) => group.keys),
    );
  }
  const reach = new Map<string, Set<string>>();
  for (const key of edges.keys()) {
    const found = new Set<string>();
    const pending = [...(edges.get(key) ?? [])];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (found.has(next)) continue;
      found.add(next);
      pending.push(...(edges.get(next) ?? []));
    }
    reach.set(key, found);
  }
  return reach;
}

// ---------- Lo que el motor todavía no ejecuta ----------

/** Tipos de paso que el motor de flujos ya sabe ejecutar. */
export const RUNNABLE_FLOW_STEP_TYPES = [
  'agent',
  'condition',
  'question',
  'review',
  'recording',
  'delivery',
] as const satisfies readonly FlowStepType[];

/**
 * Lo que impide ejecutar una definición válida con el motor de hoy: pasos de un tipo que aún
 * no corre. Desde la fase 21 el motor corre todos.
 */
export function flowExecutionProblems(definition: FlowDefinition): FlowProblem[] {
  const problems: FlowProblem[] = [];
  for (const step of definition.steps) {
    if (!(RUNNABLE_FLOW_STEP_TYPES as readonly FlowStepType[]).includes(step.type)) {
      problems.push({
        code: 'not_runnable',
        step: step.key,
        field: 'type',
        message: `Los pasos de tipo ${FLOW_STEP_TYPE_LABELS[step.type]} todavía no se pueden ejecutar.`,
      });
    }
  }
  return problems;
}

/**
 * Tipos de paso que pueden dejar archivos: los que corren en un runner. De ellos salen los
 * archivos que recibe otro paso (`inputs.files`) y los que sube una Entrega de archivos.
 */
export const FLOW_STEP_TYPES_WITH_FILES = [
  'agent',
  'review',
  'recording',
] as const satisfies readonly FlowStepType[];

// ---------- Textos con referencias ----------

/** Lo que se pone donde un texto cita un campo que no tiene valor en esta ejecución. */
export const FLOW_TEXT_MISSING_VALUE = '(sin valor)';
/** Tope de cada valor insertado en un texto. */
export const FLOW_TEXT_MAX_VALUE_CHARS = 3000;

function flowTextValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (
    Array.isArray(value) &&
    value.every((item) => ['string', 'number', 'boolean'].includes(typeof item))
  ) {
    return value.map(String).join(', ');
  }
  return JSON.stringify(value);
}

/**
 * Reemplaza cada `{{paso.campo}}` de un texto por el valor que dejó ese paso. El valor entra
 * como dato: se inserta una sola vez (una referencia dentro de un valor no se vuelve a
 * reemplazar), recortado, y pasado por `escape`, que neutraliza lo que el destino interpretaría
 * (en Slack, menciones y enlaces). Sin valor (el paso no corrió o no dejó el campo) se dice.
 */
export function renderFlowText(
  text: string,
  outputs: ReadonlyMap<string, FlowOutputValue>,
  escape: (value: string) => string = (value) => value,
): string {
  return text.replace(PLACEHOLDER, (_match, step: string, field: string) => {
    const source = outputs.get(step);
    const value: unknown =
      source !== undefined && Object.hasOwn(source, field) ? source[field] : undefined;
    if (value === undefined || value === null) return FLOW_TEXT_MISSING_VALUE;
    const plain = flowTextValue(value);
    return escape(
      plain.length > FLOW_TEXT_MAX_VALUE_CHARS
        ? `${plain.slice(0, FLOW_TEXT_MAX_VALUE_CHARS)}…`
        : plain,
    );
  });
}

/** Tope del texto de una Pregunta: el de una sección de un mensaje de Slack, con margen. */
export const FLOW_QUESTION_MAX_CHARS = 2900;
/** Tope del mensaje de una Entrega. Slack corta los textos mucho más arriba. */
export const FLOW_DELIVERY_MAX_CHARS = 11_000;

const clip = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max)}…` : value;

/**
 * Texto de una Pregunta, ya con los campos citados: lo que se publica en el hilo encima de los
 * botones. Lo usan el motor al abrirla y la vista previa del diseñador.
 */
export function buildFlowQuestionText(
  text: string,
  outputs: ReadonlyMap<string, FlowOutputValue>,
): string {
  return clip(renderFlowText(text, outputs, escapeSlackText), FLOW_QUESTION_MAX_CHARS);
}

/**
 * Mensaje de una Entrega, ya con los campos citados: el texto y, en la de branch, el nombre del
 * branch. Lo usan el motor y la vista previa del diseñador.
 */
export function buildFlowDeliveryText(
  config: Extract<FlowStep, { type: 'delivery' }>['config'],
  outputs: ReadonlyMap<string, FlowOutputValue>,
  branchName: string,
  /** Repos en los que la corrida subió su branch. Sin el dato, o con uno solo, no se nombran. */
  repos?: readonly string[],
): string {
  const rendered =
    config.text === undefined ? '' : renderFlowText(config.text, outputs, escapeSlackText);
  // Con un solo repo, la línea de siempre. Con varios, el mismo branch existe en cada repo en
  // el que algún paso subió trabajo: se nombran. Los nombres de repo vienen de la base.
  const branchLine =
    repos === undefined || repos.length <= 1
      ? `Branch: \`${branchName}\``
      : `Branch \`${branchName}\` en los repos: ${repos.map((repo) => `\`${repo}\``).join(', ')}`;
  const parts = config.kind === 'branch' ? [rendered, branchLine] : [rendered];
  return clip(parts.filter((part) => part.trim() !== '').join('\n\n'), FLOW_DELIVERY_MAX_CHARS);
}

// ---------- Salida estructurada de un paso ----------

export type FlowOutputValue = Record<string, unknown>;

export type FlowOutputCheck =
  { ok: true; output: FlowOutputValue } | { ok: false; problems: string[] };

function scalarProblem(
  field: Exclude<FlowOutputField, { type: 'array' }>,
  value: unknown,
): string | null {
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string') return 'debe ser un texto';
      if (field.enum && !field.enum.includes(value)) {
        return `debe ser uno de: ${field.enum.join(', ')}`;
      }
      return null;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'debe ser un número';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
        ? null
        : 'debe ser un número entero';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'debe ser verdadero o falso';
  }
}

/**
 * Comprueba la salida de un paso contra el esquema que declaró. Devuelve solo los campos
 * declarados: lo que el agente agregue de más se descarta, y un campo opcional en `null`
 * cuenta como ausente.
 */
export function validateFlowOutput(schema: FlowOutputSchema, value: unknown): FlowOutputCheck {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, problems: ['La salida debe ser un objeto JSON.'] };
  }
  const record = value as Record<string, unknown>;
  const problems: string[] = [];
  const output: FlowOutputValue = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    const found = Object.hasOwn(record, name) ? record[name] : undefined;
    if (found === undefined || found === null) {
      if (schema.required.includes(name)) problems.push(`Falta el campo "${name}".`);
      continue;
    }
    if (field.type !== 'array') {
      const problem = scalarProblem(field, found);
      if (problem !== null) problems.push(`El campo "${name}" ${problem}.`);
      else output[name] = found;
      continue;
    }
    if (!Array.isArray(found)) {
      problems.push(`El campo "${name}" debe ser una lista.`);
      continue;
    }
    if (found.length > FLOW_LIMITS.maxOutputArrayItems) {
      problems.push(
        `El campo "${name}" admite como mucho ${FLOW_LIMITS.maxOutputArrayItems} elementos.`,
      );
      continue;
    }
    const bad = found.findIndex((item) => scalarProblem(field.items, item) !== null);
    if (bad >= 0) {
      problems.push(
        `El elemento ${bad + 1} del campo "${name}" ${scalarProblem(field.items, found[bad]) ?? ''}.`,
      );
    } else {
      output[name] = found;
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, output };
}

/** Lee el texto de `salida.json` y lo comprueba contra el esquema del paso. */
export function parseFlowOutput(schema: FlowOutputSchema, text: string): FlowOutputCheck {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, problems: ['El archivo no es JSON válido.'] };
  }
  return validateFlowOutput(schema, value);
}

function exampleScalar(field: Exclude<FlowOutputField, { type: 'array' }>): unknown {
  switch (field.type) {
    case 'string':
      return field.enum?.[0] ?? 'texto';
    case 'boolean':
      return true;
    default:
      return 0;
  }
}

/** Una salida de ejemplo que cumple el esquema. Sirve para la vista previa de un paso. */
export function exampleFlowOutput(fields: Record<string, FlowOutputField>): FlowOutputValue {
  return Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [
      name,
      field.type === 'array' ? [exampleScalar(field.items)] : exampleScalar(field),
    ]),
  );
}

/** Una salida de ejemplo por cada paso que declara salida: los datos de la vista previa. */
export function exampleFlowOutputs(definition: FlowDefinition): Map<string, FlowOutputValue> {
  const examples = new Map<string, FlowOutputValue>();
  for (const step of definition.steps) {
    const fields = flowStepOutputFields(step);
    if (fields !== null && !examples.has(step.key)) {
      examples.set(step.key, exampleFlowOutput(fields));
    }
  }
  return examples;
}

// ---------- Insumos de un paso ----------

/** Lo que recibe un paso que corre un agente, ya elegido según sus `inputs`. */
export interface FlowStepInputData {
  /** El pedido original, o `null` si el paso no lo recibe. */
  request: string | null;
  /** Salidas de pasos anteriores. `null`: ese paso no corrió o no dejó salida. */
  outputs: { step: string; output: FlowOutputValue | null }[];
  /**
   * Archivos de pasos anteriores, uno por cada origen pedido en `inputs.files`. `null`: ese paso
   * no corrió. El runner los deja en `SANDBOX_INPUTS_DIR/<paso>/`.
   */
  files?: FlowStepInputFiles[];
  /** Solo en la vuelta de un autor: las observaciones de la Revisión que le devolvió el trabajo. */
  review?: FlowStepReviewInput;
  /** Solo en un paso Revisión: qué revisa, en qué vuelta va y qué observó en la anterior. */
  reviewing?: FlowStepReviewingInput;
}

/** Un archivo que un paso recibe de otro: un artefacto de la ejecución de ese paso. */
export interface FlowStepInputFile {
  artifactId: string;
  name: string;
  sizeBytes: number;
}

export interface FlowStepInputFiles {
  /** Clave del paso que los dejó. */
  step: string;
  files: FlowStepInputFile[] | null;
}

/** Carpeta del sandbox donde quedan los archivos recibidos de un paso. */
export const sandboxInputsDirFor = (step: string): string => `${SANDBOX_INPUTS_DIR}/${step}`;

/** Tamaño de un archivo para leerlo en un texto: `12,3 KiB`. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1).replace('.', ',')} ${units[unit] ?? ''}`;
}

export interface FlowStepReviewInput {
  /** Clave del paso Revisión. */
  step: string;
  /** Vuelta de la revisión que dejó estas observaciones, desde 1. */
  round: number;
  maxRounds: number;
  observations: string[];
}

export interface FlowStepReviewingInput {
  /** Clave del paso autor. */
  step: string;
  round: number;
  maxRounds: number;
  /** Observaciones de la vuelta anterior. Vacía en la primera. */
  previous: string[];
}

const numbered = (items: readonly string[]): string =>
  items.map((item, index) => `${index + 1}. ${item.trim()}`).join('\n');

/** Elige, según los `inputs` del paso, qué parte del pedido y de las salidas anteriores recibe. */
export function selectFlowStepInputs(
  inputs: FlowStepInputs,
  request: string,
  outputs: ReadonlyMap<string, FlowOutputValue>,
): FlowStepInputData {
  return {
    request: inputs.request ? request : null,
    outputs: inputs.outputs.map((input) => {
      const output = outputs.get(input.step);
      if (output === undefined) return { step: input.step, output: null };
      if (input.fields === undefined) return { step: input.step, output };
      return {
        step: input.step,
        output: Object.fromEntries(
          input.fields
            .filter((name) => Object.hasOwn(output, name))
            .map((name) => [name, output[name]]),
        ),
      };
    }),
  };
}

/**
 * Arma el pedido de un paso Agente con sus insumos. El resultado es un dato: `buildRunPrompt`
 * lo pone entre las marcas del pedido, igual que el de una ejecución suelta.
 */
export function buildFlowStepInstruction(data: FlowStepInputData): string {
  const received = data.files ?? [];
  if (
    data.outputs.length === 0 &&
    received.length === 0 &&
    data.review === undefined &&
    data.reviewing === undefined
  ) {
    return data.request ?? '(Este paso no recibe el pedido ni salidas de otros pasos.)';
  }
  const parts: string[] = [];
  if (data.request !== null) parts.push(`Pedido original de la persona:\n\n${data.request.trim()}`);
  for (const { step, output } of data.outputs) {
    parts.push(
      output === null
        ? `Salida del paso "${step}": ese paso no corrió en esta ejecución.`
        : `Salida del paso "${step}" (JSON):\n\n${JSON.stringify(output, null, 2)}`,
    );
  }
  // La lista de archivos recibidos. Los nombres los puso un agente: van aquí, dentro del pedido,
  // como dato. La carpeta es fija y la arma el runner.
  for (const { step, files } of received) {
    if (files === null) {
      parts.push(`Archivos del paso "${step}": ese paso no corrió en esta ejecución.`);
    } else if (files.length === 0) {
      parts.push(`Archivos del paso "${step}": ese paso no dejó ningún archivo.`);
    } else {
      const dir = sandboxInputsDirFor(step);
      parts.push(
        `Archivos que dejó el paso "${step}". Ya están en la carpeta ${dir}/ (fuera del repo; son copias):\n\n${files
          .map((file) => `- ${dir}/${file.name} (${formatFileSize(file.sizeBytes)})`)
          .join('\n')}`,
      );
    }
  }
  if (data.reviewing !== undefined) {
    const { step, round, maxRounds, previous } = data.reviewing;
    parts.push(
      `Revisas el trabajo del paso "${step}", que está en el repo. Es la vuelta ${round} de ${maxRounds} de esta revisión.`,
    );
    if (previous.length > 0) {
      parts.push(
        `Observaciones que dejó la revisión en la vuelta anterior; el autor ya trabajó sobre ellas:\n\n${numbered(previous)}`,
      );
    }
  }
  if (data.review !== undefined) {
    const { step, round, maxRounds, observations } = data.review;
    parts.push(
      `Tu trabajo anterior ya está en el repo y la revisión "${step}" (vuelta ${round} de ${maxRounds}) dejó estas observaciones. Corrige lo que señalan, sin rehacer lo demás:\n\n${numbered(observations)}`,
    );
  }
  return parts.join('\n\n');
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
      checkFilesRef(step, `inputs.files.${index}`, input.step);
    });
  };
  /** Una referencia a los archivos de un paso anterior: tiene que ser uno que pueda dejarlos. */
  const checkFilesRef = (step: FlowStep, field: string, refKey: string) => {
    const before = problems.length;
    checkRef(step, field, refKey);
    const target = byKey.get(refKey);
    if (
      problems.length === before &&
      target &&
      !(FLOW_STEP_TYPES_WITH_FILES as readonly FlowStepType[]).includes(target.type)
    ) {
      add(
        'unknown_step',
        step,
        field,
        `Pide los archivos de "${refKey}", que es un paso ${FLOW_STEP_TYPE_LABELS[target.type]} y no deja archivos.`,
      );
    }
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

  // Repos. Un paso cita el suyo por nombre; si no lo dice, es el de su agente o el principal.
  const repos = context.repos === undefined ? null : new Map(context.repos.map((r) => [r.name, r]));
  const defaultRepo = context.repos?.find((repo) => repo.isDefault)?.name ?? null;
  const agentRepos = new Map(context.agents.map((agent) => [agent.name, agent.repo ?? null]));
  const checkRepo = (step: FlowStep, name: string | undefined) => {
    if (name === undefined || repos === null) return;
    const repo = repos.get(name);
    if (repo === undefined) {
      add('unknown_repo', step, 'config.repo', `El repo "${name}" no existe en el proyecto.`);
    } else if (!repo.active) {
      add('unknown_repo', step, 'config.repo', `El repo "${name}" está inactivo.`);
    } else if (repo.kind !== 'work') {
      add(
        'unknown_repo',
        step,
        'config.repo',
        `El repo "${name}" es de referencia: solo se consulta, no se trabaja en él.`,
      );
    }
  };
  /** Nombre del repo en el que trabajará un paso Agente, o `null` si aquí no se puede saber. */
  const agentStepRepo = (step: Extract<FlowStep, { type: 'agent' }>): string | null =>
    step.config.repo ?? agentRepos.get(step.config.agent) ?? defaultRepo;

  // Referencias y agentes, paso por paso.
  for (const step of unique) {
    switch (step.type) {
      case 'agent': {
        checkAgent(step, step.config.agent);
        checkRepo(step, step.config.repo);
        checkInputs(step, step.inputs);
        if (step.config.bundle === true && step.config.repoAccess !== 'write') {
          add(
            'recording_bundle',
            step,
            'config.bundle',
            'Solo un paso que escribe (repoAccess: write) genera el bundle: es el código de su branch.',
          );
        }
        if (step.config.verify !== undefined) {
          if (step.config.repoAccess !== 'write') {
            add(
              'verify_step',
              step,
              'config.verify',
              'Solo un paso que escribe (repoAccess: write) se verifica: los comandos corren sobre su trabajo.',
            );
          }
          if (Object.hasOwn(step.config.output?.properties ?? {}, VERIFY_OUTPUT_FIELD)) {
            add(
              'verify_step',
              step,
              'config.output',
              `Con verificación, el campo "${VERIFY_OUTPUT_FIELD}" de la salida lo pone code-mill: quítalo de la salida del paso.`,
            );
          }
        }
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
        } else if (problems.length === before && author?.type === 'agent') {
          if (author.config.repoAccess !== 'write') {
            add(
              'review_author',
              step,
              'config.reviews',
              `Revisa "${author.key}", que no escribe (repoAccess: read): con observaciones no tendría cómo corregir su trabajo.`,
            );
          }
          const other = unique.find(
            (candidate) =>
              candidate.type === 'review' &&
              candidate.key !== step.key &&
              candidate.config.reviews === author.key,
          );
          if (other !== undefined && unique.indexOf(other) < unique.indexOf(step)) {
            add(
              'review_author',
              step,
              'config.reviews',
              `"${author.key}" ya tiene una Revisión ("${other.key}"): un paso admite un solo revisor.`,
            );
          }
        }
        break;
      }
      case 'recording': {
        if (typeof step.config.test !== 'string') {
          checkRef(step, 'config.test', step.config.test.step, step.config.test.field);
        }
        checkRepo(step, step.config.repo);
        if (step.config.source !== 'branch') break;
        // Se graba el bundle del último paso que escribió en el repo de la Grabación: todos los
        // que escriben en él antes tienen que generarlo, o el bundle no sería el del branch.
        const allWritersBefore = unique.filter(
          (candidate): candidate is Extract<FlowStep, { type: 'agent' }> =>
            candidate.type === 'agent' &&
            candidate.config.repoAccess === 'write' &&
            reaches(candidate.key, step.key),
        );
        const recordingRepo = step.config.repo;
        const writerRepos = new Set(allWritersBefore.map(agentStepRepo));
        if (repos !== null && recordingRepo === undefined && writerRepos.size > 1) {
          add(
            'recording_bundle',
            step,
            'config.repo',
            'Antes de esta Grabación escriben pasos en repos distintos: indica qué repo se graba (config.repo).',
          );
        }
        const writersBefore =
          repos === null || recordingRepo === undefined
            ? allWritersBefore
            : allWritersBefore.filter((writer) => agentStepRepo(writer) === recordingRepo);
        if (writersBefore.length === 0) {
          add(
            'recording_bundle',
            step,
            'config.source',
            'Graba el branch del requerimiento, pero ningún paso que escribe corre antes que este.',
          );
        }
        for (const writer of writersBefore) {
          if (writer.config.bundle !== true) {
            add(
              'recording_bundle',
              step,
              'config.source',
              `Graba el branch del requerimiento, pero "${writer.key}" escribe antes y no genera el bundle (config.bundle).`,
            );
          }
        }
        break;
      }
      case 'delivery':
        checkText(step, 'config.text', step.config.text);
        if (step.config.kind === 'files') checkFilesRef(step, 'config.step', step.config.step);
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
              const pair = [a.key, b.key].sort(compareText).join(' ');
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
