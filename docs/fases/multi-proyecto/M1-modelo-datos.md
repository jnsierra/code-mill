# Fase M1. Modelo de datos y migración

## Objetivo

Que la base conozca proyectos como inquilinos: membresía con rol por proyecto y `project_id` en agentes, skills, flujos, secretos y auditoría, con una migración que lleve lo existente a un proyecto elegido.

## Requisitos previos

Ninguno. Leer `CLAUDE.md` (esquema Drizzle, "las migraciones ya aplicadas no se editan", Zod en `packages/core/src/entities.ts`) y los esquemas de `packages/db/src/schema/` (`agents.ts`, `skills.ts`, `flows.ts`, `admin.ts`, `projects.ts`, `runs.ts`, `flow-runs.ts`).

## Tareas

- [x] Tabla `project_members` (usuario, proyecto, rol lector/operador/admin; único por par; borrado en cascada).
- [x] `users.is_superadmin` (booleano). Se conserva `users.role` hasta la M2 para no romper rutas; documentarlo como transitorio.
- [x] `project_id NOT NULL` en `agents`, `skills`, `flows` y `secrets`; `project_id` nulo en `audit_log` (acciones globales).
- [x] Nombres únicos por proyecto: sustituir los `unique(name)` por `unique(project_id, name)` en agentes, skills, flujos y secretos.
- [x] Claves foráneas compuestas para que no se crucen proyectos: `runs` con su agente y `flow_runs` con su flujo (el agente de cara de una corrida **no** lleva clave compuesta, ver la regla 1 y las Notas de cierre); `agent_version_skills` con la skill; `agents.flow_id` con el flujo; los secretos citados por un agente (`slack_*_secret_id`) con el mismo proyecto. Donde Postgres no lo permita, un `check` o una validación en el servicio con su prueba (ver Notas de cierre).
- [x] `projects.engine_profile` (texto nulo, solo el nombre de un perfil; un perfil trae una fuente por servicio, ver M0; la validación y el uso son de la M4).
- [x] Migración `0018_multi_proyecto` (`pnpm db:generate --name multi_proyecto`, con el SQL reescrito a mano para que el backfill vaya entre «agregar la columna» y «NOT NULL»). **Reglas del backfill** (decididas el 11 dic 2026; sustituyen a «un proyecto elegido»; la 1 y la 4 se reescribieron ese mismo día con la decisión sobre `agente-fabric`):
  1. El proyecto de un agente lo deciden sus ejecuciones (`runs.project_id`). Con ejecuciones en más de un proyecto, **aborta y lista**. Haber sido el agente de cara de una corrida (`flow_runs.agent_id`) no decide ni hace abortar: solo es el respaldo de un agente sin ninguna ejecución, que va al proyecto de esas corridas (y si son de más de un proyecto, **aborta y lista**).
  2. Un agente sin ejecuciones ni corridas, y las skills sin uso, van al **proyecto por defecto** (`MIGRATION_DEFAULT_PROJECT`, nombre o id; `runMigrations` lo pasa como parámetro de sesión `code_mill.default_project`). Sin valor y con un solo proyecto, ese; con varios y algo sin uso, aborta y lo pide.
  3. Los secretos siguen a lo que los cita: Slack, al proyecto del agente; MCP y APIs, al del agente cuya versión los usa. Sin uso, al por defecto. Usado por agentes de dos proyectos: **aborta y lista**.
  4. Un flujo va al proyecto de sus `flow_runs`; sin corridas, al de los agentes que cita (pasos Agente y Revisión de cualquier versión); si ninguno de esos tiene proyecto, al de los agentes que lo tienen asignado; sin nada, al por defecto. Los agentes que cita en sus pasos deben quedar en su mismo proyecto, y el flujo de cada corrida en el de la corrida: si no, **aborta y lista** (también si lo que decide son agentes de más de un proyecto). Tener el flujo asignado no es citarlo: un agente cuyo flujo asignado queda en otro proyecto **se desasigna** (`agents.flow_id = NULL`) y sale en el aviso del reparto («flujos desasignados: agente X, flujo Y (proyecto Z)»). Al agente de cara de una corrida ya hecha no se le exige nada: la historia no se reescribe.
  5. Una skill que usan dos proyectos (por agentes, por `run_skills` o por una API externa) **no se duplica**: aborta y lista, y se decide a mano.
  6. No cambia `runs.project_id` ni borra nada. Un proyecto inactivo sin datos no recibe nada.
  7. Antes de aplicar, la migración **imprime el reparto final** por proyecto y por entidad (aviso de Postgres, que `runMigrations` envía a `onNotice`; el servidor lo escribe en su log). Todo corre en una transacción: un aborto no cambia nada.
  - Además: los usuarios `admin` pasan a `is_superadmin`; todos los usuarios son miembros, con su rol actual, de cada proyecto que recibió datos o ya tenía ejecuciones (hoy todos ven todo; la M2 lo acota). `audit_log.project_id` se rellena cuando la entidad se atribuye a un proyecto (agente, skill, flujo, secreto, ejecución, corrida, proyecto); lo demás queda nulo (global).
