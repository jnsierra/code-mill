import {
  skillDetailResponseSchema,
  skillListResponseSchema,
  skillSaveResponseSchema,
  skillVersionContentSchema,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { agentVersionSkills, agentVersions, agents, auditLog, skillFiles, skillVersions, skills } =
  schema;

let ctx: TestContext;
let admin: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let counter = 0;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
  operador = await ctx.loginAs('operador');
  lector = await ctx.loginAs('lector');
});

afterAll(async () => {
  await ctx.destroy();
});

const nextName = () => `skill-${(counter += 1)}`;
const md = (name: string, body = 'Haz esto.', description = 'Sirve para probar.') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`;
const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64');

async function createSkill(
  name = nextName(),
  files: { path: string; contentBase64: string }[] = [],
) {
  const response = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/skills`,
    payload: { skillMd: md(name), files },
  });
  expect(response.statusCode, response.body).toBe(201);
  return skillSaveResponseSchema.parse(response.json()).skill;
}

function saveVersion(id: string, payload: Record<string, unknown>) {
  return admin.request({ method: 'POST', url: `${ctx.projectApi}/skills/${id}/versions`, payload });
}

async function detail(id: string) {
  const response = await lector.request({ method: 'GET', url: `${ctx.projectApi}/skills/${id}` });
  expect(response.statusCode, response.body).toBe(200);
  return skillDetailResponseSchema.parse(response.json());
}

function importZip(entries: Record<string, string | Uint8Array>, session = admin) {
  const data = zipSync(
    Object.fromEntries(Object.entries(entries).map(([path, value]) => [path, Buffer.from(value)])),
  );
  return session.request({
    method: 'POST',
    url: `${ctx.projectApi}/skills/import`,
    payload: Buffer.from(data),
    headers: { 'content-type': 'application/zip' },
  });
}

function audit(entityId: string) {
  return ctx.database.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(auditLog.id);
}

