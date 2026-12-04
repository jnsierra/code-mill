# Fase 19. Archivos entre pasos y Entrega de archivos

## Objetivo

Que los archivos que deja un paso lleguen al paso siguiente y que un paso Entrega los publique en el hilo.

## Requisitos previos

Fase 16.

## Tareas

- [x] Insumos de archivo: un paso Agente elige artefactos de pasos anteriores; el runner los descarga del plano de control (ruta nueva del protocolo, solo artefactos de ese flujo) y los copia a una carpeta fija del sandbox, fuera del repo. Topes de cantidad y tamaño.
- [x] Nota en el prompt con la lista de archivos recibidos.
- [x] Tipos de contenido: reconocer video, imagen, PDF y Markdown en `contentTypeFor`.
- [x] Paso Entrega, variante archivo: sube al hilo uno o varios artefactos de un paso anterior, con un texto.
- [x] Límites: 50 MiB por archivo. Si un archivo no cabe o Slack lo rechaza, el paso falla y el hilo lo dice; no se publica un enlace a medias.
- [x] Panel: los artefactos de cada paso en la vista del flujo; imágenes y video con vista previa dentro del panel.

## Fuera de alcance

Grabar (fase 20). Recomprimir video (fase 20). Generar PDF.

## Criterio de terminado

Un flujo donde un agente produce imágenes y otro arma un documento que las usa termina con ese documento publicado en el hilo. Un archivo que supera el límite hace fallar la entrega con un mensaje claro.

## Cómo verificar

Pruebas del runner con el driver falso y del notificador con el Slack de mentira. Prueba manual subiendo un archivo real al hilo.

## Notas de cierre

**Estado: terminada, falta la prueba manual** con un Slack real y el panel en un navegador (pasos al final). `pnpm lint`, `pnpm typecheck`, `pnpm test` (977 pruebas, 45 nuevas) y `pnpm build` pasan. Se tocó el runner y `job.ts`, así que se corrió `pnpm test:sbx` (dos veces, la segunda después del último cambio): 9 de 9, con una prueba nueva en la que un sandbox real recibe un archivo y Claude lo lee; `sbx ls` quedó sin sandboxes. **No hubo migración** ni cambios en el esquema (solo comentarios). **No cambió nada de Slack**: ni el manifiesto ni las apps; `files:write` ya estaba.

**No se probó:** nada contra un Slack real. En concreto, que `files.uploadV2` con varios archivos los publique en **un solo mensaje del hilo** con el texto (se apoya en cómo `@slack/web-api` 8.5 agrupa la subida; ver decisión 3), y qué códigos devuelve Slack al rechazar. Tampoco se vieron las pantallas en un navegador, ni en tema claro ni en oscuro: que la imagen y el video se pinten y que el video se pueda adelantar. No se corrió un flujo de punta a punta con un runner (ni falso ni `sbx`) contra el servidor: cada tramo se probó por separado. El contenedor `app` sigue con el código anterior.

### Qué quedó hecho y dónde

- **`packages/core`**
  - `flows.ts`: `flowExecutionProblems` ya solo rechaza la Grabación. `FLOW_LIMITS` gana `maxInputFiles` (20), `maxInputFilesBytes` (200 MiB) y `maxDeliveryFileBytes` (50 MiB). `FlowStepInputData` gana `files`, y `buildFlowStepInstruction` escribe la nota. `FLOW_STEP_TYPES_WITH_FILES` y la regla nueva del validador. `formatFileSize`.
  - `prompt.ts`: `SANDBOX_INPUTS_DIR` (`/home/agent/insumos`).
  - `runner-protocol.ts`: `inputFiles` en el trabajo, `ARTIFACT_NAME_PATTERN` (se movió aquí desde el servidor, para que el runner lo use) y `OVERSIZED_ARTIFACT_EVENT_KEY`.
  - `flow-runs-api.ts`: `fileDeliverySchema`, `flowStepInputFilesSchema`, `FILE_DELIVERY_TIMEOUT_SECONDS`, y `files` en la vista de cada paso y de cada vuelta.
