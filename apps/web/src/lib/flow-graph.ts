import type { FlowStepType } from '@code-mill/core';
import { draftTargets, type DraftStep, type FlowDraft } from './flow-draft.js';

/*
 * Disposición del gráfico de un flujo, sin React y sin librerías: se prueba sin DOM.
 *
 * Es un diagrama por niveles, de arriba abajo (Sugiyama simplificado):
 *
 * 1. Las flechas de cada paso (`next`, las ramas y la salida por defecto de una Condición) van a
 *    un paso de un nivel más abajo. El nivel de un paso es el camino más largo desde el primero.
 *    Un ciclo (un borrador inválido) no se usa para los niveles: se dibuja como flecha de
 *    retorno, igual que la vuelta de una Revisión a su autor, que sale de `config.reviews`.
 * 2. Una flecha que salta niveles pasa por puntos intermedios, uno por nivel, que ocupan su
 *    lugar en la fila como si fueran pasos angostos: así no atraviesa ninguna caja.
 * 3. El orden dentro de cada nivel se elige por baricentro, de arriba abajo y de abajo arriba,
 *    quedándose con el de menos cruces. Las ramas de una Condición tienden a quedar en su orden.
 * 4. La posición horizontal acerca cada caja a las de sus vecinos sin que se toquen (regresión
 *    isotónica por nivel), así una cadena queda recta.
 *
 * Funciona sobre el borrador del diseñador, que puede estar roto: claves vacías o repetidas
 * (cuenta la primera, como en `stepsBefore`), destinos que no existen (no se dibujan) y pasos a
 * los que no se llega (quedan arriba, como otro comienzo).
 */

export interface Point {
  x: number;
  y: number;
}

export type GraphNodeKind = 'start' | 'end' | 'step';

/** La forma de cada tipo de paso, como en un diagrama de procesos. */
export type GraphShape =
  'terminal' | 'process' | 'subprocess' | 'decision' | 'hexagon' | 'parallelogram' | 'document';

export const STEP_SHAPES: Record<FlowStepType, GraphShape> = {
  agent: 'process',
  review: 'subprocess',
  condition: 'decision',
  question: 'hexagon',
  recording: 'parallelogram',
  delivery: 'document',
};

export interface GraphNode {
  /** `inicio`, `paso-<posición>` o `fin-<posición del paso que termina ahí>`. */
  id: string;
  kind: GraphNodeKind;
  /** Posición del paso en la definición; en un Fin, la del paso que termina ahí. */
  index: number | null;
  shape: GraphShape;
  layer: number;
  /** Esquina superior izquierda. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** De dónde sale una flecha: el `next` de un paso, una rama de una Condición o su defecto. */
export type EdgeSource =
  | { kind: 'start' }
  | { kind: 'next' }
  | { kind: 'branch'; branch: number }
  | { kind: 'otherwise' }
  | { kind: 'end' };

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  /** Una flecha por par de nodos: si dos ramas van al mismo paso, la flecha lleva las dos. */
  sources: EdgeSource[];
  /** Los valores de la rama o «si ninguna coincide»; `null` en una flecha simple. */
  label: string | null;
  /** De la salida del paso a la entrada del siguiente, siempre hacia abajo. */
  points: Point[];
  labelAt: Point | null;
}

export interface GraphLoop {
  id: string;
  /** `review`: la vuelta de una Revisión a su autor. `cycle`: un ciclo de un borrador inválido. */
  kind: 'review' | 'cycle';
  from: string;
  to: string;
  fromIndex: number;
  toIndex: number;
  side: 'left' | 'right';
  label: string | null;
  /** Ortogonal: sale por el costado del paso, sube por un carril y entra por el costado. */
  points: Point[];
  labelAt: Point | null;
}

export interface FlowGraphLayout {
  width: number;
  height: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  loops: GraphLoop[];
}

export interface FlowGraphOptions {
  /** Deja lugar en cada caja para el estado del paso (vista de una ejecución). */
  withStatus?: boolean;
}

// ---------- Medidas ----------

const PAD = 16;
const LAYER_GAP = 64;
const NODE_GAP = 40;
const DUMMY_WIDTH = 12;
const DUMMY_GAP = 16;
const LANE_GAP = 28;
const LANE_STEP = 24;
const LABEL_CHAR = 7;
const LABEL_PAD = 20;
/** El icono de la vuelta, delante de su etiqueta. */
const LOOP_ICON = 18;
const MAX_LABEL = 28;

export const START_ID = 'inicio';
export const stepNodeId = (index: number): string => `paso-${index}`;
export const endNodeId = (index: number): string => `fin-${index}`;

/**
 * Tamaño de la caja de un paso. Una Condición es un rombo: necesita más lugar. Agente y Revisión
 * llevan en una línea el motor y el nombre del agente: son más anchas, para que un nombre de unos
 * 18 caracteres entre entero (el texto completo sale además al pasar el ratón).
 */
export function stepNodeSize(
  type: FlowStepType,
  withStatus = false,
): { width: number; height: number } {
  if (type === 'condition')
    return withStatus ? { width: 272, height: 156 } : { width: 248, height: 128 };
  const width = type === 'agent' || type === 'review' ? 256 : 232;
  return withStatus ? { width, height: 108 } : { width, height: 82 };
}

const TERMINAL = { width: 96, height: 34 };

