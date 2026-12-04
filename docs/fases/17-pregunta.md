# Fase 17. Pregunta con botones

## Objetivo

Que un flujo pueda detenerse a preguntar en el hilo con botones y seguir según la respuesta.

## Requisitos previos

Fase 16. **Requiere al usuario:** actualizar el manifiesto de cada app de Slack para activar la interactividad.

## Tareas

- [ ] Manifiesto: `interactivity.is_enabled: true` en `buildSlackManifest`. Anotar en la guía que hay que volver a pegar el manifiesto en las apps existentes.
- [ ] `SlackApi`: publicar un mensaje con bloques y actualizar un mensaje. `bolt.ts`: escuchar las acciones de los botones.
- [ ] Paso Pregunta: texto, opciones (cada una con su valor fijo) y tiempo máximo. Publica, guarda el mensaje y pasa el flujo a `waiting_answer`.
- [ ] Responder: vale el botón o un texto en el hilo idéntico a una opción; solo de un usuario permitido del proyecto. La respuesta se acepta con una actualización condicional sobre el paso, de modo que solo la primera cuenta. Después el mensaje se actualiza para mostrar qué se eligió y quién, sin botones.
- [ ] Vencimiento: opción por defecto si el paso la define; si no, el flujo queda `timed_out`. Aviso en el hilo.
- [ ] Cancelar con una pregunta abierta la cierra.
- [ ] La respuesta queda en la bitácora del flujo y como salida del paso, para usarla en una Condición.
- [ ] Panel: la vista del flujo muestra la pregunta, el tiempo que queda y la respuesta.

## Fuera de alcance

Formularios o texto libre como respuesta. Preguntas por mensaje directo. Responder desde el panel.

## Criterio de terminado

Un flujo pregunta, alguien permitido pulsa un botón y el flujo sigue por esa rama. Un usuario no permitido no puede responder. Dos pulsaciones casi simultáneas cuentan como una. Una pregunta sin respuesta vence como se configuró.

## Cómo verificar

Pruebas con el Slack de mentira: botón, texto, usuario no permitido, doble pulsación, vencimiento y cancelación. Prueba manual con las apps reales.

## Notas de cierre

_Pendiente._
