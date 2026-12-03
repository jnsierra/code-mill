# Fase 2. Base de datos y modelo

## Objetivo

Definir el modelo de datos completo del plano de control con migraciones versionadas.

## Requisitos previos

Fase 1 terminada.

## Tareas

- [x] `packages/db` con Drizzle y migraciones que corren al arrancar `app`.
- [x] Tablas:
  - `projects`, `project_slack_channels`, `project_slack_users` (permitidos)
  - `agents`, `agent_versions` (motor, modelo, prompt, límites), `agent_version_skills`
  - `skills`, `skill_versions`, `skill_files`
  - `runners`
  - `runs` (agente y versión, proyecto, origen, hilo de Slack, estado, runner, tiempos, costo), `run_events`, `run_artifacts`
  - `secrets` (valor cifrado), `users`, `sessions`, `audit_log`, `settings`
  - `slack_events` (para deduplicar por `event_id`)
- [x] Estados de ejecución y sus transiciones válidas en `packages/core`, con esquemas Zod de cada entidad.
- [x] Restricción en base: una sola ejecución activa por hilo de Slack.
- [x] `seeds/`: un proyecto de ejemplo, un agente y una skill iniciales; comando para cargarlos.

## Fuera de alcance

API, panel, cifrado de secretos (la columna existe; el cifrado llega en la fase 5).

## Criterio de terminado

Con la base vacía, `app` arranca, aplica las migraciones y carga los datos iniciales; las pruebas de transiciones de estado y de restricciones pasan.

## Cómo verificar

Borrar el volumen de Postgres, `docker compose up`, y comprobar las tablas y los datos iniciales. `pnpm test` en `packages/core` y `packages/db`.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Drizzle 0.45 estable** (`drizzle-orm` 0.45.4, `drizzle-kit` 0.31.11) sobre el driver `pg`. La 1.0 sigue en versión candidata. `apps/server` ya no crea su propio `Pool`: usa `createDatabase` de `@code-mill/db`.

**Arranque de `app`.** Antes de aceptar tráfico: aplica las migraciones pendientes, crea los ajustes por defecto que falten y, si no hay ningún proyecto, skill ni agente, carga `seeds/`. Si la base no responde al arrancar, el proceso termina con error y Compose lo reintenta. Las migraciones corren con dependencias de producción (el migrador de `drizzle-orm`, sin `drizzle-kit`) y bajo un candado de Postgres, para que dos arranques simultáneos no choquen.

**Datos iniciales.** Al arrancar solo se cargan en una base vacía, así un reinicio no resucita lo que un administrador borró. `pnpm db:seed` es distinto: crea por nombre lo que falte y no toca lo que existe. Lo que trae `seeds/`:

| Tipo | Nombre | Detalle |
|---|---|---|
| Proyecto | `ejemplo` | `https://github.com/octocat/Hello-World.git`, rama `master`, motor `claude` |
| Skill | `explorar-repo` | Solo `SKILL.md`, versión 1 |
| Agente | `agente-question` | `claude`, modelo `sonnet`, 900 s, 40 turnos, con `explorar-repo` en "la última" |
| Ajustes | `max_concurrent_runs` = 4, `paused` = false | 4 es lo que midió la fase 0 |

Formato de `seeds/`: `projects/<nombre>.json`, `skills/<nombre>/SKILL.md` más adjuntos, `agents/<nombre>/agent.json` y `ROLE.md`.

**Estados de ejecución** (`packages/core/src/run-status.ts`). Los valores van en inglés, como el resto de los identificadores:

| Estado | Significado | Puede pasar a |
|---|---|---|
| `queued` | En cola | `preparing`, `cancelled` |
| `preparing` | Un runner la reclamó y crea el sandbox | `running`, `failed`, `timed_out`, `cancelling`, `queued` |
| `running` | El motor trabaja | `succeeded`, `failed`, `timed_out`, `cancelling`, `queued` |
| `cancelling` | Se pidió cancelar; falta que el runner elimine el sandbox | `cancelled`, `failed` |
| `succeeded`, `failed`, `cancelled`, `timed_out` | Finales | ninguno |

Los cuatro primeros son los "activos". Volver a `queued` existe para la recuperación de la fase 6 (runner que dejó de latir). Las transiciones se validan en la aplicación (`assertRunTransition`); la base no las impone.

