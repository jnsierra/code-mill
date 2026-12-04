# Fase 15. Motor de flujos

## Objetivo

Que un flujo con pasos Agente y Condición corra de principio a fin lanzado desde el panel, pasando la salida estructurada de un paso al siguiente.

## Requisitos previos

Fase 14. Leer "Estados de una ejecución de flujo", "Tipos de paso" y "Tiempos, costo y concurrencia".

De la fase 13: el prompt de una ejecución debe seguir empezando por el prompt de rol, y los insumos y la nota de la salida estructurada deben ir después. Un agente padre que lanza una skill del proyecto con la barra (`/skill` al comienzo de su prompt de rol) depende de eso; lo vigila una prueba de `packages/core/src/prompt.test.ts`.

De la fase 14 (leer sus notas de cierre): los pasos citan a los agentes por nombre, así que hay que volver a validar la definición al crear la ejecución del flujo; un paso al que llegan varios caminos espera a todos los que se hayan abierto, y el validador de escrituras en paralelo cuenta con eso; una referencia a un paso anterior puede quedar en una rama que no se tomó. `saveFlow` está en `apps/server/src/flows/definitions.ts`; `flows/service.ts` queda para los estados.

## Tareas

- [x] Tablas `flow_runs`, `flow_run_steps` y `flow_run_events`; columnas `runs.flow_run_step_id` y `runs.output`. Estados y transiciones del flujo en `core`, con su función que las valida.
- [x] `apps/server/src/flows/service.ts`: `createFlowRun` (resuelve y guarda la versión del flujo, de cada agente y de cada skill; fija el branch), el avance del motor y `requestFlowCancel`. Ningún otro código cambia `flow_runs.status`.
- [x] `createRun` acepta una versión de agente y de skills ya resuelta, para que el paso use la que quedó registrada al crear el flujo.
- [x] Paso Agente: armar el pedido con los insumos elegidos (pedido original y salidas anteriores) como dato; el prompt lo sigue construyendo `buildRunPrompt`.
- [x] Salida estructurada: nota en el prompt con la ruta de `salida.json` y el esquema; el runner la recoge (tope de 256 KiB) y la envía; el servidor la valida contra el esquema del paso. Inválida o ausente = paso fallido. Evaluar las opciones nativas de cada motor y anotar si conviene usarlas.
- [x] Paso Condición.
- [x] Avance por sondeo, con candado para que dos pasadas no avancen el mismo flujo. Candado de escritura por ejecución de flujo. Pasos de solo lectura en paralelo.
- [x] Tiempos: `deadline_at` del flujo. Costo: suma de los pasos y corte por `max_cost_usd` entre pasos.
- [x] Cancelar: cancela la ejecución activa con `requestCancel` y cierra el flujo cuando esta termina.
- [x] Rutas: crear, listar, ver y cancelar ejecuciones de flujo, con auditoría.
- [x] Panel: lanzar un flujo ("Nueva ejecución" con un agente que tiene flujo), y vista de la ejecución de flujo con sus pasos, estado, salida, costo total, branch y enlace a la ejecución de cada paso.
- [x] La vista previa del agente y la del paso usan las mismas funciones que la ejecución.

## Fuera de alcance

Slack. Pasos Pregunta, Revisión, Grabación y Entrega (el motor los rechaza con un error claro). Archivos entre pasos. Editor por formulario.

## Criterio de terminado

Un flujo de tres pasos (agente que clasifica, condición, y uno de dos agentes según el resultado) corre desde el panel; la vista muestra cada paso, su salida y el costo total. Dos pasos que escriben quedan en commits sucesivos del mismo branch. Cancelar a mitad deja el flujo `cancelled` y ningún sandbox vivo. Reiniciar `app` a mitad no lo detiene.

## Cómo verificar

Pruebas del servicio con el runner falso: camino feliz, salida inválida, condición sin rama, cancelación, vencimiento, tope de costo y reinicio. Prueba real con `sbx`, incluida cancelar **mientras el sandbox se prepara**.

## Notas de cierre

**Estado: terminada, falta la prueba manual** desde el panel con un runner real y un repo propio (pasos al final). `pnpm lint`, `pnpm typecheck`, `pnpm test` (850 pruebas) y `pnpm build` pasan. Se tocó `job.ts`, así que se corrió `pnpm test:sbx`: 8 pruebas con `sbx` y los motores de verdad, tres de ellas nuevas. Al final, `sbx ls` sin sandboxes.

