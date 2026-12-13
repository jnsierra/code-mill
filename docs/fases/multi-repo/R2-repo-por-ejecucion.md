# Fase R2. Cada ejecución en su repo

## Objetivo

Que una ejecución trabaje sobre el repo que le toca: el de su paso, si el flujo lo dice; si no, el de su agente; si no, el principal del proyecto. Un flujo puede escribir en varios repos y entregar un branch en cada uno.

## Requisitos previos

R1 (leer sus notas de cierre: `runs.repo_id` y `agents.repo_id` se hacen aquí). `CLAUDE.md`: «Branches y push», «Flujos», «Motor de flujos», «Grabación».

## Tareas

- [x] Esquema y migración: `runs.repo_id` NOT NULL (relleno con el principal) y `agents.repo_id` nulo (= principal), con clave compuesta `(project_id, repo_id)` hacia `project_repos`, como las de la 0018. _Van en la misma 0020 de la R1._
- [x] Agente: `PATCH …/agents/:id` acepta `repoId` (repo de trabajo y activo del mismo proyecto), como `flowId`; selector «Repo» en el panel. No es un campo versionado.
- [x] `createRun` fija `runs.repo_id` (paso → agente → principal); siempre de trabajo, activo y del proyecto (`HttpError`; al reclamar, `ProjectScopeError`). `workBranchProblem` se comprueba contra **ese repo** (`insertRun`, `createFlowRun`).
- [x] Trabajo del runner: `job.project.repoUrl`, `defaultBranch`, las tres listas y `gitAccount` salen del repo de la ejecución; se agrega `project.repoName`. `RepoMirror`, `git-accounts.ts` y `pre-push` **no cambian**.
- [x] En qué repos quedó el branch: `pushedRepos` (`flows/service.ts`) lo saca del repo de cada ejecución con un `push` de estado `pushed`. La Entrega de branch los nombra si son más de uno; `flows/feedback.ts` lee el branch en el repo del último `pushed`. _El evento `push` no cambió: ver desvíos._
- [x] Flujos: `config.repo` opcional (nombre) en pasos Agente y Grabación; `validateFlowDefinition` recibe los repos del proyecto; código nuevo en `FLOW_PROBLEM_CODES` (repo desconocido, inactivo o de referencia). La Revisión hereda el repo de su autor. Una Grabación `source: 'branch'` usa el repo del paso que dejó el bundle.
- [x] Grabación: una Grabación puede nombrar su repo; del branch y sin nombrarlo, graba el del paso que dejó el bundle. La receta y la carpeta de evidencias siguen siendo una por proyecto. _`evidencia.json` no cambió: ver desvíos._
- [x] Panel: selector de repo por paso (`FlowForm.tsx`, `stepAnchors`, `without`), repo en el detalle de una ejecución y branches por repo en el detalle de una corrida.
- [x] Clonado entre proyectos: el repo de un agente se reubica por nombre (si falta, nace sobre el principal y va en `pending`); un flujo que cita un repo que falta en el destino falla al guardarse y lo dice. Los repos no se clonan.
- [x] Corregir `docs/arquitectura.md` (multi-proyecto): `claimRun` no filtra por cuenta de git; una ejecución cuyo perfil no tiene el runner falla sin sandbox, nombrando el perfil.

## Fuera de alcance

La carpeta de referencia (R3). Varios repos escribibles en un mismo sandbox. Filtrar el reclamo por cuenta de git. Una receta de grabación por repo.

## Criterio de terminado

Un flujo con pasos en dos repos deja `code-mill/<id>` en cada uno y la Entrega lista los dos; cada push pasa las barreras con las listas de su repo; un agente suelto con repo asignado trabaja en él desde Slack y desde el panel.

## Cómo verificar

Con `RUNNER_DRIVER=fake`, un flujo con pasos en dos repos. Después, un runner real con dos repos de prueba: branch en cada uno, Entrega con los dos, rechazo de la barrera 2 con las listas de cada repo. Cancelar mientras el sandbox se prepara y reiniciar `app` a media ejecución.

## Notas de cierre

Hecha el 12 dic 2026, en la misma sesión que la R1 y la R3 (lo pidió el usuario).

### Qué quedó

