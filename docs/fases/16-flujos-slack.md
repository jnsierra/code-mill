# Fase 16. Flujos desde Slack

## Objetivo

Que mencionar a un agente de cara con flujo lance el flujo, que el hilo quede ligado a él y que el resultado vuelva al hilo.

## Requisitos previos

Fase 15. Leer "Slack en la 0.1" y las reglas 3 y 7.

De la fase 15 (leer sus notas de cierre): `createFlowRun` está en `apps/server/src/flows/service.ts` y hoy solo acepta lo que viene del panel; `flow_runs` todavía no tiene las columnas de Slack ni `slack_reported_at`, que entran con la migración de esta fase junto al índice único; un paso que el motor todavía no ejecuta se rechaza al lanzar, así que Entrega hay que quitarlo de `flowExecutionProblems` y darle su caso en `advance`; y un flujo solo llega a un estado final cuando no queda ninguna ejecución suya viva.

## Tareas

- [x] `handler.ts`: si el agente mencionado tiene flujo, llama a `createFlowRun` en lugar de `createRun`. Sin flujo, todo sigue igual.
- [x] Índice único parcial: un flujo activo por canal, hilo y agente de cara. Las ejecuciones de los pasos no llevan columnas de Slack.
- [x] Con un flujo activo: una mención avisa que ya hay uno en curso; una respuesta sin mención se ignora; `cancelar` cancela el flujo entero.
- [x] Aviso de inicio con enlace a la vista del flujo y aviso final (estado, duración, costo total) por sondeo de `flow_runs.slack_reported_at`.
- [x] Paso Entrega, variantes texto y nombre de branch. El texto puede incluir campos de salidas anteriores, insertados como dato.
- [x] Aviso en el hilo cuando un paso falla, con el nombre del paso.
- [x] Comprobar que Slack sigue entregando cada mención dos veces y se crea un solo flujo.
- [x] Actualizar `docs/guias/alta-de-agente.md`: asignar un flujo y cómo se comporta el hilo.

## Fuera de alcance

Botones (fase 17). Subir archivos desde un paso Entrega (fase 19).

## Criterio de terminado

Una mención a un agente con flujo crea una sola ejecución de flujo; el hilo recibe el inicio, las entregas y el final. `cancelar` detiene el flujo. Un agente sin flujo se comporta como antes. Dos agentes de cara pueden tener cada uno su flujo en el mismo hilo.

## Cómo verificar

Pruebas en `apps/server/src/slack.test.ts` con el Slack de mentira. Prueba manual en el canal de pruebas con los dos agentes.

## Notas de cierre

**Estado: terminada, falta la prueba manual** en el canal de pruebas con los dos agentes (pasos al final). `pnpm lint`, `pnpm typecheck`, `pnpm test` (869 pruebas) y `pnpm build` pasan. No se tocó el runner, el driver, los adaptadores ni `job.ts`, así que no se corrió `pnpm test:sbx`.

**No se probó:** nada contra un Slack real, ni un flujo lanzado desde Slack con un runner real (`sbx` o falso), ni el sondeo de `SlackManager` publicando avisos de flujo con tokens de verdad. Todo lo de Slack se probó con el Slack de mentira de `slack.test.ts`. La migración se aplicó solo a las bases temporales de las pruebas; la base del panel no se tocó.

### Qué quedó hecho y dónde

- **Base**: migración `0007_flujos_slack`.
  - `flow_runs`: `slack_channel_id`, `slack_thread_ts`, `slack_user_id`, `slack_reported_at`; índice único parcial `flow_runs_one_active_per_slack_thread_agent` (canal, hilo y agente de cara, entre los flujos activos); y las comprobaciones `flow_runs_slack_thread_complete` y `flow_runs_slack_origin_has_thread`.
  - `flow_run_steps`: `slack_reported_at`.
  - `runs`: la comprobación `runs_slack_origin_has_thread` ahora exime a las ejecuciones que son paso de un flujo (ver desvíos).
- **`packages/core`**
  - `flows.ts`: `delivery` entra en `RUNNABLE_FLOW_STEP_TYPES`; `flowExecutionProblems` rechaza solo la Entrega de archivos (`config.kind`); `renderFlowText`, `FLOW_TEXT_MISSING_VALUE` y `FLOW_TEXT_MAX_VALUE_CHARS`.
  - `slack.ts`: `escapeSlackText`.
  - `entities.ts`: las columnas nuevas en `flowRunSchema` y `flowRunStepSchema`.
