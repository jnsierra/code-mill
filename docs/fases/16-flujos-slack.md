# Fase 16. Flujos desde Slack

## Objetivo

Que mencionar a un agente de cara con flujo lance el flujo, que el hilo quede ligado a él y que el resultado vuelva al hilo.

## Requisitos previos

Fase 15. Leer "Slack en la 0.1" y las reglas 3 y 7.

De la fase 15 (leer sus notas de cierre): `createFlowRun` está en `apps/server/src/flows/service.ts` y hoy solo acepta lo que viene del panel; `flow_runs` todavía no tiene las columnas de Slack ni `slack_reported_at`, que entran con la migración de esta fase junto al índice único; un paso que el motor todavía no ejecuta se rechaza al lanzar, así que Entrega hay que quitarlo de `flowExecutionProblems` y darle su caso en `advance`; y un flujo solo llega a un estado final cuando no queda ninguna ejecución suya viva.

## Tareas

- [ ] `handler.ts`: si el agente mencionado tiene flujo, llama a `createFlowRun` en lugar de `createRun`. Sin flujo, todo sigue igual.
- [ ] Índice único parcial: un flujo activo por canal, hilo y agente de cara. Las ejecuciones de los pasos no llevan columnas de Slack.
- [ ] Con un flujo activo: una mención avisa que ya hay uno en curso; una respuesta sin mención se ignora; `cancelar` cancela el flujo entero.
- [ ] Aviso de inicio con enlace a la vista del flujo y aviso final (estado, duración, costo total) por sondeo de `flow_runs.slack_reported_at`.
- [ ] Paso Entrega, variantes texto y nombre de branch. El texto puede incluir campos de salidas anteriores, insertados como dato.
- [ ] Aviso en el hilo cuando un paso falla, con el nombre del paso.
- [ ] Comprobar que Slack sigue entregando cada mención dos veces y se crea un solo flujo.
- [ ] Actualizar `docs/alta-de-agente.md`: asignar un flujo y cómo se comporta el hilo.

## Fuera de alcance

Botones (fase 17). Subir archivos desde un paso Entrega (fase 19).

## Criterio de terminado

Una mención a un agente con flujo crea una sola ejecución de flujo; el hilo recibe el inicio, las entregas y el final. `cancelar` detiene el flujo. Un agente sin flujo se comporta como antes. Dos agentes de cara pueden tener cada uno su flujo en el mismo hilo.

## Cómo verificar

Pruebas en `apps/server/src/slack.test.ts` con el Slack de mentira. Prueba manual en el canal de pruebas con los dos agentes.

## Notas de cierre

_Pendiente._