- **El repo de una ejecución se fija al crearla** (`runs.repo_id`, `resolveRunRepo` en `runs/service.ts`): lo que pide quien la crea (`NewRun.repoId`), si no el del agente (`agents.repo_id`), si no el principal. Siempre de trabajo, activo y del proyecto: uno de referencia o inactivo responde 409 con el motivo; uno de otro proyecto, lo mismo que uno que no existe. Cambiar después el principal o el repo del agente no mueve una ejecución que ya existe (también una en cola). Relanzar conserva el repo de la original. Al reclamarla se comprueba otra vez que el repo siga sirviendo: si se desactivó o pasó a referencia mientras esperaba, la ejecución se cierra con el motivo (no frena la cola) y no se sube nada a él.
- **El trabajo del runner** sale del repo de la ejecución: `job.project.repoUrl`, `defaultBranch`, las tres listas y `gitAccount`, más `project.repoName`. Las barreras se siguen leyendo al reclamar. `RepoMirror.deliver` y `hooks/pre-push` no se tocaron.
- **Agente**: `PATCH …/agents/:id` con `repoId` (`null` vuelve al principal); sale en su ficha (`repo`) y en la lista (`repoName`); la auditoría lleva el nombre del repo. Selector «Repo» en los ajustes del agente.
- **Flujos**: `config.repo` opcional en pasos Agente y Grabación. El motor lo resuelve en `stepRepoId`: Agente, su `config.repo`; Revisión, el repo de la ejecución de su autor; Grabación del branch sin `repo`, el del paso que dejó el bundle; Grabación del base sin `repo`, el principal. El validador recibe los repos del proyecto y el de cada agente: `unknown_repo` (no existe, inactivo o de referencia), y en una Grabación del branch solo cuentan los pasos que escriben en su repo; si escriben en repos distintos y la Grabación no dice cuál, lo pide. Selector de repo por paso en el diseñador.
- **Entrega de branch**: con el branch en un solo repo dice lo de siempre; con más, «Branch `code-mill/x` en los repos: `a`, `b`». La salida del paso lleva `repos` cuando hay alguno. El detalle de una corrida trae `pushedRepos` y el de una ejecución, `repoName`.
- **Análisis de una corrida**: lee el branch en el repo de la ejecución que hizo el último push (`repoId` de `createRun`), no en el del analista.

### Pruebas

`apps/server/src/multi-repo.test.ts` (agente con repo, ejecución suelta, repo fijado al crear, barreras vigentes, repo inactivo o de referencia, relanzar, flujo con pasos en dos repos y su Revisión, Entrega, flujo con repo inexistente o renombrado, cruce entre proyectos), `flow-runs.test.ts` (Grabación con varios repos), `flows.test.ts` de `core` (reglas del validador y texto de la Entrega), `isolation.test.ts` (un repo de A por la ruta de B) y la migración sobre una copia de la base real.

### Desvíos del plan

1. **El evento `push` no lleva el repo.** El repo de un push se saca de `runs.repo_id`, que fijó el plano de control: es más fiable que un campo que escribe el runner.
2. **`evidencia.json` no guarda el repo y no hay regla nueva para `config.evidence`.** Un video «vale» solo si su commit es el `HEAD` del clon, y un commit no existe en dos repos: un video grabado de otro repo nunca se da por bueno, solo queda como no vigente. El límite real es otro y está en la arquitectura: la receta y la carpeta de evidencias son una por proyecto.
3. **El repo de un agente clonado se reubica o se avisa**, no hace fallar el elemento: es un dato sin versión, como el flujo asignado. La asignación queda en la auditoría del destino (`agent.settings`, `source: 'clone'`).
4. El candado de escritores sigue siendo uno por corrida, aunque escriban en repos distintos.

### Sin probar

- Con un runner real y dos repos reales (push a cada uno, rechazo de la barrera 2 con las listas de cada repo, cuentas de git distintas). Las barreras no cambiaron y sus pruebas con `git` real pasan, pero el recorrido completo con dos repos no se hizo.
- Desde Slack: un agente con repo asignado mencionado en un hilo. El manejador llama a `createRun` sin repo, así que usa el del agente; no hay prueba con Slack real.
- Cancelar mientras el sandbox se prepara y reiniciar `app` a media ejecución, con un runner real.
- El panel en un navegador.
