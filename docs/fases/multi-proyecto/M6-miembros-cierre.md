# Fase M6. Miembros, clonado entre proyectos y cierre

## Objetivo

Administrar quién entra a cada proyecto, poder partir de lo ya construido en otro proyecto y cerrar el trabajo con una prueba de punta a punta y la documentación al día.

## Requisitos previos

M3, M4 y M5. **Requiere al usuario** para la prueba manual: Slack real, `sbx` y dos credenciales de IA distintas.

## Tareas

- [x] Pantalla Miembros (admin del proyecto): agregar, cambiar de rol y quitar usuarios; no se quita al último admin. Pantalla Usuarios (superadmin): crear usuarios, marcar `superadmin`, desactivar. _Miembros es nueva (sección `miembros` en `PROJECT_SECTIONS`); se agrega por el correo exacto de una cuenta que ya existe (`POST /api/p/:projectId/members`). Usuarios ya hacía las tres cosas; se le sumó el aviso de que una cuenta nueva no tiene proyectos._
- [x] Utilidad "clonar a otro proyecto": copia agentes, skills y flujos elegidos de un proyecto a otro. Pasa siempre por `saveSkill`, `addVersion` y `saveFlow` (nunca inserta versiones a mano), crea una versión nueva en el destino, reubica las referencias por nombre y **nunca copia secretos** (deja las referencias vacías y la lista de lo que falta configurar). Auditoría en el destino. _`POST /api/p/:projectId/clone` y la pestaña «Traer de otro proyecto» de Ajustes del proyecto. `addVersion` pasó a ser `addAgentVersion` (`agents/service.ts`)._
- [x] Semillas por proyecto: `bootstrapProject` y `pnpm db:seed` aceptan el proyecto destino; los agentes con MCP o APIs siguen fuera de `seeds/`. _`bootstrapProject(projectId)` ya lo aceptaba (M3) y ahora corre también al reactivar un proyecto; `pnpm db:seed` suma `--project <nombre>` a `SEED_PROJECT`._
- [x] Pruebas de aislamiento de punta a punta con `createTestContext`: dos proyectos, dos usuarios, clonado y rechazo de cruces. _`clone.test.ts` y casos nuevos en `isolation.test.ts`, `secrets.test.ts` y `members.test.ts`._
- [ ] Prueba manual con el usuario: dos proyectos con perfiles de IA distintos, mismo nombre de agente en ambos, Slack en dos canales, un flujo corto en cada uno. Más los dos casos que fallaron antes: cancelar mientras el sandbox se prepara y reiniciar `app` a mitad de una ejecución. _Sin hacer: necesita al usuario, Slack real, `sbx` y dos credenciales. Ver «Pendiente con el usuario»._
- [ ] Limpieza tras las pruebas: bases temporales, carpetas, procesos, sandboxes `cm-` y secretos de sandbox. _Hecha la de esta sesión (solo bases temporales de las pruebas automáticas, que cada archivo borra; no se creó ningún sandbox ni secreto). La de la prueba manual va con ella._
- [x] Documentación: actualizar `CLAUDE.md` (esquema, rutas bajo `/api/p/:projectId`, membresías, perfiles de IA, regla 5 y "Estructura") y `docs/arquitectura.md`; pasar cada fase a "Terminada" en `docs/fases/README.md` y en el README de esta carpeta. _Hecha, con una diferencia a propósito: los índices dicen el **estado real** de cada fase y no "Terminada", porque M4, M5 y M6 no lo están (falta la prueba real)._
- [x] Lista de pendientes para después (por ejemplo, runners acotados por proyecto o administrar perfiles desde el panel). _Al final de este archivo._

## Fuera de alcance

Runners por proyecto, perfiles administrados desde el panel y cualquier otra mejora que salga de la prueba manual: se anota, no se hace.

## Criterio de terminado

Dos proyectos usados por personas distintas, con suscripciones distintas, sin verse entre sí y sin fugas de secretos ni procesos; documentación consistente con el código.

## Cómo verificar

Recorrido manual con el usuario, anotando lo medido; `pnpm lint && pnpm typecheck && pnpm test`; `sbx ls` y `sbx secret ls` sin restos; consultas SQL sin filas huérfanas.

## Notas de cierre

