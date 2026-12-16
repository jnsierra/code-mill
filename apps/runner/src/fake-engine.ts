import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  BUNDLE_MAIN_FILE,
  FLOW_FEEDBACK_REPORT_ARTIFACT,
  SANDBOX_ARTIFACTS_DIR,
  SANDBOX_BUNDLE_DIR,
  SANDBOX_INPUTS_DIR,
  SANDBOX_OUTPUT_DIR,
  SANDBOX_OUTPUT_FILE,
  FLOW_TEST_GUIDE_ARTIFACT,
  exampleFlowFeedbackReport,
  exampleTestGuide,
  exampleFlowOutput,
  flowOutputSchema,
  compareText,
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

/** Un PNG de un píxel: la "imagen" que deja el motor simulado. */
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** Rutas, relativas a `dir`, de los archivos que hay debajo. Vacía si la carpeta no existe. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort(compareText);
}

/**
 * Motor de mentira para el driver `fake`: escribe, con el formato real de cada motor, unos
 * pasos y una respuesta. Así el resto del camino (adaptador, eventos, cierre) es el de verdad.
 *
 * Con `sandboxRoot` (la carpeta donde el driver falso guarda los archivos de cada sandbox), si
 * el prompt pide una salida estructurada deja una de ejemplo que cumple el esquema: el primer
 * valor de cada enumerado. Sirve para recorrer un flujo en el panel sin gastar tokens.
 *
 * Con `artifacts`, además deja dos archivos en la carpeta de artefactos: una imagen
 * (`simulado.png`) y un documento (`simulado.md`) que lista los archivos que el paso recibió de
 * otros. Así se recorre sin motores un flujo que pasa archivos entre pasos y los entrega.
 *
 * Los comandos de verificación de un paso pasan todos, salvo con `verifyFails`: entonces el
 * primero termina con código 1.
 */
export function fakeEngineScript(
  seconds: number,
  sandboxRoot?: string,
  options: { artifacts?: boolean; verifyFails?: boolean } = {},
): FakeExecScript {
  return async ({ sandbox, argv, stdout, sleep }) => {
    // Un comando de verificación (el runner los corre detrás de `timeout`): no es el motor.
    if (argv[0] === 'timeout') {
      stdout(`verificación simulada: ${options.verifyFails === true ? 'falla' : 'pasa'}\n`);
      return options.verifyFails === true ? 1 : 0;
    }
    const steps = Math.max(1, Math.round(seconds * 2));
    const codex = argv[0] === 'codex';
    const say = (text: string) => {
      const event = codex
        ? { type: 'item.completed', item: { id: 'item', type: 'agent_message', text } }
        : { type: 'assistant', message: { content: [{ type: 'text', text }] } };
      stdout(`${JSON.stringify(event)}\n`);
    };

    say('Sandbox simulado: no se ejecuta ningún motor.');
    if (!codex) {
      // Como el `rate_limit_event` real de Claude, con cifras inventadas: así se recorre la
      // pantalla «Cuentas de IA» sin gastar tokens (con el driver falso, esos números no son reales).
      const resets = Math.floor(Date.now() / 1000) + 3 * 3600;
      const windows = {
        five_hour: { utilization: 0.12, resetsAt: resets, status: 'allowed' },
        seven_day: { utilization: 0.34, resetsAt: resets + 86_400, status: 'allowed' },
      };
      stdout(
        `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', resetsAt: resets, unifiedWindows: windows } })}\n`,
      );
    }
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
    // Un paso que genera el bundle de JavaScript: uno de mentira, con una imagen.
    if (
      sandboxRoot !== undefined &&
      (argv.at(-1) ?? '').includes(`${SANDBOX_BUNDLE_DIR}/${BUNDLE_MAIN_FILE}`)
    ) {
      const dir = join(sandboxRoot, sandbox, SANDBOX_BUNDLE_DIR);
      await mkdir(join(dir, 'assets', 'src', 'img'), { recursive: true });
      await writeFile(
        join(dir, BUNDLE_MAIN_FILE),
        '// bundle simulado\nconsole.log("code-mill");\n',
      );
      await writeFile(join(dir, 'assets', 'src', 'img', 'logo@2x.png'), ONE_PIXEL_PNG);
      say(`Bundle simulado en ${SANDBOX_BUNDLE_DIR}.`);
    }
    // El análisis de una corrida: un informe de ejemplo, con la forma que valida el servidor.
    if (
      sandboxRoot !== undefined &&
      (argv.at(-1) ?? '').includes(`llamado ${FLOW_FEEDBACK_REPORT_ARTIFACT}`)
    ) {
      const dir = join(sandboxRoot, sandbox, SANDBOX_ARTIFACTS_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, FLOW_FEEDBACK_REPORT_ARTIFACT),
        `${JSON.stringify(exampleFlowFeedbackReport(), null, 2)}\n`,
      );
      say(`Informe simulado: ${FLOW_FEEDBACK_REPORT_ARTIFACT}.`);
    }
    // La guía de pruebas de una corrida: una de ejemplo, con la forma que valida el servidor.
    if (
      sandboxRoot !== undefined &&
      (argv.at(-1) ?? '').includes(`llamado ${FLOW_TEST_GUIDE_ARTIFACT}`)
    ) {
      const dir = join(sandboxRoot, sandbox, SANDBOX_ARTIFACTS_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, FLOW_TEST_GUIDE_ARTIFACT),
        `${JSON.stringify(exampleTestGuide(), null, 2)}\n`,
      );
      say(`Guía simulada: ${FLOW_TEST_GUIDE_ARTIFACT}.`);
    }
    if (options.artifacts === true && sandboxRoot !== undefined) {
      const received = await filesUnder(join(sandboxRoot, sandbox, SANDBOX_INPUTS_DIR));
      const dir = join(sandboxRoot, sandbox, SANDBOX_ARTIFACTS_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'simulado.png'), ONE_PIXEL_PNG);
      await writeFile(
        join(dir, 'simulado.md'),
        [
          '# Documento simulado',
          '',
          received.length === 0
            ? 'Este paso no recibió archivos de otros pasos.'
            : 'Archivos recibidos de otros pasos:',
          ...received.map((path) => `- ${path}`),
          '',
        ].join('\n'),
      );
      say(`Archivos simulados: simulado.png y simulado.md (recibidos: ${received.length}).`);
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
