import type { EngineUsageListResponse } from '@code-mill/core';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { staleReason } from '../lib/engine-usage.js';
import { EngineUsageView, UsageSourceNotice } from './EngineUsagePage.js';

const now = Date.parse('2026-12-14T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000);

const data: EngineUsageListResponse = {
  accounts: [
    {
      profile: null,
      engine: 'claude',
      windows: [
        {
          window: 'five_hour',
          status: 'allowed_warning',
          utilization: 0.91,
          resetsAt: new Date(now + 3_600_000),
          observedAt: minutesAgo(5),
        },
        {
          window: 'seven_day',
          status: 'allowed',
          utilization: 0.2,
          resetsAt: new Date(now - 60_000), // ya se reinició
          observedAt: minutesAgo(30),
        },
      ],
    },
    { profile: 'banco', engine: 'codex', windows: [] },
    {
      profile: 'banco',
      engine: 'claude',
      windows: [
        {
          window: 'five_hour',
          status: 'allowed',
          utilization: null,
          resetsAt: null,
          observedAt: minutesAgo(60 * 20),
        },
      ],
    },
  ],
};

describe('Cuentas de IA', () => {
  it('el letrero explica de dónde sale el dato y que no se consulta la cuenta', () => {
    const html = renderToString(<UsageSourceNotice />);
    expect(html).toContain('Cómo se obtiene este dato');
    expect(html).toContain('durante las ejecuciones reales');
    expect(html).toContain('no consulta tu cuenta ni lee tus credenciales');
    expect(html).toContain('Codex solo avisa cuando rechaza');
    expect(html).not.toContain('<button'); // no se puede cerrar
  });

  it('muestra porcentaje, estado con texto, cuentas sin datos y datos viejos', () => {
    const html = renderToString(<EngineUsageView data={data} now={now} />);
    expect(html).toContain('Login global de sbx');
    expect(html).toContain('Perfil «banco»');
    expect(html).toContain('91% usado');
    expect(html).toContain('Cerca del límite');
    expect(html).toContain('Sesión de 5 horas');
    expect(html).toContain('Sin datos todavía');
    expect(html).toContain('ya se reinició');
    expect(html).toContain('Dato viejo');
    expect(html).toContain('Sin porcentaje');
  });

  it('un dato es viejo si la ventana se reinició o pasaron más de 6 horas', () => {
    const windowAt = (account: number, index: number) => {
      const found = data.accounts[account]?.windows[index];
      if (!found) throw new Error('la ventana de prueba no existe');
      return found;
    };
    expect(staleReason(windowAt(0, 0), now)).toBeNull();
    expect(staleReason(windowAt(0, 1), now)).toBe('reset');
    expect(staleReason(windowAt(2, 0), now)).toBe('old');
  });
});
