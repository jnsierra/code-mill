# Fase 17. Pregunta con botones

## Objetivo

Que un flujo pueda detenerse a preguntar en el hilo con botones y seguir según la respuesta.

## Requisitos previos

Fase 16. **Requiere al usuario:** actualizar el manifiesto de cada app de Slack para activar la interactividad.

## Tareas

- [x] Manifiesto: `interactivity.is_enabled: true` en `buildSlackManifest`. Anotar en la guía que hay que volver a pegar el manifiesto en las apps existentes.
- [x] `SlackApi`: publicar un mensaje con bloques y actualizar un mensaje. `bolt.ts`: escuchar las acciones de los botones.
- [x] Paso Pregunta: texto, opciones (cada una con su valor fijo) y tiempo máximo. Publica, guarda el mensaje y pasa el flujo a `waiting_answer`.
- [x] Responder: vale el botón o un texto en el hilo idéntico a una opción; solo de un usuario permitido del proyecto. La respuesta se acepta con una actualización condicional sobre el paso, de modo que solo la primera cuenta. Después el mensaje se actualiza para mostrar qué se eligió y quién, sin botones.
- [x] Vencimiento: opción por defecto si el paso la define; si no, el flujo queda `timed_out`. Aviso en el hilo.
- [x] Cancelar con una pregunta abierta la cierra.
- [x] La respuesta queda en la bitácora del flujo y como salida del paso, para usarla en una Condición.
- [x] Panel: la vista del flujo muestra la pregunta, el tiempo que queda y la respuesta.

## Fuera de alcance

Formularios o texto libre como respuesta. Preguntas por mensaje directo. Responder desde el panel.

## Criterio de terminado

Un flujo pregunta, alguien permitido pulsa un botón y el flujo sigue por esa rama. Un usuario no permitido no puede responder. Dos pulsaciones casi simultáneas cuentan como una. Una pregunta sin respuesta vence como se configuró.

## Cómo verificar

Pruebas con el Slack de mentira: botón, texto, usuario no permitido, doble pulsación, vencimiento y cancelación. Prueba manual con las apps reales.

## Notas de cierre

**Estado: terminada, falta la prueba manual** con las apps reales de Slack (pasos al final). Antes de esa prueba **hay que actualizar el manifiesto de cada app de Slack**: es el paso 1. `pnpm lint`, `pnpm typecheck`, `pnpm test` (905 pruebas) y `pnpm build` pasan. No se tocó el runner, el driver, los adaptadores ni `job.ts`, así que no se corrió `pnpm test:sbx`.

**No se probó:** nada contra un Slack real. En concreto: que Slack entregue las pulsaciones por Socket Mode con el manifiesto nuevo, `chat.postMessage` con bloques y `chat.update` con un token de verdad, y cómo se ve el mensaje. Todo lo de Slack se probó con el Slack de mentira de `slack.test.ts`. El listener de acciones de `bolt.ts` no tiene prueba automática (nada de `bolt.ts` la tiene): se comprobó una sola vez, con un script suelto que no quedó en el repo, que Bolt enruta al listener una carga `block_actions` armada a mano y deja fuera una acción con otro `action_id`. Tampoco se vieron las pantallas en un navegador, ni en tema claro ni en oscuro. La migración se aplicó solo a las bases temporales de las pruebas; la base del panel no se tocó y el contenedor `app` sigue con el código anterior.

### Qué quedó hecho y dónde

- **Base**: migración `0008_pregunta`. En `flow_run_steps`: `waiting_until`, `slack_asked_at`, `slack_message_ts`, `answered_by_slack_user_id` y la comprobación `flow_run_steps_question_waits` (una pregunta abierta tiene `waiting_until` y no tiene ejecución).
- **`packages/core`**
  - `slack.ts`: `interactivity.is_enabled: true` en `buildSlackManifest`; se exporta `unescapeSlackText`.
  - `flows.ts`: `question` entra en `RUNNABLE_FLOW_STEP_TYPES`.
  - `flow-runs-api.ts`: `questionStepInputSchema`, `questionStepOutputSchema`, `matchQuestionOption`; la vista de un paso gana `waitingUntil` y `answeredBySlackUserId`.
  - `entities.ts`: las columnas nuevas en `flowRunStepSchema`.
