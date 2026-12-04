import { lstat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { recordingTestNameProblem } from '@code-mill/core';

/** La prueba no se puede grabar: el motivo va tal cual al paso, sin ejecutar nada. */
export class InvalidTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTestError';
  }
}

/**
 * Comprueba que el nombre de una prueba (un dato que llega del plano de control) sea un archivo
 * de la carpeta de pruebas del repo: con la forma admitida, sin `..`, con una de las extensiones
 * de la receta, sin enlaces simbólicos en ningún tramo (ni en la propia carpeta de pruebas) y
 * que exista como archivo normal. Devuelve su ruta absoluta.
 *
 * Se resuelve siempre en la copia del branch base, también al grabar el branch del requerimiento
 * (`source: branch`): de ese branch solo se usa el bundle de JavaScript (regla 10), nunca la prueba.
 */
export async function resolveTestFile(
  repoDir: string,
  testsDir: string,
  name: string,
  extensions: readonly string[],
): Promise<string> {
  const problem = recordingTestNameProblem(name);
  if (problem !== null) throw new InvalidTestError(`Nombre de prueba inválido: ${problem}`);
  if (!extensions.includes(extname(name))) {
    throw new InvalidTestError(
      `La prueba ${name} no tiene una extensión admitida (${extensions.join(', ')})`,
    );
  }
  const root = resolve(repoDir);
  const tests = resolve(root, testsDir);
  const target = resolve(tests, name);
  if (!target.startsWith(tests + sep) || !tests.startsWith(root + sep)) {
    throw new InvalidTestError(`La prueba ${name} queda fuera de la carpeta de pruebas`);
  }
  // Cada tramo desde la raíz del repo, uno por uno: ninguno puede ser un enlace.
  const parts = [...testsDir.split('/'), ...name.split('/')];
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch(() => null);
    const shown =
      index < testsDir.split('/').length ? 'La carpeta de pruebas' : `La prueba ${name}`;
    if (info === null) {
      throw new InvalidTestError(
        index < testsDir.split('/').length
          ? `El repo no tiene la carpeta de pruebas ${testsDir} en el branch base`
          : `La prueba ${name} no existe en la carpeta de pruebas (${testsDir}) del branch base`,
      );
    }
    if (info.isSymbolicLink()) {
      throw new InvalidTestError(`${shown} pasa por un enlace simbólico (${part}): no se graba`);
    }
    const last = index === parts.length - 1;
    if (last ? !info.isFile() : !info.isDirectory()) {
      throw new InvalidTestError(
        last ? `La prueba ${name} no es un archivo` : `${shown}: ${part} no es una carpeta`,
      );
    }
  }
  return target;
}
