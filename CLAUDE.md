# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Qué es code-mill

Una fábrica de software autónoma. Usuarios de Slack mencionan a un agente (`@agente-question`, `@agente-fabric`) y la fábrica ejecuta Claude Code o Codex dentro de un Docker Sandbox sobre el repo del proyecto. Se administra desde un panel web: agentes, skills, proyectos, runners y ejecuciones. Es multi-proyecto: cada proyecto (uno o varios repos de git) es un espacio aparte, con sus agentes, skills, flujos, secretos, ejecuciones, Slack, auditoría, miembros y suscripción de IA.

Todo el contexto está en `docs/`, y `docs/README.md` es la entrada: dice qué leer según la pregunta. El diseño completo está en `docs/arquitectura.md`. Léelo antes de tomar decisiones de estructura. Incluye la versión 0.1 (flujos que encadenan agentes), que se construye con las fases 12 a 24; el archivo de cada fase dice qué quedó hecho. Multi-proyecto se hizo en las fases M0 a M6, en `docs/fases/multi-proyecto/` (su README dice el estado real de cada una y lo que falta probar con el usuario). Varios repos por proyecto y la carpeta de referencia se hicieron en las fases R1 a R3, en `docs/fases/multi-repo/` (su README dice lo que falta probar con el usuario).

## Cómo se trabaja en este repo

El desarrollo va por fases pequeñas, documentadas en `docs/fases/`.

- Trabaja **una sola fase por sesión**. Antes de empezar, lee `docs/fases/README.md` para saber cuál sigue y luego el archivo de esa fase.
- Lee las "Notas de cierre" de la fase anterior: registran desvíos del plan que afectan a la siguiente. Los archivos de las fases 0 a 10 se eliminaron (están en el historial de git); lo que seguía vigente de sus notas está en `docs/arquitectura.md` y en este archivo.
- No adelantes trabajo de fases posteriores; cada archivo de fase tiene una sección "Fuera de alcance".
- Al terminar: comprueba el "Criterio de terminado", llena "Notas de cierre" y actualiza el estado en `docs/fases/README.md`.
- Si una fase obliga a cambiar la arquitectura, actualiza `docs/arquitectura.md` en el mismo cambio.

## Documentación

- **Antes** de un cambio o de responder una pregunta sobre el proyecto: lee `docs/README.md` y busca el requerimiento en el catálogo, `docs/requerimientos/README.md`; después, su documento.
- **Cada requerimiento tiene un documento.** Uno nuevo recibe primero su documento (en `docs/fases/` si va por fases; si no, en `docs/requerimientos/` con la plantilla del catálogo) y su fila en el catálogo.
- **Al final de cada cambio** se actualiza la documentación en el mismo cambio: el documento del requerimiento, su fila del catálogo y, si cambió la estructura o una regla, `docs/arquitectura.md` y este archivo. El hook `Stop` de `.claude/hooks/docs-al-dia.sh` no deja terminar con código cambiado y `docs/` intacto.
- Ningún documento lleva credenciales, ids de cuentas ni ids de recursos de red: se cita la variable y el valor va en un `.env` sin versionar. Los de AWS están en `.env.aws` (0600), que no se lee sin autorización de la persona (hook `proteger-env-aws.sh`).
- Carpetas: `docs/requerimientos/`, `docs/fases/`, `docs/guias/` (uso y host), `docs/revisiones/` (seguridad) y `docs/infra/` (AWS). Al mover un documento, corrige todo lo que lo cita.

## Arquitectura en corto

- **Plano de control** (Docker Compose, servicios `app` y `db`): API Fastify, listeners de Slack (Bolt, Socket Mode, uno por agente), planificador, panel React servido por `app`, Postgres.
- **Runner** (proceso en el host, fuera de Docker): reclama ejecuciones por HTTP saliente y maneja los sandboxes con el CLI `sbx`. Está fuera de Docker porque `sbx` crea microVM y no funciona dentro de un contenedor.
- **Sandbox** (uno por ejecución): clon del repo del proyecto, el motor (`claude` o `codex`) en modo headless y las skills del agente.

El plano de control es determinista; no hay un LLM escuchando Slack. Los LLM corren solo dentro de los sandboxes.

Agentes, skills y flujos son datos versionados en la base, no código, y pertenecen a un proyecto: agregar un agente es crear un registro desde el panel, en el proyecto elegido.

## Estructura prevista

```
apps/server/       API (global y por proyecto, /api/p/:projectId), listeners de Slack, motor de flujos
apps/web/          panel (pantallas de proyecto en /p/<proyecto>/… y globales)
apps/runner/       proceso del host: sandboxes, push, grabación, perfiles de IA y cuentas de git
packages/core/     tipos, esquemas Zod, estados de ejecución, reglas compartidas con el panel
packages/db/       esquema Drizzle, migraciones y carga de seeds
packages/sandbox/  interfaz SandboxDriver; driver sbx y driver falso para pruebas
packages/engines/  adaptadores claude y codex
seeds/             agentes y skills iniciales (entran al proyecto que se diga)
docs/              README (entrada), arquitectura, requerimientos/, fases/, guias/, revisiones/, infra/
```

## Tecnologías

TypeScript, Node 22, pnpm workspaces, Fastify, Postgres 17 con Drizzle, Zod, Bolt for JS, React con Vite y TanStack Query, Vitest. La cola es una tabla en Postgres con `FOR UPDATE SKIP LOCKED`; no se usa Redis.

TypeScript se queda en 6.0.x: `typescript-eslint` todavía no soporta la 7. `pnpm lint` usa `strictTypeChecked`. Prettier no toca los `.md`.

## Reglas que el código debe respetar

Las reglas 1 a 9 rigen hoy, desde la fase 12 también la 11 (push) y la 10 desde la fase 20 (branch base) y la 21 (branch de un agente). La 12 y los añadidos de la 0.1 a las anteriores están en la sección "Reglas" de `docs/arquitectura.md`; cada uno entra en vigor con la fase que lo implementa. Si una fase choca con una regla, no la relajes en silencio: dilo y propón cómo queda.

1. El plano de control nunca ejecuta en el host nada derivado de texto de Slack; ese texto viaja solo como dato al prompt dentro del sandbox.
2. El runner solo hace conexiones salientes y solo ejecuta lo que el plano de control le asigna.
3. Solo usuarios y canales permitidos lanzan ejecuciones; una ejecución activa por hilo de Slack y por agente; concurrencia global limitada.
4. Cada ejecución registra la versión exacta del agente y de las skills que usó.
5. Los secretos se guardan cifrados, nunca se devuelven completos por la API y no entran al sandbox. Las credenciales de los motores las inyecta el proxy de `sbx` desde el host. **(MCP por agente)** Excepción acotada: el valor de los secretos citados en los encabezados de un servidor MCP del agente (solo remoto y solo con Claude) sí llega al sandbox, en un archivo 0600 fuera del repo y de los artefactos; viaja únicamente al runner autenticado y nunca en un argumento, evento o registro. Un motor con permisos omitidos puede leerlo, así que se usan tokens de mínimo alcance y se bloquean herramientas por servidor. Ver `docs/fases/mcp-agentes.md`. **(APIs externas)** El secreto de una API externa no entra al sandbox: el runner lo registra en el proxy de `sbx` para ese sandbox y el motor solo ve un marcador. Ver `docs/fases/apis-externas.md`. **(Perfiles de IA)** La credencial de un motor puede ser la del perfil de IA del proyecto en vez del login global, y tampoco entra al sandbox: el plano de control y la base solo conocen el nombre del perfil (`projects.engine_profile`); el valor vive en el host del runner (`RUNNER_ENGINE_PROFILES`), que lo lee en cada ejecución y lo registra en el proxy de `sbx` solo para ese sandbox, por la entrada estándar. No va en un argumento, evento, registro, error ni artefacto, ni viaja al plano de control; se borra antes de informar el final y nunca se toca el login global. Ver `docs/guias/perfiles-ia.md`.
6. Toda ejecución tiene tiempo máximo; al terminar o fallar, su sandbox se elimina.
7. Los eventos de Slack se deduplican por `event_id` y se responde en el hilo de origen.
8. Toda acción administrativa del panel queda en el registro de auditoría.
9. Los motores corren con permisos omitidos (`--dangerously-skip-permissions` y equivalente en Codex) únicamente dentro del sandbox, nunca en el host.
10. En el host solo corre código del repo durante un paso Grabación y en un runner con cupo de grabación: del branch base, lo que la receta necesite. Del branch de un agente, solo el bundle de JavaScript generado en su sandbox (servido como archivos, nunca Metro); la prueba, como el script y los subflujos, sale siempre del branch base. Compilar su código nativo exige un "compilar" de un usuario permitido en Slack. Del plano de control solo llega el nombre de la prueba, que el runner valida.
11. Solo el runner hace push, solo al branch `code-mill/…` de la ejecución, sin forzar y pasando las dos barreras. Nunca al branch base ni a los prohibidos. Las credenciales de git viven solo en el host del runner.

## Comandos

Requisitos: Node 22, Docker y Corepack activo (`corepack enable`); la versión de pnpm la fija `packageManager`. Antes de nada, copia `.env.example` a `.env` y define `POSTGRES_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` y `SECRETS_MASTER_KEY`.

| Para | Comando |
|---|---|
| Instalar dependencias | `pnpm install` |
| Desarrollo con recarga | `pnpm db:up` y luego `pnpm dev` |
| Build de todo | `pnpm build` |
| Lint y formato (ESLint + Prettier) | `pnpm lint` |
| Corregir formato | `pnpm format` |
| Tipos | `pnpm typecheck` |
| Todas las pruebas (necesitan `pnpm db:up`) | `pnpm test` |
| Un archivo de pruebas | `pnpm test apps/server/src/app.test.ts` |
| Una prueba por nombre | `pnpm test -t "responde 503"` |
| Las pruebas de un paquete | `pnpm test --project db` (`server`, `web`, `core`, `db`, `sandbox`, `engines`, `runner`) |
| Prueba real con `sbx` y los dos motores (gasta tokens) | `pnpm test:sbx` |
| Arrancar un runner en el host | `pnpm runner` (lee `.env.runner`; ver `.env.example`) |
| Agregar a mano un video a la carpeta de evidencias | `pnpm evidencias:agregar --proyecto … --prueba … --commit … --video …` |
| Pruebas en modo observador | `pnpm test:watch` |
| Aplicar migraciones desde el host | `pnpm db:migrate` |
| Generar una migración tras cambiar el esquema | `pnpm db:generate --name <nombre>` |
| Cargar en un proyecto los datos iniciales que le falten | `pnpm db:seed --project <nombre>` (o `SEED_PROJECT=<nombre>`) |
| Levantar Docker (`app` y `db`) | `docker compose up -d --build` (o `pnpm docker:up`) |
| Bajar Docker | `docker compose down` (o `pnpm docker:down`); con `-v` borra también la base |
| Logs de `app` | `pnpm docker:logs` |
| Comprobar salud | `curl -f http://localhost:3100/health` |

