# Fase 18. Revisión con vueltas

## Objetivo

Que un agente revise el trabajo de otro y que, con observaciones, el flujo vuelva al autor hasta un máximo de vueltas.

## Requisitos previos

Fase 17 (usa una Pregunta al llegar al máximo).

De la fase 14: el validador ya rechaza una Revisión sin `maxRounds` y una cuyo autor no sea un paso Agente anterior. Falta exigir que ese autor escriba.

## Tareas

- [x] Paso Revisión: agente revisor, paso autor que revisa y `max_rounds`. Siempre de solo lectura.
- [x] Salida fija `{ veredicto: 'aprobado' | 'observaciones', observaciones: string[] }`, validada como cualquier salida estructurada.
- [x] Con observaciones: nueva iteración del paso autor, que recibe las observaciones como insumo, y nueva iteración de la revisión. `flow_run_steps.iteration` distingue cada vuelta.
- [x] Al llegar a `max_rounds` con observaciones: Pregunta en el hilo, seguir o cancelar, con las últimas observaciones. Lanzado desde el panel, el flujo falla con ese motivo.
- [x] El validador rechaza una Revisión sin máximo o cuyo autor no sea un paso Agente que escribe.
- [x] Panel: la vista del flujo muestra las vueltas, con el veredicto y las observaciones de cada una.

## Fuera de alcance

Varios revisores para un mismo paso con votación. Que el revisor corrija.

## Criterio de terminado

Un flujo con autor y revisor da dos vueltas y termina aprobado, con los commits de cada vuelta en el branch. Con un revisor que nunca aprueba, al llegar al máximo pregunta y obedece la respuesta. Lo que el revisor cambie en su sandbox no llega al branch.

## Cómo verificar

Pruebas del motor con el runner falso y un revisor con guion (aprueba a la segunda; nunca aprueba). Prueba real con dos agentes.

## Notas de cierre

**Estado: terminada, falta la prueba manual** con dos agentes reales y con Slack (pasos al final). `pnpm lint`, `pnpm typecheck`, `pnpm test` (932 pruebas) y `pnpm build` pasan. No hubo migración: `flow_run_steps.iteration` y su restricción única ya existían. No se tocó el runner, el driver, los adaptadores ni `job.ts`, así que no se corrió `pnpm test:sbx`. No cambió nada de Slack: ni el manifiesto ni las apps.

**No se probó:** nada con motores reales ni con un Slack real. En concreto: que un revisor de verdad deje `salida.json` con la forma pedida y observaciones útiles, que el autor las atienda al recibirlas dentro del pedido, y que los commits de cada vuelta queden en el branch. Que lo que el revisor cambia no llega al branch se apoya en lo que ya hacía la fase 12 (una ejecución que lee no trae nada del sandbox): aquí solo se prueba que la Revisión corre con `repo_access = read`. Tampoco se vieron las pantallas en un navegador, ni en tema claro ni en oscuro. El contenedor `app` sigue con el código anterior.

### Qué quedó hecho y dónde

- **`packages/core`**
  - `flows.ts`: `review` entra en `RUNNABLE_FLOW_STEP_TYPES`; `REVIEW_OUTPUT_SCHEMA` (la salida fija), `REVIEW_QUESTION_ANSWERS` y `REVIEW_QUESTION_TIMEOUT_SECONDS`; el validador gana el código `review_author`; `FlowStepInputData` gana `review` (lo que recibe la vuelta de un autor) y `reviewing` (lo que recibe el revisor), y `buildFlowStepInstruction` los escribe.
  - `flow-runs-api.ts`: `reviewStepOutputSchema`; la vista de un paso gana `rounds`, `maxRounds` y `reviewQuestion`, y su `costUsd` pasa a ser la suma de sus vueltas.
- **Servidor**
  - `flows/service.ts`: `startAgentRun` (reemplaza a `startAgentStep`; lo usan Agente, Revisión y la vuelta del autor), `startReviewQuestion`, y en `advance` las vueltas: lee la última fila de cada clave por `iteration`, y una Revisión con observaciones deja pendiente la vuelta del autor, la suya o su pregunta. `createFlowRun` resuelve también la versión del agente revisor. Los eventos de un paso llevan `iteration` desde la segunda vuelta y, al cerrar una Revisión, `verdict` y cuántas observaciones.
  - `flows/step-output.ts`: una fila de tipo `review` usa la salida fija.
  - `routes/flow-runs.ts`: arma `rounds`, `maxRounds` y `reviewQuestion`. No hay rutas nuevas.