/** Ancho aproximado de una etiqueta, para reservarle lugar. */
export const labelWidth = (text: string): number => text.length * LABEL_CHAR + LABEL_PAD;

const clip = (text: string): string =>
  text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text;

/** Cómo se lee el valor de una rama sobre su flecha. */
export function branchValueLabel(value: unknown): string {
  if (value === true) return 'verdadero';
  if (value === false) return 'falso';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value === '' ? '""' : value;
  return '?';
}

export const OTHERWISE_LABEL = 'si ninguna coincide';

function sourceLabel(step: DraftStep, source: EdgeSource): string | null {
  if (source.kind === 'otherwise') return OTHERWISE_LABEL;
  if (source.kind !== 'branch' || step.type !== 'condition') return null;
  const values = step.config.branches?.[source.branch]?.values ?? [];
  return values.length === 0 ? '(sin valores)' : values.map(branchValueLabel).join(' o ');
}

/** Orden de una salida entre las de su paso: las ramas por su orden y el defecto al final. */
function sourceRank(source: EdgeSource, position: number): number {
  if (source.kind === 'branch') return source.branch;
  if (source.kind === 'otherwise') return 1000;
  return position;
}

// ---------- Lectura del borrador ----------

interface RawEdge {
  from: number;
  to: number;
  sources: EdgeSource[];
  rank: number;
}

/** Las flechas de cada paso, resueltas a posiciones (la primera de cada clave). */
function readEdges(draft: FlowDraft): { edges: RawEdge[]; selfLoops: number[] } {
  const firstIndex = new Map<string, number>();
  draft.steps.forEach((step, index) => {
    if (!firstIndex.has(step.key)) firstIndex.set(step.key, index);
  });
  const edges: RawEdge[] = [];
  const selfLoops: number[] = [];
  draft.steps.forEach((step, from) => {
    const groups: { source: EdgeSource; keys: string[] }[] =
      step.type === 'condition'
        ? [
            ...(step.config.branches ?? []).map((branch, index) => ({
              source: { kind: 'branch' as const, branch: index },
              keys: branch.next ?? [],
            })),
            { source: { kind: 'otherwise' }, keys: step.config.otherwise ?? [] },
          ]
        : [{ source: { kind: 'next' }, keys: step.next ?? [] }];
    let position = 0;
    for (const group of groups) {
      for (const key of group.keys) {
        const to = firstIndex.get(key);
        position += 1;
        if (to === undefined) continue;
        if (to === from) {
          if (!selfLoops.includes(from)) selfLoops.push(from);
          continue;
        }
        const existing = edges.find((edge) => edge.from === from && edge.to === to);
        if (existing) {
          if (!existing.sources.some((source) => sameSource(source, group.source))) {
            existing.sources.push(group.source);
          }
          continue;
        }
        edges.push({ from, to, sources: [group.source], rank: sourceRank(group.source, position) });
      }
    }
  });
  return { edges, selfLoops };
}

function sameSource(a: EdgeSource, b: EdgeSource): boolean {
  if (a.kind === 'branch' && b.kind === 'branch') return a.branch === b.branch;
  return a.kind === b.kind;
}

/**
 * Separa las flechas que cierran un ciclo (en una búsqueda en profundidad desde el primer paso
 * y luego desde los demás, en orden): sin ellas, lo que queda no tiene ciclos.
 */
function splitBackEdges(count: number, edges: RawEdge[]): { forward: RawEdge[]; back: RawEdge[] } {
  const out = new Map<number, RawEdge[]>();
  for (const edge of edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge]);
  const state = new Array<0 | 1 | 2>(count).fill(0);
  const back = new Set<RawEdge>();
  for (let root = 0; root < count; root++) {
    if (state[root] !== 0) continue;
    const stack: { node: number; next: number }[] = [{ node: root, next: 0 }];
    state[root] = 1;
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top) break;
      const list = out.get(top.node) ?? [];
      const edge = list[top.next];
      if (!edge) {
        state[top.node] = 2;
        stack.pop();
        continue;
      }
      top.next += 1;
      if (state[edge.to] === 1) back.add(edge);
      else if (state[edge.to] === 0) {
        state[edge.to] = 1;
        stack.push({ node: edge.to, next: 0 });
      }
    }
  }
  return {
    forward: edges.filter((edge) => !back.has(edge)),
    back: edges.filter((edge) => back.has(edge)),
  };
}

/** Nivel de cada paso: el camino más largo desde un paso sin flechas que lleguen. Empieza en 1. */
function assignLayers(count: number, forward: RawEdge[]): number[] {
  const layer = new Array<number>(count).fill(1);
  const indegree = new Array<number>(count).fill(0);
  for (const edge of forward) indegree[edge.to] = (indegree[edge.to] ?? 0) + 1;
  const queue: number[] = [];
  for (let index = 0; index < count; index++) if (indegree[index] === 0) queue.push(index);
  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    for (const edge of forward) {
      if (edge.from !== node) continue;
      layer[edge.to] = Math.max(layer[edge.to] ?? 1, (layer[node] ?? 1) + 1);
      indegree[edge.to] = (indegree[edge.to] ?? 0) - 1;
      if (indegree[edge.to] === 0) queue.push(edge.to);
    }
  }
  return layer;
}

// ---------- Disposición ----------