Puertos, todos en `127.0.0.1` y configurables en `.env`: **3100** panel y API (`APP_PORT` en Docker, `PORT` en desarrollo), **5433** Postgres en el host (`DB_PORT`), **5173** Vite en desarrollo.

`pnpm dev` corre el servidor (`tsx watch`, puerto 3100) y Vite (puerto 5173, reenvía `/health` y `/api` al servidor); el panel se abre en `http://localhost:5173`. Usa el mismo puerto 3100 que el contenedor `app`, así que antes hay que detenerlo: `docker compose stop app`.

Las pruebas de `packages/db` y de `apps/server` corren contra el Postgres de Docker: cada archivo crea una base temporal, le aplica las migraciones y la borra. Usan `DATABASE_URL` del `.env` (o `TEST_DATABASE_URL`).

`app` sirve el panel compilado si existe `WEB_DIST`, con `index.html` como respuesta de respaldo para todo `GET` fuera de `/api` y `/health`.

`app` aplica las migraciones al arrancar y, si la base no tiene proyectos, skills ni agentes, carga `seeds/` (formato: `projects/<nombre>.json`, `skills/<nombre>/SKILL.md` más adjuntos, `agents/<nombre>/agent.json` y `ROLE.md`). Después, con o sin carga, le da a cada proyecto activo los agentes de sistema que le falten (`bootstrapProjects`). **Arrancar `app` (también con `pnpm dev`) escribe en la base**: migra y puede crear agentes; no lo hagas contra una base que no quieras cambiar. El esquema vive en `packages/db/src/schema/` y cada tabla tiene su esquema Zod en `packages/core/src/entities.ts`; `pnpm typecheck` falla si dejan de coincidir. Las migraciones ya aplicadas no se editan: se genera una nueva.

Al escribir SQL a mano: los identificadores son UUID v4 salvo `run_events` y `audit_log`, que usan un entero creciente; `updated_at` lo pone Drizzle en cada `update`, no hay triggers. Con subconsultas correlacionadas Drizzle deja las columnas sin calificar: usa SQL con alias, como en `apps/server/src/routes/skills.ts`.

Los paquetes internos (`@code-mill/core`, `@code-mill/db`) se consumen desde su código fuente en desarrollo, pruebas, lint y typecheck mediante la condición de exports `@code-mill/source`; no hace falta compilarlos antes. Solo los builds y Docker usan `dist/`. Un paquete nuevo debe copiar el `package.json` y los dos `tsconfig` de `packages/core`.

Al agregar un paquete del que dependa el servidor, inclúyelo en las etapas `manifests` y `runtime` del `Dockerfile`. Si una dependencia nueva trae script de instalación, pnpm falla hasta que se apruebe o deniegue en `allowBuilds` de `pnpm-workspace.yaml`.

## Autenticación, roles y auditoría

Variables (en `.env`, documentadas en `.env.example`): `ADMIN_EMAIL` y `ADMIN_PASSWORD` crean el primer administrador, que es superadmin, al arrancar **solo si no hay ningún usuario** (contraseña de 12 caracteres o más); `SESSION_TTL_HOURS` es la duración de la sesión (12 por defecto). Los usuarios inician sesión con su correo.

`/health` es público. Todo `/api` exige sesión salvo `POST /api/auth/login`.

**Proteger una ruta.** Toda ruta bajo `/api` declara su acceso; si no, el servidor no arranca:

```ts
app.post(`${PROJECT_API_PREFIX}/agents`, { config: { access: 'admin' } }, async (request) => {
  const actor = requireAuth(request).user;
  const projectId = requireProject(request).id; // nunca de los parámetros a mano
  const body = createAgentRequestSchema.parse(request.body); // un fallo sale como 400
  ...
});
```

**(Multi-proyecto, M2)** Hay dos clases de rutas. Las de datos de un proyecto cuelgan de `/api/p/:projectId/...` (`PROJECT_API_PREFIX`) y su `access` es el rol mínimo **dentro de ese proyecto**: `'lector'`, `'operador'` o `'admin'` (jerárquicos; un superadmin cuenta como `admin` en todos). Las globales (`/api/auth`, `/api/projects`, `/api/users`, `/api/runners`, `/api/settings`) declaran `'public'`, `'runner'`, `'lector'` (cualquier sesión) o `'superadmin'`; el servidor no arranca si una global declara `operador` o `admin`, y `access.test.ts` falla si aparece una global nueva que no esté en su lista `GLOBAL_ROUTES`. Quien no es miembro del proyecto recibe 404, no 403. El único punto de control es `installAccessControl` en `apps/server/src/auth/access-control.ts` (origen, sesión, CSRF, membresía y rol); no se comprueban roles dentro de los manejadores. La única excepción es una ruta que además lee **otro** proyecto nombrado en el cuerpo (el origen de un clonado): lo comprueba con `findProjectAccess`, la misma consulta del gancho, exportada de ese archivo; no escribas otra consulta de membresía. Los errores se lanzan con `HttpError` y salen como `{ error, code }`.

En una ruta de proyecto, toda consulta a una tabla con `project_id` se acota con `inProject` (`apps/server/src/projects/scope.ts`), también los ids que llegan en el cuerpo: uno de otro proyecto responde igual que uno que no existe. No hay rol global: `users.role` ya no existe (migración 0019); el rol está en `project_members`. Detalle, en `docs/fases/multi-proyecto/M2-acceso-api.md`.

**Usuarios, superadmin y miembros.** Una cuenta (`users`) no da acceso a nada por sí sola: `is_superadmin` la deja crear proyectos, usuarios y runners, cambiar los ajustes globales y entrar como `admin` a todos los proyectos sin ser miembro; todo lo demás es su rol en cada proyecto (`project_members`: `lector`, `operador`, `admin`). Las cuentas las administra un superadmin (`/api/users`, pantalla Usuarios: crear, marcar superadmin, desactivar; queda siempre al menos un superadmin activo) y nacen sin proyectos. Los miembros los administra el `admin` de cada proyecto (`routes/members.ts`, pantalla Miembros): `GET` y `POST /api/p/:projectId/members`, `PUT` y `DELETE …/members/:userId`. `POST` agrega por el **correo exacto de una cuenta que ya existe**, porque un admin de proyecto no ve `/api/users`: si no existe responde 404 y lo dice (una respuesta uniforme no evitaría nada: quien agrega ve luego la lista), no hay búsqueda y no crea cuentas. No se quita ni se le baja el rol al último `admin` de un proyecto (409 `last_admin`; un superadmin no cuenta como admin para esa regla). `GET /api/p/:projectId/audit` (`admin`) lista la auditoría del proyecto; el panel no la muestra.

**CSRF.** Toda petición que no sea `GET` necesita la cabecera `X-CSRF-Token`. En el panel la pone `apiRequest` (`apps/web/src/api.ts`); no uses `fetch` directo contra `/api`.

**Auditoría.** Toda ruta que cambie algo llama a `recordAudit` (`apps/server/src/audit.ts`) dentro de la misma transacción:

```ts
await db.transaction(async (tx) => {
  const [row] = await tx.insert(projects).values(body).returning();
  await recordAudit(tx, {
    actorUserId: actor.id,
    projectId: row.id, // obligatorio; `null` solo en acciones globales (usuarios, runners, ajustes)
    action: 'project.create', // entidad.verbo
    entityType: 'project',
    entityId: row.id,
    details: { name: row.name },
  });
});
```

Nunca pongas contraseñas, tokens ni identificadores de sesión en `details`; `recordAudit` además descarta las claves que lo parezcan. Las rutas del runner (`access: 'runner'`) son la excepción: no escriben auditoría, porque son acciones de una máquina y quedan en los eventos de la ejecución. Las respuestas de usuarios se arman con `publicUserColumns`, que no incluye `password_hash`.

**Panel.** Las pantallas están en `packages/core/src/access.ts`, en dos listas: `PROJECT_SECTIONS` (`/p/<proyecto>/<sección>`, con el rol mínimo **en el proyecto actual**: Secretos y Miembros son de `admin`) y `GLOBAL_SECTIONS` (`/<sección>`, solo superadmin: Proyectos, Usuarios, Runners y Ajustes globales). El contenido de cada una se registra en `PROJECT_PAGES` o `GLOBAL_PAGES` de `apps/web/src/App.tsx`. El panel solo oculta; la API es quien impide.

**Proyecto actual en el panel.** Es el de la dirección o, en una pantalla global, el último abierto (`apps/web/src/lib/project-routes.ts`, sin React y con sus pruebas: selector, redirecciones de las direcciones viejas y proyecto sin acceso). Una pantalla de proyecto saca todo de `useProjectScope()` (`apps/web/src/project.tsx`): `scope.api('/agents')` para la ruta de la API, `scope.to('/agentes')` para un enlace y `scope.key('agents')` para la clave de TanStack Query. No escribas `/api/p/…`, un enlace absoluto a una sección de proyecto ni una clave de un dato de proyecto sin pasar por ahí: una clave sin proyecto mezcla los datos de dos proyectos. `useCanAdminister` y `useCanOperate` son el rol en el proyecto actual; lo global se decide con `useIsSuperadmin`. Tras crear, renombrar o desactivar un proyecto, o cuando alguien cambia su propia membresía, se llama a `refreshSession`, porque el selector se llena con la sesión. «Traer de otro proyecto» (`pages/CloneFromProject.tsx`, pestaña de Ajustes del proyecto) es la única pantalla que lee dos proyectos: lo del origen lo pide con el `projectScope` del origen, para que sus claves de caché no se mezclen con las del actual; lo que hace el formulario está en `apps/web/src/lib/clone.ts`. En las pruebas, un componente suelto va dentro de `InTestProject` y las claves de la caché se arman con `testKey` (`apps/web/src/test-project.tsx`).

