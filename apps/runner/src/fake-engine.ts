import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SANDBOX_OUTPUT_DIR,
  SANDBOX_OUTPUT_FILE,
  exampleFlowOutput,
  flowOutputSchema,
} from '@code-mill/core';
import type { FakeExecScript } from '@code-mill/sandbox';

/**
 * Esquema de la salida estructurada que pide un prompt, o `null` si no pide ninguna. Lo busca
 * en la nota que agrega `buildRunPrompt`: el primer objeto JSON del prompt que sea un esquema.
 */
export function outputSchemaInPrompt(prompt: string) {
  for (
    let start = prompt.indexOf('\n{\n');
    start >= 0;
    start = prompt.indexOf('\n{\n', start + 1)
  ) {
    const end = prompt.indexOf('\n}\n', start);
    if (end < 0) return null;
    try {
      const parsed = flowOutputSchema.safeParse(JSON.parse(prompt.slice(start, end + 2)));
      if (parsed.success) return parsed.data;
    } catch {
      // No era JSON: se sigue buscando.
    }
  }
  return null;
}

/**
 * Motor de mentira para el driver `fake`: escribe, con el formato real de cada motor, unos
 * pasos y una respuesta. Así el resto del camino (adaptador, eventos, cierre) es el de verdad.
 *
 * Con `sandboxRoot` (la carpeta donde el driver falso guarda los archivos de cada sandbox), si
 * el prompt pide una salida estructurada deja una de ejemplo que cumple el esquema: el primer
 * valor de cada enumerado. Sirve para recorrer un flujo en el panel sin gastar tokens.
 */
export function fakeEngineScript(seconds: number, sandboxRoot?: string): FakeExecScript {
  return async ({ sandbox, argv, stdout, sleep }) => {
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
    const schema = sandboxRoot === undefined ? null : outputSchemaInPrompt(argv.at(-1) ?? '');
    if (schema !== null && sandboxRoot !== undefined) {
      const dir = join(sandboxRoot, sandbox, SANDBOX_OUTPUT_DIR);
      await mkdir(dir, { recursive: true });
      const output = exampleFlowOutput(schema.properties);
      await writeFile(join(dir, SANDBOX_OUTPUT_FILE), `${JSON.stringify(output, null, 2)}\n`);
      say(`Salida estructurada de ejemplo: ${JSON.stringify(output)}`);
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
