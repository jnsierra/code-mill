# Fase M2. Control de acceso y API acotada a un proyecto

## Objetivo

Que toda ruta de datos de un proyecto cuelgue de `/api/p/:projectId/...`, con membresía y rol resueltos en el único punto de control, y que un usuario de un proyecto no pueda ver ni nombrar otro.

## Requisitos previos

M1. Leer `CLAUDE.md` (sección "Autenticación, roles y auditoría": `installAccessControl`, `requireAuth`, CSRF, `recordAudit`, `createTestContext`) y `apps/server/src/auth/access-control.ts`.

Confirmar con el usuario antes de empezar: el prefijo `/api/p/:projectId` y que runners y ajustes siguen globales.

## Tareas

- [x] Nuevo acceso en `Access`: un rol mínimo **dentro del proyecto** (lector, operador, admin) para rutas con `:projectId`. `installAccessControl` resuelve la membresía y deja el proyecto y el rol efectivo en la petición (`requireProject(request)`); `superadmin` cuenta como admin en todos. Un usuario sin membresía recibe **404** (no revela que el proyecto existe).
- [x] Rutas globales (`/api/auth`, `/api/projects`, `/api/users`, `/api/runners`, ajustes globales) con acceso `'superadmin'` o `'lector'` según corresponda; crear, editar o desactivar un proyecto es de `superadmin`.
- [x] Mover bajo `/api/p/:projectId/...`: agentes, skills, flujos, secretos, ejecuciones, flow-runs, tablero, informe de corrida, mejora de skills y `mcp/check`. Toda consulta filtra por `projectId` mediante un helper común (no un `where` suelto por ruta).
- [x] Miembros: `GET /api/p/:id/members` (admin del proyecto), `PUT` y `DELETE` por usuario. No se puede quitar al último admin de un proyecto.
- [x] `GET /api/auth/me` devuelve los proyectos del usuario con su rol en cada uno y si es superadmin.
- [x] `recordAudit` recibe `projectId` (nulo en acciones globales); la lista de auditoría se filtra por proyecto.
- [x] Actualizar `access.test.ts` (sigue recorriendo todas las rutas y exige 401 sin sesión) y `secrets.test.ts` (sigue capturando cada respuesta). `createTestContext` crea dos proyectos y `loginAs` acepta el proyecto.
- [x] Pruebas de aislamiento por cada recurso: un operador de A recibe 404 sobre un id de B; un lector no escribe; superadmin ve todo; mismo nombre de agente/skill/secreto en dos proyectos.
- [x] Quitar la capa temporal de la M1 y el `users.role` global si ya nada lo lee (si queda algo, dejarlo anotado en las notas de cierre).
- [x] Rutas del runner (`access: 'runner'`): siguen igual, pero cada trabajo ya trae su proyecto.

## Fuera de alcance

Que el motor de ejecuciones, los flujos y Slack validen referencias cruzadas (M3), perfiles de IA (M4) y el panel (M5; el panel puede quedar roto o con un proyecto fijo mientras tanto, anotarlo).

## Criterio de terminado

Ninguna ruta de datos de un proyecto es accesible sin membresía; todas devuelven 404/403 correctos en las pruebas de aislamiento; el servidor no arranca si una ruta no declara su acceso; `pnpm lint && pnpm typecheck && pnpm test` en verde.

## Cómo verificar

`pnpm test --project server`; llamar a mano con dos usuarios de proyectos distintos y comprobar 404 cruzado; revisar que el registro de auditoría lleva `project_id`.

## Notas de cierre

**Estado: terminada (11 dic 2026).** `pnpm lint`, `pnpm typecheck`, `pnpm test` (1.629 pruebas) y `pnpm build` en verde. Nada se aplicó a la base real: sigue en la migración 0018 y el contenedor `app` sigue con la imagen anterior.

### Qué quedó

