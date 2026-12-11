import { exampleFlowFeedbackReport, type FlowRunFeedbackView } from '@code-mill/core';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { FlowFeedbackCard, FlowFeedbackReport } from './FlowRunFeedback.js';
import { CAUSE_LABELS, PIECE_LABELS, lostStepLabel } from './lib/flow-feedback.js';
import { InTestProject, TEST_PROJECT } from './test-project.js';

const view = (over: Partial<FlowRunFeedbackView> = {}): FlowRunFeedbackView => ({
  id: '10000000-0000-4000-8000-000000000001',
  flowRunId: '10000000-0000-4000-8000-000000000002',
  analysisRunId: '10000000-0000-4000-8000-000000000003',
  expected: 'La pantalla igual al diseño',
  delivered: 'Otros colores',
  createdByEmail: 'ana@example.com',
  createdAt: new Date('2026-12-09T10:00:00Z'),
  runStatus: 'succeeded',
  costUsd: 2.5,
  report: exampleFlowFeedbackReport(),
  reportProblem: null,
  ...over,
});

const card = (item: FlowRunFeedbackView) =>
  renderToString(
    <MemoryRouter>
      <InTestProject>
        <FlowFeedbackCard item={item} />
      </InTestProject>
    </MemoryRouter>,
  );

describe('etiquetas', () => {
  it('la vuelta solo se dice si no es la primera', () => {
    expect(lostStepLabel({ paso: 'programar', vuelta: 1 })).toBe('programar');
    expect(lostStepLabel({ paso: 'programar', vuelta: 3 })).toBe('programar (vuelta 3)');
  });
});

describe('FlowFeedbackReport', () => {
  it('pinta cada parte del informe', () => {
    const report = exampleFlowFeedbackReport();
    const html = renderToString(<FlowFeedbackReport report={report} />);
    expect(html).toContain(report.sintoma);
    expect(html).toContain(CAUSE_LABELS[report.causa.tipo]);
    expect(html).toContain(PIECE_LABELS.rol);
    expect(html).toContain('Qué debe verse en la siguiente ejecución');
    expect(html).toContain('Lo que tienes que decidir tú');
    expect(html).toContain('Lo que el análisis no pudo ver');
  });

  it('lo que escribió el agente sale como texto, nunca como HTML ni como enlace', () => {
    const report = {
      ...exampleFlowFeedbackReport(),
      sintoma: '<script>alert(1)</script> [clic](https://malo.example)',
      sugerencias: [
        {
          pieza: 'skill' as const,
          nombre: '<img src=x onerror=alert(1)>',
          cambio: '<a href="https://malo.example">aquí</a>',
          porQue: 'porque sí',
        },
      ],
    };
    const html = renderToString(<FlowFeedbackReport report={report} />);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<a ');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('sin paso ubicado, sin sugerencias y sin listas, lo dice y no deja títulos vacíos', () => {
    const html = renderToString(
      <FlowFeedbackReport
        report={{
          ...exampleFlowFeedbackReport(),
          pasoPerdido: null,
          agravantes: [],
          fueraDelFlujo: [],
          preguntas: [],
          sugerencias: [],
          predicciones: [],
          limites: [],
        }}
      />,
    );
    expect(html).toContain('No se pudo ubicar un paso.');
    expect(html).toContain('El informe no sugiere cambios.');
    expect(html).not.toContain('Lo que agravó');
    expect(html).not.toContain('Lo que tienes que decidir tú');
  });
});

describe('FlowFeedbackCard', () => {
  it('con informe: lo dicho por la persona, el costo y el enlace al análisis', () => {
    const html = card(view());
    expect(html).toContain('La pantalla igual al diseño');
    expect(html).toContain('ana@example.com');
    expect(html).toContain('US$ 2.50');
    expect(html).toContain(
      `href="/p/${TEST_PROJECT.id}/ejecuciones/10000000-0000-4000-8000-000000000003"`,
    );
    expect(html).toContain('Qué falló');
  });

  it('en curso: avisa y no pinta informe', () => {
    const html = card(view({ runStatus: 'running', report: null, costUsd: null }));
    expect(html).toContain('El analista está revisando la ejecución');
    expect(html).not.toContain('Qué falló');
  });

  it('sin informe: dice el motivo', () => {
    const html = card(
      view({
        runStatus: 'failed',
        report: null,
        reportProblem: 'La ejecución del analista no terminó bien y no dejó informe',
      }),
    );
    expect(html).toContain('no dejó informe');
    expect(html).not.toContain('El analista está revisando');
  });
});