**Pruebas de API.** `createTestContext()` de `apps/server/src/testing.ts` levanta la aplicación sobre una base temporal y crea dos proyectos (`projectId`/`projectApi` y `otherProjectId`/`otherProjectApi`) y da `loginAs('admin' | 'operador' | 'lector' | 'superadmin', { projectId? })`: un rol es miembro solo de ese proyecto (el A si no se dice) y `superadmin` de ninguno. Su `request()` ya envía cookie y token CSRF. Un recurso nuevo con id en la ruta suma su caso a `isolation.test.ts`. Necesitan `pnpm db:up`, como las de `packages/db`.

Tres pruebas vigilan todas las rutas: `access.test.ts` las recorre sola y exige 401 sin sesión (y 404 en toda ruta de proyecto a quien no es miembro), `isolation.test.ts` llama cada ruta con id usando el id de otro proyecto y exige 403 a un lector en toda ruta que modifica, y `secrets.test.ts` captura cada respuesta para comprobar que ningún secreto sale completo. Al agregar rutas que devuelvan secretos o datos derivados, súmalas a la tercera.

Un `POST` con `content-type: application/json` y sin cuerpo da 400 en Fastify; `apiRequest` no pone esa cabecera si no hay cuerpo.

## Proyectos y skills

Dentro de un proyecto los tres roles consultan y solo su `admin` cambia skills, agentes, flujos, secretos, miembros y los canales y usuarios de Slack. Los datos del proyecto en sí (red, perfil de IA, autor), sus repos (URL, branch base, barreras del push, cuenta de git) y crearlo o desactivarlo son de superadmin, por las rutas globales `/api/projects` y `/api/projects/:id/repos`; en el panel se ven en «Ajustes del proyecto», de solo lectura para quien no lo es. Las reglas compartidas entre servidor y panel están en `packages/core`: esquemas de petición en `api.ts`, y nombre, frontmatter, rutas de adjuntos y límites de una skill en `skills.ts`.

Toda versión de skill nace en `saveSkill` (`createSkillSaver`, `apps/server/src/skills/save.ts`), que recibe el proyecto (`projectId`) y acepta la conexión o una transacción abierta; no insertes en `skill_versions` por otro camino. El zip de importación se lee en `apps/server/src/skills/archive.ts` y nunca se escribe a disco.

**Repos de un proyecto** (fases R1 a R3; decisiones y estado en `docs/fases/multi-repo/README.md`). Un proyecto tiene uno o más repos en `project_repos`: nombre único por proyecto (`PROJECT_REPO_NAME_PATTERN`, en `core/src/branches.ts`; es también su carpeta), uso (`work` o `reference`), URL, branch base, las tres listas del push y cuenta de git. `projects` ya no tiene esas columnas (migración 0020). Uno es el principal (`is_default`), siempre de trabajo y activo; la base lo exige con un índice único parcial y un `check`. Las rutas (`POST /api/projects/:id/repos`, `PATCH …/repos/:repoId`, en `routes/projects.ts`) son globales y de superadmin; un repo no se borra, se desactiva; el principal no se desactiva ni pasa a referencia (409: antes se elige otro con `isDefault: true`). `PATCH /api/projects/:id` ya no lleva datos del repo. En el panel, la pestaña «Repos» de Ajustes (`pages/ProjectRepos.tsx`; lo que hace el formulario, en `lib/repo-draft.ts`). En las pruebas del servidor, `ctx.defaultRepoId` y `ctx.setDefaultRepo`.

**Cada ejecución trabaja sobre un repo**, fijado al crearla en `runs.repo_id` (`resolveRunRepo`, en `runs/service.ts`): el que pide quien la crea (`NewRun.repoId`: el motor de flujos, por el `config.repo` del paso; relanzar, el de la original), si no el del agente (`agents.repo_id`, sin versionar: se asigna con `PATCH …/agents/:id` y `repoId`, como `flowId`), si no el principal. Siempre de trabajo, activo y del proyecto; la base lo ata con claves compuestas (`runs_project_repo_fk`, `agents_project_repo_fk`). Se vuelve a comprobar al reclamar (`assertRepoStillUsable`): si el repo se desactivó o pasó a referencia mientras esperaba, la ejecución se cierra con el motivo y no se sube nada. Lo que no se rompe:

- Los datos de repo del trabajo del runner (`job.project.repoUrl`, `defaultBranch`, las listas, `gitAccount`, más `repoName`) salen del repo **de la ejecución** (`loadProjectRepo(tx, run.projectId, run.repoId)`), nunca del principal. Cambiar después el principal o el repo del agente no mueve una ejecución que ya existe. `RepoMirror` no sabe de repos: su espejo se elige por URL y cuenta, así que las dos barreras del push no cambiaron.
- El branch de una corrida (`code-mill/<id>`) es un solo nombre y existe en cada repo donde algún paso subió trabajo. En qué repos quedó lo dice `pushedRepos` (`flows/service.ts`): sale del repo de cada ejecución con un evento `push` de estado `pushed`, nunca de lo que diga el runner. La Entrega de branch los nombra solo si son más de uno (`buildFlowDeliveryText`).
- En el motor, quien decide el repo de un paso es `stepRepoId`: un paso Agente, su `config.repo`; una Revisión, el de la ejecución de su autor; una Grabación del branch sin `repo`, el del paso que dejó el bundle (`branchBundle`). Un paso no elige repo por otro camino.
- El validador (`core/src/flows.ts`) recibe los repos del proyecto y el repo de cada agente (`checkFlowDefinition` los pasa siempre; el panel, cuando ya cargaron): `unknown_repo` si el repo no existe, está inactivo o es de referencia. Renombrar un repo deja inválido el flujo que lo cita, como pasa con un agente.
- El clonado entre proyectos no copia repos: el de un agente se reubica por nombre si el destino tiene uno de trabajo y activo con ese nombre (si no, nace sobre el principal y va en `pending`); un flujo que cita un repo que falta en el destino falla al guardarse y lo dice.

**Carpeta de referencia** (R3; `docs/arquitectura.md`, «Carpeta de referencia»). Toda ejecución de agente de un proyecto con más de un repo recibe, de solo lectura en `/home/agent/referencia` (`SANDBOX_REFERENCE_DIR`), una copia del branch base de los demás repos activos del proyecto, de trabajo o de referencia. El trabajo lleva `referenceRepos` (`referenceReposFor`, en `projects/repos.ts`: nombre, URL, branch y nombre de la cuenta; nunca una ruta ni una credencial) y el prompt las lista (`buildRunPrompt`, `reference`, en sus tres usos; las vistas previas usan `previewReferenceRepos`). En el runner: `RUNNER_REFERENCE_DIR/<proyecto>/<repo>`, validado otra vez en `apps/runner/src/reference.ts`; los `git` los hace solo `RepoMirror.syncReference` (sin hooks, origen = la URL del repo, copia nueva en `<raíz>/.tmp` y `rename`; si ya está en el commit del remoto no toca nada). La copia trae solo el branch base (`--no-local --single-branch`: no los objetos de otros branches que haya en el espejo) y la sincronización se corta al cancelar. Un repo que no se puede traer es un aviso, nunca un fallo de la ejecución. No montes la raíz ni nada escribible.

Los valores de un proyecto y de sus repos (nombre y URL del repo, branches, rutas protegidas, prefijos de commit, hosts, autor de los commits) acaban como argumentos de `git` y `sbx` en el runner: si relajas su validación en `core`, revisa que sigan sin poder leerse como opciones.

En el panel, cada sección define sus subrutas con `<Routes>` dentro de su página (`apps/web/src/pages/`).

## Multi-proyecto: esquema, clonado y semillas

Plan, decisiones y estado en `docs/fases/multi-proyecto/README.md`; lo que falta probar con el usuario, en `M6-miembros-cierre.md`.

**Esquema.** `agents`, `skills`, `flows` y `secrets` llevan `project_id NOT NULL` y su nombre es único **por proyecto**: el mismo nombre puede existir en dos. `runs` y `flow_runs` ya tenían proyecto; `audit_log.project_id` es nulo solo en lo global. `project_members` guarda el rol y `users.is_superadmin` lo global; `projects.engine_profile` y `project_repos.git_account` son nombres de perfiles del runner. La base impide los cruces con claves compuestas (`runs` con su agente, `flow_runs` y `agents.flow_id` con su flujo) y con triggers que solo viven en el SQL de la migración 0018 (secretos de Slack y skills de un agente, del mismo proyecto; y `*_project_immutable`: el proyecto de un agente, skill, flujo o secreto no se cambia). Lo que la base no ve (los secretos y la skill citados en el `jsonb` de una versión, el agente de cara de una corrida) lo comprueban `insertAgentVersion` y `createFlowRun`. Las búsquedas por nombre (agentes de sistema, agentes de un flujo) van siempre acotadas al proyecto.

**Pasar algo a otro proyecto es clonarlo.** `POST /api/p/:projectId/clone` (`routes/clone.ts`, `projects/clone.ts`, esquemas en `core/src/clone.ts`), en el proyecto destino y de su `admin`; del origen, que va en el cuerpo, basta ser miembro (un origen ajeno, inexistente o mal formado da el mismo 404). Lo que no se rompe al tocarlo:

