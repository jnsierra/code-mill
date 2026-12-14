import { describe, expect, it } from 'vitest';
import { buildAgentOfAnotherProjectText } from './slack.js';
import {
  FLOW_PROGRESS_ACTIVITY_CHARS,
  buildFlowProgressText,
  estimateFlowPercent,
  isSlackStatusText,
  parseQuickReplies,
  buildSlackManifest,
  buildThreadInstruction,
  isSlackCancelText,
  slackRequestText,
} from './slack.js';

describe('texto de Slack', () => {
  it('quita la mención al agente y deshace el escapado de Slack', () => {
    expect(slackRequestText('<@U0BOT> ¿qué hace   este repo?', 'U0BOT')).toBe(
      '¿qué hace este repo?',
    );
    expect(slackRequestText('compara a &lt; b &amp;&amp; c &gt; d', 'U0BOT')).toBe(
      'compara a < b && c > d',
    );
    // La mención a otra persona se conserva: es parte del pedido.
    expect(slackRequestText('<@U0BOT> avisa a <@U0OTRA>', 'U0BOT')).toBe('avisa a <@U0OTRA>');
    expect(slackRequestText('<@U0BOT>', 'U0BOT')).toBe('');
  });

  it.each(['cancelar', 'Cancelar.', ' CANCELA ', 'stop', 'detener', '¡cancelar!'])(
    '"%s" cancela',
    (text) => {
      expect(isSlackCancelText(text)).toBe(true);
    },
  );

  it.each(['cancelar la suscripción del cliente', 'no canceles', '', 'cancelado'])(
    '"%s" no cancela',
    (text) => {
      expect(isSlackCancelText(text)).toBe(false);
    },
  );
});

describe('buildThreadInstruction', () => {
  it('sin mensajes previos es solo el pedido', () => {
    expect(buildThreadInstruction([], 'hola', 'U0BOT')).toBe('hola');
  });

  it('arma la conversación previa y deja fuera los avisos de estado', () => {
    const instruction = buildThreadInstruction(
      [
        { ts: '1.0', user: 'U1', fromAgent: false, text: '<@U0BOT> ¿qué hace este repo?' },
        { ts: '1.1', fromAgent: true, text: '⚙️ Recibido. Puedes seguirla en http://panel/x' },
        {
          ts: '1.2',
          fromAgent: true,
          text: 'Es un repo de ejemplo.\n\n⚙️ terminada · 12 s · http://panel/x',
        },
      ],
      '¿y cuántos commits tiene?',
      'U0BOT',
    );
    expect(instruction).toBe(
      [
        'Conversación previa en este hilo de Slack, del mensaje más antiguo al más reciente:',
        '',
        '[usuario U1]\n¿qué hace este repo?',
        '',
        '[agente]\nEs un repo de ejemplo.',
        '',
        'Mensaje nuevo, que es lo que debes atender ahora:',
        '',
        '¿y cuántos commits tiene?',
      ].join('\n'),
    );
  });

  it('se queda con los 20 mensajes más recientes y recorta los muy largos', () => {
    const previous = Array.from({ length: 30 }, (_, index) => ({
      ts: `1.${index}`,
      user: 'U1',
      fromAgent: false,
      text: index === 29 ? 'x'.repeat(5000) : `mensaje ${index}`,
    }));
    const instruction = buildThreadInstruction(previous, 'sigue', 'U0BOT');
    expect(instruction).not.toContain('mensaje 9\n');
    expect(instruction).toContain('mensaje 10');
    expect(instruction).toContain(`${'x'.repeat(3000)}…`);
    expect(instruction).not.toContain('x'.repeat(3001));
  });
});

describe('buildSlackManifest', () => {
  it('pide Socket Mode, los permisos y los eventos que usa code-mill', () => {
    const manifest = buildSlackManifest('agente-fabric') as {
      display_information: { name: string };
      features: { bot_user: { display_name: string } };
      oauth_config: { scopes: { bot: string[] } };
      settings: {
        socket_mode_enabled: boolean;
        interactivity: { is_enabled: boolean };
        event_subscriptions: { bot_events: string[] };
      };
    };
    expect(manifest.display_information.name).toBe('agente-fabric');
    expect(manifest.features.bot_user.display_name).toBe('agente-fabric');
    expect(manifest.settings.socket_mode_enabled).toBe(true);
    // Los botones de una pregunta necesitan la interactividad; con Socket Mode, sin URL.
    expect(manifest.settings.interactivity).toEqual({ is_enabled: true });
    expect(manifest.oauth_config.scopes.bot).toEqual(
      expect.arrayContaining([
        'app_mentions:read',
        'chat:write',
        'files:write',
        'reactions:write',
        'users:read',
      ]),
    );
    expect(manifest.settings.event_subscriptions.bot_events).toEqual([
      'app_mention',
      'message.channels',
      'message.groups',
    ]);
  });
});

