import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { addManualEvidence } from './evidence.js';
import { loadRecordingRecipes } from './recording/recipe.js';

/*
 * `pnpm evidencias:agregar`: agrega a mano a la carpeta de evidencias un video ya grabado.
 *
 *   pnpm evidencias:agregar --proyecto <nombre> --prueba movimientos/lista.yaml \
 *     --commit <sha de 40> --video <ruta.mp4> [--pantallazos <carpeta>] [--raiz <carpeta>]
 *
 * La raíz sale de `--raiz` o de `RUNNER_EVIDENCE_DIR` (`.env.runner`). Si el host tiene recetas
 * (`RUNNER_RECORDING_RECIPES`), se respetan las extensiones de prueba y los `excludeVideos` del
 * proyecto. No arranca el runner, no usa su token ni lee el archivo de credenciales.
 */

const USAGE =
  'Uso: pnpm evidencias:agregar --proyecto <nombre> --prueba <ruta/prueba.yaml> --commit <sha de 40> --video <ruta.mp4> [--pantallazos <carpeta>] [--raiz <carpeta>]';

/**
 * Las rutas relativas se leen desde `INIT_CWD`, no desde `apps/runner`, que es donde
 * `pnpm --filter` corre el script. Con `pnpm evidencias:agregar` el `pnpm` anidado lo deja en
 * la raíz de code-mill, desde donde se llame: por eso la guía pide rutas absolutas.
 */
const callerDir = process.env.INIT_CWD ?? process.cwd();
const fromCaller = (path: string): string => resolve(callerDir, path);

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      proyecto: { type: 'string' },
      prueba: { type: 'string' },
      commit: { type: 'string' },
      video: { type: 'string' },
      pantallazos: { type: 'string' },
      raiz: { type: 'string' },
      ayuda: { type: 'boolean' },
    },
    strict: true,
  });
  if (values.ayuda === true) {
    console.log(`${USAGE}\nLas rutas relativas se leen desde ${callerDir}`);
    return;
  }
  const root = values.raiz ?? process.env.RUNNER_EVIDENCE_DIR;
  if (
    root === undefined ||
    root === '' ||
    values.proyecto === undefined ||
    values.prueba === undefined ||
    values.commit === undefined ||
    values.video === undefined
  ) {
    throw new Error(`faltan datos (y la raíz: --raiz o RUNNER_EVIDENCE_DIR).\n${USAGE}`);
  }
  const recipesFile = process.env.RUNNER_RECORDING_RECIPES;
  const recipes =
    recipesFile === undefined || recipesFile === '' ? {} : await loadRecordingRecipes(recipesFile);
  const recipe = Object.hasOwn(recipes, values.proyecto) ? recipes[values.proyecto] : undefined;
  const target = await addManualEvidence({
    root: fromCaller(root),
    project: values.proyecto,
    test: values.prueba,
    commit: values.commit,
    video: fromCaller(values.video),
    screenshotsDir: values.pantallazos === undefined ? null : fromCaller(values.pantallazos),
    ...(recipe === undefined
      ? {}
      : { excludeVideos: recipe.test.excludeVideos, testExtensions: recipe.testExtensions }),
  });
  console.log(`evidencia agregada en ${target}`);
}

main().catch((error: unknown) => {
  console.error(`No se agregó la evidencia: ${(error as Error).message}`);
  process.exit(1);
});