- **Servidor**
  - `flows/service.ts`: `stepInputs` y `stepFiles` (qué archivos recibe un paso), el tope en `startAgentRun`, la variante de archivos en `runDelivery`, `finishFileDelivery`, y en `advance` el vencimiento y el cierre de una entrega abierta.
  - `flows/step-output.ts`: `loadStepInputFiles`. `runs/service.ts`: `buildJob` pone `inputFiles`.
  - `routes/runner-protocol.ts`: `GET /api/runner/runs/:id/input-files/:artifactId` y `contentTypeFor` con video, imagen, PDF y Markdown.
  - `routes/runs.ts`: la descarga de un artefacto atiende `Range`. `routes/flow-runs.ts`: `files` por paso y por vuelta. `routes/flows.ts`: la vista previa de un paso muestra la nota con un archivo de ejemplo.
  - `slack/api.ts`: `uploadFiles` y `SlackRejectedError`. `slack/bolt.ts`: su implementación. `slack/notifier.ts`: `reportFileDeliveries`, dentro de `reportToSlack`.
- **Runner**: `job.ts` (`writeInputFiles`, antes de arrancar el motor), `control-plane.ts` (`downloadInputFile`), `artifacts.ts` (lo omitido por tamaño queda como dato) y, para probar sin motores, `RUNNER_FAKE_ARTIFACTS=1` (`fake-engine.ts`, `config.ts`, `.env.example`).
- **Panel**: `StepFiles.tsx` (componente nuevo) y, en la vista del flujo, los archivos de cada paso bajo su resultado, el estado de una Entrega de archivos y la bitácora. La ayuda del editor JSON explica `inputs.files` y la entrega `files`. Estilos nuevos (`.step-files`) solo con variables de `tokens.css`.
- **Pruebas nuevas (45)**: 5 en `packages/core/src/flows.test.ts` ("archivos entre pasos"); 12 en `apps/server/src/flow-runs.test.ts` ("archivos entre pasos"; se quitó la que esperaba un 409); 9 en `apps/server/src/slack.test.ts` ("entrega de archivos"); 13 en `apps/runner/src/runner.test.ts`; 3 en `apps/runner/src/control-plane.test.ts` (archivo nuevo: la descarga contra un servidor HTTP local); 4 en `apps/web/src/App.test.tsx` ("archivos de los pasos"); y una en `sbx.integration.test.ts`.
- `docs/arquitectura.md` (modelo de datos, "Archivos entre pasos", "Entrega de archivos", validación, motor, Slack, artefactos, panel, reglas) y `CLAUDE.md` quedaron actualizados.

### Cómo se cubrió el criterio de terminado

| Criterio | Prueba |
|---|---|
| Un agente produce imágenes, otro arma un documento que las usa y el documento se publica en el hilo | `slack.test.ts`, "un agente produce imágenes, otro arma un documento con ellas y el documento se publica en el hilo" (con el Slack de mentira). Que el segundo paso **recibe** las imágenes: `flow-runs.test.ts`, "el paso siguiente recibe los archivos…"; `runner.test.ts`, "los descarga y los copia a la carpeta fija…"; y, con un sandbox real, `sbx.integration.test.ts`, "un paso de un flujo recibe un archivo de un paso anterior y lo lee" |
| Un archivo que supera el límite hace fallar la entrega con un mensaje claro | `flow-runs.test.ts`, "si el paso de origen dejó un archivo que no cupo ni como artefacto…" (el caso real: ver decisión 6) y "un archivo que supera el límite…"; en el hilo, `slack.test.ts`, "un archivo que supera el límite hace fallar la entrega con un mensaje claro, también en el hilo" |
| Slack lo rechaza: el paso falla, el hilo lo dice, nada a medias | `slack.test.ts`, "si Slack rechaza los archivos, el paso falla, el hilo lo dice y no queda nada a medias" |
| Solo artefactos de ese flujo | `flow-runs.test.ts`, "el runner solo descarga los archivos elegidos para su ejecución" |
| Topes de cantidad y tamaño | `flow-runs.test.ts` ("más archivos de los que admite…", "archivos que suman más del tope…") y `runner.test.ts` ("más archivos que el tope…") |
| Tipos de contenido | `flow-runs.test.ts` (`image/png`, `text/markdown`, `video/mp4`) |
| Panel | `App.test.tsx`, "archivos de los pasos" (lo que se pinta) |