describe('buildFlowProgressText', () => {
  const base = { seconds: 754, finishedSteps: 3, costUsd: 0.4267 };

  it('dice el tiempo, los pasos terminados, el costo y cada paso en marcha', () => {
    expect(
      buildFlowProgressText({
        ...base,
        steps: [
          { name: 'Validar insumos', iteration: 1, seconds: 250, activity: { kind: 'none' } },
          { name: 'orq-web', iteration: 2, seconds: 3700, activity: { kind: 'preparing' } },
        ],
      }),
    ).toBe(
      [
        '⚙️ Avance · 12 min · 3 pasos terminados · US$ 0.43',
        '• Validar insumos · 4 min · trabajando',
        '• orq-web (vuelta 2) · 1 h 1 min · preparando el sandbox',
      ].join('\n'),
    );
  });

  it('lo que dijo el agente va en una línea, recortado y sin poder mencionar a nadie', () => {
    const text = buildFlowProgressText({
      seconds: 30,
      finishedSteps: 1,
      costUsd: null,
      steps: [
        {
          name: 'paso <!here>',
          iteration: 1,
          seconds: 5,
          activity: { kind: 'message', text: `hola\n<@U1> ${'x'.repeat(400)}` },
        },
        { name: 'b', iteration: 1, seconds: 5, activity: { kind: 'tool', name: 'mcp__a__b<@U1>' } },
        { name: 'c', iteration: 1, seconds: 5, activity: { kind: 'message', text: '  \n ' } },
      ],
    });
    const lines = text.split('\n');
    expect(lines[0]).toBe('⚙️ Avance · 30 s · 1 paso terminado');
    expect(lines[1]).toMatch(/^• paso &lt;!here&gt; · 5 s · «hola &lt;@U1&gt; x+…»$/);
    expect(lines[1]?.length).toBeLessThan(FLOW_PROGRESS_ACTIVITY_CHARS + 60);
    expect(lines[2]).toBe('• b · 5 s · usando mcp__a__bU1');
    expect(lines[3]).toBe('• c · 5 s · trabajando');
  });
});

describe('avance aproximado e inconvenientes', () => {
  it('da porcentaje e inconvenientes y nunca un enlace', () => {
    const text = buildFlowProgressText({
      seconds: 60,
      finishedSteps: 2,
      costUsd: null,
      steps: [],
      percent: 40,
      incidents: ['orq: la revisión lo devolvió, va en la vuelta 2.'],
    });
    expect(text).toBe(
      '⚙️ Avance · 1 min · 2 pasos terminados · ~40 % (aprox.)\n⚠️ orq: la revisión lo devolvió, va en la vuelta 2.',
    );
    expect(text).not.toContain('http');
  });

  it('estima el avance sin contar las ramas que no se tomaron', () => {
    const steps = [
      { key: 'a', type: 'agent', next: ['c'] },
      { key: 'c', type: 'condition', branches: [{ next: ['b'] }, { next: ['w'] }] },
      { key: 'b', type: 'agent', next: ['e'] },
      { key: 'w', type: 'agent', next: ['e'] },
      { key: 'e', type: 'delivery', next: [] },
    ];
    const rows = [
      { key: 'a', status: 'succeeded' },
      { key: 'c', status: 'succeeded' },
      { key: 'b', status: 'running' },
    ];
    expect(estimateFlowPercent(steps, rows)).toBe(50);
  });

  it('reconoce la pregunta de estado y nada más', () => {
    expect(isSlackStatusText('¿Cómo va?')).toBe(true);
    expect(isSlackStatusText(' Estado ')).toBe(true);
    expect(isSlackStatusText('cómo va el login de la app')).toBe(false);
  });
});

describe('buildAgentOfAnotherProjectText', () => {
  it('es un texto fijo: no recibe nada del mensaje ni nombra ningún proyecto', () => {
    expect(buildAgentOfAnotherProjectText).toHaveLength(0);
    const text = buildAgentOfAnotherProjectText();
    expect(text).toContain('Este canal es de un proyecto distinto del mío');
    expect(text).not.toMatch(/[<>@]/);
  });
});

describe('parseQuickReplies', () => {
  it('saca la línea del texto y deja solo frases cortas y sencillas', () => {
    expect(
      parseQuickReplies('Listo.\n\nRespuestas rápidas: publicar | Ok | `x; rm -rf /` | publicar'),
    ).toEqual({ text: 'Listo.', replies: ['publicar', 'Ok'] });
  });
  it('sin la línea no toca el texto', () => {
    expect(parseQuickReplies('hola')).toEqual({ text: 'hola', replies: [] });
  });
});
