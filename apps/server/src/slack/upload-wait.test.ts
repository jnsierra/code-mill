import { describe, expect, it } from 'vitest';
import { uploadedFileIds, waitForFilesInThread, type ThreadFilesReader } from './upload-wait.js';

const target = {
  channel: 'C1',
  threadTs: '1700000000.000100',
  fileIds: ['F1', 'F2'],
  since: new Date('2026-12-04T14:31:41Z'),
};
const noSleep = () => Promise.resolve();

describe('uploadedFileIds', () => {
  it('lee los ids de la respuesta anidada de filesUploadV2', () => {
    const response = { ok: true, files: [{ ok: true, files: [{ id: 'F1' }, { id: 'F2' }] }] };
    expect(uploadedFileIds(response)).toEqual(['F1', 'F2']);
  });

  it('lee los ids de una respuesta plana y no los repite', () => {
    expect(uploadedFileIds({ files: [{ id: 'F1' }, { id: 'F1' }] })).toEqual(['F1']);
  });

  it('devuelve una lista vacía si la respuesta no trae archivos', () => {
    expect(uploadedFileIds({ ok: true })).toEqual([]);
    expect(uploadedFileIds(undefined)).toEqual([]);
  });
});

describe('waitForFilesInThread', () => {
  it('espera hasta que el hilo tiene un mensaje con todos los archivos', async () => {
    const queries: Parameters<ThreadFilesReader>[0][] = [];
    const answers = [
      { messages: [{}] },
      { messages: [{ files: [{ id: 'F1' }] }] },
      { messages: [{}, { files: [{ id: 'F1' }, { id: 'F2' }] }] },
    ];
    const read: ThreadFilesReader = (query) => {
      queries.push(query);
      return Promise.resolve(answers[queries.length - 1] ?? {});
    };

    await expect(waitForFilesInThread(read, target, { sleep: noSleep })).resolves.toBe('shown');
    expect(queries).toHaveLength(3);
    expect(queries[0]).toMatchObject({ channel: 'C1', ts: '1700000000.000100', limit: 100 });
    // Lee desde un minuto antes de la subida, no el hilo entero.
    expect(Number(queries[0]?.oldest)).toBe(target.since.getTime() / 1000 - 60);
  });

  it('se rinde al agotar el tiempo, sin fallar', async () => {
    let calls = 0;
    const read: ThreadFilesReader = () => {
      calls += 1;
      return Promise.resolve({ messages: [] });
    };

    await expect(
      waitForFilesInThread(read, target, { sleep: noSleep, intervalMs: 500, timeoutMs: 2000 }),
    ).resolves.toBe('timeout');
    expect(calls).toBe(4);
  });

  it('no consulta Slack si la subida no devolvió ids', async () => {
    let calls = 0;
    const read: ThreadFilesReader = () => {
      calls += 1;
      return Promise.resolve({});
    };

    await expect(waitForFilesInThread(read, { ...target, fileIds: [] })).resolves.toBe('no_ids');
    expect(calls).toBe(0);
  });

  it('si no puede leer el hilo, devuelve sin fallar', async () => {
    const read: ThreadFilesReader = () => Promise.reject(new Error('ratelimited'));

    await expect(waitForFilesInThread(read, target, { sleep: noSleep })).resolves.toBe(
      'unreadable',
    );
  });
});