- **Panel**: en la vista del flujo, una Revisión muestra cada vuelta con su veredicto, sus observaciones y el enlace a su ejecución, y la pregunta del máximo si la hubo; su autor muestra sus vueltas y cuántas observaciones atendió en cada una. La bitácora dice la vuelta y el veredicto. La ayuda del editor JSON explica el paso `review`. Estilos nuevos (`.rounds`) solo con variables de `tokens.css`.
- **Pruebas nuevas**: 10 en `apps/server/src/flow-runs.test.ts` ("paso Revisión"), 6 en `apps/server/src/slack.test.ts` ("revisión que llega a su máximo de vueltas"), 6 en `packages/core/src/flows.test.ts`, 2 en `packages/core/src/flow-runs-api.test.ts` y 3 en `apps/web/src/App.test.tsx`. Se ajustaron dos que usaban una Revisión como ejemplo de paso que no se ejecuta (ahora usan una Grabación).
- `docs/arquitectura.md` (modelo de datos, tipos de paso, sección Revisión, validación, motor, reglas) y `CLAUDE.md` quedaron actualizados.

### Cómo se cubrió el criterio de terminado

| Criterio | Prueba |
|---|---|
| Autor y revisor dan dos vueltas y termina aprobado | `flow-runs.test.ts`, "con observaciones vuelve al autor y revisa otra vez: aprueba a la segunda" |
| Los commits de cada vuelta en el branch | La misma: cada vuelta del autor es otra ejecución `write` sobre el branch del flujo. Que el commit llegue al remoto es de la fase 12 y de la prueba manual |
| Un revisor que nunca aprueba, al llegar al máximo pregunta | `slack.test.ts`, "pregunta en el hilo si se sigue o se cancela, con las últimas observaciones" |
| Obedece la respuesta | "con "seguir", el flujo continúa…", "con "cancelar" escrito en el hilo…" y "el botón "Cancelar" también cancela el flujo" |
| Lanzado desde el panel, falla con ese motivo | `flow-runs.test.ts`, "un revisor que nunca aprueba: al llegar al máximo, un flujo del panel falla con ese motivo" |
| Lo que el revisor cambie no llega al branch | Las ejecuciones de la Revisión son `read` (primera prueba). El resto, fase 12 y prueba manual |
| El validador rechaza una Revisión sin máximo o cuyo autor no escribe | `core/flows.test.ts` y, por la API, "no se puede guardar una Revisión cuyo autor no escribe" |
| Panel | `App.test.tsx`, "paso Revisión" (lo que se pinta) |

Además: aprobar a la primera, máximo de una vuelta, salida del revisor inválida y "observaciones" vacías, el autor que falla en su segunda vuelta, cancelar durante la vuelta del autor, el tope de costo, retomar las vueltas tras reiniciar `app`, un usuario no permitido frente a la pregunta y el vencimiento de la pregunta.

### Decisiones

El archivo de la fase decía qué; el cómo se decidió aquí. **Conviene que la persona dueña lea los puntos 1 a 8.**

