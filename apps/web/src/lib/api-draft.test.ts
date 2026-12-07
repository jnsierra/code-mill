import { describe, expect, it } from 'vitest';
import {
  apiDraftProblems,
  apiDraftToInput,
  apiUsageExample,
  canonicalApis,
  canonicalParameters,
  emptyApiDraft,
  parameterProblems,
  parametersToInput,
  type ApiDraft,
} from './api-draft.js';

const SECRET = '11111111-1111-4111-8111-111111111111';
const SKILL = '22222222-2222-4222-8222-222222222222';
const figma: ApiDraft = {
  name: 'figma',
  host: 'api.figma.com',
  header: 'X-Figma-Token',
  secretId: SECRET,
  env: 'FIGMA_TOKEN',
  skillId: SKILL,
};

describe('borrador de APIs externas', () => {
  it('una API completa, con su skill asignada, no tiene problemas', () => {
    expect(apiDraftProblems([figma], [SKILL])).toEqual([]);
  });

  it('una recién agregada dice todo lo que falta', () => {
    expect(apiDraftProblems([emptyApiDraft()], [])).toEqual([
      'API 1: falta el nombre',
      'API 1: falta el host',
      'API 1: falta la variable',
      'API 1: elige el secreto',
      'API 1: elige la skill que la usa',
    ]);
  });

  it('avisa si la skill elegida dejó de estar asignada', () => {
    expect(apiDraftProblems([figma], [])).toEqual([
      'figma: la skill que la usa ya no está asignada al agente',
    ]);
  });

  it('aplica las reglas de core a cada campo y dice los repetidos', () => {
    const joined = (draft: Partial<ApiDraft>) =>
      apiDraftProblems([{ ...figma, ...draft }], [SKILL]).join(' | ');
    expect(joined({ host: 'https://api.figma.com' })).toMatch(/figma: Host inválido/);
    expect(joined({ host: 'api.anthropic.com' })).toMatch(/motor/);
    expect(joined({ env: 'PATH' })).toMatch(/reservada/);
    expect(joined({ env: 'figma_token' })).toMatch(/Variable inválida/);
    expect(apiDraftProblems([figma, figma], [SKILL]).join(' | ')).toMatch(
      /nombre está repetido.*FIGMA_TOKEN está repetida.*otra API ya usa/,
    );
  });

  it('recorta espacios, pasa el host a minúsculas y compara sin importar el orden', () => {
    const untidy = { ...figma, name: ' figma ', host: ' API.Figma.com ' };
    expect(apiDraftToInput(untidy)).toEqual(figma);
    const other = { ...figma, name: 'otra', env: 'OTRA', header: 'X-Otro' };
    expect(canonicalApis([untidy, other])).toBe(canonicalApis([other, figma]));
    expect(canonicalApis([figma])).not.toBe(canonicalApis([{ ...figma, skillId: SECRET }]));
  });

  it('muestra cómo se llama desde una skill, solo con la variable', () => {
    expect(apiUsageExample(figma)).toBe(
      'curl -H "X-Figma-Token: $FIGMA_TOKEN" https://api.figma.com/…',
    );
  });
});

describe('borrador de parámetros', () => {
  it('una fila vacía no se envía ni cuenta como cambio', () => {
    const rows = [
      { name: 'sitio_jira', value: ' banco.atlassian.net ' },
      { name: '', value: '' },
    ];
    expect(parametersToInput(rows)).toEqual([{ name: 'sitio_jira', value: 'banco.atlassian.net' }]);
    expect(canonicalParameters(rows)).toBe(canonicalParameters(rows.slice(0, 1)));
    expect(parameterProblems(rows)).toEqual([]);
  });

  it('dice lo que falta, lo repetido y lo que no admite core', () => {
    expect(parameterProblems([{ name: '', value: 'x' }])).toEqual(['Parámetro 1: falta el nombre']);
    expect(parameterProblems([{ name: 'equipo', value: '' }])).toEqual(['equipo: falta el valor']);
    expect(parameterProblems([{ name: 'Sitio', value: 'x' }]).join(' ')).toMatch(/inválido/);
    expect(
      parameterProblems([
        { name: 'a', value: 'x' },
        { name: 'a', value: 'y' },
      ]),
    ).toEqual(['a: está repetido']);
  });
});