Además de las pruebas, se recorrió el camino completo con procesos reales y sin gastar tokens: el servidor (`main.ts`, con el sondeo del motor) sobre una base aparte, y un runner con `RUNNER_DRIVER=fake`. Un flujo de cinco pasos (clasificar, condición, dos que escriben uno tras otro) terminó bien; cancelado a mitad quedó `cancelled`; y matando el servidor con `kill -9` a mitad de un paso y volviéndolo a arrancar, el flujo siguió hasta terminar. La base del panel no se tocó.

**No se probó:** un flujo lanzado desde el panel con `sbx`, ni las pantallas en un navegador (ni tema claro ni oscuro). Es la prueba manual.

### Qué quedó hecho y dónde

- **`packages/core`**
  - `flow-run-status.ts` (nuevo): estados del flujo y de un paso, transiciones y `assertFlowRunTransition`.
  - `flows.ts`: `maxCostUsd` y `maxDurationSeconds` en la definición; `flowReachability`; `flowExecutionProblems` (lo que el motor aún no ejecuta, código `not_runnable`); `validateFlowOutput`, `parseFlowOutput` y `exampleFlowOutput`; `selectFlowStepInputs` y `buildFlowStepInstruction`.
  - `prompt.ts`: `buildRunPrompt` acepta `outputSchema`; constantes `SANDBOX_OUTPUT_DIR`, `SANDBOX_OUTPUT_FILE` y `MAX_STEP_OUTPUT_BYTES`.
  - `runner-protocol.ts`: el trabajo lleva `structuredOutput`; el cierre, `output`; el resumen de una ejecución, `flowRunId`.
  - `flow-runs-api.ts` (nuevo) y, en `entities.ts`, `flowRunSchema`, `flowRunStepSchema`, `flowRunEventSchema` y `flowRunResolvedSchema`.
- **Base**: migración `0006_motor_de_flujos`. Tablas `flow_runs`, `flow_run_steps` y `flow_run_events`; columnas `runs.flow_run_step_id` y `runs.output`; tipos `flow_run_status` y `flow_step_status`.
- **Servidor**
  - `flows/service.ts`: `createFlowRun`, `requestFlowCancel`, `advanceFlowRun`, `advanceFlowRuns` y el motor (`advance`).
  - `flows/engine.ts`: `startFlowEngine`, el sondeo cada 2 s. Lo arranca `main.ts`.
  - `flows/step-output.ts`: el esquema de salida de un paso, leído de la versión registrada.
  - `runs/service.ts`: `createRun` acepta `resolved` y `flowRunStepId` y, como `requestCancel`, se puede llamar dentro de una transacción; `buildJob` pone la nota de la salida en el prompt; `finishRun` valida la salida.
  - Rutas (`routes/flow-runs.ts` y una en `routes/flows.ts`):

    | Ruta | Acceso | Auditoría |
    |---|---|---|
    | `GET /api/flow-runs`, `GET /api/flow-runs/:id` | `lector` | — |
    | `POST /api/flow-runs` | `operador` | `flow_run.create` |
    | `POST /api/flow-runs/:id/cancel` | `operador` | `flow_run.cancel` |
    | `GET /api/flows/:id/steps/:key/preview[?version=]` | `lector` | — |

    `GET /api/runs` y `GET /api/runs/:id` traen además `flowRunId`, y el detalle, `output`.
- **Runner**: `job.ts` prepara `/home/agent/salida`, recoge `salida.json` después del motor y antes del push, y la envía en el cierre.
- **Panel**: "Nueva ejecución" lanza el flujo si el agente tiene uno; lista y vista de ejecuciones de flujo en `/ejecuciones/flujos` (`pages/FlowRunsPage.tsx`); en la ejecución de un paso, el enlace a su flujo y su salida; pestaña "Vista previa" en el flujo; aviso cuando un flujo válido usa pasos que aún no corren. Se quitaron los avisos de "todavía no se ejecutan".
- **Pruebas nuevas**: `apps/server/src/flow-runs.test.ts` (40); en `core`, estados, salida, insumos y prompt; restricciones de la base; en el runner, la recogida de la salida (12); el panel en `App.test.tsx` (6); y en `pnpm test:sbx`, la salida estructurada con Claude, cancelar mientras el sandbox se prepara y dos pasos que escriben en el mismo branch.
- `docs/arquitectura.md` (sección nueva "El motor") y `CLAUDE.md` quedaron actualizados.

