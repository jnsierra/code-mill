import {
  EXTERNAL_API_LIMITS,
  agentParameterSchema,
  externalApiSchema,
  type AgentParameter,
  type ExternalApi,
  type ExternalApiInput,
} from '@code-mill/core';

/*
 * Borrador de las APIs externas y de los parámetros de una versión de agente: lo que el
 * formulario edita, a medio llenar, sin React. Nada de aquí lleva el valor de un secreto: solo
 * su referencia (`secretId`).
 */

export interface ApiDraft {
  name: string;
  host: string;
  header: string;
  secretId: string;
  env: string;
  /** Skill de la versión que usa la API. Vacío: sin elegir. */
  skillId: string;
}

export interface ParameterDraft {
  name: string;
  value: string;
}

export function emptyApiDraft(): ApiDraft {
  return { name: '', host: '', header: 'Authorization', secretId: '', env: '', skillId: '' };
}

export function apiDraftFrom(api: ExternalApi): ApiDraft {
  return { ...api };
}

export function apiDraftToInput(draft: ApiDraft): ExternalApiInput {
  return {
    name: draft.name.trim(),
    host: draft.host.trim().toLowerCase(),
    header: draft.header.trim(),
    secretId: draft.secretId,
    env: draft.env.trim(),
    skillId: draft.skillId,
  };
}

/** Para saber si cambió algo, sin depender del orden. */
export function canonicalApis(drafts: readonly ApiDraft[]): string {
  return JSON.stringify(
    drafts
      .map(apiDraftToInput)
      .map((api) => [api.name, api.host, api.header, api.secretId, api.env, api.skillId])
      .sort(([a = ''], [b = '']) => a.localeCompare(b)),
  );
}

const PLACEHOLDER_ID = '00000000-0000-4000-8000-000000000000';

/**
 * Problemas que se pueden decir antes de enviar; el servidor vuelve a validar todo. Las reglas de
 * cada campo son las de `core`; aquí se suma lo que falta por elegir y que la skill siga
 * asignada en el borrador.
 */
export function apiDraftProblems(
  drafts: readonly ApiDraft[],
  assignedSkillIds: readonly string[],
): string[] {
  const problems: string[] = [];
  if (drafts.length > EXTERNAL_API_LIMITS.maxApis) {
    problems.push(`Como mucho ${String(EXTERNAL_API_LIMITS.maxApis)} APIs por agente`);
  }
  const names = new Set<string>();
  const envs = new Set<string>();
  const targets = new Set<string>();
  drafts.forEach((draft, index) => {
    const input = apiDraftToInput(draft);
    const label = input.name === '' ? `API ${String(index + 1)}` : input.name;
    if (input.name === '') problems.push(`${label}: falta el nombre`);
    if (input.host === '') problems.push(`${label}: falta el host`);
    if (input.env === '') problems.push(`${label}: falta la variable`);
    const checked = externalApiSchema.safeParse({
      ...input,
      // Lo que falta por elegir se dice aparte, con palabras del formulario.
      name: input.name === '' ? 'x' : input.name,
      host: input.host === '' ? 'x.example' : input.host,
      env: input.env === '' ? 'X' : input.env,
      secretId: PLACEHOLDER_ID,
      skillId: PLACEHOLDER_ID,
    });
    if (!checked.success) {
      for (const issue of checked.error.issues) problems.push(`${label}: ${issue.message}`);
    }
    if (input.secretId === '') problems.push(`${label}: elige el secreto`);
    if (input.skillId === '') problems.push(`${label}: elige la skill que la usa`);
    else if (!assignedSkillIds.includes(input.skillId)) {
      problems.push(`${label}: la skill que la usa ya no está asignada al agente`);
    }
    if (input.name !== '' && names.has(input.name))
      problems.push(`${label}: el nombre está repetido`);
    names.add(input.name);
    if (input.env !== '' && envs.has(input.env)) {
      problems.push(`${label}: la variable ${input.env} está repetida`);
    }
    envs.add(input.env);
    const target = `${input.host} ${input.header.toLowerCase()}`;
    if (input.host !== '' && targets.has(target)) {
      problems.push(`${label}: otra API ya usa el encabezado ${input.header} en ${input.host}`);
    }
    targets.add(target);
  });
  return problems;
}

/** Cómo se llama a la API desde una skill: el motor solo conoce la variable. */
export function apiUsageExample(draft: ApiDraft): string {
  const input = apiDraftToInput(draft);
  const env = input.env === '' ? 'VARIABLE' : input.env;
  const host = input.host === '' ? 'host' : input.host;
  const header = input.header === '' ? 'Encabezado' : input.header;
  return `curl -H "${header}: $${env}" https://${host}/…`;
}

export function parameterDraftsFrom(parameters: readonly AgentParameter[]): ParameterDraft[] {
  return parameters.map((parameter) => ({ ...parameter }));
}

/** Una fila sin nombre ni valor no se envía: es una fila recién agregada. */
export function parametersToInput(drafts: readonly ParameterDraft[]): AgentParameter[] {
  return drafts
    .map((draft) => ({ name: draft.name.trim(), value: draft.value.trim() }))
    .filter((parameter) => parameter.name !== '' || parameter.value !== '');
}

export function canonicalParameters(drafts: readonly ParameterDraft[]): string {
  return JSON.stringify(
    parametersToInput(drafts)
      .map((parameter) => [parameter.name, parameter.value])
      .sort(([a = ''], [b = '']) => a.localeCompare(b)),
  );
}

export function parameterProblems(drafts: readonly ParameterDraft[]): string[] {
  const problems: string[] = [];
  const parameters = parametersToInput(drafts);
  if (parameters.length > EXTERNAL_API_LIMITS.maxParameters) {
    problems.push(`Como mucho ${String(EXTERNAL_API_LIMITS.maxParameters)} parámetros`);
  }
  const seen = new Set<string>();
  parameters.forEach((parameter, index) => {
    const label = parameter.name === '' ? `Parámetro ${String(index + 1)}` : parameter.name;
    if (parameter.name === '') problems.push(`${label}: falta el nombre`);
    else if (parameter.value === '') problems.push(`${label}: falta el valor`);
    else {
      const checked = agentParameterSchema.safeParse(parameter);
      if (!checked.success) {
        for (const issue of checked.error.issues) problems.push(`${label}: ${issue.message}`);
      }
    }
    if (parameter.name !== '' && seen.has(parameter.name)) problems.push(`${label}: está repetido`);
    seen.add(parameter.name);
  });
  return problems;
}