- Todo nace por `saveSkill`, `createAgent` / `addAgentVersion` y `saveFlow`, dentro de una transacción con el proyecto destino bloqueado y un punto de guardado por elemento; el clonado no inserta versiones. La auditoría queda en el destino (`details.source = 'clone'`, más una entrada `project.clone`).
- Copia solo la versión vigente, en orden skills, agentes, flujos, y reubica por nombre las skills de un agente, la skill de una API externa y los agentes de un flujo. Si algo falta en el destino, ese elemento falla y lo dice: no se copia nada que no se eligió.
- Un nombre que ya existe no se toca (`conflict`); solo con `ifExists: 'new-version'` recibe una versión más (`unchanged` si ya era igual: los tres caminos lanzan `NoChangesError`).
- **Nunca copia un secreto ni su referencia**: tokens de Slack fuera, encabezados MCP fuera (el servidor `atlassian`, que no se guarda sin uno, se omite), APIs externas omitidas. Solo se conserva la referencia que el agente **del destino** ya tenía para lo mismo (servidor con ese nombre, esa URL y ese encabezado; API con ese nombre, ese host y ese encabezado): si el origen apunta a otro sitio se quita, para que un secreto del destino no cambie de destinatario por un clonado. Lo que falta va en `pending`, sin nombres ni valores de secretos. Un campo versionado nuevo que cite un secreto tiene que pasar por ahí.
- No hay nada compartido entre proyectos: cada uno tiene su copia, también de las skills de los agentes de sistema.

**Semillas.** `bootstrapProject` (agentes de sistema, al crear, reactivar o arrancar) y `pnpm db:seed --project <nombre>` (todo `seeds/`, lo que falte) reciben el proyecto. Los agentes con MCP o APIs no están en `seeds/` porque citan secretos por id; entre proyectos se llevan clonándolos y configurando sus secretos en el destino.

## Mejora de skills con IA

Una ejecución terminada se puede usar para mejorar una skill que usó: `POST /api/p/:projectId/runs/:id/skill-improvements` (`operador`) lanza una ejecución normal del agente `mejorador-de-skills` **de ese proyecto** (`SKILL_IMPROVER_AGENT_NAME`; es un agente de sistema: cada proyecto recibe el suyo por `bootstrapProject`, y si falta o está inactivo la ruta responde 409). Su pedido lo arma `buildSkillImprovementInstruction` (`core`, con topes y las marcas de los datos neutralizadas, dentro de los 20.000 caracteres de una instrucción) y lo único que deja es `SKILL.md` como artefacto. La IA nunca escribe una versión: `apps/server/src/skills/improvements.ts` lee y valida la propuesta, y solo un `admin` del proyecto la aplica (`POST /api/p/:projectId/skill-improvements/:id/apply`), por `saveSkill` (`skills/save.ts`, que ahora vive fuera de las rutas y acepta `onSaved` dentro de su transacción). Aplicar exige `expectedCurrentVersion`; no toques `skill_versions` por otro camino. Detalle en `docs/fases/mejora-skills.md`.

## Informe de una corrida

En el detalle de una corrida terminada, una persona dice qué esperaba y qué se entregó: `POST /api/p/:projectId/flow-runs/:id/feedback` (`operador`, `apps/server/src/flows/feedback.ts`) lanza una ejecución normal y de solo lectura del agente `analista-de-corridas` **de ese proyecto** (`FLOW_ANALYST_AGENT_NAME`; agente de sistema, como el mejorador: 409 si falta o está inactivo). Todo lo compartido está en `packages/core/src/flow-feedback.ts`. El informe solo sugiere: nada crea una versión desde aquí.

- La corrida no cabe en el pedido: el servidor arma seis archivos (`buildFlowFeedbackMaterial`), los guarda como artefactos de la propia ejecución de análisis con el prefijo `material-` y deja en `flow_run_feedback.input_files` lo único que el runner puede pedir: esos seis y hasta 14 artefactos de los pasos. Son 20, el tope de `writeInputFiles`: si agregas un archivo al material, quita uno de los otros.
- El material no lleva valores de secretos: una línea recortada por evento, nunca el evento crudo; de cada agente, solo nombres; y `redactSecrets` quita los valores que citan los MCP y las APIs de las versiones resueltas (un uso de `readSecretValue` dentro del servidor). Un dato nuevo de un agente o de un evento pasa por ahí, y el pedido también (`secretValues`). Qué leyó cada paso sale de todos sus usos de herramienta (`toolUses`), no de la cola de eventos: los insumos se leen al empezar.
- El branch de la corrida se le pasa (`workBranch`, lectura) solo si algún paso dejó un evento `push` con `pushed`: un branch que no existe en el remoto se clona en silencio como el base.
- El informe es el artefacto `informe.json`, validado con `flowFeedbackReportSchema` cada vez que se lee; el panel (`FlowRunFeedback.tsx`) lo pinta campo por campo como texto, nunca como HTML ni Markdown. La tabla no tiene estado: se deduce de la ejecución y de su artefacto.
- La skill `analizar-corrida` copia el procedimiento de `docs/guias/mejora-de-flujos.md` y describe la forma del informe: si cambias el esquema o el procedimiento, cambia la skill y su `informe-ejemplo.json` (que `seed.test.ts` compara con `exampleFlowFeedbackReport`).

Detalle y lo que falta probar, en `docs/fases/informe-de-corrida.md`.

## Guía de pruebas de una corrida

En el detalle de una corrida terminada, «Qué probar» (`FlowRunTestGuide.tsx`): `POST /api/p/:projectId/flow-runs/:id/test-guide` (`operador`, `apps/server/src/flows/test-guide.ts`) lanza una ejecución normal y de solo lectura del agente `guia-de-pruebas` **de ese proyecto** (`FLOW_TEST_GUIDE_AGENT_NAME`; agente de sistema como el mejorador y el analista: lo crea `bootstrapProject`, 409 si falta o está inactivo). Lo compartido está en `packages/core/src/flow-test-guide.ts`. La guía solo sugiere pruebas: nada se ejecuta desde ella.

- El material es el del analista recortado a `INDICE.md` y `ENTRADAS-Y-SALIDAS.md` (`buildTestGuideMaterial`), ya sin valores de secretos (`redactSecrets`, `loadSecretValues`); se guarda como artefactos `material-*` de la propia ejecución y la lista que el runner puede pedir queda en `flow_run_test_guides.input_files`. `loadRunInputFiles` es el único sitio que decide los archivos de entrada de una ejecución: no sirvas un artefacto por otro camino. El branch (`workBranch`) se le pasa solo si algún paso dejó un `push` en `pushed`.
- La guía es el artefacto `guia.json`, validado con `testGuideSchema` cada vez que se lee; el panel la pinta campo por campo como texto, nunca como HTML ni Markdown. La tabla no guarda la guía, solo las marcas (`results`, por id de paso): `PUT …/test-guide/:guideId/steps/:stepId` (`operador`) marca un paso con la guía bloqueada, audita sin la nota y exige nota si falló. Una guía nueva empieza sin marcas.
- El feedback sale de las marcas (`buildFeedbackFromTestResults`) y entra por el `POST …/feedback` del analista, que no cambió. Si cambias el esquema de la guía, cambia la skill `guiar-pruebas` y su `guia-ejemplo.json` (que `seed.test.ts` compara con `exampleTestGuide`).
- Cada paso lleva `fase` (`feliz` o `alterno`, por defecto `feliz`) y la guía `preparacion` (`local` y `nube`): campos con valor por defecto, porque los `guia.json` viejos se releen con el mismo esquema. El MD para la IA local sale de `buildTestGuideMarkdown` (`core`, en el panel; sin servidor ni LLM): en `nube` manda desplegar el branch completo antes de probar y los rechazos solo entran si se piden. Lo que cambie en el esquema se refleja en la skill, su ejemplo y esa función. Ver `docs/fases/guia-de-pruebas/G4-md-ia-local.md`.
- Un agente de sistema nuevo se suma en `SYSTEM_AGENT_NAMES` y en lo que cuentan `bootstrap.test.ts`, `seed.test.ts` e `isolation.test.ts`.

También en la lista de ejecuciones de flujo (`GET …/flow-runs`): `q` busca por pedido, branch (con o sin `code-mill/`), prefijo del id y título del caso, `latestPerCase=true` deja la última de cada pedido; el panel lo guarda en la dirección (`lib/flow-run-search.ts`). Detalle en `docs/fases/guia-de-pruebas/`.

## Agentes y secretos

`SECRETS_MASTER_KEY` (32 bytes en base64 o hexadecimal) cifra los secretos con AES-256-GCM; es obligatoria, y `app` no arranca si no descifra los secretos que ya existen. El cifrado está en `apps/server/src/secrets/crypto.ts`. Las respuestas de secretos se arman con `publicSecretColumns` (sin `encrypted_value`); para usar un valor dentro del servidor está `readSecretValue`, que ninguna ruta debe devolver y que recibe el proyecto: un secreto de otro proyecto es uno que no existe (`null`).

**Alcance de proyecto en los servicios (multi-proyecto, M3; detalle en `docs/fases/multi-proyecto/M3-servicios-slack.md`).** `createRun`, `createRecordingRun` y `createFlowRun` exigen que el agente (también el de cara), las versiones ya resueltas y el paso del flujo sean del proyecto de la ejecución, siempre con un `HttpError`; al reclamar, un cruce cierra la ejecución con el motivo (`ProjectScopeError`) en vez de lanzar, porque la cola es de todos los proyectos. Un proyecto recibe sus agentes de sistema (`mejorador-de-skills`, `analista-de-corridas`) y sus skills solo por `bootstrapProject` (`apps/server/src/projects/bootstrap.ts`): lo corre crear un proyecto, reactivarlo y, para los que ya existían, el arranque (`bootstrapProjects`, solo los activos); es idempotente y nunca pisa ni versiona lo que existe. Se buscan por nombre: uno renombrado deja de encontrarse (y el siguiente arranque crea otro), y uno desactivado no se recrea. Un agente nace solo en `createAgent` (`agents/service.ts`). Los canales y usuarios de Slack de un proyecto los cambia su `admin`, en `/api/p/:projectId/slack-channels` y `slack-users` (`routes/project-slack.ts`). Un agente mencionado en un canal de otro proyecto no lanza nada: queda en el log y, solo ante `app_mention`, se responde con el texto fijo `buildAgentOfAnotherProjectText`.

