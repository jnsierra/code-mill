import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import {
  EVIDENCE_COMMIT_PATTERN,
  EVIDENCE_KEEP_PER_TEST,
  EVIDENCE_MANIFEST_FILE,
  EVIDENCE_SCREENSHOT_PATTERN,
  EVIDENCE_VIDEO_FILE,
  evidenceManifestSchema,
  evidencePathParts,
  evidenceProjectProblem,
  MAX_ARTIFACT_MIB,
  recordingTestNameProblem,
  type EvidenceManifest,
  type EvidenceOrigin,
  compareText,
} from '@code-mill/core';

/*
 * Carpeta de evidencias del host (`RUNNER_EVIDENCE_DIR`): `<raíz>/<proyecto>/<prueba>/<commit>/`
 * con el video, sus pantallazos y `evidencia.json`. La alimentan el runner, cuando una Grabación
 * termina bien, y el comando `evidencias:agregar`. Un paso Agente que la pide recibe la carpeta
 * de su proyecto, de solo lectura.
 *
 * Toda escritura es atómica: se arma en `<raíz>/.tmp/` (fuera de toda carpeta de proyecto, que
 * es lo único que se monta) y se mueve con `rename`, así un sandbox nunca ve una copia a medias.
 * Ningún tramo de la ruta puede ser un enlace simbólico: el montaje expondría lo que apunta.
 */

/** Carpeta temporal dentro de la raíz: misma partición que el destino, para que `rename` sirva. */
const TMP_DIR = '.tmp';

/** Crea (si falta) una carpeta que no puede ser un enlace ni otra cosa que una carpeta. */
async function ensureRealDir(path: string): Promise<void> {
  let info = await lstat(path).catch(() => null);
  if (info === null) {
    try {
      await mkdir(path);
      return;
    } catch (error) {
      // Otra ejecución la creó a la vez: se vuelve a mirar qué es.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      info = await lstat(path);
    }
  }
  if (info.isSymbolicLink()) throw new Error(`${path} es un enlace simbólico`);
  if (!info.isDirectory()) throw new Error(`${path} no es una carpeta`);
}

/** La raíz sin enlaces (en macOS `/tmp` es `/private/tmp`). Debe existir y ser una carpeta. */
async function realRoot(root: string): Promise<string> {
  const resolved = await realpath(root).catch(() => null);
  if (resolved === null) throw new Error(`la carpeta de evidencias ${root} no existe`);
  const info = await lstat(resolved);
  if (!info.isDirectory()) throw new Error(`la carpeta de evidencias ${root} no es una carpeta`);
  return resolved;
}

/**
 * La carpeta de evidencias de un proyecto, la que se monta en el sandbox. Si falta, se crea
 * vacía; nunca se acepta un enlace. Nunca se monta la raíz entera.
 */
export async function projectEvidenceDir(root: string, project: string): Promise<string> {
  const problem = evidenceProjectProblem(project);
  if (problem !== null) throw new Error(problem);
  const dir = join(await realRoot(root), project);
  await ensureRealDir(dir);
  return dir;
}

export interface StoreEvidenceInput {
  root: string;
  project: string;
  test: string;
  commit: string;
  origin: EvidenceOrigin;
  branch: string | null;
  runId: string | null;
  /** Video, ya preparado (recortado y recomprimido): el mismo que se subió como artefacto. */
  video: string;
  /** Pantallazos: el archivo y el nombre con que queda (`pantalla-NN.png`). */
  screenshots: readonly { path: string; name: string }[];
  /** Cuántas evidencias del runner se conservan por prueba. */
  keep?: number;
  now?: Date;
}