interface Item {
  id: string;
  kind: GraphNodeKind | 'dummy';
  index: number | null;
  shape: GraphShape;
  layer: number;
  width: number;
  height: number;
  /** Centro. */
  x: number;
  /** Posición en su nivel. */
  order: number;
}

interface Segment {
  edge: number;
  upper: Item;
  lower: Item;
  /** Orden de la salida entre las de su paso (solo cuenta en el primer tramo). */
  rank: number;
  /** Primer tramo de la flecha: sale de un paso (no de un punto intermedio). */
  first: boolean;
  last: boolean;
  /** Desplazamiento horizontal de la salida y la entrada, respecto del centro de cada caja. */
  exitDx: number;
  entryDx: number;
}

interface PlannedEdge {
  id: string;
  from: Item;
  to: Item;
  sources: EdgeSource[];
  label: string | null;
  rank: number;
  chain: Item[];
}

export function layoutFlowGraph(draft: FlowDraft, options: FlowGraphOptions = {}): FlowGraphLayout {
  const withStatus = options.withStatus ?? false;
  const steps = draft.steps;
  if (steps.length === 0) return { width: 0, height: 0, nodes: [], edges: [], loops: [] };

  const { edges: rawEdges, selfLoops } = readEdges(draft);
  const { forward, back } = splitBackEdges(steps.length, rawEdges);
  const stepLayer = assignLayers(steps.length, forward);

  // Cajas: Inicio, los pasos y un Fin debajo de cada paso que no sigue a ninguna parte.
  const items: Item[] = [];
  const start: Item = {
    id: START_ID,
    kind: 'start',
    index: null,
    shape: 'terminal',
    layer: 0,
    ...TERMINAL,
    x: 0,
    order: 0,
  };
  items.push(start);
  const stepItems = steps.map((step, index): Item => {
    const item: Item = {
      id: stepNodeId(index),
      kind: 'step',
      index,
      shape: STEP_SHAPES[step.type],
      layer: stepLayer[index] ?? 1,
      ...stepNodeSize(step.type, withStatus),
      x: 0,
      order: 0,
    };
    items.push(item);
    return item;
  });
  const endItems = new Map<number, Item>();
  steps.forEach((step, index) => {
    if (draftTargets(step).length > 0) return;
    const item: Item = {
      id: endNodeId(index),
      kind: 'end',
      index,
      shape: 'terminal',
      layer: (stepLayer[index] ?? 1) + 1,
      ...TERMINAL,
      x: 0,
      order: 0,
    };
    endItems.set(index, item);
    items.push(item);
  });

  const stepItem = (index: number): Item => {
    const item = stepItems[index];
    if (!item) throw new Error(`no hay paso ${index}`);
    return item;
  };

  // Flechas, con un punto intermedio por cada nivel que saltan.
  const planned: PlannedEdge[] = [];
  const plan = (
    from: Item,
    to: Item,
    sources: EdgeSource[],
    label: string | null,
    rank: number,
  ) => {
    const chain: Item[] = [from];
    for (let layer = from.layer + 1; layer < to.layer; layer++) {
      const dummy: Item = {
        id: `${from.id}>${to.id}@${layer}`,
        kind: 'dummy',
        index: null,
        shape: 'process',
        layer,
        width: DUMMY_WIDTH,
        height: 0,
        x: 0,
        order: 0,
      };
      items.push(dummy);
      chain.push(dummy);
    }
    chain.push(to);
    planned.push({ id: `${from.id}>${to.id}`, from, to, sources, label, rank, chain });
  };
  plan(start, stepItem(0), [{ kind: 'start' }], null, 0);
  for (const edge of forward) {
    const step = steps[edge.from];
    const labels =
      step === undefined
        ? []
        : edge.sources.flatMap((source) => {
            const label = sourceLabel(step, source);
            return label === null ? [] : [clip(label)];
          });
    plan(
      stepItem(edge.from),
      stepItem(edge.to),
      edge.sources,
      labels.length === 0 ? null : labels.join(' · '),
      edge.rank,
    );
  }
  for (const [index, end] of endItems) plan(stepItem(index), end, [{ kind: 'end' }], null, 0);

  // Niveles.
  const layerCount = Math.max(...items.map((item) => item.layer)) + 1;
  const layers: Item[][] = Array.from({ length: layerCount }, () => []);
  for (const item of items) layers[item.layer]?.push(item);

  const segments: Segment[] = [];
  planned.forEach((edge, edgeIndex) => {
    for (let position = 0; position + 1 < edge.chain.length; position++) {
      const upper = edge.chain[position];
      const lower = edge.chain[position + 1];
      if (!upper || !lower) continue;
      segments.push({
        edge: edgeIndex,
        upper,
        lower,
        rank: edge.rank,
        first: position === 0,
        last: position + 2 === edge.chain.length,
        exitDx: 0,
        entryDx: 0,
      });
    }
  });
  const downOf = new Map<Item, Segment[]>();
  const upOf = new Map<Item, Segment[]>();
  for (const segment of segments) {
    downOf.set(segment.upper, [...(downOf.get(segment.upper) ?? []), segment]);
    upOf.set(segment.lower, [...(upOf.get(segment.lower) ?? []), segment]);
  }

  orderLayers(layers, segments, downOf, upOf);
  assignPorts(items, downOf, upOf);
  placeHorizontally(layers, downOf, upOf);

  // Altura de cada nivel y posición vertical.
  const bandTop: number[] = [];
  const bandHeight: number[] = [];
  let y = PAD;
  for (const layer of layers) {
    const height = Math.max(20, ...layer.map((item) => item.height));
    bandTop.push(y);
    bandHeight.push(height);
    y += height + LAYER_GAP;
  }
  const bottomY = y - LAYER_GAP + PAD;
  const top = (item: Item) =>
    (bandTop[item.layer] ?? 0) + ((bandHeight[item.layer] ?? 0) - item.height) / 2;
  const bandBottom = (layer: number) => (bandTop[layer] ?? 0) + (bandHeight[layer] ?? 0);

  // Puntos de cada flecha.
  const edges: GraphEdge[] = planned.map((edge, edgeIndex) => {
    const own = segments.filter((segment) => segment.edge === edgeIndex);
    const firstSegment = own[0];
    const lastSegment = own[own.length - 1];
    const exit = boundaryPoint(edge.from, top(edge.from), firstSegment?.exitDx ?? 0, 'bottom');
    const entry = boundaryPoint(edge.to, top(edge.to), lastSegment?.entryDx ?? 0, 'top');
    const points: Point[] = [exit];
    const fromBottom = bandBottom(edge.from.layer);
    if (exit.y < fromBottom) points.push({ x: exit.x, y: fromBottom });
    const gapStart = points[points.length - 1] ?? exit;
    for (const dummy of edge.chain.slice(1, -1)) {
      points.push({ x: dummy.x, y: bandTop[dummy.layer] ?? 0 });
      points.push({ x: dummy.x, y: bandBottom(dummy.layer) });
    }
    const toTop = bandTop[edge.to.layer] ?? 0;
    if (entry.y > toTop) points.push({ x: entry.x, y: toTop });
    points.push(entry);
    // La etiqueta va en el primer tramo entre niveles, a media altura.
    const gapEnd = points[points.indexOf(gapStart) + 1] ?? entry;
    const labelAt = edge.label === null ? null : curvePoint(gapStart, gapEnd, 0.5);
    return {
      id: edge.id,
      from: edge.from.id,
      to: edge.to.id,
      sources: edge.sources,
      label: edge.label,
      points,
      labelAt,
    };
  });

  // Flechas de retorno: la vuelta de cada Revisión a su autor y los ciclos.
  const loopSpecs: { kind: 'review' | 'cycle'; from: number; to: number; label: string | null }[] =
    [];
  const firstIndex = new Map<string, number>();
  steps.forEach((step, index) => {
    if (!firstIndex.has(step.key)) firstIndex.set(step.key, index);
  });
  steps.forEach((step, index) => {
    if (step.type !== 'review') return;
    const author = firstIndex.get(step.config.reviews);
    if (author === undefined || author === index) return;
    const rounds = step.config.maxRounds;
    loopSpecs.push({
      kind: 'review',
      from: index,
      to: author,
      label:
        typeof rounds === 'number' && Number.isFinite(rounds)
          ? `observaciones · máx. ${rounds} ${rounds === 1 ? 'vuelta' : 'vueltas'}`
          : 'observaciones',
    });
  });
  for (const edge of back)
    loopSpecs.push({ kind: 'cycle', from: edge.from, to: edge.to, label: 'ciclo' });
  for (const index of selfLoops)
    loopSpecs.push({ kind: 'cycle', from: index, to: index, label: 'ciclo' });

  const loops = routeLoops(loopSpecs, stepItems, layers, top);

  // Encuadre: todo a partir de `PAD`.
  let minX = Infinity;
  let maxX = -Infinity;
  for (const item of items) {
    minX = Math.min(minX, item.x - item.width / 2);
    maxX = Math.max(maxX, item.x + item.width / 2);
  }
  for (const edge of edges) {
    if (edge.labelAt && edge.label !== null) {
      const half = labelWidth(edge.label) / 2;
      minX = Math.min(minX, edge.labelAt.x - half);
      maxX = Math.max(maxX, edge.labelAt.x + half);
    }
  }
  for (const loop of loops) {
    for (const point of loop.points) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
    }
    if (loop.labelAt && loop.label !== null) {
      const width = labelWidth(loop.label) + LOOP_ICON;
      if (loop.side === 'right') maxX = Math.max(maxX, loop.labelAt.x + width);
      else minX = Math.min(minX, loop.labelAt.x - width);
    }
  }
  const shift = PAD - minX;
  const moved = (point: Point): Point => ({ x: point.x + shift, y: point.y });

  const nodes: GraphNode[] = items
    .filter((item) => item.kind !== 'dummy')
    .map((item) => ({
      id: item.id,
      kind: item.kind as GraphNodeKind,
      index: item.index,
      shape: item.shape,
      layer: item.layer,
      x: item.x - item.width / 2 + shift,
      y: top(item),
      width: item.width,
      height: item.height,
    }))
    .sort((a, b) => a.layer - b.layer || a.x - b.x);

  return {
    width: Math.ceil(maxX - minX + 2 * PAD),
    height: Math.ceil(bottomY),
    nodes,
    edges: edges.map((edge) => ({
      ...edge,
      points: edge.points.map(moved),
      labelAt: edge.labelAt ? moved(edge.labelAt) : null,
    })),
    loops: loops.map((loop) => ({
      ...loop,
      points: loop.points.map(moved),
      labelAt: loop.labelAt ? moved(loop.labelAt) : null,
    })),
  };
}

