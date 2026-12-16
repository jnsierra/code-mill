import { exampleTestGuide, type TestGuideMark } from '@code-mill/core';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FeedbackSender, LocalAiExport, TestStepRow } from './FlowRunTestGuide.js';
import { testGuideProgress } from '@code-mill/core';

const guide = exampleTestGuide();
const step = guide.pasos[0];
if (step === undefined) throw new Error('la guía de ejemplo no tiene pasos');

const row = (over: { mark?: TestGuideMark; canMark?: boolean; text?: typeof step } = {}) =>
  renderToString(
    <TestStepRow
      step={over.text ?? step}
      number={1}
      mark={over.mark}
      canMark={over.canMark ?? true}
      saving={false}
      onMark={() => undefined}
    />,
  );

describe('TestStepRow', () => {
  it('pinta qué hacer, qué debe pasar y las tres marcas', () => {
    const html = row();
    expect(html).toContain(step.titulo);
    for (const text of step.hacer) expect(html).toContain(text.replace('«', '«'));
    expect(html).toContain('Qué debe pasar');
    expect(html).toContain('Pasó');
    expect(html).toContain('Falló');
    expect(html).toContain('No probé');
    expect(html).toContain('Móvil');
    expect(html).not.toContain('¿Qué viste?');
  });

  it('un paso que falló pide la nota y la muestra', () => {
    const html = row({ mark: { resultado: 'fallo', nota: 'Devolvió 200' } });
    expect(html).toContain('¿Qué viste?');
    expect(html).toContain('Devolvió 200');
    expect(html).toContain('is-fallo');
  });

  it('un lector ve la marca y la nota, sin botones', () => {
    const html = row({ canMark: false, mark: { resultado: 'fallo', nota: 'Devolvió 200' } });
    expect(html).toContain('Falló');
    expect(html).toContain('Devolvió 200');
    expect(html).not.toContain('<button');
  });

  it('lo que escribió el agente sale como texto, nunca como HTML', () => {
    const html = row({
      text: {
        ...step,
        titulo: '<script>alert(1)</script>',
        hacer: ['<img src=x onerror=alert(1)>'],
        esperado: '[clic](https://malo.example)',
      },
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="https://malo.example"');
  });
});

describe('FeedbackSender', () => {
  const sender = (results: Parameters<typeof testGuideProgress>[1]) =>
    renderToString(
      <FeedbackSender
        progress={testGuideProgress(guide, results)}
        results={results}
        guide={guide}
        items={{ expected: 'x', delivered: 'y' }}
        sending={false}
        sent={false}
        error={null}
        onSend={() => undefined}
      />,
    );

  it('sin fallos no ofrece pedir el informe', () => {
    expect(sender({})).not.toContain('Pedir informe');
    expect(sender({ 'cambio-con-factor': { resultado: 'paso', nota: '' } })).toContain(
      'Nada ha fallado por ahora',
    );
  });

  it('con un fallo ofrece pedir el informe de lo que falló', () => {
    const html = sender({ 'cambio-sin-factor': { resultado: 'fallo', nota: 'Devolvió 200' } });
    expect(html).toContain('Pedir informe de lo que falló');
  });
});

describe('LocalAiExport', () => {
  it('ofrece los dos escenarios, la fase 2 si la guía la trae y copiar y descargar', () => {
    const html = renderToString(<LocalAiExport guide={guide} branchName="code-mill/abc" pushed />);
    expect(html).toContain('Todo local');
    expect(html).toContain('Backend en la nube');
    expect(html).toContain('Incluir rechazos y límites');
    expect(html).toContain('Copiar MD');
    expect(html).toContain('Descargar .md');
  });

  it('sin pasos de rechazo no ofrece la casilla', () => {
    const only = { ...guide, pasos: guide.pasos.filter((s) => s.fase === 'feliz') };
    const html = renderToString(<LocalAiExport guide={only} branchName="b" pushed />);
    expect(html).not.toContain('Incluir rechazos');
  });
});
