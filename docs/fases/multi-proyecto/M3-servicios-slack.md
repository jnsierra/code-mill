# Fase M3. Ejecuciones, flujos y Slack con alcance de proyecto

## Objetivo

Que toda referencia entre agentes, skills, flujos y secretos se resuelva y valide dentro de un solo proyecto, que crear un proyecto lo deje usable (agentes de sistema) y que Slack respete el proyecto de cada canal y de cada agente.

## Requisitos previos

M2. Leer `CLAUDE.md` (Proyectos y skills, Agentes y secretos, Runner y cola, Flujos, Slack) y `docs/guias/alta-de-agente.md`.

## Tareas

- [x] `runs/service.ts` (`createRun`, `createRecordingRun`, `claimRun`…): el agente, el flujo y la versión resuelta deben ser del `projectId` de la ejecución; error claro si no.
- [x] `agents/service.ts`: `resolveAgentSkills`, `resolveMcpServers` y `resolveExternalApis` buscan skills y secretos solo del proyecto del agente. `readSecretValue` recibe el proyecto y falla si el secreto es de otro.
- [x] `flows/service.ts` y `flows/definitions.ts`: los pasos citan agentes por nombre y ahora se resuelven dentro del proyecto del flujo; `validateFlowDefinition` y `problems` de `GET /flows/:id` lo reflejan.
- [x] Rutas que asignan cosas entre sí (skill a agente, flujo a agente, secreto a agente o a MCP/API, token de Slack): rechazar un id de otro proyecto con el mismo error que "no existe".
- [x] Función `bootstrapProject` (única): al crear un proyecto, crea sus agentes de sistema (`mejorador-de-skills`, `analista-de-corridas`) y las skills que necesitan, a partir de `seeds/`, por `saveSkill` y `addVersion`. La usa crear proyecto y la migración de la M1. `SKILL_IMPROVER_AGENT_NAME` y `FLOW_ANALYST_AGENT_NAME` se buscan en el proyecto de la ejecución.
- [x] `skills/improvements.ts` y `flows/feedback.ts`: usan el agente de sistema del proyecto; el material y los artefactos no cruzan proyectos.
- [x] Slack: `handler.ts` ignora (con registro) un agente cuyo proyecto no sea el del canal; al asociar un canal o dar de alta un agente con Slack, validar que el canal y el agente son del mismo proyecto. `SlackManager` sigue siendo un listener por agente.
- [x] `slack/notifier.ts`, `questions.ts` y `handleSlackAction`: comprobar el proyecto del flujo y del usuario permitido.
- [x] Una ejecución activa por hilo y agente (regla 3) sigue valiendo; comprobar que dos agentes homónimos en proyectos distintos no chocan.
- [x] Pruebas con **dos proyectos** y mismos nombres de agente, skill y flujo: ejecución simple, flujo con Pregunta, mención en Slack de cada canal, y todos los cruces rechazados.
- [x] Anotar en las notas de cierre cualquier consulta que todavía no filtre por proyecto.

## Fuera de alcance

Perfiles de suscripción de IA (M4), panel (M5), clonado entre proyectos (M6).

## Criterio de terminado

Con dos proyectos en la misma base, cada uno corre sus flujos y recibe Slack sin ver nada del otro; ningún cruce de referencias pasa; `pnpm lint && pnpm typecheck && pnpm test` en verde.

## Cómo verificar

`pnpm test --project server`; recorrido con runner `RUNNER_DRIVER=fake` y dos proyectos; menciones de prueba en dos canales; buscar en el código consultas a `agents`, `skills`, `flows` y `secrets` sin filtro de proyecto.

## Notas de cierre

**Estado: terminada (11 dic 2026).** `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` en verde. No hay migración nueva ni cambio de esquema. Nada se aplicó a la base real ni se reconstruyó `app`.

### Qué quedó

