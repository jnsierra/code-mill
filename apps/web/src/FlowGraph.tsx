import { FLOW_STEP_TYPE_LABELS, type Engine, type FlowStepType } from '@code-mill/core';
import { useId, type CSSProperties, type ReactNode } from 'react';
import { ENGINE_LABELS, EngineMark } from './EngineLogo.js';
import { Icon, type IconName } from './icons.js';
import type { DraftStep, FlowDraft } from './lib/flow-draft.js';
import {
  edgePath,
  loopPath,
  shapePath,
  type FlowGraphLayout,
  type GraphNode,
} from './lib/flow-graph.js';
import type { StatusTone } from './lib/runs.js';

/*
 * El gráfico de un flujo, de solo lectura: formas y flechas en SVG (colores por clase, con las
 * variables de `tokens.css`) y, encima, el contenido de cada caja en HTML, para que el estado
 * sea el mismo `StepStatusBadge` de la tabla y cada caja un botón o un enlace de verdad. La
 * disposición la calcula `layoutFlowGraph` (`lib/flow-graph.ts`); quien lo usa la memoriza
 * sobre la definición, no sobre lo que cambia con el sondeo.
 */

export const STEP_TYPE_ICONS: Record<FlowStepType, IconName> = {
  agent: 'agentes',
  condition: 'condicion',
  question: 'pregunta',
  review: 'revision',
  recording: 'grabacion',
  delivery: 'entrega',
};

/** Cómo va un paso en una ejecución: el tono de su caja, su estado y una nota (las vueltas). */
export interface FlowGraphNodeState {
  /** `idle`: el paso no arrancó. */
  tone: StatusTone | 'idle';
  badge: ReactNode;
  note: string | null;
}

export interface FlowGraphProps {
  draft: FlowDraft;
  layout: FlowGraphLayout;
  /** Nombre del gráfico para lectores de pantalla. */
  label: string;
  /** El motor del agente de un paso, si se conoce. */
  engineOf: (index: number) => Engine | null;
  /** En el diseñador: el paso abierto y qué hacer al pulsar una caja. */
  selected?: number;
  onSelect?: (index: number) => void;
  /** En una ejecución: a dónde lleva cada caja. */
  hrefOf?: (index: number) => string;
  problemCounts?: readonly number[];
  stateOf?: (index: number) => FlowGraphNodeState;
  /** El camino recorrido: ids de flechas y de vueltas. */
  taken?: { edges: ReadonlySet<string>; loops: ReadonlySet<string> };
  /** La ejecución terminó: lo que no se recorrió se atenúa. */
  finished?: boolean;
}

/** Una línea bajo la clave, según el tipo de paso. */
function StepDetail({ step, engine }: { step: DraftStep; engine: Engine | null }) {
  switch (step.type) {
    case 'agent':
    case 'review':
      return (
        <>
          {engine !== null && <EngineMark engine={engine} />}
          <span className="mono">
            {step.config.agent === '' ? '(sin agente)' : step.config.agent}
          </span>
        </>
      );
    case 'condition':
      return (
        <span className="mono">
          {step.config.step}.{step.config.field}
        </span>
      );
    case 'question':
      return <span>{`${step.config.options.length} opciones`}</span>;
    case 'recording':
      return <span>{step.config.source === 'branch' ? 'del branch' : 'del branch base'}</span>;
    case 'delivery':
      return (
        <span>
          {step.config.kind === 'text'
            ? 'texto'
            : step.config.kind === 'branch'
              ? 'branch'
              : `archivos de ${step.config.step}`}
        </span>
      );
  }
}

/** La línea de `StepDetail` en texto, para el título de la caja. */
function stepDetailText(step: DraftStep, engine: Engine | null): string {
  switch (step.type) {
    case 'agent':
    case 'review': {
      const parts = [step.config.agent === '' ? '(sin agente)' : step.config.agent];
      if (engine !== null) parts.unshift(ENGINE_LABELS[engine]);
      if (step.type === 'agent' && step.config.repoAccess === 'write') parts.push('escribe');
      return parts.join(' · ');
    }
    case 'condition':
      return `${step.config.step}.${step.config.field}`;
    case 'question':
      return `${String(step.config.options.length)} opciones`;
    case 'recording':
      return step.config.source === 'branch' ? 'del branch' : 'del branch base';
    case 'delivery':
      return step.config.kind === 'text'
        ? 'texto'
        : step.config.kind === 'branch'
          ? 'branch'
          : `archivos de ${step.config.step}`;
  }
}

/**
 * Todo lo que dice una caja, para leerlo entero al pasar el ratón aunque en la caja se corte:
 * tipo y clave, el nombre del paso, el motor y el agente (o el detalle de su tipo) y la nota de
 * la ejecución.
 */
export function stepNodeTitle(
  step: DraftStep,
  engine: Engine | null,
  note: string | null = null,
): string {
  const lines = [
    `${FLOW_STEP_TYPE_LABELS[step.type]} · ${step.key === '' ? '(sin clave)' : step.key}`,
  ];
  if (step.name !== undefined && step.name !== '') lines.push(step.name);
  lines.push(stepDetailText(step, engine));
  if (note !== null) lines.push(note);
  return lines.join('\n');
}

function box(node: GraphNode): CSSProperties {
  return { left: node.x, top: node.y, width: node.width, height: node.height };
}