### Cómo se cubrió "Cómo verificar"

| Caso | Dónde |
|---|---|
| Camino feliz, con la salida de un paso como insumo del siguiente | `flow-runs.test.ts`, "camino feliz" |
| Salida ausente, rota, sin un campo, fuera del enumerado, de otro tipo | "salida estructurada" (seis casos) |
| Condición sin rama | "paso Condición" |
| Cancelación: en un runner, mientras el sandbox se prepara, en cola, y cancelando solo el paso | "cancelar" |
| Vencimiento | "tiempos y costo" |
| Tope de costo | "tiempos y costo" |
| Reinicio | "reinicio de app": otra instancia de la aplicación sobre la misma base y el sondeo de verdad |
| Pasos en paralelo, espera de los dos caminos, candado de escritura, dos pasadas a la vez | "pasos en paralelo" |
| `sbx` real: salida estructurada, cancelar mientras se prepara, commits sucesivos en un branch | `pnpm test:sbx` |

El candado de escritura se prueba forzando en la base una definición que el validador no deja guardar.

### Decisiones

El diseño decía qué debía pasar; el cómo se decidió aquí. **Conviene que la persona dueña lea los puntos 1 a 9 antes de la fase 16**: son los que se notan desde fuera.

1. **Una salida inválida deja `failed` la ejecución del paso**, no solo el paso. Así el motivo se ve también en la pantalla de esa ejecución. El texto es `Salida estructurada inválida (salida.json): …` y nombra el campo.
2. **Si falta `salida.json`, el paso que escribe no sube su branch.** Eso lo ve el runner. Si el archivo existe pero no cumple el esquema, lo ve el servidor al cerrar, **cuando el branch ya subió**: el flujo falla y los commits de ese paso quedan en el remoto. Evitarlo pide validar antes del push, o sea darle el esquema al runner; no se hizo porque el diseño dice que valida el servidor.
3. **De una salida se guardan solo los campos declarados.** Lo que el agente agregue se descarta; un campo opcional en `null` cuenta como ausente; un campo obligatorio en `null` es un error.
4. **Una Condición sin valor sigue por `otherwise`.** Vale para un campo opcional que el agente no dejó y para un paso que quedó en una rama no tomada. Sin `otherwise`, falla. La comparación es estricta: `"3"` no es `3`.
5. **Un insumo de un paso que no corrió se dice** ("ese paso no corrió en esta ejecución"); el paso que lo pedía corre igual.
6. **En el panel, un agente con flujo siempre lanza el flujo.** No hay forma de lanzarle una ejecución suelta desde "Nueva ejecución". Si su flujo está inactivo, lanzar responde 409; no cae a una ejecución suelta. `POST /api/runs` sigue creando ejecuciones sueltas con cualquier agente, y Slack también hasta la fase 16.
7. **El agente de cara no corre por tener el flujo.** Solo corre si algún paso lo cita. En la ejecución de flujo queda como "lanzado con".
8. **Cancelar la ejecución de un paso por su cuenta cancela el flujo entero.**
9. **El tiempo del flujo y el tope de costo van en la definición**, junto a `steps`: `maxDurationSeconds` (de 60 s a 30 días; sin él, 24 horas) y `maxCostUsd` (hasta 10 000; sin él, sin tope). Se versionan con el flujo. El tope corta al **llegar** (`>=`), no al pasarlo.
10. **Un flujo solo se cierra cuando no queda ninguna ejecución suya viva.** Si un paso falla mientras otro corre en paralelo, se pide cancelar al otro y el flujo sigue en `running` hasta que el runner confirma; entonces queda `failed`. No hay un estado intermedio para eso: la bitácora lo cuenta.
11. **Qué queda en cada estado final.** Un paso que falla o supera su tiempo deja el flujo `failed` con `El paso "x" falló: …`. `timed_out` es solo para la hora límite del flujo. Un fallo informado mientras se cancelaba deja `failed`, como en una ejecución.
12. **Agente o proyecto desactivados a mitad del flujo**: el paso que los necesita falla con ese motivo. La versión registrada no los protege de la desactivación, que es la forma que tiene un administrador de pararlos.
13. **Los pasos que leen corren en paralelo también con uno que escribe.** Leen el branch como estaba al arrancar. El candado solo impide dos que escriben a la vez.
14. **El candado de escritura no es una columna.** Es una comprobación hecha con la fila del flujo bloqueada, que es también el candado de avance. Nadie más arranca pasos.
15. **Todos los pasos llevan el branch del flujo**, también los de solo lectura: así ven lo que subieron los anteriores. El branch se fija al crear aunque ningún paso escriba; si nadie escribe, no llega a existir en el remoto.
16. **Lo que no se puede ejecutar se rechaza al lanzar**, con 409 y el nombre del paso, no a mitad del flujo. `validateFlowDefinition` sigue aceptando los seis tipos: `flowExecutionProblems` es una función aparte, para que guardar no dependa de lo que el motor sabe hacer. También rechaza un paso con `inputs.files`.
17. **Sondeo cada 2 s.** Entre que un paso termina y arranca el siguiente pasan hasta 2 s del motor más lo que tarde el runner en reclamar.
18. **La vista del flujo se refresca cada 2 s**, sin SSE. El log en vivo de cada paso sigue siendo el de su ejecución.
19. **Auditoría.** `flow_run.create` y `flow_run.cancel` las firma quien lo hizo. La ejecución de cada paso deja además su `run.create`, a nombre de quien lanzó el flujo, con el paso en `details`. Lo que cancela el propio motor (otro paso falló, venció el tiempo) queda como `run.cancel` sin autor.
20. **Relanzar la ejecución de un paso** crea una ejecución suelta con los mismos insumos; no vuelve a entrar al flujo.
21. **La ruta de vista previa de un paso** no estaba pedida como ruta, pero sin ella "usar las mismas funciones" no se podía cumplir desde el panel: arma el prompt con `selectFlowStepInputs`, `buildFlowStepInstruction` y `buildRunPrompt`, y una prueba comprueba que coincide con lo que recibe el runner.