De un agente se versiona motor, modelo, prompt de rol, límites, herramientas del motor bloqueadas (`disallowedTools`) y skills; un agente nace en `createAgent` y toda versión posterior en `addAgentVersion` (los dos en `apps/server/src/agents/service.ts`, por `insertAgentVersion`, que recibe el proyecto y comprueba ahí skills y secretos). Un campo versionado nuevo va también en `sameAgentVersion` (o guardar solo ese cambio daría 409), en la ruta de restaurar, en la vista previa y en el clonado (`projects/clone.ts`). El prompt que recibe el motor lo arma `buildRunPrompt` (`packages/core/src/prompt.ts`) y las skills a copiar las resuelve `resolveAgentSkills` (`apps/server/src/agents/service.ts`): la vista previa y las ejecuciones deben usar las dos, para que lo que se ve sea lo que se ejecuta.

## Agentes padre y proyectos con agentes propios

Un proyecto puede traer agentes, skills y hooks de Claude Code; llegan al sandbox con el clon y no se registran en code-mill. El agente del panel que los hace trabajar es un "padre". Qué se puede invocar, cómo escribir un padre y lo medido están en `docs/guias/proyectos-con-agentes.md`; los ejemplos, en `seeds/agents/padre-*`.

`buildRunPrompt` pone el prompt de rol al comienzo y el pedido al final, y eso no debe cambiar: una skill del proyecto se lanza con la barra solo si `/skill` es lo primero del prompt, así que la lanza quien escribió el prompt de rol y nunca quien escribió el pedido.

Los datos de `seeds/` entran a la base sin pasar por la API: `packages/db/src/seed.test.ts` les exige las mismas reglas que la API (nombre y frontmatter de cada skill, rutas de adjuntos, límites del agente). Al agregar un seed, actualiza ahí la lista de lo que se crea.

## Runner y cola

El protocolo entre runner y plano de control está en `packages/core/src/runner-protocol.ts` y sus rutas en `apps/server/src/routes/runner-protocol.ts`, con `config: { access: 'runner' }`: se entra con el token del runner (`Authorization: Bearer`), no con sesión. En ellas se usa `requireRunner(request)`, no `requireAuth`.

Los runners son globales: la cola es una sola y un runner toma ejecuciones de cualquier proyecto (filtradas por los perfiles de IA que declara). Por eso lo que corre sin una ruta delante trabaja por id de ejecución y vuelve a comprobar el proyecto donde hace falta (ver «Alcance de proyecto en los servicios»).

Todo cambio de estado de una ejecución pasa por `apps/server/src/runs/service.ts` (`createRun`, `claimRun`, `finishRun`, `requestCancel`, `recoverLostRuns`…), que valida la transición y deja el evento `status`. No actualices `runs.status` por otro camino. Quien cree ejecuciones desde otro origen (Slack) debe llamar a `createRun`.

El runner (`apps/runner`) solo conoce al plano de control por la interfaz `ControlPlane` y a los sandboxes por `SandboxDriver` (`packages/sandbox`); sus pruebas usan un plano de control en memoria y `FakeSandboxDriver`. Regla que no se rompe: el sandbox se elimina siempre, y antes de informar el final. Los comandos van al driver como lista de argumentos, nunca como línea de shell. Un artefacto se sube con `uploadArtifactWithRetry` (`job.ts`), no con `controlPlane.uploadArtifact` a secas: reintenta si el plano de control no responde, y cuenta con que el servidor acepta dos veces el mismo archivo (para el runner todo 409 es "la ejecución ya no es mía").

Para probar a mano: crea un runner en la pantalla Runners, pon su token en `.env.runner` y corre `pnpm runner`. Con `RUNNER_DRIVER=fake` no hace falta `sbx`: el motor simulado escribe con el formato real de cada motor y, con `RUNNER_FAKE_ARTIFACTS=1`, deja además una imagen y un documento como artefactos, para recorrer un flujo que pasa y entrega archivos. Un runner muerto con `kill -9` tarda unos 45 s en darse por perdido.

## Sandbox y motores

`SbxDriver` (`packages/sandbox/src/sbx.ts`) es el único lugar que invoca `sbx`, y `RepoMirror` (`apps/runner/src/repo-mirror.ts`) el único que invoca `git` y el único que hace push. Los dos usan `spawnProcess`: sin shell y con argumentos en lista. Si agregas un argumento que venga de un proyecto, un agente o una ejecución, valídalo ahí mismo y ponlo después de `--` cuando el programa lo admita.

Cada motor tiene un adaptador en `packages/engines` (comando headless, carpeta de skills y conversión de su salida a los eventos comunes). Sus pruebas reproducen salidas reales grabadas en `src/fixtures/`; si un motor cambia de formato, graba una salida nueva en vez de editar la existente. Un evento `error` suelto de Codex ("Reconnecting…") no es un fallo: solo lo son `turn.failed` o un código de salida distinto de cero. El modelo `default` significa "no pasar `--model`".

Las herramientas bloqueadas de la versión del agente van a Claude como un solo argumento, `--disallowedTools=<a,b>` (la opción admite varios valores y sin `=` se comería el siguiente); Codex no tiene un equivalente por nombre y su adaptador las ignora. El runner fija el autor de los commits del proyecto con `git config --global` en el sandbox antes de arrancar el motor.

Los motores arrancan sin servidores MCP salvo los que declara el agente (`--strict-mcp-config` en Claude, `mcp_servers.mcp-gateway.enabled=false` en Codex). No quites esas opciones: sin ellas el login de Claude del host mete en el sandbox los conectores de esa cuenta (correo, documentos), y el motor los usaría con permisos omitidos. El primer evento de una ejecución de Claude lleva `mcpServers`, y `pnpm test:sbx` exige que venga vacío para un agente sin MCP.

**MCP por agente** (`docs/fases/mcp-agentes.md`). Solo servidores remotos `http`/`sse` y solo Claude: `agent_versions.mcp_servers` guarda referencias a secretos (`mcpServersSchema`, `core/src/mcp.ts`), nunca valores. Un campo así va, como `disallowedTools`, en `insertAgentVersion`, `fingerprint`/`sameAgentVersion` (se normaliza con el esquema porque Postgres reordena las claves de un `jsonb`), restaurar, vista previa y el diff del panel. El valor del secreto lo resuelve `resolveMcpServers` al reclamar y solo viaja al runner, que lo escribe en un archivo 0600 y lo pasa con `--mcp-config=<ruta>`; no lo pongas en un argumento, evento, log ni artefacto. `createRun` exige el host de cada servidor en la lista de red del proyecto. `--strict-mcp-config` se queda siempre. `sbx cp` conserva el dueño del host: tras copiar el archivo, el runner lo entrega al usuario `agent` (`giveToAgent`); no quites ese paso. Tema cerrado: cómo funciona, cómo configurar Jira y qué no se probó, en las Notas de cierre de ese archivo.

**Tipo de servidor MCP** (`kind`: `generic` por defecto o `atlassian`, versionado como el resto). Con `atlassian`, `mcpServerSchema` exige al guardar el host `mcp.atlassian.com`, un encabezado `Authorization` con secreto y el prefijo `Basic ` (token personal, base64 de correo:token) o `Bearer ` (clave de cuenta de servicio); con `generic` no valida nada extra. `POST /api/p/:projectId/mcp/check` (`admin`, `routes/mcp-check.ts`, `mcp/check.ts`) prueba la conexión con `initialize`, `tools/list` y una lectura (`getAccessibleAtlassianResources`, porque un token sin alcances lista herramientas y no puede usarlas; estado `cannot_read`) y devuelve el estado y los nombres de herramientas; es un uso del valor del secreto **dentro del servidor** (como Slack, vía `readSecretValue`), solo hacia `mcp.atlassian.com`, sin redirecciones y sin devolver nunca el valor, el encabezado ni el cuerpo de Atlassian. El runner no recibe `kind`. Un campo versionado nuevo de un servidor se normaliza al leer la versión (`mcpServersSchema.parse`, en `agents/service.ts`) porque las filas viejas no lo traen.

**APIs externas y parámetros** (`docs/fases/apis-externas.md`). `agent_versions.external_apis` (`externalApisSchema`, `core/src/external-apis.ts`: host exacto, encabezado, secreto por id, variable y `skillId`) y `agent_versions.parameters`. Son campos versionados como `mcpServers`: van en `insertAgentVersion` (que exige que la skill de cada API esté asignada en la misma versión), `fingerprint`, restaurar, vista previa, auditoría (solo nombres), `versionSecretUsage` y el diff del panel. Con Claude y Codex. El valor lo resuelve `resolveExternalApis` al reclamar y **no entra al sandbox**: `runJob` genera un marcador por API, lo registra con `SandboxDriver.setSecret` (el valor por la entrada estándar de `sbx secret set-custom --sandbox`, nunca en un argumento) y lo pasa al motor en `ExecOptions.env`. La salida de `sbx secret` trae parte del valor: no la copies a un error, evento ni registro (por eso esos comandos no usan `SbxError`). `removeSandbox` llama a `clearSecrets` después de `remove` y antes de informar el final; no quites ese paso, porque `sbx rm` no borra el secreto de un sandbox que no llegó a existir. `createRun` exige el host en la lista de red del proyecto. Los parámetros van al prompt por `buildRunPrompt` (`parameters`, después del rol), en sus tres usos: ejecución, vista previa del agente y vista previa de un paso. En el panel, las pestañas Configuración, MCP y APIs editan un solo borrador (`VersionEditor`); lo que hace el formulario de APIs y parámetros está en `apps/web/src/lib/api-draft.ts`.

**Perfiles de IA por proyecto** (multi-proyecto M4; `docs/guias/perfiles-ia.md` y `docs/fases/multi-proyecto/M4-perfiles-ia.md`). `projects.engine_profile` es solo el nombre de un perfil del runner (`engineProfileSchema`, misma regla que `git_account`); la credencial vive en el archivo de `RUNNER_ENGINE_PROFILES` del host (`apps/runner/src/engine-profiles.ts`: fuente `file` 0600 o `command` sin shell, leída en cada ejecución, nunca al arrancar). `runJob` resuelve el perfil **antes** de crear el sandbox (si falta, no trae fuente para el motor o la fuente no se lee, falla sin sandbox nombrando el perfil) y, con el sandbox creado, registra la credencial del servicio del motor (`ENGINE_CREDENTIAL_SERVICES`: Claude `anthropic`, Codex `openai`) con `SandboxDriver.setEngineCredential`: `sbx secret set <servicio> --sandbox <nombre>` y el valor por la entrada estándar. Siempre con `--sandbox`: sin él se pisaría el login global. Un perfil sin fuente para ese motor hace fallar la ejecución antes de crear el sandbox (no cae al login global; solo un proyecto sin perfil lo usa). `removeSandbox` llama a `clearSecrets` si el proyecto tiene perfil, haya o no llegado a existir el sandbox; `clearSecrets` borra los secretos de servicio con `--force` (sin él `sbx` imprime un prefijo del valor) y nunca los de alcance `global`. Ni el valor ni la salida de la fuente o de `sbx secret` van a un error, evento o registro. El runner declara los nombres de sus perfiles en cada reclamo (`engineProfiles`) y `claimRun` filtra por ellos en el `WHERE`: una ejecución que ningún runner puede tomar no frena a las de detrás y queda en cola con un evento `status` que lo dice (`noteRunsWaitingForProfile`, una vez por estancia en la cola). Un 401 del motor con credencial de perfil sale como `engineAuthFailureMessage`, que nombra el perfil y no repite el texto del motor.