**Estado: código terminado, falta prueba real (11 dic 2026).** `pnpm lint`, `pnpm typecheck`, `pnpm test` (1.807 pruebas en 79 archivos; la línea base antes de la fase era 1.755 en 75) y `pnpm build` en verde. **Sin migración**: no cambió el esquema. No se tocó la base real, no se arrancó el servidor de la rama ni un runner, no se ejecutó ningún comando de `sbx` y no se habló con Slack. **El criterio de terminado no está cumplido**: «dos proyectos usados por personas distintas, con suscripciones distintas» solo se comprobó con las pruebas automáticas (dos proyectos, dos admins, Slack de mentira y la prueba haciendo de runner por el protocolo).

### Qué quedó

**Miembros.** `routes/members.ts` ya tenía `GET`, `PUT …/:userId` y `DELETE …/:userId` (M2). Faltaba cómo encontrar a quién agregar:

- `POST /api/p/:projectId/members` con `{ email, role }` (`addProjectMemberRequestSchema`): busca la cuenta por su correo exacto, sin distinguir mayúsculas (como el inicio de sesión), la agrega y audita `member.add`. No crea cuentas, no busca por fragmentos y no lista nada.
- **Decisión: si nadie tiene ese correo responde 404 y lo dice**, en vez de responder igual exista o no. Una respuesta uniforme no evitaría la enumeración: el admin ve después, en `GET …/members`, si la persona entró. Residuo aceptado y documentado: un admin de proyecto puede saber si **una** dirección concreta tiene cuenta, una por petición, con el alta auditada; nunca el directorio. A quien ya es miembro no le cambia el rol (409): eso sigue siendo el `PUT`, que protege al último admin.
- Panel: `pages/MembersPage.tsx`, sección `miembros` (`admin`) en `PROJECT_SECTIONS`. Tabla con rol editable, «Quitar» con confirmación y formulario de alta. Al último admin no se le ofrece bajarse ni quitarse (lo impide la API con 409 `last_admin`). Si alguien cambia su propia membresía se refresca la sesión.
- Usuarios (global) ya creaba, marcaba superadmin y desactivaba. Solo se le agregó el aviso de que una cuenta nueva no tiene proyectos y dónde se le dan.

**Clonado.** `POST /api/p/:projectId/clone` (`routes/clone.ts`, `projects/clone.ts`, esquemas en `core/src/clone.ts`):

- **Forma de la ruta**: del proyecto **destino**, de su `admin`; el origen va en el cuerpo. Es la única ruta que lee dos proyectos: el gancho de acceso resuelve el destino y el manejador comprueba el origen con `findProjectAccess`, la misma consulta, que se extrajo de `installAccessControl` y se exportó. Del origen basta ser miembro con cualquier rol (se copia lo que un lector ya ve). Origen ajeno, inexistente o mal formado: el mismo 404, byte a byte (por eso `sourceProjectId` no se valida como UUID en el esquema).
- **Por los caminos de siempre**: `saveSkill`, `createAgent` / `addAgentVersion`, `saveFlow`, en una transacción con el proyecto destino bloqueado y un punto de guardado por elemento. Para eso `addVersion` salió del cierre de `routes/agents.ts` a `agents/service.ts` (`addAgentVersion`), `saveFlow` acepta una transacción abierta, y los tres lanzan `NoChangesError` (antes un `HttpError` con el mismo texto) para distinguir «ya era igual» de un fallo sin mirar el mensaje.
- **Qué copia**: la versión vigente, sin historial. Orden fijo: skills, agentes, flujos.
- **Referencias por nombre**: skills de un agente, skill de una API externa y agentes citados por un flujo se buscan en el destino. **Si falta una, ese elemento falla y lo dice; no se copia nada que no se haya elegido** (decisión: no arrastrar dependencias en silencio). El fallo de uno no deshace a los demás.
- **Nombre repetido** (la regla pedida): no se toca y sale como `conflict`. Con `ifExists: 'new-version'` recibe una versión más con lo del origen; si ya era igual, `unchanged`.
- **Secretos: nunca**. Tokens de Slack: no se copian. MCP `generic`: se copia sin encabezados. MCP `atlassian`: se omite, porque el esquema exige `Authorization` con secreto. API externa: se omite, porque no se guarda sin `secretId`. Todo sale en `pending` («falta configurar»), con host, encabezado, variable y skill, y **sin el nombre del secreto del origen**. Única referencia que sobrevive: la que el agente del destino ya tenía **para lo mismo** (servidor con ese nombre, esa URL y ese encabezado; API con ese nombre, ese host y ese encabezado), para que `new-version` no desconfigure lo que el destino ya puso. Si el origen apunta a otro sitio, se quita y se avisa: conservarla mandaría un secreto del destino a un destinatario que eligió otro proyecto. La segunda barrera es la de la M2: `insertAgentVersion` rechaza un secreto que no sea del proyecto.
- **Otras decisiones**: una skill fijada en una versión queda en «la última» (los números no coinciden) y se avisa; el flujo asignado al agente no se asigna, se avisa; un agente inactivo en el origen nace activo, se avisa; si el host de un MCP copiado no está en la red del destino, se avisa.
- **Auditoría**: en el destino, las entradas de siempre (`skill.create`/`update`, `agent.create`/`update`, `flow.create`/`update`) con `details.source = 'clone'` y `fromProjectId`, y una `project.clone` con el resumen. Nada en el origen. En auditoría va el id del proyecto de origen, no su nombre: otros admins del destino pueden no ser miembros de él.
- Panel: pestaña «Traer de otro proyecto» en Ajustes del proyecto, solo para su `admin` (`pages/CloneFromProject.tsx`, lógica en `lib/clone.ts`). Lista lo del origen con las rutas `GET` de siempre, vía el `projectScope` del origen.