// ---------- Orden dentro de cada nivel ----------

/** Cuánto corre la salida de un paso a su posición, según el orden entre sus salidas. */
function rankBias(segment: Segment, siblings: Segment[]): number {
  if (!segment.first || siblings.length < 2) return 0;
  const ranks = [...new Set(siblings.map((item) => item.rank))].sort((a, b) => a - b);
  const position = ranks.indexOf(segment.rank);
  return ((position + 1) / (ranks.length + 1) - 0.5) * 0.6;
}

function countCrossings(
  layers: Item[][],
  segments: Segment[],
  downOf: Map<Item, Segment[]>,
): number {
  let total = 0;
  for (let layer = 0; layer + 1 < layers.length; layer++) {
    const between = segments.filter((segment) => segment.upper.layer === layer);
    for (let a = 0; a < between.length; a++) {
      for (let b = a + 1; b < between.length; b++) {
        const left = between[a];
        const right = between[b];
        if (!left || !right) continue;
        const upperA = left.upper.order + rankBias(left, downOf.get(left.upper) ?? []);
        const upperB = right.upper.order + rankBias(right, downOf.get(right.upper) ?? []);
        const lowerA = left.lower.order;
        const lowerB = right.lower.order;
        if ((upperA - upperB) * (lowerA - lowerB) < 0) total += 1;
      }
    }
  }
  return total;
}

