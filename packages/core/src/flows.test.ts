import { describe, expect, it } from 'vitest';
import {
  FLOW_STEP_TYPES,
  describeFlowProblem,
  flowTextReferences,
  parseFlowFile,
  sameFlowDefinition,
  validateFlowDefinition,
  type FlowProblemCode,
  type FlowValidationContext,
} from './flows.js';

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
    for (const test of ['../fuera.yaml', 'a/../../b.yaml', '-rf', '/abs.yaml', 'a b.yaml', '']) {
      expect(problemsOf(recording(test)), test).toContainEqual(
        expect.objectContaining({ code: 'structure', step: 'grabar' }),
      );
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
