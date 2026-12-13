import { readFileSync } from 'node:fs';
import { flowDefinitionSchema } from '@code-mill/core';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './api.js';
import { buildHelpFlow } from './lib/flow-encargo.fixture.js';
import { AgentSettings, VersionEditor, settingsSavedText } from './pages/AgentsPage.js';
import { FlowEditor, FlowSettings, flowSettingsSavedText } from './pages/FlowsPage.js';
import { SettingsForm } from './pages/SettingsPage.js';
import { SaveStatus, saveResultOf, type SaveResult } from './SaveStatus.js';
import { createPanelQueryClient } from './session.js';
import { InTestProject } from './test-project.js';

const apiError = new ApiRequestError(409, undefined, 'Ya existe un flujo con ese nombre');
const saved = (text: string): SaveResult => ({ kind: 'saved', text });
const failed: SaveResult = { kind: 'error', error: apiError };

function withClient(node: ReactNode) {
  return renderToString(
    <QueryClientProvider client={createPanelQueryClient()}>
      <MemoryRouter>
        <InTestProject>{node}</InTestProject>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** El trozo de HTML del elemento que abre en `start`, hasta su cierre `</tag>` a la misma altura. */
function element(html: string, start: string, tag: string): string {
  const from = html.indexOf(start);
  if (from < 0) throw new Error(`no aparece ${start}`);
  let depth = 0;
  const pattern = new RegExp(`<${tag}[\\s>]|</${tag}>`, 'g');
  pattern.lastIndex = from;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    depth += match[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(from, match.index + match[0].length);
  }
  throw new Error(`${start} no cierra`);
}

describe('SaveStatus', () => {
  it('guardado: icono y texto, en una región viva', () => {
    const html = renderToString(
      <SaveStatus pending={false} result={saved('Ajustes guardados.')} />,
    );
    expect(html).toContain('class="save-status saved" role="status" aria-live="polite"');
    expect(html).toContain('<svg class="icon"');
    expect(html).toContain('Ajustes guardados.');
  });

  it('error: icono y el mensaje que devolvió la API', () => {
    const html = renderToString(<SaveStatus pending={false} result={failed} />);
    expect(html).toContain('class="save-status error" role="status"');
    expect(html).toContain('<svg class="icon"');
    expect(html).toMatch(/No se guardó: .*Ya existe un flujo con ese nombre/);
    // Un error que no vino de la API no se muestra en crudo.
    const other = renderToString(
      <SaveStatus pending={false} result={{ kind: 'error', error: new Error('x') }} />,
    );
    expect(other).toContain('Ocurrió un error inesperado');
  });

  it('mientras guarda lo dice, y sin nada que decir la región sigue montada', () => {
    expect(renderToString(<SaveStatus pending result={null} />)).toContain('Guardando…');
    expect(renderToString(<SaveStatus pending={false} result={null} />)).toBe(
      '<span class="save-status" role="status" aria-live="polite" aria-atomic="true"></span>',
    );
  });

  it('saveResultOf lee el estado de una mutación', () => {
    const base = { isSuccess: false, isError: false, error: null };
    expect(saveResultOf(base, 'listo')).toBeNull();
    expect(saveResultOf({ ...base, isSuccess: true }, 'listo')).toEqual(saved('listo'));
    expect(saveResultOf({ ...base, isError: true, error: apiError }, 'listo')).toEqual(failed);
  });

  it('sus colores salen de las variables de tokens.css, en claro y en oscuro', () => {
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
    const rules = [...css.matchAll(/\.save-status[^{]*\{([^}]*)\}/g)].map((match) => match[1]);
    expect(rules.length).toBeGreaterThan(0);
    for (const body of rules) expect(body).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl/i);
    expect(css).toMatch(/\.save-status\.saved \{[^}]*var\(--st-done-bg\)[^}]*var\(--st-done\)/);
    expect(css).toMatch(/\.save-status\.error \{[^}]*var\(--st-failed-bg\)[^}]*var\(--st-failed\)/);
    const tokens = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');
    for (const name of ['--st-done', '--st-done-bg', '--st-failed', '--st-failed-bg']) {
      // Definidas en el tema claro, en el oscuro y en el oscuro del sistema.
      expect(tokens.match(new RegExp(`${name}:`, 'g'))).toHaveLength(3);
    }
  });
});