function orderLayers(
  layers: Item[][],
  segments: Segment[],
  downOf: Map<Item, Segment[]>,
  upOf: Map<Item, Segment[]>,
): void {
  const renumber = (layer: Item[]) => {
    layer.forEach((item, order) => {
      item.order = order;
    });
  };
  // Primer orden: el de los pasos en la definición, y lo demás detrás de quien lo abre.
  const initialKey = (item: Item): number => {
    if (item.index !== null && item.kind === 'step') return item.index;
    const from = upOf.get(item)?.[0]?.upper;
    return from ? initialKey(from) + 0.5 : 0;
  };
  for (const layer of layers) {
    layer.sort((a, b) => initialKey(a) - initialKey(b));
    renumber(layer);
  }

  const sweep = (direction: 'down' | 'up') => {
    const range =
      direction === 'down'
        ? layers.map((_, index) => index).slice(1)
        : layers
            .map((_, index) => index)
            .reverse()
            .slice(1);
    for (const index of range) {
      const layer = layers[index];
      if (!layer) continue;
      const weight = new Map<Item, number>();
      for (const item of layer) {
        const links = direction === 'down' ? (upOf.get(item) ?? []) : (downOf.get(item) ?? []);
        if (links.length === 0) {
          weight.set(item, item.order);
          continue;
        }
        const sum = links.reduce((total, segment) => {
          if (direction === 'down') {
            return total + segment.upper.order + rankBias(segment, downOf.get(segment.upper) ?? []);
          }
          return total + segment.lower.order - rankBias(segment, downOf.get(item) ?? []);
        }, 0);
        weight.set(item, sum / links.length);
      }
      layer.sort((a, b) => (weight.get(a) ?? 0) - (weight.get(b) ?? 0) || a.order - b.order);
      renumber(layer);
    }
  };

  let best = layers.map((layer) => [...layer]);
  let bestCrossings = countCrossings(layers, segments, downOf);
  for (let round = 0; round < 8 && bestCrossings > 0; round++) {
    sweep(round % 2 === 0 ? 'down' : 'up');
    const crossings = countCrossings(layers, segments, downOf);
    if (crossings < bestCrossings) {
      bestCrossings = crossings;
      best = layers.map((layer) => [...layer]);
    }
  }
  best.forEach((layer, index) => {
    layers[index] = layer;
    renumber(layer);
  });
}

// ---------- Salidas y entradas ----------

/** Reparte las salidas por el borde de abajo y las entradas por el de arriba, en orden. */
function assignPorts(
  items: Item[],
  downOf: Map<Item, Segment[]>,
  upOf: Map<Item, Segment[]>,
): void {
  const spread = (item: Item, count: number, position: number): number => {
    if (count < 2 || item.kind === 'dummy' || item.shape === 'terminal') return 0;
    const span = Math.min(item.width * (item.shape === 'decision' ? 0.7 : 0.6), count * 44);
    return ((position + 1) / (count + 1) - 0.5) * span;
  };
  for (const item of items) {
    const down = [...(downOf.get(item) ?? [])].sort(
      (a, b) => a.lower.order - b.lower.order || a.rank - b.rank,
    );
    down.forEach((segment, position) => {
      segment.exitDx = spread(item, down.length, position);
    });
    const up = [...(upOf.get(item) ?? [])].sort(
      (a, b) => a.upper.order + a.exitDx / 1000 - (b.upper.order + b.exitDx / 1000),
    );
    up.forEach((segment, position) => {
      segment.entryDx = spread(item, up.length, position);
    });
  }
}