**Semillas.** `bootstrapProject` ya recibía el proyecto. Ahora corre además al **reactivar** un proyecto (`PATCH /api/projects/:id` con `active: true`): era un hueco de la M3. `pnpm db:seed --project <nombre>` se suma a `SEED_PROJECT` (gana el argumento; `seedProjectFromArgs`, que se lee antes de abrir la base). La carga de `seed.ts` no cambió. **No se ejecutó `pnpm db:seed`**: carga el `.env` y migraría la base real.

**Heredado que se cerró aquí.**

- **Enlaces de Slack con proyecto** (M5): `runUrl` y `flowRunUrl` arman `<PANEL_URL>/p/<proyecto>/ejecuciones/…`. `LegacyRunRedirect` se queda para los mensajes ya publicados.
- **Mismos tokens de Slack en dos agentes** (M3): se resolvió en `SlackManager.syncNow`, no en el `PATCH` del agente, porque ahí los valores ya están descifrados y cubre también la rotación de un secreto y la activación. Conecta el agente más antiguo; el otro queda en `error` con `DUPLICATE_TOKENS_ERROR`, que no nombra a nadie. Basta compartir uno de los dos tokens. **Sin comprobar con Slack real** cómo repartía los eventos entre dos conexiones de una misma app; con esto ya no hay dos.
- **Proyecto reactivado sin agentes de sistema** (M3): arriba.
- **Skills locales y `docs/guias/mejora-de-flujos.md`** (M2): `cm-api.sh` gana `proyecto [<nombre o id>]` y cambia `@` por el id del proyecto elegido en `/api/p/@/…`; los dos scripts de Python y los textos usan esas rutas. Probado contra un servidor de mentira local (elección de proyecto, sustitución, error sin proyecto); **no contra el servidor real**, que sigue con la imagen vieja.
- **`CLAUDE.md` y `docs/arquitectura.md`** (M2, M3, M5): al día. En `arquitectura.md` la regla 12 decía «solo un `admin`» registra un proyecto: desde la M2 es un superadmin, y así quedó escrito.

### Pruebas

- `apps/server/src/clone.test.ts` (nuevo, 14): dos proyectos, Ana (admin de A), Beto (admin de B) y una persona que lee A y administra B. El origen tiene tokens de Slack, MCP genérico con encabezado, MCP Atlassian, API externa, skill fijada y flujo asignado. Quién puede (los tres 404 idénticos; lector u operador del destino, 403; admin del origen que no es del destino, 404; mismo proyecto, selección vacía e ids que no son del origen, 400, sin escribir nada); copia por nombre y sin secretos, campo por campo y adjunto por adjunto; ningún id de secreto del origen en las filas ni en la auditoría del destino; **el runner que reclama la ejecución del agente clonado no recibe nada de A, y el de A sigue recibiendo lo suyo**; dependencias que faltan; conflicto sin tocar nada; `new-version` sin cambios y con cambios, conservando el secreto del destino solo si sigue yendo al mismo sitio (y quitándolo si el origen apunta a otro); aislamiento después de clonar; superadmin; y ninguna respuesta ni auditoría con un valor.
- Barreras quitadas un momento: sin la comprobación del origen fallan `clone.test.ts` e `isolation.test.ts`; copiando las referencias del origen fallan 6 pruebas (la segunda barrera, `insertAgentVersion`, además impide guardar).
- `members.test.ts` (5 nuevas): alta por correo, 404 sin crear ni auditar, 409 sin cambiar rol, validación y permisos. `isolation.test.ts` (2 nuevas; sus recorridos «un lector recibe 403» y «un operador recibe 403» ya incluyen las dos rutas nuevas). `secrets.test.ts`: las respuestas de miembros y de clonado entran a la captura. `access.test.ts` no cambió: ninguna ruta global nueva.
- `slack-shared-tokens.test.ts` (nuevo, 6), `bootstrap.test.ts` (reactivar), `slack.test.ts` (solo las direcciones esperadas, ahora con proyecto).
- Panel: `App.test.tsx` (Miembros según el rol en el proyecto, último admin, la pestaña de clonado), `lib/clone.test.ts`, `CloneFromProject.test.tsx` (resultado como texto), `core/access.test.ts`.

