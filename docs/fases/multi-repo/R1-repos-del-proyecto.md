# Fase R1. Repos del proyecto

## Objetivo

Que un proyecto tenga varios repos de git como datos: tabla, API y panel. **Nada cambia todavía en lo que se ejecuta**: toda ejecución sigue trabajando sobre el repo principal.

## Requisitos previos

Rama `multi-proyecto` (M0 a M6). Leer `CLAUDE.md`: «Proyectos y skills», «Multi-proyecto: esquema, clonado y semillas» y «Branches y push».

## Tareas

- [x] Esquema: tabla `project_repos` (`name` único por proyecto, `kind` `work` | `reference`, `repo_url`, `default_branch`, las tres listas del push, `git_account`, `is_default`, `active`). Un solo principal por proyecto (índice único parcial), que es de trabajo y está activo (`check`). El repo no cambia de proyecto (trigger `project_repos_project_immutable`, con la función de la 0018).
- [x] Migración `0020_repos_del_proyecto`: cada proyecto conserva su repo como repo `principal`, con los mismos valores, y esas columnas salen de `projects`. Se quedan en el proyecto: red permitida, autor de los commits y perfil de IA.
- [x] `core`: `projectRepoSchema`, `PROJECT_REPO_KINDS`, nombre del repo (`PROJECT_REPO_NAME_PATTERN`), esquemas de petición de repos, `MAX_PROJECT_REPOS`.
- [x] API: `POST /api/projects/:id/repos` y `PATCH /api/projects/:id/repos/:repoId`, globales y de superadmin, con auditoría (`project_repo.create`, `project_repo.update`). El detalle del proyecto incluye `repos`; la lista, `repoCount` y `defaultRepo`. `POST /api/projects` crea el proyecto con su repo principal; `PATCH /api/projects/:id` ya no lleva datos del repo.
- [x] Servicios: lo que leía el repo en `projects` (`insertRun`, `buildAgentJob`, `buildRecordingJob`, `createFlowRun`, `feedback.ts`) lee el principal con `loadDefaultRepo` (`apps/server/src/projects/repos.ts`).
- [x] Semillas: `projects/<nombre>.json` conserva su formato; lo del repo va al repo principal.
- [x] Panel: pestaña «Repos» en Ajustes del proyecto (`pages/ProjectRepos.tsx`, lógica en `lib/repo-draft.ts`); el alta de un proyecto pide su repo principal; el formulario de datos ya no trae los campos del repo.
- [x] Pruebas: `project-repos.test.ts` en `packages/db` (restricciones, traspaso de la migración, semillas) y en `apps/server` (rutas), `GLOBAL_ROUTES`, panel.

## Fuera de alcance

Elegir el repo de una ejecución (R2) y la carpeta de referencia (R3). El runner, `RepoMirror` y el `pre-push` no se tocan en esta fase.

## Criterio de terminado

Un superadmin crea un proyecto con tres repos, cada uno con su cuenta, desde el panel; una base con el esquema anterior migra sin perder datos; `pnpm lint`, `pnpm typecheck` y `pnpm test` pasan; una ejecución se comporta igual que antes.

## Notas de cierre

### Qué quedó

- `project_repos` es la única fuente de los datos de un repo. `projects` ya no tiene `repo_url`, `default_branch`, `forbidden_branches`, `protected_paths`, `forbidden_commit_prefixes` ni `git_account`.
- Reglas de la API de repos: el nombre es único por proyecto (409); un repo no se borra, se desactiva; el principal no se desactiva ni pasa a referencia, y uno de referencia o inactivo no puede ser el principal (409: antes se elige otro); hacer principal a otro (`isDefault: true`) suelta al anterior en la misma transacción; la cuenta de git se comprueba contra la URL con la fila resultante (`gitAccountProblem`); 20 repos por proyecto como mucho; un repo de otro proyecto responde el mismo 404 que uno que no existe.
- El trabajo del runner no cambió de forma: `job.project.repoUrl`, `defaultBranch`, las listas y `gitAccount` salen de `project_repos` (en la R1, del principal; desde la R2, del repo de la ejecución).

### Pruebas

- `pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm test` pasan.
- La migración se aplicó a **una copia** de la base real (3 proyectos, 30 ejecuciones): cada proyecto quedó con su repo `principal` y los mismos valores, comparados campo por campo, y cada ejecución en el repo principal de su proyecto. La copia se borró.

### Desvíos del plan

1. **`runs.repo_id` y `agents.repo_id` van en la misma migración 0020**, no en una aparte. La R2 se hizo en la misma sesión (lo pidió el usuario), antes de aplicar la 0020 a ninguna base real: así el relleno «toda ejecución anterior trabajó sobre el principal» es exacto, porque en ese momento cada proyecto tiene un solo repo. Lo que usa esas columnas está en la R2.
2. **No hay `GET /api/projects/:id/repos`.** Los repos salen en el detalle del proyecto (`GET /api/projects/:id`), que ya ven sus miembros.
3. **`PATCH /api/projects/:id` descarta en silencio los campos del repo** (el esquema no los conoce). Un cuerpo que solo traiga campos del repo responde 400 «No hay ningún cambio». Quien use la API a mano para cambiar la URL o las barreras debe ir a la ruta del repo. La respuesta del detalle y de la lista también cambió de forma (`repos`, `defaultRepo`, `repoCount`); la skill local `crear-flujo` se ajustó.
4. Los repos son de superadmin, como el resto de los datos del proyecto, porque acaban como argumentos de `git` en el runner.

### Pendiente con el usuario

- **La migración 0020 no está aplicada a la base real y no tiene vuelta atrás**: quita seis columnas de `projects`. Se aplica sola al arrancar `app` con este código (`docker compose up -d --build` o `pnpm dev`). **Antes, un volcado** en `~/code-mill-backups/`, como con la 0018 y la 0019. Mientras tanto, el contenedor `app` que está corriendo sigue con el código anterior.
- Revisar en el navegador, en claro y en oscuro: la pestaña «Repos» (agregar, editar, hacer principal, desactivar), el alta de un proyecto con su repo principal, la lista de proyectos, el selector de repo del agente y el de cada paso en el diseñador de flujos. Las pruebas del panel son de `renderToString`: no recorren los formularios.

### Para la R2

- Renombrar un repo deja inválido un flujo guardado que lo cite por nombre, como ya pasa con los agentes.