- **`readSecretValue(db, clave, projectId, secretId)`** es la única lectura del valor de un secreto y exige el proyecto: uno de otro proyecto devuelve `null`, como uno que no existe. `readProjectSecretValue` (M2) se fundió en ella. Quien la llama dice el proyecto de lo que resuelve: el del agente para sus tokens de Slack (`SlackManager.syncNow` y `apiFor`), el de la ejecución para MCP y APIs al reclamar, el de la corrida para el material del informe, el de la ruta en `mcp/check`.
- **`resolveAgentSkills`** une las skills con el proyecto del agente y falla (409) si una asignada no es de su proyecto, en vez de copiarla o saltársela. Una versión fijada tiene que ser de esa misma skill.
- **`createRun`**: el agente se busca dentro del proyecto de la ejecución, en una sola consulta; uno de otro proyecto y uno que no existe dan el mismo `HttpError` 400 «El agente no existe en este proyecto» (antes decidía `runs_project_agent_fk` con un error que nadie atrapaba). Con `resolved` (paso de un flujo), cada versión de skill tiene que ser de una skill del proyecto; con `flowRunStepId`, el paso tiene que ser de una corrida del proyecto. **`createRecordingRun`** comprueba lo mismo del paso.
- **Reclamar** (`claimRun` → `buildAgentJob`): el trabajo une el agente y las skills con el proyecto de la ejecución. Si algo no es suyo, lanza `ProjectScopeError`, que `claimRun` trata como `McpConfigError`: la ejecución queda `failed` con «No se pudo preparar la ejecución: …» y la cola sigue. No puede lanzar un error cualquiera: la cola es de todos los proyectos y esa ejecución se quedaría al frente.
- **`createFlowRun`**: el agente de cara tiene que ser del proyecto de la corrida (era el pendiente de la M1 que la base ya no impide) y su flujo se lee en ese proyecto. Vale para el panel, la API y Slack. Las corridas que ya existen con un agente de cara de otro proyecto no se tocan.
- **Flujos y `problems`**: `checkFlowDefinition`, `previewFlowStep` y la resolución de los pasos al lanzar ya buscaban en el proyecto del flujo desde la M2; aquí se probó el caso que faltaba (`GET /flows/:id` marca el paso cuando el agente citado solo existe, con ese nombre, en otro proyecto, y la corrida no se lanza). `validateFlowDefinition` (`core`) no cambió: recibe la lista de agentes conocidos, y quien se la da ya la acota.
- **Rutas que asignan cosas entre sí**: lo hizo la M2 (`insertAgentVersion`, `PATCH /agents/:id`, `mcp/check`) y lo cubre `isolation.test.ts`. La M3 no agregó ninguna ruta de ese tipo.
- **`bootstrapProject`** (`apps/server/src/projects/bootstrap.ts`), única: crea en un proyecto los agentes de sistema que le falten (`SYSTEM_AGENT_NAMES`: `mejorador-de-skills` y `analista-de-corridas`) y las skills que usan, leyendo `seeds/` con los lectores de `packages/db/src/seed.ts` (`readSeedAgent`, `readSeedSkill`, que ahora usa también `seedDatabase`). Las skills nacen por `saveSkill` y los agentes por `createAgent` (ver «Desvíos»), con su auditoría (`skill.create`, `agent.create`, `details.source = "bootstrap"`). Idempotente: no toca un agente que ya existe (aunque esté inactivo o editado) y, si falta el agente pero el proyecto ya tiene una skill con ese nombre, usa esa sin versionarla. Todo en una transacción con el proyecto bloqueado.
  - **Crear proyecto** (`POST /api/projects`) la llama dentro de su transacción, a nombre de quien lo crea: el proyecto nace completo o no nace.
  - **Arranque** (`bootstrapProjects`, llamada desde `main.ts` después de las migraciones y los datos iniciales): la corre para cada proyecto **activo**. Es lo que sustituye a «la usa la migración de la M1», porque la 0018 ya está aplicada y no se edita. Auditoría con actor nulo (`audit_log.actor_user_id` lo admite). El fallo de un proyecto queda en el log (`warn`) y no impide arrancar.
  - Necesita `SEEDS_DIR` (Docker y `pnpm dev` la traen). Sin ella no hay bootstrap: un proyecto nace vacío y el arranque no crea nada.