**Uso de las cuentas de IA** (pasivo; `docs/guias/perfiles-ia.md`). Los adaptadores convierten el `rate_limit_event` de Claude (y un rechazo por límite de Codex) en un evento `rate_limit`; `recordRateLimits` (`apps/server/src/engine-usage.ts`, llamado desde `appendRunnerEvents`) guarda lo último visto en `engine_usage` (cuenta = `projects.engine_profile`, vacío = login global; motor = el de la versión del agente, nunca lo que diga el runner). No se consulta ninguna cuenta ni se lee ninguna credencial: no añadas un sondeo activo sin revisar la regla 5. La pantalla `cuentas-ia` es global y su letrero de origen no se puede quitar. Un evento `rate_limit` mal formado se ignora sin romper la recepción de eventos.

Lo único del host que se monta en un sandbox son dos carpetas del proyecto, las dos de solo lectura. La de evidencias (`RUNNER_EVIDENCE_DIR/<proyecto>`) en `/home/agent/evidencias` (`SANDBOX_EVIDENCE_DIR`), solo si el paso Agente tiene `config.evidence`: el trabajo lleva un booleano, nunca una ruta. Y la de referencia (`RUNNER_REFERENCE_DIR/<proyecto>`) en `/home/agent/referencia`, en toda ejecución de un proyecto con más de un repo. Las dos van en `SandboxSpec.readOnlyMounts`, que `SbxDriver` pasa como `HOST:DESTINO:ro`; nunca montes la raíz ni algo escribible.

La imagen del sandbox no trae Node ni Java. Lo que un agente necesite instalar lo instala cada ejecución, desde una skill (`seeds/skills/preparar-node`, `seeds/skills/preparar-java`) y con los hosts que el proyecto tenga en su lista de red.

`pnpm test:sbx` no corre con `pnpm test`: crea sandboxes y usa las credenciales de los motores del host. Después de tocar el driver, los adaptadores o `job.ts`, córrela y comprueba con `sbx ls` que no quede ningún sandbox `cm-`. El runner compilado (`apps/runner/dist`) no se actualiza solo: `pnpm build` antes de probarlo con `node`.

## Branches y push

Las reglas de nombres y listas están en `packages/core/src/branches.ts`. Una ejecución escribe solo si `runs.repo_access` es `write`; su branch (`runs.work_branch`, siempre `code-mill/<id>`) se fija en `createRun`.

El push tiene dos barreras que no comparten código, y un cambio en una se repite en la otra:

- **Barrera 1**, `RepoMirror.deliver`: trae el branch del sandbox a `refs/cm-incoming/<ejecución>`, lo revisa y lo sube por su hash. Nunca agregues `--force`, un `+` en el refspec ni un push sin refspec.
- **Barrera 2**, `apps/runner/hooks/pre-push` (`sh`): se fija con `-c core.hooksPath=` y recibe las listas del proyecto como `-c codemill.*=`. Debe seguir siendo ejecutable: sin él, el runner no hace push.

"Commits nuevos" son los que no están en `refs/remotes/origin/*`; no uses `--remotes` a secas, porque `sbx` deja en el espejo referencias del sandbox. Las pruebas de `apps/runner/src/repo-mirror.test.ts` usan `git` real: cada rechazo de la barrera 1 se prueba con un hook que lo deja pasar todo, y cada uno de la barrera 2 con `git push` directo.

Cuenta de git por repo (`project_repos.git_account`; el trabajo del runner la sigue llevando en `job.project.gitAccount`): es solo el nombre de un perfil del runner, nunca una credencial. La llave vive en el archivo de `RUNNER_GIT_ACCOUNTS` del host (`apps/runner/src/git-accounts.ts`) y `RepoMirror.gitEnvFor` la convierte en `GIT_SSH_COMMAND` solo para `clone`, `fetch` de `origin` y `push`; un perfil que falte o una URL https fallan antes de tocar el espejo. Una cuenta solo vale con URL ssh (`gitAccountProblem`, en `core`; el PATCH del repo la comprueba con la fila completa). Con cuenta, el espejo va en otra carpeta (`dirFor`); sin cuenta, la de siempre.

`runJob` llama a `deliver` con el sandbox todavía vivo. Un `git push` que ya empezó no se corta al cancelar; todo lo anterior sí.

## Flujos

Un flujo es un dato versionado, como un agente o una skill. Se lanza con un agente que lo tiene asignado: desde el panel o la API (`POST /api/p/:projectId/flow-runs`) o mencionándolo en Slack. Las rutas de flujos que se citan abajo cuelgan todas de `/api/p/:projectId`. El motor ejecuta los seis tipos de paso: Agente, Condición, Pregunta, Revisión, Grabación (del branch base o del branch del requerimiento) y Entrega (de texto, de branch y de archivos).

La forma de la definición y `validateFlowDefinition` están en `packages/core/src/flows.ts`, y los usan igual el servidor y el panel: una regla nueva de validación va ahí, con su código en `FLOW_PROBLEM_CODES` y su prueba en `flows.test.ts`, no en una ruta ni en un componente. El validador devuelve todos los problemas, cada uno con el paso y el campo.

Toda versión nace en `saveFlow` (`apps/server/src/flows/definitions.ts`), que recibe el proyecto y valida contra los agentes de ese proyecto; no insertes en `flow_versions` por otro camino. La definición se guarda ya leída por el esquema, con sus valores por defecto. Al agregar un campo a un paso, dale valor por defecto u hazlo opcional: las versiones guardadas no se reescriben.

Los pasos citan a los agentes por nombre, y solo valen los del proyecto del flujo (el homónimo de otro proyecto no cuenta). Renombrar o desactivar un agente puede dejar inválido un flujo ya guardado; `GET …/flows/:id` lo dice en `problems`.

Un flujo no se borra, se desactiva. Asignarlo a un agente es `PATCH …/agents/:id` con `flowId` (un flujo del mismo proyecto).

Importar un archivo es cosa del panel: lo lee con `parseFlowFile`, lo pone en el editor y se guarda por las rutas de siempre. No hay ruta de importación.

El diseñador del panel (`apps/web/src/pages/FlowForm.tsx`) edita un borrador con la forma de entrada del esquema (`z.input`), que puede estar a medio llenar; lo que hacen sus botones (agregar, duplicar, renombrar con sus referencias, quitar, editar la salida) vive en `apps/web/src/lib/flow-draft.ts`, sin React, y se prueba ahí. Los problemas del validador se reparten por paso (`routeProblems`) y por campo (`stepAnchors` y `fieldProblems`): al agregar un campo al formulario, dale su lugar en `stepAnchors` o su problema saldrá arriba del paso. Un campo opcional vacío no se escribe (`without`): si quedara `false` o `""`, guardar sin tocar nada crearía una versión. La vista previa de un borrador con cambios va por `POST …/flows/preview` (de `admin`: ninguna ruta que no sea `GET` es de un lector), y la de la versión guardada, por la ruta `GET` de siempre; las dos usan `previewFlowStep` (`flows/preview.ts`). El texto de una Pregunta y de una Entrega lo arman `buildFlowQuestionText` y `buildFlowDeliveryText` (`core`), en el motor y en la vista previa.

### Motor de flujos

Todo cambio de `flow_runs.status` y de `flow_run_steps` pasa por `apps/server/src/flows/service.ts` (`createFlowRun`, `requestFlowCancel`, `advanceFlowRun`), que valida la transición (`assertFlowRunTransition`, en `packages/core/src/flow-run-status.ts`) y deja el evento en `flow_run_events`. No actualices esas tablas por otro camino. Quien lance flujos desde otro origen (Slack) debe llamar a `createFlowRun`.

El motor no guarda nada en memoria: cada pasada lee la definición y las filas de los pasos y decide de nuevo, con la fila del flujo bloqueada. Lo corre `startFlowEngine` (`flows/engine.ts`) por sondeo; nadie le avisa de que una ejecución terminó. Las pruebas (`apps/server/src/flow-runs.test.ts`) hacen de runner por el protocolo y avanzan el motor a mano con `advanceFlowRuns`.

Un paso Agente es una ejecución normal creada con `createRun`, que acepta una versión ya resuelta (`resolved`) y el paso al que pertenece (`flowRunStepId`). Su pedido lo arman `selectFlowStepInputs` y `buildFlowStepInstruction` (`core`), y el prompt sigue saliendo de `buildRunPrompt`: la vista previa de un paso (`GET …/flows/:id/steps/:key/preview`) usa esas mismas tres funciones. No antepongas nada al prompt de rol.

La salida estructurada: el runner recoge `/home/agent/salida/salida.json` y la envía tal cual en el cierre; `finishRun` la valida con `parseFlowOutput` contra el esquema del paso (`flows/step-output.ts`) y la guarda en `runs.output`. El runner no la interpreta.

