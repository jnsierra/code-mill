import type { FakeExecScript } from '@code-mill/sandbox';

/**
 * Motor de mentira para el driver `fake`: escribe, con el formato real de cada motor, unos
 * pasos y una respuesta. Así el resto del camino (adaptador, eventos, cierre) es el de verdad.
 */
export function fakeEngineScript(seconds: number): FakeExecScript {
  return async ({ argv, stdout, sleep }) => {
    const steps = Math.max(1, Math.round(seconds * 2));
    const codex = argv[0] === 'codex';
    const say = (text: string) => {
      const event = codex
        ? { type: 'item.completed', item: { id: 'item', type: 'agent_message', text } }
        : { type: 'assistant', message: { content: [{ type: 'text', text }] } };
      stdout(`${JSON.stringify(event)}\n`);
    };

    say('Sandbox simulado: no se ejecuta ningún motor.');
    for (let step = 1; step <= steps; step += 1) {
      await sleep(500);
      say(`Paso ${step} de ${steps}`);
    }
    const end = codex
      ? { type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0 } }
      : {
          type: 'result',
          subtype: 'success',
          is_error: false,
          num_turns: steps,
          result: 'Respuesta simulada.',
          total_cost_usd: 0,
          usage: {},
        };
    stdout(`${JSON.stringify(end)}\n`);
    return 0;
  };
}