- [x] La migración detecta ejecuciones cuyo agente quedaría en otro proyecto, corridas cuyo flujo quedaría en otro y flujos que citan en sus pasos agentes de otro, y aborta con la lista.
- [x] Esquemas Zod (`entities.ts`, enums) y `pnpm typecheck` que verifique que coinciden con las tablas.
- [x] `seed.ts`: los seeds entran a un proyecto dado (`projectName`; en el CLI, `SEED_PROJECT`; sin valor, el único proyecto de los seeds o de la base); `seed.test.ts` actualizado.
- [x] Capa temporal: las rutas siguen funcionando con el proyecto único (por ejemplo, un `resolveDefaultProject` marcado como temporal) para que nada se rompa hasta la M2.
- [x] Pruebas en `packages/db`: unicidad por proyecto, rechazo de cruces entre proyectos, backfill con uno y con varios proyectos.

## Fuera de alcance

Rutas nuevas, control de acceso, motor de ejecuciones, Slack, panel y perfiles de IA (solo las columnas).

## Criterio de terminado

Migración aplicada sobre una copia de una base con datos reales (con un proyecto y con varios), `pnpm lint && pnpm typecheck && pnpm test` en verde, y consultas SQL que muestran cero filas sin `project_id` en agentes, skills, flujos y secretos.

## Cómo verificar

`pnpm db:up && pnpm test --project db`; restaurar un volcado en una base temporal y correr la migración; probar el aborto con una ejecución que cruce proyectos.

## Notas de cierre

**Estado: terminada (11 dic 2026). La migración 0018 está aplicada a la base real y ya no se edita: todo cambio de esquema posterior es una migración nueva.** `pnpm lint`, `pnpm typecheck` y `pnpm test` en verde.

### Qué quedó

- **Esquema** (`packages/db/src/schema/`): `project_members` (rol `lector|operador|admin`, mismo enum `user_role`), `users.is_superadmin`, `projects.engine_profile`, `project_id NOT NULL` en `agents`, `skills`, `flows` y `secrets` (`ON DELETE RESTRICT`), `audit_log.project_id` nulo. `users.role` **se conserva y es transitorio hasta la M2**.
- **Únicos por proyecto**: `(project_id, name)` en los cuatro, y `(project_id, id)` en agentes, skills y flujos como destino de claves compuestas.
- **Cruces entre proyectos** (cada uno con prueba en `multi-project.test.ts`):
  - Clave compuesta: `runs` con su agente (`runs_project_agent_fk`); `flow_runs` y `agents.flow_id` con su flujo. **El agente de cara de una corrida no la lleva** (ver «Decisión: `agente-fabric`»): de `flow_runs.agent_id` queda solo la clave simple a `agents.id`.
  - **Trigger** (drizzle no lo expresa; vive solo en el SQL de la migración): secretos de Slack de un agente (`agents_slack_secrets_same_project`) y skills asignadas a un agente (`agent_version_skills_same_project`). No se usó clave compuesta porque `ON DELETE SET NULL` en una compuesta anularía también `project_id`, y `agent_version_skills` no tiene `project_id`.
  - **Trigger** que impide cambiar el proyecto de un agente, skill, flujo o secreto (`*_project_immutable`): pasarlo a otro proyecto es clonarlo (M6).
  - **Pendiente de la M2/M3, sin base de datos que lo impida**: los secretos y la skill citados dentro del JSON de una versión (`mcp_servers`, `external_apis`) son referencias en `jsonb`; el servicio debe comprobar que son del proyecto del agente al guardar la versión.
  - **Pendiente de la M3, sin base de datos que lo impida**: lanzar un flujo (`createFlowRun`, desde el panel, la API o Slack) debe exigir que el agente de cara sea del proyecto de la corrida. La base ya no lo impide, porque la clave compuesta se quitó para no reescribir la historia; es validación de servicio, con su prueba.
