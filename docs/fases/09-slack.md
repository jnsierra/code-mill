# Fase 9. Slack

## Objetivo

Lanzar ejecuciones mencionando al agente en Slack, usando la app que ya existe, y recibir la respuesta en el hilo.

## Requisitos previos

Fase 8 terminada. Notas de cierre de la fase 0 (configuración de la app existente y permisos faltantes).

## Tareas

- [ ] Ajustar en Slack los permisos y eventos que la fase 0 marcó como faltantes (con Claude in Chrome; el usuario confirma cada cambio y reinstala la app).
- [ ] El usuario pega los dos tokens en el agente desde el panel.
- [ ] Gestor de listeners: una instancia de Bolt en Socket Mode por agente activo con tokens; arranca, se detiene y se reinicia al cambiar el agente, sin reiniciar `app`. Estado de conexión visible en la pantalla del agente.
- [ ] Al recibir una mención:
  - deduplicar por `event_id`
  - comprobar canal asociado a un proyecto y usuario permitido
  - crear la ejecución ligada a `channel` y `thread_ts`
  - reaccionar al mensaje para confirmar la recepción
- [ ] Respuestas en un hilo con ejecución terminada crean una ejecución nueva con el contexto del hilo; con una activa, se avisa que ya hay una en curso.
- [ ] Publicar en el hilo: inicio, resultado final, error, y un enlace al detalle en el panel. Subir artefactos como archivos.
- [ ] Cancelar desde el hilo con una palabra clave.
- [ ] Asistente en el panel: genera el manifiesto de una app de Slack para un agente nuevo y guía dónde pegar los tokens.

## Fuera de alcance

Segundo agente (fase 10). Comandos de barra. Mensajes directos.

## Criterio de terminado

Una mención en `#agente-poc` crea la ejecución y la respuesta llega al hilo; un usuario no permitido es ignorado; un evento repetido no crea una segunda ejecución; desactivar el agente en el panel desconecta su listener.

## Cómo verificar

Pruebas del manejador de eventos con cargas de Slack grabadas. Prueba manual en `#agente-poc`.

## Notas de cierre

_Pendiente._