describe('crear y versionar', () => {
  it('crea la versión 1 con nombre y descripción del frontmatter', async () => {
    const name = nextName();
    const skill = await createSkill(name, [
      { path: 'scripts/run.sh', contentBase64: b64('echo hola\n') },
    ]);
    const data = await detail(skill.id);

    expect(data.skill).toMatchObject({ name, description: 'Sirve para probar.' });
    expect(data.versions.map((version) => version.version)).toEqual([1]);
    expect(data.versions[0]).toMatchObject({ createdByEmail: admin.user.email, fileCount: 1 });
    expect(data.current.files).toMatchObject([
      { path: 'scripts/run.sh', sizeBytes: 10, text: 'echo hola\n' },
    ]);
  });

  it('cada guardado crea una versión nueva y la anterior queda intacta', async () => {
    const name = nextName();
    const skill = await createSkill(name, [{ path: 'notas.txt', contentBase64: b64('uno') }]);

    const saved = await saveVersion(skill.id, {
      skillMd: md(name, 'Haz esto otro.', 'Descripción nueva.'),
      files: [{ path: 'notas.txt' }, { path: 'extra.txt', contentBase64: b64('dos') }],
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(skillSaveResponseSchema.parse(saved.json())).toMatchObject({
      version: 2,
      created: false,
    });

    const data = await detail(skill.id);
    expect(data.skill.description).toBe('Descripción nueva.');
    expect(data.versions.map((version) => version.version)).toEqual([2, 1]);
    // "notas.txt" no traía contenido: se copió de la versión vigente.
    expect(data.current.files.map((file) => [file.path, file.text])).toEqual([
      ['extra.txt', 'dos'],
      ['notas.txt', 'uno'],
    ]);

    const first = skillVersionContentSchema.parse(
      (
        await lector.request({
          method: 'GET',
          url: `${ctx.projectApi}/skills/${skill.id}/versions/1`,
        })
      ).json(),
    );
    expect(first.skillMd).toBe(md(name));
    expect(first.files.map((file) => file.path)).toEqual(['notas.txt']);
  });

  it('quitar un adjunto es no enviarlo', async () => {
    const name = nextName();
    const skill = await createSkill(name, [{ path: 'a.txt', contentBase64: b64('a') }]);
    await saveVersion(skill.id, { skillMd: md(name), files: [] });

    expect((await detail(skill.id)).current.files).toHaveLength(0);
  });

  it('guardar sin cambios responde 409 y no crea versión', async () => {
    const name = nextName();
    const skill = await createSkill(name, [{ path: 'a.txt', contentBase64: b64('a') }]);
    const response = await saveVersion(skill.id, { skillMd: md(name), files: [{ path: 'a.txt' }] });

    expect(response.statusCode).toBe(409);
    expect((await detail(skill.id)).versions).toHaveLength(1);
  });

  it('restaurar crea una versión nueva con el contenido de la anterior', async () => {
    const name = nextName();
    const skill = await createSkill(name, [{ path: 'a.txt', contentBase64: b64('original') }]);
    await saveVersion(skill.id, { skillMd: md(name, 'Cambiada.'), files: [] });

    const restored = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills/${skill.id}/restore`,
      payload: { version: 1 },
    });
    expect(restored.statusCode, restored.body).toBe(201);

    const data = await detail(skill.id);
    expect(data.versions.map((version) => version.version)).toEqual([3, 2, 1]);
    expect(data.current.skillMd).toBe(md(name));
    expect(data.current.files.map((file) => file.text)).toEqual(['original']);
    expect((await audit(skill.id)).at(-1)).toMatchObject({
      action: 'skill.restore',
      details: { version: 3, restoredFrom: 1 },
    });
  });

  it('dos guardados simultáneos no repiten número de versión', async () => {
    const name = nextName();
    const skill = await createSkill(name);
    const results = await Promise.all(
      ['uno', 'dos', 'tres'].map((body) => saveVersion(skill.id, { skillMd: md(name, body) })),
    );

    expect(results.map((response) => response.statusCode)).toEqual([201, 201, 201]);
    expect((await detail(skill.id)).versions.map((version) => version.version)).toEqual([
      4, 3, 2, 1,
    ]);
  });

  it('audita crear y editar con la lista de archivos, sin su contenido', async () => {
    const name = nextName();
    const skill = await createSkill(name, [
      { path: 'secreto.txt', contentBase64: b64('CONTENIDO-PRIVADO') },
    ]);
    await saveVersion(skill.id, { skillMd: md(name, 'Otra.'), files: [{ path: 'secreto.txt' }] });

    const entries = await audit(skill.id);
    expect(entries.map((entry) => [entry.action, entry.details.version])).toEqual([
      ['skill.create', 1],
      ['skill.update', 2],
    ]);
    expect(entries[0]?.details).toMatchObject({ name, files: ['secreto.txt'] });
    expect(JSON.stringify(entries)).not.toContain('CONTENIDO-PRIVADO');
  });
});

describe('validación', () => {
  it.each([
    ['sin frontmatter', '# Hola\n'],
    ['sin name', '---\ndescription: algo\n---\n'],
    ['sin description', '---\nname: algo\n---\n'],
    ['name con mayúsculas', '---\nname: Mi Skill\ndescription: algo\n---\n'],
    ['name con ruta', '---\nname: ../otra\ndescription: algo\n---\n'],
  ])('rechaza SKILL.md %s', async (_name, skillMd) => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills`,
      payload: { skillMd },
    });

    expect(response.statusCode, response.body).toBe(400);
  });

  it.each([
    '../fuera.txt',
    'a/../../fuera.txt',
    '/etc/passwd',
    'carpeta\\archivo.txt',
    'a//b.txt',
    './a.txt',
    'SKILL.md',
    'skill.md',
    '-rf',
    'con espacio.txt',
    'nulo\u0000.txt',
    '',
  ])('rechaza el adjunto con ruta %j', async (path) => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills`,
      payload: { skillMd: md(nextName()), files: [{ path, contentBase64: b64('x') }] },
    });

    expect(response.statusCode, response.body).toBe(400);
  });

  it('rechaza rutas repetidas aunque cambien las mayúsculas', async () => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills`,
      payload: {
        skillMd: md(nextName()),
        files: [
          { path: 'Notas.txt', contentBase64: b64('a') },
          { path: 'notas.txt', contentBase64: b64('b') },
        ],
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it('rechaza un adjunto mayor que el límite', async () => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills`,
      payload: {
        skillMd: md(nextName()),
        files: [{ path: 'grande.bin', contentBase64: b64(new Uint8Array(2 * 1024 * 1024 + 1)) }],
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: string }>().error).toContain('tamaño máximo');
  });

  it('no deja crear dos skills con el mismo nombre ni renombrar al editar', async () => {
    const name = nextName();
    const skill = await createSkill(name);

    const duplicate = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills`,
      payload: { skillMd: md(name, 'x') },
    });
    expect(duplicate.statusCode).toBe(409);

    const renamed = await saveVersion(skill.id, { skillMd: md('otro-nombre') });
    expect(renamed.statusCode).toBe(400);
    expect(renamed.json<{ error: string }>().error).toContain('no se renombra');
  });

  it('un adjunto sin contenido que no existía es un error', async () => {
    const name = nextName();
    const skill = await createSkill(name);
    const response = await saveVersion(skill.id, {
      skillMd: md(name, 'x'),
      files: [{ path: 'fantasma.txt' }],
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('importar y exportar', () => {
  it('exportar, borrar y volver a importar deja la skill igual', async () => {
    const name = nextName();
    const binary = new Uint8Array([0, 255, 1, 254, 0, 128, 10, 13]);
    const skill = await createSkill(name, [
      { path: 'scripts/run.sh', contentBase64: b64('#!/bin/sh\necho hola\n') },
      { path: 'datos/imagen.bin', contentBase64: b64(binary) },
    ]);
    await saveVersion(skill.id, {
      skillMd: md(name, 'Segunda versión.\r\nCon salto de Windows y eñe: ñ.'),
      files: [{ path: 'scripts/run.sh' }, { path: 'datos/imagen.bin' }],
    });
    const before = (await detail(skill.id)).current;

    const exported = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/skills/${skill.id}/export`,
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers['content-type']).toBe('application/zip');
    expect(exported.headers['content-disposition']).toBe(`attachment; filename="${name}-v2.zip"`);
    expect(Object.keys(unzipSync(exported.rawPayload)).sort()).toEqual([
      `${name}/SKILL.md`,
      `${name}/datos/imagen.bin`,
      `${name}/scripts/run.sh`,
    ]);

    const deleted = await admin.request({
      method: 'DELETE',
      url: `${ctx.projectApi}/skills/${skill.id}`,
    });
    expect(deleted.statusCode).toBe(204);
    expect(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/skills/${skill.id}` }))
        .statusCode,
    ).toBe(404);

    const imported = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills/import`,
      payload: exported.rawPayload,
      headers: { 'content-type': 'application/zip' },
    });
    expect(imported.statusCode, imported.body).toBe(201);
    const result = skillSaveResponseSchema.parse(imported.json());
    expect(result).toMatchObject({ version: 1, created: true });

    const after = (await detail(result.skill.id)).current;
    expect(after.skillMd).toBe(before.skillMd);
    expect(after.files.map(({ path, sizeBytes, sha256 }) => ({ path, sizeBytes, sha256 }))).toEqual(
      before.files.map(({ path, sizeBytes, sha256 }) => ({ path, sizeBytes, sha256 })),
    );
    const [stored] = await ctx.database.db
      .select({ content: skillFiles.content })
      .from(skillFiles)
      .innerJoin(skillVersions, eq(skillVersions.id, skillFiles.skillVersionId))
      .where(eq(skillVersions.skillId, result.skill.id))
      .orderBy(skillFiles.path);
    expect(new Uint8Array(stored?.content ?? [])).toEqual(binary);

    expect((await audit(skill.id)).at(-1)).toMatchObject({ action: 'skill.delete' });
    expect((await audit(result.skill.id)).map((entry) => entry.action)).toEqual(['skill.import']);
  });

  it('exporta una versión anterior si se pide', async () => {
    const name = nextName();
    const skill = await createSkill(name);
    await saveVersion(skill.id, { skillMd: md(name, 'Nueva.') });
    const exported = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/skills/${skill.id}/export?version=1`,
    });

    const entries = unzipSync(exported.rawPayload);
    expect(Buffer.from(entries[`${name}/SKILL.md`] ?? []).toString()).toBe(md(name));
  });

  it('acepta SKILL.md en la raíz del zip e ignora la basura de macOS', async () => {
    const name = nextName();
    const response = await importZip({
      'SKILL.md': md(name),
      'ref/guia.md': '# guía',
      '__MACOSX/._SKILL.md': 'x',
      '.DS_Store': 'x',
    });

    expect(response.statusCode, response.body).toBe(201);
    const id = skillSaveResponseSchema.parse(response.json()).skill.id;
    expect((await detail(id)).current.files.map((file) => file.path)).toEqual(['ref/guia.md']);
  });

  it('importar una skill que ya existe crea una versión nueva', async () => {
    const name = nextName();
    const skill = await createSkill(name);
    const response = await importZip({ [`${name}/SKILL.md`]: md(name, 'Importada.') });

    expect(skillSaveResponseSchema.parse(response.json())).toMatchObject({
      version: 2,
      created: false,
      skill: { id: skill.id },
    });
  });

  it.each([
    [
      'sube con ..',
      (name: string) => ({ [`${name}/SKILL.md`]: md(name), [`${name}/../../etc/cron.d/x`]: 'x' }),
    ],
    ['.. en la raíz', (name: string) => ({ 'SKILL.md': md(name), '../fuera.txt': 'x' })],
    ['ruta absoluta', (name: string) => ({ 'SKILL.md': md(name), '/etc/passwd': 'x' })],
    [
      'separador de Windows',
      (name: string) => ({ 'SKILL.md': md(name), 'a\\..\\..\\fuera.txt': 'x' }),
    ],
    ['unidad de Windows', (name: string) => ({ 'SKILL.md': md(name), 'C:/Windows/x.dll': 'x' })],
    ['nombre que parece opción', (name: string) => ({ 'SKILL.md': md(name), '--help': 'x' })],
  ])('rechaza entero un zip con rutas maliciosas: %s', async (_case, build) => {
    const name = nextName();
    const response = await importZip(build(name));

    expect(response.statusCode, response.body).toBe(400);
    expect(response.json<{ error: string }>().error).toContain('Ruta no admitida');
    // No quedó nada a medias.
    expect(await ctx.database.db.select().from(skills).where(eq(skills.name, name))).toHaveLength(
      0,
    );
  });

  it('rechaza un zip sin SKILL.md, uno vacío y bytes que no son zip', async () => {
    expect((await importZip({ 'otra.md': 'x' })).statusCode).toBe(400);
    expect((await importZip({})).statusCode).toBe(400);
    const garbage = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills/import`,
      payload: Buffer.from('esto no es un zip'),
      headers: { 'content-type': 'application/zip' },
    });
    expect(garbage.statusCode).toBe(400);
  });

  it('rechaza un zip que al descomprimir pasa del límite (bomba)', async () => {
    const name = nextName();
    const response = await importZip({
      'SKILL.md': md(name),
      // 3 MiB de ceros se comprimen a unos pocos KB.
      'bomba.bin': new Uint8Array(3 * 1024 * 1024),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: string }>().error).toContain('tamaño máximo');
  });
});

describe('agentes que usan una skill', () => {
  it('muestra los agentes cuya versión vigente la usa y no deja borrarla', async () => {
    const used = await createSkill();
    const old = await createSkill();
    await saveVersion(used.id, { skillMd: md(used.name, 'v2') });
    const [v1] = await ctx.database.db
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, used.id))
      .orderBy(skillVersions.version);

    const { db } = ctx.database;
    const [agent] = await db
      .insert(agents)
      .values({ projectId: ctx.projectId, name: `agente-${used.name}` })
      .returning();
    const base = {
      agentId: agent?.id ?? '',
      engine: 'claude' as const,
      model: 'sonnet',
      rolePrompt: 'x',
      maxDurationSeconds: 60,
      maxTurns: 5,
    };
    const [first] = await db
      .insert(agentVersions)
      .values({ ...base, version: 1 })
      .returning();
    const [second] = await db
      .insert(agentVersions)
      .values({ ...base, version: 2 })
      .returning();
    // La versión 1 del agente usaba "old"; la vigente usa "used" fijada en su versión 1.
    await db.insert(agentVersionSkills).values([
      { agentVersionId: first?.id ?? '', skillId: old.id, skillVersionId: null },
      { agentVersionId: second?.id ?? '', skillId: used.id, skillVersionId: v1?.id ?? null },
    ]);

    expect((await detail(used.id)).agents).toEqual([
      { agentId: agent?.id, agentName: agent?.name, agentVersion: 2, pinnedVersion: 1 },
    ]);
    expect((await detail(old.id)).agents).toEqual([]);

    const list = skillListResponseSchema.parse(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/skills` })).json(),
    );
    expect(list.skills.find((skill) => skill.id === used.id)).toMatchObject({
      latestVersion: 2,
      agentCount: 1,
    });
    expect(list.skills.find((skill) => skill.id === old.id)).toMatchObject({ agentCount: 0 });

    // Ni la que usa la versión vigente ni la que usó una versión anterior se pueden borrar.
    for (const skill of [used, old]) {
      const response = await admin.request({
        method: 'DELETE',
        url: `${ctx.projectApi}/skills/${skill.id}`,
      });
      expect(response.statusCode).toBe(409);
      expect(
        (await lector.request({ method: 'GET', url: `${ctx.projectApi}/skills/${skill.id}` }))
          .statusCode,
      ).toBe(200);
    }
  });
});