- **Mejora de skills e informe de corrida**: los dos ya buscaban su agente en el proyecto de la ejecución (M2). Ahora además `loadFeedbackRun` y `loadSecretValues` leen la corrida dentro del proyecto de la ruta; la vista de una mejora (`buildView`) lee la skill y la ejecución del mejorador dentro del proyecto; y `GET /api/runner/runs/:id/input-files/:artifactId` solo sirve un artefacto de una ejecución del mismo proyecto que la que lo pide, aunque la lista guardada dijera otra cosa.
- **Slack, mención** (`handler.ts`): después de deduplicar, del canal y del usuario permitido, el agente tiene que ser del proyecto del canal. Si no: no se lanza nada, queda en el log (`slack: el agente no es del proyecto del canal, no se lanza nada`) y, solo ante `app_mention`, se responde en el hilo con `buildAgentOfAnotherProjectText()` (`core/src/slack.ts`): texto fijo, sin nada del mensaje y sin nombrar ningún proyecto. Resultado `ignored` / `agent_of_another_project`. A un usuario no permitido se le sigue ignorando en silencio, antes de llegar a esto. Además, del hilo solo cuentan las ejecuciones y corridas del proyecto del canal.
- **Slack, botón** (`handleSlackAction`): además de lo de antes (la pregunta es de un flujo de ese agente y de ese canal, y quien pulsa está permitido en el proyecto del flujo), el canal tiene que seguir asociado al proyecto del flujo (`channel_of_another_project`).
- **Canales y usuarios de Slack de un proyecto** (decisión que dejó abierta la M2): las cuatro rutas pasaron a `POST /api/p/:projectId/slack-channels`, `DELETE /api/p/:projectId/slack-channels/:id`, `POST /api/p/:projectId/slack-users` y `DELETE /api/p/:projectId/slack-users/:id` (`routes/project-slack.ts`), del `admin` del proyecto (un superadmin cuenta como tal). Las globales `/api/projects/:id/slack-*` ya no existen. Se siguen leyendo con `GET /api/projects/:id`. Crear, editar y desactivar un proyecto siguen de superadmin. El 409 de «ese canal ya está asociado a un proyecto» no dice a cuál.
- **Regla 3** (una ejecución activa por hilo y agente): sin cambios en la base; el índice es por canal, hilo y **id** de agente, así que dos homónimos de proyectos distintos no chocan (probado con el mismo `ts` de hilo en los dos canales).

### Casillas que se cierran con una razón y no con un cambio

- **«Al asociar un canal o dar de alta un agente con Slack, validar que el canal y el agente son del mismo proyecto».** No hay nada que comparar al guardar: un canal se asocia a un proyecto, no a un agente, y la app de Slack de un agente no está ligada a ningún canal hasta que alguien la invita (eso pasa en Slack, fuera de code-mill). Lo que sí se valida al guardar es lo que existe como dato: los dos secretos de Slack de un agente son de su proyecto (ruta y trigger, M1/M2) y un canal pertenece a un solo proyecto (único). La pareja agente-canal se comprueba donde aparece, al llegar el evento.
- **`slack/notifier.ts` y `slack/questions.ts`.** No cambiaron. El notificador publica en el hilo guardado en la ejecución o en la corrida, que se validó al crearla, con el token del agente de esa ejecución, que se lee en el proyecto del agente; no recibe nada de fuera que pueda cruzar. No se le agregó «publicar solo si el canal sigue siendo del proyecto»: dejaría finales sin publicar para siempre si un canal cambia de proyecto, y la regla 7 pide responder en el hilo de origen. `questions.ts` solo arma mensajes; quién puede responder lo deciden `handleSlackAction` y `handleSlackEvent`.
- **`SlackManager` sigue siendo un listener por agente**: sin cambios de diseño; probado con dos agentes homónimos, cada uno con los tokens de su proyecto.

### Pruebas