Además: un origen sin archivos, un nombre o un paso que no pueden ser una ruta, dos archivos que se pisarían, una descarga que el servidor niega, perder la ejecución al descargar, un error pasajero de Slack, sin tokens y vencimiento, un archivo que ya no está en disco, cancelar con la entrega abierta, el orden respecto de una entrega de texto anterior, los archivos de la última vuelta de un autor con Revisión, y un flujo del panel.

### Decisiones

El archivo de la fase decía qué; el cómo se decidió aquí. **Conviene que la persona dueña lea los puntos 1 a 9.**

1. **La Entrega de archivos espera a Slack; las de texto y de branch siguen sin esperar.** La fase pide que el paso falle si Slack rechaza el archivo, y un paso que ya cerró como terminado no puede fallar después. Así que esta variante queda abierta (`running`, sin ejecución, como una Pregunta) hasta que el sondeo de Slack sube los archivos y la cierra. El motor sigue sin hablar con Slack. Mientras tanto el flujo está en `running` y lo que sigue al paso espera. Contradice a propósito la decisión 1 de la fase 16 ("una Entrega no espera a Slack") **solo para esta variante**. **A revisar.**
2. **Espera 15 minutos** (`FILE_DELIVERY_TIMEOUT_SECONDS`, constante, no configurable por paso). Un error pasajero (red, límite de peticiones, agente sin tokens) se reintenta cada 2 s dentro de ese plazo; un rechazo de Slack falla en el acto. Pasado el plazo, el paso falla con `Slack no recibió los archivos a tiempo: no se publicó ninguno`. Consecuencia: **con el agente sin tokens de Slack, un flujo de Slack con esta entrega falla a los 15 minutos**; con las de texto termina bien aunque nada llegue. **A revisar.**
3. **Todos los archivos van en un solo mensaje, con el texto.** "No se publica un enlace a medias" se leyó así: o salen todos o ninguno, y si falla no se publica el enlace al panel que sí publican las ejecuciones sueltas ("No pude adjuntar…"). Se usa una sola llamada a `filesUploadV2` con `file_uploads` e `initial_comment`. No está probado contra Slack.
4. **Se entregan todos los artefactos del paso**, no una selección: la definición de la fase 14 solo tiene `step`. Para entregar "el documento y no las imágenes", el paso que arma el documento debe dejar en su carpeta de artefactos solo el documento (lo que recibe de otros no cuenta: está en otra carpeta).
5. **Una entrega sin nada que entregar falla** (`No hay archivos que entregar: el paso "x" no dejó ninguno`, o `no corrió`). Se prefirió a terminar bien sin publicar nada.
6. **Un archivo de más de 50 MiB hace fallar la entrega aunque los demás quepan.** Ese archivo nunca llega al servidor: el runner lo omite al recoger los artefactos. Para que el criterio se cumpla de verdad, el runner ahora deja dicho en el evento `log` (`oversizedArtifact`: nombre y tamaño) lo que omitió por tamaño, y la Entrega de archivos de ese paso falla nombrándolo. Solo afecta a la Entrega: el paso que lo produjo termina bien y un paso que reciba sus archivos no se entera. **A revisar** si se prefiere entregar lo que sí cabe.
7. **Los archivos recibidos van a `/home/agent/insumos/<paso>/<nombre>`**, una subcarpeta por paso de origen, y **la nota va dentro del pedido**, no en la parte de confianza del prompt: los nombres los escribió un agente. Cuando un paso recibe archivos, su pedido deja de ser el texto original a secas: empieza por "Pedido original de la persona:", igual que cuando recibe salidas.
8. **Topes de los insumos: 20 archivos y 200 MiB entre todos los orígenes.** Si se pasan, el paso falla sin crear ejecución; no se recorta la lista. El runner los descarga uno a uno a memoria, como ya sube los artefactos. **A revisar** los números.
9. **Se toman los archivos de la última vuelta que terminó bien** del paso de origen (lo que anticipaba la fase 18). `inputs.files` vale también en una Revisión.
10. **El validador rechaza pedir archivos a una Condición, una Pregunta o una Entrega** (código `unknown_step`). Antes solo comprobaba que el paso existiera y corriera antes. Una definición guardada con ese error deja de poder restaurarse hasta corregirla; no hay ninguna en `seeds/`.
11. **Tipos de contenido.** Imagen: `png`, `jpg`, `jpeg`, `gif`, `webp`. Video: `mp4`, `m4v`, `mov`, `webm`. `pdf`. Markdown: `md` y `markdown`, que **pasan de `text/plain` a `text/markdown`**. SVG se deja fuera a propósito (puede llevar scripts) y sale como bytes. Los artefactos ya guardados conservan el tipo con el que entraron.
12. **Vista previa.** Imagen y video se pintan con `<img>` y `<video>` apuntando a la misma ruta de descarga, que sigue respondiendo `content-disposition: attachment`. PDF y Markdown **no** se abren dentro del panel: solo se descargan. La ruta ahora atiende `Range` porque un reproductor de video lo necesita (Safari no reproduce sin él).
13. **Sin hilo** (flujo del panel o la API), la Entrega de archivos termina bien en el acto y deja la lista en su salida, como la de texto (decisión 8 de la fase 16).

