import { flowDefinitionSchema, validateFlowDefinition } from '@code-mill/core';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { compareFlowDefinitions } from '../lib/flow-compare.js';
import type { DraftOutput, DraftStep, FlowDraft } from '../lib/flow-draft.js';
import { createPanelQueryClient } from '../session.js';
import { InTestProject, testKey } from '../test-project.js';
import { FlowForm } from './FlowForm.js';
import { DraftPreview } from './FlowPreview.js';
import { ComparisonSummary, FlowEditor } from './FlowsPage.js';

/** El elemento de una lista, que la prueba sabe que existe. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`no hay elemento ${index}`);
  return item;
}

const AGENTS = [
  { name: 'validador', active: true },
  { name: 'redactor', active: true },
  { name: 'retirado', active: false },
];

/** Como lo escapa `renderToString`. */
const escaped = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');

/** Pinta el formulario con el paso de la posición `selected` abierto. */
function form(draft: FlowDraft, selected = 0, disabled = false) {
  const { problems } = validateFlowDefinition(draft, { agents: AGENTS });
  const html = renderToString(
    <FlowForm
      draft={draft}
      problems={problems}
      agents={AGENTS}
      selected={selected}
      onSelect={() => undefined}
      onChange={() => undefined}
      disabled={disabled}
    />,
  );
  return { html, problems };
}

/** Todo el formulario: cada paso abierto por turno. */
function everyStep(draft: FlowDraft) {
  const pages = draft.steps.map((_, index) => form(draft, index).html);
  return { html: pages.join('\n'), problems: form(draft).problems };
}

