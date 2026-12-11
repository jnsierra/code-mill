import type { CloneProjectResponse } from '@code-mill/core';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CloneResult } from './CloneFromProject.js';

const result: CloneProjectResponse = {
  items: [
    {
      kind: 'skill',
      name: 'leer-figma',
      status: 'created',
      version: 1,
      message: null,
      pending: [],
    },
    {
      kind: 'agent',
      name: 'trabajador',
      status: 'new_version',
      version: 3,
      message: null,
      pending: [
        'Servidor MCP «figma»: se copió sin el encabezado Authorization.',
        'Slack: no se copiaron sus tokens.',
      ],
    },
    {
      kind: 'agent',
      name: 'de-cara',
      status: 'conflict',
      version: null,
      message: 'Ya existe con ese nombre en este proyecto y no se tocó.',
      pending: [],
    },
    {
      kind: 'flow',
      name: '<img src=x onerror=alert(1)>',
      status: 'failed',
      version: null,
      message: 'Falta en este proyecto el agente «otro»',
      pending: [],
    },
  ],
};

describe('resultado de un clonado', () => {
  const html = renderToString(<CloneResult result={result} />);

  it('resume por estado y dice qué pasó con cada elemento, con texto y no solo con color', () => {
    expect(html).toContain(
      '1 creado · 1 versión nueva · 1 ya existía, no se tocó · 1 no se pudo copiar',
    );
    expect(html).toContain('<span class="badge ok">creado</span>');
    expect(html).toContain('<span class="badge ok">versión nueva</span>');
    expect(html).toContain('<span class="badge wait">ya existía, no se tocó</span>');
    expect(html).toContain('<span class="badge bad">no se pudo copiar</span>');
    expect(html).toContain('v<!-- -->3');
    expect(html).toContain('Falta en este proyecto el agente «otro»');
  });

  it('lista aparte lo que falta configurar, por elemento', () => {
    const pending = html.slice(html.indexOf('Falta configurar en este proyecto'));
    expect(pending).toContain('trabajador');
    expect(pending).toContain('Servidor MCP «figma»: se copió sin el encabezado Authorization.');
    expect(pending).toContain('Slack: no se copiaron sus tokens.');
    expect(pending).not.toContain('leer-figma');
  });

  it('sin nada pendiente no muestra ese bloque', () => {
    const clean = renderToString(
      <CloneResult result={{ items: result.items.filter((item) => item.pending.length === 0) }} />,
    );
    expect(clean).not.toContain('Falta configurar');
  });

  it('un nombre se pinta como texto, nunca como HTML', () => {
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
