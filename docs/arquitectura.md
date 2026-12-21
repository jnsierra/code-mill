# Arquitectura de code-mill

## Contexto

code-mill es una fábrica que recibe pedidos por Slack (`@agente-question`, `@agente-fabric`) y ejecuta Claude Code o Codex dentro de Docker Sandboxes sobre el repo de un proyecto. Se administra desde un panel web.

Este documento tiene dos partes:

- **Lo que existe hoy** (fases 0 a 10, terminadas): despliegue con Docker, base de datos, panel, runner, sandboxes, motores y Slack. Una mención lanza **una** ejecución de **un** agente.
- **La versión 0.1** (en construcción): **flujos** que encadenan agentes. Está en la sección [Flujos (0.1)](#flujos-01) y se construye con las fases 12 a 24 de [fases/README.md](fases/README.md). De ella ya existe el branch por requerimiento y el push del runner (fase 12), los flujos como datos (fase 14) y el motor que ejecuta los pasos Agente y Condición lanzado desde el panel (fase 15).

Se desarrolla y corre en el Mac. El despliegue en Linux en AWS (fase 11) está aplazado y fuera de la 0.1.

## El punto crítico: "todo en Docker" y los sandboxes

Docker Sandboxes (`sbx`) crea microVM desde un CLI en el host y necesita virtualización (Apple silicon en macOS, KVM en Ubuntu 24.04+). No se puede lanzar desde dentro de un contenedor, y menos en Mac, donde los contenedores ya viven en una VM.

Solución: separar en dos piezas, como hacen los runners de GitHub Actions.

- **Plano de control, 100 % en Docker Compose:** base de datos, API, listener de Slack, panel web.
- **Runner, un proceso pequeño en el host:** pide trabajos al plano de control por HTTP saliente y ejecuta `sbx`. Es lo único fuera de Docker.

Drivers del runner:

| Driver | Aislamiento | Estado |
|---|---|---|
| `sbx` | microVM, proxy de credenciales, red denegada por defecto | El que se usa |
| `fake` | Ninguno: simula el sandbox y un motor que escribe con el formato real | Solo pruebas |
| `docker` | Contenedor normal (más débil), para hosts sin KVM | **No implementado**; es una de las opciones de la fase 11 |

## Arquitectura

```
Slack (una app por agente, Socket Mode)          Navegador
        │                                            │
        ▼                                            ▼
┌──────────────────── docker compose ────────────────────┐
│  app  (Node): API REST + SSE, listeners de Slack,      │
│               planificador de ejecuciones, panel (SPA) │
│  db   (Postgres): configuración, cola, eventos         │
└────────────────────────────────────────────────────────┘
        ▲  HTTP saliente: reclamar trabajo, enviar eventos, latido
        │
   Runner (host) ──► sbx create / exec / cp / rm ──► sandbox por ejecución
                                                     (clon del repo + agente + skills)
```

El plano de control es determinista: no hay un LLM escuchando Slack. Los LLM viven solo dentro de los sandboxes.

## Modelo de datos

- **Proyectos:** sus repos (ver el punto siguiente), canales de Slack, usuarios de Slack permitidos, lista de red permitida, motor por defecto, el autor de los commits del agente (`git_author_name` y `git_author_email`, por defecto `code-mill <code-mill@localhost>`) y el perfil de suscripción de IA (`engine_profile`, nulo por defecto: también solo un nombre; ver [Perfiles de IA por proyecto](#perfiles-de-ia-por-proyecto)). No se borran: se desactivan.
- **Repos de un proyecto** (`project_repos`, fase R1 de [varios repos](fases/multi-repo/README.md)): un proyecto tiene uno o más repos de git. Cada uno lleva su nombre (único en el proyecto; será también su carpeta), su uso (`work`: un agente puede trabajar en él; `reference`: solo se consulta), su URL, su branch base (`default_branch`), las tres listas que acotan el push (`forbidden_branches`, `protected_paths`, por defecto `.github/`, y `forbidden_commit_prefixes`) y su cuenta de git (`git_account`, nula por defecto: solo el nombre de un perfil del runner; ver [Cuentas de git por proyecto](#cuentas-de-git-por-proyecto)). Uno es el **principal** (`is_default`), siempre de trabajo y activo. **Cada ejecución trabaja sobre un repo** (`runs.repo_id`, fijado al crearla): el que nombra su paso del flujo (`config.repo`, por nombre), si no el asignado a su agente (`agents.repo_id`, sin versionar, como el flujo), si no el principal; una Revisión trabaja sobre el de su autor. Los demás repos activos le llegan de solo lectura en la [carpeta de referencia](#carpeta-de-referencia). No se borran: se desactivan. Los cambia un superadmin (`/api/projects/:id/repos`).
- **Agentes:** en `agents` va lo no versionado (nombre, descripción, activo y las referencias a los dos secretos de Slack). En `agent_versions`, lo versionado: motor (`claude` | `codex`), modelo, prompt de rol, límites (de 30 s a 4 h, hasta 500 turnos), herramientas del motor bloqueadas (`disallowed_tools`, vacía por defecto: todas permitidas; solo aplica a Claude), servidores MCP, APIs externas, parámetros y skills (hasta 50). No se borran: se desactivan. Un agente sin tokens de Slack es válido: se lanza desde el panel o la API y no atiende menciones.
- **Skills:** `SKILL.md` y adjuntos, versionadas. El nombre sale del frontmatter y no se puede cambiar. Guardar sin cambios responde 409. No se borra una skill que usa un agente o usó una ejecución.
- **Mejoras de skills:** `skill_improvements` guarda la decisión de las personas sobre una propuesta de la IA: ejecución analizada (`run_id`), ejecución del agente `mejorador-de-skills` que la genera (`improvement_run_id`), skill, versión que usó la ejecución, feedback y estado `proposed` | `applied` | `rejected` (con la versión creada al aplicar). Es una ejecución normal (`createRun`, origen `panel`, `repo_access = read`): la IA corre solo en un sandbox y deja `SKILL.md` como artefacto; el servidor lo lee, lo valida y lo muestra con su diff contra la versión vigente. Solo un `admin` aplica, y aplicar pasa por `saveSkill` (`apps/server/src/skills/save.ts`) con la versión que vio al revisar: si la skill cambió en medio, 409 y no se crea nada. La IA nunca escribe en `skill_versions`. Los adjuntos de la skill se conservan; la propuesta solo cambia `SKILL.md`.
- **Feedback de corridas:** `flow_run_feedback` guarda lo que una persona dijo de una corrida terminada (qué esperaba y qué se entregó), la ejecución del agente `analista-de-corridas` que redacta el informe (`analysis_run_id`) y la lista de archivos que esa ejecución puede recibir (`input_files`). Es una ejecución normal (`createRun`, origen `panel`, `repo_access = read`, sin paso de flujo): la IA corre solo en un sandbox y deja `informe.json` como artefacto; el servidor lo valida con `flowFeedbackReportSchema` cada vez que lo lee. No hay estado propio: se deduce de la ejecución y de su artefacto. El informe solo sugiere; nada se aplica desde ahí. Ver `docs/fases/informe-de-corrida.md`.
- **Runners:** nombre, token, driver, capacidad, cupo de grabación (`recording_capacity`, 0 o 1; desde la fase 20), `enabled` y último latido. No hay columna de estado: "en línea" se deduce del latido. El token es `cmr_` más 32 bytes, se muestra una sola vez y se guarda su SHA-256.
- **Ejecuciones:** tipo (`kind`: `agent`, o `recording` para un paso Grabación, que no tiene agente ni versión y nombra su prueba en `recording_test`; desde la fase 20), agente y versión exacta, proyecto, origen (`slack`, `panel`, `api`), hilo de Slack, estado, intento, costo, error, `repo_access` (`read` por defecto, o `write`), `work_branch` (el branch `code-mill/<id>` sobre el que trabaja; vacío si trabaja sobre el branch base) y, si es un paso de un flujo, `flow_run_step_id` y `output` (su salida estructurada ya validada). Sus skills ya resueltas quedan en `run_skills`; sus eventos en `run_events`; sus archivos en `run_artifacts` (solo la clave en disco, no el contenido). No hay columna de resultado: el texto final es el último evento `result`.
- **Secretos:** cifrados con AES-256-GCM. `encrypted_value` es `versión(1) | iv(12) | etiqueta(16) | cifrado`, con el id del secreto como dato autenticado. **No hay rotación de la clave maestra.** Rotar un secreto conserva su id; no se borra uno en uso.
- **Usuarios del panel:** correo único sin distinguir mayúsculas y `is_superadmin`. No tienen rol global (multi-proyecto, M2; la columna `users.role` se quitó en la migración 0019): el rol (`admin`, `operador`, `lector`) es por proyecto y vive en `project_members`. Agentes, skills, flujos y secretos pertenecen a un proyecto (`project_id`, con nombre único dentro de él); la auditoría lleva `project_id`, nulo en lo global. Las cuentas las crea un superadmin (pantalla Usuarios) y nacen sin ningún proyecto; quién entra a cada proyecto lo decide su `admin` en la pantalla Miembros (ver [Sesión y acceso al panel](#sesión-y-acceso-al-panel)).
- **Ajustes globales:** `max_concurrent_runs` (4 por defecto, hasta 32) y `paused`.

**Versionado.** Las versiones de agentes y skills no se modifican. La vigente es la de número mayor; no hay columna "versión actual". Restaurar una anterior crea una versión nueva con ese contenido. En `agent_version_skills`, `skill_version_id` en `null` significa "la última al crear la ejecución".

**Restricciones que impone la base:** la versión registrada en una ejecución es del agente registrado (claves foráneas compuestas); una ejecución `agent` tiene agente y versión, y una `recording` no tiene ninguno de los dos, nombra su prueba, solo lee, no tiene branch de trabajo y es siempre paso de un flujo (`runs_kind_shape`); una ejecución que escribe tiene `work_branch`, y todo `work_branch` empieza por `code-mill/`; no se borra lo que una ejecución usó; un canal de Slack pertenece a un solo proyecto; una ejecución activa por canal, hilo y agente (índice único parcial); `slack_events.event_id` es clave primaria.

### Estados de una ejecución

Definidos en `packages/core/src/run-status.ts`. Las transiciones las valida la aplicación (`assertRunTransition`), no la base.

| Estado | Significado | Puede pasar a |
|---|---|---|
| `queued` | En cola | `preparing`, `cancelled` |
| `preparing` | Un runner la reclamó y crea el sandbox | `running`, `failed`, `timed_out`, `cancelling`, `queued` |
| `running` | El motor trabaja | `succeeded`, `failed`, `timed_out`, `cancelling`, `queued` |
| `cancelling` | Se pidió cancelar; falta que el runner elimine el sandbox | `cancelled`, `failed` |
| `succeeded`, `failed`, `cancelled`, `timed_out` | Finales | ninguno |

Volver a `queued` existe para la recuperación de un runner perdido.

## Cómo se lanza una ejecución

Tres entradas, un mismo camino:

1. **Slack:** mención a la app de un agente en un canal asociado a un proyecto. El hilo queda ligado a la ejecución; las respuestas en el hilo son nuevas entradas.
2. **Panel:** botón "Nueva ejecución" (agente, instrucción y la casilla "Escribe en un branch"; el proyecto es el del selector). Si el agente tiene un flujo asignado, el mismo botón lanza el flujo (`POST /api/p/:projectId/flow-runs`) y no hay casilla: ver [Flujos](#flujos-01).
3. **API:** `POST /api/p/:projectId/runs`, con `repoAccess: 'write'` si debe escribir. El proyecto es el de la ruta; no va en el cuerpo.

Por Slack las ejecuciones sueltas son siempre de solo lectura.

Camino común:

1. El plano de control crea la ejecución en `queued` (`createRun`). Si escribe, ahí mismo se fija su branch: `code-mill/` más los 8 primeros caracteres de su id, salvo que quien la crea le dé otro.
2. Un runner libre la reclama (`claimRun`). Dentro de una transacción toma un candado de aviso (`pg_advisory_xact_lock`), lee `paused` y el tope global, cuenta las ejecuciones en `preparing`, `running` o `cancelling` y toma la más antigua con `SELECT … FOR UPDATE SKIP LOCKED`. El candado hace falta: con `SKIP LOCKED` solo, dos reclamos simultáneos pasaban los dos el conteo del tope. Desde la fase 20 el runner dice en el reclamo qué tipos tiene libres (`kinds`; sin cuerpo, solo `agent`) y cada tipo se busca por separado: las de agente cuentan para el tope global y la capacidad del runner (cuentan sandboxes); las grabaciones solo para su `recording_capacity`. Una grabación en cola no frena a los agentes, ni al revés. La pausa vale para las dos. Desde multi-proyecto M4 el runner declara además en el reclamo los nombres de sus perfiles de IA (`engineProfiles`; sin la lista, ninguno) y de las ejecuciones de agente solo recibe las de proyectos sin perfil o con uno de esos: las demás se saltan sin frenar a las de detrás y quedan en cola con un evento `status` que dice qué perfil esperan (ver [Perfiles de IA por proyecto](#perfiles-de-ia-por-proyecto)).
3. El runner actualiza su copia del repo, la deja en el branch de la ejecución y crea el sandbox a partir de ella. Copia las skills del agente a la carpeta de usuario del sandbox (fuera del repo, para que no entren en commits) y ejecuta el motor en modo headless.
4. Los eventos del motor suben por lotes al plano de control, se guardan y se ven en vivo en el panel. `runs.runner_event_cursor` cuenta los aceptados: un lote reenviado no se duplica y uno adelantado se rechaza con 409. Tipos: `status` (solo lo escribe el servidor), `log`, `message`, `tool_use`, `tool_result`, `result`, `error`, `usage` y `push` (el resultado de subir el branch: `pushed` con sus commits, `unchanged` o `rejected` con el motivo). El runner recorta cada texto a 16 000 caracteres.
5. Al terminar el motor, el runner sube los artefactos y, si la ejecución escribe y el motor terminó bien, trae su branch del sandbox y lo sube al remoto (ver [Branches y push](#branches-y-push)). Después **elimina el sandbox** y solo entonces informa el final. Un push rechazado deja la ejecución `failed` con `Push rechazado: <motivo>`.

**Prompt.** `buildRunPrompt` (`packages/core/src/prompt.ts`) arma: prompt de rol, la nota de la carpeta de artefactos, un aviso de que lo que sigue es un dato, y el pedido entre `<pedido>` y `</pedido>`. Las marcas que traiga el pedido se neutralizan para que no pueda cerrarlas. Esta función es la que hace cumplir la regla 1. A una ejecución que escribe le agrega, antes del pedido, en qué branch entrega su trabajo, que debe dejarlo en commits y que no haga push. A un paso de un flujo que declara una salida estructurada le agrega, también antes del pedido, la ruta de `salida.json` y el esquema. El prompt de rol va siempre primero, sin nada delante.

**Cancelar.** En cola pasa a `cancelled` en el acto. Con runner pasa a `cancelling`; el runner se entera en el siguiente latido o envío de eventos y elimina el sandbox con `sbx rm --force`, porque matar el `sbx exec` del host no detiene el proceso de dentro (el `exec` pendiente termina con código 137). Un runner no puede informar `cancelled` por su cuenta.

**Tiempo máximo.** Lo aplica el runner y cuenta desde que toma el trabajo, preparación incluida. Al vencer elimina el sandbox e informa `timed_out`.

**Cancelar o vencer con un push pendiente.** Mientras `git push` no haya empezado, detener la ejecución corta todo y no se sube nada. Un `git push` ya en marcha no se corta: mueve una sola referencia, entera o nada, y matarlo dejaría sin saber cuál de las dos. Termina, queda en su evento `push`, y la ejecución se informa `cancelled` o `timed_out`.

**Recuperación.** Cada 10 s el plano de control busca ejecuciones en manos de un runner que lleva 45 s sin latir, fue revocado o borrado, y las devuelve a la cola. Al tercer runner perdido la ejecución queda `failed`. Un runner que se registra acaba de arrancar: lo que tuviera asignado se recupera.

**Runner.** El sandbox se llama `cm-<id de la ejecución>`. Al arrancar elimina todo sandbox con prefijo `cm-`. Con `SIGTERM` devuelve lo que tenía sin gastar un intento (`release`); si le revocan el token (401 en el latido), elimina sus sandboxes y se detiene. No arranca solo: hoy se lanza con `pnpm runner` en una terminal (el servicio de launchd no se hizo).

**Artefactos.** Lo que el agente deje en `/home/agent/artifacts` se adjunta a la ejecución: hasta 20 archivos de 50 MiB, solo archivos normales (un enlace simbólico se omite), con las subcarpetas aplanadas en el nombre (`informes__resumen.md`). Si la ejecución se cancela o vence no hay artefactos. Si el plano de control no responde, el runner reintenta cada subida unos 20 s antes de seguir sin ella; el servidor acepta de nuevo el mismo archivo con el mismo nombre, y rechaza (409) uno distinto. En el servidor se guardan en `ARTIFACTS_DIR` (`/data/artifacts`, volumen `app-data`) con una clave `<ejecución>/<uuid>` que genera el servidor, y se sirven siempre como descarga (`content-disposition: attachment`). El tipo sale de la extensión (`contentTypeFor`): texto, Markdown, JSON, PDF, imagen (`png`, `jpg`, `gif`, `webp`) o video (`mp4`, `mov`, `webm`); nunca HTML ni SVG, y lo demás como bytes. La ruta atiende `Range` de un solo tramo, que un reproductor de video necesita. En un flujo, además, pueden pasar al sandbox de un paso posterior o subirse al hilo con una Entrega: ver [Archivos entre pasos](#tipos-de-paso).

**Relanzar** crea otra ejecución con el mismo agente, proyecto e instrucción, y con la versión **vigente** del agente, no la de la original. Si la original escribía, la nueva también, en un branch propio.

## Host del runner

### Preparación, una sola vez

```sh
brew trust docker/tap
brew install docker/tap/sbx
sbx login                      # OAuth de Docker en el navegador; sin él fallan sbx ls y sbx policy
sbx policy init deny-all       # la política más restrictiva
```

Credenciales de Claude (necesita terminal interactiva):

```sh
sbx run --name prueba          # abre Claude Code dentro del sandbox
# dentro: /login, completar el flujo, /exit
sbx secret ls                  # debe mostrar: (global) service anthropic (oauth configured)
```

Credenciales de Codex:

```sh
sbx secret set openai --oauth  # abre el navegador; expira si no se completa en unos minutos
sbx secret ls                  # debe mostrar: (global) service openai (oauth configured)
```

El login queda en el host como secreto global. El proxy de `sbx` inyecta las credenciales; el sandbox no las ve y el plano de control no las guarda. Es la credencial de todo proyecto sin perfil de IA; un proyecto con perfil usa la suya, registrada solo para el sandbox de cada ejecución (ver [Perfiles de IA por proyecto](#perfiles-de-ia-por-proyecto)). El login global no se toca nunca desde code-mill.

**Red.** Con `deny-all` cada sandbox solo alcanza al proveedor de su motor: `github.com`, `registry.npmjs.org` o `slack.com` devuelven 403. La lista de red de cada proyecto se agrega por sandbox y desaparece con él. `sbx policy log <nombre>` muestra lo permitido y lo bloqueado; es la herramienta para diagnosticar. El runner comprueba esa base al arrancar (`SbxDriver.assertNetworkDeniedByDefault`, con `sbx policy check network`) y no arranca si un host que nadie permite puede salir, o si no lo puede saber.

Versiones probadas: `sbx` v0.55.0, Claude Code 2.1.335, Codex 0.173.0. Dentro del sandbox el usuario es `agent` y su carpeta `/home/agent`.

**Lo que trae la imagen** (las dos): `git`, `bash`, `python3`, `jq`, `curl`, `rg`, `gh`, `make`, `tar`, `unzip` y `sudo` sin contraseña. No trae Node, npm, Java, Maven, Ruby ni compilador de C. `~/.local/bin` está en el `PATH` y es del usuario: lo que una ejecución instale ahí lo encuentran el motor y sus subagentes. Nada de lo instalado pasa a la ejecución siguiente.

### Driver `sbx`

`SbxDriver` (`packages/sandbox/src/sbx.ts`) es el único lugar que invoca `sbx`. Cada operación es un proceso lanzado sin shell, con los argumentos en lista y la entrada estándar cerrada.

| Operación | Comando |
|---|---|
| crear | `sbx --no-input create --no-progress --name <n> --clone --skills=off --memory <m> --cpus <c> <motor> <repo>` y, por cada host permitido, `sbx --no-input policy allow network --sandbox <n> <host>` |
| ejecutar | `sbx exec [--workdir <dir>] <n> -- <comando…>` |
| copiar | `sbx exec <n> -- mkdir -p <carpeta>` y `sbx cp <host> <n>:<ruta>`; hacia fuera, `sbx cp <n>:<ruta> <host>` |
| eliminar | `sbx --no-input rm --force <n>`; "not found" no es un error |
| listar | `sbx ls --json` (`name`, `status`, `created_at`, `last_used_at`…) |

- **Carpeta de evidencias** (trabajo añadido «Evidencias del host»): en un paso que la pide, `create` agrega después del repo un workspace extra de solo lectura, `<RUNNER_EVIDENCE_DIR>/<proyecto>:/home/agent/evidencias:ro` (sintaxis `PATH[:TARGET][:ro]` de `sbx create`). Lo mismo, en un proyecto con más de un repo, con la [carpeta de referencia](#carpeta-de-referencia): `<RUNNER_REFERENCE_DIR>/<proyecto>:/home/agent/referencia:ro`. Los dos pueden ir a la vez (probado con `sbx` v0.55.0). `SandboxSpec.readOnlyMounts` no admite montajes escribibles.
- `--skills=off` es necesario: sin él, `sbx` monta en solo lectura su propio almacén de skills y `sbx cp` no puede escribir ahí.
- `--memory` se fija siempre: sin él cada sandbox toma el 50 % de la RAM del host.
- `--clone` parte de un repo que ya existe en el host y deja en él un remoto `sandbox-<nombre>` (usa `sbx upload-pack`). El sandbox arranca en el branch que ese repo tiene activo y lo ve montado en solo lectura: un `git push` desde dentro falla. Con `git fetch sandbox-<nombre>` llegan al host los branches del agente; así trae el runner el de una ejecución que escribe. El remoto desaparece al eliminar el sandbox, pero deja referencias `refs/sandboxes/<nombre>/*` en el repo del host.
- El driver valida antes de llamar: nombre, memoria, CPU, hosts y rutas (absolutas y sin `:`, que `sbx cp` leería como `SANDBOX:RUTA`).
- Si tras eliminar un sandbox su `sbx exec` sigue vivo 10 s, se mata. `sbx exec` devuelve 125 si el sandbox no existe.
- Un sandbox inactivo se detiene solo a los pocos minutos; `sbx exec` lo vuelve a arrancar.
- La imagen ya trae los motores sin permisos (`bypassPermissions` en Claude, `approval_policy = "never"` en Codex).

### Espejo del repo

`RepoMirror` (`apps/runner/src/repo-mirror.ts`) es el único lugar que invoca `git`, y por tanto el único que hace push. Carpeta: `<RUNNER_WORK_DIR>/repos/<proyecto>-<huella>`, donde la huella es la de la URL o, si el proyecto tiene cuenta de git, la de la URL y la cuenta: la misma URL con dos cuentas no comparte espejo ni credenciales (sin cuenta, la carpeta es la de siempre). Todo lo que hace sobre un repo (actualizarlo y crear el sandbox, o subir un branch) va bajo una cola por repo. `git` corre con `protocol.ext.allow=never` y sin preguntar credenciales; URL, branches, rutas y prefijos se validan otra vez en el runner.

**Preparar.** La primera vez `git clone --branch <base> -- <url> <dir>`; después `fetch --prune origin`. Luego `checkout --force -B <branch> refs/remotes/origin/<origen>` y `clean -ffdx`. Sin branch de trabajo, `<branch>` y `<origen>` son el base. Con branch de trabajo, `<branch>` es ese y `<origen>` es él mismo si ya está en el remoto, o el base si todavía no. El branch de trabajo se rechaza aquí si no empieza por `code-mill/`, si es el base o si es un prohibido.

**Subir** (`deliver`, solo ejecuciones que escriben, con el sandbox vivo):

1. `git fetch --no-tags --refmap= -- sandbox-<nombre> +refs/heads/<branch>:refs/cm-incoming/<ejecución>`, con `fetch.fsckObjects=true`. Solo ese branch, a una referencia propia: nada de lo que el sandbox pueda mover decide qué se sube.
2. `fetch --prune origin` y la barrera 1 (abajo, en [Branches y push](#branches-y-push)).
3. `git -c core.hooksPath=<hooks> -c codemill.…=… push --no-follow-tags --recurse-submodules=no --no-signed -- origin <hash>:refs/heads/<branch>`.
4. Se borra `refs/cm-incoming/<ejecución>`, haya pasado lo que haya pasado.

La carpeta de trabajo del espejo no recibe nada directamente del sandbox. Sí puede contener trabajo de un agente cuando se prepara sobre un branch `code-mill/…` que ya está en el remoto: son archivos, y `git` en el host no ejecuta nada de ellos.

### Carpeta de referencia

(Varios repos por proyecto, fase R3; detalle en [`fases/multi-repo/R3-carpeta-de-referencia.md`](fases/multi-repo/R3-carpeta-de-referencia.md).) En el host del runner, `RUNNER_REFERENCE_DIR`: una subcarpeta por proyecto con una copia del branch base de cada repo del proyecto (`<proyecto>/<repo>/`), con su historia. No la llena una persona: la mantiene el runner.

- **Qué recibe cada ejecución.** El trabajo de agente lleva `referenceRepos`: todos los repos activos del proyecto, de trabajo o de referencia, menos aquel sobre el que trabaja la ejecución. De cada uno, nombre, URL, branch base y el nombre de su cuenta de git. Un proyecto con un solo repo no recibe nada y su prompt no cambia.
- **Sincronizar.** Antes de crear el sandbox, `runJob` valida otra vez cada dato (`checkReferenceRepo`, en `apps/runner/src/reference.ts`) y llama a `RepoMirror.syncReference` por cada repo: pone al día el espejo de ese repo (el mismo que usaría una ejecución sobre él, con la llave de su cuenta), y si la copia ya está en el commit del remoto no toca nada. Si cambió, arma la copia nueva en `<raíz>/.tmp/` con solo el branch base (`git clone --no-local --single-branch`: los objetos de otros branches que haya en el espejo no pasan), le pone como origen la URL del repo (no la ruta del espejo) y la cambia con `rename`. Cancelar la ejecución corta la sincronización. Ningún hook del repo corre en el host (`core.hooksPath=/dev/null`) y no se inicializan submódulos. Lo que haya en la carpeta del proyecto y ya no sea un repo suyo se borra.
- **Montar.** Solo `<raíz>/<proyecto>`, de solo lectura, en `/home/agent/referencia` (`SANDBOX_REFERENCE_DIR`), como un `ReadOnlyMount` más junto al de evidencias. Ningún tramo de la ruta puede ser un enlace simbólico.
- **Fallos.** Un repo que no se puede traer (red, perfil de git que el runner no tiene, branch que no existe) es un aviso en la ejecución; el agente sigue con la copia anterior o sin ella. Sin `RUNNER_REFERENCE_DIR`, la ejecución avisa y la carpeta queda vacía en el sandbox.
- **Prompt.** `buildRunPrompt` (`reference`) lista cada carpeta con su branch y dice que son de solo lectura, después del rol y antes del pedido; las dos vistas previas muestran lo mismo.

### Cuentas de git por proyecto

Cada repo de un proyecto puede nombrar una cuenta de git (`project_repos.git_account`; hasta la R1 era una sola por proyecto): solo el **nombre** de un perfil del runner, como `personal` o `banco` (minúsculas, números y guiones, empieza por letra, 32 como mucho; se valida en `core` y otra vez en el runner). Nulo es lo de siempre: la configuración de git del host. La credencial nunca pasa por el plano de control: el nombre viaja en el trabajo (de agente y de grabación) y la llave vive en el host del runner, en el archivo de `RUNNER_GIT_ACCOUNTS`:

```json
{ "accounts": { "personal": { "sshKey": "/Users/ana/.ssh/id_ed25519_personal" } } }
```

Se valida al arrancar (Zod estricto, ruta absoluta y sin caracteres de control, y la llave debe existir; no se lee); si el archivo no vale, el runner no arranca. Con cuenta, el espejo corre el `clone`, el `fetch` de `origin` y el `push` de ese proyecto con `GIT_SSH_COMMAND=ssh -i '<llave>' -o IdentitiesOnly=yes` (git lo pasa por `sh`: la ruta va entre comillas simples) y el resto del entorno del runner; los demás `git` no cambian. Las barreras del push son las mismas. Si el trabajo nombra un perfil que el runner no tiene, o la URL no es ssh, falla antes de tocar el espejo: sin clonar ni crear el sandbox.

**Solo con URL ssh.** Un perfil es una llave SSH: con una URL `https://` no tendría efecto, así que la combinación se rechaza (en `core` al crear, en el servidor con la fila completa al editar, porque la URL y la cuenta pueden cambiar por separado, en el panel con un aviso y otra vez en el runner) en vez de ignorar el perfil en silencio.

Límites: `IdentitiesOnly` no quita las `IdentityFile` que `~/.ssh/config` tenga para ese host; se ofrecen después de la del perfil. Una llave con frase necesita estar en el agente de SSH (no hay terminal para pedirla). Un runner anterior a este cambio no conoce el campo, lo descarta y usaría la config del host: hay que actualizar los runners antes de darle cuenta a un proyecto.

### Uso de las cuentas de IA (pasivo)

Los motores informan el límite de su suscripción durante una ejecución (Claude: `rate_limit_event`; Codex: solo un rechazo por límite). El adaptador lo convierte en un evento `rate_limit` (solo enumerados y números, `rateLimitPayloadSchema`) y `appendRunnerEvents` guarda lo último visto por cuenta, motor y ventana en `engine_usage`; una foto más vieja no pisa una nueva. No hay sondeo ni lectura de credenciales: el dato se actualiza solo cuando la cuenta trabaja. `GET /api/engine-usage` (superadmin) y la pantalla «Cuentas de IA» lo muestran con un letrero fijo que explica su origen. Ver `docs/guias/perfiles-ia.md`.

### Perfiles de IA por proyecto

Cada proyecto puede correr con su propia suscripción de Claude y de Codex (multi-proyecto M4; lo medido con `sbx`, en [`fases/multi-proyecto/M0-viabilidad.md`](fases/multi-proyecto/M0-viabilidad.md)). El proyecto nombra un perfil (`engine_profile`): solo el **nombre**, con la misma regla que la cuenta de git (`ENGINE_PROFILE_PATTERN`, en `core`). Nulo es lo de siempre: el login global del host. La credencial nunca pasa por el plano de control ni por la base: el nombre viaja en el trabajo de agente (una grabación no usa motor y no lo lleva) y la credencial vive en el host del runner, en el archivo de `RUNNER_ENGINE_PROFILES`:

```json
{
  "profiles": {
    "banco": {
      "anthropic": { "file": "/Users/ana/.code-mill/banco.anthropic" },
      "openai": { "file": "/Users/ana/.code-mill/banco.openai" }
    },
    "personal": { "anthropic": { "command": ["/usr/local/bin/mi-token", "personal"] } }
  }
}
```

- **Al arrancar** (`apps/runner/src/engine-profiles.ts`): Zod estricto, rutas absolutas, y de cada fuente se comprueba que exista sin leerla ni ejecutarla. Un archivo debe ser normal, 0600 y estar fuera de `RUNNER_WORK_DIR` y de `RUNNER_EVIDENCE_DIR` (lo que el runner monta o copia a un sandbox). Si algo no vale, el runner no arranca.
- **Servicio por motor** (`ENGINE_CREDENTIAL_SERVICES`): Claude usa `anthropic` y Codex `openai`. Un perfil sin fuente para el motor del agente **hace fallar la ejecución**, antes de crear el sandbox y sin caer al login global (decisión del 11 dic 2026: no gastar la suscripción de otro proyecto sin que nadie lo note); solo un proyecto sin perfil usa el login global. Lo sufren los agentes de sistema (`mejorador-de-skills`, `analista-de-corridas`, de Claude) en un proyecto cuyo perfil solo trae `openai`: el perfil debe traer también `anthropic`.
- **En cada ejecución** (`runJob`): antes de clonar o crear nada, el runner busca el perfil y lee la fuente (`readEngineCredential`: el archivo, o el programa sin shell, con los argumentos en lista y un entorno mínimo sin el token del runner). Si no tiene el perfil, el perfil no trae fuente para el servicio del motor o la fuente no se puede leer, la ejecución falla ahí, **sin sandbox**, con un mensaje que nombra el perfil. Con el sandbox ya creado registra la credencial con `sbx secret set <servicio> --sandbox <nombre>` y el valor por la entrada estándar (`SandboxDriver.setEngineCredential`): pisa al login global solo en ese sandbox y se queda en el proxy del host. No se usa `sbx secret set --command`: el runner decide cuándo se lee.
- **Limpieza**: `removeSandbox` llama a `clearSecrets` después de eliminar el sandbox y antes de informar el final, también si la ejecución falló, se canceló mientras se preparaba o el sandbox no llegó a existir (`sbx secret set --sandbox` vale para un sandbox inexistente y `sbx rm` no borra ese secreto). `clearSecrets` borra los secretos de servicio de ese sandbox con `sbx secret rm <servicio> --sandbox <nombre> --force` (sin `--force`, `sbx` imprime un prefijo del valor) y nunca los de alcance `global`. Al arrancar, el runner borra los que dejó uno muerto.
- **El valor no sale**: ni en argumentos, ni en eventos, ni en el registro del runner, ni en artefactos, ni en errores (los de la fuente y los de `sbx secret` no copian ninguna salida). En los eventos queda solo `perfil de IA: <nombre> (<servicio>)`.
- **Reclamo**: el runner declara los nombres de sus perfiles en cada reclamo y `claimRun` solo le da ejecuciones de proyectos sin perfil o con uno de esos. Una ejecución que ningún runner puede tomar **espera en cola sin vencer**: el primer runner con cupo que se la salta deja un evento `status` (`queued`) con el motivo («el runner X no tiene el perfil de IA «p»…»), una vez por estancia en la cola. El plano de control no sabe si otro runner lo tiene; se cancela a mano o se arregla el perfil.
- **Credencial rechazada**: si el motor falla y su error o su salida de error parecen un 401 (`looksLikeAuthFailure`, una heurística), la ejecución falla con «El motor rechazó la credencial del perfil de IA «p» (servicio)…», sin repetir el texto del motor. Una credencial de suscripción caduca: se renueva reescribiendo el archivo (o con un `command` que la obtenga) y vale desde la siguiente ejecución, sin reiniciar. Guía: [`guias/perfiles-ia.md`](guias/perfiles-ia.md).

Límites: OAuth por perfil no es viable con `sbx` v0.55.0 (solo hay un login global); sirve un token o clave por la entrada estándar. Con Codex funcionó una credencial de suscripción de ChatGPT; una API key de plataforma no está probada. Lo que falta probar con credenciales reales está en [`fases/multi-proyecto/M4-perfiles-ia.md`](fases/multi-proyecto/M4-perfiles-ia.md). Un runner anterior a este cambio no declara perfiles ni conoce el campo: no recibe ejecuciones de proyectos con perfil.

### Adaptadores de motores

| | Claude | Codex |
|---|---|---|
| Comando | `claude --print --output-format stream-json --verbose --dangerously-skip-permissions --strict-mcp-config [--disallowedTools=<a,b>] --model <m> --max-turns <n> -- <prompt>` | `codex exec --json --dangerously-bypass-approvals-and-sandbox -c mcp_servers.mcp-gateway.enabled=false --model <m> -- <prompt>` |
| Skills | `/home/agent/.claude/skills/<skill>` | `/home/agent/.agents/skills/<skill>` |
| Resultado | evento `result` del motor | el último mensaje del agente, al llegar `turn.completed` |
| Fallo | `result` con error (incluye máximo de turnos), sin `result`, o código de salida ≠ 0 | `turn.failed`, turno sin completar, o código de salida ≠ 0; un evento `error` suelto ("Reconnecting…") no es fallo |
| Costo | `total_cost_usd` | no lo informa |
| Turnos máximos | `--max-turns` | no tiene; solo aplica el tiempo máximo |
| Se ve la skill | `tool_use` de `Skill` con el nombre | `tool_use` de `shell` que lee su `SKILL.md` |

`--verbose` es obligatorio con `stream-json`. Los dos motores aceptan `--` antes del prompt, así un pedido que empiece con guion no se lee como opción. Con el modelo `default` no se pasa `--model`.

**Motores sin MCP.** Sin esas opciones el sandbox no queda aislado de las cuentas del host, y esto se comprobó en la fase 13:

- El login de Claude del host le da a Claude Code, dentro del sandbox, los conectores de esa cuenta de claude.ai. En el equipo de pruebas eran conectores de correo, documentos, calendario y diseño: 94 herramientas `mcp__…`, que el motor podía llamar con permisos omitidos. Pasan por `api.anthropic.com`, así que la lista de red no las frena. `--strict-mcp-config` sin `--mcp-config` deja cero servidores; también ignora un `.mcp.json` del repo.
- `sbx` configura en los dos motores una pasarela MCP del host (`mcp-gateway`), con herramientas para buscar y agregar servidores. En Claude la quita la misma opción; en Codex, `-c mcp_servers.mcp-gateway.enabled=false`. Codex no recibe conectores de la cuenta.

**APIs externas y parámetros por agente (Claude y Codex).** Una versión de agente puede declarar hasta 5 APIs (`agent_versions.external_apis`: nombre, host exacto, encabezado, secreto por id, variable de entorno y la skill de esa versión que la usa) y parámetros no secretos (`agent_versions.parameters`), que `buildRunPrompt` pone en un bloque después del rol. Al reclamar, el servidor entrega al runner el valor de cada secreto (`resolveExternalApis`); el runner, con el sandbox ya creado, genera un marcador `cm-api-<32 hex>` por API, registra el valor con `sbx secret set-custom --sandbox … --value-stdin` (`SandboxDriver.setSecret`) y pasa `VARIABLE=<marcador>` solo al comando del motor (`sbx exec -e`). El proxy de `sbx` cambia el marcador por el valor en ese encabezado y hacia ese host, y lo quita de una respuesta que lo repita. Al terminar, después de eliminar el sandbox y antes de informar el final, el runner borra los secretos de ese sandbox (`clearSecrets`): eliminar el sandbox los borra si existía, pero uno registrado para un sandbox que no llegó a existir se quedaría. Al arrancar, el runner borra los que dejó uno muerto. La skill de una API es informativa: no limita quién la usa dentro del sandbox. `set-custom` es experimental en `sbx` (probado con la 0.55).

**MCP por agente (solo Claude, remotos).** `--strict-mcp-config` no se quita nunca: con él solo se cargan los servidores de `--mcp-config`, que un agente sin MCP no pasa, y siguen apagados los conectores de la cuenta del host, la pasarela de `sbx` y el `.mcp.json` del repo. Una versión de agente puede declarar servidores `http` o `sse` (`agent_versions.mcp_servers`: nombre, URL https, encabezados que citan un secreto por id y herramientas bloqueadas). No hay `stdio` (la imagen no trae Node y sería ejecución arbitraria con permisos omitidos) ni Codex (no tiene `--strict` y la sintaxis de sus encabezados no está verificada: el plano de control rechaza guardar MCP en un agente Codex). El adaptador pasa `--mcp-config=<archivo>`, un solo argumento, y las herramientas bloqueadas de cada servidor como `mcp__<servidor>__<herramienta>` dentro de `--disallowedTools`; con permisos omitidos no existe una lista de permitidas, solo de bloqueadas.

**Excepción acotada a la regla 5.** Un MCP con token necesita que el motor lo tenga dentro del sandbox. El valor sigue cifrado como cualquier secreto y la API y el panel solo ven la referencia. El servidor lo descifra al reclamar el trabajo (`resolveMcpServers`, `runs/service.ts`) y viaja únicamente al runner autenticado, que lo escribe en un archivo 0600 (`SANDBOX_MCP_CONFIG_PATH`, fuera del repo y de los artefactos) y nunca en un argumento, evento o registro. Un motor con permisos omitidos puede leerlo y enviarlo a cualquier host permitido: usa tokens de mínimo alcance y bloquea las herramientas que no deba usar. El host de cada servidor debe estar en la lista de red del proyecto: se comprueba al crear la ejecución (409 con el host que falta) y no se amplía en silencio. Los argumentos y resultados de las herramientas MCP quedan en `run_events`, visibles en el panel. Si un secreto desaparece antes de reclamar, esa ejecución falla con el motivo y no atasca la cola; borrar un secreto se bloquea solo si la versión vigente de un agente lo usa.

**Herramientas bloqueadas por agente.** Claude Code conserva dentro del sandbox herramientas propias que actúan con la cuenta del host o salen por el proveedor (`WebSearch`, `WebFetch`, `RemoteTrigger`, `CronCreate`, `Workflow`, `PushNotification`, `DesignSync`). Cada versión de agente lleva su lista de herramientas bloqueadas (`disallowed_tools`), que el admin elige en el panel; vacía, que es lo que tienen las versiones anteriores, todo sigue permitido. El adaptador de Claude la pasa como un solo argumento, `--disallowedTools=<a,b>`: la opción admite varios valores seguidos y, sin `=`, se comería el argumento siguiente. Los nombres se validan en `core` (letras, números y guion bajo: nada que se lea como opción, como lista ni como regla con patrón) y otra vez en el adaptador. Las herramientas bloqueadas no aparecen en la lista `tools` del primer evento de Claude, que el adaptador deja en el log y `pnpm test:sbx` comprueba. `codex exec` (0.172) no tiene una lista equivalente por nombre: solo enciende o apaga características enteras (`--enable`/`--disable <feature>`, es decir `-c features.<nombre>=…`), que no son herramientas, y no tiene la opción `--search` del `codex` interactivo. Por eso el adaptador de Codex ignora la lista y el panel dice que solo aplica a Claude. Ver [Riesgos conocidos](#riesgos-conocidos).

### Capacidad medida (Mac de 32 GB, 10 núcleos)

| Medida | Valor |
|---|---|
| Crear el primer sandbox de un motor (descarga la imagen) | 50 a 60 s |
| Crear un sandbox con la imagen ya descargada | 5 s |
| Eliminar con `sbx rm --force` | Menos de 1 s |
| Memoria en el host por sandbox | 0,6 a 1,6 GB según uso |
| Disco de las dos imágenes | 3,2 GB |

Se probaron 5 sandboxes a la vez con 4 GB y 2 CPU cada uno. De ahí salen la concurrencia inicial de 4 y el máximo recomendado de 6 para este equipo.

## Slack hoy

- Una app por agente, en Socket Mode. Si dos agentes (del mismo proyecto o de dos: cada proyecto guarda sus secretos) tienen el mismo token de bot o de app, el gestor de listeners conecta solo al más antiguo y deja al otro en estado `error` con un texto fijo que no nombra al primero ni a su proyecto (`DUPLICATE_TOKENS_ERROR`, `slack/manager.ts`); se decide en cada sincronización, con los valores ya descifrados, así que cubre asignar los secretos, rotarlos y activar el agente. El panel genera el manifiesto (7 permisos, entre ellos `files:write` y, desde los ajustes tras las pruebas de la 0.1, `users:read`, para mostrar en el panel el nombre de quien responde una Pregunta; 3 eventos; interactividad activada desde la fase 17, para los botones de una Pregunta). Los pasos están en [guias/alta-de-agente.md](guias/alta-de-agente.md).
- Slack entrega cada mención dos veces (`message` y `app_mention`). Se atiende `app_mention`; de `message`, solo las respuestas de un hilo sin mención.
- Orden de las comprobaciones: mensaje de una persona → `event_id` no visto → canal asociado a un proyecto → usuario permitido → agente del mismo proyecto que el canal. Lo no permitido se ignora sin responder. Desde la M3 de multi-proyecto, el agente que es de otro proyecto que el canal no lanza nada y queda en el log, y solo ante `app_mention` se dice en el hilo con un texto fijo armado en `core/src/slack.ts`, que no nombra ningún proyecto. Ese agente solo sigue atendiendo lo que ya tenga vivo en el hilo (cancelar, responder una pregunta), que es el caso de una corrida anterior a multi-proyecto cuyo agente de cara quedó en otro proyecto.
- Una respuesta en un hilo lleva como contexto los últimos 20 mensajes, de hasta 3 000 caracteres cada uno, sin los avisos del agente (los que empiezan por ⚙️). Viaja dentro de `<pedido>`.
- El final se publica por sondeo: cada 2 s se buscan ejecuciones de Slack terminadas y sin `slack_reported_at`. Se marca antes de publicar y se desmarca si Slack falla; se deja de intentar una hora después. Se publica el **último** `result` y hasta 10 artefactos como archivos. Los enlaces al panel llevan el proyecto de la ejecución (`<PANEL_URL>/p/<proyecto>/ejecuciones/<id>`, `runUrl` y `flowRunUrl`); los mensajes publicados antes de multi-proyecto, sin proyecto, los sigue abriendo el panel.
- Papel actual de los agentes: `agente-question` responde sin modificar nada (skill `explorar-repo`). `agente-fabric` existe solo en la base de pruebas, con una skill `entregar-parche` que deja un `.patch` como artefacto; fue una prueba y la 0.1 lo reemplaza por un flujo con push.

## Sesión y acceso al panel

Cookie `codemill_session` (`HttpOnly`, `SameSite=Lax`, y `Secure` salvo en `localhost`); en la base queda su SHA-256. La sesión no se renueva con el uso. Todos los fallos de inicio de sesión responden el mismo 401; hay un límite en memoria de 5 fallos por correo y 30 por dirección cada 15 minutos, y después 429. Las reglas de CSRF y auditoría están en `CLAUDE.md`.

**Acceso por proyecto (multi-proyecto, M2).** La API tiene dos clases de rutas y el único punto de control (`installAccessControl`) las distingue por su URL:

- **Globales:** `/api/auth/*`, `/api/projects`, `/api/users`, `/api/runners`, `/api/settings` y el protocolo del runner. Declaran `public`, `runner`, `lector` (cualquier sesión) o `superadmin`. Crear, editar o desactivar un proyecto, los usuarios, los runners y los ajustes son de `superadmin`. `GET /api/projects` devuelve solo los proyectos de quien llama (todos, a un superadmin). Runners, concurrencia y pausa son globales.
- **De un proyecto:** todo lo demás cuelga de `/api/p/:projectId/...` (agentes, skills, flujos, secretos, ejecuciones, corridas, tablero, informe de corrida, mejora de skills, `mcp/check`, miembros, auditoría, el clonado (`clone`) y, desde la M3, los canales y usuarios de Slack del proyecto: `slack-channels` y `slack-users`, del `admin` del proyecto) y declara el rol mínimo **dentro de ese proyecto**. El control resuelve la membresía (`project_members`) y deja el proyecto y el rol efectivo en la petición (`requireProject`); un superadmin cuenta como `admin` en todos sin ser miembro. Quien no es miembro recibe el mismo 404 que con un proyecto que no existe o un id mal formado; con membresía y rol insuficiente, 403. El orden es: sesión (401), CSRF (403), membresía (404), rol (403).

El servidor no arranca si una ruta global declara `operador` o `admin`, o una de proyecto declara otra cosa que un rol. Dentro de una ruta de proyecto, toda consulta se acota con `inProject` (`apps/server/src/projects/scope.ts`): un id de otro proyecto, en la URL o en el cuerpo (una skill, un secreto, un flujo o un agente citados), responde igual que uno que no existe. Los secretos citados en los MCP y las APIs de una versión de agente se comprueban contra el proyecto del agente al guardarla: es lo que impide que un secreto de otro proyecto llegue a un sandbox. Al último miembro `admin` de un proyecto no se le puede quitar ni bajar el rol (un proyecto recién creado nace sin miembros: lo administra un superadmin hasta que se le agregue uno), y el sistema conserva al menos un superadmin activo.

**Miembros (multi-proyecto, M6).** `GET`, `POST`, `PUT …/:userId` y `DELETE …/:userId` sobre `/api/p/:projectId/members`, los cuatro del `admin` del proyecto y auditados (`member.add`, `member.change_role`, `member.remove`). Un admin de proyecto no ve la lista global de usuarios (`GET /api/users` es de superadmin), así que agrega a alguien por el **correo exacto de una cuenta que ya existe** (`POST`, sin distinguir mayúsculas, como el inicio de sesión): no hay búsqueda ni autocompletado, y no se crean cuentas desde ahí. Si nadie tiene ese correo responde 404 y lo dice; no se disimula con una respuesta uniforme porque quien agrega ve después en la lista de miembros si la persona entró. El residuo aceptado: un admin de proyecto puede confirmar si una dirección concreta tiene cuenta, una por petición y nunca el directorio. A quien ya es miembro el `POST` no le cambia el rol (409): eso es el `PUT`, que protege al último admin.

**Clonar entre proyectos (multi-proyecto, M6).** `POST /api/p/:projectId/clone`, en el proyecto **destino** y de su `admin`, con el origen y los ids elegidos en el cuerpo (`cloneProjectRequestSchema`, `core/src/clone.ts`; lógica en `apps/server/src/projects/clone.ts`). Es la única ruta que lee dos proyectos: el del origen se comprueba en el manejador con la misma consulta que usa el punto de control (`findProjectAccess`, exportada de `access-control.ts`). Del origen basta ser miembro con cualquier rol (lo que se copia es lo que un lector ya ve); un origen ajeno, uno que no existe y un id mal formado responden el mismo 404. Reglas:

- Copia la **versión vigente** de las skills, los agentes y los flujos elegidos, sin su historial, y siempre por `saveSkill`, `createAgent` / `addAgentVersion` y `saveFlow`: mismas validaciones y la misma auditoría, en el destino, con `details.source = 'clone'` y el id del proyecto de origen, más una entrada `project.clone` con el resumen.
- Orden fijo (skills, agentes, flujos) y referencias **por nombre** en el destino: las skills de un agente, la skill de una API externa y los agentes que cita un flujo. Si falta alguna, ese elemento falla con un mensaje que la nombra; no se copia nada que no se haya elegido. El fallo de un elemento no deshace los demás (cada uno va en su punto de guardado).
- **Nombre repetido.** Lo que ya existe en el destino no se toca y se informa como `conflict`. Con `ifExists: 'new-version'` se le agrega una versión con lo del origen; si ya era igual, `unchanged` y no hay versión.
- **Nunca un secreto**, ni su valor ni su referencia: los tokens de Slack no se copian; un servidor MCP pierde sus encabezados, o se omite entero si su tipo exige uno (`atlassian`); una API externa se omite, porque no se guarda sin secreto. La única referencia que sobrevive es la que el agente **del destino** ya tenía para lo mismo: un servidor con ese nombre, esa URL y ese encabezado, o una API con ese nombre, ese host y ese encabezado. Si el origen apunta a otro sitio, se quita y se avisa: un secreto del destino no cambia de destinatario por un clonado. Detrás está la segunda barrera de siempre: `insertAgentVersion` rechaza un secreto que no sea del proyecto.
- Una skill fijada en una versión queda en "la última" (los números de versión del destino no son los del origen); el flujo asignado al agente y su estado activo no se copian.
- La respuesta dice, por elemento, qué pasó (`created`, `new_version`, `conflict`, `unchanged`, `failed`) y **qué falta configurar** (`pending`), sin el nombre ni el valor de ningún secreto del origen; también avisa de un host de MCP que falte en la red del destino.

No hay una manera de **compartir** una skill o un secreto entre dos proyectos: cada uno tiene su copia, y un cambio posterior en el origen no llega al destino hasta volver a clonar.

**Servicios con alcance de proyecto (multi-proyecto, M3).** Lo anterior protege las rutas; esto, lo que corre sin una ruta delante (Slack, el motor de flujos, el reclamo del runner):

- **Crear.** `createRun`, `createRecordingRun` y `createFlowRun` buscan el agente dentro del proyecto de la ejecución (también el agente de cara de una corrida nueva, que la base ya no impide) y comprueban que las versiones ya resueltas y el paso del flujo sean de ese proyecto. Uno de otro proyecto responde el mismo `HttpError` que uno que no existe; nunca decide una clave foránea.
- **Reclamar.** La cola es global, así que un cruce no puede lanzar: el trabajo une el agente y las skills con el proyecto de la ejecución y, si algo no es suyo, la ejecución se cierra como fallida con el motivo y la cola sigue. Los secretos de MCP y de APIs externas se leen con `readSecretValue`, que exige el proyecto: uno de otro proyecto es uno que no existe. La ruta de insumos del runner solo sirve artefactos de ejecuciones del mismo proyecto.
- **Agentes de sistema.** `mejorador-de-skills` y `analista-de-corridas` se buscan por nombre en el proyecto de la ejecución, así que cada proyecto tiene los suyos, con su copia de las skills que usan (nada se comparte entre dos proyectos). Los crea `bootstrapProject` (`apps/server/src/projects/bootstrap.ts`) a partir de `seeds/`, por `saveSkill` y `createAgent`, con auditoría: al crear un proyecto (en la misma transacción, a nombre de quien lo crea) y, para los proyectos activos que ya existían, al arrancar el servidor (sin actor). Es idempotente: solo crea lo que falta, no pisa ni versiona un agente que ya existe y usa tal cual una skill del proyecto que ya tenga ese nombre. También lo corre reactivar un proyecto (`PATCH /api/projects/:id` con `active: true`), porque el arranque no atiende a los inactivos. Necesita `SEEDS_DIR`; sin esa carpeta, un proyecto nace vacío. Como se buscan por nombre, un agente de sistema renombrado deja de encontrarse y el siguiente arranque crea otro con el nombre original; uno desactivado no se vuelve a crear, y la mejora de skills o el informe de corrida responden 409 «Falta el agente … en este proyecto o está inactivo». El resto de `seeds/` (los agentes y skills de ejemplo) entra solo de dos maneras: al arrancar sobre una base sin proyectos, skills ni agentes, o con `pnpm db:seed --project <nombre>` (o `SEED_PROJECT`), que carga lo que falte en ese proyecto; los agentes con MCP o APIs no están en `seeds/` porque citan secretos, y entre proyectos se llevan clonándolos.
- **Slack.** Un listener por agente, como antes. El proyecto de una mención lo pone el canal y el agente tiene que ser de ese proyecto (ver «Slack hoy»). Los tokens de un agente se leen en su propio proyecto. Un botón de una pregunta solo vale si el canal sigue asociado al proyecto del flujo.

## Panel web

**Proyecto actual (multi-proyecto, M5).** El panel trabaja siempre con un proyecto, el del selector de la barra superior, que ofrece los proyectos de la sesión (`projects` de `GET /api/auth/session`; un superadmin, todos). Hay dos clases de pantallas, declaradas en `packages/core/src/access.ts`:

- **De proyecto** (`PROJECT_SECTIONS`), en `/p/<proyecto>/<sección>`: Tablero, Ejecuciones, Agentes, Flujos, Skills, Secretos, Miembros (estas dos, solo del `admin`) y Ajustes del proyecto. El rol mínimo de cada una se mira contra el rol de la persona **en ese proyecto**. Todo lo que piden va a `/api/p/<proyecto>/…`, y sus claves de TanStack Query llevan el proyecto, así que cambiar de proyecto cambia todos los datos y no mezcla cachés. Cambiar de proyecto lleva al listado de la misma pantalla y monta su contenido de cero (un borrador o un log en vivo no pasan de un proyecto a otro).
- **Globales** (`GLOBAL_SECTIONS`), en `/<sección>`, solo para un superadmin: Proyectos (la lista de todos y crear uno), Usuarios, Runners y Ajustes globales (concurrencia y pausa). En ellas el proyecto actual sigue siendo el último que se abrió, que el navegador recuerda (`localStorage`, `code-mill-project`).

Un proyecto que no existe o al que la persona no tiene acceso son lo mismo para el panel, como para la API: la dirección lleva al primero disponible. Quien no tiene ningún proyecto ve un aviso y ninguna pantalla. Las direcciones de antes de multi-proyecto (`/agentes/<id>`, `/tablero`…) llevan a su equivalente en el proyecto actual; las de una ejecución o de una corrida sin proyecto (`/ejecuciones/<id>`, `/ejecuciones/flujos/<id>`), que son las que el servidor publicaba en Slack antes de la M6 y siguen en los hilos viejos, se buscan en los proyectos de la persona (los mensajes nuevos ya llevan `/p/<proyecto>/…`). `/proyectos`, para quien no es superadmin, lleva a los canales de Slack de los ajustes de su proyecto. Esa lógica vive en `apps/web/src/lib/project-routes.ts`, sin React.

**Ajustes del proyecto** reúne lo que antes era la ficha de un proyecto: los datos (red, perfil de IA, autor) y activar o desactivar, que guarda la ruta global `PATCH /api/projects/:id`, y la pestaña «Repos» (`ProjectRepos.tsx`: la lista de repos con su uso, URL, branch base, barreras del push y cuenta de git; agregar, editar, desactivar y elegir el principal por `/api/projects/:id/repos`), todo de superadmin (los demás lo ven de solo lectura); y los canales y usuarios de Slack, que cambia el `admin` del proyecto. El `admin` tiene además la pestaña «Traer de otro proyecto» (`CloneFromProject.tsx`; lo que hace el formulario, en `apps/web/src/lib/clone.ts`): elige como origen otro proyecto suyo, marca skills, agentes y flujos (que se leen con las rutas de siempre del origen), decide qué hacer con los nombres repetidos y ve el resultado y lo que falta configurar.

**Miembros** (`MembersPage.tsx`, del `admin` del proyecto): la lista con el rol de cada quien, agregar por correo, cambiar el rol y quitar; al último admin no se le ofrece bajarse ni quitarse (quien lo impide es la API). **Usuarios** (global, superadmin) crea cuentas, marca superadmin y desactiva; una cuenta nueva no tiene proyectos hasta que alguien la agrega en Miembros.

- Tablero: ejecuciones activas, cola, estado de runners, pausa general.
- Ejecuciones: lista con filtros; detalle con log en vivo (SSE), artefactos, el branch de trabajo con botón de copiar, cancelar y relanzar. "Nueva ejecución" lanza el flujo si el agente tiene uno. Las ejecuciones de flujo tienen su lista y su vista (`/ejecuciones/flujos`): cada paso con su estado, su salida, sus archivos (imágenes y video con vista previa en `<img>` y `<video>`; el resto, para descargar) y el enlace a su ejecución, el costo total, el branch, la bitácora y cancelar. La vista se refresca por sondeo cada 2 s.
- Agentes: crear, editar, activar, historial de versiones, asistente de conexión con Slack y selector de flujo.
- Flujos: lista, historial de versiones con comparación paso por paso (qué pasos se agregaron o quitaron, qué campos cambiaron) y el diseñador (fase 22): un formulario con la lista de pasos (agregar, duplicar, subir, bajar, quitar) y el formulario del paso abierto, uno por tipo; los destinos de cada paso y de cada rama se eligen de los pasos que existen, la salida de un Agente se arma por campos (tipo, valores posibles, obligatorio) y los insumos ofrecen solo los pasos que corren antes y que dejan salida o archivos. El validador de `core` corre en cada cambio y cada problema se muestra junto a su campo; con problemas no se guarda. Vista previa de cada paso con datos de ejemplo: el prompt completo de un Agente o una Revisión (lo arma el servidor con las mismas funciones que la ejecución: `GET /api/p/:projectId/flows/:id/steps/:key/preview` para la versión guardada y `POST /api/p/:projectId/flows/preview`, de `admin`, para un borrador con cambios) y el mensaje de una Pregunta o una Entrega (`buildFlowQuestionText` y `buildFlowDeliveryText`, de `core`, las mismas del motor). El JSON queda como vista avanzada, para importar, copiar y pegar; exportar sigue saliendo del servidor.
- Gráfico de un flujo (fase 23), de solo lectura y generado de la misma definición: en el diseñador, junto al formulario (con la lista de pasos como alternativa; pulsar una caja abre su paso), y en la vista de una ejecución de flujo, encima de la tabla de pasos (cada caja lleva a su fila). Es un diagrama de procesos por niveles, de arriba abajo, con Inicio y Fin: cada tipo de paso con su forma (Agente rectángulo, Revisión subproceso, Condición rombo, Pregunta hexágono, Grabación paralelogramo, Entrega documento) y su icono, el motor de los pasos con agente (logo dibujado en el panel y su nombre), el valor de cada rama sobre su flecha y la vuelta de cada Revisión como flecha de retorno con su máximo. La disposición la calcula el panel sin librerías (`apps/web/src/lib/flow-graph.ts`). En una ejecución, cada caja lleva el estado de su paso (el mismo `StepStatusBadge` de la tabla), sus vueltas, y el camino recorrido se resalta; se actualiza con el sondeo de la vista. La definición sale de `GET /api/p/:projectId/flows/:id/versions/:version` (la versión que corrió) y el motor de cada paso, de `engine` en la vista de la ejecución de flujo: el de la versión del agente que se resolvió, no el vigente. Zoom, minimapa, exportar como imagen y editar en el gráfico quedan fuera.
- Skills: editor de `SKILL.md`, archivos, versiones, a qué agentes está asignada.
- Secretos y Ajustes del proyecto; y, globales, Proyectos, Usuarios, Runners (desde la fase 20, «graba (simulador)» en los que tienen cupo de grabación) y Ajustes globales.
- Una grabación aparece en Ejecuciones como «Grabación», con su prueba en lugar de agente, motor y versiones, y sin «Relanzar» (se repite relanzando su flujo).

## Flujos (0.1)

> Diseño aprobado. Cada parte llega con la fase que se indica en [fases/README.md](fases/README.md). Ya está programado lo de la fase 12 ([Branches y push](#branches-y-push) y las columnas de `projects` y `runs` que usa), lo de la fase 14 (las tablas `flows` y `flow_versions`, `agents.flow_id`, la [definición de un flujo y su validador](#tipos-de-paso) y la pantalla Flujos) lo de la fase 15: [el motor](#el-motor), con los pasos Agente y Condición, la salida estructurada y la vista de una ejecución de flujo; lo de la fase 16: [los flujos desde Slack](#slack-en-la-01) y el paso Entrega de texto y de branch; lo de la fase 17: el paso Pregunta, con sus botones en el hilo; lo de la fase 18: el paso Revisión, con sus vueltas; lo de la fase 19: los [archivos entre pasos](#tipos-de-paso) y la Entrega de archivos; lo de la fase 20: la [Grabación en el host](#grabación-en-el-host) del branch base; lo de la fase 21: la Grabación del branch del requerimiento, con el bundle generado en el sandbox y la pregunta cuando cambia lo nativo; y lo de la fase 22: el diseñador por formulario (ver [Panel web](#panel-web)); y lo de la fase 23: el gráfico del flujo, en el diseñador y en una ejecución. **Un flujo se lanza desde el panel, la API o mencionando en Slack a un agente que lo tiene asignado.**

### La idea

Dos agentes de cara a Slack (`agente-question` para ayuda, `agente-fabric` para desarrollo) conversan con la persona. Detrás hay **agentes de fondo**, sin Slack, que solo corren como pasos de un flujo. La salida de un paso es el insumo de los siguientes. La fábrica no trae flujos programados: se diseñan desde el panel.

Un agente de cara puede tener un flujo asignado. Sin flujo se comporta como hoy.

### Decisiones tomadas

1. **El flujo orquesta.** Si el proyecto trae sus propias skills orquestadoras, el flujo de code-mill las reemplaza: cada paso invoca **un** agente o skill del proyecto. Las aprobaciones entre etapas pasan a ser pasos Revisión y Pregunta.
2. **La grabación corre en el simulador de iOS.**
3. **El push reemplaza al parche.** El push existe solo en ejecuciones marcadas "escribe". La skill `entregar-parche` deja de usarse.
4. **Si el branch del agente cambia lo nativo, el flujo pregunta** en Slack si se compila en el host o se entrega sin video.

### Modelo de datos

| Tabla | Qué cambia |
|---|---|
| `projects` | **Hecho (fase 12).** (Desde la R1 de varios repos, las columnas del repo que cita esta fila viven en `project_repos`.) `default_branch` es el **branch base**. Nuevas: `forbidden_branches`, `protected_paths` (por defecto `.github/`) y `forbidden_commit_prefixes`. El prefijo `code-mill/` es una constante de `core` (`WORK_BRANCH_PREFIX`), no se configura. |
| `flows` | **Hecho (fase 14).** `name` único (minúsculas, números y guiones), `description`, `active`. No se borran: se desactivan. Uno inactivo no se puede asignar; los agentes que ya lo tenían lo conservan. |
| `flow_versions` | **Hecho (fase 14).** `flow_id`, `version`, `definition` (JSON, guardada con sus valores por defecto ya puestos), autor. Inmutables; la vigente es la de número mayor. Toda versión nace en una sola función, `saveFlow` (`apps/server/src/flows/definitions.ts`), que valida, responde 409 si no hay cambios y audita. |
| `agents` | **Hecho (fase 14).** `flow_id`, nulo o un flujo. No versionado, auditado (`agent.flow_assign`, `agent.flow_unassign`). Se cambia con `PATCH /api/p/:projectId/agents/:id`. |
| `flow_runs` | **Hecho (fases 15 y 16).** Flujo y versión (clave foránea compuesta), agente de cara, proyecto, origen, pedido, quién lo lanzó, `status`, `branch_name`, `resolved` (versión exacta de cada agente y skill, resuelta al crear), `cost_usd`, `max_cost_usd`, `deadline_at`, `error`. Desde la fase 16: `slack_channel_id`, `slack_thread_ts`, `slack_user_id`, `slack_reported_at` y el índice único parcial de un flujo activo por canal, hilo y agente de cara. La base exige el hilo completo, y que todo flujo de origen `slack` lo tenga. |
| `flow_run_steps` | **Hecho (fases 15 a 18).** `flow_run_id`, `step_key`, `iteration`, `type`, `status`, `run_id` (nulo si el paso no usa runner), `input`, `output`, `error` y, desde la fase 16, `slack_reported_at` (cuándo se publicó en el hilo su entrega, su fallo o el cierre de su pregunta). Un paso solo tiene fila desde que arranca, y una por vuelta: desde la fase 18, una Revisión y su autor repiten la clave con otra `iteration`; la vuelta de un autor guarda en `input.review` las observaciones que recibió, y la pregunta que una Revisión abre al llegar a su máximo es una fila de tipo `question` con la clave de la Revisión. Desde la fase 17, para una Pregunta: `waiting_until` (hasta cuándo espera; la base lo exige mientras esté abierta), `slack_asked_at` y `slack_message_ts` (cuándo se publicó y qué mensaje lleva los botones) y `answered_by_slack_user_id`; desde los ajustes tras las pruebas de la 0.1, también `answered_by_slack_user_name` (el nombre que dio Slack, si lo dio). La pregunta ya armada y sus opciones van en `input`; la respuesta, en `output` (`respuesta` y `via`: `button`, `text` o `default`). Desde la fase 19, un paso que recibe archivos guarda en `input.files` cuáles (el id del artefacto, su nombre y su tamaño, por paso de origen), y una Entrega de archivos abierta usa dos de las columnas de la Pregunta, sin migración: `waiting_until` (hasta cuándo espera a Slack) y `slack_asked_at` (la subida está en marcha); lo que entrega va en `input` y, publicado, en `output`. |
| `flow_run_events` | **Hecho (fase 15).** Bitácora del flujo: cambios de estado del flujo (`status`) y de cada paso (`step`). Desde la fase 17, el evento que cierra una Pregunta lleva la respuesta, cómo llegó y el usuario de Slack que la dio. Desde la fase 18, los de un paso llevan la vuelta (`iteration`, a partir de la segunda) y el que cierra una Revisión, su veredicto. El push queda en los eventos de la ejecución del paso. |
| `runs` | `repo_access` (`read` \| `write`) y `work_branch` ya existen (fase 12); `flow_run_step_id` y `output` (JSON), desde la fase 15. **Hecho (fase 20):** `kind` (`agent` \| `recording`) y `recording_test`; `agent_id` y `agent_version_id` admiten nulo, solo en una grabación (`runs_kind_shape`). **Hecho (fase 21):** una grabación puede llevar `work_branch`, el branch del requerimiento que graba (migración `0011_grabacion_branch`). Las ejecuciones de un flujo no llevan columnas de Slack (lo impone la base): quien publica es el flujo. Por eso la regla "lo de origen `slack` tiene hilo" exime a las que son paso de un flujo, que heredan el origen. |
| `runners` | **Hecho (fase 20).** `recording_capacity` (0 o 1): ese host tiene el simulador. Lo declara el runner al registrarse. |

Un agente de fondo no necesita nada nuevo: es un agente sin tokens de Slack.

### Tipos de paso

La definición de un flujo es un objeto con `steps`: la lista de pasos. Cada paso lleva `key`, `name` (opcional), `type`, `config`, de qué pasos recibe insumos y a dónde sigue. Su esquema Zod y su validador viven en `packages/core/src/flows.ts` y los usan el servidor y el panel.

| Tipo | Qué hace | Usa runner |
|---|---|---|
| **Agente** | Una ejecución normal en sandbox (`createRun`), con la versión ya resuelta. Recibe el pedido y las salidas y archivos de pasos anteriores que se le elijan. Deja una salida estructurada y archivos. | Sí |
| **Condición** | Compara un campo de una salida anterior con valores fijos y elige el camino. | No |
| **Pregunta** | El plano de control publica en el hilo un mensaje con botones y espera hasta `waiting_until`. | No |
| **Revisión** | Un agente de solo lectura revisa el trabajo de otro y devuelve `{ veredicto, observaciones[] }`. Con observaciones, el flujo vuelve al autor con ellas como insumo y se revisa de nuevo. Si la revisión número `maxRounds` todavía tiene observaciones, pregunta en el hilo: seguir o cancelar. | Sí |
| **Grabación** | Corre en el host una prueba de Maestro que ya existe en el repo y graba video y pantallazos. | Sí (con cupo de grabación) |
| **Entrega** | Publica en el hilo un texto, un archivo o el nombre de un branch. | No |

**Forma de la definición** (fase 14; los nombres de `type` van en inglés, lo que ve la persona en español):

- **El flujo arranca por el primer paso de la lista.**
- **`next`** es la lista de pasos a los que sigue. Varios se abren en paralelo; vacío, el flujo termina ahí. Un paso al que llegan varios caminos espera a todos los que se hayan abierto. Una Condición no tiene `next`: cada rama (`config.branches[].next`) y `config.otherwise` llevan el suyo, y se toma una sola rama.
- **Las flechas no forman ciclos.** La única vuelta es la de una Revisión hacia su autor, y no se escribe en `next`: sale de `config.reviews` y `config.maxRounds`. El gráfico del panel (fase 23) la dibuja como flecha de retorno.
- **Los agentes se citan por nombre** (`config.agent`), no por id: así una definición se puede exportar, importar y guardar en `seeds/`. La versión exacta se resuelve al crear la ejecución del flujo. Si después se renombra o desactiva un agente, el flujo guardado deja de ser válido: su pantalla lo avisa (la API devuelve `problems` en el detalle) y no se puede restaurar esa versión hasta corregirlo.
- **Insumos** (`inputs`, en pasos Agente y Revisión): `request` (el pedido original, sí por defecto), `outputs` (salidas de pasos anteriores, enteras o solo algunos campos) y `files` (los archivos de un paso anterior).
- **Referencias en textos:** una Entrega o una Pregunta pueden citar `{{paso.campo}}`.
- **Configuración por tipo:** `agent`: `agent`, `repoAccess` (`read` por defecto) y `output`. `condition`: `step`, `field`, `branches` (`values` y `next`) y `otherwise`. `question`: `text`, `options` (`value` y `label`, de 2 a 5), `timeoutSeconds` y `defaultOption`; deja su respuesta en el campo `respuesta`. `review`: `agent`, `reviews` (un paso Agente anterior que escribe) y `maxRounds` (cuántas veces revisa como mucho, de 1 a 10); deja `veredicto` y `observaciones`. `recording`: `test` (un nombre fijo, o `step` y `field` de donde sale) y `source` (`base` o `branch`); deja `video` (`grabado` o `sin-video`) y `cambiosNativos`. En un paso Agente que escribe, `bundle` (fase 21): genera el bundle de JavaScript al terminar. Y `verify` (fase V1): comandos que el runner corre sobre el trabajo antes del push; la salida del paso gana `verificacion` (`paso`, `fallo` o `no-ejecutado`). `delivery`: `kind` `text`, `branch` o `files`.
- **Del flujo entero**, junto a `steps` y opcionales: `maxCostUsd` (tope de costo) y `maxDurationSeconds` (tiempo máximo, de 60 s a 30 días; sin él, 24 horas).
- Límites: 50 pasos, 10 destinos por paso, 30 campos por salida.

**Salida estructurada.** El paso declara un esquema (subconjunto de JSON Schema: objeto con campos de tipo simple, listas y enumerados). El agente deja `salida.json` en una carpeta fija del sandbox, `/home/agent/salida`, fuera del repo y de la carpeta de artefactos; el prompt le dice la ruta y el esquema. Al terminar bien el motor, el runner lo recoge (solo un archivo normal y de 256 KiB como mucho) y lo envía, tal cual, al cerrar la ejecución; el servidor lo interpreta y lo valida (`parseFlowOutput`, en `core`) y lo guarda en `runs.output`. Si falta o es inválido, la ejecución queda `failed` con `Salida estructurada inválida (salida.json): …` y con ella el paso. Se guardan solo los campos declarados; un campo opcional en `null` cuenta como ausente. Si el runner no encuentra el archivo, la ejecución falla sin subir su branch; si el archivo existe pero no cumple el esquema, eso lo ve el servidor cuando el branch ya subió. El mecanismo no depende del motor: no se usan `--json-schema` de Claude Code ni `--output-schema` de Codex.

**Archivos entre pasos** (fase 19). Los archivos de un paso son los artefactos de su ejecución; no hay tabla nueva.

- **Elegir.** `inputs.files` nombra pasos anteriores, y solo de un tipo que corre en un runner (Agente, Revisión o Grabación; el validador rechaza otro). Al arrancar el paso, el motor toma los artefactos de la **última vuelta que terminó bien** de cada uno y guarda la lista en `flow_run_steps.input.files`. Topes (`FLOW_LIMITS`): 20 archivos y 200 MiB entre todos los orígenes; si se pasan, el paso falla con ese motivo sin crear ejecución. Un origen que no corrió o no dejó nada no es un fallo: el pedido lo dice.
- **Llevar.** El trabajo que reclama el runner trae `inputFiles` (id del artefacto, paso, nombre y tamaño). El runner descarga cada uno con `GET /api/runner/runs/:id/input-files/:artifactId` y los copia a una carpeta fija del sandbox, fuera del repo: `/home/agent/insumos/<paso>/<nombre>` (`SANDBOX_INPUTS_DIR`). Esa ruta **solo entrega los artefactos de la lista guardada para esa ejecución** (`loadRunInputFiles`): para el paso de un flujo, de pasos de su misma ejecución de flujo; para el análisis de una corrida, lo de `flow_run_feedback.input_files` (el material que generó el servidor y los artefactos elegidos de los pasos de esa corrida). Con cualquier otro id responde 404, y a un runner que no tiene la ejecución, 409. El runner vuelve a comprobar la forma del paso y del nombre (acaban en una ruta), la cantidad y el tamaño; si algo no cuadra o una descarga falla, la ejecución falla antes de arrancar el motor.
- **Avisar.** `buildFlowStepInstruction` agrega al pedido la lista de archivos recibidos, con su ruta en el sandbox y su tamaño. Va dentro de las marcas del pedido, como dato: los nombres los puso un agente.
- Son copias: lo que el paso cambie en esa carpeta no vuelve al origen ni se adjunta. Para pasar algo adelante, lo deja en su propia carpeta de artefactos.
- Un archivo de más de 50 MiB no llega a ser artefacto: el runner lo omite y lo deja dicho en un evento `log` de la ejecución, con su nombre y su tamaño como dato (`oversizedArtifact`). No llega al paso siguiente, que no se entera; una Entrega de archivos de ese paso sí lo mira y falla.

**Insumos de un paso Agente.** `selectFlowStepInputs` elige el pedido original y las salidas anteriores (enteras o los campos pedidos) y `buildFlowStepInstruction` arma con ellos el pedido de la ejecución del paso. Ese texto es un dato: `buildRunPrompt` lo pone entre las marcas del pedido, igual que el de una ejecución suelta. Con solo el pedido original, el paso lo recibe tal cual. Una salida de un paso que no corrió (quedó en una rama que no se tomó) se dice con esas palabras, no se inventa.

**Condición.** Compara con igualdad estricta el campo de la salida anterior con los valores de cada rama y toma la primera que coincida. Si ninguna coincide, o el campo no existe o su paso no corrió, sigue por `otherwise`; sin `otherwise`, el paso falla. Su salida deja el valor comparado, la rama y a dónde siguió.

**Entrega** (fase 16, texto y branch). No usa runner ni habla con Slack: el motor arma el mensaje, lo deja en la salida del paso (`kind`, `text` y, en la de branch, `branch`) y cierra el paso en el acto; quien lo publica es el sondeo de Slack. Cada `{{paso.campo}}` se reemplaza por el valor que dejó ese paso (`renderFlowText`, en `core`) **como dato**: una sola vez (una referencia dentro de un valor no se vuelve a reemplazar), recortado a 3 000 caracteres y con `&`, `<` y `>` escapados, así que lo que escribió un agente no puede mencionar a nadie ni formar un enlace. Sin valor (el paso no corrió o no dejó el campo) pone `(sin valor)`. La de branch publica el texto, si lo tiene, y `Branch: code-mill/…`; no comprueba que el branch exista en el remoto. En un flujo lanzado desde el panel no hay hilo: la entrega queda solo en la salida del paso.

**Entrega de archivos** (fase 19, `kind: files`). Sube al hilo **todos** los artefactos de un paso anterior (`config.step`; la última vuelta que terminó bien), con el texto del paso si lo tiene.

- **Espera a Slack**, a diferencia de las otras dos: tiene que poder fallar si los archivos no llegan. El motor sigue sin hablar con Slack: arma el texto, guarda la lista en `input` y deja la fila en `running`, sin ejecución, con `waiting_until` (15 minutos, `FILE_DELIVERY_TIMEOUT_SECONDS`). El flujo sigue en `running` y lo que viene después del paso espera.
- **Antes de abrirla** el motor ya la hace fallar si el paso de origen no corrió o no dejó archivos, o si alguno pesa más de 50 MiB (`FLOW_LIMITS.maxDeliveryFileBytes`), nombrando el archivo y su tamaño. Cuenta también lo que el runner omitió por pesar más que el tope de los artefactos: la entrega estaría incompleta, así que no sale nada.
- **Publicar** (`reportFileDeliveries`, en `slack/notifier.ts`). El sondeo de Slack la toma (`slack_asked_at`, marcando antes de subir), sube todos los archivos en **un solo mensaje** con el texto (`SlackApi.uploadFiles`: un `files.completeUploadExternal` para todos, así que o salen todos o ninguno) y cierra el paso con `finishFileDelivery`, que además hace avanzar el flujo en el acto. Espera a que haya salido lo que los pasos anteriores tenían que decir.
- **El mensaje en el hilo.** Slack publica el mensaje de archivos un momento después de aceptar la subida; `uploadFiles` espera hasta 15 s a verlo en el hilo (`waitForFilesInThread`) para que el final no salga antes. Si no lo ve (se agotó la espera, no pudo leer el hilo o la subida no devolvió ids), la entrega cuenta igual y `finishFileDelivery` deja en la bitácora del flujo un evento `warning` con el motivo: el final puede haber salido antes que los archivos.
- **Si Slack los rechaza** (`SlackRejectedError`: un error de la plataforma, como `file_too_large` o `missing_scope`), o un archivo ya no está en disco, el paso queda `failed` con el motivo, y con él el flujo. El hilo recibe el aviso del paso fallido, como el de cualquier otro; no se publica un mensaje a medias ni un enlace en su lugar.
- **Un error pasajero** (red, límite de peticiones, agente sin tokens) se reintenta en la pasada siguiente. Si pasa el plazo, el motor cierra el paso como `failed` (`Slack no recibió los archivos a tiempo`). Si `app` muere a mitad de una subida, la marca queda puesta y nadie la reintenta: vence igual. Se prefiere fallar a publicar dos veces.
- **Cancelar o cerrar el flujo** con una entrega abierta la deja `cancelled` en la misma pasada, como una pregunta abierta.
- **Sin hilo** (flujo del panel o de la API) no espera a nadie: el paso termina bien y los archivos quedan en su salida, a la vista en el panel.

**Pregunta** (fase 17). No hay LLM: la respuesta solo se compara con las opciones. Vale el botón o un texto idéntico a una opción, y solo de un usuario permitido del proyecto.

- **Abrir.** Como la Entrega, el motor no habla con Slack: arma el texto (`renderFlowText`, con los campos escapados), lo guarda con las opciones en `input`, fija `waiting_until` (ahora más `timeoutSeconds`) y deja la fila en `running`, sin ejecución. El sondeo de Slack la publica con un botón por opción y guarda qué mensaje es. El bloque del mensaje nombra la fila del paso y cada botón lleva el valor de su opción.
- **Estado del flujo.** Pasa a `waiting_answer` cuando lo único en marcha son preguntas abiertas. Si a la vez corre un agente, sigue en `running`.
- **Responder** (`answerFlowQuestion`, en `flows/service.ts`). Una sola actualización condicional sobre la fila: solo si sigue `running`, su plazo no pasó y el flujo sigue esperando. De dos respuestas casi simultáneas cuenta la primera; la otra no hace nada. El valor que llega se compara con las opciones guardadas. Quien llama (`handleSlackAction` para un botón, `handleSlackEvent` para un texto) comprueba antes que el usuario esté permitido en el proyecto y, con un botón, que la pregunta sea de un flujo de ese agente en ese canal. Aceptada, el flujo avanza en el acto, sin esperar al sondeo. Quien llama pide además a Slack el nombre de quien responde (`SlackApi.userName`, `users.info`, que necesita el scope `users:read`), con un tope de 3 s, y la respuesta lo guarda en `answered_by_slack_user_name` junto al identificador. Si Slack no lo da (falta el scope, error o demora), la respuesta vale igual y el panel muestra el identificador, como en las respuestas anteriores a la columna.
- **Texto.** Con una pregunta abierta, un mensaje del hilo (con o sin mención) responde si, sin contar mayúsculas ni espacios de los extremos, es igual al valor o a la etiqueta de exactamente una opción (`matchQuestionOption`, en `core`). Va antes que `cancelar`: si una opción se llama así, escribirla responde. Cualquier otro texto se trata como siempre.
- **Vencer.** Lo decide el motor en su pasada. Con `defaultOption`, la pregunta se cierra con ese valor y el flujo sigue; sin ella, el paso queda `timed_out` y el flujo también, con `La pregunta "x" venció sin respuesta`.
- **Cerrar sin respuesta.** Si el flujo se cancela, falla o supera su tiempo, sus preguntas abiertas quedan `cancelled` en la misma pasada: no hay sandbox que esperar.
- **Al cerrarse**, el mensaje se actualiza: ya sin botones, dice qué se eligió y quién, o que venció. Un vencimiento se avisa además con un mensaje en el hilo.
- **Sin hilo.** En un flujo que no nació en Slack no hay dónde preguntar: el paso falla con ese motivo. Responder desde el panel no existe.

**Revisión** (fase 18). El revisor es un agente cualquiera; lo que lo hace revisor es el paso.

- **Solo lee.** Su ejecución va siempre con `repo_access = read`, sobre el branch del flujo: ve lo que el autor subió y nada de lo que cambie en su sandbox sale de él ([Branches y push](#branches-y-push)).
- **Salida fija** (`REVIEW_OUTPUT_SCHEMA`, en `core`): `veredicto` (`aprobado` u `observaciones`) y `observaciones` (lista de textos). Viaja y se valida como cualquier salida estructurada. Además, unas `observaciones` con la lista vacía hacen fallar el paso: el autor no tendría qué corregir.
- **Insumos.** Los de sus `inputs` (el pedido y las salidas que se le elijan) y, siempre, qué paso revisa, en qué vuelta va y las observaciones de la vuelta anterior.
- **Vueltas.** Una vuelta es una revisión. Con `aprobado`, el flujo sigue por su `next`. Con `observaciones` y vueltas por dar, el motor corre otra vez **solo al autor** (otra fila del mismo paso, con la `iteration` siguiente), que recibe sus insumos de siempre más las observaciones, numeradas, y deja más commits en el mismo branch; cuando termina, la Revisión corre de nuevo. Los pasos que haya entre el autor y la Revisión no se repiten. Lo que sigue a la Revisión espera a que el ciclo cierre. El candado de escritura y el tope de costo valen igual para las vueltas.
- **Al llegar al máximo.** Si la revisión número `maxRounds` todavía tiene observaciones, el motor abre una Pregunta en el hilo con las últimas observaciones (escapadas, como todo dato de un agente; hasta 10, recortadas) y dos opciones, `seguir` y `cancelar`. Es una fila `question` con la clave de la Revisión, así que se publica, se responde y vence como cualquier Pregunta. Con `seguir`, el flujo continúa por el `next` de la Revisión y quien cite su salida ve la de la última vuelta (`veredicto: observaciones`). Con `cancelar`, el flujo queda `cancelled`. Espera 24 horas (`REVIEW_QUESTION_TIMEOUT_SECONDS`) y no tiene opción por defecto: si nadie responde, el flujo queda `timed_out`.
- **Sin hilo.** En un flujo lanzado desde el panel o la API no hay a quién preguntar: el paso falla diciendo que la revisión llegó a su máximo con observaciones, y con él el flujo.
- **Una Revisión por autor.** El validador rechaza dos Revisiones del mismo paso, y una cuyo autor no escriba.
- El hilo no recibe nada de cada vuelta: solo la pregunta del máximo, si llega. Las vueltas, con su veredicto y sus observaciones, se ven en el panel.

**Paralelismo.** Pueden correr varios flujos a la vez. Dentro de un flujo, los pasos que escriben van uno tras otro; en paralelo solo los que leen. El validador rechaza una definición donde dos pasos `write` puedan coincidir, y el motor además toma un candado de escritura por ejecución de flujo.

**Validación de una definición.** `validateFlowDefinition` devuelve todos los problemas a la vez, cada uno con su código, el paso y el campo. El servidor rechaza con 400 una definición con problemas y el panel los muestra antes de guardar. Detecta:

- lo que no tiene la forma esperada, incluida una Revisión sin `maxRounds`;
- claves repetidas;
- pasos sin salida hacia ningún lado: una Condición sin ramas, una rama sin destino y una Pregunta que no sigue a nada. Los demás tipos pueden cerrar el flujo;
- pasos a los que no llega ningún camino desde el primero;
- bucles sin máximo: cualquier ciclo de flechas;
- referencias a pasos que no existen o que no corren antes, y a campos que su salida no declara (en insumos, condiciones, textos, la prueba de una Grabación, los archivos de una Entrega y el autor de una Revisión). También un valor de una rama que el campo enumerado no puede tomar;
- archivos pedidos (`inputs.files` o una Entrega de archivos) a un paso que no los deja: una Condición, una Pregunta o una Entrega;
- una Revisión cuyo autor no es un paso Agente que escribe, o cuyo autor ya tiene otra Revisión (`review_author`);
- dos pasos que escriben y pueden coincidir: abiertos en paralelo desde un mismo paso y sin camino entre ellos. Una Revisión cuenta como escritura si su autor escribe, porque le devuelve el trabajo;
- `bundle` en un paso que no escribe, y una Grabación con `source: branch` sin un paso que escribe antes, o con uno que escribe antes y no genera el bundle (`recording_bundle`, fase 21);
- `verify` en un paso que no escribe, o el campo `verificacion` declarado a mano en la salida de un paso con verificación (`verify_step`, fase V1);
- agentes que no existen o están inactivos.

### Estados de una ejecución de flujo

| Estado | Significado | Puede pasar a |
|---|---|---|
| `running` | Hay un paso en marcha o listo para arrancar | `waiting_answer`, `waiting_emulator`, `cancelling`, `succeeded`, `failed`, `timed_out` |
| `waiting_answer` | Lo único en marcha son Preguntas abiertas en el hilo | `running`, `cancelling`, `timed_out` |
| `waiting_emulator` | Lo único pendiente es una grabación en cola | `running`, `cancelling`, `timed_out` |
| `cancelling` | Se pidió cancelar; falta que termine la ejecución activa | `cancelled`, `failed` |
| `succeeded`, `failed`, `cancelled`, `timed_out` | Finales | ninguno |

Todo cambio pasa por `apps/server/src/flows/service.ts`, igual que los de una ejecución pasan por `runs/service.ts`. El motor avanza por sondeo, como el aviso final de Slack, para sobrevivir a un reinicio de `app`. Cancelar el flujo cancela su ejecución activa con `requestCancel`.

Los estados y sus transiciones están en `packages/core/src/flow-run-status.ts` (`assertFlowRunTransition`). `waiting_answer` lo usa el motor desde la fase 17; `waiting_emulator`, desde la 20: el flujo pasa a ese estado cuando todo lo que tiene en marcha son grabaciones todavía en cola (sin runner), y vuelve a `running` en cuanto un runner toma una o hay otra cosa que hacer. Con preguntas abiertas y grabaciones en cola a la vez, sigue en `running`. De `waiting_answer` y de `waiting_emulator` no se pasa directo a `succeeded` ni a `failed`: el motor vuelve antes a `running`, y queda en la bitácora. Un paso tiene su propio estado (`running`, `succeeded`, `failed`, `cancelled`, `timed_out`) y solo tiene fila desde que arranca.

### El motor

Programado en la fase 15 (`apps/server/src/flows/service.ts`; el sondeo, cada 2 s, en `flows/engine.ts`).

- **Crear** (`createFlowRun`). Vuelve a validar la definición contra los agentes de hoy y rechaza con 409 lo que no se puede ejecutar: una definición que dejó de ser válida, un flujo inactivo, y pasos de un tipo que el motor aún no corre. Resuelve y guarda la versión del flujo, de cada agente y de cada skill; fija el branch (`code-mill/` más los 8 primeros caracteres del id de la ejecución de flujo) y la hora límite; y arranca el primer paso en la misma transacción.
- **Avanzar.** El motor no guarda nada en memoria: cada pasada lee la definición y las filas de los pasos y decide de nuevo. Recoge los pasos cuya ejecución terminó, decide si hay que cerrar el flujo y arranca los pasos que ya pueden correr.
- **Cuándo arranca un paso.** Cuando algún camino abierto llega a él y ningún otro paso pendiente o en marcha puede todavía llegar. Así el paso al que llegan varios caminos espera a todos los que se hayan abierto y no se queda esperando una rama que no se tomó.
- **Vueltas.** De un paso con varias filas cuenta la de mayor `iteration`. Una Revisión con observaciones deja pendiente la vuelta de su autor, la suya o su pregunta; mientras tanto no abre lo que le sigue.
- **Paso Agente.** Una ejecución normal (`createRun`) con la versión del agente y de las skills que quedó registrada en el flujo, sobre el branch del flujo: los pasos que leen ven lo que los anteriores subieron, y los que escriben dejan commits sucesivos en el mismo branch. Si el agente o el proyecto se desactivaron a mitad del flujo, el paso falla con ese motivo.
- **Candado de avance.** Quien avanza un flujo tiene bloqueada su fila (`FOR UPDATE SKIP LOCKED` en el sondeo): dos pasadas no avanzan el mismo flujo.
- **Candado de escritura.** Bajo ese mismo bloqueo se comprueba que no haya otro paso que escribe en marcha antes de arrancar uno. Los de solo lectura corren en paralelo, también junto a uno que escribe.
- **Cerrar.** El flujo solo pasa a un estado final cuando no queda ninguna ejecución suya viva, o sea ningún sandbox. Si un paso falla, se pide cancelar a los que corrían a la vez y el flujo queda `failed` con `El paso "x" falló: …` cuando terminan. Cancelar el flujo lo deja en `cancelling` hasta que el runner confirma. Cancelar por su cuenta la ejecución de un paso equivale a cancelar el flujo.
- **Reinicio.** Como todo sale de la base, tras un reinicio de `app` la primera pasada retoma cada flujo donde estaba.

### Branches y push

Programado en la fase 12 para ejecuciones sueltas; los flujos lo usarán tal cual.

- Solo repos de git; nada de carpetas del host.
- Un requerimiento es un branch nuevo, `code-mill/<id corto>`, creado desde el branch base. El nombre lo arma y valida `workBranchName` (`packages/core/src/branches.ts`): el prefijo más minúsculas, números y guiones. En una ejecución suelta el id corto son los 8 primeros caracteres de su id; en un flujo se fijará al crear la ejecución de flujo y se pasará a `createRun`.
- Ejecución que escribe (`repo_access = write`): el espejo se prepara en ese branch (desde el remoto si ya existe; si no, desde el base). Al terminar el motor, el runner trae el branch con `git fetch sandbox-<nombre>` **antes** de eliminar el sandbox, y hace push. La siguiente parte de ahí.
- Ejecución que lee: no se trae nada del sandbox. Lo que cambie muere con él, aunque haya hecho commits. Puede llevar `work_branch` para leer lo que otra ya subió.
- El sandbox sigue sin credenciales y sin red hacia el servidor de git. El push usa las credenciales de git del host: las de por defecto o, si el proyecto tiene cuenta de git, la llave de ese perfil del runner.
- Solo se sube si el motor terminó bien. Sin commits nuevos no hay push y la ejecución termina bien (evento `push` con `unchanged`).
- Lo que el agente deje sin commit, o en otro branch, no sale del sandbox.
- Al final la persona recibe solo el nombre del branch.

"Commits nuevos" son, en las dos barreras, los que no están en ningún branch de `origin` (`<commit> --not --remotes=origin`). Mezclar el base en el branch de trabajo no los vuelve nuevos.

**Barrera 1, en el runner** (`RepoMirror`):

- refspec explícito, por hash, hacia el branch del requerimiento; nunca un push general;
- sin `--force`, y solo si es avance rápido sobre lo que hay en el remoto;
- rechaza el branch base, los prohibidos y todo lo que no sea `code-mill/<id>`;
- rechaza si algún commit nuevo toca `protected_paths` (commit por commit, sin detección de renombres y sin distinguir mayúsculas) o si el asunto de alguno empieza con un prefijo de `forbidden_commit_prefixes` (sin distinguir mayúsculas);
- rechaza más de 500 commits nuevos, y falla antes que decidir con una salida de `git` incompleta.

**Barrera 2, hook `pre-push`** (`apps/runner/hooks/pre-push`, en `sh`): vive en una carpeta del runner y se fija con `-c core.hooksPath=…` en el propio comando, de modo que el repo no puede cambiarla. Rechaza todo destino que no sea `refs/heads/code-mill/<algo>`, los borrados y lo que no sea avance rápido (también con `--force`). Además recibe en el mismo comando, como `-c codemill.forbiddenbranch=…`, `-c codemill.protectedpath=…` y `-c codemill.forbiddenprefix=…`, el branch base con los prohibidos, las rutas protegidas y los prefijos, y rechaza por su cuenta lo mismo que la barrera 1. No comparte código con ella. Si el hook falta o no es ejecutable, el runner no hace push (git se lo saltaría en silencio) y, con el driver `sbx`, no arranca.

Límite: las dos barreras corren en el mismo host. Protegen de un error del agente o del runner, no de un runner comprometido. Sin permisos de administrador en el servidor de git no hay protección de branches allí.

`protected_paths` y los prefijos de commit existen por lo que hace GitHub al recibir un push: un workflow modificado en el branch se ejecuta con ese push, y un proyecto puede tener workflows que reaccionan al texto del commit.

### Agentes y skills del proyecto

Los agentes configurados en code-mill son los "padres". El proyecto trae sus propios agentes y skills de Claude Code (`.claude/agents`, `.claude/skills`, hooks), que llegan al sandbox con el clon. El agente padre solo arma el prompt e invoca a los del proyecto. Lo que sigue se comprobó en la fase 13 con ejecuciones reales; el detalle, las medidas y cómo escribir un padre están en [`guias/proyectos-con-agentes.md`](guias/proyectos-con-agentes.md).

- **Un padre que dependa de los agentes del proyecto usa Claude.** Claude delega con la herramienta `Agent` (`subagent_type` con el nombre del agente) y usa las skills con `Skill`. Codex no conoce ni unos ni otras: los lee como documentos, sin nombres, sin herramientas restringidas y sin hooks.
- Una skill con `disable-model-invocation: true` no la puede lanzar el modelo: `Skill` devuelve un error que además le prohíbe imitarla. Solo se invoca con la barra, y solo si `/skill` es lo primero del prompt. Como el prompt de una ejecución empieza por el prompt de rol (`buildRunPrompt`), **la barra va al comienzo del prompt de rol**: un agente padre por skill orquestadora. El pedido nunca queda al comienzo, así que quien escribe en Slack no puede lanzar una skill.
- En modo headless la herramienta `AskUserQuestion` no existe. Un modelo al que se le pide preguntar termina con la pregunta en su respuesta. El prompt del padre debe decir que no hay nadie, que decida y que lo anote en `DECISIONES.md`, en la carpeta de artefactos; y que se lo repita a cada subagente.
- Las skills orquestadoras de un proyecto crean worktrees y ramas propias y prohíben los commits. El padre debe anular las tres cosas: el trabajo solo sale por el branch `code-mill/…` activo y en commits.
- Los hooks del proyecto corren dentro del sandbox, también en los subagentes, con lo que trae la imagen. Un hook que use un programa que falta falla sin bloquear y sin avisar.
- La imagen no trae Node. La skill `preparar-node` (en `seeds/`) lo instala; el proyecto necesita en su lista de red `nodejs.org` y su registro de paquetes.
- Los motores arrancan sin los servidores MCP del proyecto, de la cuenta del host ni de `.mcp.json`: solo cargan los que declara el agente del panel (ver [Adaptadores de motores](#adaptadores-de-motores)). Un agente del proyecto que declare herramientas MCP arranca sin ellas y lo informa; no falla.

Los agentes padre de ejemplo en `seeds/agents/` son los `padre-orquestador-*`, que lanzan una skill con la barra. El ejemplo del padre que delega en los agentes del proyecto (`padre-desarrollo`) se retiró de `seeds/` el 9 dic 2026; su rol está en el historial de git (commit `fcebc8f`).

**Registrar un proyecto equivale a confiar en su contenido.** Sus agentes, skills, hooks y scripts corren con permisos omitidos dentro del sandbox, y sus pruebas de Maestro corren en el host durante una grabación. La pantalla Proyectos lo avisa.

**MCP.** Desde el trabajo `mcp-agentes` un agente del panel puede declarar servidores remotos, con la excepción a la regla 5 descrita en Adaptadores de motores; los agentes y skills del proyecto no los traen. Quedan fuera `stdio`, Codex y el proxy del host. Los tres caminos que se consideraron para el token: un proxy en el host que inyecte el token, como hace `sbx` con los motores: es el preferido, porque mantiene la regla 5. permitir secretos dentro del sandbox, que obliga a cambiar esa regla (el elegido, acotado a los agentes con MCP); y los conectores de la cuenta de Claude del host, que llegan solos al sandbox si no se apagan: sirven para Figma sin tocar la regla 5, pero son todos o ninguno salvo que se filtren por herramienta, y son de una persona, no del proyecto.

### Grabación en el host

Maestro, Metro y el simulador corren en el Mac del runner, no en el sandbox. Lo del branch base está programado desde la fase 20 (`apps/runner/src/recording/`); cómo preparar el Mac y escribir la receta, en [`guias/grabacion.md`](guias/grabacion.md).

- **Receta por proyecto, en un archivo del host del runner** (`RUNNER_RECORDING_RECIPES`, validado con Zod en `recording/recipe.ts`), no en el panel ni en la base: carpeta de la app y de pruebas, identificador de la app, marca y ambiente, dispositivo (UDID), rutas que forman la huella de lo nativo, archivo de credenciales de pruebas y los comandos (instalar, Metro, compilar y la prueba), como listas de argumentos con valores reemplazables. Así ningún dato que venga del plano de control se convierte en comando. Un proyecto sin receta no puede grabar.
- **La ejecución.** Un paso Grabación es una ejecución `kind = recording`, sin agente, creada con `createRecordingRun` (`runs/service.ts`). El trabajo que reclama el runner (`runnerRecordingJobSchema`) solo trae el proyecto, el branch base y el nombre de la prueba. El nombre (fijo, o el campo de una salida anterior) se comprueba de forma en el motor (`recordingTestNameProblem`, en `core`): uno inválido hace fallar el paso sin encolar nada.
- El runner comprueba que la prueba sea un archivo existente dentro de la carpeta de pruebas del repo, con la extensión de la receta y **sin enlaces simbólicos en ningún tramo** (`recording/test-file.ts`), antes de ejecutar nada. No admite comandos ni rutas fuera de ella.
- **El código.** `RepoMirror.checkoutBase` deja el branch base, al día con el remoto, en una carpeta de trabajo propia (`<RUNNER_WORK_DIR>/recording/work/<ejecución>`): un clon local del espejo, con el commit suelto y sin hooks. `git` lo sigue invocando solo el espejo.
- **Los procesos** corren con `spawnProcess`, sin shell, en un grupo de procesos propio (cortarlo corta a los hijos) y con un **entorno explícito y mínimo** (`recordingBaseEnv`: `PATH`, `HOME`, idioma… y las variables de la receta; `TMPDIR` dentro de la carpeta de trabajo). El token del runner no llega al código del repo.
- **Ingreso** (decidido en la fase 20): lo hace el script de soporte del proyecto, tomado del branch base, que la receta nombra como comando de la prueba. Lee las credenciales por su cuenta, del archivo de la receta. El runner lee ese archivo solo para tachar sus valores (`[oculto]`) de los eventos y de los errores.
- **Video y pantallazos** (decidido en la fase 20): el video es el que graba el script de la prueba, sin los que la receta excluye (el del ingreso, que muestra al usuario de pruebas). Los pantallazos los saca el runner por su cuenta, a intervalos, **del video de la prueba** con `ffmpeg` (hasta 18), sin tocar las pruebas: nunca hay un pantallazo del ingreso.
- Hay un solo simulador: una grabación a la vez por runner, con su cupo propio (no cuenta para el tope de sandboxes). Mientras espera, el flujo está en `waiting_emulator`.
- **Huella de lo nativo:** un hash del contenido de los archivos y carpetas de la receta (`recording/fingerprint.ts`). Si coincide con la de la app que el runner instaló la última vez en ese simulador (`recording/huellas.json`) y la app está instalada, solo se carga el JavaScript; si no, se recompila. Sin huella guardada (primera vez), se recompila.
- Tiempos máximos (`RECORDING_LIMITS`): 10 minutos sin recompilar, 40 con recompilación y 80 cuando compila el branch de un agente y reinstala el base, desde que el runner la toma; el video se recorta a 5 minutos. El trabajo lleva 5 minutos más que su tope como reserva.
- **Video grande:** si pasa de 50 MiB se recomprime una vez con `ffmpeg` (H.264, mitad de resolución); si aún no cabe, el paso falla y no se sube.
- **Flujo de ayuda:** se graba el código del branch base.
- **Flujo de desarrollo** (programado en la fase 21, `source: branch`): se graba el branch que escribió el agente.
  - **El bundle.** Un paso Agente que escribe con `bundle: true` recibe en el prompt, fuera del pedido, dónde dejar el bundle de desarrollo de iOS y sus imágenes (`/home/agent/bundle`, `main.jsbundle` y `assets/…`). Lo genera el agente, **dentro del sandbox**, con lo que el proyecto pida para su variante. El runner lo recoge antes del push y solo si el repo del sandbox no tiene cambios sin commit y está en el branch del requerimiento; si falta o no vale, el paso falla sin subir nada. Lo empaqueta (un tar mínimo propio, solo archivos normales con rutas de forma conocida) con un manifiesto que dice el commit y, ya subido el branch, lo deja como artefacto `bundle-js.tar`. Ese artefacto es interno: no pasa a otros pasos ni a una Entrega de archivos.
  - **El trabajo.** La Grabación toma el bundle del **último paso que escribió y terminó bien**; si no lo dejó, falla sin encolar nada. Lo guarda en su `input.files` y le llega al runner por la ruta de los archivos entre pasos. El trabajo trae además el branch (`workBranch`) y, en la vuelta que compila, quién lo autorizó.
  - **En el host.** El runner saca el branch base (de él sale todo lo que corre: **la prueba**, el script, sus subflujos y, si hace falta, la app). La prueba se resuelve en el clon del base con las mismas reglas que la de una grabación del base, antes de sacar nada más: si solo existe en el branch del agente, la grabación falla sin ejecutar nada en el host y el mensaje dice que debe existir en el branch base (**decisión del usuario, 4 dic 2026**: del branch de un agente solo se usa el bundle, como dice la regla 10; antes se copiaba la prueba del branch al clon del base y Maestro la interpretaba en el host). Después saca el branch del requerimiento como está en el remoto (`RepoMirror.checkoutBranch`, sin hooks), que hace falta para tres cosas: comprobar que el commit del paquete sea el del branch, comparar **la huella de lo nativo** (se leen y se hashean sus archivos; no se interpretan) y, solo con autorización, compilarlo. Ningún otro archivo de ese clon se ejecuta ni se interpreta en el host. El bundle lo sirve un **servidor de archivos mínimo del propio runner** en el puerto de Metro (`/status`, `*.bundle` y `/assets/…`; nada más): no corre Metro ni nada del branch.
  - **Si lo nativo no cambió** respecto del base, graba con la app instalada (o compila el base si la instalada no es la suya): no instala dependencias ni compila nada del branch.
  - **Si cambió** y el trabajo no trae autorización, termina **sin video** con la lista de archivos nativos cambiados, sin instalar ni compilar nada. El motor pregunta en el hilo (una fila `question` con la clave de la Grabación, como la de una Revisión): «Compilar en el host» o «Entregar sin video», con los archivos escapados. Espera 24 horas, o hasta 5 minutos antes de que venza el flujo si eso llega antes, y si nadie responde toma «sin video»: así alcanza a entregar el branch. Solo una respuesta «compilar» dada por una persona (botón o texto, de un usuario permitido) arranca otra vuelta que **compila en el host el código del branch** (instalar y compilar de la receta, en el clon del branch), graba y **vuelve a instalar la app del base**, haya pasado o no la prueba. Mientras reinstala, el servidor no sirve el bundle. La bitácora dice quién respondió y que esa vuelta compila con su autorización. Tope: 80 minutos (`RECORDING_LIMITS.nativeBuildSeconds`).
  - **Sin hilo** (lanzado desde el panel o la API) no se pregunta ni se compila: termina sin video.
  - **Sin video**, la Grabación termina bien con `video: 'sin-video'` y `cambiosNativos`, sin archivos. Una Condición sobre `video` decide si se entrega el video o el branch con un aviso; una Entrega de archivos de una Grabación sin video falla, como la de cualquier paso que no dejó archivos.
  - La huella del branch nunca se compara con la de la app instalada ni se guarda en `huellas.json`: antes de compilar el branch la huella guardada se borra y solo vuelve a ser la del base al reinstalarlo bien. Si se cancela o falla la reinstalación, la siguiente grabación compila el base.
- **Limpieza** (regla 6): al terminar, fallar, cancelar o vencer se detiene la prueba (`SIGINT` al grupo, no `SIGTERM`: `simctl io recordVideo` solo cierra la grabación del simulador con `SIGINT`; a los 10 s, `SIGKILL`) y Metro, se cierra la app, se matan los procesos que sigan usando la carpeta de trabajo (por su ruta, con `ps`) y se borra la carpeta, antes de informar el final. Al arrancar, el runner hace lo mismo con los restos de una grabación anterior.
- Con `RUNNER_DRIVER=fake` y `RUNNER_RECORDING=1` la grabación se simula (`recording/fake.ts`), para recorrer el panel sin un Mac preparado.
- **Carpeta de evidencias** (trabajo añadido «Evidencias del host», [`fases/evidencias.md`](fases/evidencias.md)). En el host del runner, `RUNNER_EVIDENCE_DIR`, una subcarpeta por proyecto con el nombre del panel; nunca en el panel ni en la base. Cuando una Grabación (base o branch) **pasa**, el runner copia a `<proyecto>/<prueba>/<commit>/` el mismo video y los mismos pantallazos que subió, con `evidencia.json` (prueba, commit grabado, origen, branch, fecha, ejecución); nunca lo de `excludeVideos` ni nada del archivo de credenciales. La copia es atómica (se arma en `<raíz>/.tmp/` y se mueve con `rename`) y sin enlaces en la ruta; si falla, la grabación vale igual con un aviso. Se conservan las 5 evidencias más recientes del runner por prueba y por origen (`base`, `branch`); las manuales (`pnpm evidencias:agregar`, origen `manual`) y los documentos dejados a mano no se borran. Un paso Agente con `config.evidence: true` (lea o escriba) recibe la carpeta de **su** proyecto, de solo lectura, en `/home/agent/evidencias`; el trabajo lleva solo un booleano. El prompt (`buildRunPrompt`) le dice que un video solo vale si su commit es el actual del branch base (el `HEAD` con que arranca su clon, así que el paso debe ir antes de que el flujo escriba) y que lo entregue copiándolo a la carpeta de artefactos. Si el runner no tiene la carpeta, el paso sigue con una vacía y un aviso.

### Slack en la 0.1

Programado en la fase 16 (`apps/server/src/slack/handler.ts` y `notifier.ts`):

- **Lanzar.** Si el agente mencionado tiene un flujo asignado, la mención llama a `createFlowRun` en lugar de `createRun`; las comprobaciones previas (persona, `event_id`, canal, usuario permitido) son las mismas. Un agente con flujo nunca cae a una ejecución suelta: si el flujo está inactivo o no se puede ejecutar, el hilo recibe el motivo. Sin flujo, todo sigue como en "Slack hoy".
- **El hilo queda ligado al flujo**, no a las ejecuciones de sus pasos, que no llevan columnas de Slack. Un índice único parcial impone un flujo activo por canal, hilo y agente de cara; dos agentes de cara pueden tener cada uno el suyo en el mismo hilo, y uno con flujo convive con otro sin flujo.
- **Con un flujo activo:** una mención recibe el aviso de que ya hay uno en curso; una respuesta sin mención se ignora; `cancelar` cancela el flujo entero (`requestFlowCancel`), y queda en la bitácora y en la auditoría quién lo pidió. Desde la fase 17, además, un mensaje puede responder una pregunta abierta: ver [Pregunta](#tipos-de-paso).
- **Con el flujo terminado**, una respuesta sin mención la atiende el agente que atendió el hilo la última vez, igual que con las ejecuciones sueltas: lanza otro flujo con la conversación previa como dato.
- **Qué recibe el hilo**, todo por sondeo cada 2 s, marcando antes de publicar y desmarcando si Slack falla, durante una hora:
  1. el aviso de inicio, con el enlace a la vista del flujo (lo publica el manejador al crear);
  2. cada Entrega, en el orden en que terminaron, el aviso de cada paso que falló o superó su tiempo, con su nombre, y el cierre de cada Pregunta (`flow_run_steps.slack_reported_at`). Si Slack falla con uno, los siguientes de ese flujo esperan;
  3. cada Pregunta abierta, con sus botones (`flow_run_steps.slack_asked_at`), cuando ya salió lo anterior. Mientras no se pueda publicar se reintenta; entretanto la pregunta se puede responder por texto;
  4. un informe de avance cada `slack_progress_seconds` (ajuste; 300 por defecto, 0 lo apaga) mientras el flujo está `running` con al menos un paso en manos de un runner (`flow_runs.slack_progress_at`, `reportFlowProgress`): tiempo, pasos terminados, costo y, por cada paso en marcha, cuánto lleva y lo último que hizo su ejecución (en cola, preparando, la herramienta en uso o el último mensaje del agente, en una línea, recortado y escapado). Lo arma el plano de control con lo que ya hay en la base, sin LLM. Mientras el flujo espera a una persona no informa;
  5. el final: estado, duración (desde que se creó), costo total y enlace (`flow_runs.slack_reported_at`). Espera a que hayan salido los avisos de los pasos. El motivo de un fallo se dice una sola vez: si ya salió el aviso del paso, el final no lo repite.
- La respuesta de texto de cada agente (el `result` de su ejecución) **no** se publica: de un flujo llega al hilo solo lo que una Entrega diga. Los artefactos de los pasos tampoco se suben solos: solo los que nombre una Entrega de archivos.

Programado en la fase 17 (`slack/questions.ts`, `handleSlackAction` en `handler.ts` y `reportOpenQuestions` en `notifier.ts`):

- **Botones:** el manifiesto lleva la interactividad activada (con Socket Mode no hace falta URL); en las apps creadas antes hay que volver a pegarlo. `SlackApi` publica bloques (`postBlocks`, que devuelve el mensaje) y actualiza un mensaje (`updateMessage`); `bolt.ts` confirma la recepción de la acción y la pasa como dato (`SlackAction`).
- Las pulsaciones no traen `event_id`: no se deduplican por la tabla de eventos, sino por la actualización condicional del paso.
- Con un flujo activo en el hilo, un mensaje solo puede cancelar o responder una pregunta abierta. `cancelar` cancela el flujo entero.
- El texto de Slack sigue viajando solo como dato: el de una respuesta solo se compara con las opciones.

Programado en la fase 19 (`reportFileDeliveries` en `notifier.ts` y `uploadFiles` en `SlackApi`): ver [Entrega de archivos](#tipos-de-paso).

- **Archivos:** `files:write` ya estaba en el manifiesto; no hay que reinstalar ni actualizar ninguna app. El tope es el de los artefactos, 50 MiB por archivo. El orden de una pasada del sondeo es: avisos de pasos, entregas de archivos, preguntas abiertas y finales.
- Desde la fase 20, si el video de una grabación supera el tope, el runner lo recomprime una vez con `ffmpeg`; si aún no cabe, el paso Grabación falla y el hilo lo dice.

### Verificación de un paso que escribe

Fase V1 ([`fases/verificacion-evaluacion/`](fases/verificacion-evaluacion/README.md)). Un paso Agente que escribe puede declarar `config.verify`: hasta 5 comandos (compilar, pruebas), cada uno como lista de argumentos y con su tiempo. Son datos del flujo y acaban como argumentos dentro del sandbox: se validan en `core` (`verification.ts`) y otra vez en el runner.

- **Dónde corren.** En el sandbox del propio paso, sin motor: cuando el motor terminó bien, después de recoger la salida estructurada y el bundle, y **antes del push**. En el repo, en orden y hasta el primero que no pase, detrás de `timeout`. No reciben los marcadores de las APIs externas. Solo corren si el repo no tiene cambios sin commit y está en el branch del requerimiento: se verifica lo que se sube. Su tiempo sale del máximo de la ejecución, menos un margen para el push.
- **El branch sube igual.** Una verificación que falla no impide el push: de ese branch parte la vuelta siguiente.
- **Quién concluye.** El runner informa códigos de salida; el plano de control saca la conclusión (`verificationResult`) y la pone en el campo `verificacion` de la salida del paso: `paso`, `fallo` o `no-ejecutado` (el programa no existe o venció su tiempo). Ni el agente ni el runner pueden decir `paso`. Un runner que no informa lo pedido hace fallar el paso.
- **Qué se guarda.** `runs.verification`: por comando, código, duración y el final de su salida, como dato.
- **Límite.** El agente corre con permisos omitidos en ese mismo sandbox: puede cambiar las pruebas o el entorno. La verificación dice que el commit que se sube pasa los comandos en el sandbox donde se escribió; la señal independiente es el CI (fase V3).

### Tiempos, costo y concurrencia

- Tiempo máximo por paso (el del agente), por espera (`waiting_until`) y por flujo completo (`deadline_at`, que incluye las esperas). `deadline_at` se fija al crear: ahora más `maxDurationSeconds` de la definición, o 24 horas. Al vencer, el motor cancela los pasos en marcha y el flujo queda `timed_out`. Un paso que supera su propio tiempo hace fallar el flujo (`failed`).
- El costo de un flujo es la suma de sus pasos; Codex no informa costo. `max_cost_usd` es opcional (sale de `maxCostUsd` de la definición) y se comprueba entre pasos: no corta un paso a la mitad. Al llegar al tope no arranca más pasos y el flujo queda `failed`; si el que lo pasó era el último, el flujo termina bien.
- La concurrencia global cuenta sandboxes. Las grabaciones tienen su propio cupo, uno por simulador.

### Riesgos conocidos

- El bundle del agente corre en la app con la sesión del usuario de pruebas: puede llamar al ambiente de desarrollo con esa sesión. Se reduce con un usuario de pruebas sin datos reales y con pruebas contra respuestas simuladas cuando existan.
- Un flujo de Maestro puede llevar JavaScript (`evalScript`, `runScript`, expresiones `${…}`) que corre en el host, en el intérprete de Maestro, con acceso a la red. Por eso la prueba que se graba sale **siempre del branch base**, también en una Grabación del branch del agente (decisión del usuario, 4 dic 2026, que quitó el riesgo de que Maestro interpretara una prueba escrita por un agente). Lo que entra al base pasa por la revisión de siempre del repo.
- Compilar lo nativo de un branch del agente ejecuta sus scripts de instalación y de build en el host. Por eso exige una respuesta afirmativa en Slack.
- Las barreras del push están en el mismo host que el runner.
- Dentro del sandbox, Claude Code actúa con la cuenta de Claude del host. Los conectores MCP de esa cuenta están apagados, pero quedan herramientas propias del motor que no pasan por la lista de red o que crean cosas en la cuenta: `WebSearch` y `WebFetch` (búsqueda y descarga hechas por el proveedor), `RemoteTrigger`, `CronCreate` y `Workflow` (tareas en la nube), `PushNotification` y `DesignSync`. No se comprobó cuáles funcionan en modo headless. **Decisión:** se bloquean por versión de agente (`disallowed_tools`), y por defecto todo sigue permitido; el riesgo queda en lo que cada admin deje abierto. En Codex no hay cómo bloquear herramientas por nombre. Se reduce además con una cuenta de Claude dedicada a la fábrica, sin conectores.
- Un video largo puede no caber en Slack.

## Tecnologías

| Pieza | Elección |
|---|---|
| Lenguaje | TypeScript, Node 22, pnpm workspaces |
| API | Fastify, SSE para logs en vivo |
| Base de datos | Postgres 17 + Drizzle (migraciones versionadas) |
| Cola | Tabla en Postgres con `SKIP LOCKED` y un candado de aviso |
| Slack | Bolt for JS en Socket Mode, una instancia por agente |
| Panel | React + Vite + TanStack Query, servido por el contenedor `app` |
| Validación | Zod, compartido entre API, panel y runner |
| Autenticación | Correo y contraseña (argon2id) con cookie de sesión `HttpOnly` y token CSRF; membresía y rol por proyecto (más `superadmin` global) aplicados en un único punto de la API |
| Sandbox | Docker Sandboxes (`sbx`) detrás de la interfaz `SandboxDriver` |
| Despliegue | `docker compose` (servicios `app` y `db`); runner como proceso del host |
| Pruebas | Vitest |

## Estructura del repo

```
apps/server/       API, listeners de Slack, planificador
apps/web/          panel
apps/runner/       proceso del host: reclama trabajos y maneja sandboxes
packages/core/     tipos, esquemas Zod, estados de ejecución
packages/db/       esquema Drizzle y migraciones
packages/sandbox/  SandboxDriver: sbx y el driver falso de pruebas
packages/engines/  adaptadores claude y codex (comando headless, parseo de eventos)
seeds/             agentes y skills iniciales
docker-compose.yml, Dockerfile, CLAUDE.md, AGENTS.md
```

## Reglas

Las reglas 1 a 9 rigen hoy. Lo marcado **(0.1)** entra en vigor con la fase que lo implementa. Ya rigen, desde la fase 12, la regla 11 y lo que la regla 5 dice de las credenciales de git. Desde la fase 14 rige lo que la regla 8 dice de crear, editar y asignar flujos. Desde la fase 15, lo que la regla 4 dice de los flujos, y de la regla 6 el tiempo máximo por paso y por flujo; lanzar y cancelar un flujo desde el panel se audita (`flow_run.create`, `flow_run.cancel`). Desde la fase 16, lo que la regla 3 dice de un flujo activo por hilo y por agente de cara y de las ejecuciones de fondo. Desde la fase 17, lo que la regla 7 dice de las preguntas, el tiempo máximo por espera de la regla 6 y, de la regla 8, que las respuestas dadas en Slack quedan en la bitácora del flujo. La fase 18 no agrega reglas: la pregunta de una Revisión es una Pregunta más, y su revisor corre como cualquier ejecución que lee. La fase 19 tampoco: los archivos que pasan de un paso a otro los pide el runner con una conexión saliente y solo recibe los de su ejecución (regla 2); sus nombres viajan como dato dentro del pedido (regla 1); y la espera de una Entrega de archivos tiene su tiempo máximo (regla 6). Los ajustes tras las pruebas de la 0.1 tampoco: las herramientas bloqueadas son parte de la versión del agente, así que cada ejecución las registra con ella (regla 4); el autor de git del proyecto y los nombres de herramientas acaban como argumentos en el sandbox y se validan en `core` y otra vez en el runner y el adaptador; y el nombre de quien responde una pregunta es solo un dato para el panel. La fase 20 pone en vigor la regla 10 para el branch base, lo que la regla 1 dice de la Grabación, lo que la regla 3 dice del cupo de grabación, lo que la regla 5 dice de las credenciales de las pruebas y lo que la regla 6 dice de la limpieza de una grabación. La fase 21 pone en vigor el resto de la regla 10: del branch de un agente solo llega al host el bundle (como bytes que sirve el runner; la prueba sale del branch base, por decisión del usuario del 4 dic 2026), y su código nativo solo se compila con un «compilar» de un usuario permitido en Slack; el vencimiento y la falta de hilo nunca autorizan. El trabajo añadido «Evidencias del host» agrega a la regla 5 lo que entra al sandbox desde el host. El trabajo «MCP por agente» agrega a la regla 5 la excepción de los secretos de los encabezados MCP y a la regla 9 que el motor llama las herramientas MCP sin pedir permiso: solo se puede bloquear por nombre, no permitir. La fase M4 de multi-proyecto agrega a la regla 5 los perfiles de IA: la credencial de un motor puede ser la de un perfil del runner elegido por proyecto, registrada en el proxy para un solo sandbox. La M6 no agrega reglas: el clonado entre proyectos nunca copia un secreto ni su referencia (regla 5), nace por los mismos caminos y queda auditado en el destino (reglas 4 y 8), y agregar o quitar miembros también se audita (regla 8).

1. El plano de control nunca ejecuta en el host nada derivado de texto de Slack; ese texto viaja solo como dato al prompt dentro del sandbox. **(0.1)** Tampoco elige comandos: un paso Grabación recibe solo el nombre de una prueba que existe en el repo, y el runner lo valida.
2. El runner solo hace conexiones salientes y solo ejecuta lo que el plano de control le asigna.
3. Solo usuarios y canales permitidos lanzan ejecuciones; una ejecución activa por hilo y por agente; concurrencia global limitada. **(0.1)** Un flujo activo por hilo y por agente de cara; las ejecuciones de fondo no ocupan hilo; las grabaciones tienen su propio cupo, una por simulador.
4. Agentes y skills son datos versionados; cada ejecución registra las versiones exactas que usó. **(0.1)** Los flujos también: cada ejecución de flujo registra la versión del flujo, de cada agente y de cada skill, resueltas al crearla.
5. Los secretos se guardan cifrados, nunca se devuelven completos por la API y no entran al sandbox. Las credenciales de los motores las inyecta el proxy de `sbx` desde el host. **(0.1)** Las credenciales de git y las de las pruebas viven solo en el host del runner. **(Evidencias y referencia del host)** Lo único del host que entra a un sandbox, además del clon del repo y de lo que el runner copia (skills, archivos entre pasos y, en el análisis de una corrida, el material de esa corrida, sin valores de secretos), son dos carpetas **del proyecto** (nunca la raíz), las dos **de solo lectura**: la de evidencias, solo en los pasos que la piden, que nunca lleva credenciales ni el video del ingreso; y la de referencia (varios repos por proyecto, R3), en toda ejecución de agente de un proyecto con más de un repo, con una copia del branch base de los demás repos del proyecto. Las rutas las decide el host del runner: del plano de control solo llega un booleano (evidencias) o, de cada repo de referencia, su nombre, su URL, su branch y el nombre de su cuenta de git, nunca una ruta ni una credencial. Nunca se monta algo escribible. **(MCP por agente)** Excepción acotada: el valor de los secretos citados en los encabezados de un servidor MCP del agente (solo remoto y solo con Claude) sí llega al sandbox, en un archivo 0600 fuera del repo y de los artefactos; viaja únicamente al runner autenticado y nunca en un argumento, evento o registro. Un motor con permisos omitidos puede leerlo, así que se usan tokens de mínimo alcance y se bloquean herramientas por servidor. Ver `docs/fases/mcp-agentes.md`. **(APIs externas)** El secreto de una API externa del agente **no** entra al sandbox y no es una excepción: el runner lo registra en el proxy de `sbx` para ese sandbox (por la entrada estándar) y el motor solo recibe un marcador en una variable; el proxy lo sustituye al salir hacia el host declarado. Se borra antes de informar el final. El agente no lo ve, pero puede usarlo contra ese host: tokens de mínimo alcance. Ver `docs/fases/apis-externas.md`. **(Perfiles de IA)** La credencial de un motor puede ser la de un perfil del proyecto en vez del login global, y tampoco entra al sandbox: el plano de control y la base solo conocen el **nombre** del perfil (`projects.engine_profile`); el valor vive en el host del runner (`RUNNER_ENGINE_PROFILES`), que lo lee en cada ejecución y lo registra en el proxy de `sbx` solo para ese sandbox, por la entrada estándar. Nunca va en un argumento, evento, registro, error ni artefacto, ni viaja al plano de control. Se borra después de eliminar el sandbox y antes de informar el final, también si el sandbox no llegó a existir, y nunca se toca el login global. El motor puede usarla mientras corre (es su credencial) pero no leerla. Ver [Perfiles de IA por proyecto](#perfiles-de-ia-por-proyecto).
6. Toda ejecución tiene tiempo máximo; al terminar o fallar, su sandbox se elimina. **(0.1)** Hay tiempo máximo por paso, por espera y por flujo; una grabación detiene sus procesos y borra su carpeta igual que una ejecución elimina su sandbox.
7. Los eventos de Slack se deduplican por `event_id` y se responde en el hilo de origen. **(0.1)** Una pregunta admite una sola respuesta válida: la acción de un botón se acepta solo si el paso sigue esperando.
8. Toda acción administrativa del panel queda en el registro de auditoría. **(0.1)** Crear, editar y asignar flujos se audita; las respuestas dadas en Slack quedan en la bitácora del flujo.
9. Los motores corren con permisos omitidos únicamente dentro del sandbox, nunca en el host.
10. **(0.1) Excepción de grabación.** En el host solo corre código del repo durante un paso Grabación y en un runner con cupo de grabación. Del branch base, lo que la receta necesite. Del branch de un agente, únicamente el bundle de JavaScript generado en el sandbox; compilar lo nativo de ese branch exige una respuesta afirmativa de un usuario permitido en Slack.
11. **(0.1) Push.** Solo el runner hace push, solo al branch `code-mill/…` del requerimiento, sin forzar y pasando las dos barreras. Nunca al branch base ni a los prohibidos. Las credenciales de git viven solo en el host del runner: un proyecto puede elegir una cuenta, pero lo que viaja es el nombre del perfil, nunca la llave.
12. **(0.1) Confianza.** Registrar un proyecto es confiar en su contenido: solo un `superadmin` lo hace (desde la M2 de multi-proyecto; antes, el `admin` global). Clonar a un proyecto no registra ningún repo: copia agentes, skills y flujos, que solo corren dentro de un sandbox.

## Límites conocidos

- Repos privados: el espejo usa las credenciales de `git` del host, también para el push. Por repo solo se elige un perfil de llave SSH del runner (`git_account`); no hay credenciales https, y todos los runners que puedan tomar las ejecuciones del proyecto deben tener los perfiles de sus repos.
- Varios repos por proyecto ([`fases/multi-repo/README.md`](fases/multi-repo/README.md)): una ejecución escribe en un solo repo (no hay un sandbox con varios repos escribibles); la receta de grabación y la carpeta de evidencias siguen siendo una por proyecto, así que en la práctica se graba un solo repo por proyecto; la carpeta de referencia trae solo el branch base, no el trabajo en curso de otros pasos, y sincronizarla cuesta un `git fetch` por repo antes de cada ejecución; y `claimRun` no filtra por cuenta de git: una ejecución cuyo repo usa un perfil que el runner no tiene falla sin sandbox, nombrando el perfil.
- Perfiles de IA: la credencial de un perfil es un token o una clave que el dueño del host renueva a mano (o con un `command`); no hay OAuth por perfil. Una ejecución de un proyecto cuyo perfil no tiene ningún runner espera en cola sin vencer. Un perfil sin fuente para el motor del agente hace fallar la ejecución; no usa el login global.
- Los commits de un agente salen con el autor del proyecto (`git_author_name` y `git_author_email`), como autor y como committer. El runner lo fija con `git config --global` dentro del sandbox antes de arrancar el motor; se lee al reclamar, como las barreras. Es una atribución, no un control: el agente puede cambiarlo (`--author`, `-c user.name=…`) y ninguna de las dos barreras lo comprueba: rechazar el push por el autor sería una regla nueva que haría fallar un paso por algo que no protege nada. Si se quiere, es una decisión pendiente.
- El espejo acumula branches locales `code-mill/*` y referencias `refs/sandboxes/*`; los branches `code-mill/*` viejos del remoto tampoco se borran.
- Si un runner muere después del push y antes de informar, la ejecución vuelve a la cola y el nuevo intento sigue sobre el branch ya subido.
- La ruta del espejo aparece en los eventos, porque dentro del sandbox el repo queda en la misma ruta que en el host. Conviene un `RUNNER_WORK_DIR` neutro.
- El espejo no se borra cuando un proyecto se desactiva o cambia de URL.
- Ninguna de las dos imágenes trae Node, Java ni compiladores. Node lo instala cada ejecución con la skill `preparar-node`; nada se conserva de una ejecución a otra.
- La memoria del sandbox es una sola por runner (`RUNNER_SANDBOX_MEMORY`). Las pruebas de la app móvil del proyecto de referencia no caben en 4 GB; con 8 GB pasan.
- Un proyecto no puede traer sus propios servidores MCP: el motor ignora `.mcp.json`.
- El costo solo lo informa Claude. Sin confirmar: si con dos eventos `result` el costo guardado es el acumulado o el del último tramo.
- No hay tope de costo por ejecución.
- La lista de ejecuciones muestra las 100 más recientes, sin paginación.
- El flujo SSE consulta la base cada 400 ms por conexión abierta; con muchas pestañas convendría `LISTEN/NOTIFY`.
- No hay cambio de contraseña ni visor del registro de auditoría (la del proyecto se consulta por `GET /api/p/:projectId/audit`; la global, solo en la base).
- Multi-proyecto: los runners, la concurrencia y la pausa son globales (un runner toma ejecuciones de cualquier proyecto cuyo perfil de IA tenga; la cuenta de git no se filtra al reclamar: si le falta, la ejecución falla antes de clonar, nombrando el perfil); los perfiles de IA y las cuentas de git se administran en archivos del host, no desde el panel; y un admin de proyecto no puede cambiar los datos de su proyecto (repo, red, perfil), que son de superadmin.
- Clonado entre proyectos: copia solo la versión vigente, no comparte nada (un cambio en el origen no llega al destino), no copia secretos ni lo no versionado de un agente, y no trae por su cuenta lo que un elemento necesita: hay que elegirlo.
- Agregar un miembro por correo le deja saber a un admin de proyecto si una dirección concreta tiene cuenta.
- De dos agentes con los mismos tokens de Slack conecta el más antiguo, aunque el otro estuviera conectado antes.
- A cada agente le llega la mención de otro como texto (`<@U…>`); no sabe que es otro agente.
- El límite de intentos de inicio de sesión vive en memoria y, detrás de Docker, el límite por dirección es en la práctica global.
- El runner no arranca solo: si se cierra su terminal, las ejecuciones quedan en cola sin avisar en el hilo.

## Verificación

- `docker compose up` deja el panel accesible e iniciar sesión funciona con la base recién migrada.
- Unitarias (Vitest): estados de ejecución, reclamo concurrente sin duplicados, parseo de eventos de cada motor, con un `SandboxDriver` falso. El espejo y el push se prueban con `git` real sobre repos locales: un caso por cada rechazo de la barrera 1 (con un hook que lo deja pasar todo) y de la barrera 2 (con `git push` directo y el hook fijado).
- Integración: `pnpm test:sbx` completa una ejecución con cada motor, comprueba que Claude arranca, con un agente sin MCP, sin servidores MCP y sin las herramientas bloqueadas (y que sin la opción sí las tiene), que el commit de una ejecución que escribe sale con el autor del proyecto con los dos motores, sube el branch de una que escribe a un remoto local, comprueba que una de solo lectura no sube nada, que un paso de un flujo deja una `salida.json` que cumple su esquema y que cancelar mientras el sandbox se prepara no deja ninguno, y al final `sbx ls` no muestra sandboxes `cm-`.
- Multi-proyecto se prueba con dos proyectos en cada base de pruebas (`createTestContext`): `access.test.ts` (la matriz de personas contra cada nivel y la lista cerrada de rutas globales), `isolation.test.ts` (cada ruta con el id de otro proyecto responde 404 y no toca nada), `multi-project.test.ts` (servicios, reclamo y Slack con los mismos nombres en los dos), `clone.test.ts` (clonado de punta a punta con dos admins y una persona que lee el origen y administra el destino: qué cruza, qué no, y que al runner del destino no le llega nada del origen), `members.test.ts`, `slack-shared-tokens.test.ts` y `secrets.test.ts`, que captura cada respuesta.
- El motor de flujos se prueba en `apps/server/src/flow-runs.test.ts` con un runner de mentira (la prueba habla el protocolo del runner) y avanzando el motor a mano.
- La grabación (fase 20) se prueba en `apps/runner/src/recording/recording.test.ts` con un host falso (`FakeRecordingHost`): orden de las etapas, recompilar solo si cambió la huella, validación de la prueba sin ejecutar nada, cancelar y vencer sin dejar procesos ni carpeta, recorte y recompresión del video, credenciales tachadas y entorno sin el token. Los grupos de procesos, el entorno explícito y la gracia (con `SIGTERM` o `SIGINT`) se prueban con procesos de verdad (`packages/sandbox/src/sbx.test.ts`). `pnpm test:sbx` no graba: grabar se prueba a mano en el Mac (ver la fase 20). La del branch del requerimiento (fase 21) se prueba en `recording/branch.test.ts` (sin cambio nativo no hay Metro, ni instalar, ni compilar, ni nada corre en el clon del branch; la prueba que corre es la del base aunque el branch tenga otra con el mismo nombre, y una que solo está en el branch hace fallar la grabación sin lanzar procesos; sin autorización no compila; con ella compila, graba y reinstala el base), el paquete y el servidor del bundle con HTTP de verdad en `bundle-archive.test.ts`, el bundle de un paso que escribe en `runner.test.ts`, `checkoutBranch` con `git` de verdad, y el motor con sus tres ramas en `flow-runs.test.ts` y `slack.test.ts`.

Recorrido manual de punta a punta, con un runner real:

- **Panel:** lanzar una ejecución y ver crecer el log; lanzar una que escribe y ver su branch en el remoto; recargar la página a mitad; reiniciar `app` a mitad y comprobar que el log se reanuda sin huecos; cancelar en curso y **mientras el sandbox se prepara**; pausa general; relanzar.
- **Slack:** mención en el canal del proyecto → reacción, "Recibido" y respuesta en el hilo; respuesta sin mención → ejecución con el contexto del hilo; `cancelar` → cancelada; usuario quitado del proyecto → ignorado; desactivar y activar el agente → el listener se cierra y se reabre sin reiniciar `app`.
- **Dos agentes:** mencionar a los dos en un mensaje crea dos ejecuciones a la vez en el mismo hilo, cada una con sus skills.
- **Versiones:** editar el agente y confirmar que la ejecución anterior conserva su versión.
- **Negativas:** evento duplicado no crea segunda ejecución; con el runner apagado la ejecución queda en cola y el panel lo muestra.

La verificación de la 0.1 está en cada fase y se reúne en la fase 24.
