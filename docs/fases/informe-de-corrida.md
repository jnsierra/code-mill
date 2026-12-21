# Informe de una corrida a partir del feedback

Trabajo añadido, fuera de la numeración. Lleva al panel la revisión que hasta ahora se hacía a mano con `docs/guias/mejora-de-flujos.md`.

## Objetivo

Que al terminar una corrida de un flujo, una persona escriba en el panel qué esperaba y qué se entregó, y reciba un informe concreto: en qué paso se perdió el resultado, por qué, qué cambiar para que la corrida siguiente entregue mejor y qué debe verse en ella si el cambio funcionó. El informe solo sugiere: los cambios los decide y los hace una persona.

## Requisitos previos

- Regla "los LLM corren solo en sandboxes": el análisis es una ejecución normal (`createRun`, origen `panel`, `repo_access = read`) del agente de seed `analista-de-corridas`. Es el patrón de `mejora-skills.md`.
- Archivos entre pasos (`RunnerJob.inputFiles`, `writeInputFiles`): por ahí le llega la corrida al analista.

## Tareas

1. Tabla `flow_run_feedback` (migración `0017_feedback_de_corridas`) y su Zod en `core`.
2. `packages/core/src/flow-feedback.ts`: el esquema del informe, el pedido al analista (`buildFlowFeedbackInstruction`) y el material de la corrida (`buildFlowFeedbackMaterial`), con topes, marcas neutralizadas y los valores de secretos quitados.
3. Rutas en `apps/server/src/flows/feedback.ts`: pedir el informe (`operador`) y listarlo (`lector`).
4. `loadRunInputFiles` (`flows/step-output.ts`): el único sitio que decide los archivos de entrada de una ejecución. Lo usan el trabajo (`buildAgentJob`) y la ruta `input-files` del runner.
5. Seed `analista-de-corridas` y su skill `analizar-corrida`; el servidor lo busca por nombre constante y responde 409 si falta o está inactivo.
6. Panel: "Feedback de la entrega" en el detalle de una corrida (`FlowRunFeedback.tsx`).
7. El motor simulado deja un `informe.json` de ejemplo cuando el pedido lo pide.

## Diseño

**Cómo le llega la corrida al analista.** No cabe en los 20.000 caracteres de una instrucción. Al pedir el informe, el servidor arma seis archivos y los guarda como artefactos de la propia ejecución de análisis, con el prefijo `material-`. La lista de lo que el runner puede pedir queda en `flow_run_feedback.input_files`: esos seis, que llegan al sandbox en `/home/agent/insumos/corrida/`, y hasta 14 artefactos de los pasos, por referencia, en `/home/agent/insumos/paso-NN/` (NN es la fila del paso en el índice, así que dos vueltas del mismo paso no chocan). `job.ts` no cambió: 6 + 14 es su tope de 20.

| Archivo | Contenido |
|---|---|
| `INDICE.md` | La corrida, el pedido completo, la tabla de pasos y vueltas, el detalle de cada paso (herramientas, archivos leídos / solo nombrados / sin rastro, subagentes, rechazos de red), el estado del branch, los artefactos incluidos y los que no, y la bitácora del flujo |
| `ENTRADAS-Y-SALIDAS.md` | Por paso y vuelta: entrada, salida, error y mensaje final |
| `EVENTOS.md` | Por paso y vuelta, una línea recortada por evento (los últimos 2.500 de cada paso y 20.000 entre todos) |
| `FLUJO.json` | La definición de la versión que corrió |
| `AGENTES.md` | Por agente, en la versión resuelta: motor, límites, skills, **nombres** de MCP, APIs y parámetros, y el rol completo |
| `SKILLS.md` | El `SKILL.md` de cada versión usada |

De los artefactos de los pasos quedan fuera el bundle, los videos, lo que pese más de 10 MiB y lo que pase de 100 MiB entre todos; va primero el texto y la última vuelta de cada paso. Lo que queda fuera se lista en el índice con su motivo.