Verificación de un paso que escribe (fase V1; `docs/fases/verificacion-evaluacion/`, donde está también lo que tienen que respetar las fases que siguen). `config.verify` de un paso Agente con `repoAccess: write` declara comandos, con sus reglas en `packages/core/src/verification.ts`. `runJob` los corre (`runVerification`) cuando el motor terminó bien, después de la salida estructurada y del bundle y antes de `deliver`: como lista de argumentos detrás de `timeout`, en el repo del sandbox, sin `apiEnv` y hasta el primero que no pase. Antes comprueba con `branchState` que el repo esté limpio y en su branch (si no, no corre nada), y a cada comando le da como mucho el tiempo que le queda a la ejecución menos `VERIFY_PUSH_MARGIN_SECONDS`. El push se hace aunque fallen. El runner solo informa códigos de salida: la conclusión (`paso`, `fallo`, `no-ejecutado`) la saca `finishRun` con `verificationResult` y la pone en el campo `verificacion` de la salida, pisando lo que hubiera; no dejes que ese campo salga de `salida.json` ni del runner. `verificationMismatch` hace fallar el paso si el runner no informó lo pedido. La ejecución termina `succeeded` aunque la verificación falle. La salida de los comandos (`runs.verification`) es texto del sandbox: si llega al material del analista, pasa por `redactSecrets`.

Para agregar un tipo de paso al motor: quítalo de lo que rechaza `flowExecutionProblems` (`core`), dale su caso en `advance` y decide qué estado del flujo usa mientras espera. Un flujo solo llega a un estado final cuando no queda ninguna ejecución suya viva.

Un paso Entrega no habla con Slack: el motor deja el mensaje armado en la salida del paso (`renderFlowText` reemplaza los `{{paso.campo}}`, con cada valor escapado por `escapeSlackText`) y lo cierra en el acto. Quien publica es `slack/notifier.ts`. Un texto que lleve datos de una salida a Slack pasa siempre por esas dos funciones.

Un paso Pregunta tampoco habla con Slack al abrirse: queda en `running` sin ejecución, con `waiting_until`, y el flujo pasa a `waiting_answer` cuando lo único en marcha son preguntas. Solo la cierran `answerFlowQuestion` (una respuesta), el vencimiento y el cierre del flujo, los tres con una actualización condicional sobre la fila (`closeQuestion`): no cierres una pregunta con `closeStep`. De `waiting_answer` no se pasa directo a `succeeded` ni a `failed`; `advance` vuelve antes a `running`.

Un paso Revisión corre a su agente siempre con `repo_access = read` y con la salida fija `REVIEW_OUTPUT_SCHEMA` (`core`). Es el único paso que da vueltas: cada una es otra fila de `flow_run_steps` con la misma clave y otra `iteration`, también para su autor, cuya fila lleva en `input.review` de qué vuelta de la revisión vienen las observaciones. Por eso `advance` y la vista (`routes/flow-runs.ts`) miran la última fila de cada clave por `iteration`; no supongas una fila por paso. Al llegar a `maxRounds` con observaciones, el motor crea una fila `question` con la clave de la Revisión (`startReviewQuestion`): de ahí en adelante es una pregunta como cualquier otra, y `advance` lee su respuesta (`REVIEW_QUESTION_ANSWERS`) para seguir o cancelar el flujo. Quien arranca un agente como paso, sea Agente, Revisión o la vuelta de un autor, es `startAgentRun`.

Los archivos de un paso son los artefactos de su ejecución. Un paso con `inputs.files` recibe los de la última vuelta que terminó bien de cada paso nombrado: el motor guarda la lista en `flow_run_steps.input.files` (`stepInputs`), de ahí sale `inputFiles` del trabajo (`loadStepInputFiles`, en `flows/step-output.ts`) y de ahí también lo único que entrega `GET /api/runner/runs/:id/input-files/:artifactId`. La lista de archivos de entrada de cualquier ejecución la decide `loadRunInputFiles` (`flows/step-output.ts`), que usan el trabajo y esa ruta: el paso de un flujo recibe los suyos y el análisis de una corrida, los de `flow_run_feedback.input_files`. No sirvas un artefacto a un runner por otro camino. El runner los deja en `/home/agent/insumos/<paso>/<nombre>` (`writeInputFiles`, en `job.ts`, que vuelve a validar nombres y topes) y el pedido los lista (`buildFlowStepInstruction`); los nombres los puso un agente, así que van dentro del pedido, nunca fuera. Topes en `FLOW_LIMITS`.

Una Entrega de archivos es la única Entrega que espera: con hilo queda en `running` sin ejecución, con `waiting_until`, hasta que `reportFileDeliveries` (`slack/notifier.ts`) sube los archivos en un solo mensaje y la cierra con `finishFileDelivery`; un rechazo de Slack (`SlackRejectedError`) la deja `failed`, y un error pasajero se reintenta hasta que el motor la vence. Sin hilo termina en el acto. Como una pregunta, se cierra con una actualización condicional: no la cierres con `closeStep`. Una fila `running` sin ejecución es una pregunta o una entrega de archivos; mira el `type`. Slack publica el mensaje de archivos un momento después de aceptar la subida: `uploadFiles` (`bolt.ts`) espera a verlo en el hilo con `waitForFilesInThread` (`slack/upload-wait.ts`), para que el final del flujo no salga antes.

Con `RUNNER_DRIVER=fake` el motor simulado deja una `salida.json` de ejemplo (el primer valor de cada enumerado), así que un flujo se puede recorrer en el panel sin gastar tokens.

### Flujo de desarrollo desde Jira

El flujo `desarrollo-jira` (diseño, fases y lo medido en `docs/fases/flujo-desarrollo-jira.md`; su definición exportada, en `docs/fases/flujo-desarrollo-jira/flujo.json`) es un dato, no código: valida el caso y los insumos, lleva la traza en Jira, programa por sistema (Backend, Web, Móvil, en ese orden fijo) y entrega el branch. Lo que no se ve en la definición y hay que respetar al tocarlo:

- Un paso Agente no tiene texto propio: qué le toca a cada paso lo dicen sus `inputs` (qué campos de qué salida recibe) y su esquema de salida. Por eso hay un agente por comportamiento (`dev-jira-iniciar` inicia "la subtarea que recibe") y los pasos de un sistema reciben solo `plan_<sistema>`.
- Solo los agentes `dev-jira-*` llevan el MCP de Atlassian con escritura, y escriben a través de `jira-gestor`, el agente del proyecto (el servidor se llama `atlassian` por eso). Quienes programan (`padre-orquestador-*`, `dev-directo`) y quien revisa (`revisor-codex`) no llevan Jira.
- Programa Claude y revisa Codex. Los padres empiezan por `/…-orquestador MODO AUTÓNOMO`; un padre por skill.
- **Con diseño, manda el Figma**, también sobre el design system del proyecto (decisión del 8 dic 2026, tras DA-62). Lo sostienen cuatro piezas que van juntas: `dev-insumos` con la skill `figma-desarrollo` deja medidas, recortes, recursos y la lista de choques; el plan del sistema lo dice con esas palabras; el rol de quien programa ("El diseño manda") lo pone por encima de las convenciones y le deja cambiar tokens y documento en un commit aparte; y `revisor-codex` trata una diferencia con el Figma como observación aunque el autor la anote como pendiente. Si tocas una, revisa las otras. `leer-figma` es la del refinador: no la cambies para esto.
- La entrega no dice "terminado" por su cuenta: `cierre` deja `estado` (`completo` o `con-pendientes`) a partir de `terminado`, `diseno` y el veredicto de cada sistema, y la Condición `estado-final` elige entre `entrega` y `entrega-parcial`. Un campo nuevo que informe de un incumplimiento tiene que llegar a `cierre`, o nadie lo lee.
- Cuando una corrida no entrega lo esperado, se revisa con el procedimiento de `docs/guias/mejora-de-flujos.md` (volcado de la corrida, causa, cambio y una entrada en su bitácora con predicciones para la corrida siguiente). El rol de un agente y una skill se guardan desde su archivo con `guardar-version.py`, nunca armando el texto en un comando.
- Los agentes con MCP o APIs (`dev-caso`, `dev-insumos`, `dev-jira-*`) no están en `seeds/` porque citan secretos por id: sus roles están en `docs/fases/flujo-desarrollo-jira/agentes/`. Los demás, y las skills (`validar-desarrollo`, `figma-desarrollo`, `traza-jira`, `preparar-java`), sí.

## Grabación

Un paso Grabación es una ejecución `runs.kind = 'recording'`, sin agente (`agent_id` nulo), con su prueba en `runs.recording_test`; la crea `createRecordingRun` (`runs/service.ts`), nunca `createRun`. Solo la toma un runner que declaró `recordingCapacity` y la pide en `kinds` al reclamar; no cuenta para el tope de sandboxes. Mientras todo lo vivo de un flujo son grabaciones en cola, el flujo está en `waiting_emulator`.

En el runner vive en `apps/runner/src/recording/`: la receta es un archivo del host (`RUNNER_RECORDING_RECIPES`, `recipe.ts`), no un dato de la base; el nombre de la prueba se valida en `test-file.ts` antes de ejecutar nada; el branch base lo saca `RepoMirror.checkoutBase`; los programas los corre `RecordingHost` con `spawnProcess` en grupo propio y con el entorno de `recordingBaseEnv`, nunca con el del runner (lleva su token). Toda grabación, termine como termine, detiene sus procesos, cierra la app y borra su carpeta antes de informar el final. Sus procesos se detienen con `SIGINT` (`graceSignal`), no con `SIGTERM`: `simctl io recordVideo` solo cierra la grabación del simulador con `SIGINT`, y si muere sin cerrarla, toda grabación siguiente sale sin video. Al grupo se le dan 10 s antes del `SIGKILL`, y el barrido por `ps` va después. Antes de instalar o compilar se comprueba que el grabador del simulador esté libre (`checkRecorder`). Los valores del archivo de credenciales no salen en eventos ni artefactos; el video del ingreso (`excludeVideos`) no se sube nunca. Guía: `docs/guias/grabacion.md`. Las pruebas usan `FakeRecordingHost`; con `RUNNER_DRIVER=fake` y `RUNNER_RECORDING=1` la grabación se simula.

Evidencias: si el runner tiene `RUNNER_EVIDENCE_DIR`, una grabación que pasa copia el video y los pantallazos que subió a `<raíz>/<proyecto>/<prueba>/<commit>/` con `evidencia.json` (`storeEvidence`, `apps/runner/src/evidence.ts`): atómica vía `<raíz>/.tmp`, sin enlaces, retención de 5 del runner por prueba y origen, y un fallo es solo un aviso. Nunca copies lo que no se subió (`excludeVideos`, credenciales). Los videos a mano entran con `pnpm evidencias:agregar` (`addManualEvidence`), que rechaza el ingreso. Guía: `docs/fases/evidencias.md`.