- `apps/server/src/multi-project.test.ts` (nuevo, 24 pruebas): dos proyectos con los mismos nombres de agente (`trabajador`, `suelto`, `de-cara`), de skill, de flujo y de secreto, y contenidos distintos. Ejecución simple en cada uno (el trabajo que recibe el runner lleva el rol y la skill del suyo); el valor de un secreto MCP solo sale hacia una ejecución de su proyecto; flujo con Pregunta en cada uno, respondida con botón y con texto, y cada pregunta solo por su agente de cara; mención en cada canal, con flujo y sin flujo, entregada dos veces y con una sola ejecución. Cruces rechazados: `createRun` y `createFlowRun` con un agente ajeno (mismo mensaje que con uno que no existe); versión de agente o de skill resuelta ajena; paso de una corrida ajena (ejecución y grabación); al reclamar, una skill ajena en `run_skills` y un secreto ajeno en el `jsonb` de un MCP (los dos forzados en la base, porque la API no los deja guardar): la ejecución falla con el motivo, el valor no viaja y la cola sigue; un insumo que es artefacto de otro proyecto; el homónimo de otro proyecto en un paso de flujo; el agente de otro proyecto mencionado en el canal (cero ejecuciones, cero corridas, una sola respuesta con el texto fijo, registro, `duplicate` al repetir el evento, silencio para un usuario no permitido y para una respuesta sin mención); la corrida vieja con agente de cara de otro proyecto (se responde y se cancela, y no crea nada); un botón en un canal que ya no es del proyecto.
- Cada barrera se comprobó quitándola un momento: en los siete casos falló la prueba que le corresponde (filtro de `createRun`, de `createFlowRun`, de las skills al reclamar, de `readSecretValue`, de los insumos, del agente en `handler.ts` y del canal en `handleSlackAction`).
- `apps/server/src/bootstrap.test.ts` (nuevo, 9 pruebas): crear un proyecto lo deja con los dos agentes, **iguales campo por campo y archivo por archivo** a los que `seedDatabase` carga en otro proyecto (incluidos `informe-ejemplo.json`, `disallowedTools` y los límites), con auditoría a nombre de quien lo creó; nombre repetido no deja nada a medias; sin `seedsDir` nace vacío; idempotencia (ni filas, ni versiones, ni auditoría en la segunda pasada); no pisa un agente que ya existe; usa sin versionar una skill que ya existe; cada proyecto tiene sus copias; el arranque atiende a los activos que no los tenían, no a los inactivos ni a los completos, y un fallo no frena a los demás.
- Actualizadas: `projects.test.ts` (rutas nuevas; el admin del proyecto cambia canales y usuarios, operador y lector 403, quien no es miembro 404), `isolation.test.ts` (las dos rutas nuevas con `:id` entran al recorrido, y el detalle del proyecto a la foto de «A intacto»), `access.test.ts` (`GLOBAL_ROUTES` sin las cuatro rutas), `secrets.test.ts` (`readSecretValue` con proyecto; las respuestas de las rutas nuevas entran a la captura), `slack.test.ts` (solo las dos URL de su preparación), `core/src/slack.test.ts` (el texto fijo) y `web/src/api.test.ts`.
- `seed.test.ts` no cambió: no se tocó ningún seed, y sigue pasando con los lectores extraídos.
- **No se hizo el recorrido con `RUNNER_DRIVER=fake`** contra un servidor levantado: pedía una base, un servidor en otro puerto y un runner aparte, y lo que comprobaría ya lo recorren las pruebas, que hacen de runner por el protocolo real (`/api/runner/*`) con dos proyectos. Queda para la prueba manual de la M6.

### Desvíos y decisiones