/** Punto del borde de abajo (salida) o de arriba (entrada) de una caja, corrido `dx` del centro. */
function boundaryPoint(item: Item, top: number, dx: number, edge: 'top' | 'bottom'): Point {
  const x = item.x + dx;
  if (item.kind === 'dummy') return { x, y: top };
  if (item.shape === 'decision') {
    const half = item.height / 2;
    const rise = half * (1 - Math.min(1, Math.abs(dx) / (item.width / 2)));
    return { x, y: edge === 'top' ? top + half - rise : top + half + rise };
  }
  if (edge === 'top') return { x, y: top };
  if (item.shape === 'document') return { x, y: top + item.height - 6 };
  return { x, y: top + item.height };
}

// ---------- Posición horizontal ----------

/**
 * Regresión isotónica con pesos (pool adjacent violators): las posiciones más cercanas a las
 * deseadas que respetan la separación mínima entre vecinos.
 */
function isotonic(desired: number[], weights: number[], gaps: number[]): number[] {
  // Con `offset` acumulado, la restricción x[i+1] - x[i] >= gap[i] pasa a ser y no decreciente.
  const offsets: number[] = [0];
  for (let index = 1; index < desired.length; index++) {
    offsets.push((offsets[index - 1] ?? 0) + (gaps[index - 1] ?? 0));
  }
  const blocks: { value: number; weight: number; size: number }[] = [];
  desired.forEach((value, index) => {
    blocks.push({ value: value - (offsets[index] ?? 0), weight: weights[index] ?? 1, size: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1];
      const before = blocks[blocks.length - 2];
      if (!last || !before || before.value <= last.value) break;
      const weight = before.weight + last.weight;
      blocks.splice(blocks.length - 2, 2, {
        value: (before.value * before.weight + last.value * last.weight) / weight,
        weight,
        size: before.size + last.size,
      });
    }
  });
  const result: number[] = [];
  for (const block of blocks) {
    for (let index = 0; index < block.size; index++) {
      result.push(block.value + (offsets[result.length] ?? 0));
    }
  }
  return result;
}

function placeHorizontally(
  layers: Item[][],
  downOf: Map<Item, Segment[]>,
  upOf: Map<Item, Segment[]>,
): void {
  const gapBetween = (a: Item, b: Item): number =>
    (a.width + b.width) / 2 + (a.kind === 'dummy' || b.kind === 'dummy' ? DUMMY_GAP : NODE_GAP);

  // Primero, cada nivel apretado y centrado en cero.
  for (const layer of layers) {
    let x = 0;
    layer.forEach((item, index) => {
      const before = layer[index - 1];
      x = before ? x + gapBetween(before, item) : 0;
      item.x = x;
    });
    const middle = ((layer[0]?.x ?? 0) + (layer[layer.length - 1]?.x ?? 0)) / 2;
    for (const item of layer) item.x -= middle;
  }

  const settle = (layer: Item[], direction: 'down' | 'up') => {
    const desired = layer.map((item) => {
      const links = direction === 'down' ? (upOf.get(item) ?? []) : (downOf.get(item) ?? []);
      if (links.length === 0) return item.x;
      const sum = links.reduce(
        (total, segment) =>
          total +
          (direction === 'down'
            ? segment.upper.x + segment.exitDx - segment.entryDx
            : segment.lower.x + segment.entryDx - segment.exitDx),
        0,
      );
      return sum / links.length;
    });
    const weights = layer.map((item) => {
      const links = direction === 'down' ? (upOf.get(item) ?? []) : (downOf.get(item) ?? []);
      if (links.length === 0) return 0.2;
      return item.kind === 'dummy' ? 4 : 1;
    });
    const gaps = layer.slice(1).map((item, index) => {
      const before = layer[index];
      return before ? gapBetween(before, item) : 0;
    });
    const placed = isotonic(desired, weights, gaps);
    layer.forEach((item, index) => {
      item.x = placed[index] ?? item.x;
    });
  };

  for (let round = 0; round < 6; round++) {
    for (let index = 1; index < layers.length; index++) {
      const layer = layers[index];
      if (layer) settle(layer, 'down');
    }
    for (let index = layers.length - 2; index >= 0; index--) {
      const layer = layers[index];
      if (layer) settle(layer, 'up');
    }
  }
  // Una pasada final hacia abajo: lo que se ve primero es lo que sale de arriba.
  for (let index = 1; index < layers.length; index++) {
    const layer = layers[index];
    if (layer) settle(layer, 'down');
  }
}

// ---------- Flechas de retorno ----------