### Desvíos del plan

- **`flow_run_steps` reutiliza dos columnas de la Pregunta**, sin migración: `waiting_until` (plazo de la entrega) y `slack_asked_at` (la subida está tomada). Evita columnas nuevas; a cambio, una fila `running` sin ejecución ya no es siempre una pregunta: hay que mirar el `type`.
- **Si `app` muere a mitad de una subida**, la marca `slack_asked_at` queda puesta y nadie reintenta: la entrega vence a los 15 minutos. Se prefirió a arriesgar una publicación doble. Y si la subida termina justo después de vencer, los archivos están en el hilo y el paso figura fallido.
- **`RUNNER_FAKE_ARTIFACTS`** no estaba en el plan. Sin él, con el runner falso ningún paso deja archivos y la fase no se puede recorrer a mano sin gastar tokens.
- **La vista previa del prompt** (`GET /api/flows/:id/steps/:key/preview`) muestra la nota con un archivo de ejemplo inventado.
- **La pantalla de una ejecución suelta no cambió**: sigue listando sus archivos solo para descargar. La vista previa está en la vista del flujo, que es lo que pedía la tarea.
- **No se agregó nada a `secrets.test.ts`**: la ruta nueva devuelve bytes de un artefacto, no secretos. `access.test.ts` la recorre sola (401 sin token).
- **El panel no tiene pruebas de interacción**, como en las fases anteriores: se probó lo que se pinta.
- **No se generó ningún PDF ni se recomprime video** (fuera de alcance).

### Lo que la fase siguiente necesita saber

- **Grabación (fase 20)**: `recording` ya está en `FLOW_STEP_TYPES_WITH_FILES`, así que `inputs.files` y la Entrega de archivos aceptan una Grabación como origen sin tocar el validador. `stepFiles` toma los artefactos de la ejecución de la fila (`run_id`): si la grabación sube su video y sus pantallazos como artefactos de su ejecución, lo demás funciona tal cual.
- **Recomprimir el video** va antes de subirlo como artefacto: hoy un archivo de más de 50 MiB se omite y deja el evento `oversizedArtifact`, que hace fallar la Entrega. Si tras recomprimir aún no cabe, ese mismo mecanismo ya da el mensaje en el hilo.
- **Una fila `running` sin `run_id`** puede ser una Pregunta o una Entrega de archivos. `isOpenQuestion` e `isOpenDelivery` (en `flows/service.ts`) las distinguen; `waiting_emulator` tendrá que convivir con las dos.
- **`SlackApi` tiene `uploadFiles`**: cualquier Slack de mentira nuevo debe implementarlo.
- **`contentTypeFor`** está en `routes/runner-protocol.ts` y se aplica al recibir el artefacto; para un tipo nuevo se agrega a `CONTENT_TYPES`.
- **Diseñador (fase 22)**: los orígenes válidos de archivos son los pasos anteriores de tipo Agente, Revisión o Grabación; los topes están en `FLOW_LIMITS`.
- Los eventos de la bitácora de una Entrega de archivos traen `files` (cuántos) y, publicada, `published: 'slack'`.

### Defecto encontrado en la prueba manual (4 dic 2026)

En la primera prueba con Slack real, "⚙️ Flujo terminado" llegó al hilo **antes** que el mensaje con los archivos. `filesUploadV2` devuelve cuando Slack acepta la subida, y Slack publica el mensaje un momento después; el sondeo cerraba la entrega y publicaba el final 10 ms más tarde. El Slack de mentira publica en el acto, por eso ninguna prueba lo veía.

