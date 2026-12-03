# Fase 6. Runner y cola

## Objetivo

Que una ejecución creada por API recorra todo su ciclo a través de un runner, usando un sandbox falso.

## Requisitos previos

Fase 5 terminada.

## Tareas

- [ ] `POST /api/runs` (agente, proyecto, instrucción): crea la ejecución `en cola` con la versión vigente del agente y de sus skills.
- [ ] Protocolo del runner, todo iniciado por el runner:
  - registro con token (creado en la pantalla Runners; se guarda solo su hash)
  - reclamo de trabajo con `FOR UPDATE SKIP LOCKED`, respetando la concurrencia global, la capacidad del runner y la pausa general
  - envío de eventos por lotes
  - latido que devuelve órdenes pendientes (cancelar)
  - cierre con estado final y artefactos
- [ ] El trabajo que recibe el runner incluye todo lo necesario: repo, motor, modelo, prompt, skills con su contenido, límites.
- [ ] Interfaz `SandboxDriver` en `packages/sandbox` (crear, ejecutar con flujo de salida, copiar, eliminar, listar) y una implementación falsa para pruebas.
- [ ] `apps/runner`: bucle de reclamo, ejecución con el driver, tiempo máximo, cancelación, eliminación del sandbox pase lo que pase.
- [ ] Recuperación: ejecuciones cuyo runner dejó de latir vuelven a la cola o se marcan como fallidas; al arrancar, el runner elimina sandboxes huérfanos.
- [ ] Pantalla Runners: lista, estado, último latido, crear y revocar token.

## Fuera de alcance

`sbx` real, motores reales, log en vivo en el panel, Slack.

## Criterio de terminado

Una ejecución creada por API pasa de `en cola` a `terminada` con eventos simulados guardados; dos runners simultáneos nunca reclaman la misma; cancelar la detiene; matar el runner a mitad no deja la ejecución colgada.

## Cómo verificar

Pruebas de integración contra Postgres real para el reclamo concurrente y la recuperación. Ejecutar el runner en el host contra el Compose local.

## Notas de cierre

_Pendiente._