function routeLoops(
  specs: { kind: 'review' | 'cycle'; from: number; to: number; label: string | null }[],
  stepItems: Item[],
  layers: Item[][],
  top: (item: Item) => number,
): GraphLoop[] {
  type Routed = Omit<GraphLoop, 'points' | 'labelAt'> & {
    fromItem: Item;
    toItem: Item;
    lo: number;
    hi: number;
    lane: number;
  };
  const routed: Routed[] = [];
  for (const spec of specs) {
    const fromItem = stepItems[spec.from];
    const toItem = stepItems[spec.to];
    if (!fromItem || !toItem) continue;
    const isLast = (item: Item) => item.order === (layers[item.layer]?.length ?? 0) - 1;
    const side: 'left' | 'right' =
      isLast(fromItem) && isLast(toItem)
        ? 'right'
        : fromItem.order === 0 && toItem.order === 0
          ? 'left'
          : 'right';
    routed.push({
      id: `${stepNodeId(spec.from)}<${stepNodeId(spec.to)}`,
      kind: spec.kind,
      from: stepNodeId(spec.from),
      to: stepNodeId(spec.to),
      fromIndex: spec.from,
      toIndex: spec.to,
      side,
      label: spec.label,
      fromItem,
      toItem,
      lo: Math.min(fromItem.layer, toItem.layer),
      hi: Math.max(fromItem.layer, toItem.layer),
      lane: 0,
    });
  }
  // Carriles: el bucle más corto va más cerca de las cajas.
  const bySpan = [...routed].sort((a, b) => a.hi - a.lo - (b.hi - b.lo));
  const placed: Routed[] = [];
  for (const loop of bySpan) {
    const taken = new Set(
      placed
        .filter((other) => other.side === loop.side && other.lo <= loop.hi && loop.lo <= other.hi)
        .map((other) => other.lane),
    );
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    loop.lane = lane;
    placed.push(loop);
  }

  return routed.map((loop) => {
    let edgeX = loop.side === 'right' ? -Infinity : Infinity;
    for (let layer = loop.lo; layer <= loop.hi; layer++) {
      for (const item of layers[layer] ?? []) {
        edgeX =
          loop.side === 'right'
            ? Math.max(edgeX, item.x + item.width / 2)
            : Math.min(edgeX, item.x - item.width / 2);
      }
    }
    const sign = loop.side === 'right' ? 1 : -1;
    const laneX = edgeX + sign * (LANE_GAP + loop.lane * LANE_STEP);
    const sideX = (item: Item) => {
      // El costado de un paralelogramo está corrido a media altura.
      const inset = item.shape === 'parallelogram' ? 7 : 0;
      return item.x + sign * (item.width / 2 - inset);
    };
    const fromY =
      top(loop.fromItem) + loop.fromItem.height / 2 + (loop.fromIndex === loop.toIndex ? 8 : 0);
    const toY =
      top(loop.toItem) + loop.toItem.height / 2 - (loop.fromIndex === loop.toIndex ? 8 : 0);
    const points: Point[] = [
      { x: sideX(loop.fromItem), y: fromY },
      { x: laneX, y: fromY },
      { x: laneX, y: toY },
      { x: sideX(loop.toItem), y: toY },
    ];
    return {
      id: loop.id,
      kind: loop.kind,
      from: loop.from,
      to: loop.to,
      fromIndex: loop.fromIndex,
      toIndex: loop.toIndex,
      side: loop.side,
      label: loop.label,
      points,
      labelAt: loop.label === null ? null : { x: laneX + sign * 8, y: (fromY + toY) / 2 },
    };
  });
}

// ---------- Curvas ----------

/** Punto de la curva entre dos puntos de una flecha (tangentes verticales en los extremos). */
export function curvePoint(from: Point, to: Point, t: number): Point {
  const dy = to.y - from.y;
  const c1 = { x: from.x, y: from.y + dy / 2 };
  const c2 = { x: to.x, y: to.y - dy / 2 };
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * from.x + b * c1.x + c * c2.x + d * to.x,
    y: a * from.y + b * c1.y + c * c2.y + d * to.y,
  };
}

const num = (value: number): string => String(Math.round(value * 10) / 10);

/** El trazo SVG de una flecha: recto donde baja derecho, curvo donde cambia de columna. */
export function edgePath(points: readonly Point[]): string {
  const [first, ...rest] = points;
  if (!first) return '';
  let path = `M${num(first.x)} ${num(first.y)}`;
  let previous = first;
  for (const point of rest) {
    if (Math.abs(point.x - previous.x) < 0.5) {
      path += `L${num(point.x)} ${num(point.y)}`;
    } else {
      const dy = point.y - previous.y;
      path += `C${num(previous.x)} ${num(previous.y + dy / 2)} ${num(point.x)} ${num(point.y - dy / 2)} ${num(point.x)} ${num(point.y)}`;
    }
    previous = point;
  }
  return path;
}

/** El trazo de una flecha de retorno: ortogonal, con las esquinas redondeadas. */
export function loopPath(points: readonly Point[], radius = 8): string {
  const [first, ...rest] = points;
  if (!first) return '';
  let path = `M${num(first.x)} ${num(first.y)}`;
  for (let index = 0; index < rest.length; index++) {
    const corner = rest[index];
    const before = index === 0 ? first : rest[index - 1];
    const after = rest[index + 1];
    if (!corner || !before) continue;
    if (!after) {
      path += `L${num(corner.x)} ${num(corner.y)}`;
      continue;
    }
    const inLength = Math.hypot(corner.x - before.x, corner.y - before.y);
    const outLength = Math.hypot(after.x - corner.x, after.y - corner.y);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    const enter = {
      x: corner.x - ((corner.x - before.x) / (inLength || 1)) * r,
      y: corner.y - ((corner.y - before.y) / (inLength || 1)) * r,
    };
    const leave = {
      x: corner.x + ((after.x - corner.x) / (outLength || 1)) * r,
      y: corner.y + ((after.y - corner.y) / (outLength || 1)) * r,
    };
    path += `L${num(enter.x)} ${num(enter.y)}Q${num(corner.x)} ${num(corner.y)} ${num(leave.x)} ${num(leave.y)}`;
  }
  return path;
}

