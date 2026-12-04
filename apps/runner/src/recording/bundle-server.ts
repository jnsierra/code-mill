import { createReadStream } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { BUNDLE_MAIN_FILE } from '@code-mill/core';
import { bundleAssetPath, type UnpackedBundle } from '../bundle-archive.js';

/*
 * Servidor de archivos mínimo para una grabación del branch del requerimiento (fase 21). Ocupa
 * el puerto de Metro y le da a la app de depuración el bundle que el agente generó en su
 * sandbox: así en el host no corre Metro ni nada del branch, solo se sirven bytes (regla 10).
 *
 * Responde lo justo para una app de depuración de React Native:
 * - `/status`: `packager-status:running`, con la carpeta del proyecto en
 *   `X-React-Native-Project-Root` (sin ella, `react-native run-ios` abriría otro Metro);
 * - `/<lo que sea>.bundle`: el bundle, sin mirar la consulta (plataforma, `dev`, `lazy`…);
 * - `/assets/…`: las imágenes que dejó `--assets-dest`, solo las del paquete.
 * Todo lo demás (HMR, el inspector, `symbolicate`) da 404: la app trabaja sin Metro.
 */

export type BundleRequestKind = 'status' | 'bundle' | 'asset' | 'missing';

export interface BundleServer {
  /** Carpeta del proyecto que dice `/status`: la de la app que se compila o se graba. */
  setProjectRoot(dir: string): void;
  /** Sirve el bundle o no (mientras se reinstala la app del branch base, no). */
  setServing(serving: boolean): void;
  /** Cierra el servidor y corta las conexiones abiertas. */
  stop(): Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
};

export async function startBundleServer(
  bundle: UnpackedBundle,
  port: number,
  onRequest: (kind: BundleRequestKind, path: string) => void = () => undefined,
): Promise<BundleServer> {
  let projectRoot = '';
  let serving = true;

  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? '/').split('?')[0] ?? '/';
    const send = (status: number, type: string, body: string) => {
      response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      onRequest('missing', `${request.method ?? '?'} ${path}`);
      send(404, 'text/plain', 'no');
      return;
    }
    if (path === '/status') {
      onRequest('status', path);
      response.writeHead(200, {
        'content-type': 'text/plain',
        'cache-control': 'no-store',
        'x-react-native-project-root': projectRoot,
      });
      response.end(request.method === 'HEAD' ? undefined : 'packager-status:running');
      return;
    }
    const file = path.endsWith('.bundle') && serving ? BUNDLE_MAIN_FILE : bundleAssetPath(path);
    if (file === null || !bundle.files.has(file) || (file === BUNDLE_MAIN_FILE && !serving)) {
      onRequest('missing', path);
      send(404, 'text/plain', 'no');
      return;
    }
    onRequest(file === BUNDLE_MAIN_FILE ? 'bundle' : 'asset', path);
    response.writeHead(200, {
      'content-type':
        file === BUNDLE_MAIN_FILE
          ? 'application/javascript; charset=UTF-8'
          : (CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'),
      'content-length': String(bundle.files.get(file) ?? 0),
      'cache-control': 'no-store',
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(join(bundle.dir, ...file.split('/')))
      .on('error', () => response.destroy())
      .pipe(response);
  };

  const servers: Server[] = [];
  const listen = (host: string) =>
    new Promise<Server | null>((resolve, reject) => {
      const server = createServer(handle);
      server.once('error', (error: NodeJS.ErrnoException) => {
        // Sin IPv6 en el equipo no hay a quién escuchar ahí: basta con IPv4.
        if (host === '::1' && (error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT')) {
          resolve(null);
        } else {
          reject(error);
        }
      });
      server.listen(port, host, () => {
        resolve(server);
      });
    });
  try {
    // La app pide `localhost`, que puede resolver a cualquiera de las dos.
    for (const host of ['127.0.0.1', '::1']) {
      const server = await listen(host);
      if (server !== null) servers.push(server);
    }
  } catch (error) {
    await Promise.all(servers.map((server) => close(server)));
    throw error;
  }

  return {
    setProjectRoot(dir) {
      projectRoot = dir;
    },
    setServing(value) {
      serving = value;
    },
    async stop() {
      await Promise.all(servers.map((server) => close(server)));
    },
  };
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}