Corregido en `apps/server/src/slack/upload-wait.ts`: después de subir, `uploadFiles` (`bolt.ts`) lee el hilo con `conversations.replies` cada 500 ms, hasta 15 s, hasta ver un mensaje con los archivos subidos. Si no aparece a tiempo o no se puede leer el hilo, devuelve igual sin fallar la entrega (Slack ya aceptó los archivos) y sin dejar aviso en el log, porque `webSlackApi` no recibe uno. Usa permisos que la app ya tenía: el manifiesto no cambia.

### Prueba manual pendiente

Hace falta: el Slack de pruebas con `agente-question` conectado, el canal de pruebas asociado a un proyecto, tu usuario permitido en ese proyecto y un runner. **No hay que tocar ninguna app de Slack**: el manifiesto no cambió y `files:write` ya estaba (si a alguna app le faltara ese permiso, la entrega fallaría con `missing_scope` y lo diría en el hilo). Los pasos 1 a 9 se hacen con el runner falso, **sin gastar tokens**; el 10 y el 11 necesitan `sbx` y gastan tokens.

1. **Levantar el código nuevo**: `docker compose up -d --build`, o `docker compose stop app` y `pnpm dev`. No hay migración. Comprueba `curl -f http://localhost:3100/health`.
2. **Runner falso que deja archivos.** En `.env.runner`: `RUNNER_DRIVER=fake` y `RUNNER_FAKE_ARTIFACTS=1`. Después `pnpm build` y `pnpm runner`.
3. **Dos agentes de fondo** (Agentes → Nuevo, Claude `sonnet`, sin tokens de Slack): `capturador` y `redactor`, con cualquier rol (el runner falso no lo lee).
4. **Flujo.** Flujos → Nuevo flujo, nombre `flujo-prueba-19`:

   ```json
   {
     "steps": [
       { "key": "capturar", "type": "agent", "config": { "agent": "capturador" }, "next": ["armar"] },
       {
         "key": "armar",
         "type": "agent",
         "config": { "agent": "redactor" },
         "inputs": { "files": [{ "step": "capturar" }] },
         "next": ["entregar"]
       },
       {
         "key": "entregar",
         "type": "delivery",
         "config": { "kind": "files", "step": "armar", "text": "Aquí está el documento." }
       }
     ]
   }
   ```

   La pantalla del flujo **no** debe mostrar el aviso "todavía no se puede ejecutar". En el paso `armar`, la vista previa del prompt debe traer `Archivos que dejó el paso "capturar"` con `/home/agent/insumos/capturar/archivo-de-ejemplo.png`.
5. **Validador.** En el editor, cambia en `armar` `"files": [{ "step": "capturar" }]` por `"files": [{ "step": "entregar" }]`: antes de guardar debe salir `Paso "armar" (inputs.files.0): Se refiere al paso "entregar", que no corre antes que este.` Deshaz el cambio sin guardar. (La regla nueva, pedir archivos a un paso que no los deja, queda cubierta por las pruebas automáticas.)
6. **De punta a punta en Slack.** Asigna el flujo a `agente-question` (Agentes → "Ajustes y Slack" → Flujo) y en el canal escribe `@agente-question arma el manual`. Debe pasar, en este orden en el hilo:
   - `⚙️ Recibido. Puedes seguir el flujo aquí: …`;
   - **un solo mensaje** con el texto `Aquí está el documento.` y dos archivos adjuntos, `simulado.md` y `simulado.png`. **Esto es lo que ninguna prueba automática comprueba**: que sea un mensaje y no dos, que esté en el hilo y no en el canal, y que el texto acompañe a los archivos;
   - `⚙️ Flujo terminado · …`.
   - Abre el `simulado.md` del hilo: debe listar `capturar/simulado.md` y `capturar/simulado.png` (lo que `armar` recibió).
