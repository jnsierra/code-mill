import { describe, expect, it } from 'vitest';
import type { FlowDraft } from './flow-draft.js';
import { buildDevelopmentFlow, buildHelpFlow } from './flow-encargo.fixture.js';
import {
  OTHERWISE_LABEL,
  START_ID,
  endNodeId,
  layoutFlowGraph,
  stepNodeId,
  takenPath,
  type FlowGraphLayout,
  type GraphNode,
  type Point,
  type StepProgress,
} from './flow-graph.js';

// ---------- Geometría para las pruebas ----------

interface Segment {
  owner: string;
  from: string;
  to: string;
  a: Point;
  b: Point;
}

function segmentsOf(layout: FlowGraphLayout): Segment[] {
  const list: Segment[] = [];
  for (const line of [...layout.edges, ...layout.loops]) {
    for (let index = 0; index + 1 < line.points.length; index++) {
      const a = line.points[index];
      const b = line.points[index + 1];
      if (a && b) list.push({ owner: line.id, from: line.from, to: line.to, a, b });
    }
  }
  return list;
}

const cross = (o: Point, a: Point, b: Point) =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Se cortan en un punto interior de los dos (tocarse en un extremo no cuenta). */
function properlyIntersect(p: Segment, q: Segment): boolean {
  const d1 = cross(q.a, q.b, p.a);
  const d2 = cross(q.a, q.b, p.b);
  const d3 = cross(p.a, p.b, q.a);
  const d4 = cross(p.a, p.b, q.b);
  return d1 * d2 < -1e-6 && d3 * d4 < -1e-6;
}

function crossings(layout: FlowGraphLayout): string[] {
  const list = segmentsOf(layout);
  const found: string[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const p = list[i];
      const q = list[j];
      if (!p || !q || p.owner === q.owner) continue;
      if (properlyIntersect(p, q)) found.push(`${p.owner} × ${q.owner}`);
    }
  }
  return found;
}

/** El segmento pasa por dentro de la caja (encogida un punto para no contar el borde). */
function segmentHitsBox(segment: Segment, node: GraphNode): boolean {
  const left = node.x + 1;
  const right = node.x + node.width - 1;
  const top = node.y + 1;
  const bottom = node.y + node.height - 1;
  const steps = 40;
  for (let index = 0; index <= steps; index++) {
    const t = index / steps;
    const x = segment.a.x + (segment.b.x - segment.a.x) * t;
    const y = segment.a.y + (segment.b.y - segment.a.y) * t;
    if (x > left && x < right && y > top && y < bottom) return true;
  }
  return false;
}

function linesThroughBoxes(layout: FlowGraphLayout): string[] {
  const found: string[] = [];
  for (const segment of segmentsOf(layout)) {
    for (const node of layout.nodes) {
      if (node.id === segment.from || node.id === segment.to) continue;
      if (segmentHitsBox(segment, node)) found.push(`${segment.owner} atraviesa ${node.id}`);
    }
  }
  return [...new Set(found)];
}

function overlaps(layout: FlowGraphLayout): string[] {
  const found: string[] = [];
  layout.nodes.forEach((a, i) => {
    layout.nodes.slice(i + 1).forEach((b) => {
      if (
        a.x < b.x + b.width &&
        b.x < a.x + a.width &&
        a.y < b.y + b.height &&
        b.y < a.y + a.height
      ) {
        found.push(`${a.id} y ${b.id}`);
      }
    });
  });
  return found;
}

/** Todo dentro del lienzo y toda flecha hacia abajo. */
function wellFormed(layout: FlowGraphLayout): void {
  expect(overlaps(layout)).toEqual([]);
  expect(linesThroughBoxes(layout)).toEqual([]);
  for (const node of layout.nodes) {
    expect(node.x).toBeGreaterThanOrEqual(0);
    expect(node.y).toBeGreaterThanOrEqual(0);
    expect(node.x + node.width).toBeLessThanOrEqual(layout.width);
    expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
  }
  for (const edge of layout.edges) {
    for (let index = 0; index + 1 < edge.points.length; index++) {
      expect(edge.points[index + 1]?.y).toBeGreaterThanOrEqual(edge.points[index]?.y ?? 0);
    }
  }
}