**Una ejecución activa por hilo de Slack.** Índice único parcial `runs_one_active_per_slack_thread` sobre `(slack_channel_id, slack_thread_ts)` para los estados activos. Las ejecuciones sin hilo (panel, API) no tienen límite.

**Otras restricciones en base**, todas con prueba:

- La versión registrada en una ejecución es del agente registrado, y la versión de skill fijada en un agente es de esa skill (claves foráneas compuestas).
- No se puede borrar un agente, proyecto o versión de skill que una ejecución usó.
- Una ejecución de origen Slack lleva canal e hilo.
- Agentes y skills no repiten número de versión; los eventos de una ejecución no repiten `seq`.
- Las rutas de `skill_files` son relativas y no contienen `..`.
- Un canal de Slack pertenece a un solo proyecto.
- El correo de un usuario es único sin distinguir mayúsculas.
- `slack_events` tiene `event_id` como clave primaria.

**Versionado.** `agent_versions` y `skill_versions` no se modifican; la vigente es la de número mayor, sin columna "versión actual". Restaurar una versión anterior es crear una nueva con ese contenido. En `agents` queda lo no versionado: nombre, descripción, activo y las referencias a los secretos de Slack. En `agent_version_skills`, `skill_version_id` en `null` significa "la última".

**Esquemas Zod por entidad** en `packages/core/src/entities.ts`. No incluyen campos sensibles (`password_hash`, `token_hash`, `encrypted_value`) ni el contenido binario de `skill_files`. `packages/db/src/schema/core-sync.ts` hace fallar `pnpm typecheck` si una tabla y su esquema dejan de coincidir. Los enumerados de Postgres se construyen a partir de las listas de `core`.

**Identificadores.** UUID v4 generado por Postgres, salvo `run_events` y `audit_log`, que usan un entero creciente. `updated_at` lo actualiza Drizzle en cada `update`; no hay triggers.

**Pruebas contra Postgres real.** Las de `packages/db` usan el Postgres de Docker: cada archivo crea una base temporal `codemill_test_<azar>`, le aplica las migraciones y la borra al terminar. Por eso `pnpm test` ahora necesita `pnpm db:up`; sin base fallan con un mensaje que lo dice.

### Desvíos del plan

- **Tabla extra `run_skills`.** No estaba en la lista. Guarda la versión exacta de cada skill que recibió una ejecución; sin ella no se cumple la regla 4 cuando el agente tiene una skill en "la última".
- **`run_artifacts` no guarda el contenido**, solo `storage_key`, nombre, tipo y tamaño. Los artefactos pueden ser grandes (video) y el almacén se define en la fase 6.
- **`secrets.encrypted_value` es una sola columna binaria.** La fase 5 decide cómo empaqueta ahí el vector de inicialización y la etiqueta de AES-256-GCM.
- **Los usuarios se identifican por correo** (`users.email`). La arquitectura dice "usuario y contraseña" sin precisar; la fase 3 puede cambiarlo con una migración.
- **Runners con `enabled` en vez de un estado.** Si un runner está en línea se deduce de `last_heartbeat_at`.
- Sin cambios en `docs/arquitectura.md`.

### Pendientes para la fase 3

- Las tablas `users`, `sessions` y `audit_log` existen pero nada las usa. `sessions.token_hash` espera el hash del identificador de la cookie, no el identificador.
- Los datos iniciales no crean ningún usuario; el primer administrador es tarea de la fase 3.
- Cambiar el esquema: editar `packages/db/src/schema/`, ajustar el esquema Zod en `core`, `pnpm db:generate --name <nombre>` y confirmar el SQL generado. Las migraciones ya aplicadas no se editan.
- La regla "una activa por hilo" es por hilo, no por agente e hilo. La fase 10 debe decidir qué pasa al mencionar a dos agentes en el mismo mensaje; si cada uno debe tener su ejecución, el índice necesita incluir `agent_id`.
- El proyecto `ejemplo` no tiene canales ni usuarios de Slack asociados; se agregan desde el panel (fase 4) o en la fase 9.
- El modelo `sonnet` del agente inicial es un alias del CLI de Claude; se confirma en la fase 7 al correr de verdad.
- Al agregar `packages/db` hubo que sumarlo al `Dockerfile` (manifiesto, `dist`, `migrations`) junto con `seeds/`. Lo mismo aplicará a `packages/sandbox` y `packages/engines` si el servidor llega a depender de ellos.