### Desvíos y decisiones

1. **Los índices no dicen «Terminada»** donde no lo está (ver Tareas).
2. **El clonado no arrastra dependencias.** La alternativa (copiar también las skills de un agente o los agentes de un flujo aunque no se elijan) crea cosas que nadie pidió; se prefirió un fallo claro por elemento.
3. **El clonado no es todo o nada.** Lo que se pudo guardar se guarda y lo demás se informa. Solo un id que no es del origen rechaza la petición entera (400).
4. **Tokens de Slack repetidos: gana el agente más antiguo**, aunque el otro estuviera conectado antes. Es determinista y sobrevive a un reinicio; a cambio, pegar en un agente viejo los tokens de uno nuevo desconecta al nuevo.
5. **No se hizo el recorrido con runner simulado.** Aun con `RUNNER_DRIVER=fake` el runner clona el repo del proyecto con `git` de verdad, y arrancar el servidor migra y crea agentes en la base que se le dé: pedía una base aparte, un repo alcanzable y dos procesos, para comprobar lo que las pruebas ya recorren por el protocolo real. Queda en la prueba manual.
6. **`buildChannelWithoutProjectText` no se tocó**: es de otra tarea con cambios sin commit. Su texto dice «Proyectos → Canales de Slack» y ahora es «Ajustes del proyecto → Canales de Slack» (el enlace `…/proyectos` sigue llevando a un sitio válido).
7. **Los documentos de fases ya cerradas** que citan rutas sin `/p/…` no se reescribieron: son historia.

## Pendiente con el usuario

Hecho el 11 dic: 1 (volcado `pre-0019-2026-12-11-1500.sql`), 2 (0019 y `app` reconstruido; 4 miembros por proyecto, un superadmin, panel abre) y parte del 3 (tema claro y oscuro como superadmin; lector: menú, «Sin permiso» y 403 por API). Falta lo demás, en este orden:

1. **Volcado de la base real** (`pg_dump` a `~/code-mill-backups/`). La migración 0019 borra `users.role` y no tiene vuelta.
2. **Aplicar la 0019 y reconstruir `app`** (`docker compose up -d --build`; la migración corre sola al arrancar). Ese arranque **escribe**: crea en `ejemplo` y en `hnba-digitalapp` los agentes de sistema (y sus skills) que les faltan. Comprobar después: 4 miembros por proyecto, un superadmin, y que el panel abre.
3. **Recorrido del panel en los dos temas**, claro y oscuro, con un superadmin, un admin de proyecto y un lector (lista de la M5), más lo nuevo: Miembros (agregar por correo, uno que no existe, cambiar rol, quitar, el último admin) y «Traer de otro proyecto» (resultado y «falta configurar»).
4. **Crear el agente de cara de `hnba-digitalapp`** para `desarrollo-jira`, con **su propia app de Slack** y sus dos secretos, y asignarle el flujo. No reutilizar los tokens de `agente-fabric`: quedaría en error por tokens repetidos.
5. **`pnpm test:sbx`** y las credenciales reales de la M4: dos perfiles distintos, `claude setup-token`, una API key de OpenAI, el refresco de una fuente `command`, el 401 real de cada motor y la caducidad. `sbx ls` y `sbx secret ls` iguales antes y después.
6. **La prueba manual completa**:
   - dos proyectos con **perfiles de IA distintos** (`RUNNER_ENGINE_PROFILES`), comprobando en cada cuenta quién consumió;
   - **el mismo nombre de agente en los dos** (se puede clonar de uno a otro);
   - **Slack en dos canales**, uno por proyecto: mención en cada uno, el agente de un proyecto mencionado en el canal del otro, y los enlaces de los mensajes nuevos (`/p/<proyecto>/…`) y de los viejos;
   - **un flujo corto en cada uno**, con una Pregunta respondida por botón;
   - **cancelar mientras el sandbox se prepara** y **reiniciar `app` a mitad de una ejecución**;
   - dos agentes con los mismos tokens de Slack: que el segundo quede en error y el primero siga atendiendo;
   - dos personas, cada una admin de un proyecto: que ninguna vea nada de la otra;
   - el recorrido con `RUNNER_DRIVER=fake` si se quiere antes de gastar tokens.
