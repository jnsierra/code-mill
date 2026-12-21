# Slack: conversar con un flujo en curso

- **Pedido:** 14 dic 2026. **Estado:** hecho (14 dic 2026), con pruebas automáticas (`apps/server/src/slack.test.ts`, `packages/core/src/slack.test.ts`).
- **Commits:** `a538fea`, `b425f9e`, `d799297`.

## Qué se pidió

Que quien lanzó un flujo desde Slack pueda, sin recordar órdenes y sin entrar al panel:

1. Preguntar cómo va y recibir el avance aproximado y los inconvenientes.
2. Saber qué frases entiende el sistema cuando escribe algo que no reconoce.
3. Contestar con un botón lo que el agente propone al terminar («publicar», «ok»).
4. Enterarse de que un paso lleva demasiado tiempo y decidir si se sigue esperando o se cancela.

## Qué se hizo

**«Cómo va».** Con un flujo activo en el hilo, un mensaje que sea exactamente una de las frases de `SLACK_STATUS_WORDS` (`estado`, `avance`, `progreso`, `status`, `como va`, `en que va`…; se compara sin mención, signos ni tildes) recibe el mismo texto del informe de avance, más cómo cancelar. Lleva un porcentaje aproximado (`estimateFlowPercent`: pasos resueltos sobre los que han corrido o aún pueden correr; tope 99 mientras corre) y los inconvenientes (vueltas de revisión, pasos fallidos). El informe de avance periódico ya no lleva enlace al panel.

**Frases válidas.** Con un flujo activo, un mensaje que no es cancelar, estado ni la opción de una pregunta abierta recibe `buildFlowCommandsText`: la lista de lo que sí se entiende, las opciones de las preguntas abiertas en ese momento y la aclaración de que ningún LLM lee el hilo.

**Respuestas rápidas.** Si el último mensaje de un agente trae la línea `Respuestas rápidas: publicar | ajustar`, `parseQuickReplies` la quita del texto y el notificador publica debajo hasta cuatro botones (`QUICK_REPLIES_MAX`). Pulsar uno equivale a que esa persona escriba la frase en el hilo: entra por `handleSlackEvent` como cualquier mensaje. Si Slack rechaza los botones, basta con escribir la frase. La skill `refinar-preguntas` del refinador usa esa línea.

**Paso atascado.** `reportStalledSteps` avisa en el hilo cuando un paso con ejecución lleva `SLACK_STALL_SECONDS` (90 minutos) en marcha, y otra vez por cada múltiplo, con el avance y dos botones: «Seguir esperando» y «Cancelar el flujo». Cada aviso queda como evento `stall_alert` del flujo (con el id del paso), que es lo que evita repetirlo; se inserta antes de publicar y se borra si publicar falla.

## Dónde vive

| Pieza | Archivo |
|---|---|
| Frases, textos, porcentaje, patrón de una respuesta rápida, tiempo de atasco | `packages/core/src/slack.ts` |
| Foto del avance de un flujo (lo usan el informe, «cómo va» y el aviso de atasco) | `apps/server/src/slack/progress.ts` (`buildProgressSnapshot`) |
| Bloques de botones y lectura de su identificador (`cm_quick:<say o stall>:<id>`) | `apps/server/src/slack/quick.ts` |
| Qué se hace con un mensaje o una pulsación | `apps/server/src/slack/handler.ts` (`handleQuickAction`, rama de `isSlackStatusText`) |
| Publicar botones y avisos | `apps/server/src/slack/notifier.ts` (`reportStalledSteps`, final de una ejecución) |
| Acciones que escucha Bolt además de las de una pregunta | `apps/server/src/slack/bolt.ts` (`QUICK_ACTION_PATTERN`) |

## Reglas que no se rompen

- **Ningún LLM lee el hilo** (regla 1): el texto se compara entero con frases fijas o se guarda como instrucción. No se interpreta.
- **Nada de lo que trae una pulsación se da por bueno.** El bloque solo dice qué buscar; `handleQuickAction` comprueba que la ejecución o el flujo sean de ese agente y de ese canal, que el canal siga siendo del proyecto y que quien pulsa esté permitido. A un usuario no permitido se le ignora en silencio.
- **Un botón nunca lleva texto arbitrario**: solo frases que cumplen `QUICK_REPLY_PATTERN` (hasta 30 caracteres, letras, números, espacios y guiones), comprobado al publicar y otra vez al recibir.
- Lo que un agente dijo va al hilo por `escapeSlackText`.
- El aviso de atasco y el informe salen solo mientras el flujo está `running`; no mientras espera a una persona.
- Los textos de estado empiezan por `SLACK_STATUS_PREFIX`, para que no entren en la conversación de un hilo que se retoma.

## Qué falta

- No hay constancia de una prueba con el Slack real de los botones ni del aviso de atasco: por confirmar con el usuario.
- El tiempo de atasco es una constante (90 min), no un ajuste del panel.