- **Servidor**
  - `flows/service.ts`: `startQuestion` y su caso en `advance`; el vencimiento; el cierre de preguntas abiertas cuando el flujo se cancela, falla o vence; el estado `waiting_answer`; `answerFlowQuestion`; `closeQuestion`, el único cierre de una pregunta, condicional.
  - `slack/api.ts`: `postBlocks`, `updateMessage`, `SlackBlock` y `SlackAction`.
  - `slack/bolt.ts`: las dos llamadas nuevas y `app.action` para los botones.
  - `slack/questions.ts` (nuevo): el mensaje con botones, el mensaje cerrado y `reflectClosedQuestion`.
  - `slack/handler.ts`: `handleSlackAction` (botón) y, en `handleSlackEvent`, el texto igual a una opción. Resultados nuevos: `answered` y `answer_rejected`.
  - `slack/notifier.ts`: `reportOpenQuestions`; `reportFlowSteps` lleva al hilo el cierre de cada pregunta.
  - `slack/manager.ts`: `onAction` en `SlackConnectOptions`.
  - `routes/flow-runs.ts`: los dos campos nuevos en la vista de un paso. No hay rutas nuevas.
- **Panel**: en la vista del flujo, un paso Pregunta muestra la pregunta, las opciones, lo que queda mientras espera, qué pasa si nadie responde, y la respuesta con quién la dio y cómo. La bitácora muestra hasta cuándo espera y la respuesta. El asistente de Slack del agente dice que hay que volver a pegar el manifiesto.
- **Pruebas nuevas**: 28 en `apps/server/src/slack.test.ts` ("preguntas con botones" y una del gestor de listeners), 4 en `packages/core/src/flow-runs-api.test.ts` (nuevo) y 4 en `apps/web/src/App.test.tsx`. Se ajustaron dos de `core` (el manifiesto y la lista de lo que el motor no ejecuta).
- `docs/arquitectura.md` (modelo de datos, Pregunta, estados, "Slack en la 0.1", reglas), `docs/guias/alta-de-agente.md` y `CLAUDE.md` quedaron actualizados.

### Cómo se cubrió el criterio de terminado

Todas en `slack.test.ts`, "flujos desde Slack → preguntas con botones".

| Criterio | Prueba |
|---|---|
| Un flujo pregunta | "publica la pregunta con un botón por opción y el flujo queda esperando" |
| Alguien permitido pulsa y el flujo sigue por esa rama | "alguien permitido pulsa un botón y el flujo sigue por esa rama" |
| Vale un texto idéntico a una opción | "un texto en el hilo idéntico a una opción también responde" y "también vale el texto con mención…" |
| Un usuario no permitido no puede responder | "un usuario no permitido no puede responder, ni con el botón ni con texto" |
| Dos pulsaciones casi simultáneas cuentan como una | "dos pulsaciones casi simultáneas cuentan como una" (tres a la vez, con valores distintos) y "un botón y un texto a la vez: solo uno responde" |
| Una pregunta sin respuesta vence como se configuró | "al vencer toma la opción por defecto y lo avisa en el hilo" y "sin opción por defecto, al vencer el flujo queda timed_out y lo avisa" |
| Cancelar con una pregunta abierta la cierra | "cancelar con una pregunta abierta la cierra" y "cancelar desde el panel también la cierra" |
| La respuesta queda en la bitácora y como salida para una Condición | Las dos primeras: el flujo de prueba decide con una Condición sobre `preguntar.respuesta` |
| Panel | `App.test.tsx`, "paso Pregunta" (lo que se pinta; ver desvíos) |

Además: el plazo ya cumplido sin que el motor haya pasado, el botón de otra pregunta, de otro canal, de otro agente o con un valor que no es una opción, Slack que falla al publicar la pregunta o al actualizar el mensaje, la pregunta con otro paso en paralelo (cinco casos), el tiempo del flujo que vence con la pregunta abierta, y un flujo lanzado desde el panel.

"Casi simultáneas" se probó con llamadas concurrentes al manejador sobre un Postgres real. Lo que decide es la actualización condicional de la fila, no el orden de llegada.

### Decisiones

El archivo de la fase decía qué; el cómo se decidió aquí. **Conviene que la persona dueña lea los puntos 1 a 9**: se notan en el hilo.