1. **`maxRounds` cuenta revisiones.** Una vuelta es una revisión. Con `maxRounds: 2`: revisa, el autor corrige, revisa otra vez, y si todavía hay observaciones pregunta. El autor trabaja como mucho `maxRounds` veces. Un comentario viejo de `flows.ts` decía "devuelve el trabajo como mucho `maxRounds` veces" (una revisión más); se siguió el archivo de la fase ("al llegar a `max_rounds` con observaciones") y se corrigió el comentario. Con `maxRounds: 1` no hay vuelta del autor: las primeras observaciones ya preguntan. **A revisar.**
2. **"Seguir" es seguir adelante, no dar más vueltas.** El flujo continúa por el `next` de la Revisión con el trabajo como quedó. Quien cite la salida de la Revisión ve la de la última vuelta (`veredicto: observaciones` y sus observaciones), así que una Condición o una Entrega pueden decirlo. **A revisar.**
3. **"Cancelar" deja el flujo `cancelled`**, no `failed`. Queda en la bitácora del flujo (la respuesta, quién la dio y el motivo del cambio de estado), **no en el registro de auditoría**: es una respuesta dada en Slack (regla 8). La orden `cancelar` de la fase 16 sí se audita; son caminos distintos aunque la palabra sea la misma. Escribir `cancelar` con la pregunta abierta elige la opción (decisión 2 de la fase 17), con el mismo resultado.
4. **La pregunta espera 24 horas y no tiene opción por defecto.** Si nadie responde, el flujo queda `timed_out` con `La pregunta "x" venció sin respuesta`. No es configurable por paso: es la constante `REVIEW_QUESTION_TIMEOUT_SECONDS`. Como el flujo entero tiene 24 horas si la definición no dice otra cosa, en la práctica suele vencer antes el flujo. **A revisar** si se prefiere otro plazo o un campo en el paso.
5. **Solo repite el autor.** Los pasos que haya entre el autor y la Revisión (por ejemplo, uno que corre pruebas) no se repiten en cada vuelta. Lo pide así la tarea ("nueva iteración del paso autor… y nueva iteración de la revisión"). Si se quiere que el tramo entero repita, es un cambio de diseño.
6. **Una sola Revisión por autor.** El validador rechaza una segunda Revisión del mismo paso, también una detrás de otra: no estaría claro quién vuelve a revisar tras cada corrección. Va en la línea de lo que la fase deja fuera (varios revisores).
7. **Unas `observaciones` vacías hacen fallar el paso** (`La revisión dio el veredicto "observaciones" sin dejar ninguna observación`), y con él el flujo. `aprobado` con observaciones sí vale: se guardan y el flujo sigue.
8. **El hilo no se entera de las vueltas.** Solo recibe la pregunta del máximo, si llega; las vueltas se ven en el panel. Si se quiere un aviso por vuelta, hoy se puede con una Entrega después de la Revisión, no entre vueltas.
9. **Qué recibe cada uno.** El revisor: sus `inputs` de siempre más, siempre, qué paso revisa, la vuelta y las observaciones de la vuelta anterior. No recibe por su cuenta la salida del autor: si hace falta, se pone en sus `inputs.outputs`. El autor, en su vuelta: sus `inputs` de siempre más las observaciones, numeradas. Todo va dentro de las marcas del pedido, como dato.
10. **La pregunta lleva hasta 10 observaciones, de 400 caracteres cada una**, escapadas; si hay más, lo dice. Todas están en el panel.
11. **El costo de un paso en la vista es la suma de sus vueltas.** El tope de costo del flujo también frena las vueltas; preguntar no cuesta y se hace igual.
12. **Duración de un paso con vueltas.** En la vista, un paso con vueltas dura desde que arrancó la primera hasta que cerró la última.

### Desvíos del plan

- **La pregunta del máximo es una fila `question` con la clave de la Revisión** y la `iteration` siguiente a la última vuelta. Así no hizo falta tocar Slack: se publica, se responde, vence y se cierra como cualquier Pregunta. `advance` reconoce el caso por el tipo de la fila. En el aviso de vencimiento se lee `La pregunta "revisar" venció…`, con la clave de la Revisión.
- **No hubo migración** ni cambios en `packages/db`.
- **No hay vista previa del prompt de un paso Revisión**: `GET /api/flows/:id/steps/:key/preview` sigue siendo solo para pasos Agente. Queda para el diseñador (fase 22) si se quiere.
- **El panel no tiene pruebas de interacción**, como en las fases anteriores: se probó lo que se pinta.
- **No se agregó nada a `secrets.test.ts` ni a `access.test.ts`**: no hay rutas nuevas.

### Lo que la fase siguiente necesita saber