1. **`createAgent` en vez de `addVersion`.** La tarea pedía crear los agentes de sistema «por `saveSkill` y `addVersion`», pero `addVersion` solo agrega una versión a un agente que ya existe. Se sacó de la ruta `POST …/agents` la creación (`createAgent`, en `agents/service.ts`: fila, versión 1 por `insertAgentVersion` y auditoría `agent.create`) y la usan la ruta y el bootstrap. Un agente sigue naciendo por un solo camino.
2. **`saveSkill` acepta actor nulo** (el arranque) y una transacción abierta (para que el alta de un proyecto sea una sola operación).
3. **El agente de otro proyecto sí atiende lo que ya tiene vivo en el hilo.** «Se respeta (lectura)» se llevó un paso más allá: si una corrida anterior a multi-proyecto sigue viva con un agente de cara de otro proyecto, ese agente todavía puede recibir su `cancelar` o la respuesta a su pregunta en ese hilo. Nunca crea nada: con algo vivo responde «ya tengo un flujo en curso» y, sin nada vivo, el aviso de otro proyecto. Si no se quiere, es quitar `active === undefined && activeFlow === undefined` de la condición en `handler.ts` (y entonces esas corridas solo se cancelan desde el panel).
4. **El aviso del agente de otro proyecto no enlaza al panel ni nombra proyectos**: quien lo lee puede no ser miembro del otro.
5. **Mensaje de `createRun` y `createFlowRun`**: «El agente no existe en este proyecto» (antes «El agente no existe»). Las rutas del panel comprueban antes y conservan su mensaje.
6. **Consecuencia del bootstrap al arrancar, para la base real** (comprobado con una consulta de solo lectura el 11 dic: ningún proyecto tiene hoy ninguno de los dos agentes, y solo `hnba-digitalapp` tiene la skill `mejorar-skill`). La primera vez que arranque el servidor de esta rama con `SEEDS_DIR` (**también con `pnpm dev`**, que la trae y usa la base real), **escribe en la base**: en `ejemplo` crea los dos agentes y las skills `mejorar-skill` y `analizar-corrida`; en `hnba-digitalapp` crea los dos agentes y `analizar-corrida`, y al mejorador le asigna la `mejorar-skill` que ese proyecto ya tiene, sin versionarla; `grabacion-prueba` (inactivo) no recibe nada. Ya no hace falta `SEED_PROJECT=… pnpm db:seed` para eso.
7. **Cada proyecto tiene su propia copia de las skills de sistema.** Es lo que pide la tarea (`bootstrapProject` «crea sus agentes de sistema y las skills que necesitan»), no una skill compartida resuelta duplicando: no apareció ningún caso de una skill o un secreto que dos proyectos tuvieran que compartir, que era la condición para parar y preguntar.
8. **`CLAUDE.md`**: una frase en «Agentes y secretos» (`readSecretValue` recibe el proyecto) y un párrafo nuevo debajo («Alcance de proyecto en los servicios»). Lo demás, en la M6.

### Consultas que aún no filtran por proyecto

Todas leen por id algo cuyo dueño ya se comprobó, o son globales a propósito:

- `runs/service.ts`: `claimRun` (la cola es global: toma la más antigua de cualquier proyecto), `finishRun`, `markRunStarted`, `appendRunnerEvents`, `requestCancel`, `recoverLostRuns`, el barrido y `assertRunHeldBy` trabajan por id de ejecución. El runner es global.
- `flows/service.ts` y `flows/engine.ts`: `advanceFlowRuns` recorre las corridas abiertas de todos los proyectos; `advance`, `answerFlowQuestion`, `requestFlowCancel` y `finishFileDelivery` van por id de corrida o de paso. Los agentes de los pasos salen de `flow_runs.resolved`, que se llenó dentro del proyecto, y `createRun` los vuelve a comprobar.
- `flows/step-output.ts`: `loadStepOutputSchema`, `loadStepBundle`, `loadStepEvidence`, `loadStepInputFiles` y `loadRunInputFiles` leen por id de paso o de ejecución. La barrera de proyecto de los insumos está en la ruta del runner.
- `slack/notifier.ts`: sondea ejecuciones, pasos y corridas pendientes de todos los proyectos y publica con el agente de cada una (ver arriba).
- `slack/manager.ts`: `syncNow` lee todos los agentes activos con tokens (un listener por agente, de cualquier proyecto); `status(agentId)` va por id, después de que la ruta encontró al agente en su proyecto.
- `slack/handler.ts`: `handleSlackAction` busca el paso por el id que trae el bloque y después comprueba agente, canal, proyecto y usuario.
- `agents/service.ts` y `skills/service.ts`: `latestAgentVersion`, `findAgentVersion`, `describeAgentVersion`, `skillFilePaths`, `latestVersion`, `loadContent` leen tablas hijas por id del padre, que quien llama ya encontró en el proyecto.
- `flows/feedback.ts` y `routes/flow-runs.ts`: el nombre del agente de cara de una corrida se une solo por id. En una corrida anterior a multi-proyecto puede ser un agente de otro proyecto, y se muestra su nombre (solo eso).
- `secrets/store.ts`: `assertMasterKeyMatches` prueba la clave con el secreto más antiguo de la base, sea de quien sea.
- `GET /api/runners`: global (M2).