- **Control de acceso** (`apps/server/src/auth/access-control.ts`). `Access` es `'public' | 'runner' | 'superadmin'` o un rol. Lo que significa el rol lo decide la URL:
  - bajo `/api/p/:projectId` (`PROJECT_API_PREFIX`, en `core/src/access.ts`) es el rol mínimo **dentro del proyecto**. El gancho resuelve la membresía con una sola consulta y deja `request.project = { id, name, role }` (`requireProject(request)`); un superadmin cuenta como `admin` sin ser miembro.
  - fuera, solo valen `public`, `runner`, `lector` (cualquier sesión) y `superadmin`.
  - Orden: sesión (401), CSRF (403), membresía (**404**), rol (403). El 404 es el mismo, byte a byte, para un proyecto ajeno, uno que no existe y un id mal formado.
  - **Al arrancar**: además de exigir `config.access`, el servidor no arranca si una ruta global declara `operador` o `admin`, o una de proyecto declara `public`, `runner` o `superadmin`.
- **Rutas globales**: `/api/auth/*` (`login` público; `session`, `me`, `logout` de cualquier sesión), `/api/projects` (listar y ver: cualquier sesión, **solo los propios**; crear, editar, desactivar, canales y usuarios de Slack: `superadmin`), `/api/users` (`superadmin`), `/api/runners` (ver: cualquier sesión; cambiar: `superadmin`), `/api/settings` (`superadmin`) y `/api/runner/*`. La lista cerrada está en `GLOBAL_ROUTES` de `access.test.ts`: una ruta nueva fuera del prefijo hace fallar la prueba hasta sumarla a propósito.
- **Rutas de proyecto**, todas bajo `/api/p/:projectId/`: `agents`, `skills`, `flows`, `secrets`, `runs` (con eventos, artefactos, stream SSE, relanzar, cancelar), `flow-runs`, `dashboard`, `flow-runs/:id/feedback`, `runs/:id/skill-improvements`, `skill-improvements/:id`, `mcp/check`, `members` y `audit`. Mismos verbos y cuerpos que antes, salvo lo anotado en «Desvíos».
- **Helper común** `inProject(tabla, projectId, ...condiciones)` (`apps/server/src/projects/scope.ts`): toda consulta de una ruta a una tabla con `project_id` (agentes, skills, flujos, secretos, ejecuciones, corridas, auditoría) pasa por él. Las tablas hijas (versiones, eventos, artefactos, pasos, mejoras, feedback) se leen después de encontrar a su padre con `inProject`, o unidas a él.
- **Ids en el cuerpo**: una skill, un secreto (Slack, encabezados MCP, APIs externas, `mcp/check`), un flujo (`flowId`) o un agente (`agentId` al lanzar) de otro proyecto responden igual que uno que no existe (400), nunca un 500 del trigger o de la clave compuesta. `insertAgentVersion` recibe el proyecto y comprueba ahí skills y secretos: es lo que quedaba pendiente de la M1 sobre el `jsonb` de `mcp_servers` y `external_apis`, y lo único que impide que el valor de un secreto de otro proyecto llegue a un sandbox (al reclamar se resuelve solo por id). `mcp/check` lee el valor con `readProjectSecretValue`.
- **Búsquedas por nombre que hacen las rutas, acotadas al proyecto**: `mejorador-de-skills`, `analista-de-corridas`, los agentes conocidos al validar un flujo (`checkFlowDefinition`) y el agente de la vista previa de un paso (`previewFlowStep`).
- **Miembros**: `GET /api/p/:id/members`, `PUT /api/p/:id/members/:userId` (`{ role }`: agrega o cambia el rol) y `DELETE`, los tres del `admin` del proyecto, con auditoría (`member.add`, `member.change_role`, `member.remove`). No se quita ni se le baja el rol al último miembro `admin` (409 `last_admin`, con los admins bloqueados en orden fijo); un superadmin no cuenta como admin del proyecto para esa regla.
- **`GET /api/auth/me`**: `{ user, isSuperadmin, projects: [{ id, name, active, role }] }`. `GET /api/auth/session` y el login devuelven además `projects`, que es lo que usa el panel.
- **Auditoría**: `AuditEntry.projectId` es obligatorio (`string | null`), así que `pnpm typecheck` obliga a decidirlo en cada `recordAudit`. Nulo solo en sesión, usuarios, runners y ajustes. `GET /api/p/:id/audit` (`admin` del proyecto; `?limit=` hasta 100 y `?before=<id>`) lista la del proyecto.
- **`users.role` se quitó**: migración `0019_quitar_rol_global` (`ALTER TABLE users DROP COLUMN role`), esquema Zod y `core-sync`. Nada lo lee. Ver «Qué queda de `users.role`».
- **Capa temporal de la M1 eliminada**: `apps/server/src/projects/default-project.ts` y `DEFAULT_PROJECT` ya no existen; `saveSkill`, `saveFlow`, `insertAgentVersion` y la creación de secretos reciben el proyecto de la ruta.
- **Runner**: sus rutas no cambiaron. Cada trabajo trae su proyecto en `job.project` (nombre, repo, branches, listas, cuenta de git), como antes; no se agregó el id porque el runner no lo usa (la M4 sumará `engineProfile`).