1. **El texto se compara sin mayúsculas ni espacios de los extremos, y vale la etiqueta o el valor.** La tarea dice "idéntico a una opción". Se tomó como "igual a la etiqueta del botón o a su valor, sin contar mayúsculas": con las opciones `si` / "Sí, sigue", valen `si`, `SI` y `sí, sigue`; no valen `sí`, `si.` ni `si, sigue`. Si el texto coincide con más de una opción, no elige ninguna. Si se quiere la comparación exacta, es una línea en `matchQuestionOption` (`core`). **A revisar.**
2. **Una opción gana a `cancelar`.** Si una pregunta tiene una opción llamada "Cancelar" (la fase 18 tendrá "seguir o cancelar"), escribir `cancelar` responde la pregunta, no cancela el flujo. Sin una opción así, `cancelar` sigue cancelando el flujo y cierra la pregunta.
3. **Responde cualquier usuario permitido del proyecto**, no solo quien lanzó el flujo.
4. **A quien no está permitido no se le dice nada**, igual que con las menciones: ni mensaje efímero ni cambio en el botón. Queda en el log del servidor.
5. **Un flujo lanzado desde el panel que llega a una Pregunta falla** con `No hay un hilo de Slack donde preguntar…`. No se rechaza al lanzar, porque la pregunta puede estar en una rama que no se toma. La alternativa (tomar la opción por defecto sin preguntar) no se eligió: nadie habría respondido. Coincide con lo que la fase 18 pide para su pregunta ("lanzado desde el panel, el flujo falla con ese motivo").
6. **Un mensaje que llega con la pregunta ya cerrada es un mensaje cualquiera.** Si el flujo sigue en curso, se ignora. Pero si el flujo ya terminó (por ejemplo, venció la pregunta), un `no` escrito tarde en el hilo **lanza otro flujo** con `no` como pedido: es la decisión 6 de la fase 16, que sigue a revisión. Con preguntas se nota más. **A revisar junto con aquella.**
7. **Solo el vencimiento se avisa con un mensaje aparte.** Una respuesta no genera otro mensaje: el de la pregunta pasa a decir `✅ *Etiqueta* · respondió @persona`, sin botones. Al vencer, el mensaje dice que venció y además sale `⚙️ Nadie respondió la pregunta a tiempo. Sigo con la opción por defecto: "…"` o `⚙️ La pregunta "x" venció sin respuesta.`; el final del flujo no repite el motivo. Una pregunta cerrada porque el flujo se canceló o falló solo pierde los botones (`Pregunta cerrada sin respuesta`).
8. **La pregunta no sale en el acto.** El motor no habla con Slack (decisión 1 de la fase 16): deja la pregunta abierta y el sondeo la publica, hasta 2 s después. El plazo cuenta desde que el motor la abre, no desde que se publica. Si Slack falla o el agente no tiene tokens, se reintenta mientras siga abierta; entretanto el flujo espera igual y la pregunta se puede responder por texto, y entonces el hilo recibe `⚙️ Respuesta registrada: "…"`.
9. **Sin opción por defecto, vence el flujo entero** (`timed_out`), como pide la tarea, con el error `La pregunta "x" venció sin respuesta`. Si a la vez corría un agente, se le pide cancelar y el flujo queda `timed_out` cuando termina.
10. **`waiting_answer` solo cuando lo único en marcha son preguntas.** Con una pregunta abierta y un agente corriendo a la vez, el flujo sigue en `running`. Es la misma lectura que el diseño da a `waiting_emulator` ("lo único pendiente").
11. **Una respuesta con el plazo cumplido no cuenta**, aunque el motor todavía no haya pasado a vencerla: `answerFlowQuestion` compara con `waiting_until`.
12. **Qué se guarda.** La salida del paso es `{ respuesta, via }` (`via`: `button`, `text` o `default`); el validador solo deja citar `respuesta`. Quién respondió va en `answered_by_slack_user_id` y en la bitácora. El panel muestra el identificador de Slack (`U…`), no el nombre: la app no tiene permiso para leer usuarios.
13. **Lo que trae un botón no se da por bueno.** El bloque nombra la fila del paso y el botón lleva el valor; el servidor busca el paso, comprueba que sea una pregunta de un flujo de ese agente en ese canal, y compara el valor con las opciones guardadas. Una pulsación sobre una pregunta ya cerrada no cuenta, y de paso le quita los botones al mensaje si seguía con ellos.
14. **Las respuestas no van al registro de auditoría**, solo a la bitácora del flujo, como dice la regla 8.
15. **Una Pregunta corre aunque el flujo haya llegado a su tope de costo**: no cuesta nada (igual que una Entrega).
16. **Dos agentes de cara con una pregunta abierta cada uno en el mismo hilo**: un texto que sea opción de las dos responde las dos. Los botones no tienen ese problema.
17. **El texto de la pregunta se recorta a 2 900 caracteres** (el tope de un bloque de Slack es 3 000). Los campos de otros pasos entran escapados, como en una Entrega; el texto fijo y las etiquetas, que escribe un administrador, admiten el formato de Slack.

