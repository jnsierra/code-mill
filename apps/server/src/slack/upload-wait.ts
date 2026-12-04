/**
 * Slack acepta una subida y publica el mensaje con los archivos un momento después. Quien
 * publique algo a continuación (el final del flujo) debe esperar a que ese mensaje esté en el
 * hilo, o saldrá antes que los archivos.
 */

/** Lo que hace falta de `conversations.replies`. */
export type ThreadFilesReader = (query: {
  channel: string;
  ts: string;
  oldest: string;
  limit: number;
}) => Promise<{ messages?: { files?: { id?: string }[] }[] }>;

export interface UploadWaitOptions {
  intervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_INTERVAL_MS = 500;
const DEFAULT_TIMEOUT_MS = 15_000;

/** Los ids de los archivos que devuelve `filesUploadV2`, venga anidada o no la respuesta. */
export function uploadedFileIds(response: unknown): string[] {
  const ids: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 3 || typeof value !== 'object' || value === null) return;
    const { files } = value as { files?: unknown };
    if (!Array.isArray(files)) return;
    for (const file of files) {
      const { id } = (file ?? {}) as { id?: unknown };
      if (typeof id === 'string') ids.push(id);
      else visit(file, depth + 1);
    }
  };
  visit(response, 0);
  return [...new Set(ids)];
}

/**
 * Cómo terminó la espera. Solo `shown` asegura que lo que se publique después sale detrás de
 * los archivos: `timeout`, el mensaje no apareció a tiempo; `unreadable`, no se pudo leer el
 * hilo; `no_ids`, la subida no devolvió ids que buscar.
 */
export type FilesInThread = 'shown' | 'timeout' | 'unreadable' | 'no_ids';

/**
 * Espera a que el hilo tenga un mensaje con todos los archivos subidos. Si no apareció a tiempo
 * o no se pudo leer el hilo lo dice, sin lanzar: Slack ya aceptó los archivos, así que eso no
 * es un fallo de la entrega.
 */
export async function waitForFilesInThread(
  read: ThreadFilesReader,
  target: { channel: string; threadTs: string; fileIds: string[]; since: Date },
  options: UploadWaitOptions = {},
): Promise<FilesInThread> {
  if (target.fileIds.length === 0) return 'no_ids';
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const attempts = Math.max(
    1,
    Math.ceil((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / Math.max(1, intervalMs)),
  );
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // Un margen hacia atrás, por si el reloj de Slack y el del servidor no coinciden.
  const oldest = (target.since.getTime() / 1000 - 60).toFixed(6);

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await sleep(intervalMs);
    try {
      const response = await read({
        channel: target.channel,
        ts: target.threadTs,
        oldest,
        limit: 100,
      });
      const shared = new Set(
        (response.messages ?? []).flatMap((message) =>
          (message.files ?? []).flatMap((file) => (file.id === undefined ? [] : [file.id])),
        ),
      );
      if (target.fileIds.every((id) => shared.has(id))) return 'shown';
    } catch {
      return 'unreadable';
    }
  }
  return 'timeout';
}