- **Ya no hay una fila por paso.** `flow_run_steps` puede tener varias filas con la misma `step_key`. Quien busque "la fila del paso" debe tomar la de mayor `iteration` y mirar el `type`: bajo la clave de una Revisión puede haber una fila `question`. `advance` y `routes/flow-runs.ts` ya lo hacen; `notifier.ts` y `handler.ts` trabajan por fila y no cambiaron.
- **Archivos entre pasos (fase 19):** `flowExecutionProblems` rechaza `inputs.files` también en una Revisión; al habilitarlo hay que decidir de qué vuelta del autor se toman los archivos (lo natural: la última). `startAgentRun` es el único lugar donde nace la ejecución de un paso con agente.
- **Grabación del branch (fase 21):** tras una Revisión con vueltas, el branch tiene los commits de todas; se graba lo último.
- **Con `RUNNER_DRIVER=fake` una Revisión siempre aprueba a la primera**: el motor simulado deja el primer valor de cada enumerado, que es `aprobado`. Las vueltas no se pueden recorrer con el runner falso; sí con las pruebas automáticas o con agentes reales.
- **Diseñador (fases 22 y 23):** el autor de una Revisión debe ser un paso Agente con `repoAccess: write` y sin otra Revisión; el código del problema es `review_author`. La vista de gráfico tendrá que pintar la vuelta, que no es una flecha de la definición.
- Los eventos de la bitácora de un paso pueden traer `iteration`, `verdict`, `observations` y `question: 'max_rounds'`.

### Prueba manual pendiente

Hace falta: el Slack de pruebas con `agente-fabric` conectado, el canal de pruebas asociado a un proyecto cuyo repo acepte push del runner (como en la prueba de la fase 12), tu usuario permitido en ese proyecto y un runner real (`RUNNER_DRIVER=sbx`; con el falso la revisión siempre aprueba). **Gasta tokens.** No hay que tocar las apps de Slack: el manifiesto no cambió desde la fase 17 (si aún no hiciste el paso 1 de la prueba de la fase 17, hazlo antes: sin él los botones no responden).

1. **Levantar el código nuevo**: `docker compose up -d --build`, o `docker compose stop app` y `pnpm dev`. No hay migración. Comprueba `curl -f http://localhost:3100/health`. Arranca el runner: `pnpm build` y `pnpm runner`.
2. **Dos agentes de fondo** (Agentes → Nuevo, Claude `sonnet`, sin tokens de Slack):
   - `autor-prueba`, rol: «Trabajas sobre un repositorio. Haz exactamente lo que pide el pedido, con cambios mínimos, y deja tu trabajo en commits. Si el pedido trae observaciones de una revisión, corrige solo lo que señalan.»
   - `revisor-prueba`, rol: «Revisas el último trabajo hecho en este repositorio (mira `git log` y `git diff` contra el branch base). No modifiques nada. Aprueba solo si el archivo `NOTAS.md` existe y contiene una línea que empiece por "Revisado:". Si no, deja como observación exactamente qué falta.»
3. **Flujo.** Flujos → Nuevo flujo, nombre `flujo-prueba-18`:

   ```json
   {
     "steps": [
       {
         "key": "hacer",
         "type": "agent",
         "config": { "agent": "autor-prueba", "repoAccess": "write" },
         "next": ["revisar"]
       },
       {
         "key": "revisar",
         "type": "review",
         "config": { "agent": "revisor-prueba", "reviews": "hacer", "maxRounds": 2 },
         "next": ["entregar"]
       },
       {
         "key": "entregar",
         "type": "delivery",
         "config": { "kind": "branch", "text": "Listo. Veredicto de la revisión: {{revisar.veredicto}}." }
       }
     ]
   }
   ```

   La pantalla del flujo **no** debe mostrar el aviso "todavía no se puede ejecutar". Asígnalo a `agente-fabric` (Agentes → "Ajustes y Slack" → Flujo).
4. **Validador.** En el editor, quita `"repoAccess": "write"` del paso `hacer`: antes de guardar debe salir el problema `Paso "revisar" (config.reviews): Revisa "hacer", que no escribe…`. Vuelve a ponerlo.
5. **Dos vueltas y aprobado.** En el canal: `@agente-fabric crea el archivo NOTAS.md con una línea que diga "Pendiente"`. Debe pasar:
   - corre `hacer`, luego `revisar`, que deja observaciones (falta la línea "Revisado:");
   - corre `hacer` otra vez y luego `revisar` otra vez, que aprueba;
   - el hilo recibe `Listo. Veredicto de la revisión: aprobado.` con el branch, y `⚙️ Flujo terminado · …`. Durante las vueltas el hilo no recibe nada.
   - En el panel, la vista del flujo: `hacer` muestra "Vuelta 1 · Primer trabajo" y "Vuelta 2 · Atendió 1 observación de la revisión", cada una con su enlace; `revisar` muestra "Vuelta 1 de 2 · Con observaciones" con la lista, y "Vuelta 2 de 2 · Aprobado". La bitácora dice `veredicto observaciones`, `vuelta 2` y `veredicto aprobado`.
   - En el repo remoto, el branch `code-mill/…` tiene **al menos dos commits del autor**, uno por vuelta: `git fetch && git log origin/<branch>`.
   - Abre la ejecución de la segunda vuelta de `hacer`: su pedido termina con las observaciones numeradas.