### Desvíos del plan

- **`slack_asked_at` no estaba en el modelo de datos.** Hace falta para publicar la pregunta por sondeo con la misma garantía que los demás avisos (marcar antes de publicar). `slack_reported_at` ya se usa para el cierre.
- **"Publica, guarda el mensaje y pasa el flujo a `waiting_answer`"** no ocurre en ese orden ni en un solo lugar: el motor abre la pregunta y cambia el estado; el sondeo publica y guarda el mensaje (decisión 8).
- **De `waiting_answer` no se sale directo a `succeeded` ni a `failed`.** La tabla de transiciones no lo permite y no se tocó: el motor pasa antes por `running`, y queda en la bitácora.
- **El panel no tiene pruebas de interacción ni del reloj**: las pruebas de `apps/web` usan `renderToString`. Se probó lo que se pinta con una hora dada.
- **No hay pruebas nuevas en `packages/db`**: la comprobación nueva se prueba en `slack.test.ts`.
- **No se agregó nada a `secrets.test.ts` ni a `access.test.ts`**: no hay rutas nuevas.
- **Las pulsaciones no pasan por `slack_events`**: no traen `event_id`. La regla 7 las cubre con la actualización condicional.

### Lo que la fase siguiente necesita saber

- **La Pregunta de una Revisión (fase 18)** no sale de un paso `question` de la definición. `startQuestion` recibe hoy un paso de ese tipo; lo demás (publicar, responder, vencer, cerrar, el panel) solo mira la fila: `type = 'question'`, `input` con la forma de `questionStepInputSchema` y `waiting_until`. Una fila así, creada por el motor, funciona sin tocar Slack. Lo que hay que decidir es su `step_key` y cómo `advance` sabe por dónde seguir: hoy busca el paso de la definición por `step_key` y abre su `next`.
- **Sin hilo, una pregunta falla** (decisión 5): es lo que la fase 18 pide para un flujo del panel.
- **Si la fase 18 pone una opción "Cancelar"**, escribir `cancelar` la elige (decisión 2). Que esa respuesta cancele el flujo es cosa de la fase 18.
- **Las filas creadas en una misma pasada tienen el mismo `created_at`** (es la hora de la transacción): ordenar por `created_at, id` no da el orden en que arrancaron. `advance` y la vista no dependen de eso hoy; las vueltas de una Revisión deben ordenarse por `iteration`.
- **`closeQuestion` es el único cierre de una pregunta** y es condicional. `closeStep` no lo es.
- **`reportFlowSteps` trata aparte las filas `question`**: no les aplica el aviso de "paso fallido".
- **`SlackApi` ya publica bloques y actualiza mensajes**; la Entrega de archivos (fase 19) no los necesita.
- **Grabación (fase 20)** usará `waiting_emulator` con la misma idea: el estado se pone al final de la pasada, cuando lo único en marcha es la espera, y se vuelve a `running` antes de cerrar.
- **El texto del aviso de un vencimiento** cita la clave del paso (`key`), no su `name`, como los avisos de la fase 16.

### Prueba manual pendiente

Hace falta: el Slack de pruebas con los dos agentes de cara conectados (`agente-question` y `agente-fabric`), el canal de pruebas asociado a un proyecto, tu usuario permitido en ese proyecto y un runner. Todo se puede hacer con `RUNNER_DRIVER=fake`, sin gastar tokens.