/** El contorno SVG de una caja según su forma. */
export function shapePath(node: Pick<GraphNode, 'shape' | 'x' | 'y' | 'width' | 'height'>): string {
  const { x, y, width: w, height: h } = node;
  const right = x + w;
  const bottom = y + h;
  const cy = y + h / 2;
  const cx = x + w / 2;
  switch (node.shape) {
    case 'terminal': {
      const r = h / 2;
      return `M${num(x + r)} ${num(y)}H${num(right - r)}A${num(r)} ${num(r)} 0 0 1 ${num(right - r)} ${num(bottom)}H${num(x + r)}A${num(r)} ${num(r)} 0 0 1 ${num(x + r)} ${num(y)}Z`;
    }
    case 'decision':
      return `M${num(cx)} ${num(y)}L${num(right)} ${num(cy)}L${num(cx)} ${num(bottom)}L${num(x)} ${num(cy)}Z`;
    case 'hexagon':
      return `M${num(x + 18)} ${num(y)}H${num(right - 18)}L${num(right)} ${num(cy)}L${num(right - 18)} ${num(bottom)}H${num(x + 18)}L${num(x)} ${num(cy)}Z`;
    case 'parallelogram':
      return `M${num(x + 14)} ${num(y)}H${num(right)}L${num(right - 14)} ${num(bottom)}H${num(x)}Z`;
    case 'document':
      return `M${num(x + 8)} ${num(y)}H${num(right - 8)}Q${num(right)} ${num(y)} ${num(right)} ${num(y + 8)}V${num(bottom - 8)}C${num(x + w * 0.75)} ${num(bottom - 20)} ${num(x + w * 0.5)} ${num(bottom + 6)} ${num(x)} ${num(bottom - 6)}V${num(y + 8)}Q${num(x)} ${num(y)} ${num(x + 8)} ${num(y)}Z`;
    case 'subprocess':
      return `M${num(x + 4)} ${num(y)}H${num(right - 4)}Q${num(right)} ${num(y)} ${num(right)} ${num(y + 4)}V${num(bottom - 4)}Q${num(right)} ${num(bottom)} ${num(right - 4)} ${num(bottom)}H${num(x + 4)}Q${num(x)} ${num(bottom)} ${num(x)} ${num(bottom - 4)}V${num(y + 4)}Q${num(x)} ${num(y)} ${num(x + 4)} ${num(y)}ZM${num(x + 10)} ${num(y)}V${num(bottom)}M${num(right - 10)} ${num(y)}V${num(bottom)}`;
    default:
      return `M${num(x + 10)} ${num(y)}H${num(right - 10)}Q${num(right)} ${num(y)} ${num(right)} ${num(y + 10)}V${num(bottom - 10)}Q${num(right)} ${num(bottom)} ${num(right - 10)} ${num(bottom)}H${num(x + 10)}Q${num(x)} ${num(bottom)} ${num(x)} ${num(bottom - 10)}V${num(y + 10)}Q${num(x)} ${num(y)} ${num(x + 10)} ${num(y)}Z`;
  }
}

// ---------- Camino recorrido ----------

export interface StepProgress {
  /** `null`: el paso no arrancó. */
  status: string | null;
  /** En una Condición, la salida con la rama tomada. */
  output: Record<string, unknown> | null;
  /** Cuántas vueltas dio. */
  rounds: number;
}

/**
 * Por dónde pasó una ejecución: una flecha está recorrida si su paso de origen terminó bien y el
 * de destino arrancó; en una Condición, además, tiene que ser la rama que tomó (dos ramas
 * pueden ir al mismo paso). La vuelta de una Revisión, si alguno de los dos dio más de una.
 */
export function takenPath(
  layout: FlowGraphLayout,
  progress: readonly StepProgress[],
): { edges: Set<string>; loops: Set<string> } {
  const indexOf = new Map(layout.nodes.map((node) => [node.id, node]));
  const edges = new Set<string>();
  for (const edge of layout.edges) {
    const from = indexOf.get(edge.from);
    const to = indexOf.get(edge.to);
    if (!from || !to) continue;
    if (from.kind === 'start') {
      if (to.index !== null && progress[to.index]?.status != null) edges.add(edge.id);
      continue;
    }
    const source = from.index === null ? undefined : progress[from.index];
    if (source?.status !== 'succeeded') continue;
    if (to.kind === 'end') {
      edges.add(edge.id);
      continue;
    }
    if (to.index === null || progress[to.index]?.status == null) continue;
    const branch = source.output?.branch;
    const isCondition = edge.sources.some(
      (item) => item.kind === 'branch' || item.kind === 'otherwise',
    );
    if (
      isCondition &&
      (typeof branch === 'number' || branch === 'otherwise') &&
      !edge.sources.some((item) =>
        branch === 'otherwise'
          ? item.kind === 'otherwise'
          : item.kind === 'branch' && item.branch === branch,
      )
    ) {
      continue;
    }
    edges.add(edge.id);
  }
  const loops = new Set<string>();
  for (const loop of layout.loops) {
    if (loop.kind !== 'review') continue;
    if ((progress[loop.fromIndex]?.rounds ?? 0) > 1 || (progress[loop.toIndex]?.rounds ?? 0) > 1) {
      loops.add(loop.id);
    }
  }
  return { edges, loops };
}