export function FlowGraph(props: FlowGraphProps) {
  const { draft, layout, taken, finished = false } = props;
  const marker = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const arrow = `flecha-${marker}`;
  const arrowTaken = `flecha-recorrida-${marker}`;
  const running = props.stateOf !== undefined;

  const edgeClass = (id: string, isTaken: boolean): string =>
    isTaken ? 'taken' : running && finished ? 'idle' : '';

  return (
    <div className="flow-graph" role="group" aria-label={props.label}>
      <div className="flow-graph-canvas" style={{ width: layout.width, height: layout.height }}>
        <svg
          className="flow-graph-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          aria-hidden="true"
        >
          <defs>
            <marker
              id={arrow}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path className="flow-arrow" d="M0 0L10 5L0 10z" />
            </marker>
            <marker
              id={arrowTaken}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path className="flow-arrow taken" d="M0 0L10 5L0 10z" />
            </marker>
          </defs>
          {layout.edges.map((edge) => {
            const isTaken = taken?.edges.has(edge.id) ?? false;
            return (
              <path
                key={edge.id}
                className={`flow-edge ${edgeClass(edge.id, isTaken)}`}
                d={edgePath(edge.points)}
                markerEnd={`url(#${isTaken ? arrowTaken : arrow})`}
              />
            );
          })}
          {layout.loops.map((loop) => {
            const isTaken = taken?.loops.has(loop.id) ?? false;
            return (
              <path
                key={loop.id}
                className={`flow-loop ${loop.kind} ${edgeClass(loop.id, isTaken)}`}
                d={loopPath(loop.points)}
                markerEnd={`url(#${isTaken ? arrowTaken : arrow})`}
              />
            );
          })}
          {layout.nodes.map((node) => {
            const classes = ['flow-shape', `shape-${node.shape}`];
            if (node.kind !== 'step') classes.push(node.kind);
            if (node.kind === 'step' && node.index !== null) {
              const tone = props.stateOf?.(node.index).tone;
              if (tone !== undefined) classes.push(`tone-${tone}`);
              if ((props.problemCounts?.[node.index] ?? 0) > 0) classes.push('has-problems');
              if (props.selected === node.index) classes.push('selected');
            }
            return <path key={node.id} className={classes.join(' ')} d={shapePath(node)} />;
          })}
        </svg>

        {layout.edges.map((edge) =>
          edge.label === null || edge.labelAt === null ? null : (
            <span
              key={edge.id}
              className={`flow-edge-label ${edgeClass(edge.id, taken?.edges.has(edge.id) ?? false)}`}
              style={{ left: edge.labelAt.x, top: edge.labelAt.y }}
            >
              {edge.label}
            </span>
          ),
        )}
        {layout.loops.map((loop) =>
          loop.label === null || loop.labelAt === null ? null : (
            <span
              key={loop.id}
              className={`flow-loop-label ${loop.side} ${edgeClass(loop.id, taken?.loops.has(loop.id) ?? false)}`}
              style={{ left: loop.labelAt.x, top: loop.labelAt.y }}
            >
              <Icon name="vuelta" size={12} />
              {loop.label}
            </span>
          ),
        )}

        {layout.nodes.map((node) => {
          if (node.kind !== 'step' || node.index === null) {
            return (
              <span key={node.id} className={`flow-terminal ${node.kind}`} style={box(node)}>
                <Icon name={node.kind === 'start' ? 'inicio' : 'fin'} size={12} />
                {node.kind === 'start' ? 'Inicio' : 'Fin'}
              </span>
            );
          }
          const index = node.index;
          const step = draft.steps[index];
          if (!step) return null;
          const state = props.stateOf?.(index);
          const problems = props.problemCounts?.[index] ?? 0;
          const engine = props.engineOf(index);
          const content = (
            <>
              <span className="flow-node-head">
                <Icon name={STEP_TYPE_ICONS[step.type]} size={14} />
                <span>{FLOW_STEP_TYPE_LABELS[step.type]}</span>
                {index === 0 && <span className="muted">· arranca</span>}
                {/* Aquí y no junto al agente, para que su nombre tenga toda la línea de abajo. */}
                {step.type === 'agent' && step.config.repoAccess === 'write' && (
                  <span className="muted">· escribe</span>
                )}
                {problems > 0 && (
                  <span className="badge bad" aria-label={`${problems} problemas`}>
                    {problems}
                  </span>
                )}
              </span>
              <span className="flow-node-key mono">
                {step.key === '' ? '(sin clave)' : step.key}
              </span>
              <span className="flow-node-detail">
                <StepDetail step={step} engine={engine} />
              </span>
              {state && (
                <span className="flow-node-state">
                  {state.badge}
                  {state.note !== null && <span className="muted">{state.note}</span>}
                </span>
              )}
            </>
          );
          const classes = [
            'flow-node',
            `shape-${node.shape}`,
            state?.tone === 'idle' && finished ? 'dim' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const title = stepNodeTitle(step, engine, state?.note ?? null);
          if (props.onSelect) {
            const onSelect = props.onSelect;
            return (
              <button
                key={node.id}
                type="button"
                className={classes}
                style={box(node)}
                title={title}
                aria-current={props.selected === index ? 'step' : undefined}
                onClick={() => {
                  onSelect(index);
                }}
              >
                {content}
              </button>
            );
          }
          if (props.hrefOf) {
            return (
              <a
                key={node.id}
                className={classes}
                style={box(node)}
                title={title}
                href={props.hrefOf(index)}
              >
                {content}
              </a>
            );
          }
          return (
            <div key={node.id} className={classes} style={box(node)} title={title}>
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