1. **Actualizar cada app de Slack** (una vez por app: `agente-question` y `agente-fabric`). Lo único que cambia en el manifiesto es `settings.interactivity.is_enabled`, de `false` a `true`. Siguen los 6 permisos y los 3 eventos.
   1. Levanta primero el código nuevo (paso 2), para que el panel genere el manifiesto nuevo.
   2. En el panel: Agentes → el agente → **Asistente: conectar este agente con Slack** → **Copiar manifiesto**. Comprueba que el JSON copiado diga `"interactivity": { "is_enabled": true }`.
   3. En `https://api.slack.com/apps` → la app de ese agente → **App Manifest** → pestaña JSON → reemplaza todo por lo copiado → **Save Changes**.
   4. Los permisos no cambian, así que Slack no debería pedir reinstalar. Si muestra un aviso para reinstalar, hazlo (**Install App → Reinstall**). Los tokens no cambian: no hay que tocar Secretos.
   5. En **Interactivity & Shortcuts** de la app, el interruptor debe estar encendido, sin pedir una *Request URL* (la app usa Socket Mode).
   6. En el panel, el agente debe seguir diciendo "Slack: conectado". Si no, `docker compose restart app`.

   Opcional, antes de actualizar una de las dos apps: recorre el paso 5 con ella. Los botones se ven pero pulsarlos no hace nada en code-mill; escribir la opción en el hilo sí responde.
2. **Levantar el código nuevo**: `docker compose up -d --build` (aplica la migración `0008_pregunta`), o `docker compose stop app`, `pnpm db:migrate` y `pnpm dev`. Comprueba `curl -f http://localhost:3100/health`.
3. **Agente de fondo.** Si no existe de las pruebas anteriores, crea `clasificador` (Claude `sonnet`, sin tokens de Slack), rol: «Clasificas pedidos sobre un repositorio. No modifiques el repo. Decide si el pedido es una pregunta o pide un cambio.»
4. **Flujo.** Flujos → Nuevo flujo, nombre `flujo-prueba-17`:

   ```json
   {
     "steps": [
       {
         "key": "clasificar",
         "type": "agent",
         "config": {
           "agent": "clasificador",
           "output": {
             "type": "object",
             "properties": { "resumen": { "type": "string", "description": "El pedido en una frase" } },
             "required": ["resumen"]
           }
         },
         "next": ["preguntar"]
       },
       {
         "key": "preguntar",
         "type": "question",
         "config": {
           "text": "Entendí esto: *{{clasificar.resumen}}*. ¿Sigo?",
           "options": [
             { "value": "si", "label": "Sí, sigue" },
             { "value": "no", "label": "No" }
           ],
           "timeoutSeconds": 120
         },
         "next": ["decidir"]
       },
       {
         "key": "decidir",
         "type": "condition",
         "config": {
           "step": "preguntar",
           "field": "respuesta",
           "branches": [
             { "values": ["si"], "next": ["seguir"] },
             { "values": ["no"], "next": ["parar"] }
           ]
         }
       },
       { "key": "seguir", "type": "delivery", "config": { "kind": "text", "text": "Sigo (respuesta: {{preguntar.respuesta}})." } },
       { "key": "parar", "type": "delivery", "config": { "kind": "text", "text": "No sigo (respuesta: {{preguntar.respuesta}})." } }
     ]
   }
   ```

   La pantalla del flujo **no** debe mostrar el aviso "todavía no se puede ejecutar". Asígnalo a `agente-question` (Agentes → "Ajustes y Slack" → Flujo) y arranca el runner (`pnpm runner`).