- **Capa temporal** (`apps/server/src/projects/default-project.ts`, marcada para borrar en la M2): lo que la API crea cae en `DEFAULT_PROJECT` (nombre) o, sin él, en el único proyecto activo o el más reciente. `createTestContext` crea `proyecto-de-pruebas`.
- **Zod**: `projectId` en `Agent`, `Skill`, `Flow`, `Secret`; `isSuperadmin` en `User`; `projectId` nulo en `AuditLogEntry`; `engineProfile` en `Project`; `ProjectMember` nuevo. `core-sync.ts` lo comprueba.
- **No se tocó**: las búsquedas por nombre (`eq(agents.name, …)`: mejorador, analista, pasos de flujo, `known` en `flows/definitions.ts`). Siguen valiendo mientras los nombres sean únicos de hecho; la **M3 debe acotarlas por proyecto** antes de que dos proyectos repitan un nombre.
- **Fuera de la migración**: no se consideran `skill_improvements` ni `flow_run_feedback` al repartir skills. La desasignación de un flujo no deja fila en `audit_log` (no es una acción del panel): queda en el aviso del reparto.

### Decisión: `agente-fabric` (opción 1, 11 dic 2026)

El bloqueo era la regla 1 tal como estaba: `agente-fabric` tiene 3 ejecuciones, todas de `ejemplo`, tenía asignado el flujo `desarrollo-jira` y fue el agente de cara de su única corrida, que es de `hnba-digitalapp`. Solo cruzaba por ser agente de cara.

El usuario eligió la **opción 1**: `agente-fabric` se queda en `ejemplo`, pierde el flujo, y la corrida de `hnba-digitalapp` conserva su agente de cara. Se implementó como regla general, sin ningún nombre en el SQL:

- **Regla 1**: deciden las `runs`. Las corridas donde el agente dio la cara solo son respaldo cuando no tiene ninguna ejecución (y entonces, en más de un proyecto, aborta).
- **Flujo asignado en otro proyecto**: se desasigna y se lista en el aviso, en vez de abortar. Antes, un agente con el flujo asignado contaba como «citado» por el flujo; ahora citar es solo aparecer en un paso Agente o Revisión, y eso sí sigue abortando.
- **Flujo sin corridas**: mandan los agentes citados en sus pasos; los asignados solo deciden si ningún citado tiene proyecto (y si son de varios proyectos, aborta).
- **Se quitó** la comprobación «el agente de cara de cada corrida en el proyecto de la corrida» (queda la del flujo de la corrida) y la clave compuesta `flow_runs (project_id, agent_id) → agents (project_id, id)`, en `schema/flow-runs.ts`, en el SQL de la 0018 y en `meta/0018_snapshot.json` (`pnpm db:generate --name comprobacion` dice que no hay cambios). La de `runs` con su agente no se relajó.

**Consecuencia para el usuario**: tras la migración `desarrollo-jira` queda **sin agente de cara** (ningún agente lo tiene asignado). Para lanzarlo desde Slack hace falta un agente de cara del proyecto `hnba-digitalapp` con el flujo asignado (crear uno con sus dos secretos de Slack, o asignárselo a uno que ya sea de ese proyecto); **eso lo hace el usuario**. Desde el panel o la API tampoco se puede lanzar hasta entonces: `createFlowRun` parte del flujo que tiene asignado el agente.

**Ojo hasta la M3**: el proyecto de una ejecución nacida en Slack lo pone el canal. Mencionar a `agente-fabric` en un canal de `ejemplo` lanza una ejecución suelta, como antes de tener flujo. En un canal de `hnba-digitalapp` la ejecución no se crea: `runs_project_agent_fk` rechaza un agente de `ejemplo` en una ejecución de `hnba-digitalapp`, y como ese error no es un `HttpError`, `handler.ts` no responde en el hilo (queda en el log del servidor). Lo mismo le pasa a cualquier agente mencionado en un canal de otro proyecto. La M3 debe validar en el servicio que el agente es del proyecto del canal y contestar con un texto claro.

