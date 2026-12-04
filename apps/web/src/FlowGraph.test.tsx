import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FlowGraph, stepNodeTitle } from './FlowGraph.js';
import type { FlowDraft } from './lib/flow-draft.js';
import { layoutFlowGraph, stepNodeSize } from './lib/flow-graph.js';

/** Un autor que escribe y su Revisión, con nombres de agente como los de la prueba manual. */
const draft: FlowDraft = {
  steps: [
    {
      key: 'autor',
      type: 'agent',
      config: { agent: 'autor-prueba', repoAccess: 'write' },
      next: ['revisar'],
    },
    {
      key: 'revisar',
      type: 'review',
      config: { agent: 'revisor-prueba', reviews: 'autor', maxRounds: 3 },
      next: [],
    },
  ],
};

/** El `title` de la caja que contiene la clave, tal como lo deja `renderToString`. */
function titleOf(html: string, key: string): string {
  const match = new RegExp(
    `class="flow-node[^"]*"[^>]*title="([^"]*)"[^>]*>(?:(?!flow-node ).)*?>${key}<`,
    's',
  ).exec(html);
  if (!match?.[1]) throw new Error(`no hay caja con título para ${key}`);
  return match[1].replaceAll('&#x27;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&');
}

describe('caja de un paso en el gráfico', () => {
  it('su texto completo sale al pasar el ratón: tipo, clave, motor y agente', () => {
    const autor = draft.steps[0];
    const revisar = draft.steps[1];
    if (!autor || !revisar) throw new Error('falta un paso');
    expect(stepNodeTitle(autor, 'claude')).toBe('Agente · autor\nClaude · autor-prueba · escribe');
    expect(stepNodeTitle(revisar, 'codex', 'vuelta 2 de 3')).toBe(
      'Revisión · revisar\nCodex · revisor-prueba\nvuelta 2 de 3',
    );
    expect(stepNodeTitle({ ...autor, key: '', name: 'Escribe la prueba' }, null)).toBe(
      'Agente · (sin clave)\nEscribe la prueba\nautor-prueba · escribe',
    );
  });

  it('en el diseñador y en una ejecución, la caja lleva ese título', () => {
    const engineOf = (index: number) => (index === 0 ? 'claude' : 'codex');
    const designer = renderToString(
      <FlowGraph
        draft={draft}
        layout={layoutFlowGraph(draft)}
        label="Gráfico"
        engineOf={engineOf}
        selected={0}
        onSelect={() => undefined}
      />,
    );
    expect(titleOf(designer, 'autor')).toBe('Agente · autor\nClaude · autor-prueba · escribe');
    expect(titleOf(designer, 'revisar')).toBe('Revisión · revisar\nCodex · revisor-prueba');

    const run = renderToString(
      <FlowGraph
        draft={draft}
        layout={layoutFlowGraph(draft, { withStatus: true })}
        label="Gráfico"
        engineOf={engineOf}
        hrefOf={(index) => `#paso-${String(index)}`}
        stateOf={(index) => ({
          tone: index === 0 ? 'done' : 'running',
          badge: null,
          note: index === 0 ? '2 vueltas' : 'vuelta 2 de 3',
        })}
      />,
    );
    expect(run).toMatch(/<a class="flow-node[^"]*"[^>]*title="Agente · autor/);
    expect(titleOf(run, 'autor')).toBe(
      'Agente · autor\nClaude · autor-prueba · escribe\n2 vueltas',
    );
    expect(titleOf(run, 'revisar')).toBe(
      'Revisión · revisar\nCodex · revisor-prueba\nvuelta 2 de 3',
    );
  });

  it('el nombre del agente tiene toda su línea, y uno como «autor-prueba» cabe entero', () => {
    const html = renderToString(
      <FlowGraph
        draft={draft}
        layout={layoutFlowGraph(draft)}
        label="Gráfico"
        engineOf={() => 'claude'}
      />,
    );
    // «· escribe» va arriba, con el tipo; abajo quedan solo el motor y el agente.
    expect(html).toMatch(/flow-node-head(?:(?!flow-node-key).)*· escribe/s);
    expect(html).toMatch(
      /flow-node-detail"><span class="engine-mark">.*?Claude<\/span><span class="mono">autor-prueba<\/span><\/span>/s,
    );

    // El ancho que necesita la línea de abajo, con las medidas de `tokens.css` (texto de 13 px;
    // IBM Plex Mono avanza 0,6 em por carácter) y de las reglas de `.flow-node` en `styles.css`.
    const mono = 13 * 0.6;
    const engine = 14 + 4 + 'Claude'.length * 7.5; // logo, hueco y nombre en Plex Sans
    const line = (name: string) => engine + 4 + 2 * mono + name.length * mono; // hueco y «· »
    const padding = { agent: 2 * 12, review: 2 * 18 }; // `--s-3` y la del subproceso
    for (const type of ['agent', 'review'] as const) {
      for (const withStatus of [false, true]) {
        const room = stepNodeSize(type, withStatus).width - padding[type];
        expect(room).toBeGreaterThanOrEqual(line('autor-prueba'));
        expect(room).toBeGreaterThanOrEqual(line('revisor-prueba'));
      }
    }
  });
});