### Opciones nativas de los motores para la salida estructurada

Existen las dos (se comprobó en la ayuda de los CLI del host): Claude Code tiene `--json-schema <esquema>`, solo con `--print`; Codex tiene `--output-schema <archivo>` y `-o` para escribir el último mensaje. **No conviene usarlas ahora:**

- Convierten la **respuesta final** del motor en el JSON. Esa respuesta es hoy lo que la persona lee en la ejecución y lo que la fase 16 publicará en Slack; con el archivo, el agente responde en texto y además deja el dato.
- Con un agente padre que lanza una skill orquestadora, el último mensaje lo decide la skill.
- Son dos mecanismos con reglas distintas; el diseño pide uno que no dependa del motor. No se probó ninguna de las dos dentro del sandbox.
- El archivo funcionó a la primera con Claude `sonnet` en `pnpm test:sbx`. **Con Codex no se probó.**

Si un día los agentes fallan seguido en dejar el archivo, lo primero a probar es darles una segunda oportunidad, no cambiar de mecanismo.

### Desvíos del plan

- **`flow_runs` no tiene columnas de Slack ni `slack_reported_at`, y `flow_run_steps` no tiene `waiting_until` ni los datos de la pregunta.** Están en el modelo de datos, pero nadie los usa hasta las fases 16 y 17, que de todos modos necesitan su migración (el índice único es tarea de la 16). `docs/arquitectura.md` dice qué falta.
- **`flow_run_steps` ganó `error`**, que el modelo no listaba.
- **Se tocó el driver falso y el motor simulado**, que no estaba en las tareas: con `RUNNER_DRIVER=fake`, el motor simulado deja una `salida.json` de ejemplo (el primer valor de cada enumerado) y el driver borra los archivos del sandbox al eliminarlo. Sin eso, ningún flujo con salida se podía recorrer en el panel sin gastar tokens.
- **`createRun` y `requestCancel` aceptan una transacción.** Dentro de una abren un punto de guardado: si crear la ejecución de un paso falla, se deshace solo eso.
- **El panel no tiene pruebas de interacción** (pulsar Lanzar o Cancelar): las pruebas de `apps/web` usan `renderToString`. Se probó lo que se pinta.
- **No se agregó nada a `secrets.test.ts`**: las rutas nuevas no devuelven secretos.
- **El texto fijo del prompt sigue diciendo "es el pedido de una persona"** también cuando el pedido de un paso trae salidas de otros pasos. La instrucción de tratarlo como dato vale igual; no se cambió para no alterar el prompt de las ejecuciones sueltas.

### Lo que la fase siguiente necesita saber

