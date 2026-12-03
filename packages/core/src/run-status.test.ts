import { describe, expect, it } from 'vitest';
import {
  ACTIVE_RUN_STATUSES,
  InvalidRunTransitionError,
  RUN_STATUSES,
  RUN_TRANSITIONS,
  TERMINAL_RUN_STATUSES,
  assertRunTransition,
  canTransitionRun,
  isActiveRunStatus,
  isTerminalRunStatus,
  type RunStatus,
} from './run-status.js';

describe('estados de ejecución', () => {
  it('todo estado es activo o final, nunca ambos', () => {
    for (const status of RUN_STATUSES) {
      expect(isActiveRunStatus(status)).toBe(!isTerminalRunStatus(status));
    }
    expect([...ACTIVE_RUN_STATUSES, ...TERMINAL_RUN_STATUSES].sort()).toEqual(
      [...RUN_STATUSES].sort(),
    );
  });

  it('de un estado final no se sale', () => {
    for (const from of TERMINAL_RUN_STATUSES) {
      for (const to of RUN_STATUSES) {
        expect(canTransitionRun(from, to)).toBe(false);
      }
    }
  });

  it('todo estado activo tiene salida y ningún estado va a sí mismo', () => {
    for (const from of ACTIVE_RUN_STATUSES) {
      expect(RUN_TRANSITIONS[from].length).toBeGreaterThan(0);
    }
    for (const status of RUN_STATUSES) {
      expect(canTransitionRun(status, status)).toBe(false);
    }
  });

  it('desde la cola se llega a todos los estados finales', () => {
    const reached = new Set<RunStatus>(['queued']);
    const pending: RunStatus[] = ['queued'];
    for (let from = pending.pop(); from !== undefined; from = pending.pop()) {
      for (const to of RUN_TRANSITIONS[from]) {
        if (!reached.has(to)) {
          reached.add(to);
          pending.push(to);
        }
      }
    }
    expect([...reached].sort()).toEqual([...RUN_STATUSES].sort());
  });

  it.each<[RunStatus, RunStatus]>([
    ['queued', 'preparing'],
    ['queued', 'cancelled'],
    ['preparing', 'running'],
    ['preparing', 'failed'],
    ['running', 'succeeded'],
    ['running', 'failed'],
    ['running', 'timed_out'],
    ['running', 'cancelling'],
    ['cancelling', 'cancelled'],
    ['preparing', 'queued'],
    ['running', 'queued'],
  ])('permite %s → %s', (from, to) => {
    expect(canTransitionRun(from, to)).toBe(true);
    expect(() => {
      assertRunTransition(from, to);
    }).not.toThrow();
  });

  it.each<[RunStatus, RunStatus]>([
    ['queued', 'running'],
    ['queued', 'succeeded'],
    ['preparing', 'succeeded'],
    ['running', 'cancelled'],
    ['cancelling', 'running'],
    ['cancelling', 'succeeded'],
    ['cancelling', 'queued'],
    ['succeeded', 'queued'],
    ['failed', 'running'],
  ])('rechaza %s → %s', (from, to) => {
    expect(canTransitionRun(from, to)).toBe(false);
    expect(() => {
      assertRunTransition(from, to);
    }).toThrow(InvalidRunTransitionError);
  });
});
