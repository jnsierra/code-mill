import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BundleError,
  bundleAssetPath,
  packBundle,
  readBundleDir,
  unpackBundle,
} from './bundle-archive.js';
import { startBundleServer } from './recording/bundle-server.js';

let root: string;
const COMMIT = 'a'.repeat(40);
const manifest = { commit: COMMIT, branch: 'code-mill/abcd1234' };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'code-mill-bundle-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Un tar con una sola entrada, armado a mano: lo que `packBundle` nunca escribiría. */
function rawTar(name: string, type: string, content = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('        ', 148, 8, 'ascii');
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512);
  return Buffer.concat([header, content, padding, Buffer.alloc(1024)]);
}

describe('paquete del bundle', () => {
  it('lee la carpeta del agente, la empaqueta con el commit y la abre igual', async () => {
    const dir = join(root, 'bundle');
    await mkdir(join(dir, 'assets', 'node_modules', '@react-navigation', 'img'), {
      recursive: true,
    });
    await writeFile(join(dir, 'main.jsbundle'), 'console.log(1);');
    await writeFile(
      join(dir, 'assets', 'node_modules', '@react-navigation', 'img', 'back-icon@2x.png'),
      'png',
    );
    // Un manifiesto del agente no cuenta: lo escribe el runner.
    await writeFile(join(dir, 'code-mill-bundle.json'), '{"commit":"falso"}');
    const read = await readBundleDir(dir);
    if ('problem' in read) throw new Error(read.problem);
    expect([...read.files.keys()]).toEqual([
      'assets/node_modules/@react-navigation/img/back-icon@2x.png',
      'main.jsbundle',
    ]);

    const opened = await unpackBundle(packBundle(read.files, manifest), join(root, 'abierto'));
    expect(opened.manifest).toEqual(manifest);
    expect(opened.files.get('main.jsbundle')).toBe(15);
    expect(await readFile(join(root, 'abierto', 'main.jsbundle'), 'utf8')).toBe('console.log(1);');
    expect(
      await readFile(
        join(root, 'abierto', 'assets/node_modules/@react-navigation/img/back-icon@2x.png'),
        'utf8',
      ),
    ).toBe('png');
  });

  it('rutas largas van con prefijo', async () => {
    const long = `assets/${'carpeta-larga/'.repeat(9)}imagen@3x.png`;
    const opened = await unpackBundle(
      packBundle(
        new Map([
          ['main.jsbundle', Buffer.from('x')],
          [long, Buffer.from('y')],
        ]),
        manifest,
      ),
      join(root, 'abierto'),
    );
    expect(opened.files.has(long)).toBe(true);
  });

  it('rechaza lo que dejó el agente y no es un bundle', async () => {
    const dir = join(root, 'bundle');
    await mkdir(dir, { recursive: true });
    expect(await readBundleDir(dir)).toEqual({ problem: 'no está main.jsbundle' });
    await writeFile(join(dir, 'main.jsbundle'), 'x');
    await symlink('/etc/hosts', join(dir, 'enlace.png'));
    expect(await readBundleDir(dir)).toEqual({ problem: 'enlace.png no es un archivo normal' });
    await rm(join(dir, 'enlace.png'));
    await writeFile(join(dir, '.oculto'), 'x');
    expect(await readBundleDir(dir)).toMatchObject({
      problem: expect.stringMatching(/^\.oculto/) as string,
    });
  });

  it('al abrir, rechaza enlaces, rutas que salen, repetidos y paquetes sin manifiesto', async () => {
    const dest = join(root, 'destino');
    await expect(unpackBundle(rawTar('enlace', '2'), dest)).rejects.toThrow(
      /no es un archivo normal/,
    );
    await expect(unpackBundle(rawTar('../fuera.js', '0'), dest)).rejects.toBeInstanceOf(
      BundleError,
    );
    await expect(unpackBundle(rawTar('/etc/passwd', '0'), dest)).rejects.toBeInstanceOf(
      BundleError,
    );
    await expect(unpackBundle(rawTar('main.jsbundle', '0'), dest)).rejects.toThrow(/manifiesto/);
    await expect(unpackBundle(Buffer.from('basura'), dest)).rejects.toBeInstanceOf(BundleError);
    const archive = packBundle(new Map([['main.jsbundle', Buffer.from('x')]]), manifest);
    const damaged = Buffer.from(archive);
    damaged[0] = 'X'.charCodeAt(0);
    await expect(unpackBundle(damaged, join(root, 'otro'))).rejects.toThrow(/dañada/);
    // Nada quedó fuera del destino.
    expect((await readdir(root)).sort()).toEqual(['destino', 'otro']);
  });

  it('traduce las rutas de imágenes como `--assets-dest`', () => {
    expect(bundleAssetPath('/assets/src/img/logo@2x.png')).toBe('assets/src/img/logo@2x.png');
    expect(bundleAssetPath('/assets/../../shared/logo.png')).toBe('assets/__shared/logo.png');
    expect(bundleAssetPath('/assets/%2E%2E/%2E%2E/etc/passwd')).toBe('assets/__etc/passwd');
    expect(bundleAssetPath('/otra/cosa.png')).toBeNull();
    expect(bundleAssetPath('/assets/..')).toBeNull();
    expect(bundleAssetPath('/assets/%ZZ')).toBeNull();
  });
});