7. **Limpieza**: sin sandboxes `cm-` (`sbx ls`), sin secretos de sandbox (`sbx secret ls`), sin procesos ni carpetas de prueba, y consultas SQL sin filas huérfanas (agentes, skills, flujos y secretos sin `project_id`; miembros de proyectos que no existen).
8. **Usar una vez las skills locales** `crear-flujo` y `revisar-corrida` contra el servidor nuevo (`cm-api.sh login`, `cm-api.sh proyecto <nombre>`).
9. **Decisiones** (11 dic 2026, al cerrar): «Ajustes del proyecto» visible para lector y operador en solo lectura (M5, desvío 1): **se mantiene**; login global cuando el perfil no trae el motor (M4, desvío 2): **cambiada, ahora falla** antes de crear el sandbox; que el agente de otro proyecto siga atendiendo lo que ya tenía vivo en un hilo (M3, desvío 3): **se mantiene**. Las dos que se mantienen son un valor por defecto, fáciles de cambiar si no te convencen.

## Pendientes para después

No se hacen en esta fase. Cada uno, con su razón.

- [x] **Restablecer la contraseña de un usuario existente.** Resuelto: `PUT /api/users/:id/password` (superadmin, `resetPasswordRequestSchema`) cierra todas sus sesiones (salvo la actual si es el propio superadmin) y audita `user.reset_password` sin la contraseña; botón «Restablecer contraseña» en Usuarios.

- **Runners por proyecto.** Hoy son globales: un runner toma ejecuciones de cualquier proyecto cuyo perfil de IA y cuenta de git tenga. Fuera de alcance, decidido.
- **Perfiles de IA (y cuentas de git) administrados desde el panel.** Viven en archivos del host; el plano de control ni siquiera sabe qué perfiles tiene cada runner, así que Runners no los muestra. Fuera de alcance, decidido.
- **Una ejecución en cola por falta de perfil no lo dice en el hilo de Slack ni en la lista** (M4): solo en su detalle. Es un cambio del notificador y de la lista.
- **Texto del aviso «canal sin proyecto»** (`buildChannelWithoutProjectText`): cambiar «Proyectos» por «Ajustes del proyecto». Es de otra tarea sin commit.
- **Aviso cuando un agente de sistema está desactivado o renombrado** (M3, M5): la lista solo lo marca «de sistema» por su nombre. Hoy lo dice el 409 al pedir la mejora o el informe.
- **Pantalla de auditoría** del proyecto (`GET /api/p/:projectId/audit` existe) y alguna manera de ver la global.
- **Que un admin de proyecto edite los datos de su proyecto** (red permitida, perfil de IA): hoy son de superadmin (M5, desvío 4). Es una decisión de permisos.
- **Compartir en vez de copiar.** No apareció ningún caso que lo exigiera. Hoy un cambio en el origen no llega al destino hasta volver a clonar con «versión nueva». Si se pide, es una decisión de producto (qué pasa con la auditoría y con quién puede editar).
- **Clonado**: traer el historial de versiones; copiar una versión que no sea la vigente; ofrecer en el panel marcar de una vez lo que un agente o un flujo necesita; asignar el flujo al agente clonado; clonar la configuración de un proyecto (red, barreras del push).
- **Slack**: avisar en el panel, además del estado del agente, cuando hay tokens repetidos; y elegir «gana el que ya estaba conectado» si la regla de la antigüedad molesta.
- **Miembros**: invitar a alguien que todavía no tiene cuenta (hoy la crea un superadmin); un límite de intentos de alta por correo, si el residuo de enumeración preocupa.
- **Semillas**: `seedDatabase` sigue insertando versiones a mano (corre en `packages/db`, sin el servidor); `seed.test.ts` le exige las reglas de la API. Unificarlo con `saveSkill` pediría mover la carga al servidor.
- **`.claude/skills`** no está en git: sus cambios de esta fase viven solo en esta máquina.