describe('el resultado de guardar sale junto a su botón', () => {
  const help = buildHelpFlow();

  it('editor de un flujo: dentro de la barra fija, junto a «Guardar como versión nueva»', () => {
    const editor = (result: SaveResult, current = help) =>
      withClient(
        <FlowEditor
          initial={help}
          current={flowDefinitionSchema.parse(current)}
          disabled={false}
          pending={false}
          submitLabel="Guardar como versión nueva"
          result={result}
          onSubmit={() => undefined}
        />,
      );
    const ok = element(editor(saved('Guardada la versión 3.')), '<div class="savebar">', 'div');
    expect(ok).toMatch(/save-status saved.*Guardada la versión 3\..*Guardar como versión nueva/s);

    // El error de la API también va en la barra, y ya no debajo de ella.
    const html = editor(failed);
    const bar = element(html, '<div class="savebar">', 'div');
    expect(bar).toMatch(
      /save-status error.*Ya existe un flujo con ese nombre.*Guardar como versión nueva/s,
    );
    expect(html.split('Ya existe un flujo con ese nombre')).toHaveLength(2);

    // Con cambios después de guardar, «guardada» ya no se dice.
    const changed = { steps: help.steps.slice(0, -1) };
    expect(editor(saved('Guardada la versión 3.'), changed)).not.toContain(
      'Guardada la versión 3.',
    );
  });

  it('ajustes de un agente: junto a «Guardar ajustes»', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const agent = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'agente-question',
      description: '',
      active: true,
      slackBotTokenSecret: null,
      slackAppTokenSecret: null,
      flow: null,
      repo: null,
      createdAt: now,
      updatedAt: now,
    };
    const settings = (result: SaveResult) =>
      element(
        withClient(
          <AgentSettings
            agent={agent}
            canEdit
            pending={false}
            result={result}
            onSave={() => undefined}
          />,
        ),
        '<div class="toolbar">',
        'div',
      );
    expect(settings(saved(settingsSavedText({ description: 'x' })))).toMatch(
      /Guardar ajustes.*save-status saved.*Ajustes guardados\./s,
    );
    expect(settings(failed)).toMatch(/Guardar ajustes.*save-status error.*Ya existe/s);
    expect(settingsSavedText({ active: false })).toBe('Agente desactivado.');
    expect(settingsSavedText({ active: true })).toBe('Agente activado.');
  });

  it('ajustes de un flujo: junto a «Guardar ajustes»', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const flow = {
      id: '00000000-0000-4000-8000-000000000002',
      projectId: '00000000-0000-4000-8000-000000000001',
      name: 'flujo-de-ayuda',
      description: '',
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    const settings = (result: SaveResult) =>
      element(
        withClient(
          <FlowSettings
            flow={flow}
            canEdit
            pending={false}
            result={result}
            onSave={() => undefined}
          />,
        ),
        '<div class="toolbar">',
        'div',
      );
    expect(settings(saved(flowSettingsSavedText({ name: 'x', description: '' })))).toMatch(
      /Guardar ajustes.*save-status saved.*Ajustes guardados\./s,
    );
    expect(settings(failed)).toMatch(/Guardar ajustes.*save-status error.*Ya existe/s);
    expect(flowSettingsSavedText({ active: false })).toBe('Flujo desactivado.');
  });

  it('configuración de un agente: guardada la versión, aunque ya no haya cambios', () => {
    const current = {
      id: '00000000-0000-4000-8000-000000000003',
      version: 2,
      createdAt: new Date('2026-12-01T10:00:00Z'),
      createdByEmail: null,
      engine: 'claude' as const,
      model: 'default',
      rolePrompt: 'Rol.',
      maxDurationSeconds: 900,
      maxTurns: 40,
      disallowedTools: [],
      mcpServers: [],
      externalApis: [],
      parameters: [],
      skills: [],
    };
    const html = withClient(
      <VersionEditor
        current={current}
        canEdit
        pending={false}
        result={saved('Guardada la versión v2.')}
        onSave={() => undefined}
      />,
    );
    expect(element(html, '<div class="savebar">', 'div')).toMatch(
      /save-status saved.*Guardada la versión v2\./s,
    );
    // MCP tiene su pestaña, aparte de la configuración.
    const panel = (id: string) => element(html, `<div role="tabpanel" id="panel-${id}"`, 'div');
    expect(panel('mcp')).toContain('Servidores MCP');
    expect(panel('configuracion')).not.toContain('Servidores MCP');
    // Las APIs externas, en la suya; los parámetros, en la configuración.
    expect(panel('apis')).toContain('APIs externas');
    expect(panel('configuracion')).not.toContain('APIs externas');
    expect(panel('configuracion')).toContain('Parámetros');
  });

  it('ajustes de la fábrica: junto a «Guardar» y a la pausa', () => {
    const html = withClient(
      <SettingsForm
        settings={{ maxConcurrentRuns: 3, paused: false, slackProgressSeconds: 300 }}
        pending={false}
        onSave={() => undefined}
        pauseResult={null}
        concurrencyPending={false}
        concurrencyResult={failed}
        progressPending={false}
        progressResult={null}
      />,
    );
    const form = element(html, '<form class="card stack" aria-label="Concurrencia">', 'form');
    expect(form).toMatch(/>Guardar<\/button>.*save-status error.*Ya existe/s);
    const paused = withClient(
      <SettingsForm
        settings={{ maxConcurrentRuns: 3, paused: true, slackProgressSeconds: 300 }}
        pending={false}
        onSave={() => undefined}
        pauseResult={saved('Fábrica en pausa.')}
        concurrencyPending={false}
        concurrencyResult={null}
        progressPending={false}
        progressResult={saved('Informe de avance guardado.')}
      />,
    );
    expect(paused).toMatch(/Quitar la pausa<\/button>.*save-status saved.*Fábrica en pausa\./s);
    const progress = element(
      paused,
      '<form class="card stack" aria-label="Informe de avance en Slack">',
      'form',
    );
    expect(progress).toMatch(
      />Guardar<\/button>.*save-status saved.*Informe de avance guardado\./s,
    );
  });
});