5. **Botón.** En el canal: `@agente-question ¿qué hace este repo?`. Tras "⚙️ Recibido…", el hilo recibe la pregunta con dos botones. En el panel, la vista del flujo dice "Esperando respuesta" y el paso `preguntar` muestra la pregunta, las opciones y "quedan … s", bajando. Pulsa **Sí, sigue**. Debe pasar, en un par de segundos: el mensaje pierde los botones y dice `✅ Sí, sigue · respondió @tú`; el hilo recibe `Sigo (respuesta: si).` y `⚙️ Flujo terminado · …`; en el panel, el paso muestra "Respuesta: Sí, sigue (si)", quién respondió y "con un botón", `parar` queda "No corrió", y la bitácora tiene la respuesta.
6. **Texto.** Lanza otro en un hilo nuevo y, con la pregunta abierta, escribe en el hilo, sin mención: primero `no sé` (no pasa nada), luego `NO`. El mensaje pierde los botones (`✅ No · respondió @tú`) y el hilo recibe `No sigo (respuesta: no).` El panel dice "con un texto en el hilo".
7. **Usuario no permitido.** Lanza otro. Con la pregunta abierta, quita tu usuario de Slack de la lista del proyecto (Proyectos → el proyecto → personas) y pulsa un botón: no pasa nada, ni en Slack ni en el panel (Slack puede mostrar el botón "pensando" un momento). Escribe `si` en el hilo: tampoco. Vuelve a agregarte y pulsa: ahora sí responde. Si tienes a mano a otra persona del espacio que no esté en la lista, que pulse ella.
8. **Doble pulsación.** Lanza otro y pulsa los dos botones lo más seguido que puedas, o abre el hilo en dos ventanas (o pide a otra persona permitida) y pulsen a la vez botones distintos. En el panel debe haber **una** respuesta, el flujo toma una sola rama y el hilo recibe una sola entrega.
9. **Vencimiento sin opción por defecto.** Lanza otro y no respondas. A los dos minutos: el mensaje dice `⏱️ Venció sin respuesta`, sin botones; el hilo recibe `⚙️ La pregunta "preguntar" venció sin respuesta.` y `⚙️ Flujo: tiempo agotado · …`, sin repetir el motivo; el panel muestra el flujo en "Tiempo agotado". **No escribas después en ese hilo** salvo para probar la decisión 6: un mensaje sin mención lanzaría otro flujo.
10. **Vencimiento con opción por defecto.** Edita el flujo: agrega `"defaultOption": "no"` a `preguntar` y, si quieres esperar menos, `"timeoutSeconds": 60`. Lanza otro y no respondas. Al vencer: el mensaje dice `⏱️ Nadie respondió a tiempo. Se tomó la opción por defecto: No`; el hilo recibe `⚙️ Nadie respondió la pregunta a tiempo. Sigo con la opción por defecto: "No".`, `No sigo (respuesta: no).` y el final "Flujo terminado". Mientras espera, el panel dice `Si nadie responde, sigue con "No".`
11. **Cancelar.** Lanza otro y, con la pregunta abierta, escribe `cancelar` en el hilo. El flujo queda "Cancelado" en el acto, el mensaje pierde los botones (`Pregunta cerrada sin respuesta`) y el hilo recibe `⚙️ Flujo cancelado · …`. Repite cancelando desde el panel ("Cancelar flujo").
12. **Reiniciar `app` con la pregunta abierta.** Lanza otro (sube antes `timeoutSeconds` a 300) y, con la pregunta en el hilo, `docker compose restart app`. Cuando el agente vuelva a "conectado", pulsa un botón: responde y el flujo sigue. La pregunta no se publica dos veces.
13. **Desde el panel.** Ejecuciones → Nueva ejecución → `agente-question` → Lanzar flujo. Al llegar a `preguntar`, el flujo queda "Fallido" con `El paso "preguntar" falló: No hay un hilo de Slack donde preguntar…`.
14. **Dos agentes** (opcional). Asigna también `flujo-prueba-17` a `agente-fabric` (su app ya actualizada) y menciona a los dos en un mensaje. Cada uno publica su pregunta; el botón de una no responde la otra. Ojo con la decisión 16: escribir `si` responde las dos.
15. Repite un vistazo a la vista del flujo con la pregunta abierta y con la pregunta respondida **en tema oscuro**.
16. Al final: quita el flujo a los agentes si no lo quieres dejar.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Probado con el Slack real, tras pegar el manifiesto nuevo en las dos apps: la pregunta llega con sus botones y con la salida del paso anterior; al pulsar, el mensaje pierde los botones y dice quién respondió; la respuesta alimenta una Condición; el panel muestra pregunta, opciones y respuesta.

**Sin probar a mano:** responder con texto, usuario no permitido, doble pulsación, vencimiento con y sin opción por defecto, cancelar y reiniciar `app` con la pregunta abierta.
