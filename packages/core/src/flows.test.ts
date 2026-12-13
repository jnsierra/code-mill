import { describe, expect, it } from 'vitest';
import {
  FLOW_LIMITS,
  FLOW_STEP_TYPES,
  FLOW_TEXT_MAX_VALUE_CHARS,
  FLOW_TEXT_MISSING_VALUE,
  REVIEW_OUTPUT_SCHEMA,
  FLOW_DELIVERY_MAX_CHARS,
  FLOW_QUESTION_MAX_CHARS,
  buildFlowDeliveryText,
  buildFlowQuestionText,
  buildFlowStepInstruction,
  exampleFlowOutputs,
  describeFlowProblem,
  exampleFlowOutput,
  flowExecutionProblems,
  flowOutputSchema,
  flowStepOutputFields,
  flowReachability,
  flowTextReferences,
  formatFileSize,
  parseFlowFile,
  parseFlowOutput,
  renderFlowText,
  sameFlowDefinition,
  selectFlowStepInputs,
  validateFlowDefinition,
  validateFlowOutput,
  type FlowDefinition,
  type FlowProblemCode,
  type FlowValidationContext,
  recordingTestNameProblem,
  RECORDING_OUTPUT_SCHEMA,
} from './flows.js';
import { SANDBOX_EVIDENCE_DIR, buildRunPrompt } from './prompt.js';
import { escapeSlackText } from './slack.js';

const context: FlowValidationContext = {
  agents: [
    { name: 'clasificador', active: true },
    { name: 'desarrollador', active: true },
    { name: 'revisor', active: true },
    { name: 'retirado', active: false },
  ],
};

type Step = Record<string, unknown>;

const agent = (key: string, extra: Step = {}, config: Step = {}): Step => ({
  key,
  type: 'agent',
  config: { agent: 'desarrollador', ...config },
  ...extra,
});
const writer = (key: string, extra: Step = {}): Step => agent(key, extra, { repoAccess: 'write' });

/** Un flujo con los seis tipos de paso, sin problemas. */
const complete = () => ({
  steps: [
    {
      key: 'clasificar',
      name: 'Clasificar el pedido',
      type: 'agent',
      config: {
        agent: 'clasificador',
        output: {
          type: 'object',
          properties: {
            tipo: { type: 'string', enum: ['ayuda', 'desarrollo'] },
            prueba: { type: 'string', description: 'Prueba de Maestro que lo recorre' },
            etiquetas: { type: 'array', items: { type: 'string' } },
          },
          required: ['tipo'],
        },
      },
      next: ['decidir'],
    },
    {
      key: 'decidir',
      type: 'condition',
      config: {
        step: 'clasificar',
        field: 'tipo',
        branches: [
          { values: ['desarrollo'], next: ['implementar'] },
          { values: ['ayuda'], next: ['preguntar'] },
        ],
      },
    },
    {
      key: 'implementar',
      type: 'agent',
      config: { agent: 'desarrollador', repoAccess: 'write' },
      inputs: { outputs: [{ step: 'clasificar', fields: ['tipo', 'etiquetas'] }] },
      next: ['revisar'],
    },
    {
      key: 'revisar',
      type: 'review',
      config: { agent: 'revisor', reviews: 'implementar', maxRounds: 3 },
      next: ['entregar-branch'],
    },
    { key: 'entregar-branch', type: 'delivery', config: { kind: 'branch' } },
    {
      key: 'preguntar',
      type: 'question',
      config: {
        text: 'Lo pedido es de tipo {{clasificar.tipo}}. ¿Manual o video?',
        options: [
          { value: 'manual', label: 'Manual' },
          { value: 'video', label: 'Video' },
        ],
        timeoutSeconds: 3600,
        defaultOption: 'manual',
      },
      next: ['formato'],
    },
    {
      key: 'formato',
      type: 'condition',
      config: {
        step: 'preguntar',
        field: 'respuesta',
        branches: [{ values: ['video'], next: ['grabar'] }],
        otherwise: ['entregar-texto'],
      },
    },
    {
      key: 'grabar',
      type: 'recording',
      config: { test: { step: 'clasificar', field: 'prueba' } },
      next: ['entregar-video'],
    },
    { key: 'entregar-video', type: 'delivery', config: { kind: 'files', step: 'grabar' } },
    {
      key: 'entregar-texto',
      type: 'delivery',
      config: { kind: 'text', text: 'Elegiste {{ preguntar.respuesta }}.' },
    },
  ],
});

function problemsOf(definition: unknown, ctx = context) {
  return validateFlowDefinition(definition, ctx).problems;
}

/** Comprueba que hay exactamente un problema, de ese código y en ese paso. */
function expectOnly(definition: unknown, code: FlowProblemCode, step: string, field?: string) {
  const problems = problemsOf(definition);
  expect(problems, JSON.stringify(problems)).toHaveLength(1);
  expect(problems[0]).toMatchObject({ code, step, ...(field === undefined ? {} : { field }) });
  return problems[0]?.message ?? '';
}

describe('definición de un flujo', () => {
  it('acepta un flujo con los seis tipos de paso', () => {
    const result = validateFlowDefinition(complete(), context);

    expect(result.problems).toEqual([]);
    expect(new Set(result.definition?.steps.map((step) => step.type))).toEqual(
      new Set(FLOW_STEP_TYPES),
    );
  });

  it('pone los valores por defecto', () => {
    const { definition } = validateFlowDefinition({ steps: [agent('uno')] }, context);

    expect(definition?.steps[0]).toEqual({
      key: 'uno',
      name: '',
      type: 'agent',
      config: { agent: 'desarrollador', repoAccess: 'read' },
      inputs: { request: true, outputs: [], files: [] },
      next: [],
    });
  });

  it('lo que no tiene la forma esperada sale como problema del paso y del campo', () => {
    const problems = problemsOf({
      steps: [
        agent('uno', { next: ['dos'] }),
        { key: 'dos', type: 'agent', config: { agent: 'desarrollador', sorpresa: true } },
        { key: 'Tres', type: 'agent', config: { agent: 'desarrollador' } },
        { type: 'entrega', config: {} },
      ],
    });

    expect(problems.every((problem) => problem.code === 'structure')).toBe(true);
    expect(problems).toContainEqual(expect.objectContaining({ step: 'dos', field: 'config' }));
    expect(problems).toContainEqual(expect.objectContaining({ step: 'Tres', field: 'key' }));
    expect(problems).toContainEqual(expect.objectContaining({ step: '#4', field: 'type' }));
  });

  it('rechaza lo que no es una definición', () => {
    for (const input of [undefined, null, 'texto', [], {}, { steps: [] }]) {
      const result = validateFlowDefinition(input, context);
      expect(result.definition).toBeNull();
      expect(result.problems.length).toBeGreaterThan(0);
    }
  });

  it('el nombre de una prueba no puede salir de su carpeta ni parecer una opción', () => {
    const recording = (test: unknown) => ({
      steps: [{ key: 'grabar', type: 'recording', config: { test } }],
    });

    expect(problemsOf(recording('login/entrar.yaml'))).toEqual([]);
    for (const test of [
      '../fuera.yaml',
      'a/../../b.yaml',
      '-rf',
      '/abs.yaml',
      'a b.yaml',
      '',
      'a//b.yaml',
      'a/./b.yaml',
      'a/-x.yaml',
      'carpeta/',
    ]) {
      expect(problemsOf(recording(test)), test).toContainEqual(
        expect.objectContaining({ code: 'structure', step: 'grabar' }),
      );
    }
  });
});

