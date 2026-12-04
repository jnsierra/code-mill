import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGitAccounts } from './git-accounts.js';

describe('archivo de cuentas de git (RUNNER_GIT_ACCOUNTS)', () => {
  let root: string;
  let key: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-cuentas-'));
    key = join(root, 'id_banco');
    await writeFile(key, 'no es una llave: solo tiene que existir');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const load = async (content: unknown) => {
    const file = join(root, 'cuentas.json');
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
    return loadGitAccounts(file);
  };

  it('lee los perfiles por nombre; un nombre que es propiedad de Object no encuentra nada', async () => {
    const accounts = await load({ accounts: { banco: { sshKey: key } } });
    expect([...accounts]).toEqual([['banco', { sshKey: key }]]);
    expect(accounts.get('constructor')).toBeUndefined();
  });

  it.each([
    ['JSON roto', '{'],
    ['sin accounts', {}],
    ['clave desconocida', { accounts: {}, otra: 1 }],
    ['campo desconocido en un perfil', { accounts: { banco: { sshKey: '/x', token: 'y' } } }],
    ['nombre inválido', { accounts: { '-banco': { sshKey: '/x' } } }],
    ['ruta relativa', { accounts: { banco: { sshKey: 'id_banco' } } }],
    ['ruta con salto de línea', { accounts: { banco: { sshKey: '/a\nb' } } }],
    ['llave que no existe', { accounts: { banco: { sshKey: '/no/existe/id' } } }],
  ])('rechaza el archivo con %s', async (_label, content) => {
    await expect(load(content)).rejects.toThrow();
  });
});