describe('servidor del bundle, con HTTP de verdad', () => {
  const freePort = () =>
    new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => {
          resolve(typeof address === 'object' && address !== null ? address.port : 0);
        });
      });
    });

  it('responde como Metro lo justo para la app y nada más', async () => {
    const bundle = await unpackBundle(
      packBundle(
        new Map([
          ['main.jsbundle', Buffer.from('console.log("hola");')],
          ['assets/src/img/logo@2x.png', Buffer.from('png')],
        ]),
        manifest,
      ),
      join(root, 'abierto'),
    );
    const port = await freePort();
    const requests: string[] = [];
    const server = await startBundleServer(bundle, port, (kind, path) => {
      requests.push(`${kind} ${path}`);
    });
    server.setProjectRoot('/ruta/de/la/app');
    const url = (path: string) => `http://127.0.0.1:${String(port)}${path}`;
    try {
      const status = await fetch(url('/status'));
      expect(await status.text()).toBe('packager-status:running');
      expect(status.headers.get('x-react-native-project-root')).toBe('/ruta/de/la/app');

      const js = await fetch(
        url('/index.bundle?platform=ios&dev=true&lazy=true&minify=false&app=com.ejemplo'),
      );
      expect(js.status).toBe(200);
      expect(js.headers.get('content-type')).toContain('application/javascript');
      expect(await js.text()).toBe('console.log("hola");');

      const image = await fetch(url('/assets/src/img/logo@2x.png?platform=ios&hash=abc'));
      expect(image.headers.get('content-type')).toBe('image/png');
      expect(await image.text()).toBe('png');

      for (const path of ['/hot', '/assets/../code-mill-bundle.json', '/main.jsbundle']) {
        expect((await fetch(url(path))).status).toBe(404);
      }
      expect((await fetch(url('/symbolicate'), { method: 'POST', body: '{}' })).status).toBe(404);

      // Mientras se reinstala el base, el bundle no se sirve.
      server.setServing(false);
      expect((await fetch(url('/index.bundle'))).status).toBe(404);
      expect((await fetch(url('/status'))).status).toBe(200);
    } finally {
      await server.stop();
    }
    expect(requests).toContain('bundle /index.bundle');
    expect(requests).toContain('missing /hot');
    await expect(fetch(url('/status'))).rejects.toThrow();
  });

  it('falla si el puerto ya está ocupado', async () => {
    const bundle = await unpackBundle(
      packBundle(new Map([['main.jsbundle', Buffer.from('x')]]), manifest),
      join(root, 'abierto'),
    );
    const port = await freePort();
    const first = await startBundleServer(bundle, port);
    try {
      await expect(startBundleServer(bundle, port)).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await first.stop();
    }
  });
});