describe('recordingTestNameProblem', () => {
  it('acepta rutas relativas sencillas y rechaza lo que podría salir de la carpeta', () => {
    for (const ok of ['entrar.yaml', 'auth/entrar.yaml', 'a_b/c-d.e.yaml']) {
      expect(recordingTestNameProblem(ok), ok).toBeNull();
    }
    for (const bad of [
      '../x.yaml',
      'a/../x',
      './x',
      'a/./x',
      '/x',
      'a//x',
      'a/',
      '-x',
      'a/-x',
      'a b',
    ]) {
      expect(recordingTestNameProblem(bad), bad).not.toBeNull();
    }
  });
});

describe('problemas que detecta el validador', () => {
  it('dos pasos con la misma clave', () => {
    expectOnly(
      { steps: [agent('uno', { next: ['dos'] }), agent('dos'), agent('dos')] },
      'duplicate_key',
      'dos',
      'key',
    );
  });

  it('un paso que sigue hacia otro que no existe', () => {
    const message = expectOnly(
      { steps: [agent('uno', { next: ['fantasma'] })] },
      'unknown_step',
      'uno',
      'next',
    );
    expect(message).toContain('"fantasma"');
  });

  it('una condición sin ramas no tiene salida', () => {
    const definition = {
      steps: [
        agent(
          'uno',
          { next: ['decidir'] },
          { output: { type: 'object', properties: { ok: { type: 'boolean' } } } },
        ),
        { key: 'decidir', type: 'condition', config: { step: 'uno', field: 'ok' } },
      ],
    };
    expectOnly(definition, 'no_exit', 'decidir', 'config.branches');
  });

  it('una rama de condición sin destino no tiene salida', () => {
    const definition = {
      steps: [
        agent(
          'uno',
          { next: ['decidir'] },
          { output: { type: 'object', properties: { ok: { type: 'boolean' } } } },
        ),
        {
          key: 'decidir',
          type: 'condition',
          config: {
            step: 'uno',
            field: 'ok',
            branches: [
              { values: [true], next: ['dos'] },
              { values: [false], next: [] },
            ],
          },
        },
        agent('dos'),
      ],
    };
    expectOnly(definition, 'no_exit', 'decidir', 'config.branches.1.next');
  });

  it('una pregunta que no sigue hacia ningún paso no tiene salida', () => {
    const definition = {
      steps: [
        {
          key: 'preguntar',
          type: 'question',
          config: {
            text: '¿Sigo?',
            options: [
              { value: 'si', label: 'Sí' },
              { value: 'no', label: 'No' },
            ],
            timeoutSeconds: 600,
          },
        },
      ],
    };
    expectOnly(definition, 'no_exit', 'preguntar', 'next');
  });

  it('un paso al que no llega ningún camino', () => {
    expectOnly({ steps: [agent('uno'), agent('suelto')] }, 'unreachable', 'suelto');
  });

  it('un bucle de flechas es un bucle sin máximo', () => {
    const message = expectOnly(
      {
        steps: [
          agent('uno', { next: ['dos'] }),
          agent('dos', { next: ['tres'] }),
          agent('tres', { next: ['dos'] }),
        ],
      },
      'loop',
      'tres',
      'next',
    );
    expect(message).toContain('Bucle sin máximo');
    expect(message).toContain('"dos"');
  });

  it('un paso que sigue hacia sí mismo es un bucle sin máximo', () => {
    expectOnly({ steps: [agent('uno', { next: ['uno'] })] }, 'loop', 'uno', 'next');
  });

  it('una Revisión sin máximo de vueltas', () => {
    const problems = problemsOf({
      steps: [
        writer('escribir', { next: ['revisar'] }),
        { key: 'revisar', type: 'review', config: { agent: 'revisor', reviews: 'escribir' } },
      ],
    });

    expect(problems).toEqual([
      {
        code: 'structure',
        step: 'revisar',
        field: 'config.maxRounds',
        message: 'Una Revisión necesita su máximo de vueltas (maxRounds)',
      },
    ]);
  });

  it('una Revisión cuyo autor no escribe', () => {
    const message = expectOnly(
      {
        steps: [
          agent('leer', { next: ['revisar'] }),
          {
            key: 'revisar',
            type: 'review',
            config: { agent: 'revisor', reviews: 'leer', maxRounds: 2 },
          },
        ],
      },
      'review_author',
      'revisar',
      'config.reviews',
    );
    expect(message).toContain('"leer", que no escribe');
  });

  it('dos Revisiones del mismo autor: un paso admite un solo revisor', () => {
    const review = (key: string, next: string[] = []) => ({
      key,
      type: 'review',
      config: { agent: 'revisor', reviews: 'escribir', maxRounds: 2 },
      next,
    });
    const message = expectOnly(
      {
        steps: [
          writer('escribir', { next: ['revisar'] }),
          review('revisar', ['otra']),
          review('otra'),
        ],
      },
      'review_author',
      'otra',
      'config.reviews',
    );
    expect(message).toContain('ya tiene una Revisión ("revisar")');
  });

  it('una Revisión con un máximo fuera de rango', () => {
    for (const maxRounds of [0, 11, 1.5]) {
      const problems = problemsOf({
        steps: [
          writer('escribir', { next: ['revisar'] }),
          {
            key: 'revisar',
            type: 'review',
            config: { agent: 'revisor', reviews: 'escribir', maxRounds },
          },
        ],
      });
      expect(problems, String(maxRounds)).toEqual([
        expect.objectContaining({ code: 'structure', step: 'revisar', field: 'config.maxRounds' }),
      ]);
    }
  });

  it('un insumo de un paso que no existe', () => {
    expectOnly(
      { steps: [agent('uno', { inputs: { outputs: [{ step: 'fantasma' }] } })] },
      'unknown_step',
      'uno',
      'inputs.outputs.0',
    );
  });

  it('un insumo de un paso que no corre antes', () => {
    const output = { type: 'object', properties: { resumen: { type: 'string' } } };
    expectOnly(
      {
        steps: [
          agent('uno', { next: ['dos'], inputs: { outputs: [{ step: 'dos' }] } }),
          agent('dos', {}, { output }),
        ],
      },
      'not_before',
      'uno',
      'inputs.outputs.0',
    );
  });

  it('un insumo de un campo que no existe', () => {
    const output = { type: 'object', properties: { resumen: { type: 'string' } } };
    const message = expectOnly(
      {
        steps: [
          agent('uno', { next: ['dos'] }, { output }),
          agent('dos', { inputs: { outputs: [{ step: 'uno', fields: ['resumen', 'detalle'] }] } }),
        ],
      },
      'unknown_field',
      'dos',
      'inputs.outputs.0',
    );
    expect(message).toContain('"detalle"');
  });

  it('un insumo de la salida de un paso que no declara salida', () => {
    for (const input of [{ step: 'uno' }, { step: 'uno', fields: ['algo'] }]) {
      expectOnly(
        {
          steps: [agent('uno', { next: ['dos'] }), agent('dos', { inputs: { outputs: [input] } })],
        },
        'unknown_field',
        'dos',
        'inputs.outputs.0',
      );
    }
  });

  it('una condición sobre un campo que no existe', () => {
    const definition = complete();
    const condition = definition.steps[1] as { config: { field: string } };
    condition.config.field = 'categoria';

    expectOnly(definition, 'unknown_field', 'decidir', 'config.field');
  });

  it('una condición con un valor que el campo no puede tomar', () => {
    const definition = complete();
    const condition = definition.steps[1] as { config: { branches: { values: unknown[] }[] } };
    condition.config.branches[0]?.values.push('otra-cosa');

    const message = expectOnly(definition, 'unknown_field', 'decidir', 'config.branches.0.values');
    expect(message).toContain('"otra-cosa"');
  });

  it('un texto que cita un campo que no existe', () => {
    const definition = complete();
    const delivery = definition.steps.at(-1) as { config: { text: string } };
    delivery.config.text = 'Resultado: {{clasificar.resultado}} y {{nadie.campo}}';

    const problems = problemsOf(definition);
    expect(problems).toEqual([
      expect.objectContaining({
        code: 'unknown_field',
        step: 'entregar-texto',
        field: 'config.text',
      }),
      expect.objectContaining({
        code: 'unknown_step',
        step: 'entregar-texto',
        field: 'config.text',
      }),
    ]);
  });

  it('una Revisión de un paso que no existe o que no es un Agente', () => {
    const review = (reviews: string) => ({
      steps: [
        writer('escribir', { next: ['entregar'] }),
        { key: 'entregar', type: 'delivery', config: { kind: 'branch' }, next: ['revisar'] },
        { key: 'revisar', type: 'review', config: { agent: 'revisor', reviews, maxRounds: 2 } },
      ],
    });

    expect(problemsOf(review('escribir'))).toEqual([]);
    expectOnly(review('fantasma'), 'unknown_step', 'revisar', 'config.reviews');
    expect(expectOnly(review('entregar'), 'unknown_step', 'revisar', 'config.reviews')).toContain(
      'no es un paso Agente',
    );
  });

  it('una Grabación cuya prueba sale de un campo que no existe', () => {
    const definition = complete();
    const recording = definition.steps[7] as { config: { test: { field: string } } };
    recording.config.test.field = 'guion';

    expectOnly(definition, 'unknown_field', 'grabar', 'config.test');
  });

  it('una Entrega de archivos de un paso que no existe', () => {
    expectOnly(
      {
        steps: [{ key: 'entregar', type: 'delivery', config: { kind: 'files', step: 'fantasma' } }],
      },
      'unknown_step',
      'entregar',
      'config.step',
    );
  });

  it('una pregunta cuya opción por defecto no existe, o con valores repetidos', () => {
    const question = (config: Step) => ({
      steps: [
        {
          key: 'preguntar',
          type: 'question',
          config: { text: '¿Sigo?', timeoutSeconds: 600, ...config },
          next: ['fin'],
        },
        agent('fin'),
      ],
    });
    const options = [
      { value: 'si', label: 'Sí' },
      { value: 'no', label: 'No' },
    ];

    expectOnly(
      question({ options, defaultOption: 'quizas' }),
      'unknown_field',
      'preguntar',
      'config.defaultOption',
    );
    expectOnly(
      question({ options: [...options, { value: 'si', label: 'Claro' }] }),
      'structure',
      'preguntar',
      'config.options',
    );
  });

  it('un campo obligatorio que la salida no declara', () => {
    const output = {
      type: 'object',
      properties: { tipo: { type: 'string' } },
      required: ['clase'],
    };
    expectOnly(
      { steps: [agent('uno', {}, { output })] },
      'unknown_field',
      'uno',
      'config.output.required',
    );
  });

  it('dos pasos que escriben en paralelo', () => {
    const message = expectOnly(
      { steps: [agent('inicio', { next: ['web', 'movil'] }), writer('web'), writer('movil')] },
      'parallel_write',
      'web',
      'config.repoAccess',
    );
    expect(message).toContain('"movil"');
    expect(message).toContain('"inicio"');
  });

  it('dos pasos que escriben más abajo en ramas paralelas', () => {
    const definition = {
      steps: [
        agent('inicio', { next: ['leer-a', 'leer-b'] }),
        agent('leer-a', { next: ['escribir-a'] }),
        agent('leer-b', { next: ['escribir-b'] }),
        writer('escribir-a'),
        writer('escribir-b'),
      ],
    };
    expectOnly(definition, 'parallel_write', 'escribir-a');
  });

  it('una Revisión en paralelo con un paso que escribe también cuenta: devuelve el trabajo a su autor', () => {
    const definition = {
      steps: [
        writer('escribir', { next: ['revisar', 'otro'] }),
        {
          key: 'revisar',
          type: 'review',
          config: { agent: 'revisor', reviews: 'escribir', maxRounds: 2 },
        },
        writer('otro'),
      ],
    };
    expectOnly(definition, 'parallel_write', 'revisar', 'config.reviews');
  });

  it('no confunde con escrituras en paralelo lo que va en fila, en ramas de una condición o solo lee', () => {
    const output = { type: 'object', properties: { tipo: { type: 'string' } } };
    const enFila = { steps: [writer('uno', { next: ['dos'] }), writer('dos')] };
    const ramasExcluyentes = {
      steps: [
        agent('inicio', { next: ['decidir'] }, { output }),
        {
          key: 'decidir',
          type: 'condition',
          config: {
            step: 'inicio',
            field: 'tipo',
            branches: [{ values: ['web'], next: ['web'] }],
            otherwise: ['movil'],
          },
        },
        writer('web'),
        writer('movil'),
      ],
    };
    const lectoresEnParalelo = {
      steps: [
        agent('inicio', { next: ['a', 'b'] }),
        agent('a', { next: ['juntar'] }),
        agent('b', { next: ['juntar'] }),
        writer('juntar', { next: ['despues'] }),
        writer('despues'),
      ],
    };
    const unoEscribe = {
      steps: [
        agent('inicio', { next: ['a', 'b'] }),
        writer('a', { next: ['fin'] }),
        agent('b', { next: ['fin'] }),
        writer('fin'),
      ],
    };

    for (const definition of [enFila, ramasExcluyentes, lectoresEnParalelo, unoEscribe]) {
      expect(problemsOf(definition)).toEqual([]);
    }
  });

  it('un agente que no existe', () => {
    const message = expectOnly(
      { steps: [agent('uno', {}, { agent: 'inventado' })] },
      'unknown_agent',
      'uno',
      'config.agent',
    );
    expect(message).toContain('"inventado"');
  });

  it('un agente inactivo, también como revisor', () => {
    expectOnly(
      { steps: [agent('uno', {}, { agent: 'retirado' })] },
      'inactive_agent',
      'uno',
      'config.agent',
    );
    expectOnly(
      {
        steps: [
          writer('escribir', { next: ['revisar'] }),
          {
            key: 'revisar',
            type: 'review',
            config: { agent: 'retirado', reviews: 'escribir', maxRounds: 1 },
          },
        ],
      },
      'inactive_agent',
      'revisar',
      'config.agent',
    );
  });

  it('devuelve todos los problemas a la vez', () => {
    const codes = problemsOf({
      steps: [
        agent('uno', { next: ['fantasma', 'dos'] }, { agent: 'inventado' }),
        agent('dos', { next: ['uno'] }),
        agent('suelto'),
      ],
    }).map((problem) => problem.code);

    expect(codes.sort()).toEqual(['loop', 'unknown_agent', 'unknown_step', 'unreachable']);
  });
});

