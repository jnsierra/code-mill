import { z } from 'zod';
import { PROJECT_NAME_PATTERN } from './api.js';
import { recordingTestNameProblem } from './flows.js';

/*
 * Carpeta de evidencias (trabajo añadido "Evidencias del host"). Vive en el host del runner
 * (`RUNNER_EVIDENCE_DIR`), una subcarpeta por proyecto, y un paso Agente que la pide la recibe
 * de solo lectura en `SANDBOX_EVIDENCE_DIR`. Cada evidencia es `<prueba>/<commit>/` con el video,
 * sus pantallazos y `EVIDENCE_MANIFEST_FILE`. La escriben el runner (tras una Grabación que
 * terminó bien) y el comando `evidencias:agregar` (un video puesto a mano).
 */

/** Commit completo de git: 40 hexadecimales en minúscula. */
export const EVIDENCE_COMMIT_PATTERN = /^[0-9a-f]{40}$/;

/** De dónde sale el video: grabado del branch base, del branch de un requerimiento o a mano. */
export const EVIDENCE_ORIGINS = ['base', 'branch', 'manual'] as const;
export type EvidenceOrigin = (typeof EVIDENCE_ORIGINS)[number];

/** Evidencias que el runner conserva por prueba: las de los últimos commits grabados. */
export const EVIDENCE_KEEP_PER_TEST = 5;

/** Contenido de `evidencia.json`. */
export const evidenceManifestSchema = z.strictObject({
  prueba: z.string().refine((value) => recordingTestNameProblem(value) === null),
  commit: z.string().regex(EVIDENCE_COMMIT_PATTERN),
  origen: z.enum(EVIDENCE_ORIGINS),
  /** Branch grabado: el base, o el del requerimiento. `null` en un video manual sin branch. */
  branch: z.string().nullable(),
  /** ISO 8601. */
  fecha: z.iso.datetime(),
  /** Ejecución de la Grabación. `null` en un video manual. */
  idEjecucion: z.string().nullable(),
  /** Nombres de los archivos de la evidencia, en su carpeta. */
  video: z.string(),
  pantallazos: z.array(z.string()),
});
export type EvidenceManifest = z.infer<typeof evidenceManifestSchema>;

/** `null` si el nombre del proyecto sirve como carpeta de evidencias, o el motivo. */
export function evidenceProjectProblem(name: string): string | null {
  if (!PROJECT_NAME_PATTERN.test(name) || name === '.' || name === '..') {
    return 'nombre de proyecto inválido';
  }
  return null;
}

/**
 * Tramos de la carpeta de una evidencia, relativos a la raíz: `<proyecto>/<prueba…>/<commit>`.
 * Lanza si algún dato no tiene forma válida: todos acaban en una ruta del host.
 */
export function evidencePathParts(project: string, test: string, commit: string): string[] {
  const projectProblem = evidenceProjectProblem(project);
  if (projectProblem !== null) throw new Error(projectProblem);
  const testProblem = recordingTestNameProblem(test);
  if (testProblem !== null) throw new Error(`nombre de prueba inválido: ${testProblem}`);
  if (!EVIDENCE_COMMIT_PATTERN.test(commit)) throw new Error('commit inválido (40 hexadecimales)');
  return [project, ...test.split('/'), commit];
}
