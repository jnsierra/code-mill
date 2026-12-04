import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ControlPlaneError, HttpControlPlane, RunNotOwnedError } from './control-plane.js';

/*
 * La descarga de un archivo de insumo contra un servidor HTTP de verdad, en el propio equipo:
 * es la única llamada del runner que recibe bytes y no JSON.
 */

const RUN = '00000000-0000-4000-8000-000000000001';
const FILE = '10000000-0000-4000-8000-000000000001';
let server: Server;
let controlPlane: HttpControlPlane;
const seen: { url: string; authorization: string | undefined }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push({ url: request.url ?? '', authorization: request.headers.authorization });
    const which = request.url?.split('/').pop();
    if (which === FILE) {
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': 6,
      });
      response.end(Buffer.from([0, 1, 2, 250, 251, 252]));
    } else if (which === 'sin-cabecera') {
      // Sin `content-length`: el tope se aplica igual, al leer.
      response.writeHead(200, { 'transfer-encoding': 'chunked' });
      response.write(Buffer.alloc(40));
      response.end(Buffer.alloc(40));
    } else if (which === 'ajena') {
      response.writeHead(409, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'Esta ejecución ya no está asignada a este runner' }));
    } else {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'Ese archivo no es un insumo de esta ejecución' }));
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  controlPlane = new HttpControlPlane(`http://127.0.0.1:${String(port)}`, 'cmr_prueba');
});

afterAll(async () => {
  await new Promise((resolve) => {
    server.close(resolve);
  });
});

describe('descargar un archivo de insumo', () => {
  it('pide el archivo con su token y devuelve los bytes tal cual', async () => {
    const content = await controlPlane.downloadInputFile(RUN, FILE, 1024);
    expect([...content]).toEqual([0, 1, 2, 250, 251, 252]);
    expect(seen.at(-1)).toEqual({
      url: `/api/runner/runs/${RUN}/input-files/${FILE}`,
      authorization: 'Bearer cmr_prueba',
    });
  });

  it('rechaza un archivo que pesa más que el tope, lo diga la cabecera o no', async () => {
    await expect(controlPlane.downloadInputFile(RUN, FILE, 5)).rejects.toThrow(
      'el archivo pesa 6 bytes y el máximo es 5',
    );
    await expect(controlPlane.downloadInputFile(RUN, 'sin-cabecera', 50)).rejects.toThrow(
      'el archivo pesa más de 50 bytes',
    );
    expect((await controlPlane.downloadInputFile(RUN, 'sin-cabecera', 80)).length).toBe(80);
  });

  it('un 404 es un error con el motivo, y un 409 significa que la ejecución ya no es suya', async () => {
    await expect(controlPlane.downloadInputFile(RUN, 'otro', 1024)).rejects.toEqual(
      new ControlPlaneError(404, 'Ese archivo no es un insumo de esta ejecución'),
    );
    await expect(controlPlane.downloadInputFile(RUN, 'ajena', 1024)).rejects.toBeInstanceOf(
      RunNotOwnedError,
    );
  });
});