describe('utilidades de flujos', () => {
  it('describe un problema nombrando el paso y el campo', () => {
    expect(
      describeFlowProblem({
        code: 'unknown_agent',
        step: 'uno',
        field: 'config.agent',
        message: 'No existe.',
      }),
    ).toBe('Paso "uno" (config.agent): No existe.');
    expect(
      describeFlowProblem({ code: 'unreachable', step: 'uno', field: null, message: 'Suelto.' }),
    ).toBe('Paso "uno": Suelto.');
    expect(
      describeFlowProblem({ code: 'structure', step: null, field: 'steps', message: 'Vacío.' }),
    ).toBe('Vacío.');
  });

  it('encuentra las referencias de un texto', () => {
    expect(flowTextReferences('Hola {{a.b}}, {{ paso-dos.campo_x }} y {no}')).toEqual([
      { step: 'a', field: 'b' },
      { step: 'paso-dos', field: 'campo_x' },
    ]);
  });

  it('compara definiciones sin importar el orden de las claves', () => {
    const a = validateFlowDefinition({ steps: [agent('uno')] }, context).definition;
    const b = {
      steps: [
        {
          next: [],
          config: { repoAccess: 'read', agent: 'desarrollador' },
          type: 'agent',
          name: '',
          key: 'uno',
          inputs: { files: [], outputs: [], request: true },
        },
      ],
    };

    expect(sameFlowDefinition(a, b)).toBe(true);
    expect(sameFlowDefinition(a, { steps: [agent('dos')] })).toBe(false);
  });

  it('lee un archivo exportado y una definición suelta', () => {
    const definition = { steps: [agent('uno')] };

    expect(
      parseFlowFile(JSON.stringify({ name: 'ayuda', description: 'd', version: 3, definition })),
    ).toEqual({
      ok: true,
      name: 'ayuda',
      description: 'd',
      definition,
    });
    expect(parseFlowFile(JSON.stringify(definition))).toEqual({
      ok: true,
      name: null,
      description: null,
      definition,
    });
    expect(parseFlowFile('{ no es json')).toMatchObject({ ok: false });
    expect(parseFlowFile('[1, 2]')).toMatchObject({ ok: false });
    expect(parseFlowFile('{"name": "sin-definicion"}')).toMatchObject({ ok: false });
  });
});