- **Servidor**
  - `flows/service.ts`: `createFlowRun` acepta `slack` y traduce el choque del índice a un 409 ("Este agente ya tiene un flujo en curso en este hilo"); `requestFlowCancel` acepta quién lo pidió en Slack; el caso Entrega en `advance` (`runDelivery`); `stepFailure` se exporta.
  - `slack/handler.ts`: lanza el flujo si el agente tiene uno; flujo activo, cancelar y los resultados `flow_created`, `flow_busy` y `flow_cancel_requested`; `flowRunUrl`.
  - `slack/notifier.ts`: `reportFlowSteps`, `reportFinishedFlowRuns` y `reportToSlack`, que es lo que ahora llama el sondeo de `SlackManager`. `reportFinishedRuns` ya no mira las ejecuciones de los pasos.
- **Panel**: solo dos textos (pantalla del agente y lista de flujos) que decían que Slack todavía lanzaba ejecuciones sueltas. La vista del flujo ya muestra la salida de un paso Entrega (lo entregado) sin cambios.
- **Pruebas nuevas**: 16 en `apps/server/src/slack.test.ts` ("flujos desde Slack") y 3 en `packages/core/src/flows.test.ts` (`renderFlowText`). Se ajustaron dos que daban por hecho que una Entrega no se ejecutaba.
- `docs/arquitectura.md` ("Slack en la 0.1", modelo de datos, tipos de paso, reglas), `docs/guias/alta-de-agente.md` y `CLAUDE.md` quedaron actualizados.

### Cómo se cubrió el criterio de terminado

| Criterio | Prueba en `slack.test.ts`, "flujos desde Slack" |
|---|---|
| Una mención crea una sola ejecución de flujo | "lanza el flujo, ligado al hilo…" y "Slack entrega la mención dos veces y se crea un solo flujo" (en el canal y en un hilo, más el `event_id` repetido) |
| El hilo recibe el inicio, las entregas y el final | "lanza el flujo…" (inicio) y "el hilo recibe las entregas, con los campos como dato, y el final con el costo total" |
| `cancelar` detiene el flujo | "cancela el flujo entero…" (paso en cola) y "con un paso en manos de un runner…" (queda `cancelling` hasta que el runner confirma) |
| Un agente sin flujo se comporta como antes | Las 40 pruebas anteriores del archivo, sin cambios, y "un agente con flujo y otro sin flujo conviven en el hilo" |
| Dos agentes de cara, cada uno su flujo en el mismo hilo | "dos agentes de cara tienen cada uno su flujo en el mismo hilo" |
| Aviso cuando un paso falla, con su nombre | "cuando un paso falla, el hilo lo dice…" |
| Índice único | "la base admite un solo flujo activo por hilo y agente, y el servicio lo responde como 409" |

Además: flujo inactivo, mención sin texto, flujo que supera su tiempo, Slack que falla al publicar (reintento sin perder el orden), sin tokens, respuesta en el hilo con el flujo terminado y un flujo del panel con entregas.

### Decisiones

El archivo de la fase decía qué; el cómo se decidió aquí. **Conviene que la persona dueña lea los puntos 1 a 8**: se notan en el hilo.

