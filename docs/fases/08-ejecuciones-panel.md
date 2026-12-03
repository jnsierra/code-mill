# Fase 8. Ejecuciones en el panel

## Objetivo

Lanzar, observar en vivo y controlar ejecuciones desde el panel.

## Requisitos previos

Fase 7 terminada.

## Tareas

- [x] Flujo de eventos por SSE por ejecución, con reanudación desde el último evento recibido.
- [x] Pantalla Ejecuciones: lista con filtros por agente, proyecto, estado, origen y fecha.
- [x] Detalle: línea de tiempo de eventos en vivo, versión del agente y de las skills usadas, duración, costo, artefactos descargables.
- [x] "Nueva ejecución" (agente, proyecto, instrucción), cancelar y relanzar.
- [x] Tablero: ejecuciones activas, cola, estado de runners, costo del día.
- [x] Ajustes: concurrencia máxima y pausa general.
- [x] Permisos: `operador` lanza y cancela; `lector` solo consulta.

## Fuera de alcance

Slack. Métricas históricas avanzadas.

## Criterio de terminado

Se lanza una ejecución desde el panel, el log avanza en vivo, cancelar elimina el sandbox, y con la pausa general activa las nuevas quedan en cola.

## Cómo verificar

Prueba de API del flujo SSE con reanudación. Recorrido manual con un runner real, incluido recargar la página a mitad de una ejecución.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Flujo en vivo.** `GET /api/runs/:id/stream` (`lector`) es SSE. Cada evento llega como mensaje `run-event` con `id` igual a su número de orden; al terminar la ejecución y haberse enviado todo llega `end` y el servidor cierra. Reanuda desde la cabecera `Last-Event-ID` o desde `?after=<seq>`. El servidor consulta la base cada 400 ms por conexión (sin `LISTEN/NOTIFY`) y envía un comentario cada 15 s para que ningún proxy corte. Al apagarse el servidor, los flujos abiertos se cierran (`preClose`); sin eso `app.close()` no terminaba.

**Reconexión en el panel** (`apps/web/src/lib/run-stream.ts`). `EventSource` reconecta solo cuando la conexión se cae, pero se rinde para siempre si al reconectar recibe una respuesta de error. Pasó en la verificación: Fastify responde 503 mientras se apaga. Por eso `openRunStream` abre una conexión nueva desde el último evento recibido, cada 3 s y hasta 40 veces; si no lo logra, el detalle dice "sin conexión: recarga la página".

**Rutas nuevas.**

| Ruta | Acceso | Auditoría |
|---|---|---|
| `GET /api/runs/:id/stream` | `lector` | no |
| `GET /api/runs` con `status`, `origin`, `agentId`, `projectId`, `from`, `to`, `limit` | `lector` | no |
| `POST /api/runs` (acepta `origin: 'panel' \| 'api'`; por defecto `api`) | `operador` | `run.create` |
| `POST /api/runs/:id/relaunch` | `operador` | `run.create` con `relaunchOf` |
| `GET /api/dashboard?since=` | `lector` | no |
| `GET /api/settings` | `admin` | no |
| `PATCH /api/settings` (`maxConcurrentRuns` de 1 a 32, `paused`) | `admin` | `settings.update` con antes y después |

**Relanzar** crea otra ejecución con el mismo agente, proyecto e instrucción, y con la versión **vigente** del agente, no la de la original.

**Tablero.** En curso, en cola, runners en línea, ejecuciones y costo "de hoy" (desde la medianoche local de quien mira; el panel la envía en `since`). Se refresca cada 3 s. Avisa si hay pausa general o si hay cola y ningún runner en línea. La pausa se cambia en Ajustes.

**Pantallas.** `RunsPage` (lista con filtros en la dirección, "Nueva ejecución", detalle con línea de tiempo), `DashboardPage`, `SettingsPage`. `useCanOperate` decide si se muestran lanzar, cancelar y relanzar.

### Defectos encontrados en el recorrido y corregidos

- **Cancelar mientras el sandbox se preparaba dejaba la ejecución "fallida"**: eliminar el sandbox hacía fallar el paso en curso (`sbx cp`) y el runner lo informaba como fallo propio. Ahora informa `cancelled` (o `timed_out`).
- **Un sandbox podía quedar vivo** si la orden de detener llegaba mientras `sbx create` seguía corriendo: la eliminación no encontraba nada y no se repetía. Ahora el runner elimina otra vez al final, siempre.
- **El log en vivo no se reanudaba tras reiniciar el servidor** (el 503 descrito arriba).

### Verificación

- API: flujo completo, reanudación por cabecera y por parámetro, flujo en vivo sobre un puerto real, filtros, relanzar, ajustes, pausa y tablero (`apps/server/src/runs-panel.test.ts`).
- Recorrido en Chrome manejado por un script, con un runner real (`sbx`) contra el Compose local, 29 comprobaciones sin fallas: lanzar desde el panel y ver crecer la línea de tiempo (3 → 15 eventos mientras estaba "en curso"); recargar a mitad; reiniciar `app` a mitad (19 eventos en pantalla = 19 guardados, numeración continua); cancelar en curso y durante la preparación con `sbx ls` vacío después; pausa general; relanzar; filtros; ajustes; permisos de `lector`. No es un recorrido manual.

### Desvíos del plan

- El plan pedía un recorrido manual; fue automatizado.
- Sin cambios de esquema ni de arquitectura.

### Pendientes para la fase 9

- Slack debe crear ejecuciones con `createRun` (`origin: 'slack'`, canal, hilo y usuario) y cancelar con `requestCancel`; `NewRun` todavía no acepta los campos de Slack.
- Para responder en el hilo hace falta enterarse de que una ejecución terminó: hoy solo existe la consulta periódica que usa el flujo SSE.
- La respuesta para Slack está en el evento `result` (`payload.text`); en un fallo, en `runs.error`.

### Pendientes para más adelante

- La lista muestra las 100 más recientes; no hay paginación.
- El flujo SSE consulta la base por cada conexión abierta; con muchas pestañas convendría `LISTEN/NOTIFY`.
- El costo solo incluye lo que informa Claude.
- No hay visor del registro de auditoría.
