import type { FlowRunStatus, FlowRunStepView, FlowStepStatus, RunStatus } from '@code-mill/core';
import { Icon, type IconName } from './icons.js';
import {
  FLOW_RUN_STATUS_LABELS,
  FLOW_RUN_STATUS_TONES,
  FLOW_STEP_STATUS_LABELS,
  FLOW_STEP_STATUS_TONES,
  idleStepLabel,
  shownStepStatus,
} from './lib/flow-runs.js';
import { RUN_STATUS_LABELS, RUN_STATUS_TONES, type StatusTone } from './lib/runs.js';

const TONE_ICONS: Record<StatusTone, IconName> = {
  queued: 'clock',
  preparing: 'box',
  running: 'mill',
  done: 'check-circle',
  failed: 'x-circle',
  cancelled: 'slash-circle',
  timeout: 'hourglass',
};

/** Píldora con color, icono y texto: ningún estado depende solo del color. */
export function Pill(props: {
  tone: StatusTone;
  icon?: IconName;
  spin?: boolean;
  large?: boolean;
  children: React.ReactNode;
}) {
  const { tone, icon = TONE_ICONS[tone], spin = false, large = false, children } = props;
  return (
    <span className={`pill st-${tone}${large ? ' large' : ''}`}>
      <Icon name={icon} size={large ? 16 : 13} strokeWidth={2.3} spin={spin} />
      {children}
    </span>
  );
}

/** Estado de una ejecución. Las aspas giran mientras está en curso. */
export function StatusBadge({ status, large = false }: { status: RunStatus; large?: boolean }) {
  const tone = RUN_STATUS_TONES[status];
  return (
    <Pill tone={tone} spin={status === 'running'} large={large}>
      {RUN_STATUS_LABELS[status]}
    </Pill>
  );
}

/** Estado de una ejecución de flujo. */
export function FlowStatusBadge(props: { status: FlowRunStatus; large?: boolean }) {
  const { status, large = false } = props;
  return (
    <Pill tone={FLOW_RUN_STATUS_TONES[status]} spin={status === 'running'} large={large}>
      {FLOW_RUN_STATUS_LABELS[status]}
    </Pill>
  );
}

/** Estado de un paso dentro de una ejecución de flujo. */
export function StepStatusBadge({ status }: { status: FlowStepStatus }) {
  return (
    <Pill tone={FLOW_STEP_STATUS_TONES[status]} spin={status === 'running'}>
      {FLOW_STEP_STATUS_LABELS[status]}
    </Pill>
  );
}

/**
 * Cómo va un paso de una ejecución de flujo: su estado o, si no arrancó, si todavía puede
 * tocarle. Lo usan la tabla de pasos y el gráfico, para que digan lo mismo.
 */
export function FlowStepState(props: {
  step: Pick<FlowRunStepView, 'status' | 'reviewQuestion'>;
  flowFinished: boolean;
}) {
  const status = shownStepStatus(props.step);
  if (status !== null) return <StepStatusBadge status={status} />;
  if (props.flowFinished) return <span className="muted">{idleStepLabel(true)}</span>;
  return <Pill tone="queued">{idleStepLabel(false)}</Pill>;
}