**Qué leyó cada paso.** "Leídos / solo nombrados / sin rastro", el conteo de herramientas y los subagentes no salen de esa cola de eventos sino de todos los usos de herramienta de la ejecución, desde el primero (hasta 10.000): un agente lee sus insumos al empezar. Si hubo más de 10.000, o el motor es Codex, el índice marca "sin rastro" como no concluyente.

**Branch.** El analista recibe el branch de la corrida (`workBranch`, solo lectura) únicamente si algún paso dejó un evento `push` con estado `pushed`. El nombre es siempre el de la corrida; del evento, que lo escribe el runner, solo se toma el commit, y solo si habla de ese branch. Un branch que nunca se subió no hace fallar el clon: `RepoMirror.sync` lo crea desde el base en silencio, y el analista leería el base creyendo que es el trabajo. El pedido dice qué commit debe ver, y la skill manda comprobarlo.

**El informe.** Un artefacto `informe.json` (hasta 256 KiB) que el servidor valida con `flowFeedbackReportSchema` cada vez que lo lee: síntoma, paso donde se perdió, causa (tipo enumerado, explicación y evidencia), agravantes, lo que no era del flujo, preguntas para la persona, sugerencias por pieza (rol, skill, flujo, motor o proyecto) y predicciones. Si falta, no es JSON o no cumple la forma, la vista dice por qué. No hay estado propio en la tabla: "en curso", "falló" y "sin informe" se deducen de la ejecución de análisis y de su artefacto.

**Secretos.** Los eventos de una ejecución traen texto libre de herramientas, y un motor con permisos omitidos pudo leer el archivo de MCP. Por eso no se copian los eventos crudos (una línea recortada por cada uno), la línea que nombra la carpeta de ese archivo se reemplaza por una marca, y de todo el material se quitan los valores de los secretos que citan los MCP y las APIs de las versiones resueltas (`readSecretValue`, dentro del servidor). De cada agente salen solo nombres. El pedido pasa por la misma limpieza antes de guardarse como instrucción de la ejecución.

## Fuera de alcance

Aplicar cambios o crear versiones desde el informe, dar el feedback desde Slack, comprobar solas las predicciones en la corrida siguiente, escribir la bitácora de `docs/guias/mejora-de-flujos.md`, analizar una corrida abierta o una ejecución suelta, y subir el tope de archivos del runner.

## Criterio de terminado

- Pedir el informe y verlo funcionan con sus roles y quedan auditados.
- El runner solo puede pedir, para una ejecución de análisis, los archivos de su lista.
- El valor de un secreto que un agente dejó en un evento no llega al material ni al panel.
- `pnpm typecheck`, `pnpm lint` y `pnpm test` pasan.

## Cómo verificar

Pruebas de servidor (`apps/server/src/flow-run-feedback.test.ts`) que recorren un flujo por el protocolo del runner, piden el informe, bajan cada archivo de entrada y hacen de analista. Manual, con `RUNNER_DRIVER=fake`: `pnpm db:seed` (en una base que ya tenía datos, para que entren el agente y la skill), recorrer un flujo, "Pedir informe" en el detalle de la corrida, y ver el informe de ejemplo y los `material-*` en la ejecución de análisis.

## Notas de cierre

Hecho (9 dic 2026): todo lo de Tareas. `pnpm lint`, `pnpm typecheck` y `pnpm test` pasan (1.510 pruebas).

Decisiones (con la persona dueña del proyecto):
- Solo informe: nadie aplica nada desde aquí. Propuestas con diff, como en la mejora de skills, quedan para después.
- Solo desde el panel.
- Las predicciones van en el informe como texto; comprobarlas sigue siendo cosa de una persona.

Decisiones de diseño:
- El material queda como artefacto de la ejecución de análisis: la ruta de insumos sigue sirviendo solo artefactos de una lista guardada, y una persona puede bajar del panel lo mismo que vio el analista.
- Un análisis a la vez por corrida (409), con la fila de la corrida bloqueada; al terminar se puede pedir otro, y quedan todos.
- La auditoría guarda los ids, no los textos del feedback: pueden llevar datos del caso.
- El analista es `claude` con `opus`, 2.400 s y 150 turnos, y tiene bloqueadas `WebFetch` y `WebSearch`. Es el único seed con herramientas bloqueadas.
- El costo del análisis no se suma al de la corrida: es una ejecución aparte, y se ve en ella.