function withClient(node: ReactNode) {
  const client = createPanelQueryClient();
  client.setQueryData(testKey('agents'), {
    agents: AGENTS.map((agent, index) => ({
      id: `44444444-4444-4444-8444-44444444444${index}`,
      name: agent.name,
      description: '',
      active: agent.active,
      version: 1,
      engine: 'claude',
      model: 'sonnet',
      skillCount: 0,
      slackConfigured: false,
      flowName: null,
    })),
  });
  return renderToString(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <InTestProject>{node}</InTestProject>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const helpOutput: DraftOutput = {
  type: 'object',
  properties: {
    existe: { type: 'boolean' },
    prueba: { type: 'string' },
    tipo: { type: 'string', enum: ['pantalla', 'flujo'] },
  },
  required: ['existe'],
};

const help: FlowDraft = {
  steps: [
    {
      key: 'validar',
      type: 'agent',
      config: { agent: 'validador', output: helpOutput },
      next: ['existe'],
    },
    {
      key: 'existe',
      type: 'condition',
      config: {
        step: 'validar',
        field: 'existe',
        branches: [{ values: [true], next: ['preguntar'] }],
        otherwise: ['explicar'],
      },
    },
    {
      key: 'explicar',
      type: 'delivery',
      config: { kind: 'text', text: 'No existe <{{validar.prueba}}>' },
    },
    {
      key: 'preguntar',
      type: 'question',
      config: {
        text: '¿Manual o video para {{validar.tipo}}?',
        options: [
          { value: 'manual', label: 'Manual' },
          { value: 'video', label: 'Video' },
        ],
        timeoutSeconds: 3600,
      },
      next: ['grabar'],
    },
    {
      key: 'grabar',
      type: 'recording',
      config: { test: { step: 'validar', field: 'prueba' } },
      next: ['entregar'],
    },
    { key: 'entregar', type: 'delivery', config: { kind: 'branch', text: 'Listo.' } },
  ],
};

describe('diseñador por formulario', () => {
  it('cada tipo de paso tiene su formulario', () => {
    const { html, problems } = everyStep(help);
    expect(problems).toEqual([]);
    // Agente: su agente, acceso al repo y el editor de la salida, sin JSON.
    expect(html).toContain('<option value="validador" selected="">validador</option>');
    expect(html).toContain('Solo lee');
    expect(html).toContain('aria-label="Campos de la salida"');
    expect(html).toContain('value="existe"');
    expect(html).toMatch(/<option value="boolean" selected="">Sí o no<\/option>/);
    expect(html).toContain('aria-label="Valores posibles de tipo"');
    // Condición: el campo es booleano, así que sus valores se eligen como verdadero o falso.
    expect(html).toMatch(/<input type="checkbox" checked=""\/>verdadero/);
    expect(html).toContain('Si ninguna coincide, sigue hacia');
    // Pregunta: opciones, espera y qué pasa sin respuesta.
    expect(html).toContain('value="manual"');
    expect(html).toContain('1 h');
    expect(html).toContain('El flujo vence');
    // Grabación: la prueba sale de un campo de una salida anterior.
    expect(html).toMatch(/<input type="radio" name="prueba-grabar" checked=""\/>El que dejó/);
    expect(html).toContain('<option value="prueba" selected="">prueba</option>');
    // Entrega y destinos, elegidos de los pasos que existen.
    expect(html).toContain('<option value="branch" selected="">');
    expect(html).toContain('Agregar destino…');
    expect(html).toContain('Insertar un campo de una salida anterior…');
    expect(html).toContain('{{validar.prueba}}');
  });

  it('el gráfico va junto al formulario: una caja por paso, que abre su paso', () => {
    const broken: FlowDraft = {
      steps: help.steps.map((item): DraftStep =>
        item.type === 'delivery' && item.key === 'explicar'
          ? { ...item, config: { kind: 'text', text: '' } }
          : item,
      ),
    };
    const { problems } = validateFlowDefinition(broken, { agents: AGENTS });
    const html = renderToString(
      <FlowForm
        draft={broken}
        problems={problems}
        agents={[
          { name: 'validador', active: true, engine: 'claude' },
          { name: 'redactor', active: true, engine: 'codex' },
        ]}
        selected={3}
        onSelect={() => undefined}
        onChange={() => undefined}
        disabled={false}
      />,
    );
    expect(html).toContain('class="designer with-graph"');
    expect(html).toContain('aria-label="Gráfico del flujo: pulsa una caja para abrir su paso"');
    // Cada paso es un botón; el abierto lo dice.
    for (const key of help.steps.map((item) => item.key)) {
      expect(html).toMatch(
        new RegExp(`<button type="button" class="flow-node[^"]*"[^>]*>.*?${key}`),
      );
    }
    expect(html).toMatch(/aria-current="step"[^>]*>.*?preguntar/);
    // Formas del diagrama: rombo para la Condición, hexágono para la Pregunta.
    expect(html).toContain('flow-shape shape-decision');
    expect(html).toContain('flow-shape shape-hexagon selected');
    // El motor con su logo y su nombre; las ramas con su valor y el defecto.
    expect(html).toMatch(/engine-logo claude.*?Claude/s);
    expect(html).toMatch(/flow-edge-label[^>]*>verdadero</);
    expect(html).toMatch(/flow-edge-label[^>]*>si ninguna coincide</);
    // El paso con problemas se marca en el gráfico como en la lista.
    expect(html).toContain('flow-shape shape-document has-problems');
    expect(html).toContain('aria-label="1 problemas"');
    // La lista sigue disponible.
    expect(html).toContain('aria-selected="false" aria-pressed="false">Lista</button>');
    const list = renderToString(
      <FlowForm
        draft={help}
        problems={[]}
        agents={AGENTS}
        selected={0}
        onSelect={() => undefined}
        onChange={() => undefined}
        disabled={false}
        initialNav="list"
      />,
    );
    expect(list).not.toContain('class="flow-graph"');
    expect(list).toContain('class="designer-step"');
  });

  it('los insumos solo ofrecen pasos que corren antes y que dejan eso', () => {
    const draft: FlowDraft = {
      steps: [
        ...help.steps.slice(0, 5),
        {
          key: 'redactar',
          type: 'agent',
          config: { agent: 'redactor' },
          inputs: { request: true, outputs: [{ step: 'validar', fields: ['prueba'] }], files: [] },
        },
      ],
    };
    (draft.steps[4] as { next?: string[] }).next = ['redactar'];
    const page = form(draft, 5).html;
    const html = page.slice(page.indexOf('aria-label="Insumos"'));
    expect(html).toContain('El pedido original de la persona');
    expect(html).toContain('Salidas de pasos anteriores');
    expect(html).toMatch(/<input type="checkbox" checked=""\/><span class="mono">validar<\/span>/);
    expect(html).toMatch(/<input type="radio" name="salida-validar" checked=""\/>Solo algunos/);
    // `explicar` está en la otra rama y una Entrega no deja salida ni archivos: no se ofrece.
    expect(html).not.toContain('>explicar</span>');
    expect(html).toContain('Los archivos de <span class="mono">grabar</span>');
    expect(html).not.toContain('Los archivos de <span class="mono">preguntar</span>');
  });

  it('cada problema del validador se ve en el formulario, junto a su campo', () => {
    const broken: FlowDraft[] = [
      // Sin la forma esperada: clave inválida, texto vacío, una sola opción, espera vacía.
      {
        steps: [
          help.steps[0],
          {
            key: 'Preguntar',
            type: 'question',
            config: { text: '', options: [{ value: 'x', label: 'X' }], timeoutSeconds: Number.NaN },
          },
        ],
        maxCostUsd: -1,
      } as FlowDraft,
      // Con forma: agente inactivo, bundle sin escribir, rama sin destino y con un valor que el
      // campo no toma, paso inalcanzable, archivos de un paso que no los deja, bucle.
      {
        steps: [
          {
            key: 'validar',
            type: 'agent',
            config: { agent: 'retirado', bundle: true, output: helpOutput },
            next: ['tipo', 'validar'],
          },
          {
            key: 'tipo',
            type: 'condition',
            config: {
              step: 'validar',
              field: 'tipo',
              branches: [{ values: ['otro'], next: [] }],
            },
          },
          { key: 'suelto', type: 'delivery', config: { kind: 'files', step: 'tipo' } },
        ],
      },
    ];
    for (const draft of broken) {
      const { html, problems } = everyStep(draft);
      expect(problems.length).toBeGreaterThan(2);
      for (const problem of problems) expect(html).toContain(escaped(problem.message));
    }
    // El problema de la rama va dentro de la rama, no en una lista aparte.
    const { html } = form(nth(broken, 1), 1);
    expect(everyStep(nth(broken, 0)).html).toContain('aria-invalid="true"');
    expect(html).toMatch(
      /Valores de la rama 1.*<ul class="field-problems" role="alert"><li>&quot;otro&quot; no es uno de los valores/,
    );
  });

  it('una referencia rota se muestra marcada en su selector, no se esconde', () => {
    const draft: FlowDraft = {
      steps: [
        { key: 'inicio', type: 'delivery', config: { kind: 'text', text: 'Hola' }, next: ['ver'] },
        {
          key: 'ver',
          type: 'condition',
          config: { step: 'fantasma', field: 'x', branches: [{ values: ['a'], next: ['inicio'] }] },
        },
      ],
    };
    const { html } = form(draft, 1);
    expect(html).toContain('fantasma<!-- --> <!-- -->(no existe)');
    expect(html).toContain('x<!-- --> (no está en la salida)');
  });

  it('un valor de una rama que el campo no puede tomar se muestra aparte, marcado', () => {
    const draft: FlowDraft = {
      steps: [
        {
          key: 'contar',
          type: 'agent',
          config: {
            agent: 'validador',
            output: { type: 'object', properties: { total: { type: 'integer' } } },
          },
          next: ['ver'],
        },
        {
          key: 'ver',
          type: 'condition',
          config: {
            step: 'contar',
            field: 'total',
            branches: [{ values: [3, '5'], next: ['contar'] }],
          },
        },
      ],
    };
    const { html } = form(draft, 1);
    expect(html).toContain('aria-label="Valores de la rama 1"');
    expect(html).toMatch(/<span class="mono">3<\/span>/);
    expect(html).toContain('&quot;5&quot;</span><small>(el campo no puede tomarlo)</small>');
  });

  it('sin permiso el formulario se ve pero no se cambia', () => {
    const { html } = form(help, 0, true);
    expect(html).toContain('<fieldset disabled=""');
    expect(html).not.toContain('Agregar paso');
    expect(html).not.toContain('>Duplicar<');
  });

  it('la vista JSON sigue disponible para importar y exportar', () => {
    const html = withClient(
      <FlowEditor
        initial={help}
        disabled={false}
        pending={false}
        submitLabel="Guardar"
        result={null}
        onSubmit={() => undefined}
        initialView="json"
      />,
    );
    expect(html).toContain('Definición (JSON)');
    expect(html).toContain('&quot;key&quot;: &quot;validar&quot;');
    expect(html).toContain('Copiar JSON');
    expect(html).toContain('Formato de la definición');
    expect(html).toContain('Importar JSON');
  });

  it('la vista previa de una Pregunta y una Entrega usa las funciones del motor', () => {
    const definition = flowDefinitionSchema.parse(help);
    const question = renderToString(
      <DraftPreview definition={definition} selected={3} onSelect={() => undefined} />,
    );
    // Los campos citados llevan el valor de ejemplo, escapado para Slack.
    expect(question).toContain('¿Manual o video para pantalla?');
    expect(question).toContain(
      'Manual<!-- --> <small class="mono">(<!-- -->manual<!-- -->)</small>',
    );

    const delivery = renderToString(
      <DraftPreview definition={definition} selected={2} onSelect={() => undefined} />,
    );
    expect(delivery).toContain('No existe &lt;texto&gt;');
    const branch = renderToString(
      <DraftPreview definition={definition} selected={5} onSelect={() => undefined} />,
    );
    expect(branch).toContain('Branch: `code-mill/&lt;id&gt;`');

    expect(
      renderToString(<DraftPreview definition={null} selected={0} onSelect={() => undefined} />),
    ).toContain('todavía no tiene la forma esperada');
  });

  it('el prompt de la versión guardada sale de su ruta; el de un borrador con cambios, de la del borrador', () => {
    const definition = flowDefinitionSchema.parse(help);
    const flowId = '55555555-5555-4555-8555-555555555555';
    const prompt = (text: string) => ({
      step: 'validar',
      agentName: 'validador',
      agentVersion: 3,
      engine: 'claude',
      model: 'sonnet',
      repoAccess: 'read',
      prompt: text,
      skills: [],
      problems: [],
    });
    const render = (savedFlowId?: string) => {
      const client = createPanelQueryClient();
      client.setQueryData(
        testKey('flows', flowId, 'preview', 'validar'),
        prompt('DE LA VERSIÓN GUARDADA'),
      );
      client.setQueryData(
        testKey('flows', 'preview', JSON.stringify(definition), 'validar'),
        prompt('DEL BORRADOR'),
      );
      return renderToString(
        <QueryClientProvider client={client}>
          <InTestProject>
            <DraftPreview
              definition={definition}
              selected={0}
              onSelect={() => undefined}
              {...(savedFlowId === undefined ? {} : { savedFlowId })}
            />
          </InTestProject>
        </QueryClientProvider>,
      );
    };
    expect(render(flowId)).toContain('DE LA VERSIÓN GUARDADA');
    expect(render()).toContain('DEL BORRADOR');
    expect(render()).toContain('validador</span> v<!-- -->3');
  });

  it('comparar dos versiones dice qué cambió en cada paso', () => {
    const after = structuredClone(help);
    after.steps.splice(2, 1);
    (after.steps[0] as { config: { agent: string } }).config.agent = 'redactor';
    const html = renderToString(
      <ComparisonSummary comparison={compareFlowDefinitions(help, after)} />,
    );
    expect(html).toContain('Pasos quitados:');
    expect(html).toContain('explicar');
    expect(html).toContain('config.agent');
    expect(html).toContain('&quot;validador&quot;');
    expect(html).toContain('&quot;redactor&quot;');
    expect(
      renderToString(<ComparisonSummary comparison={compareFlowDefinitions(help, help)} />),
    ).toContain('Sin cambios.');
  });
});