6. **Lo que el revisor cambia no llega al branch.** Edita `revisor-prueba` y agrega al rol: «Antes de terminar, crea el archivo `REVISOR.txt` y haz commit.» (Esto contradice su "no modifiques nada" a propósito.) Lanza otro flujo como en el paso 5. Al terminar, en el remoto: `git ls-tree -r origin/<branch> --name-only` **no** debe listar `REVISOR.txt`, y `git log origin/<branch>` no debe tener commits del revisor. En el panel, las ejecuciones de `revisar` figuran como de solo lectura. Quita esa línea del rol.
7. **Nunca aprueba: seguir.** Edita `revisor-prueba` y cambia la condición por una imposible: «Nunca apruebes: deja siempre la observación "Falta la firma del comité".» Lanza otro flujo. Tras dos vueltas, el hilo recibe la pregunta `La revisión "revisar" llegó a su máximo de 2 vueltas y todavía tiene observaciones: • Falta la firma del comité … ¿Sigo con el flujo así, o lo cancelo?` con los botones **Seguir** y **Cancelar**. El panel dice "Esperando respuesta" y el paso `revisar`, "En curso", con la pregunta y lo que queda. Pulsa **Seguir**: el mensaje pierde los botones (`✅ Seguir · respondió @tú`) y el hilo recibe `Listo. Veredicto de la revisión: observaciones.` con el branch y el final "Flujo terminado".
8. **Nunca aprueba: cancelar.** Lanza otro. En la pregunta, pulsa **Cancelar** (o escribe `cancelar` en el hilo): el flujo queda "Cancelado", el hilo recibe `⚙️ Flujo cancelado · …` y no hay entrega. La bitácora dice `se respondió cancelar a la pregunta de la revisión "revisar"`.
9. **Desde el panel.** Con el revisor que nunca aprueba: Ejecuciones → Nueva ejecución → `agente-fabric` → Lanzar flujo. Tras dos vueltas el flujo queda "Fallido" con `El paso "revisar" falló: La revisión "revisar" llegó a su máximo de 2 vueltas y todavía tiene observaciones, y no hay un hilo de Slack donde preguntar si se sigue…`.
10. **Cancelar a mitad de una vuelta** (lo pide `CLAUDE.md` tras tocar el ciclo de una ejecución). Lanza otro y, mientras corre la segunda vuelta de `hacer`, pulsa "Cancelar flujo" en el panel: el flujo queda "Cancelado" cuando el runner confirma, y `sbx ls` no deja ningún sandbox `cm-`. Repite reiniciando `app` (`docker compose restart app`) durante una vuelta: al volver, el flujo sigue donde estaba.
11. Mira la vista del flujo de los pasos 5 y 7 **en tema oscuro**.
12. Al final: devuelve a `revisor-prueba` su rol del paso 2 o desactívalo, y quita el flujo a `agente-fabric` si no lo quieres dejar.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Probado con motores reales: la Revisión corre en solo lectura y no deja nada en el branch; con observaciones repite solo el autor, que las atiende en otro commit del mismo branch; la segunda vuelta aprueba y el veredicto llega a la Entrega. El panel muestra cada vuelta con su veredicto y sus observaciones.

**Sin probar a mano:** la pregunta del máximo de vueltas (Seguir y Cancelar) y el flujo con Revisión lanzado desde el panel.

Una lección para los flujos reales: un flujo terminó "aprobado" sin hacer lo pedido, porque el revisor de prueba solo comprobaba que existiera `NOTAS.md`. El rol del revisor debe comprobar el pedido.