Pendiente / no probado:
- **No se probó con un motor real.** Falta ver que Claude deja `informe.json` con la forma exacta (si no, el panel dice "no tiene la forma esperada"), cuánto cuesta un informe, y si los nombres `WebFetch` y `WebSearch` son los que el motor bloquea. La corrida de DA-62 se borró el 9 dic: hace falta una corrida nueva, una con branch subido y otra sin él.
- Sin probar con el runner simulado: una corrida con dos vueltas de Revisión (el motor simulado aprueba a la primera), cancelar justo **mientras el sandbox se prepara** (con el driver simulado esa etapa es instantánea; se canceló en cola y ya corriendo) y el contenedor `app` (se usó el servidor en desarrollo).
- La limpieza de secretos no cubre un valor transformado (por ejemplo, decodificado de base64) ni uno que se rotó o se borró después de la corrida.
- Que al fallar la transacción se borren del disco los archivos ya guardados no tiene prueba: el fallo que se prueba ocurre antes de guardarlos.
- Con el tope de 14, un paso que deja muchos archivos llega incompleto; el informe debe decirlo en `limites`.
- Las rutas nuevas no se sumaron a `secrets.test.ts`: la comprobación de que el secreto no sale (material, vista y descargas del panel) está en `flow-run-feedback.test.ts`, que es donde existe una corrida.

Prueba manual (9 dic 2026) con `RUNNER_DRIVER=fake`, en una base aparte y en otro puerto (servidor en desarrollo, no el contenedor `app`):
- Pasó: la base vacía quedó con la migración 0017, el agente `analista-de-corridas` y su skill; un flujo de autor (Claude), Revisión (Codex) y Entrega recorrido entero; "Pedir informe" lanzó al analista, que recibió 10 archivos (`corrida/…` y `paso-01`, `paso-02`) y dejó `informe.json`; la vista lo entregó validado. El material queda en la ejecución de análisis como `material-*`.
- Pasó: un segundo pedido con el análisis en curso (409), el analista inactivo (409), cancelar en cola y cancelar ya corriendo (el feedback queda con "terminó "cancelled" y no dejó informe", sin sandbox colgado, y se puede pedir otro).
- Reiniciar el servidor a mitad del análisis (unos 9 s caído, motor de 30 s): eventos sin huecos, `succeeded`, sin sandbox y con informe.
- **Hallazgo, anterior a este trabajo, y corregido el mismo día:** si el servidor estaba caído justo cuando el motor terminaba, el runner no reintentaba la subida de artefactos: la ejecución quedaba `succeeded` y el informe se perdía (igual que el `SKILL.md` de la mejora de skills). Ahora el runner reintenta cada subida unos 20 s (`uploadArtifactWithRetry`, en `job.ts`; también el bundle y la grabación), corta si la ejecución se cancela, y una cancelación durante esa espera cierra la ejecución como cancelada. Para que repetir una subida que sí llegó no parezca una ejecución perdida (el runner lee todo 409 así), el servidor acepta dos veces el mismo archivo con el mismo nombre (200 con el mismo id) y sigue dando 409 a uno distinto. Repetido a mano: servidor caído 11 s con un motor de 6 s; tres reintentos, artefactos subidos y `succeeded`. Si el servidor tarda más de esos 20 s, sigue pasando lo de antes: aviso en el log y ejecución sin artefactos.
- Panel revisado en claro y oscuro, con capturas: formulario, tarjeta con informe completo, tarjetas canceladas y sin informe. Sin desbordes a 1280 px. El motivo de una tarjeta sin informe mostraba el estado en inglés ("cancelled"): ahora dice "no terminó bien" y el estado lo da la insignia, en español (el mismo cambio en la mejora de skills).
- Pendiente tras el arreglo: `pnpm test:sbx` (toca `job.ts`; gasta tokens) y reiniciar los runners en marcha para que lo tomen.
