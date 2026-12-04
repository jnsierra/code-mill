/*
 * Comparación de dos versiones de un flujo paso por paso, para leerla sin recorrer el JSON: qué
 * pasos se agregaron, cuáles se quitaron, qué campos cambiaron en cada uno y si cambió el orden.
 * Los pasos se emparejan por su clave: un paso renombrado se ve como uno quitado y otro agregado.
 */

export interface FieldChange {
  /** Ruta del campo dentro del paso (o del flujo), por ejemplo `config.agent`. */
  path: string;
  /** El valor como JSON; `undefined` si el campo no existía de ese lado. */
  before: string | undefined;
  after: string | undefined;
}

export interface FlowComparison {
  added: string[];
  removed: string[];
  changed: { key: string; fields: FieldChange[] }[];
  /** Los pasos que están en las dos cambiaron de orden (el primero es el que arranca). */
  reordered: boolean;
  /** Cambios fuera de los pasos: tope de costo y tiempo máximo. */
  flow: FieldChange[];
}

interface StepLike {
  key: string;
}
interface DefinitionLike {
  steps: readonly StepLike[];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Hojas de un valor con su ruta. Una lista de valores simples (como `next`) es una sola hoja: se
 * lee mejor entera que elemento por elemento.
 */
function leaves(value: unknown, path: string, out: Map<string, string>): void {
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0 && path !== '') out.set(path, '{}');
    for (const [key, item] of entries) leaves(item, path === '' ? key : `${path}.${key}`, out);
    return;
  }
  if (Array.isArray(value) && value.some((item) => isPlainObject(item) || Array.isArray(item))) {
    if (value.length === 0) out.set(path, '[]');
    value.forEach((item, index) => {
      leaves(item, `${path}.${index}`, out);
    });
    return;
  }
  out.set(path, JSON.stringify(value));
}

function compareValues(before: unknown, after: unknown): FieldChange[] {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  leaves(before, '', a);
  leaves(after, '', b);
  const paths = [...new Set([...a.keys(), ...b.keys()])];
  const changes = paths
    .filter((path) => a.get(path) !== b.get(path))
    .map((path) => ({ path, before: a.get(path), after: b.get(path) }));
  // Una lista que pasó de vacía a tener elementos se ve en sus elementos, no como "se quitó".
  const empty = (value: string | undefined) => value === '[]' || value === '{}';
  return changes.filter(
    (change) =>
      !(
        (empty(change.before) || empty(change.after)) &&
        changes.some((other) => other.path.startsWith(`${change.path}.`))
      ),
  );
}

export function compareFlowDefinitions(
  before: DefinitionLike,
  after: DefinitionLike,
): FlowComparison {
  const oldSteps = new Map(before.steps.map((step) => [step.key, step]));
  const newSteps = new Map(after.steps.map((step) => [step.key, step]));
  const added = [...newSteps.keys()].filter((key) => !oldSteps.has(key));
  const removed = [...oldSteps.keys()].filter((key) => !newSteps.has(key));
  const changed = [...newSteps.entries()].flatMap(([key, step]) => {
    const old = oldSteps.get(key);
    if (old === undefined) return [];
    const fields = compareValues(old, step);
    return fields.length > 0 ? [{ key, fields }] : [];
  });
  const common = (list: Map<string, StepLike>, other: Map<string, StepLike>) =>
    [...list.keys()].filter((key) => other.has(key)).join('\n');
  const flowPart = (definition: DefinitionLike) =>
    Object.fromEntries(Object.entries(definition).filter(([key]) => key !== 'steps'));
  return {
    added,
    removed,
    changed,
    reordered: common(oldSteps, newSteps) !== common(newSteps, oldSteps),
    flow: compareValues(flowPart(before), flowPart(after)),
  };
}

export const hasFlowChanges = (comparison: FlowComparison): boolean =>
  comparison.added.length > 0 ||
  comparison.removed.length > 0 ||
  comparison.changed.length > 0 ||
  comparison.reordered ||
  comparison.flow.length > 0;