const node = (layout: FlowGraphLayout, id: string): GraphNode => {
  const found = layout.nodes.find((item) => item.id === id);
  if (!found) throw new Error(`no hay ${id}`);
  return found;
};
const center = (item: GraphNode) => item.x + item.width / 2;
const layerOf = (layout: FlowGraphLayout, index: number) => node(layout, stepNodeId(index)).layer;

// ---------- Definiciones fijas ----------

const agent = (key: string, next: string[] = [], extra: object = {}) => ({
  key,
  type: 'agent' as const,
  config: { agent: 'validador', ...extra },
  next,
});
const delivery = (key: string, next: string[] = []) => ({
  key,
  type: 'delivery' as const,
  config: { kind: 'text' as const, text: 'Listo' },
  next,
});

const linear: FlowDraft = {
  steps: [agent('a', ['b']), agent('b', ['c']), delivery('c')],
};

const branches: FlowDraft = {
  steps: [
    agent('validar', ['decidir']),
    {
      key: 'decidir',
      type: 'condition',
      config: {
        step: 'validar',
        field: 'tipo',
        branches: [
          { values: ['pantalla', 'flujo'], next: ['pantalla'] },
          { values: [true], next: ['flujo'] },
        ],
        otherwise: ['nada'],
      },
    },
    delivery('pantalla'),
    delivery('flujo'),
    delivery('nada'),
  ],
};

const loop: FlowDraft = {
  steps: [
    agent('implementar', ['revisar'], { repoAccess: 'write' }),
    {
      key: 'revisar',
      type: 'review',
      config: { agent: 'revisor', reviews: 'implementar', maxRounds: 3 },
      next: ['entregar'],
    },
    delivery('entregar'),
  ],
};

const parallel: FlowDraft = {
  steps: [
    agent('pedir', ['uno', 'dos', 'tres']),
    agent('uno', ['juntar']),
    agent('dos', ['juntar']),
    agent('tres', ['juntar']),
    delivery('juntar'),
  ],
};

