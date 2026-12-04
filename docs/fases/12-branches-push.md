# Fase 12. Branches y push del runner

## Objetivo

Que una ejecución marcada "escribe" termine con su trabajo en un branch `code-mill/<id>` del remoto, sin que el agente tenga credenciales y sin poder tocar ningún otro branch.

## Requisitos previos

Ninguno de la 0.1. Leer "Branches y push" y las reglas 5 y 11 de `docs/arquitectura.md`. El host del runner debe poder hacer `git push` al repo de prueba con sus propias credenciales.

## Tareas

- [ ] Proyecto: `default_branch` se presenta como "branch base"; columnas nuevas `forbidden_branches`, `protected_paths` (por defecto `.github/`) y `forbidden_commit_prefixes`, con su validación en `core` (mismas reglas que `projectBranchSchema`; las rutas, relativas y sin `..`) y su edición en la pantalla Proyectos. Migración nueva.
- [ ] Constante del prefijo `code-mill/` en `core` y función que arma y valida el nombre del branch de un requerimiento.
- [ ] `runs`: `repo_access` (`read` por defecto, `write`) y `work_branch`. `createRun` los acepta; el trabajo del runner (`runnerJobSchema`) los lleva junto con los prohibidos, las rutas protegidas y los prefijos.
- [ ] `RepoMirror`: preparar el espejo en el branch del requerimiento (desde el remoto si existe; si no, desde el base).
- [ ] `runJob`: con `write`, traer el branch con `git fetch sandbox-<nombre>` después del motor y **antes** de eliminar el sandbox. Con `read`, no traer nada.
- [ ] Barrera 1 en `RepoMirror`: refspec explícito, sin `--force`, solo avance rápido, rechazo del base y de los prohibidos, rechazo si los commits nuevos tocan rutas protegidas o su asunto empieza con un prefijo prohibido. Todo argumento validado ahí mismo y después de `--`.
- [ ] Barrera 2: hook `pre-push` en una carpeta del runner, fijado con `-c core.hooksPath=` en el comando. Rechaza lo que no sea el prefijo, los borrados y lo que no sea avance rápido.
- [ ] Evento de la ejecución con el resultado del push (branch y commits) o el motivo del rechazo. Un push rechazado deja la ejecución `failed` con un error claro.
- [ ] Panel: en "Nueva ejecución", casilla "Escribe en un branch" (rol `operador`); en el detalle, el nombre del branch con botón de copiar.
- [ ] Comprobar que cancelar o vencer el tiempo no deja nada a medio subir, y que el sandbox se sigue eliminando antes de informar el final.
- [ ] Actualizar los cuatro comentarios de código que citan fases borradas (`packages/core/src/settings.ts:16`, `packages/core/src/entities.ts:192`, `packages/db/src/schema/runs.ts:148`, `packages/db/src/schema/admin.ts:54`).

## Fuera de alcance

Flujos. Pull requests. Credenciales de git por proyecto. Borrar branches `code-mill/` viejos. Protección de branches en el servidor de git.

## Criterio de terminado

Una ejecución "escribe" lanzada desde el panel deja un commit en `code-mill/<id>` del remoto. Las dos barreras rechazan, cada una por su cuenta, un intento de subir al base, a un prohibido, con `--force`, con una ruta protegida o con un prefijo prohibido. Una ejecución de solo lectura no sube nada aunque el agente haga commits.

## Cómo verificar

Pruebas del espejo con `git` real sobre repos locales (un remoto de prueba), una por cada rechazo de cada barrera; para la segunda, llamando a `git push` directamente con el hook fijado, sin pasar por la primera. Prueba manual con un repo propio en GitHub y `pnpm test:sbx`. Al final, `sbx ls` sin sandboxes `cm-`.

## Notas de cierre

_Pendiente._