describe('lo que necesita el motor', () => {
  const definitionOf = (input: unknown): FlowDefinition => {
    const { definition, problems } = validateFlowDefinition(input, context);
    if (definition === null) throw new Error(JSON.stringify(problems));
    return definition;
  };

  it('tope de costo y tiempo máximo del flujo son opcionales y tienen límites', () => {
    const base = { steps: [agent('uno')] };
    expect(validateFlowDefinition(base, context).problems).toEqual([]);
    const withLimits = definitionOf({ ...base, maxCostUsd: 2.5, maxDurationSeconds: 3600 });
    expect(withLimits).toMatchObject({ maxCostUsd: 2.5, maxDurationSeconds: 3600 });
    // Sin ellos la definición no gana claves: una guardada antes sigue comparando igual.
    expect(Object.keys(definitionOf(base))).toEqual(['steps']);

    for (const bad of [
      { maxCostUsd: 0 },
      { maxCostUsd: -1 },
      { maxCostUsd: FLOW_LIMITS.maxCostUsd + 1 },
      { maxDurationSeconds: 59 },
      { maxDurationSeconds: 3600.5 },
      { maxDurationSeconds: FLOW_LIMITS.maxDurationSeconds + 1 },
    ]) {
      const [problem] = validateFlowDefinition({ ...base, ...bad }, context).problems;
      expect(problem, JSON.stringify(bad)).toMatchObject({
        code: 'structure',
        step: null,
        field: Object.keys(bad)[0],
      });
    }
  });

  it('flowReachability dice a qué pasos se llega desde cada uno, por todas las ramas', () => {
    const reach = flowReachability(definitionOf(complete()));
    const fromCondition = reach.get('decidir');
    // Cuentan las dos ramas y lo que sigue de cada una, no lo anterior ni el propio paso.
    for (const key of [
      'implementar',
      'revisar',
      'entregar-branch',
      'preguntar',
      'entregar-video',
    ]) {
      expect(fromCondition?.has(key), key).toBe(true);
    }
    expect(fromCondition?.has('clasificar')).toBe(false);
    expect(fromCondition?.has('decidir')).toBe(false);
    expect(reach.get('entregar-branch')?.size).toBe(0);
    expect(reach.get('clasificar')?.has('clasificar')).toBe(false);
  });

  it('flowExecutionProblems nombra lo que el motor todavía no ejecuta', () => {
    // Desde la fase 20 la Grabación del branch base corre: el flujo completo ya no tiene nada.
    expect(flowExecutionProblems(definitionOf(complete()))).toEqual([]);
    // Y desde la 21, la del branch del requerimiento.
    const fromBranch = definitionOf({
      steps: [
        agent('desarrollar', { next: ['grabar'] }, { repoAccess: 'write', bundle: true }),
        {
          key: 'grabar',
          type: 'recording',
          config: { test: 'login/entrar.yaml', source: 'branch' },
        },
      ],
    });
    expect(flowExecutionProblems(fromBranch)).toEqual([]);

    const withFiles = definitionOf({
      steps: [
        agent('uno', { next: ['dos'] }),
        agent('dos', { inputs: { files: [{ step: 'uno' }] }, next: ['tres'] }),
        { key: 'tres', type: 'delivery', config: { kind: 'files', step: 'dos' } },
      ],
    });
    expect(flowExecutionProblems(withFiles)).toEqual([]);
  });
});

describe('archivos entre pasos', () => {
  const file = (name: string, sizeBytes: number) => ({
    artifactId: '00000000-0000-4000-8000-000000000001',
    name,
    sizeBytes,
  });

  it('la nota del pedido lista los archivos recibidos, con la carpeta de cada paso', () => {
    const text = buildFlowStepInstruction({
      request: 'Arma el manual',
      outputs: [],
      files: [
        { step: 'capturar', files: [file('inicio.png', 2048), file('pago.png', 5 * 1024 * 1024)] },
        { step: 'grabar', files: null },
        { step: 'redactar', files: [] },
      ],
    });
    expect(text).toContain('Pedido original de la persona:\n\nArma el manual');
    expect(text).toContain(
      'Archivos que dejó el paso "capturar". Ya están en la carpeta /home/agent/insumos/capturar/',
    );
    expect(text).toContain('- /home/agent/insumos/capturar/inicio.png (2,0 KiB)');
    expect(text).toContain('- /home/agent/insumos/capturar/pago.png (5,0 MiB)');
    expect(text).toContain('Archivos del paso "grabar": ese paso no corrió en esta ejecución.');
    expect(text).toContain('Archivos del paso "redactar": ese paso no dejó ningún archivo.');
  });

  it('sin archivos pedidos, el pedido viaja tal cual', () => {
    expect(buildFlowStepInstruction({ request: 'Hola', outputs: [], files: [] })).toBe('Hola');
  });

  it('formatFileSize escribe el tamaño para leerlo', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(1023)).toBe('1023 B');
    expect(formatFileSize(1536)).toBe('1,5 KiB');
    expect(formatFileSize(50 * 1024 * 1024)).toBe('50,0 MiB');
  });

  it('el validador rechaza pedir archivos a un paso que no los deja', () => {
    const { problems } = validateFlowDefinition(
      {
        steps: [
          agent('uno', { next: ['avisar'] }),
          {
            key: 'avisar',
            type: 'delivery',
            config: { kind: 'text', text: 'Hola' },
            next: ['dos'],
          },
          agent('dos', { inputs: { files: [{ step: 'avisar' }] }, next: ['entregar'] }),
          { key: 'entregar', type: 'delivery', config: { kind: 'files', step: 'avisar' } },
        ],
      },
      context,
    );
    expect(problems).toEqual([
      expect.objectContaining({ code: 'unknown_step', step: 'dos', field: 'inputs.files.0' }),
      expect.objectContaining({ code: 'unknown_step', step: 'entregar', field: 'config.step' }),
    ]);
    expect(problems[0]?.message).toMatch(/es un paso Entrega y no deja archivos/);
  });

  it('acepta los archivos de un Agente, de una Revisión y de una Grabación', () => {
    const { problems } = validateFlowDefinition(
      {
        steps: [
          writer('uno', { next: ['rev'] }),
          {
            key: 'rev',
            type: 'review',
            config: { agent: 'revisor', reviews: 'uno', maxRounds: 2 },
            next: ['grabar'],
          },
          { key: 'grabar', type: 'recording', config: { test: 'a.yaml' }, next: ['dos'] },
          agent('dos', {
            inputs: { files: [{ step: 'uno' }, { step: 'rev' }, { step: 'grabar' }] },
            next: ['entregar'],
          }),
          { key: 'entregar', type: 'delivery', config: { kind: 'files', step: 'dos' } },
        ],
      },
      context,
    );
    expect(problems).toEqual([]);
  });
});