7. **Panel**, en la vista de ese flujo (Ejecuciones → Ejecuciones de flujo):
   - `capturar` y `armar` muestran "Archivos que dejó (2)", con la **vista previa de `simulado.png`** (es una imagen de un píxel: se ve un recuadro casi vacío) y los dos archivos con su botón de descarga;
   - `entregar` muestra el texto, "Archivos del paso armar · publicados en el hilo" y "Archivos de la entrega (2)";
   - la bitácora dice `entregar … 2 archivos, espera a Slack` y luego `2 archivos en el hilo`;
   - abre la ejecución de `armar`: su pedido termina con la lista de archivos recibidos y su log tiene `insumos: 2 archivos en /home/agent/insumos (capturar/simulado.md, capturar/simulado.png)`;
   - descarga un archivo: baja, no se abre como página.
   - Míralo también **en tema oscuro**.
8. **Desde el panel, sin hilo.** Ejecuciones → Nueva ejecución → `agente-question` → Lanzar flujo. Termina "Terminado" sin publicar nada; `entregar` dice "sin hilo de Slack: quedan aquí" y lista los archivos.
9. **Cancelar.** Detén el runner, lanza otro desde Slack y escribe `cancelar` en el hilo: el flujo queda "Cancelado" y no se sube nada. Vuelve a arrancar el runner. El vencimiento de 15 minutos, el rechazo de Slack y cancelar con la entrega ya abierta quedan cubiertos solo por las pruebas automáticas: la entrega dura abierta un par de segundos, y provocar un rechazo exige romper la app de Slack.
10. **Con motores reales** (gasta tokens; `RUNNER_DRIVER=sbx`, quita `RUNNER_FAKE_ARTIFACTS`). Cambia los roles:
    - `capturador`: «Crea en la carpeta de artefactos dos imágenes PNG pequeñas y distintas, `uno.png` y `dos.png` (por ejemplo con Python o con ImageMagick si están; si no, escribe los bytes de un PNG válido). No modifiques el repo.»
    - `redactor`: «Con los archivos que recibes, escribe en la carpeta de artefactos un único archivo `informe.md` que nombre cada imagen recibida y diga su tamaño en bytes. No dejes ningún otro archivo ahí. No modifiques el repo.»

    Lanza desde Slack. El hilo debe recibir un mensaje con `informe.md` y el texto; el informe debe nombrar `uno.png` y `dos.png`. En el panel, `capturar` muestra las dos imágenes con vista previa. Al final, `sbx ls` sin sandboxes `cm-`.
11. **Archivo que no cabe** (gasta tokens). Cambia el rol de `redactor` por: «Crea en la carpeta de artefactos `informe.md` con una línea y, además, un archivo `grande.bin` de 60 MiB con `dd if=/dev/zero of=/home/agent/artifacts/grande.bin bs=1M count=60`.» Lanza desde Slack. `armar` termina bien (su log dice `artefacto omitido: grande.bin: pesa más de 50 MiB`), y el hilo recibe `⚙️ El paso "entregar" falló: No se entregó ningún archivo: grande.bin pesa 60,0 MiB, y el máximo por archivo es 50,0 MiB` y luego `⚙️ Flujo fallido · …`, **sin** ningún archivo adjunto.
12. **Video en el panel** (opcional; con `sbx`). Hace falta un `.mp4` entre los artefactos de un paso, y la imagen del sandbox no trae con qué generarlo: si el repo del proyecto tiene alguno, pide a `capturador` que lo copie a la carpeta de artefactos. La vista del flujo debe mostrar el reproductor y dejar adelantar el video; pruébalo en Safari y en Chrome. Si no hay un `.mp4` a mano, esta comprobación puede esperar a la fase 20, que es la que produce video.
13. **Reiniciar `app` a mitad** (lo pide `CLAUDE.md`): lanza desde Slack y `docker compose restart app` mientras corre `armar`. Al volver, el flujo termina y el hilo recibe los archivos **una sola vez**.
14. Al final: quita el flujo a `agente-question` si no lo quieres dejar, y devuelve `.env.runner` a como estaba.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Probado con el Slack real y el runner falso (`RUNNER_FAKE_ARTIFACTS=1`): un paso recibe los archivos de otro; la Entrega publica un solo mensaje en el hilo con el texto y los dos archivos; el panel muestra los archivos con vista previa y descarga. Se encontró y corrigió el defecto de orden descrito arriba, y se volvió a probar.

**Sin probar a mano:** agentes reales que producen archivos, el archivo de más de 50 MiB, el video y una entrega lanzada desde el panel.