- **Slack llama a `createFlowRun`** (`flows/service.ts`), no a `createRun`, cuando el agente mencionado tiene flujo. Hoy solo acepta lo que viene del panel: hay que agregarle el hilo, las columnas en `flow_runs` y el índice único parcial, y traducir su choque a un 409 como hace `createRun`.
- **Qué hace un agente con un flujo inactivo o inválido** desde Slack lo decide la fase 16. `createFlowRun` responde 409 con un texto que sirve para el hilo.
- **El final se publica por sondeo**: `flow_runs` todavía no tiene `slack_reported_at`. El costo total ya está en `cost_usd` y el error, con el nombre del paso, en `error`.
- **Las ejecuciones de los pasos no llevan columnas de Slack** y la base lo impone (`runs_flow_step_without_slack`): el aviso final de una ejecución suelta no las ve.
- **Para agregar un tipo de paso**: quitarlo de lo que rechaza `flowExecutionProblems`, darle su caso en `advance` y decidir qué estado del flujo usa mientras espera. Hoy `advance` trata como "en marcha" todo paso con fila en `running`, y un paso sin ejecución (`run_id` nulo) en `running` no lo cierra nadie: una Pregunta o una Entrega necesitan su propia forma de cerrarse.
- **Entrega** (fase 16) puede leer las salidas con el mismo mapa que arma `advance` (`outputs`), y `flowTextReferences` encuentra los `{{paso.campo}}`. Reemplazarlos sigue sin hacer.
- **Revisión** (fase 18) repetirá un paso: `flow_run_steps` ya tiene `iteration` y su índice único, pero `advance` y la vista dan por hecho una sola vuelta por paso (buscan la fila por `step_key`).
- **Archivos entre pasos** (fase 19): `inputs.files` se rechaza al lanzar. Los artefactos de cada paso ya quedan en su ejecución.
- La definición trae `maxCostUsd` y `maxDurationSeconds`; el editor por formulario (fase 22) debe ofrecerlos.
- `conditionStepOutputSchema` (`core`) es la forma de la salida de una Condición; la vista de gráfico (fase 23) puede usarla para pintar la rama tomada.
- Un paso al que el flujo no llegó no tiene fila: la vista lo muestra "Pendiente" mientras el flujo sigue y "No corrió" cuando cerró.
- El espejo del runner no cambió. Un paso que lee con `work_branch` prepara el branch desde el remoto si existe y, si no, desde el base (fase 12).

### Prueba manual pendiente

Hace falta el panel con el código nuevo, un runner real y un repo propio al que el host pueda hacer `git push` (el mismo de la prueba manual de la fase 12). Gasta tokens: tres ejecuciones cortas por recorrido.

1. Levantar el código nuevo: `docker compose up -d --build` (aplica la migración `0006_motor_de_flujos`), o `docker compose stop app`, `pnpm db:migrate` y `pnpm dev`. `pnpm build` si el runner corre compilado.
2. **Agentes.** Crear tres, con Claude `sonnet` y sin tokens de Slack:
   - `clasificador`, rol: «Clasificas pedidos sobre un repositorio. No modifiques el repo. Decide si el pedido es una pregunta o pide un cambio.»
   - `responde`, rol: «Respondes preguntas sobre el repositorio en el que estás. No modifiques el repo.»
   - `cambia`, rol: «Haces cambios pequeños en el repositorio en el que estás y los dejas en un commit.»