### Pruebas

- `createTestContext` crea **dos proyectos** (`projectId`/`projectApi` y `otherProjectId`/`otherProjectApi`, más `apiOf(id)`); `loginAs(rol, { projectId? })` crea un miembro de ese proyecto (el A por defecto) y de ningún otro, y `loginAs('superadmin')` uno global sin membresías.
- `access.test.ts`: la matriz de seis tipos de persona (anónimo, lector, operador, admin, admin de otro proyecto, superadmin) contra cada nivel; el 404 idéntico en los tres casos; CSRF antes que membresía; **toda** ruta sin sesión da 401; **toda** ruta de proyecto da 404 a quien no es miembro; la lista cerrada de rutas globales; y las dos validaciones de arranque.
- `isolation.test.ts` (nuevo): A y B se llenan con lo mismo y con los **mismos nombres**. Recorre todas las rutas con `:id` registradas (37) llamando en B con el id de A: 404 con cuerpo válido en cada una, sin nombres ni valores de A en el error y con A intacto después; el control inverso (cada proyecto sí lee lo suyo con esas mismas rutas); ids ajenos en el cuerpo; listas y tablero por proyecto; mejorador y analista por proyecto; un lector recibe 403 en toda ruta que modifica; un operador, en toda ruta de admin; un superadmin entra a los dos y tampoco cruza ids; auditoría con `project_id`. Una ruta nueva con `:id` hace fallar la prueba hasta darle su recurso y su cuerpo.
- `members.test.ts` (nuevo), y casos nuevos en `secrets.test.ts` (sigue capturando cada respuesta; ahora también `me`, `members`, `audit` y los intentos desde otro proyecto y como superadmin), `auth.test.ts` (`/api/auth/me`), `projects.test.ts` (cada quien ve solo sus proyectos; auditoría con `project_id`) y `users.test.ts` (superadmin en vez de rol).
- Las demás pruebas del servidor se migraron de forma mecánica: las URL de proyecto usan `ctx.projectApi`, lo global lo hace un `root` (`loginAs('superadmin')`) y el proyecto `demo` que cada archivo creaba es ahora el proyecto A del contexto, editado con `PATCH`.

### Desvíos del plan