describe('disposición del gráfico', () => {
  it('lineal: una columna recta, del Inicio al Fin', () => {
    const layout = layoutFlowGraph(linear);
    wellFormed(layout);
    expect(layout.nodes.map((item) => item.id)).toEqual([
      START_ID,
      stepNodeId(0),
      stepNodeId(1),
      stepNodeId(2),
      endNodeId(2),
    ]);
    expect(layout.nodes.map((item) => item.layer)).toEqual([0, 1, 2, 3, 4]);
    // Todo en la misma columna: las flechas bajan rectas.
    const centers = new Set(layout.nodes.map((item) => Math.round(center(item))));
    expect(centers.size).toBe(1);
    expect(layout.edges.map((edge) => edge.id)).toEqual([
      `${START_ID}>${stepNodeId(0)}`,
      `${stepNodeId(0)}>${stepNodeId(1)}`,
      `${stepNodeId(1)}>${stepNodeId(2)}`,
      `${stepNodeId(2)}>${endNodeId(2)}`,
    ]);
    expect(layout.edges.every((edge) => edge.label === null)).toBe(true);
    expect(layout.loops).toEqual([]);
    expect(crossings(layout)).toEqual([]);
  });

  it('ramas: cada flecha de una Condición lleva sus valores, en orden, y el defecto al final', () => {
    const layout = layoutFlowGraph(branches);
    wellFormed(layout);
    expect(crossings(layout)).toEqual([]);
    expect(node(layout, stepNodeId(1)).shape).toBe('decision');
    const out = layout.edges.filter((edge) => edge.from === stepNodeId(1));
    expect(out.map((edge) => [edge.to, edge.label])).toEqual([
      [stepNodeId(2), 'pantalla o flujo'],
      [stepNodeId(3), 'verdadero'],
      [stepNodeId(4), OTHERWISE_LABEL],
    ]);
    expect(out.map((edge) => edge.sources)).toEqual([
      [{ kind: 'branch', branch: 0 }],
      [{ kind: 'branch', branch: 1 }],
      [{ kind: 'otherwise' }],
    ]);
    // Las ramas quedan de izquierda a derecha en su orden, y cada etiqueta sobre su flecha.
    const xs = [2, 3, 4].map((index) => center(node(layout, stepNodeId(index))));
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    for (const edge of out) {
      expect(edge.labelAt).not.toBeNull();
      const first = edge.points[0];
      const last = edge.points[edge.points.length - 1];
      expect(edge.labelAt?.y).toBeGreaterThan(first?.y ?? 0);
      expect(edge.labelAt?.y).toBeLessThan(last?.y ?? 0);
    }
    // Las salidas del rombo no comparten punto.
    expect(new Set(out.map((edge) => edge.points[0]?.x)).size).toBe(3);
    // Un Fin debajo de cada Entrega.
    for (const index of [2, 3, 4]) {
      expect(node(layout, endNodeId(index)).layer).toBe(layerOf(layout, index) + 1);
    }
  });

  it('dos ramas al mismo paso: una flecha con los dos valores', () => {
    const draft: FlowDraft = {
      steps: [
        agent('validar', ['decidir']),
        {
          key: 'decidir',
          type: 'condition',
          config: {
            step: 'validar',
            field: 'tipo',
            branches: [
              { values: ['a'], next: ['seguir'] },
              { values: [2], next: ['seguir'] },
            ],
            otherwise: ['seguir'],
          },
        },
        delivery('seguir'),
      ],
    };
    const layout = layoutFlowGraph(draft);
    const out = layout.edges.filter((edge) => edge.from === stepNodeId(1));
    expect(out).toHaveLength(1);
    expect(out[0]?.label).toBe(`a · 2 · ${OTHERWISE_LABEL}`);
    expect(out[0]?.sources).toHaveLength(3);
  });

  it('bucle: la vuelta de la Revisión a su autor es una flecha de retorno, fuera de los niveles', () => {
    const layout = layoutFlowGraph(loop);
    wellFormed(layout);
    expect(crossings(layout)).toEqual([]);
    expect(node(layout, stepNodeId(1)).shape).toBe('subprocess');
    expect(layerOf(layout, 1)).toBe(layerOf(layout, 0) + 1);
    expect(layout.loops).toHaveLength(1);
    const back = layout.loops[0];
    expect(back).toMatchObject({
      kind: 'review',
      from: stepNodeId(1),
      to: stepNodeId(0),
      label: 'observaciones · máx. 3 vueltas',
    });
    // Sale del costado de la Revisión, sube por fuera y entra por el costado del autor.
    const author = node(layout, stepNodeId(0));
    const review = node(layout, stepNodeId(1));
    const [first, , , last] = back?.points ?? [];
    expect(first?.y).toBeCloseTo(review.y + review.height / 2);
    expect(last?.y).toBeCloseTo(author.y + author.height / 2);
    const lane = back?.points[1]?.x ?? 0;
    expect(lane).toBeGreaterThan(Math.max(author.x + author.width, review.x + review.width));
    expect(lane).toBeLessThanOrEqual(layout.width);
  });

  it('paralelos: se abren en una fila y se juntan en el paso que espera a todos', () => {
    const layout = layoutFlowGraph(parallel);
    wellFormed(layout);
    expect(crossings(layout)).toEqual([]);
    expect([1, 2, 3].map((index) => layerOf(layout, index))).toEqual([2, 2, 2]);
    expect(layerOf(layout, 4)).toBe(3);
    // Las tres salen por puntos distintos del borde de abajo y entran por puntos distintos.
    const out = layout.edges.filter((edge) => edge.from === stepNodeId(0));
    expect(new Set(out.map((edge) => edge.points[0]?.x)).size).toBe(3);
    const into = layout.edges.filter((edge) => edge.to === stepNodeId(4));
    expect(new Set(into.map((edge) => edge.points[edge.points.length - 1]?.x)).size).toBe(3);
    // El que se junta queda centrado debajo del que abre.
    expect(center(node(layout, stepNodeId(4)))).toBeCloseTo(center(node(layout, stepNodeId(0))), 0);
  });

  it('las pruebas de cruces ven uno cuando no se puede evitar', () => {
    // Dos pasos que van, los dos, a los mismos dos pasos: siempre hay un cruce.
    const draft: FlowDraft = {
      steps: [
        agent('s', ['a', 'b']),
        agent('a', ['c', 'd']),
        agent('b', ['c', 'd']),
        delivery('c'),
        delivery('d'),
      ],
    };
    expect(crossings(layoutFlowGraph(draft)).length).toBeGreaterThan(0);
  });

  it('una flecha que salta niveles no atraviesa cajas', () => {
    const draft: FlowDraft = {
      steps: [agent('a', ['b', 'd']), agent('b', ['c']), agent('c', ['d']), delivery('d')],
    };
    const layout = layoutFlowGraph(draft);
    wellFormed(layout);
    expect(crossings(layout)).toEqual([]);
    const jump = layout.edges.find((edge) => edge.id === `${stepNodeId(0)}>${stepNodeId(3)}`);
    // Pasa por los niveles de `b` y `c`: dos puntos por cada uno, además de salida y entrada.
    expect(jump?.points.length).toBeGreaterThanOrEqual(6);
  });

  it('con estado, las cajas son más altas', () => {
    const plain = layoutFlowGraph(linear);
    const withStatus = layoutFlowGraph(linear, { withStatus: true });
    expect(node(withStatus, stepNodeId(0)).height).toBeGreaterThan(
      node(plain, stepNodeId(0)).height,
    );
    wellFormed(withStatus);
  });

  it.each([
    ['Ayuda', buildHelpFlow],
    ['Desarrollo', buildDevelopmentFlow],
  ])('el flujo de %s se lee sin cruces ni flechas sobre las cajas', (_, build) => {
    for (const withStatus of [false, true]) {
      const layout = layoutFlowGraph(build(), { withStatus });
      wellFormed(layout);
      expect(crossings(layout)).toEqual([]);
      // Cada paso tiene su caja y un solo Inicio.
      expect(layout.nodes.filter((item) => item.kind === 'step')).toHaveLength(
        build().steps.length,
      );
      expect(layout.nodes.filter((item) => item.kind === 'start')).toHaveLength(1);
    }
  });

  it('el de Desarrollo dibuja la vuelta de cada Revisión sin que se pisen', () => {
    const draft = buildDevelopmentFlow();
    const layout = layoutFlowGraph(draft);
    const keys = draft.steps.map((step) => step.key);
    expect(
      layout.loops.map((item) => [keys[item.fromIndex], keys[item.toIndex], item.kind]),
    ).toEqual([
      ['revisar', 'implementar', 'review'],
      ['revisar-pruebas', 'probar', 'review'],
    ]);
    // Las dos Condiciones de Ayuda tienen sus ramas con etiqueta.
    const help = buildHelpFlow();
    const helpLayout = layoutFlowGraph(help);
    const labels = helpLayout.edges.flatMap((edge) => (edge.label === null ? [] : [edge.label]));
    expect(labels).toEqual(
      expect.arrayContaining(['verdadero', OTHERWISE_LABEL, 'video', 'manual']),
    );
  });
});