### Pendientes

**M4**
- El trabajo del runner sigue sin `engineProfile`; `buildAgentJob` ya tiene a mano la fila del proyecto para sumarlo.
- `bootstrapProject` crea los agentes de sistema con el motor de `seeds/` (Claude). Si un proyecto usa un perfil que no tiene ese motor, sus agentes de sistema no podrán correr: decidir si el bootstrap mira el perfil o si se avisa.

**M5**
- La pantalla Proyectos ya llama a las rutas nuevas (`/api/p/<proyecto>/slack-channels` y `slack-users`), pero decide si muestra los botones con `useCanAdminister`, que es el rol en el proyecto con el que trabaja el panel y no en el proyecto que se está editando. Al mover canales y usuarios a «Ajustes del proyecto», que dependa del rol en ese proyecto. No se abrió en un navegador.
- El aviso de un canal sin proyecto (`buildChannelWithoutProjectText`, de otra tarea) manda a «Proyectos → Canales de Slack»: revisar el texto cuando esa pantalla cambie.
- Los agentes de sistema aparecen en la lista de Agentes como cualquier otro; el panel no los distingue ni avisa si se desactivan.

**M6**
- Clonar un agente, una skill, un flujo o un secreto entre proyectos: sigue sin existir. Es también la respuesta a «una skill o un secreto que dos proyectos quieren compartir»: hoy cada uno tiene el suyo (no apareció ningún caso que obligara a decidirlo en esta fase).
- **Los mismos tokens de Slack en agentes de dos proyectos.** Nada lo impide: cada proyecto guarda sus secretos, y el mismo par de tokens se puede pegar en los dos (tienta al crear el agente de cara de `hnba-digitalapp` reutilizando una app que ya existe). Habría dos listeners de una misma app de Slack, uno por agente, y lo que cada uno recibe decide si la mención se atiende o se contesta «este canal es de un proyecto distinto del mío». No se comprobó cómo reparte Slack los eventos entre dos conexiones de la misma app. Hasta decidirlo: **una app de Slack por agente**, como dice `docs/guias/alta-de-agente.md`. Si se quiere impedir, se puede comparar la huella de los tokens al sincronizar los listeners.
- Un proyecto **inactivo** que se reactiva no recibe sus agentes de sistema hasta el siguiente arranque (el bootstrap corre al crear y al arrancar, no al activar). Si molesta, llamarlo en `PATCH /api/projects/:id` cuando `active` pasa a `true`.
- Un agente de sistema renombrado deja de encontrarse por su nombre, y el siguiente arranque crea otro con el nombre original. Es coherente con «se buscan por nombre», pero conviene decirlo en la documentación de administración.
- Prueba manual con dos proyectos: el recorrido con `RUNNER_DRIVER=fake` y menciones reales en dos canales (aquí solo con el Slack de mentira de las pruebas).
- `CLAUDE.md`: además de la lista de la M2, la sección Slack («usuario no permitido… canal sin proyecto») debería contar también el caso del agente de otro proyecto, y «Mejora de skills» e «Informe de una corrida» ya no necesitan «hace falta `pnpm db:seed`»: lo hace el arranque.
- Las skills locales `.claude/skills/crear-flujo` y `revisar-corrida` siguen con las rutas viejas (pendiente de la M2, sin cambios aquí).
