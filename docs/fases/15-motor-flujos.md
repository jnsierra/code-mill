# Fase 15. Motor de flujos

## Objetivo

Que un flujo con pasos Agente y Condición corra de principio a fin lanzado desde el panel, pasando la salida estructurada de un paso al siguiente.

## Requisitos previos

Fase 14. Leer "Estados de una ejecución de flujo", "Tipos de paso" y "Tiempos, costo y concurrencia".

De la fase 13: el prompt de una ejecución debe seguir empezando por el prompt de rol, y los insumos y la nota de la salida estructurada deben ir después. Un agente padre que lanza una skill del proyecto con la barra (`/skill` al comienzo de su prompt de rol) depende de eso; lo vigila una prueba de `packages/core/src/prompt.test.ts`.

De la fase 14 (leer sus notas de cierre): los pasos citan a los agentes por nombre, así que hay que volver a validar la definición al crear la ejecución del flujo; un paso al que llegan varios caminos espera a todos los que se hayan abierto, y el validador de escrituras en paralelo cuenta con eso; una referencia a un paso anterior puede quedar en una rama que no se tomó. `saveFlow` está en `apps/server/src/flows/definitions.ts`; `flows/service.ts` queda para los estados.

## Tareas

- [ ] Tablas `flow_runs`, `flow_run_steps` y `flow_run_events`; columnas `runs.flow_run_step_id` y `runs.output`. Estados y transiciones del flujo en `core`, con su función que las valida.
- [ ] `apps/server/src/flows/service.ts`: `createFlowRun` (resuelve y guarda la versión del flujo, de cada agente y de cada skill; fija el branch), el avance del motor y `requestFlowCancel`. Ningún otro código cambia `flow_runs.status`.
- [ ] `createRun` acepta una versión de agente y de skills ya resuelta, para que el paso use la que quedó registrada al crear el flujo.
- [ ] Paso Agente: armar el pedido con los insumos elegidos (pedido original y salidas anteriores) como dato; el prompt lo sigue construyendo `buildRunPrompt`.
- [ ] Salida estructurada: nota en el prompt con la ruta de `salida.json` y el esquema; el runner la recoge (tope de 256 KiB) y la envía; el servidor la valida contra el esquema del paso. Inválida o ausente = paso fallido. Evaluar las opciones nativas de cada motor y anotar si conviene usarlas.
- [ ] Paso Condición.
- [ ] Avance por sondeo, con candado para que dos pasadas no avancen el mismo flujo. Candado de escritura por ejecución de flujo. Pasos de solo lectura en paralelo.
- [ ] Tiempos: `deadline_at` del flujo. Costo: suma de los pasos y corte por `max_cost_usd` entre pasos.
- [ ] Cancelar: cancela la ejecución activa con `requestCancel` y cierra el flujo cuando esta termina.
- [ ] Rutas: crear, listar, ver y cancelar ejecuciones de flujo, con auditoría.
- [ ] Panel: lanzar un flujo ("Nueva ejecución" con un agente que tiene flujo), y vista de la ejecución de flujo con sus pasos, estado, salida, costo total, branch y enlace a la ejecución de cada paso.
- [ ] La vista previa del agente y la del paso usan las mismas funciones que la ejecución.

## Fuera de alcance

Slack. Pasos Pregunta, Revisión, Grabación y Entrega (el motor los rechaza con un error claro). Archivos entre pasos. Editor por formulario.

## Criterio de terminado

Un flujo de tres pasos (agente que clasifica, condición, y uno de dos agentes según el resultado) corre desde el panel; la vista muestra cada paso, su salida y el costo total. Dos pasos que escriben quedan en commits sucesivos del mismo branch. Cancelar a mitad deja el flujo `cancelled` y ningún sandbox vivo. Reiniciar `app` a mitad no lo detiene.

## Cómo verificar

Pruebas del servicio con el runner falso: camino feliz, salida inválida, condición sin rama, cancelación, vencimiento, tope de costo y reinicio. Prueba real con `sbx`, incluida cancelar **mientras el sandbox se prepara**.

## Notas de cierre

_Pendiente._
