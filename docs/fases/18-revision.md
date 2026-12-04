# Fase 18. Revisión con vueltas

## Objetivo

Que un agente revise el trabajo de otro y que, con observaciones, el flujo vuelva al autor hasta un máximo de vueltas.

## Requisitos previos

Fase 17 (usa una Pregunta al llegar al máximo).

De la fase 14: el validador ya rechaza una Revisión sin `maxRounds` y una cuyo autor no sea un paso Agente anterior. Falta exigir que ese autor escriba.

## Tareas

- [ ] Paso Revisión: agente revisor, paso autor que revisa y `max_rounds`. Siempre de solo lectura.
- [ ] Salida fija `{ veredicto: 'aprobado' | 'observaciones', observaciones: string[] }`, validada como cualquier salida estructurada.
- [ ] Con observaciones: nueva iteración del paso autor, que recibe las observaciones como insumo, y nueva iteración de la revisión. `flow_run_steps.iteration` distingue cada vuelta.
- [ ] Al llegar a `max_rounds` con observaciones: Pregunta en el hilo, seguir o cancelar, con las últimas observaciones. Lanzado desde el panel, el flujo falla con ese motivo.
- [ ] El validador rechaza una Revisión sin máximo o cuyo autor no sea un paso Agente que escribe.
- [ ] Panel: la vista del flujo muestra las vueltas, con el veredicto y las observaciones de cada una.

## Fuera de alcance

Varios revisores para un mismo paso con votación. Que el revisor corrija.

## Criterio de terminado

Un flujo con autor y revisor da dos vueltas y termina aprobado, con los commits de cada vuelta en el branch. Con un revisor que nunca aprueba, al llegar al máximo pregunta y obedece la respuesta. Lo que el revisor cambie en su sandbox no llega al branch.

## Cómo verificar

Pruebas del motor con el runner falso y un revisor con guion (aprueba a la segunda; nunca aprueba). Prueba real con dos agentes.

## Notas de cierre

_Pendiente._