/** Copia una evidencia a su carpeta, de forma atómica, y aplica la retención. Devuelve la ruta. */
export async function storeEvidence(input: StoreEvidenceInput): Promise<string> {
  const parts = evidencePathParts(input.project, input.test, input.commit);
  for (const shot of input.screenshots) {
    if (!EVIDENCE_SCREENSHOT_PATTERN.test(shot.name)) {
      throw new Error(`pantallazo con nombre inválido: ${shot.name}`);
    }
  }
  const root = await realRoot(input.root);
  // Cada carpeta desde la raíz: se crea si falta y ninguna puede ser un enlace.
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    await ensureRealDir(parent);
  }
  const target = join(parent, parts.at(-1) ?? '');
  const tmpRoot = join(root, TMP_DIR);
  await ensureRealDir(tmpRoot);
  const tmp = await mkdtemp(join(tmpRoot, 'evidencia-'));
  try {
    await copyFile(input.video, join(tmp, EVIDENCE_VIDEO_FILE));
    const shots = input.screenshots.map((shot) => shot.name).sort(compareText);
    for (const shot of input.screenshots) {
      // Dos pantallazos con el mismo nombre no se pisan: el segundo es un error.
      await copyFile(shot.path, join(tmp, shot.name), constants.COPYFILE_EXCL);
    }
    const manifest: EvidenceManifest = evidenceManifestSchema.parse({
      prueba: input.test,
      commit: input.commit,
      origen: input.origin,
      branch: input.branch,
      fecha: (input.now ?? new Date()).toISOString(),
      idEjecucion: input.runId,
      video: EVIDENCE_VIDEO_FILE,
      pantallazos: shots,
    });
    await writeFile(join(tmp, EVIDENCE_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    // Si ya había una evidencia de ese commit, se aparta primero: `rename` no pisa una carpeta
    // con contenido. Entre los dos `rename` la carpeta no existe, pero nunca está a medias.
    const previous = await lstat(target).catch(() => null);
    let old: string | null = null;
    if (previous !== null) {
      if (previous.isSymbolicLink() || !previous.isDirectory()) {
        throw new Error(`${target} no es una carpeta`);
      }
      old = join(tmpRoot, `viejo-${randomUUID()}`);
      await rename(target, old);
    }
    await rename(tmp, target);
    if (old !== null) await rm(old, { recursive: true, force: true });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  await pruneEvidence(parent, input.keep ?? EVIDENCE_KEEP_PER_TEST);
  return target;
}

/**
 * Retención: en la carpeta de una prueba se conservan, de cada origen que escribe el runner
 * (`base` y `branch`), las `keep` evidencias más recientes por su fecha. Las manuales y todo lo que no sea
 * una evidencia (documentos dejados a mano, carpetas sin `evidencia.json`) no se tocan nunca.
 */
export async function pruneEvidence(testDir: string, keep: number): Promise<string[]> {
  const entries = await readdir(testDir, { withFileTypes: true });
  const own: { path: string; fecha: string; origen: EvidenceOrigin }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !EVIDENCE_COMMIT_PATTERN.test(entry.name)) continue;
    const path = join(testDir, entry.name);
    const text = await readFile(join(path, EVIDENCE_MANIFEST_FILE), 'utf8').catch(() => null);
    if (text === null) continue;
    let parsed;
    try {
      parsed = evidenceManifestSchema.safeParse(JSON.parse(text));
    } catch {
      continue;
    }
    if (!parsed.success || parsed.data.origen === 'manual') continue;
    own.push({ path, fecha: parsed.data.fecha, origen: parsed.data.origen });
  }
  // Por origen: las grabaciones de branches no desplazan a las del base.
  const removed: string[] = [];
  for (const origin of ['base', 'branch'] as const) {
    const group = own
      .filter((item) => item.origen === origin)
      .sort((a, b) => b.fecha.localeCompare(a.fecha));
    removed.push(...group.slice(Math.max(0, keep)).map((item) => item.path));
  }
  for (const path of removed) await rm(path, { recursive: true, force: true });
  return removed;
}

// ---------- Un video puesto a mano (`pnpm evidencias:agregar`) ----------

/** Tope de un video o pantallazo de evidencia: el mismo de un artefacto. */
export const MAX_EVIDENCE_FILE_BYTES = MAX_ARTIFACT_MIB * 1024 * 1024;
/** Pantallazos que se aceptan de una carpeta a mano, como los que saca una grabación. */
export const MAX_MANUAL_SCREENSHOTS = 18;
/** Extensiones de prueba si el proyecto no tiene receta en este host. */
const DEFAULT_TEST_EXTENSIONS = ['.yaml', '.yml'];

/** El video del ingreso (usuario de pruebas y MFA) nunca entra, se llame como se llame la copia. */
function isLoginVideo(name: string, excluded: readonly string[]): boolean {
  return name.toLowerCase().startsWith('00-ingreso') || excluded.includes(name);
}

