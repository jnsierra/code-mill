# G3 — Pantalla «Qué probar» y feedback

## Objetivo

Ver la guía en el detalle de la corrida, marcar cada paso y pedir el informe del analista con lo que falló.

## Hecho

- `FlowRunTestGuide` (`apps/web/src/FlowRunTestGuide.tsx`), en el detalle de una corrida terminada, **encima** del gráfico de pasos: el comando `git fetch origin && git checkout <branch>` (solo si algún paso subió el branch) con «Copiar comando», el botón «Generar guía de pruebas», el estado mientras el agente trabaja (sondeo cada 3 s), el motivo si falló y «Generar otra guía».
- La guía: resumen, «Antes de empezar», «Qué no hace falta probar a mano» (plegado) y la lista numerada de pasos con **Qué hacer** y **Qué debe pasar**. Por paso, tres botones (Pasó, Falló, No probé) que guardan al pulsar; «Falló» pide «¿Qué viste?» y solo guarda con la nota. Avance «N de M pasos marcados · K fallaron». Un lector ve las marcas sin botones.
- «Pedir informe de lo que falló» solo aparece si algo falló: arma el «qué esperaba / qué se entregó» con `buildFeedbackFromTestResults` (core; respeta `FLOW_FEEDBACK_LIMITS` y dice cuánto dejó fuera) y llama al `POST …/feedback` de siempre. El informe sale abajo, en «Feedback de la entrega»; el analista no cambió.
- Todo lo que escribió el agente se pinta como texto de React (probado). Estilos solo con tokens (`styles.css`, «Guía de pruebas de una corrida»), con estados de color por marca en claro y oscuro.
- Pruebas: `FlowRunTestGuide.test.tsx`.

## Fuera de alcance

Mandar el feedback desde Slack, guardar un informe sin fallos (las marcas ya quedan guardadas), comparar guías de corridas distintas.

## Notas de cierre

- Cambio respecto al plan: con todo en «Pasó» no se ofrece «guardar sin informe»; las marcas ya están guardadas y no hay nada que analizar.
- Falta revisar la pantalla en el navegador, en los dos temas.