describe('un borrador roto también se dibuja', () => {
  it('sin pasos no hay gráfico', () => {
    expect(layoutFlowGraph({ steps: [] })).toEqual({
      width: 0,
      height: 0,
      nodes: [],
      edges: [],
      loops: [],
    });
  });

  it('un ciclo se dibuja como flecha de retorno y no rompe los niveles', () => {
    const draft: FlowDraft = {
      steps: [agent('a', ['b']), agent('b', ['c']), agent('c', ['a', 'c'])],
    };
    const layout = layoutFlowGraph(draft);
    wellFormed(layout);
    expect(layout.loops.map((item) => [item.kind, item.from, item.to])).toEqual(
      expect.arrayContaining([
        ['cycle', stepNodeId(2), stepNodeId(0)],
        ['cycle', stepNodeId(2), stepNodeId(2)],
      ]),
    );
    expect([0, 1, 2].map((index) => layerOf(layout, index))).toEqual([1, 2, 3]);
  });

  it('destinos que no existen no se dibujan; un paso al que no se llega queda como otro comienzo', () => {
    const draft: FlowDraft = {
      steps: [agent('a', ['fantasma']), agent('suelto', ['a']), delivery('')],
    };
    const layout = layoutFlowGraph(draft);
    wellFormed(layout);
    expect(layout.edges.some((edge) => edge.to.includes('fantasma'))).toBe(false);
    // `a` tiene un destino (aunque no exista): no termina ahí.
    expect(layout.nodes.some((item) => item.id === endNodeId(0))).toBe(false);
    expect(layerOf(layout, 1)).toBe(1);
    expect(layerOf(layout, 0)).toBe(2);
    // La clave vacía también tiene su caja.
    expect(layout.nodes.some((item) => item.id === stepNodeId(2))).toBe(true);
  });

  it('con claves repetidas, las flechas van a la primera', () => {
    const draft: FlowDraft = { steps: [agent('a', ['b']), agent('b'), agent('b')] };
    const layout = layoutFlowGraph(draft);
    wellFormed(layout);
    expect(layout.edges.some((edge) => edge.to === stepNodeId(2))).toBe(false);
    expect(layout.edges.some((edge) => edge.to === stepNodeId(1))).toBe(true);
  });

  it('una Revisión de un paso que no existe no dibuja vuelta', () => {
    const draft: FlowDraft = {
      steps: [{ key: 'r', type: 'review', config: { agent: 'x', reviews: 'nadie', maxRounds: 2 } }],
    };
    expect(layoutFlowGraph(draft).loops).toEqual([]);
  });
});