### Cómo se probó la migración

Con pruebas que parten del esquema anterior (migraciones 0000–0017), lo llenan con SQL y aplican la 0018: un solo proyecto, varios con reparto, cada aborto (regla 1 con ejecuciones en dos proyectos y con corridas en dos sin ejecuciones, regla 2, 3, 4 y 5) con su mensaje y sin cambios, y el caso real (agente con ejecuciones en A, flujo asignado y corrida como agente de cara en B: agente en A, flujo en B, `flow_id` nulo, aviso que lo lista, corrida intacta).

Y sobre una copia de la base real (`pg_dump` → base `codemill_m1_copia`, borrada al final; en esa prueba la real no se tocó: se migró después, ver «Aplicación a la base real»), con `MIGRATION_DEFAULT_PROJECT=hnba-digitalapp`. La base tiene 3 proyectos (`ejemplo`, `hnba-digitalapp`, `grabacion-prueba` inactivo), 14 agentes, 12 skills, 1 flujo y 8 secretos. Reparto impreso (sin las líneas por entidad, que se resumen debajo; el aviso de flujos desasignados sale al final):

```
multi_proyecto: reparto final por proyecto
  ejemplo                agentes 2 (0 por defecto) | skills 2 (0 por defecto) | flujos 0 | secretos 4 (0 por defecto) | ejecuciones 11 (no cambian) | corridas 0 (no cambian)
  grabacion-prueba       agentes 0 (0 por defecto) | skills 0 (0 por defecto) | flujos 0 | secretos 0 (0 por defecto) | ejecuciones 0 (no cambian) | corridas 0 (no cambian)
  hnba-digitalapp        agentes 12 (9 por defecto) | skills 10 (2 por defecto) | flujos 1 | secretos 4 (0 por defecto) | ejecuciones 19 (no cambian) | corridas 1 (no cambian)
multi_proyecto: flujos desasignados: agente agente-fabric, flujo desarrollo-jira (proyecto hnba-digitalapp)
```

- En `ejemplo`: `agente-fabric`, `agente-question`, sus cuatro secretos de Slack y las skills `entregar-parche` y `explorar-repo`. Todo lo demás, en `hnba-digitalapp` (por defecto: los nueve agentes del flujo que aún no tienen ejecuciones y las skills `mejorar-skill` y `tmp-adjuntos`).
- Comprobado con SQL en la copia: cero filas sin `project_id` en `agents` (14), `skills` (12), `flows` (1) y `secrets` (8); `agente-fabric` en `ejemplo` con `flow_id` nulo y sus 3 ejecuciones en `ejemplo`; la corrida de `desarrollo-jira` sigue en `hnba-digitalapp` con `agente-fabric` de agente de cara; `flow_runs_project_agent_fk` no existe; 4 miembros en cada uno de los dos proyectos con datos.
- Con `agente-fabric` ya dentro del reparto no apareció ningún conflicto de skills (regla 5) ni de secretos (regla 3).

### Aplicación a la base real (11 dic 2026)

- Volcado previo: `~/code-mill-backups/pre-0018-2026-12-11.sql` (`pg_dump` completo, 1,4 MB). No se borra.
- Antes se restauró ese volcado en una copia nueva, se migró y se comprobó; el reparto impreso sobre la base real fue idéntico al de la copia (el de arriba). La copia se borró.
- `MIGRATION_DEFAULT_PROJECT=hnba-digitalapp pnpm db:migrate`: 19 migraciones aplicadas.
- Filas sin `project_id`: 0 de 14 agentes, 0 de 12 skills, 0 de 1 flujo, 0 de 8 secretos. `agente-fabric` en `ejemplo`, sin flujo. 4 miembros en `ejemplo` y 4 en `hnba-digitalapp`; el único `admin` quedó `is_superadmin`.
- **El contenedor `app` no se reconstruyó**: sigue con la imagen anterior a la 0018 (responde `/health`), y lo que intente crear agentes, skills, flujos o secretos fallará por `project_id`. Hay que reconstruirlo (`docker compose up -d --build`) cuando el código de la rama esté listo para usarse.

### Pendiente con el usuario

- Para volver a lanzar `desarrollo-jira` (desde Slack, el panel o la API): un agente de cara de `hnba-digitalapp` con el flujo asignado.