export interface ManualEvidenceInput {
  root: string;
  project: string;
  test: string;
  commit: string;
  video: string;
  /** Carpeta con pantallazos `.png` (opcional). Se renombran `pantalla-NN.png` por orden. */
  screenshotsDir?: string | null;
  /** De la receta del proyecto, si este host la tiene: videos que nunca entran y extensiones. */
  excludeVideos?: readonly string[];
  testExtensions?: readonly string[];
  /** Branch con que se grabó, si se sabe. */
  branch?: string | null;
  now?: Date;
}

/** Un archivo normal (sin seguir enlaces al final), con su ruta sin enlaces y su peso. */
async function regularFile(path: string, label: string): Promise<{ real: string; size: number }> {
  const real = await realpath(path).catch(() => null);
  if (real === null) throw new Error(`${label} no existe: ${path}`);
  const info = await stat(real);
  if (!info.isFile()) throw new Error(`${label} no es un archivo: ${path}`);
  if (info.size > MAX_EVIDENCE_FILE_BYTES) {
    throw new Error(`${label} pesa más de ${String(MAX_ARTIFACT_MIB)} MiB: ${path}`);
  }
  return { real, size: info.size };
}

/**
 * Valida y agrega un video ya grabado a la carpeta de evidencias, con origen `manual`. Mismas
 * reglas que el runner para el proyecto y la prueba; el commit, completo. Rechaza el video del
 * ingreso (`00-ingreso*` y los `excludeVideos` de la receta), por su nombre y por el del archivo
 * al que apunte un enlace. No lee el archivo de credenciales ni ejecuta nada.
 */
export async function addManualEvidence(input: ManualEvidenceInput): Promise<string> {
  const projectProblem = evidenceProjectProblem(input.project);
  if (projectProblem !== null) throw new Error(`--proyecto: ${projectProblem}`);
  const testProblem = recordingTestNameProblem(input.test);
  if (testProblem !== null) throw new Error(`--prueba: nombre de prueba inválido: ${testProblem}`);
  const extensions = input.testExtensions ?? DEFAULT_TEST_EXTENSIONS;
  if (!extensions.includes(extname(input.test))) {
    throw new Error(`--prueba: la extensión debe ser ${extensions.join(', ')}`);
  }
  const commit = input.commit.trim().toLowerCase();
  if (!EVIDENCE_COMMIT_PATTERN.test(commit)) {
    throw new Error('--commit: debe ser el commit completo, 40 hexadecimales (git rev-parse HEAD)');
  }
  const excluded = input.excludeVideos ?? [];
  if (isLoginVideo(basename(input.video), excluded)) {
    throw new Error('--video: es el video del ingreso, que nunca se guarda');
  }
  const video = await regularFile(input.video, '--video');
  if (isLoginVideo(basename(video.real), excluded)) {
    throw new Error('--video: apunta al video del ingreso, que nunca se guarda');
  }
  if (
    extname(video.real).toLowerCase() !== '.mp4' ||
    extname(input.video).toLowerCase() !== '.mp4'
  ) {
    throw new Error('--video: debe ser un archivo .mp4');
  }

  const screenshots: { path: string; name: string }[] = [];
  if (input.screenshotsDir != null) {
    const dir = await realpath(input.screenshotsDir).catch(() => null);
    if (dir === null || !(await stat(dir)).isDirectory()) {
      throw new Error(`--pantallazos: no es una carpeta: ${input.screenshotsDir}`);
    }
    const names = (await readdir(dir))
      .filter((name) => extname(name).toLowerCase() === '.png')
      .sort(compareText);
    for (const name of names) {
      if (isLoginVideo(name, excluded)) {
        throw new Error(`--pantallazos: ${name} es del ingreso y nunca se guarda`);
      }
      const file = await regularFile(join(dir, name), `--pantallazos: ${name}`);
      if (isLoginVideo(basename(file.real), excluded)) {
        throw new Error(`--pantallazos: ${name} apunta a un archivo del ingreso`);
      }
      screenshots.push({
        path: file.real,
        name: `pantalla-${String(screenshots.length + 1).padStart(2, '0')}.png`,
      });
    }
    if (screenshots.length > MAX_MANUAL_SCREENSHOTS) {
      throw new Error(
        `--pantallazos: hay ${String(screenshots.length)} y el máximo es ${String(MAX_MANUAL_SCREENSHOTS)}`,
      );
    }
  }

  return storeEvidence({
    root: input.root,
    project: input.project,
    test: input.test,
    commit,
    origin: 'manual',
    branch: input.branch ?? null,
    runId: null,
    video: video.real,
    screenshots,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
}