3. **Flujo.** En Flujos → Nuevo flujo, nombre `flujo-prueba-15`, con esta definición:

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
         "next": ["decidir"]
       },
       {
         "key": "decidir",
         "type": "condition",
         "config": {
           "step": "clasificar",
           "field": "tipo",
           "branches": [
             { "values": ["pregunta"], "next": ["responder"] },
             { "values": ["cambio"], "next": ["cambiar"] }
           ]
         }
       },
       {
         "key": "responder",
         "type": "agent",
         "config": { "agent": "responde" },
         "inputs": { "outputs": [{ "step": "clasificar", "fields": ["resumen"] }] }
       },
       {
         "key": "cambiar",
         "type": "agent",
         "config": { "agent": "cambia", "repoAccess": "write" },
         "inputs": { "outputs": [{ "step": "clasificar" }] },
         "next": ["anotar"]
       },
       {
         "key": "anotar",
         "type": "agent",
         "config": { "agent": "cambia", "repoAccess": "write" },
         "inputs": { "request": false, "outputs": [{ "step": "clasificar", "fields": ["resumen"] }] }
       }
     ]
   }
   ```

   En la pestaña **Vista previa**, elegir `clasificar`: el prompt empieza por el rol y trae la ruta `/home/agent/salida/salida.json` y el esquema. Elegir `cambiar`: trae la nota del branch y, dentro del pedido, la salida de ejemplo de `clasificar`.
4. **Asignar.** En Agentes → un agente de cara (o uno nuevo) → "Ajustes y Slack", elegir `flujo-prueba-15` y guardar.
5. Arrancar el runner real: `pnpm runner` con `RUNNER_DRIVER=sbx`.
6. **Criterio, rama de solo lectura.** Ejecuciones → Nueva ejecución → ese agente. Debe verse el aviso "tiene asignado el flujo", sin la casilla "Escribe en un branch", y el botón "Lanzar flujo". Pedido: «¿Qué hace este repo?». La vista del flujo debe mostrar: `clasificar` terminado con su salida (`tipo: pregunta`), `decidir` con "rama 1 → responder", `responder` en curso y luego terminado, `cambiar` y `anotar` como "No corrió", el flujo "Terminado" y el **costo total** igual a la suma de los dos pasos. "Ver ejecución" de cada paso abre su log, que enlaza de vuelta al flujo.
7. **Criterio, dos pasos que escriben.** Lanzar otro con el pedido «Agrega al README una línea que diga "probado por code-mill" y haz commit». Debe tomar la rama 2. Al terminar: `git ls-remote <url> 'refs/heads/code-mill/*'` muestra el branch de la vista (botón "Copiar branch"), y `git log` de ese branch tiene **dos commits sucesivos**, uno de `cambiar` y otro de `anotar`. El branch base no cambió. Cada paso tiene su evento "Push" en su ejecución.
8. **Cancelar a mitad.** Lanzar otro y pulsar "Cancelar flujo" con un paso en curso: pasa por "Cancelando" y queda "Cancelado"; el paso queda "Cancelado" y los siguientes "No corrió". `sbx ls` sin sandboxes `cm-`.
9. **Cancelar mientras el sandbox se prepara** (lo pide `CLAUDE.md`). Lanzar otro y cancelar en los primeros segundos, con la ejecución del primer paso en "Preparando". Mismo resultado, y `sbx ls` vacío.
10. **Reiniciar `app` a mitad.** Lanzar otro y, con el primer paso en curso, `docker compose restart app` (o cortar y volver a correr `pnpm dev`). Al volver, la vista sigue; el flujo pasa al segundo paso y termina sin que nadie lo empuje.
11. **Salida inválida** (opcional). Cambiar el rol de `clasificador` a «Responde solo "hola" y no escribas ningún archivo.» y lanzar: el flujo queda "Fallido" con `El paso "clasificar" falló: Salida estructurada inválida (salida.json): El agente no dejó el archivo.` Restaurar la versión anterior del agente.
12. **Lo que no se ejecuta.** Agregar al flujo un paso `{ "key": "entregar", "type": "delivery", "config": { "kind": "branch" } }` como `next` de `anotar` y guardar: la pantalla del flujo avisa "todavía no se puede ejecutar", y lanzarlo responde con el nombre del paso. Restaurar la versión anterior.
13. Con una sesión de `lector`: se ven la lista (`Ejecuciones → Ejecuciones de flujo`) y la vista; no hay "Nueva ejecución" ni "Cancelar flujo".
14. Repetir un vistazo a "Nueva ejecución", a la lista y a la vista de un flujo terminado y de uno fallido **en tema oscuro**.
15. Al final, `sbx ls` no debe mostrar sandboxes `cm-`.

Para recorrer las pantallas sin gastar tokens: `RUNNER_DRIVER=fake` en `.env.runner`. El motor simulado deja una salida de ejemplo con el primer valor de cada enumerado, así que con el flujo de arriba siempre toma la rama "pregunta"; con ese driver no hay push.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Probado con runner falso y con motores reales: pasos Agente y Condición, la rama que no corre queda "No corrió", salida estructurada usada por el paso siguiente, costo total, dos commits sucesivos en el mismo branch, cancelar mientras el sandbox se prepara y reiniciar `app` a mitad de un paso (el flujo siguió solo). La vista del flujo en el panel mostró pasos, vueltas, salidas, archivos y bitácora.

**Sin probar a mano:** el vencimiento del flujo, el tope de costo, el paralelismo y la salida estructurada con Codex.