describe('salida estructurada', () => {
  const schema = flowOutputSchema.parse({
    type: 'object',
    properties: {
      tipo: { type: 'string', enum: ['bug', 'feature'] },
      resumen: { type: 'string' },
      puntos: { type: 'integer' },
      confianza: { type: 'number' },
      urgente: { type: 'boolean' },
      etiquetas: { type: 'array', items: { type: 'string' } },
    },
    required: ['tipo', 'urgente'],
  });

  it('acepta una salida que cumple el esquema y descarta lo que no está declarado', () => {
    expect(
      validateFlowOutput(schema, {
        tipo: 'bug',
        urgente: false,
        puntos: 3,
        confianza: 0.5,
        etiquetas: ['pagos', 'web'],
        resumen: null,
        inventado: { a: 1 },
      }),
    ).toEqual({
      ok: true,
      output: {
        tipo: 'bug',
        urgente: false,
        puntos: 3,
        confianza: 0.5,
        etiquetas: ['pagos', 'web'],
      },
    });
  });

  it.each([
    ['un texto', '"bug"', /debe ser un objeto JSON/],
    ['una lista', '[]', /debe ser un objeto JSON/],
    ['null', 'null', /debe ser un objeto JSON/],
    ['sin un campo obligatorio', '{"tipo":"bug"}', /Falta el campo "urgente"/],
    ['un obligatorio en null', '{"tipo":null,"urgente":true}', /Falta el campo "tipo"/],
    [
      'fuera del enumerado',
      '{"tipo":"duda","urgente":true}',
      /"tipo" debe ser uno de: bug, feature/,
    ],
    [
      'entero con decimales',
      '{"tipo":"bug","urgente":true,"puntos":1.5}',
      /"puntos" debe ser un número entero/,
    ],
    [
      'número como texto',
      '{"tipo":"bug","urgente":true,"confianza":"alta"}',
      /"confianza" debe ser un número/,
    ],
    [
      'booleano como texto',
      '{"tipo":"bug","urgente":"sí"}',
      /"urgente" debe ser verdadero o falso/,
    ],
    [
      'lista que no es lista',
      '{"tipo":"bug","urgente":true,"etiquetas":"a"}',
      /"etiquetas" debe ser una lista/,
    ],
    [
      'elemento de otro tipo',
      '{"tipo":"bug","urgente":true,"etiquetas":["a",2]}',
      /elemento 2 del campo "etiquetas" debe ser un texto/,
    ],
    ['JSON roto', '{"tipo": "bug",', /no es JSON válido/],
    ['vacío', '', /no es JSON válido/],
  ])('rechaza %s', (_name, text, message) => {
    const result = parseFlowOutput(schema, text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems.join(' ')).toMatch(message);
  });

  it('junta todos los problemas de una salida', () => {
    const result = validateFlowOutput(schema, { tipo: 'duda', puntos: 'tres' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems).toHaveLength(3);
  });

  it('una lista demasiado larga no pasa', () => {
    const etiquetas = Array.from({ length: FLOW_LIMITS.maxOutputArrayItems + 1 }, () => 'x');
    const result = validateFlowOutput(schema, { tipo: 'bug', urgente: true, etiquetas });
    expect(result.ok).toBe(false);
  });

  it('nombres de campo heredados de Object no cuentan como presentes', () => {
    const odd = flowOutputSchema.parse({
      type: 'object',
      properties: { toString: { type: 'string' } },
      required: ['toString'],
    });
    expect(validateFlowOutput(odd, {}).ok).toBe(false);
  });

  it('la salida de ejemplo cumple su propio esquema', () => {
    const example = exampleFlowOutput(schema.properties);
    expect(example).toEqual({
      tipo: 'bug',
      resumen: 'texto',
      puntos: 0,
      confianza: 0,
      urgente: true,
      etiquetas: ['texto'],
    });
    expect(validateFlowOutput(schema, example)).toEqual({ ok: true, output: example });
  });
});

describe('insumos de un paso', () => {
  const outputs = new Map([['clasificar', { tipo: 'bug', resumen: 'No paga', urgente: true }]]);
  const inputsOf = (inputs: Step) => {
    const { definition } = validateFlowDefinition(
      {
        steps: [
          agent(
            'clasificar',
            { next: ['otro', 'hacer'] },
            {
              output: {
                type: 'object',
                properties: {
                  tipo: { type: 'string' },
                  resumen: { type: 'string' },
                  urgente: { type: 'boolean' },
                },
              },
            },
          ),
          agent(
            'otro',
            { next: ['hacer'] },
            { output: { type: 'object', properties: { x: { type: 'string' } } } },
          ),
          agent('hacer', { inputs }),
        ],
      },
      context,
    );
    const step = definition?.steps.find((candidate) => candidate.key === 'hacer');
    if (step?.type !== 'agent') throw new Error('definición de prueba inválida');
    return step.inputs;
  };

  it('por defecto el paso recibe solo el pedido, tal cual', () => {
    const data = selectFlowStepInputs(inputsOf({}), 'Arregla el pago', outputs);
    expect(data).toEqual({ request: 'Arregla el pago', outputs: [] });
    expect(buildFlowStepInstruction(data)).toBe('Arregla el pago');
  });

  it('elige la salida entera o solo algunos campos', () => {
    const whole = selectFlowStepInputs(
      inputsOf({ outputs: [{ step: 'clasificar' }] }),
      'P',
      outputs,
    );
    expect(whole.outputs).toEqual([{ step: 'clasificar', output: outputs.get('clasificar') }]);

    const some = selectFlowStepInputs(
      inputsOf({ request: false, outputs: [{ step: 'clasificar', fields: ['resumen', 'tipo'] }] }),
      'P',
      outputs,
    );
    expect(some).toEqual({
      request: null,
      outputs: [{ step: 'clasificar', output: { resumen: 'No paga', tipo: 'bug' } }],
    });
    const text = buildFlowStepInstruction(some);
    expect(text).not.toContain('Pedido original');
    expect(text).toContain('Salida del paso "clasificar" (JSON):\n\n{\n  "resumen": "No paga",');
  });

  it('una salida de un paso que no corrió se dice, en vez de inventarla', () => {
    const data = selectFlowStepInputs(
      inputsOf({ outputs: [{ step: 'clasificar' }, { step: 'otro' }] }),
      'Arregla el pago',
      outputs,
    );
    expect(data.outputs[1]).toEqual({ step: 'otro', output: null });
    const text = buildFlowStepInstruction(data);
    expect(text.startsWith('Pedido original de la persona:\n\nArregla el pago\n\n')).toBe(true);
    expect(text).toContain('Salida del paso "otro": ese paso no corrió en esta ejecución.');
  });

  it('la vuelta de un autor recibe las observaciones de la revisión, numeradas', () => {
    const text = buildFlowStepInstruction({
      request: 'Arregla el pago',
      outputs: [],
      review: {
        step: 'revisar',
        round: 1,
        maxRounds: 3,
        observations: ['Falta la prueba del caso vacío', ' El nombre no dice qué hace '],
      },
    });
    expect(text.startsWith('Pedido original de la persona:\n\nArregla el pago\n\n')).toBe(true);
    expect(text).toContain('la revisión "revisar" (vuelta 1 de 3) dejó estas observaciones');
    expect(text).toContain('1. Falta la prueba del caso vacío\n2. El nombre no dice qué hace');
  });

  it('una Revisión recibe qué revisa, la vuelta y lo que observó en la anterior', () => {
    const first = buildFlowStepInstruction({
      request: 'Arregla el pago',
      outputs: [],
      reviewing: { step: 'escribir', round: 1, maxRounds: 2, previous: [] },
    });
    expect(first).toContain('Pedido original de la persona:\n\nArregla el pago');
    expect(first).toContain('Revisas el trabajo del paso "escribir"');
    expect(first).toContain('Es la vuelta 1 de 2');
    expect(first).not.toContain('vuelta anterior');

    const second = buildFlowStepInstruction({
      request: null,
      outputs: [],
      reviewing: { step: 'escribir', round: 2, maxRounds: 2, previous: ['Falta la prueba'] },
    });
    expect(second).not.toContain('Pedido original');
    expect(second).toContain('Es la vuelta 2 de 2');
    expect(second).toContain(
      'en la vuelta anterior; el autor ya trabajó sobre ellas:\n\n1. Falta la prueba',
    );
  });

  it('sin pedido ni salidas, el paso lo dice', () => {
    expect(buildFlowStepInstruction({ request: null, outputs: [] })).toMatch(/no recibe el pedido/);
  });
});

describe('salida fija de una Revisión', () => {
  it('se valida como cualquier salida estructurada', () => {
    expect(flowOutputSchema.safeParse(REVIEW_OUTPUT_SCHEMA).success).toBe(true);
    expect(
      parseFlowOutput(
        REVIEW_OUTPUT_SCHEMA,
        JSON.stringify({
          veredicto: 'observaciones',
          observaciones: ['Falta la prueba'],
          extra: 1,
        }),
      ),
    ).toEqual({
      ok: true,
      output: { veredicto: 'observaciones', observaciones: ['Falta la prueba'] },
    });
    expect(
      validateFlowOutput(REVIEW_OUTPUT_SCHEMA, { veredicto: 'aprobado', observaciones: [] }),
    ).toMatchObject({ ok: true });
  });

  it('rechaza un veredicto que no es uno de los dos, y una salida sin sus campos', () => {
    for (const output of [
      { veredicto: 'casi', observaciones: [] },
      { veredicto: 'aprobado' },
      { observaciones: ['x'] },
      { veredicto: 'observaciones', observaciones: 'una sola' },
      { veredicto: 'observaciones', observaciones: [1] },
    ]) {
      expect(validateFlowOutput(REVIEW_OUTPUT_SCHEMA, output).ok, JSON.stringify(output)).toBe(
        false,
      );
    }
  });
});

describe('mensajes de una Pregunta y una Entrega', () => {
  const outputs = new Map([['clasificar', { resumen: '<@U1> hola', tipo: 'bug' }]]);

  it('citan los campos como dato, escapados para Slack, y la de branch nombra el branch', () => {
    expect(buildFlowQuestionText('¿Seguimos con {{clasificar.resumen}}?', outputs)).toBe(
      '¿Seguimos con &lt;@U1&gt; hola?',
    );
    expect(
      buildFlowDeliveryText({ kind: 'text', text: 'Tipo: {{clasificar.tipo}}' }, outputs, 'b'),
    ).toBe('Tipo: bug');
    expect(buildFlowDeliveryText({ kind: 'branch', text: 'Listo.' }, outputs, 'code-mill/x')).toBe(
      'Listo.\n\nBranch: `code-mill/x`',
    );
    expect(buildFlowDeliveryText({ kind: 'branch' }, outputs, 'code-mill/x')).toBe(
      'Branch: `code-mill/x`',
    );
    expect(buildFlowDeliveryText({ kind: 'files', step: 'x' }, outputs, 'code-mill/x')).toBe('');
  });

  it('se recortan a su tope', () => {
    const long = 'a'.repeat(FLOW_DELIVERY_MAX_CHARS + 10);
    expect(buildFlowQuestionText(long.slice(0, 2999), outputs)).toHaveLength(
      FLOW_QUESTION_MAX_CHARS + 1,
    );
    const many = new Map([['p', { t: long }]]);
    expect(
      buildFlowDeliveryText({ kind: 'text', text: '{{p.t}}{{p.t}}{{p.t}}{{p.t}}' }, many, 'b'),
    ).toHaveLength(FLOW_DELIVERY_MAX_CHARS + 1);
  });

  it('las salidas de ejemplo cubren cada paso que declara salida', () => {
    const definition = validateFlowDefinition(
      {
        steps: [
          {
            key: 'preguntar',
            type: 'question',
            config: {
              text: '¿Sí?',
              options: [
                { value: 'si', label: 'Sí' },
                { value: 'no', label: 'No' },
              ],
              timeoutSeconds: 60,
            },
            next: ['fin'],
          },
          { key: 'fin', type: 'delivery', config: { kind: 'branch' } },
        ],
      },
      context,
    ).definition;
    if (definition === null) throw new Error('la definición no es válida');
    expect([...exampleFlowOutputs(definition)]).toEqual([['preguntar', { respuesta: 'si' }]]);
  });
});

describe('renderFlowText', () => {
  const outputs = new Map<string, Record<string, unknown>>([
    [
      'clasificar',
      { tipo: 'bug', veces: 3, urgente: false, etiquetas: ['pagos', 'ios'], extra: { a: 1 } },
    ],
  ]);

  it('reemplaza cada referencia por el valor que dejó el paso', () => {
    expect(
      renderFlowText(
        'Es un {{clasificar.tipo}} ({{ clasificar.veces }} veces, urgente: {{clasificar.urgente}}).',
        outputs,
      ),
    ).toBe('Es un bug (3 veces, urgente: false).');
    expect(renderFlowText('{{clasificar.etiquetas}} · {{clasificar.extra}}', outputs)).toBe(
      'pagos, ios · {"a":1}',
    );
    expect(renderFlowText('Sin referencias.', outputs)).toBe('Sin referencias.');
  });

  it('dice cuando no hay valor: el paso no corrió o no dejó el campo', () => {
    expect(renderFlowText('{{clasificar.resumen}} y {{otro.campo}}', outputs)).toBe(
      `${FLOW_TEXT_MISSING_VALUE} y ${FLOW_TEXT_MISSING_VALUE}`,
    );
    expect(renderFlowText('{{a.b}}', new Map([['a', { b: null }]]))).toBe(FLOW_TEXT_MISSING_VALUE);
  });

  it('el valor entra como dato: una sola vez, escapado y recortado', () => {
    const tricky = new Map<string, Record<string, unknown>>([
      ['a', { b: '{{clasificar.tipo}} <!channel>', largo: 'x'.repeat(5000) }],
      ['clasificar', { tipo: 'bug' }],
    ]);
    // Una referencia dentro de un valor no se vuelve a reemplazar.
    expect(renderFlowText('{{a.b}}', tricky)).toBe('{{clasificar.tipo}} <!channel>');
    expect(renderFlowText('{{a.b}} <@U1>', tricky, escapeSlackText)).toBe(
      '{{clasificar.tipo}} &lt;!channel&gt; <@U1>',
    );
    expect(renderFlowText('{{a.largo}}', tricky)).toBe(`${'x'.repeat(FLOW_TEXT_MAX_VALUE_CHARS)}…`);
  });
});

describe('grabación del branch del requerimiento (fase 21)', () => {
  const grabar = (extra: Step = {}): Step => ({
    key: 'grabar',
    type: 'recording',
    config: { test: 'login/entrar.yaml', source: 'branch' },
    ...extra,
  });
  const bundler = (key: string, extra: Step = {}): Step =>
    agent(key, extra, { repoAccess: 'write', bundle: true });

  it('acepta un flujo cuyo paso que escribe genera el bundle', () => {
    expect(
      problemsOf({
        steps: [
          bundler('desarrollar', { next: ['revisar'] }),
          {
            key: 'revisar',
            type: 'review',
            config: { agent: 'revisor', reviews: 'desarrollar', maxRounds: 2 },
            next: ['grabar'],
          },
          grabar({ next: ['decidir'] }),
          {
            key: 'decidir',
            type: 'condition',
            config: {
              step: 'grabar',
              field: 'video',
              branches: [{ values: ['grabado'], next: ['video'] }],
              otherwise: ['aviso'],
            },
          },
          { key: 'video', type: 'delivery', config: { kind: 'files', step: 'grabar' } },
          {
            key: 'aviso',
            type: 'delivery',
            config: {
              kind: 'branch',
              text: 'Sin video: cambió lo nativo ({{grabar.cambiosNativos}}).',
            },
          },
        ],
      }),
    ).toEqual([]);
  });

  it('el bundle solo lo genera un paso que escribe', () => {
    const message = expectOnly(
      { steps: [agent('leer', {}, { bundle: true })] },
      'recording_bundle',
      'leer',
      'config.bundle',
    );
    expect(message).toMatch(/Solo un paso que escribe/);
  });

  describe('verificación de un paso', () => {
    const verify = { commands: [{ name: 'pruebas', run: ['pnpm', 'test'] }] };

    it('un paso que escribe la declara, y su salida gana el campo "verificacion"', () => {
      const steps = [
        agent('hacer', { next: ['decidir'] }, { repoAccess: 'write', verify }),
        {
          key: 'decidir',
          type: 'condition',
          config: {
            step: 'hacer',
            field: 'verificacion',
            branches: [{ values: ['paso'], next: ['fin'] }],
            otherwise: ['fin'],
          },
        },
        agent('fin'),
      ];
      expect(problemsOf({ steps })).toEqual([]);
      // Un valor que la verificación no da no vale como rama.
      const wrong = structuredClone(steps);
      Object.assign(wrong[1]?.config ?? {}, { branches: [{ values: ['bien'], next: ['fin'] }] });
      expect(problemsOf({ steps: wrong })).not.toEqual([]);
    });

    it('el tiempo de cada comando tiene valor por defecto', () => {
      const { definition } = validateFlowDefinition(
        { steps: [agent('hacer', {}, { repoAccess: 'write', verify })] },
        context,
      );
      const [step] = definition?.steps ?? [];
      expect(step?.type === 'agent' && step.config.verify?.commands).toEqual([
        { name: 'pruebas', run: ['pnpm', 'test'], timeoutSeconds: 600 },
      ]);
    });

    it('solo la declara un paso que escribe', () => {
      const message = expectOnly(
        { steps: [agent('leer', {}, { verify })] },
        'verify_step',
        'leer',
        'config.verify',
      );
      expect(message).toMatch(/Solo un paso que escribe/);
    });

    it('el campo "verificacion" no se declara a mano en la salida', () => {
      const output = { type: 'object', properties: { verificacion: { type: 'string' } } };
      const message = expectOnly(
        { steps: [agent('hacer', {}, { repoAccess: 'write', verify, output })] },
        'verify_step',
        'hacer',
        'config.output',
      );
      expect(message).toMatch(/lo pone code-mill/);
      // Sin verificación, ese nombre es un campo cualquiera.
      expect(problemsOf({ steps: [agent('hacer', {}, { output })] })).toEqual([]);
    });

    it.each([
      ['sin comandos', { commands: [] }],
      ['un programa que empieza por guion', { commands: [{ name: 'a', run: ['-rf', '/'] }] }],
      ['un argumento con salto de línea', { commands: [{ name: 'a', run: ['sh', 'a\nb'] }] }],
      ['una línea de shell en vez de una lista', { commands: [{ name: 'a', run: 'pnpm test' }] }],
      ['dos comandos con el mismo nombre', { commands: [verify.commands[0], verify.commands[0]] }],
      ['un nombre con espacios', { commands: [{ name: 'mis pruebas', run: ['pnpm'] }] }],
      [
        'un tiempo de más de una hora',
        { commands: [{ name: 'a', run: ['x'], timeoutSeconds: 3601 }] },
      ],
      ['un campo que no existe', { commands: verify.commands, maxRounds: 2 }],
    ])('no admite %s', (_name, bad) => {
      const problems = problemsOf({
        steps: [agent('hacer', {}, { repoAccess: 'write', verify: bad })],
      });
      expect(problems.map((problem) => problem.code)).toEqual(['structure']);
    });
  });

  it('sin un paso que escribe antes, no hay branch que grabar', () => {
    const message = expectOnly(
      { steps: [agent('leer', { next: ['grabar'] }), grabar()] },
      'recording_bundle',
      'grabar',
      'config.source',
    );
    expect(message).toMatch(/ningún paso que escribe corre antes/);
  });

  it('todo paso que escribe antes de la grabación genera el bundle', () => {
    const message = expectOnly(
      {
        steps: [bundler('uno', { next: ['dos'] }), writer('dos', { next: ['grabar'] }), grabar()],
      },
      'recording_bundle',
      'grabar',
      'config.source',
    );
    expect(message).toMatch(/"dos" escribe antes y no genera el bundle/);
    // Uno que escribe después no cuenta.
    expect(
      problemsOf({
        steps: [bundler('uno', { next: ['grabar'] }), grabar({ next: ['dos'] }), writer('dos')],
      }),
    ).toEqual([]);
  });

  it('la grabación del branch base no pide bundle', () => {
    expect(
      problemsOf({
        steps: [
          writer('uno', { next: ['grabar'] }),
          { key: 'grabar', type: 'recording', config: { test: 'a.yaml' } },
        ],
      }),
    ).toEqual([]);
  });

  it('la salida de una Grabación tiene campos fijos que se pueden citar', () => {
    const message = expectOnly(
      {
        steps: [
          { key: 'grabar', type: 'recording', config: { test: 'a.yaml' }, next: ['decir'] },
          { key: 'decir', type: 'delivery', config: { kind: 'text', text: '{{grabar.otro}}' } },
        ],
      },
      'unknown_field',
      'decir',
      'config.text',
    );
    expect(message).toMatch(/no tiene el campo "otro"/);
    expect(
      flowStepOutputFields({
        key: 'grabar',
        name: '',
        type: 'recording',
        config: { test: 'a.yaml', source: 'base' },
        next: [],
      }),
    ).toEqual(RECORDING_OUTPUT_SCHEMA.properties);
  });
});

describe('prompt de un paso que genera el bundle', () => {
  it('le dice dónde dejarlo y que sin él su trabajo falla', () => {
    const prompt = buildRunPrompt({ rolePrompt: 'Rol', instruction: 'Pedido', bundle: true });
    expect(prompt).toContain('/home/agent/bundle/main.jsbundle');
    expect(prompt).toContain('--assets-dest /home/agent/bundle');
    // Va antes del pedido, fuera de sus marcas.
    expect(prompt.indexOf('/home/agent/bundle')).toBeLessThan(prompt.indexOf('<pedido>'));
    expect(buildRunPrompt({ rolePrompt: 'Rol', instruction: 'Pedido' })).not.toContain(
      '/home/agent/bundle',
    );
  });
});

describe('carpeta de evidencias (evidencias del host)', () => {
  it('la opción del paso Agente es opcional y no se escribe si falta', () => {
    const result = validateFlowDefinition({ steps: [agent('leer')] }, context);
    expect(result.problems).toEqual([]);
    expect(result.definition?.steps[0]?.config).not.toHaveProperty('evidence');
  });

  it('vale en un paso que lee y en uno que escribe: el montaje es de solo lectura', () => {
    expect(problemsOf({ steps: [agent('leer', {}, { evidence: true })] })).toEqual([]);
    expect(
      problemsOf({ steps: [agent('hacer', {}, { evidence: true, repoAccess: 'write' })] }),
    ).toEqual([]);
    // Solo en un paso Agente.
    expect(
      problemsOf({
        steps: [{ key: 'grabar', type: 'recording', config: { test: 'a.yaml', evidence: true } }],
      }).map((problem) => problem.code),
    ).toContain('structure');
  });

  it('el ejemplo de flujo «verificar y grabar» de docs/fases/evidencias.md es válido y ejecutable', async () => {
    const { readFile } = await import('node:fs/promises');
    const doc = await readFile(
      new URL('../../../docs/fases/evidencias.md', import.meta.url),
      'utf8',
    );
    const match = /<!-- flujo-verificar-y-grabar -->\s*```json\n([\s\S]*?)\n```/.exec(doc);
    expect(match).not.toBeNull();
    const result = validateFlowDefinition(JSON.parse(match?.[1] ?? 'null'), {
      agents: [{ name: 'verificador', active: true }],
    });
    expect(result.problems).toEqual([]);
    if (result.definition === null) throw new Error('sin definición');
    expect(flowExecutionProblems(result.definition)).toEqual([]);
    const verify = result.definition.steps.find((step) => step.key === 'verificar');
    expect(verify?.type === 'agent' && verify.config.evidence).toBe(true);
  });
});

describe('prompt de un paso que pide la carpeta de evidencias', () => {
  it('explica la carpeta, que es de solo lectura, el commit del base y cómo entregar, antes del pedido', () => {
    expect(SANDBOX_EVIDENCE_DIR).toBe('/home/agent/evidencias');
    const prompt = buildRunPrompt({
      rolePrompt: 'Rol',
      instruction: 'Pedido',
      evidence: { baseBranch: 'develop' },
    });
    expect(prompt.startsWith('Rol\n')).toBe(true);
    expect(prompt).toContain(`En ${SANDBOX_EVIDENCE_DIR} tienes la carpeta de evidencias`);
    expect(prompt).toContain('de solo lectura');
    expect(prompt).toContain('evidencia.json');
    expect(prompt).toContain('commit actual del branch base develop');
    expect(prompt).toContain('git rev-parse HEAD');
    expect(prompt).toContain('cópialo a /home/agent/artifacts');
    expect(prompt).toContain('50 MiB');
    expect(prompt.indexOf(SANDBOX_EVIDENCE_DIR)).toBeLessThan(prompt.indexOf('<pedido>'));
    for (const prompt of [
      buildRunPrompt({ rolePrompt: 'Rol', instruction: 'Pedido' }),
      buildRunPrompt({ rolePrompt: 'Rol', instruction: 'Pedido', evidence: null }),
    ]) {
      expect(prompt).not.toContain(SANDBOX_EVIDENCE_DIR);
    }
  });
});

describe('repo de un paso (varios repos por proyecto)', () => {
  const repos: NonNullable<FlowValidationContext['repos']> = [
    { name: 'backend', kind: 'work', active: true, isDefault: true },
    { name: 'web', kind: 'work', active: true, isDefault: false },
    { name: 'viejo', kind: 'work', active: false, isDefault: false },
    { name: 'docs', kind: 'reference', active: true, isDefault: false },
  ];
  const withRepos: FlowValidationContext = {
    agents: [
      { name: 'desarrollador', active: true },
      { name: 'de-web', active: true, repo: 'web' },
    ],
    repos,
  };
  const recording = (config: Step = {}): Step => ({
    key: 'grabar',
    type: 'recording',
    config: { test: 'login/entrar.yaml', source: 'branch', ...config },
  });
  const bundler = (key: string, config: Step = {}, next = ['grabar']): Step =>
    agent(key, { next }, { repoAccess: 'write', bundle: true, ...config });

  it('un paso Agente y una Grabación pueden nombrar un repo de trabajo activo; sin nombrarlo no se escribe', () => {
    const { definition, problems } = validateFlowDefinition(
      {
        steps: [
          agent('uno', { next: ['dos'] }, { repo: 'web' }),
          agent('dos', { next: ['grabar'] }),
          { key: 'grabar', type: 'recording', config: { test: 'a.yaml', repo: 'web' } },
        ],
      },
      withRepos,
    );
    expect(problems).toEqual([]);
    expect(definition?.steps[0]).toMatchObject({ config: { repo: 'web' } });
    expect(definition?.steps[1]?.type === 'agent' && 'repo' in definition.steps[1].config).toBe(
      false,
    );
  });

  it.each([
    ['no-existe', /no existe/],
    ['viejo', /inactivo/],
    ['docs', /referencia/],
  ])('rechaza el repo "%s"', (repo, text) => {
    for (const step of [
      agent('uno', {}, { repo }),
      { key: 'uno', type: 'recording', config: { test: 'a.yaml', repo } },
    ]) {
      const problems = problemsOf({ steps: [step] }, withRepos);
      expect(problems).toMatchObject([{ code: 'unknown_repo', step: 'uno', field: 'config.repo' }]);
      expect(problems[0]?.message).toMatch(text);
    }
  });

  it('el nombre tiene que tener forma de nombre de repo: nada que se lea como opción o como ruta', () => {
    for (const repo of ['--force', '../otro', 'Web', '']) {
      const problems = problemsOf({ steps: [agent('uno', {}, { repo })] }, withRepos);
      expect(problems, repo).toMatchObject([{ code: 'structure' }]);
    }
  });

  it('sin la lista de repos (un borrador que todavía no la cargó) no se revisa nada de repos', () => {
    expect(problemsOf({ steps: [agent('uno', {}, { repo: 'cualquiera' })] }, context)).toEqual([]);
  });

  it('una Grabación del branch sin repo, con pasos que escriben en repos distintos, pide decir cuál', () => {
    const steps = [bundler('back', {}, ['front']), bundler('front', { repo: 'web' }), recording()];
    expect(problemsOf({ steps }, withRepos)).toMatchObject([
      { code: 'recording_bundle', step: 'grabar', field: 'config.repo' },
    ]);
    // El repo de un paso sin `repo` es el de su agente: aquí los dos escriben en web.
    expect(
      problemsOf(
        {
          steps: [
            bundler('uno', { agent: 'de-web' }, ['dos']),
            bundler('dos', { repo: 'web' }),
            recording(),
          ],
        },
        withRepos,
      ),
    ).toEqual([]);
  });

  it('con repo, a la Grabación del branch solo le cuentan los pasos que escriben en ese repo', () => {
    // El de backend no genera bundle y no importa: no es el repo que se graba.
    const steps = [
      agent('back', { next: ['front'] }, { repoAccess: 'write' }),
      bundler('front', { repo: 'web' }),
    ];
    expect(problemsOf({ steps: [...steps, recording({ repo: 'web' })] }, withRepos)).toEqual([]);
    // Y si se graba backend, ese paso sí tiene que generarlo.
    const problems = problemsOf({ steps: [...steps, recording({ repo: 'backend' })] }, withRepos);
    expect(problems).toMatchObject([
      { code: 'recording_bundle', step: 'grabar', field: 'config.source' },
    ]);
    expect(problems[0]?.message).toContain('"back"');
    // En un repo donde nadie escribe no hay branch que grabar.
    expect(
      problemsOf(
        { steps: [bundler('front', { repo: 'web' }), recording({ repo: 'backend' })] },
        withRepos,
      )[0]?.message,
    ).toMatch(/ningún paso que escribe corre antes/);
  });

  it('la Entrega de branch nombra los repos solo cuando el branch quedó en más de uno', () => {
    const none = new Map<string, Record<string, unknown>>();
    const config = { kind: 'branch' as const, text: 'Listo.' };
    expect(buildFlowDeliveryText(config, none, 'code-mill/x', [])).toBe(
      'Listo.\n\nBranch: `code-mill/x`',
    );
    expect(buildFlowDeliveryText(config, none, 'code-mill/x', ['web'])).toBe(
      'Listo.\n\nBranch: `code-mill/x`',
    );
    expect(buildFlowDeliveryText(config, none, 'code-mill/x', ['backend', 'web'])).toBe(
      'Listo.\n\nBranch `code-mill/x` en los repos: `backend`, `web`',
    );
    // Una Entrega de texto no habla de branches, tenga los repos que tenga la corrida.
    expect(buildFlowDeliveryText({ kind: 'text', text: 'Hola.' }, none, 'b', ['a', 'c'])).toBe(
      'Hola.',
    );
  });
});
