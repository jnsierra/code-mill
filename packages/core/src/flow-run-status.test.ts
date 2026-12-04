import { describe, expect, it } from 'vitest';
import {
  ACTIVE_FLOW_RUN_STATUSES,
  FLOW_RUN_STATUSES,
  FLOW_RUN_TRANSITIONS,
  InvalidFlowRunTransitionError,
  TERMINAL_FLOW_RUN_STATUSES,
  assertFlowRunTransition,
  canTransitionFlowRun,
  isTerminalFlowRunStatus,
  type FlowRunStatus,
} from './flow-run-status.js';

describe('estados de una ejecución de flujo', () => {
  it('todo estado es activo o final, nunca ambos', () => {
    expect([...ACTIVE_FLOW_RUN_STATUSES, ...TERMINAL_FLOW_RUN_STATUSES].sort()).toEqual(
      [...FLOW_RUN_STATUSES].sort(),
    );
    for (const status of TERMINAL_FLOW_RUN_STATUSES) {
      expect(isTerminalFlowRunStatus(status)).toBe(true);
    }
    for (const status of ACTIVE_FLOW_RUN_STATUSES) {
      expect(isTerminalFlowRunStatus(status)).toBe(false);
    }
  });

  it('de un estado final no se sale, y ninguno va a sí mismo', () => {
    for (const from of TERMINAL_FLOW_RUN_STATUSES) {
      for (const to of FLOW_RUN_STATUSES) expect(canTransitionFlowRun(from, to)).toBe(false);
    }
    for (const status of FLOW_RUN_STATUSES) {
      expect(canTransitionFlowRun(status, status)).toBe(false);
    }
  });

  it('las transiciones son las de la tabla del diseño', () => {
    const allowed: [FlowRunStatus, FlowRunStatus[]][] = [
      [
        'running',
        ['waiting_answer', 'waiting_emulator', 'cancelling', 'succeeded', 'failed', 'timed_out'],
      ],
      ['waiting_answer', ['running', 'cancelling', 'timed_out']],
      ['waiting_emulator', ['running', 'cancelling', 'timed_out']],
      ['cancelling', ['cancelled', 'failed']],
    ];
    for (const [from, targets] of allowed) {
      expect([...FLOW_RUN_TRANSITIONS[from]].sort()).toEqual([...targets].sort());
    }
  });

  it('un flujo en marcha no se cancela de golpe: pasa por cancelling', () => {
    expect(canTransitionFlowRun('running', 'cancelled')).toBe(false);
    expect(() => {
      assertFlowRunTransition('running', 'cancelled');
    }).toThrow(InvalidFlowRunTransitionError);
    expect(() => {
      assertFlowRunTransition('running', 'cancelling');
      assertFlowRunTransition('cancelling', 'cancelled');
    }).not.toThrow();
  });

  it('una espera no termina bien sin volver a correr', () => {
    expect(canTransitionFlowRun('waiting_answer', 'succeeded')).toBe(false);
    expect(canTransitionFlowRun('waiting_emulator', 'failed')).toBe(false);
  });
});