1. **Se creó la lista de auditoría.** La tarea decía «la lista de auditoría se filtra por proyecto», pero no existía ninguna ruta que la listara. Se agregó la mínima, `GET /api/p/:id/audit`. No hay lista global (lo que no tiene proyecto solo se ve en la base); el panel no la muestra.
2. **Usuarios sin rol.** `POST /api/users` y `PATCH /api/users/:id` cambiaron: `isSuperadmin` (booleano) en vez de `role`. Las acciones de auditoría `user.change_role` pasan a ser `user.grant_superadmin` y `user.revoke_superadmin`; la regla del «último administrador» es ahora la del último superadmin activo. **Un usuario nuevo nace sin ningún proyecto**: hay que agregarlo con `PUT /api/p/:id/members/:userId`, y el panel todavía no tiene pantalla para eso (M6).
3. **Una línea del motor.** `createFlowRun` (`flows/service.ts`) resolvía los agentes de los pasos solo por nombre; con el mismo nombre en dos proyectos elegía uno cualquiera y lanzar daba 500. Ahora busca en el proyecto del flujo (el mismo contra el que valida la definición). Es terreno de la M3, pero sin eso «mismo nombre de agente en dos proyectos» no se cumplía. No se tocó nada más del motor.
4. **El proyecto ya no va en el cuerpo ni en los filtros.** `launchRunRequestSchema` y `launchFlowRunRequestSchema` perdieron `projectId` (uno que llegue se ignora: manda la ruta) y las listas de ejecuciones y corridas perdieron el filtro `projectId`.
5. **`GET …/runs/:id/skill-improvements`** responde 404 si la ejecución no existe en el proyecto; antes devolvía una lista vacía para cualquier id.
6. **Canales y usuarios de Slack de un proyecto son de `superadmin`**, por la lectura literal de «crear, editar o desactivar un proyecto es de superadmin». Un admin de proyecto no puede cambiar quién lanza desde Slack en el suyo. Si se quiere lo contrario, es mover esas cuatro rutas bajo `/api/p/:projectId` (decidirlo en la M3, que toca Slack).
7. **`CLAUDE.md`**: se corrigió solo la sección «Autenticación, roles y auditoría» (el ejemplo de `access: 'admin'` sobre `/api/projects` ya no arranca), el ejemplo de `recordAudit` y la línea de `createTestContext`. El resto es de la M6 (lista abajo).

### Qué queda de `users.role`

Nada en el código ni en el esquema. Queda en la base real hasta que se aplique la 0019, y eso pasa sola al reconstruir `app` (`docker compose up -d --build`) o con `pnpm db:migrate`. Antes de hacerlo conviene un volcado: la 0019 borra la columna y no tiene vuelta. El rol que cada persona tenía ya está copiado en `project_members` desde la 0018 (comprobado en la base real, solo lectura: 4 miembros en `ejemplo` y 4 en `hnba-digitalapp`, 1 superadmin). El tipo `user_role` sigue: lo usa `project_members`.

### Estado del panel (lo arregla la M5)

Compila, pasa sus pruebas y se construye, pero **no se abrió en un navegador**. Lo que se hizo, lo mínimo:

- **Trabaja con un solo proyecto.** `apiPath` (`apps/web/src/api.ts`, marcado TEMPORAL) antepone `/api/p/<proyecto>` a las rutas de datos de un proyecto; lo usan `apiRequest` y las direcciones sueltas (stream de `run-stream.ts`, artefactos en `StepFiles.tsx` y `RunsPage.tsx`, exportaciones de flujos y skills). El proyecto lo elige `pickProject` (`session.ts`): el id guardado en `localStorage` bajo `code-mill-project` si la persona lo tiene; si no, su primer proyecto activo por nombre. **No hay selector**: con la base real el panel abrirá `ejemplo`; para ver `hnba-digitalapp` hay que poner su id en esa clave y recargar. El nombre del proyecto sale junto al rol, arriba.
- **Rol del panel**: `usePanelAccess()` da el rol en ese proyecto (un superadmin es `admin`); `useCanAdminister` y `useCanOperate` salen de ahí. `PANEL_SECTIONS` marca Usuarios y Ajustes como `superadmin`.
- **Usuarios**: casilla «Superadmin» en vez del selector de rol. No hay pantalla de miembros.
- **Roto o engañoso en tiempo de ejecución**: a un admin de proyecto que no es superadmin, Proyectos y Runners le muestran los botones de crear y editar y la API le responde 403; el filtro «proyecto» de Ejecuciones no filtra (ya no existe en la API); «Nueva ejecución» solo ofrece el proyecto con el que trabaja el panel; quien no tiene ningún proyecto ve el panel con errores 404 en cada lista; no hay pantalla de auditoría.

### Consultas que aún no filtran por proyecto

Todo lo que cuelga de una ruta de proyecto filtra. No filtran, porque no son rutas y son de la M3:

