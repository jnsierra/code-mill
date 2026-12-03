# Fase 10. Segundo agente

## Objetivo

Tener `agente-question` y `agente-fabric` como dos agentes independientes, cada uno con su app de Slack, y comprobar que agregar un agente no requiere código.

## Requisitos previos

Fase 9 terminada.

## Tareas

- [x] Crear la segunda app de Slack con el asistente del panel y conectarla.
- [x] Definir en el panel los dos agentes con prompts de rol y skills distintos (versiones iniciales sencillas; su comportamiento completo es posterior).
- [x] Comprobar que dos listeners conviven, que cada mención llega solo a su agente y que mencionar a ambos en un mismo mensaje crea una ejecución por agente sin violar la regla de una activa por hilo (definir y documentar el comportamiento).
- [x] Corregir lo que el segundo agente revele como acoplado al primero.
- [x] Escribir en `docs/` una guía corta: cómo dar de alta un agente nuevo de principio a fin.

## Fuera de alcance

Etapas internas de `agente-fabric`, pruebas e2e con video, pull requests.

## Criterio de terminado

Cada mención lanza su propio agente con su prompt y sus skills, y el alta del segundo se hizo completa desde el panel y Slack sin cambiar código.

## Cómo verificar

Prueba manual en `#agente-poc` con ambos agentes y revisión de las ejecuciones resultantes en el panel.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Dos agentes en un mismo hilo: a la vez.** Decidido por el usuario entre tres opciones (a la vez, uno tras otro, solo el primero). La regla 3 pasa de "una ejecución activa por hilo" a "una ejecución activa por hilo **y por agente**". Cambios:

- Índice único `runs_one_active_per_slack_thread_agent` sobre canal, hilo y agente (migración `0003_hilo_por_agente`), en lugar del anterior sobre canal e hilo.
- En el manejador de Slack, cada agente mira solo sus propias ejecuciones para decidir si está ocupado.
- `cancelar` sin mención llega a las apps de todos los agentes del hilo y cada una cancela la suya; con mención, solo la del agente mencionado.
- Una respuesta sin mención sigue siendo para el agente con la ejecución más reciente del hilo.
- `CLAUDE.md` y `docs/arquitectura.md` actualizados.

**Agentes.** `agente-question` (el inicial: responde sin modificar, skill `explorar-repo`) y `agente-fabric` (hace cambios pequeños y los entrega como parche, skills `entregar-parche` y `explorar-repo`). El segundo y su skill se crearon desde el panel.

**Apps de Slack.** La app original se renombró a `agente-question` pegando su manifiesto en *App Manifest* y reinstalando; con eso ganó `reactions:write`, `groups:history` y `message.groups`, pendientes desde la fase 9. Los tokens no cambiaron y el listener siguió conectado. La app de `agente-fabric` se creó con el manifiesto del asistente; Slack lo aceptó sin cambios (6 permisos, 3 eventos).

**Guía:** `docs/alta-de-agente.md`.

### Verificación

Prueba manual del usuario en `#agente-poc`, confirmada en la base:

| Mensaje | Resultado |
|---|---|
| `@agente-question ¿cuántos archivos tiene este repo?` | Solo `agente-question`: reacción 👀, respuesta en 8 s |
| `@agente-fabric agrega al README una línea…` | Solo `agente-fabric`: `cambios.patch` y `resumen.md` adjuntos en el hilo |
| `@agente-question @agente-fabric ¿qué dice el README?` | Dos ejecuciones en el mismo hilo, solapadas en el tiempo, cada una con las skills de su agente; dos respuestas |

Además, 5 pruebas automáticas nuevas para dos agentes en un hilo, incluida la cancelación, que no se probó a mano con dos agentes.

### Desvíos del plan

- **Sí hubo un cambio de código**, pero no por acoplamiento al primer agente: fue la decisión sobre el hilo compartido. El alta del segundo agente se hizo completa desde el panel y Slack.
- **Slack cambió su pantalla de creación de apps:** la opción ahora se llama "Paste a manifest". El asistente y la guía ya usan ese nombre.
- En el panel, "conectado como @agente" muestra el nombre de usuario interno del bot, que Slack no cambia al renombrar la app (y al de `agente-fabric` le quita el guion: `@agentefabric`). En el canal se ven los nombres correctos.

### Pendientes para más adelante

- A cada agente le llega la mención del otro como texto (`<@U…>`) dentro de su pedido; no sabe que es otro agente.
- `agente-fabric` entrega un parche como artefacto. Traer sus ramas al host, hacer push y abrir pull requests es parte de su ciclo completo, posterior a la fase 11.
- En la base local quedan agentes, runners y un usuario de Slack (`U0123ABCDEF`) de las pruebas de fases anteriores.