describe('permisos de skills', () => {
  it('operador y lector consultan y exportan, pero no cambian nada', async () => {
    const skill = await createSkill();
    for (const session of [operador, lector]) {
      for (const url of [
        `${ctx.projectApi}/skills`,
        `${ctx.projectApi}/skills/${skill.id}`,
        `${ctx.projectApi}/skills/${skill.id}/versions/1`,
        `${ctx.projectApi}/skills/${skill.id}/export`,
      ]) {
        expect((await session.request({ method: 'GET', url })).statusCode, url).toBe(200);
      }
      const attempts = [
        { method: 'POST', url: `${ctx.projectApi}/skills`, payload: { skillMd: md(nextName()) } },
        {
          method: 'POST',
          url: `${ctx.projectApi}/skills/${skill.id}/versions`,
          payload: { skillMd: md(skill.name, 'x') },
        },
        {
          method: 'POST',
          url: `${ctx.projectApi}/skills/${skill.id}/restore`,
          payload: { version: 1 },
        },
        { method: 'DELETE', url: `${ctx.projectApi}/skills/${skill.id}` },
      ] as const;
      for (const attempt of attempts) {
        expect(
          (await session.request(attempt)).statusCode,
          `${attempt.method} ${attempt.url}`,
        ).toBe(403);
      }
      expect((await importZip({ 'SKILL.md': md(nextName()) }, session)).statusCode).toBe(403);
    }
    expect((await detail(skill.id)).versions).toHaveLength(1);
  });

  it('importar sin token CSRF responde 403', async () => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills/import`,
      payload: Buffer.from(zipSync({ 'SKILL.md': Buffer.from(md(nextName())) })),
      headers: { 'content-type': 'application/zip' },
      csrf: false,
    });

    expect(response.statusCode).toBe(403);
  });
});