1. **Una Entrega no espera a Slack.** El motor arma el mensaje, lo guarda en la salida del paso y lo cierra como terminado en el acto; publicar es cosa del sondeo de Slack. Así el motor sigue sin hablar con Slack dentro de su transacción, y un Slack caído o un agente sin tokens no detienen el flujo. La contracara: un flujo puede quedar "Terminado" con una entrega que nunca llegó al hilo (se deja de intentar a la hora, igual que el final de una ejecución). Queda en el log del servidor, no en la bitácora del flujo.
2. **Al hilo llega solo lo que una Entrega diga.** La respuesta de texto de cada agente (el `result` de su ejecución) y sus artefactos no se publican: quedan en el panel. Un flujo sin pasos Entrega publica solo el inicio y el final. Para que un flujo "responda" hay que darle una salida con un campo de texto y una Entrega que lo cite (`{{paso.campo}}`).
3. **Los campos entran escapados.** `&`, `<` y `>` de cada valor se escapan: lo que dejó un agente no puede mencionar a nadie (`<!channel>`, `<@U…>`) ni formar un enlace. El formato de Slack (`*negrita*`, etc.) sí se interpreta. El texto fijo del paso, que escribe un administrador, no se escapa. Cada valor se recorta a 3 000 caracteres y el mensaje a 11 000. Un campo sin valor sale como `(sin valor)`. Las listas de valores simples salen separadas por comas; lo demás, como JSON.
4. **El aviso de un paso fallido y el final no repiten el motivo.** Primero sale `⚙️ El paso "x" falló: …` y luego `⚙️ Flujo fallido · duración · costo · enlace`. Si el flujo falla sin que un paso haya fallado (tope de costo, tiempo del flujo), el motivo va en el final. "El nombre del paso" es su clave (`key`), la misma que usa el error del flujo; el `name` opcional no se usa.
5. **La duración del final cuenta desde que se creó el flujo**, esperas y cola incluidas.
6. **Terminado el flujo, una respuesta sin mención lanza otro flujo** si ese agente fue el último que atendió el hilo, con la conversación previa como dato. Es lo mismo que ya hacían las ejecuciones sueltas, y la tarea solo pedía ignorar la respuesta "con un flujo activo". Con un flujo caro (desarrollo), un "gracias" en el hilo lanza otro: si no se quiere, es un cambio de una línea en `handler.ts`, pero es una decisión de producto. **A revisar por la persona dueña.**
7. **Un agente con flujo nunca cae a una ejecución suelta desde Slack.** Con el flujo inactivo o inválido, el hilo recibe `⚙️ No pude lanzar el flujo: …` con el motivo (el mismo texto del 409 del panel). Coincide con la decisión 6 de la fase 15.
8. **Un flujo del panel con pasos Entrega corre igual**: la entrega queda en la salida del paso y no se publica en ningún lado.
9. **`cancelar` desde Slack** deja en la bitácora "cancelada desde Slack" y en la auditoría (`flow_run.cancel`, sin autor del panel) el usuario de Slack. Si el agente tiene a la vez un flujo y una ejecución suelta activos en el hilo (se le asignó el flujo con una en curso), cancela los dos.
10. **Orden en el hilo.** Las entregas y los fallos salen por orden de cierre del paso; si Slack falla con uno, los demás de ese flujo esperan a la pasada siguiente. El final espera a que salgan (o a que pase la hora).
11. **La Entrega de branch no comprueba que el branch exista** en el remoto: publica el nombre fijado al crear el flujo. Si ningún paso escribió, ese branch no existe. Poner la entrega después de un paso que escribe es cosa de quien diseña el flujo.
12. **Una Entrega corre aunque el flujo haya llegado a su tope de costo**: no cuesta nada.

### Desvíos del plan

- **Se relajó una comprobación de `runs`.** Los pasos de un flujo heredan el origen del flujo (fase 15), y `runs_slack_origin_has_thread` exigía hilo a todo lo de origen `slack`, mientras `runs_flow_step_without_slack` se lo prohíbe a los pasos. Sin tocarla, ningún flujo de Slack podía arrancar un paso. Ahora exime a las ejecuciones con `flow_run_step_id`. No toca ninguna regla: la regla 3 habla de ejecuciones por hilo, y las de fondo no ocupan hilo. La alternativa era dar a los pasos otro origen, que cambiaba lo que la fase 15 dejó y los filtros del panel.
- **`flow_run_steps.slack_reported_at`** no estaba en el modelo de datos. Hace falta para publicar por sondeo las entregas y los fallos de paso con la misma garantía que el final (marcar antes de publicar, desmarcar si falla).
- **No hay pruebas nuevas en `packages/db`**: las restricciones nuevas se prueban en `slack.test.ts`, junto a la del índice de las ejecuciones.
- **No se agregó nada a `secrets.test.ts`**: no hay rutas nuevas.
- **El aviso de inicio y una Entrega que sea el primer paso pueden cruzarse**: el inicio lo publica el manejador después de crear el flujo, y la entrega, el sondeo (cada 2 s). En la práctica el inicio sale antes; no está garantizado.
- **"Comprobar que Slack sigue entregando cada mención dos veces"** se hizo con las cargas de `slack/fixtures/`, que no son grabaciones reales. Comprobarlo contra Slack es parte de la prueba manual (paso 5).

### Lo que la fase siguiente necesita saber

