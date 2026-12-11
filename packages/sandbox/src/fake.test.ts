import { describe, expect, it } from 'vitest';
import { FakeSandboxDriver } from './fake.js';

const spec = (name: string) => ({
  name,
  engine: 'claude' as const,
  repoDir: '/tmp/repo',
  memory: '4g',
  cpus: 2,
  allowedNetworkHosts: [],
});

describe('FakeSandboxDriver', () => {
  it('crea, lista, ejecuta con salida en flujo y elimina', async () => {
    const driver = new FakeSandboxDriver();
    await driver.create(spec('cm-1'));
    expect(await driver.list()).toEqual([{ name: 'cm-1', status: 'running' }]);

    const chunks: string[] = [];
    const result = await driver.exec('cm-1', ['motor', '--flag'], {
      onStdout: (chunk) => chunks.push(chunk),
    });
    expect(result.exitCode).toBe(0);
    expect(chunks).toEqual(['preparando\n', 'trabajando\n', 'listo\n']);

    await driver.remove('cm-1');
    expect(await driver.list()).toEqual([]);
    expect(driver.calls).toEqual(['create cm-1', 'exec cm-1 motor', 'remove cm-1']);
  });

  it('eliminar el sandbox corta la ejecución en curso con código 137', async () => {
    const driver = new FakeSandboxDriver({
      script: async ({ stdout, sleep }) => {
        stdout('empiezo\n');
        await sleep(60_000);
        stdout('nunca llego\n');
        return 0;
      },
    });
    await driver.create(spec('cm-2'));
    const chunks: string[] = [];
    const running = driver.exec('cm-2', ['motor'], { onStdout: (chunk) => chunks.push(chunk) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    await driver.remove('cm-2');

    expect(await running).toEqual({ exitCode: 137 });
    expect(chunks).toEqual(['empiezo\n']);
  });

  it('eliminar uno que no existe no falla, y ejecutar en uno que no existe devuelve 125', async () => {
    const driver = new FakeSandboxDriver();
    await expect(driver.remove('cm-nada')).resolves.toBeUndefined();
    expect(await driver.exec('cm-nada', ['motor'])).toEqual({ exitCode: 125 });
  });

  it('no deja crear dos con el mismo nombre', async () => {
    const driver = new FakeSandboxDriver();
    await driver.create(spec('cm-3'));
    await expect(driver.create(spec('cm-3'))).rejects.toThrow(/ya existe/);
  });

  it('la credencial de un motor se registra aunque el sandbox no exista, sobrevive a eliminarlo y no queda en el historial', async () => {
    const driver = new FakeSandboxDriver();
    const credential = { service: 'anthropic' as const, value: 'cred-inventada-0001' };
    await driver.setEngineCredential('cm-nunca-creado', credential);
    await driver.create(spec('cm-5'));
    await driver.setEngineCredential('cm-5', credential);
    await driver.remove('cm-5');
    expect(await driver.secretScopes()).toEqual(['cm-nunca-creado', 'cm-5']);
    expect(driver.calls.join(' ')).not.toContain(credential.value);
    await driver.clearSecrets('cm-5');
    await driver.clearSecrets('cm-nunca-creado');
    expect(await driver.secretScopes()).toEqual([]);
  });

  it('devuelve el código de salida del guion', async () => {
    const driver = new FakeSandboxDriver({ script: () => Promise.resolve(3) });
    await driver.create(spec('cm-4'));
    expect(await driver.exec('cm-4', ['motor'])).toEqual({ exitCode: 3 });
  });
});