Grabación del branch del requerimiento (`source: 'branch'`, fase 21). Un paso Agente que escribe con `config.bundle` recibe en el prompt (`buildRunPrompt`, `bundle`) dónde dejar el bundle (`SANDBOX_BUNDLE_DIR`); `runJob` lo recoge antes del push, solo si el repo del sandbox está limpio y en su branch, lo empaqueta con el commit (`bundle-archive.ts`, un tar propio: no uses `tar` del sistema ni aceptes enlaces) y lo sube como `BUNDLE_ARTIFACT_NAME`, que no pasa a otros pasos ni a una Entrega. El motor elige el del último paso que escribió (`branchBundle`) y lo pone en `input.files` de la Grabación: le llega al runner por la ruta de siempre. La prueba sale siempre del branch base (`resolveTestFile` en el clon del base, antes de sacar el branch): del branch del agente nunca se lee la prueba, y una que solo esté ahí hace fallar la grabación sin ejecutar nada. El runner saca el branch con `RepoMirror.checkoutBranch`, compara el commit, compara la huella de los dos (`nativeChanges`) y sirve el bundle con `bundle-server.ts`: en el host no corre Metro ni nada del branch. Si lo nativo cambió y el trabajo no trae `nativeBuild`, termina sin video con la lista; el motor pregunta en el hilo (`startNativeQuestion`, fila `question` con la clave de la Grabación) y solo con "compilar" elegido por una persona (`via` botón o texto, con usuario) arranca otra vuelta que compila el branch y después reinstala el base. Sin hilo, o con "sin video", la Grabación termina con `video: 'sin-video'`: una Condición sobre ese campo decide cómo sigue el flujo.

## Ejecuciones en el panel

El log en vivo es SSE: `GET /api/p/:projectId/runs/:id/stream` (`apps/server/src/routes/runs.ts`), con reanudación por `Last-Event-ID` o `?after=`. Es la única ruta que escribe la respuesta a mano (`reply.hijack()`); toda ruta así debe registrarse en el `preClose` para cortarse al apagar. En el panel el flujo se abre con `useRunStream` (`apps/web/src/lib/run-stream.ts`), nunca con `EventSource` directo: ese módulo reintenta cuando el navegador ya no lo hace. El componente que lo use lleva `key` con el proyecto y el id de la ejecución.

Los artefactos se sirven siempre como descarga, con el tipo que da `contentTypeFor` (`routes/runner-protocol.ts`) según la extensión: nunca HTML ni SVG. El panel muestra imágenes y video de los pasos de un flujo con `StepFiles` (`apps/web/src/StepFiles.tsx`), en `<img>` y `<video>`; no abras un artefacto en un `<iframe>` ni como página.

Los esquemas de ejecuciones, tablero y ajustes están en `packages/core/src/runs-api.ts`. Textos y formato de estados, duración y costo, en `apps/web/src/lib/runs.ts`.

Tras cambiar algo del ciclo de una ejecución, prueba también cancelar **mientras el sandbox se prepara** y reiniciar `app` a mitad de una ejecución: los dos casos fallaron en su momento y solo se ven con un runner real.

## Diseño del panel

El sistema visual ("azul molino") vive en `apps/web/src/tokens.css`: colores, estados (`--st-*`), radios, espaciado y tamaños como variables CSS, en claro y oscuro. `styles.css` solo usa esas variables: no pongas colores sueltos en componentes ni en estilos nuevos.

El tema va en `data-theme` de `<html>` (`light` o `dark`; sin atributo sigue al sistema). Lo maneja `useTheme` (`src/theme.ts`), que lo guarda en `localStorage` (`code-mill-theme`); un script en `index.html` lo aplica antes de pintar. Todo cambio visual se revisa en los dos temas.

Las fuentes (IBM Plex Sans y Mono) se sirven desde el propio panel con `@fontsource`; el panel no carga nada de un CDN.

Los iconos salen de `<Icon name>` (`src/icons.tsx`); la excepción son los logos de los motores, `EngineLogo` y `EngineMark` (`src/EngineLogo.tsx`), dibujados en el panel y siempre junto al nombre del motor. El gráfico de un flujo es `FlowGraph` (`src/FlowGraph.tsx`) sobre la disposición de `layoutFlowGraph` (`src/lib/flow-graph.ts`, sin React y con sus pruebas de geometría); sus colores van por clase en `styles.css`, no como atributos del SVG. El estado de una ejecución se pinta siempre con `StatusBadge` (`src/StatusBadge.tsx`): color, icono y texto, nunca solo color. Cargas y vacíos, con `Loading` y `Empty` (`src/Loading.tsx`).

Las pruebas de `apps/web` corren en Node con `renderToString`, sin DOM: lo que dependa de `document` o `localStorage` se prueba con `vi.stubGlobal`.

## Slack

Todo vive en `apps/server/src/slack/`. `handler.ts` decide qué hacer con un evento y `notifier.ts` publica los finales; los dos hablan con Slack solo por la interfaz `SlackApi`, y sus pruebas (`apps/server/src/slack.test.ts`) usan un Slack de mentira. `bolt.ts` es el único archivo que importa `@slack/bolt` y `@slack/web-api`. Las cargas de `slack/fixtures/` no son grabaciones reales: se armaron con el formato documentado por Slack. Las reglas de texto y el manifiesto están en `packages/core/src/slack.ts`.

`SlackManager` mantiene un listener por agente activo con sus dos tokens. Toda ruta que cambie un agente o el valor de un secreto termina con `void slack?.sync()`.

Una app de Slack por agente. Cada proyecto guarda sus secretos, así que nada impide pegar el mismo par de tokens en dos agentes: `syncNow` (`slack/manager.ts`), que ya tiene los valores descifrados, conecta solo al agente más antiguo y deja al otro en `error` con `DUPLICATE_TOKENS_ERROR`, un texto fijo que no nombra al primero ni a su proyecto. La huella de un token solo vive en memoria: no la pongas en un registro.

El proyecto de una mención lo pone el canal, y el agente tiene que ser de ese proyecto. Tres casos responden con un texto fijo y solo ante `app_mention` (o no responden): canal sin proyecto, agente de otro proyecto (`buildAgentOfAnotherProjectText`, que no nombra proyectos) y usuario no permitido, al que se ignora en silencio.

Slack entrega cada mención dos veces (`message` y `app_mention`, con `event_id` distintos): al tocar el manejador, comprueba que sigue creando una sola ejecución. El texto de Slack solo se compara con la palabra de cancelar y con las opciones de una pregunta abierta, o se guarda como instrucción.

Una mención en un canal que no está asociado a ningún proyecto no lanza nada, pero se responde en el hilo con un texto fijo (`buildChannelWithoutProjectText`, `core/src/slack.ts`), solo ante `app_mention` y después de deduplicar el evento. A un usuario no permitido se le sigue ignorando en silencio.

En un hilo pueden trabajar varios agentes a la vez: cada listener decide mirando solo las ejecuciones de su agente. Dar de alta un agente no requiere código; los pasos están en `docs/guias/alta-de-agente.md`.

El final se publica por sondeo de `runs.slack_reported_at`, no por un aviso del servicio de ejecuciones. Los enlaces usan `PANEL_URL`.

Los enlaces al panel llevan el proyecto de la ejecución: `runUrl` y `flowRunUrl` (`slack/handler.ts`) arman `<PANEL_URL>/p/<proyecto>/ejecuciones/…`. Los de mensajes anteriores, sin proyecto, los resuelve el panel (`LegacyRunRedirect`): no quites esa redirección.

Si el agente mencionado tiene flujo (`agents.flow_id`), `handler.ts` llama a `createFlowRun` en vez de `createRun`, y el hilo queda en `flow_runs` (columnas de Slack e índice único de un flujo activo por canal, hilo y agente de cara). Las ejecuciones de los pasos heredan `origin: 'slack'` pero no llevan hilo. De un flujo, `notifier.ts` publica por sondeo tres cosas, en este orden (`reportToSlack`): las entregas y los pasos fallidos (`flow_run_steps.slack_reported_at`) y, cuando ya salieron, el final (`flow_runs.slack_reported_at`). Al tocar el manejador, comprueba los dos caminos: agente con flujo y sin flujo.

Informe de avance: mientras un flujo nacido en Slack está `running` con algún paso en manos de un runner, `reportFlowProgress` (`notifier.ts`) deja en el hilo un mensaje cada `slack_progress_seconds` (ajuste de la pantalla Ajustes; 300 por defecto, 0 lo apaga), marcando `flow_runs.slack_progress_at` antes de publicar. El texto lo arma `buildFlowProgressText` (`core/src/slack.ts`) solo con lo que hay en la base; lo último que dijo el agente va en una línea, recortado y por `escapeSlackText`. No pongas un LLM a redactarlo ni lo publiques mientras el flujo espera a una persona. Empieza por `SLACK_STATUS_PREFIX`, así que no entra en la conversación de un hilo que se retoma.

Quien responde una pregunta queda con su identificador y, si Slack lo da (`SlackApi.userName`, scope `users:read`), con su nombre; si no, la respuesta vale igual. Cuando el mensaje de archivos no se ve en el hilo a tiempo, `finishFileDelivery` deja un evento `warning` en la bitácora del flujo.

Las preguntas de un flujo: `slack/questions.ts` arma el mensaje con botones y el mismo mensaje ya cerrado; `notifier.ts` publica las abiertas (`reportOpenQuestions`, con `flow_run_steps.slack_asked_at`) y lleva al hilo su cierre. La pulsación de un botón entra por `handleSlackAction` y un texto igual a una opción por `handleSlackEvent`; los dos comprueban que el usuario esté permitido en el proyecto y llaman a `answerFlowQuestion`. Nada de lo que trae la pulsación se da por bueno: el bloque dice qué paso buscar y el valor se compara con las opciones guardadas. Las pulsaciones no traen `event_id`: la que cuenta la decide la actualización condicional del paso. `SlackConnectOptions` tiene `onAction` además de `onEvent`.