- `runs/service.ts`: `createRun` busca el agente solo por id (si no es del proyecto, falla la clave compuesta `runs_project_agent_fk` con un 500); `claimRun`, `finishRun`, `requestCancel`, `recoverLostRuns` y el barrido trabajan por id de ejecución, sin proyecto (correcto: el runner es global). `resolveMcpServers` y `resolveExternalApis` leen el secreto solo por id con `readSecretValue`; lo que impide el cruce es la comprobación al guardar la versión.
- `flows/service.ts` y `flows/engine.ts`: `createFlowRun` busca por id el agente de cara y su flujo y **no exige que el agente de cara sea del proyecto de la corrida** (las rutas del panel sí lo comprueban antes de llamarlo; Slack no). El motor avanza por id.
- `slack/handler.ts`, `slack/notifier.ts`, `slack/manager.ts`: sin cambios. El proyecto de una mención lo pone el canal y el agente no se compara con él (ver la M1, «Ojo hasta la M3»).
- `flows/feedback.ts` (`loadFeedbackRun`, `loadSecretValues`) y `skills/improvements.ts` (`buildView`): leen por id, siempre después de que la ruta encontró la corrida, la ejecución o la mejora en el proyecto.
- `GET /api/runners`: global, cualquier sesión. Solo muestra el runner y cuántas ejecuciones tiene, sin datos de ninguna.

### Pendientes

**M3**
- Validar en `createRun` y `createFlowRun` que el agente (y el agente de cara) es del proyecto, con un error claro, para que Slack no dependa de la clave foránea.
- Slack: el agente mencionado contra el proyecto del canal; decidir el desvío 6 (quién administra canales y usuarios de Slack).
- El mejorador y el analista se buscan en el proyecto de la ejecución: un proyecto que no los tenga responde 409 «Falta el agente … en este proyecto». En la base real **no existen en ninguno** (hace falta `SEED_PROJECT=<proyecto> pnpm db:seed` por cada proyecto que los quiera, o clonarlos en la M6).
- Un proyecto inactivo sigue siendo visible para sus miembros (se puede leer su historia); lanzar en él ya lo rechazaban `createRun` y `createFlowRun`.

**M5**
- Selector de proyecto y rutas `/p/:projectId/...`; quitar `apiPath`, `setCurrentProject` y `pickProject`.
- Ocultar a quien no es superadmin lo global (crear y editar proyectos y runners).
- Quitar el filtro y el selector de proyecto de Ejecuciones; pantalla de auditoría si se quiere.

**M6**
- Pantalla de miembros. Hoy un admin de proyecto no tiene cómo descubrir usuarios: `PUT …/members/:userId` pide el id y `GET /api/users` es de superadmin. Hace falta buscar por correo o que el alta la haga un superadmin.
- **Quién usa las rutas viejas y hoy queda roto contra el servidor nuevo**: las skills locales `.claude/skills/crear-flujo` (`scripts/cm-api.sh`, `scripts/validar-flujo.ts`, `referencia.md`, `SKILL.md`) y `.claude/skills/revisar-corrida` (`scripts/volcar-corrida.py`, `scripts/guardar-version.py`, `SKILL.md`), y `docs/guias/mejora-de-flujos.md`. Hay que darles el proyecto (`/api/p/<id>/…`) antes de volver a usarlas.
- `CLAUDE.md`, pasajes que quedan viejos: «todo `/api` exige sesión» y «solo `admin` cambia» en «Proyectos y skills» (ahora es el admin del proyecto, o el superadmin para proyectos); las rutas citadas sin prefijo (`POST /api/runs/:id/skill-improvements`, `POST /api/flow-runs/:id/feedback`, `POST /api/mcp/check`, `GET /api/flows/:id`, `POST /api/flows/preview`, `PATCH /api/agents/:id`, `POST /api/flow-runs`, `GET /api/runs/:id/stream`); «Pantallas y rol mínimo» de `PANEL_SECTIONS`; y que `saveSkill`, `saveFlow` e `insertAgentVersion` reciben el proyecto. También los documentos de fases ya cerradas que citan rutas viejas (historia: no se reescriben).
