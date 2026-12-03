# Fase 9. Slack

## Objetivo

Lanzar ejecuciones mencionando al agente en Slack, usando la app que ya existe, y recibir la respuesta en el hilo.

## Requisitos previos

Fase 8 terminada. Notas de cierre de la fase 0 (configuración de la app existente y permisos faltantes).

## Tareas

- [ ] Ajustar en Slack los permisos y eventos que la fase 0 marcó como faltantes (con Claude in Chrome; el usuario confirma cada cambio y reinstala la app). **Aplazado a la fase 10**, ver notas de cierre.
- [x] El usuario pega los dos tokens en el agente desde el panel.
- [x] Gestor de listeners: una instancia de Bolt en Socket Mode por agente activo con tokens; arranca, se detiene y se reinicia al cambiar el agente, sin reiniciar `app`. Estado de conexión visible en la pantalla del agente.
- [x] Al recibir una mención:
  - deduplicar por `event_id`
  - comprobar canal asociado a un proyecto y usuario permitido
  - crear la ejecución ligada a `channel` y `thread_ts`
  - reaccionar al mensaje para confirmar la recepción
- [x] Respuestas en un hilo con ejecución terminada crean una ejecución nueva con el contexto del hilo; con una activa, se avisa que ya hay una en curso.
- [x] Publicar en el hilo: inicio, resultado final, error, y un enlace al detalle en el panel. Subir artefactos como archivos.
- [x] Cancelar desde el hilo con una palabra clave.
- [x] Asistente en el panel: genera el manifiesto de una app de Slack para un agente nuevo y guía dónde pegar los tokens.

## Fuera de alcance

Segundo agente (fase 10). Comandos de barra. Mensajes directos.

## Criterio de terminado

Una mención en `#agente-poc` crea la ejecución y la respuesta llega al hilo; un usuario no permitido es ignorado; un evento repetido no crea una segunda ejecución; desactivar el agente en el panel desconecta su listener.

## Cómo verificar

Pruebas del manejador de eventos con cargas de Slack grabadas. Prueba manual en `#agente-poc`.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Código en `apps/server/src/slack/`.**

| Archivo | Qué hace |
|---|---|
| `handler.ts` | `handleSlackEvent`: decide qué hacer con un evento. No conoce Bolt; recibe un `SlackApi`. |
| `notifier.ts` | `reportFinishedRuns`: publica en el hilo el final de las ejecuciones de Slack. |
| `manager.ts` | `SlackManager`: un listener por agente activo con sus dos tokens; `sync()` abre, cierra o reabre. |
| `bolt.ts` | Único archivo que importa `@slack/bolt` y `@slack/web-api`. |

Las reglas de texto (quitar la mención, palabra de cancelar, contexto del hilo, manifiesto) están en `packages/core/src/slack.ts`.

**Qué eventos se atienden.** Slack entrega una mención dos veces, como `message` y como `app_mention`, con `event_id` distintos. Se atiende `app_mention`; de `message` solo las respuestas de un hilo que no mencionan al agente.

**Orden de las comprobaciones de una mención:** mensaje de una persona → `event_id` no visto → canal asociado a un proyecto → usuario permitido en ese proyecto. Un usuario no permitido o un canal sin proyecto se ignoran sin responder nada; queda una línea en el log.

**Hilo.**

| Situación | Resultado |
|---|---|
| Respuesta sin mención, última ejecución del hilo terminada y de este agente | Ejecución nueva con la conversación previa |
| Respuesta sin mención, última ejecución del hilo de otro agente o sin ejecuciones | Se ignora |
| Mención con una ejecución en curso en el hilo | Aviso con el enlace; no se crea nada |
| Respuesta sin mención con una en curso | Se ignora, para no interrumpir a quienes conversan |
| `cancelar`, `cancela`, `cancel`, `detener` o `stop`, solos | Cancela la ejecución en curso del hilo |

El contexto del hilo son los últimos 20 mensajes, de hasta 3 000 caracteres cada uno, sin los avisos del agente (los que empiezan por ⚙️). Viaja dentro de `<pedido>`, como dato.

**Publicar el final.** No hay aviso interno de "terminó": un temporizador revisa cada 2 s las ejecuciones de origen Slack terminadas y sin `slack_reported_at` (columna nueva, migración `0002_slack_reportado`). Marca antes de publicar y desmarca si Slack falla. Deja de intentarlo una hora después del final. Se publica la **última** respuesta del motor: Claude Code puede emitir más de un `result` cuando espera una tarea en segundo plano. Se usa el bloque `markdown` de Slack, con texto plano de respaldo, y sin vistas previas de enlaces. Hasta 10 artefactos como archivos.

**Listeners.** `sync()` se llama al arrancar, tras cambiar un agente o rotar un secreto desde el panel, y cada 30 s. Compara una huella de los dos tokens: si cambia, reconecta. Una conexión fallida se reintenta cada 60 s. El estado se consulta en `GET /api/agents/:id/slack` (`lector`) y se ve en la pantalla del agente; los motivos de error nunca incluyen un token.

**Enlaces al panel.** Variable nueva `PANEL_URL`; por defecto `http://localhost:<puerto>`.

**Asistente.** En la pantalla del agente: manifiesto JSON (`buildSlackManifest`) y los pasos para crear la app y pegar los tokens.

### Verificación

- 35 pruebas nuevas en `apps/server/src/slack.test.ts`, con Slack simulado y base real, y 15 en `packages/core/src/slack.test.ts`.
- Con tokens falsos, Bolt rechaza en 0,3 s con `invalid_auth`.
- Prueba manual del usuario en `#agente-poc`, confirmada en el log del servidor y en la base: mención → ejecución y respuesta en el hilo; respuesta sin mención → ejecución con contexto; `cancelar` → cancelada; usuario quitado del proyecto → `user_not_allowed`, sin respuesta; desactivar y activar el agente → listener cerrado y reabierto sin reiniciar `app`.

### Desvíos del plan

- **No se tocó la app de Slack.** Le faltan `reactions:write`, `groups:history` y `message.groups`. Sin el primero la reacción 👀 falla con `missing_scope` y el agente responde igual. Se agregan en la fase 10, que de todos modos obliga a editar la app para renombrarla.
- **Las cargas de `slack/fixtures/` no son grabaciones.** Se armaron con el formato documentado por Slack. La prueba manual confirmó que los eventos reales se interpretan igual.
- **El evento repetido** solo está probado de forma automática; Slack no reenvió ninguno durante la prueba manual.
- "Inicio" se publica al crear la ejecución ("Recibido…"), no cuando el runner la toma.

### Pendientes para la fase 10

- Agregar a la app existente los permisos que faltan, reinstalarla y renombrarla a `agente-question`.
- Dos agentes mencionados en un mismo mensaje: el índice único permite una sola ejecución activa por hilo, así que hoy el segundo recibe "Ya hay una ejecución en curso". La fase 10 define el comportamiento.
- En el proyecto `ejemplo` quedó un usuario de Slack de prueba, `U0123ABCDEF`, de la verificación de la fase 4.

### Pendientes para más adelante

- Los enlaces apuntan a `localhost` hasta que se defina `PANEL_URL` con una dirección que los demás puedan abrir (fase 11).
- Sin confirmar: si el costo que guarda una ejecución con dos `result` es el acumulado o solo el del último tramo.
- El runner no arranca solo: si se cierra su terminal, las ejecuciones de Slack quedan en cola sin avisar en el hilo.