- **Pregunta (fase 17)** necesita `waiting_until` y los datos de la pregunta en `flow_run_steps`, que siguen sin existir. A diferencia de la Entrega, la Pregunta **sí** espera: su fila queda en `running` sin `run_id`, y hoy nadie cierra una fila así; hay que darle su forma de cerrarse y usar el estado `waiting_answer`.
- **El manejador ya separa "flujo activo".** Con un flujo activo, hoy un mensaje solo puede cancelar (`flow_busy` para todo lo demás). La respuesta a una pregunta abierta entra en ese mismo punto de `handler.ts`, antes de devolver `flow_busy`.
- **`renderFlowText` y `escapeSlackText`** sirven tal cual para el texto de una Pregunta.
- **`SlackApi` no cambió**: sigue sin publicar bloques ni actualizar mensajes, y `bolt.ts` no escucha acciones. El manifiesto sigue con la interactividad apagada; activarla y actualizar las apps es de la fase 17.
- **El notificador publica por paso** con `flow_run_steps.slack_reported_at`. La Entrega de archivos (fase 19) puede usar el mismo mecanismo: hoy `reportFlowSteps` solo publica `output.text`; hay que quitar `kind: files` de lo que rechaza `flowExecutionProblems` y de `runDelivery`.
- **Revisión (fase 18)**: `reportFlowSteps` avisa de todo paso `failed` o `timed_out`. Si una vuelta de revisión deja filas fallidas que no hacen fallar el flujo, habrá que afinar ese filtro.
- `SlackOutcome` tiene tres resultados nuevos; `SlackManager` solo los registra en el log.

### Prueba manual pendiente

Hace falta: el Slack de pruebas con los dos agentes de cara ya conectados (`agente-question` y `agente-fabric`), el canal de pruebas asociado a un proyecto, tu usuario permitido en ese proyecto, y un runner. **No hay que actualizar ni reinstalar ninguna app de Slack**: el manifiesto no cambió (6 permisos, 3 eventos, interactividad apagada). Los pasos 1 a 9 se pueden hacer con `RUNNER_DRIVER=fake`, sin gastar tokens; el 10 necesita `sbx` y un repo propio con push.

1. **Levantar el código nuevo**: `docker compose up -d --build` (aplica la migración `0007_flujos_slack`), o `docker compose stop app`, `pnpm db:migrate` y `pnpm dev`. Comprueba `curl -f http://localhost:3100/health` y que los dos agentes digan "Slack: conectado".
2. **Agente de fondo.** Si no existe de la prueba de la fase 15, crea `clasificador` (Claude `sonnet`, sin tokens de Slack), rol: «Clasificas pedidos sobre un repositorio. No modifiques el repo. Decide si el pedido es una pregunta o pide un cambio.»
3. **Flujo.** Flujos → Nuevo flujo, nombre `flujo-prueba-16`:

   ```json
   {
     "maxCostUsd": 3,
     "steps": [
       {
         "key": "clasificar",
         "type": "agent",
         "config": {
           "agent": "clasificador",
           "output": {
             "type": "object",
             "properties": {
               "tipo": { "type": "string", "enum": ["pregunta", "cambio"] },
               "resumen": { "type": "string", "description": "El pedido en una frase" }
             },
             "required": ["tipo", "resumen"]
           }
         },
         "next": ["avisar"]
       },
       {
         "key": "avisar",
         "type": "delivery",
         "config": { "kind": "text", "text": "Entendí esto: {{clasificar.resumen}} (tipo: {{clasificar.tipo}})" },
         "next": ["entregar"]
       },
       { "key": "entregar", "type": "delivery", "config": { "kind": "branch", "text": "Este sería el branch del requerimiento:" } }
     ]
   }
   ```

   La pantalla del flujo **no** debe mostrar el aviso "todavía no se puede ejecutar".
