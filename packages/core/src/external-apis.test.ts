import { describe, expect, it } from 'vitest';
import {
  agentParametersSchema,
  externalApiNetworkProblems,
  externalApiSkillProblems,
  externalApisSchema,
  runnerExternalApiSchema,
} from './external-apis.js';
import { buildRunPrompt } from './prompt.js';

const SECRET = '11111111-1111-4111-8111-111111111111';
const SKILL = '22222222-2222-4222-8222-222222222222';
const api = (over: Record<string, unknown> = {}) => ({
  name: 'figma',
  host: 'api.figma.com',
  header: 'X-Figma-Token',
  secretId: SECRET,
  env: 'FIGMA_TOKEN',
  skillId: SKILL,
  ...over,
});
const problems = (value: unknown): string[] => {
  const result = externalApisSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe('APIs externas de una versión', () => {
  it('acepta una API y la deja en orden por nombre, con el host en minúsculas', () => {
    const parsed = externalApisSchema.parse([
      api({ name: 'zeta', env: 'ZETA_KEY', host: 'API.Zeta.io' }),
      api(),
    ]);
    expect(parsed.map((item) => item.name)).toEqual(['figma', 'zeta']);
    expect(parsed[1]?.host).toBe('api.zeta.io');
  });

  it.each([
    ['https://api.figma.com'],
    ['*.figma.com'],
    ['api.figma.com:8443'],
    ['api.figma.com/v1'],
    ['localhost'],
    ['-x.example.com'],
    ['--help'],
  ])('rechaza el host %s', (host) => {
    expect(problems([api({ host })]).join(' ')).toMatch(/Host inválido/);
  });

  it.each([['api.anthropic.com'], ['claude.ai'], ['api.openai.com'], ['chatgpt.com']])(
    'rechaza el host de un motor: %s',
    (host) => {
      expect(problems([api({ host })]).join(' ')).toMatch(/motor/);
    },
  );

  it.each([
    ['PATH'],
    ['HOME'],
    ['ANTHROPIC_API_KEY'],
    ['OPENAI_API_KEY'],
    ['GIT_SSH_COMMAND'],
    ['HTTPS_PROXY'],
    ['LD_PRELOAD'],
    ['NODE_OPTIONS'],
  ])('rechaza la variable reservada %s', (env) => {
    expect(problems([api({ env })]).join(' ')).toMatch(/reservada/);
  });

  it.each([['figma_token'], ['1TOKEN'], ['A=B'], ['-e'], ['A B']])(
    'rechaza la variable mal formada %s',
    (env) => {
      expect(problems([api({ env })]).join(' ')).toMatch(/Variable inválida/);
    },
  );

  it('rechaza encabezados que no se pueden fijar o con caracteres raros', () => {
    expect(problems([api({ header: 'Host' })])).not.toEqual([]);
    expect(problems([api({ header: 'X-Key: a' })])).not.toEqual([]);
  });

  it('rechaza nombres, variables y destinos repetidos, y más de cinco', () => {
    expect(problems([api(), api({ env: 'OTRA', header: 'X-Otro' })]).join(' ')).toMatch(
      /"figma" está repetida/,
    );
    expect(problems([api(), api({ name: 'otra', header: 'X-Otro' })]).join(' ')).toMatch(
      /FIGMA_TOKEN está repetida/,
    );
    expect(problems([api(), api({ name: 'otra', env: 'OTRA' })]).join(' ')).toMatch(
      /Dos APIs usan el encabezado/,
    );
    const six = Array.from({ length: 6 }, (_, i) =>
      api({ name: `api${String(i)}`, env: `VAR_${String(i)}`, header: `X-K${String(i)}` }),
    );
    expect(problems(six)).not.toEqual([]);
  });

  it('dice qué API tiene una skill que no está asignada', () => {
    expect(externalApiSkillProblems([api()], [SKILL])).toEqual([]);
    expect(externalApiSkillProblems([api()], [])).toEqual(['figma']);
  });

  it('dice qué host falta en la lista de red del proyecto', () => {
    expect(externalApiNetworkProblems([api()], ['api.figma.com'])).toEqual([]);
    expect(externalApiNetworkProblems([api()], ['*.figma.com'])).toEqual([]);
    expect(externalApiNetworkProblems([api()], ['figma.com'])).toEqual([
      { name: 'figma', host: 'api.figma.com' },
    ]);
  });

  it('el valor para el runner: ocho caracteres o más y una sola línea', () => {
    const base = {
      name: 'figma',
      host: 'api.figma.com',
      header: 'X-Figma-Token',
      env: 'FIGMA_TOKEN',
    };
    expect(runnerExternalApiSchema.safeParse({ ...base, value: 'figd_12345678' }).success).toBe(
      true,
    );
    expect(runnerExternalApiSchema.safeParse({ ...base, value: 'corto' }).success).toBe(false);
    expect(
      runnerExternalApiSchema.safeParse({ ...base, value: 'linea-uno\nlinea-dos' }).success,
    ).toBe(false);
  });
});

describe('parámetros de una versión', () => {
  it('los ordena por nombre y rechaza repetidos, saltos de línea y nombres raros', () => {
    expect(
      agentParametersSchema.parse([
        { name: 'sitio_jira', value: ' banco.atlassian.net ' },
        { name: 'equipo', value: 'DA' },
      ]),
    ).toEqual([
      { name: 'equipo', value: 'DA' },
      { name: 'sitio_jira', value: 'banco.atlassian.net' },
    ]);
    const bad = (value: unknown) => agentParametersSchema.safeParse(value).success;
    expect(
      bad([
        { name: 'a', value: 'x' },
        { name: 'a', value: 'y' },
      ]),
    ).toBe(false);
    expect(bad([{ name: 'a', value: 'uno\ndos' }])).toBe(false);
    expect(bad([{ name: 'Sitio', value: 'x' }])).toBe(false);
    expect(bad([{ name: 'a', value: '' }])).toBe(false);
  });

  it('van al prompt después del rol y antes del pedido; sin parámetros el prompt no cambia', () => {
    const parts = { rolePrompt: 'Eres un agente.', instruction: 'Haz algo.' };
    const plain = buildRunPrompt(parts);
    expect(buildRunPrompt({ ...parts, parameters: [] })).toBe(plain);

    const withParameters = buildRunPrompt({
      ...parts,
      parameters: [{ name: 'sitio_jira', value: 'banco.atlassian.net' }],
    });
    expect(withParameters.startsWith('Eres un agente.\n\nParámetros del agente')).toBe(true);
    const at = withParameters.indexOf('- sitio_jira: banco.atlassian.net');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(withParameters.indexOf('<pedido>'));
    expect(withParameters.endsWith('</pedido>')).toBe(true);
  });
});