describe('camino recorrido', () => {
  const idle: StepProgress = { status: null, output: null, rounds: 0 };
  const done = (output: Record<string, unknown> | null = null, rounds = 1): StepProgress => ({
    status: 'succeeded',
    output,
    rounds,
  });

  it('marca la rama que tomó la Condición, no las demás', () => {
    const layout = layoutFlowGraph(branches);
    const path = takenPath(layout, [
      done(),
      done({ value: true, branch: 1, next: ['flujo'] }),
      idle,
      { status: 'running', output: null, rounds: 1 },
      idle,
    ]);
    expect([...path.edges].sort()).toEqual(
      [
        `${START_ID}>${stepNodeId(0)}`,
        `${stepNodeId(0)}>${stepNodeId(1)}`,
        `${stepNodeId(1)}>${stepNodeId(3)}`,
      ].sort(),
    );
  });

  it('con dos ramas al mismo paso, la flecha está recorrida si tomó cualquiera de ellas', () => {
    const draft: FlowDraft = {
      steps: [
        agent('validar', ['decidir']),
        {
          key: 'decidir',
          type: 'condition',
          config: {
            step: 'validar',
            field: 'tipo',
            branches: [
              { values: ['a'], next: ['seguir'] },
              { values: ['b'], next: ['otro'] },
            ],
            otherwise: ['seguir'],
          },
        },
        delivery('seguir'),
        delivery('otro'),
      ],
    };
    const layout = layoutFlowGraph(draft);
    const path = takenPath(layout, [
      done(),
      done({ value: 'z', branch: 'otherwise', next: ['seguir'] }),
      done(),
      idle,
    ]);
    expect(path.edges.has(`${stepNodeId(1)}>${stepNodeId(2)}`)).toBe(true);
    expect(path.edges.has(`${stepNodeId(1)}>${stepNodeId(3)}`)).toBe(false);
    expect(path.edges.has(`${stepNodeId(2)}>${endNodeId(2)}`)).toBe(true);
  });

  it('la vuelta de una Revisión se marca cuando dio más de una', () => {
    const layout = layoutFlowGraph(loop);
    const once = takenPath(layout, [done(), done(), idle]);
    expect(once.loops.size).toBe(0);
    const twice = takenPath(layout, [
      done(null, 2),
      { status: 'running', output: null, rounds: 2 },
      idle,
    ]);
    expect([...twice.loops]).toEqual([`${stepNodeId(1)}<${stepNodeId(0)}`]);
    // La Revisión sigue corriendo: la flecha a la Entrega todavía no.
    expect(twice.edges.has(`${stepNodeId(1)}>${stepNodeId(2)}`)).toBe(false);
  });

  it('un paso que falló no abre las flechas que salen de él', () => {
    const layout = layoutFlowGraph(linear);
    const path = takenPath(layout, [done(), { status: 'failed', output: null, rounds: 1 }, idle]);
    expect(path.edges.has(`${stepNodeId(1)}>${stepNodeId(2)}`)).toBe(false);
    expect(path.edges.has(`${stepNodeId(0)}>${stepNodeId(1)}`)).toBe(true);
  });
});