4. **Asignar.** Agentes → `agente-question` → "Ajustes y Slack" → Flujo: `flujo-prueba-16` → Guardar ajustes. Deja `agente-fabric` **sin flujo**. Arranca el runner (`pnpm runner`).
5. **Lanzar, y una sola vez.** En el canal: `@agente-question ¿qué hace este repo?`. Debe: reaccionar con 👀; responder en el hilo `⚙️ Recibido. Puedes seguir el flujo aquí: …/ejecuciones/flujos/<id>` (el enlace abre la vista del flujo); y en Ejecuciones → Ejecuciones de flujo debe haber **un solo** flujo nuevo (Slack entrega la mención dos veces), con origen Slack. En Ejecuciones no debe aparecer una ejecución suelta de `agente-question`, solo la del paso `clasificar`.
6. **Entregas y final.** Al terminar `clasificar`, el hilo recibe, en este orden: `Entendí esto: … (tipo: …)`; `Este sería el branch del requerimiento:` y `Branch: code-mill/<8 caracteres>`; y `⚙️ Flujo terminado · <duración> · US$ <costo> · ver detalle`. El costo coincide con el de la vista (con el driver falso no hay costo). La respuesta de texto del clasificador **no** aparece en el hilo.
7. **Flujo activo.** Lanza otro en un hilo nuevo y, mientras corre: escribe en el hilo algo sin mención (no pasa nada); menciona otra vez a `@agente-question` (responde `⚙️ Ya tengo un flujo en curso en este hilo: …`); y escribe `cancelar`. La vista pasa por "Cancelando" y queda "Cancelado", y el hilo recibe `⚙️ Flujo cancelado · …`. Con `sbx`, `sbx ls` sin sandboxes `cm-`. Con el driver falso el paso dura poco: para tener tiempo, detén el runner antes de lanzar (el paso queda en cola) y cancela; en ese caso queda "Cancelado" en el acto, sin pasar por "Cancelando".
8. **Dos agentes en un hilo.** En un mensaje nuevo: `@agente-question @agente-fabric ¿qué hace este repo?`. `agente-question` lanza su flujo y `agente-fabric`, sin flujo, una ejecución suelta como siempre (su "Recibido" enlaza a `/ejecuciones/<id>` y al final publica su respuesta). Después asigna también `flujo-prueba-16` a `agente-fabric` y repite en otro hilo: cada uno lanza su flujo y el hilo recibe los avisos de los dos. `@agente-fabric cancelar` detiene solo el suyo.
9. **Fallos.**
   - Paso que falla: cambia el rol de `clasificador` a «Responde solo "hola" y no escribas ningún archivo.» (con `sbx`) y lanza: el hilo recibe `⚙️ El paso "clasificar" falló: Salida estructurada inválida (salida.json): …` y luego `⚙️ Flujo fallido · …`, sin repetir el motivo. Restaura la versión anterior del agente.
   - Flujo inactivo: desactiva `flujo-prueba-16` y menciona a `agente-question`: responde `⚙️ No pude lanzar el flujo: El flujo flujo-prueba-16 está inactivo.` y no crea nada. Vuelve a activarlo.
   - Respuesta con el flujo terminado: en un hilo cuyo flujo ya terminó, escribe sin mención «¿y los tests?». Lanza otro flujo (decisión 6). Decide si ese es el comportamiento que quieres.
10. **Entrega de branch con push real** (gasta tokens; necesita `RUNNER_DRIVER=sbx` y el repo propio de la prueba de la fase 12). Crea el agente `cambia` de la fase 15 y agrega al flujo, entre `avisar` y `entregar`, un paso `{ "key": "cambiar", "type": "agent", "config": { "agent": "cambia", "repoAccess": "write" }, "next": ["entregar"] }` (y `"next": ["cambiar"]` en `avisar`). Pide en el canal: `@agente-question agrega al README una línea que diga "probado por code-mill" y haz commit`. El branch que el hilo entrega debe existir: `git ls-remote <url> 'refs/heads/code-mill/*'`. El branch base no cambió.
11. **Reiniciar `app` a mitad** (lo pide `CLAUDE.md`): lanza un flujo desde Slack y, con el paso en curso, `docker compose restart app`. Al volver, el flujo termina y el hilo recibe las entregas y el final una sola vez.
12. Al final: quita el flujo a los agentes si no lo quieres dejar, y con `sbx`, `sbx ls` sin sandboxes `cm-`.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Probado con el Slack real: una mención crea un solo flujo; inicio con enlace, entregas y final en orden; `cancelar` en el hilo cancela el flujo; el aviso de paso fallido llega con su motivo; Entrega de texto y Entrega de branch con push real.

**Sin probar a mano:** dos agentes de cara en un mismo hilo, un flujo inactivo, y la respuesta sin mención con el flujo ya terminado (decisión 1).
