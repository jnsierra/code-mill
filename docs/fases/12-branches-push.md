# Fase 12. Branches y push del runner

## Objetivo

Que una ejecución marcada "escribe" termine con su trabajo en un branch `code-mill/<id>` del remoto, sin que el agente tenga credenciales y sin poder tocar ningún otro branch.

## Requisitos previos

Ninguno de la 0.1. Leer "Branches y push" y las reglas 5 y 11 de `docs/arquitectura.md`. El host del runner debe poder hacer `git push` al repo de prueba con sus propias credenciales.

## Tareas

- [x] Proyecto: `default_branch` se presenta como "branch base"; columnas nuevas `forbidden_branches`, `protected_paths` (por defecto `.github/`) y `forbidden_commit_prefixes`, con su validación en `core` (mismas reglas que `projectBranchSchema`; las rutas, relativas y sin `..`) y su edición en la pantalla Proyectos. Migración nueva.
- [x] Constante del prefijo `code-mill/` en `core` y función que arma y valida el nombre del branch de un requerimiento.
- [x] `runs`: `repo_access` (`read` por defecto, `write`) y `work_branch`. `createRun` los acepta; el trabajo del runner (`runnerJobSchema`) los lleva junto con los prohibidos, las rutas protegidas y los prefijos.
- [x] `RepoMirror`: preparar el espejo en el branch del requerimiento (desde el remoto si existe; si no, desde el base).
- [x] `runJob`: con `write`, traer el branch con `git fetch sandbox-<nombre>` después del motor y **antes** de eliminar el sandbox. Con `read`, no traer nada.
- [x] Barrera 1 en `RepoMirror`: refspec explícito, sin `--force`, solo avance rápido, rechazo del base y de los prohibidos, rechazo si los commits nuevos tocan rutas protegidas o su asunto empieza con un prefijo prohibido. Todo argumento validado ahí mismo y después de `--`.
- [x] Barrera 2: hook `pre-push` en una carpeta del runner, fijado con `-c core.hooksPath=` en el comando. Rechaza lo que no sea el prefijo, los borrados y lo que no sea avance rápido.
- [x] Evento de la ejecución con el resultado del push (branch y commits) o el motivo del rechazo. Un push rechazado deja la ejecución `failed` con un error claro.
- [x] Panel: en "Nueva ejecución", casilla "Escribe en un branch" (rol `operador`); en el detalle, el nombre del branch con botón de copiar.
- [x] Comprobar que cancelar o vencer el tiempo no deja nada a medio subir, y que el sandbox se sigue eliminando antes de informar el final.
- [x] Actualizar los cuatro comentarios de código que citan fases borradas (`packages/core/src/settings.ts:16`, `packages/core/src/entities.ts:192`, `packages/db/src/schema/runs.ts:148`, `packages/db/src/schema/admin.ts:54`).

## Fuera de alcance

Flujos. Pull requests. Credenciales de git por proyecto. Borrar branches `code-mill/` viejos. Protección de branches en el servidor de git.

## Criterio de terminado

Una ejecución "escribe" lanzada desde el panel deja un commit en `code-mill/<id>` del remoto. Las dos barreras rechazan, cada una por su cuenta, un intento de subir al base, a un prohibido, con `--force`, con una ruta protegida o con un prefijo prohibido. Una ejecución de solo lectura no sube nada aunque el agente haga commits.

## Cómo verificar

Pruebas del espejo con `git` real sobre repos locales (un remoto de prueba), una por cada rechazo de cada barrera; para la segunda, llamando a `git push` directamente con el hook fijado, sin pasar por la primera. Prueba manual con un repo propio en GitHub y `pnpm test:sbx`. Al final, `sbx ls` sin sandboxes `cm-`.

## Notas de cierre

**Estado: terminada, falta la prueba manual** contra un repo real de GitHub (pasos al final). Todo lo demás está construido y probado: `pnpm lint`, `pnpm typecheck` y `pnpm test` pasan (661 pruebas), y también `pnpm test:sbx` (5 pruebas con `sbx` y los motores de verdad, dos de ellas nuevas: una ejecución que escribe deja su commit en `code-mill/<id>` de un remoto local, y una de solo lectura no sube nada aunque el agente haga commits). Al final, `sbx ls` sin sandboxes.

### Qué quedó hecho y dónde

- **`packages/core/src/branches.ts`** (nuevo): `WORK_BRANCH_PREFIX`, `workBranchName`, `shortIdOf`, `isWorkBranch`, `workBranchProblem`, los esquemas de las tres listas del proyecto, `isProtectedPath`, `forbiddenPrefixOf` y `pushEventPayloadSchema`. `projectBranchSchema` se mudó aquí desde `api.ts` (se sigue exportando igual).
- **Base**: migración `0004_branches_y_push`. `projects` gana `forbidden_branches`, `protected_paths` (por defecto `{.github/}`, también para los proyectos que ya existían) y `forbidden_commit_prefixes`. `runs` gana `repo_access` (enum `repo_access`, `read` por defecto) y `work_branch`, con dos restricciones: lo que escribe tiene branch, y todo `work_branch` empieza por `code-mill/`.
- **Servidor**: `createRun` acepta `repoAccess` y `workBranch`; `POST /api/runs` acepta `repoAccess`; el resumen de una ejecución lleva `repoAccess` y `workBranch`; `buildJob` los manda al runner junto con las tres listas.
- **Runner**: `RepoMirror.use` prepara el espejo en el branch; `RepoMirror.deliver` trae el branch del sandbox, aplica la barrera 1 y hace push con la barrera 2 fijada. `runJob` llama a `deliver` después del motor y de los artefactos, con el sandbox vivo.
- **Hook**: `apps/runner/hooks/pre-push` (sh, archivo del repo con permiso de ejecución). `DEFAULT_HOOKS_DIR` lo encuentra igual desde `src/` y desde `dist/`.
- **Panel**: "Branch base" y las tres listas en Proyectos; casilla "Escribe en un branch" en Nueva ejecución; el branch con botón de copiar en el detalle; el evento `push` en la línea de tiempo. `CopyButton` (`apps/web/src/CopyButton.tsx`) es nuevo y lo usa también el asistente de Slack.
- Los cuatro comentarios que citaban fases borradas ya no las citan.

### Decisiones

1. **Nombre del branch**: `code-mill/<8 primeros caracteres del id de la ejecución>`. El formato admitido es `code-mill/` más minúsculas, números y guiones (hasta 63). La fase 15 fijará el branch al crear la ejecución de flujo y se lo pasará a `createRun` en `workBranch`.
2. **`work_branch` no implica escribir.** Una ejecución `read` con `workBranch` prepara el espejo en ese branch y no trae nada del sandbox: es lo que necesitará un paso Revisión. Desde el panel no se puede elegir branch; solo se marca "escribe".
3. **Qué son "commits nuevos"**: los que no están en ningún branch de `origin` (`<commit> --not --remotes=origin`), no los de `remoto..local`. Así mezclar el branch base en el de trabajo no se rechaza aunque el base haya cambiado `.github/` de forma legítima. Solo `origin`: `sbx` crea en el espejo referencias `refs/remotes/sandbox-<nombre>/*` y `refs/sandboxes/<nombre>/*` que no deben contar como "ya está en el remoto".
4. **Una ruta protegida se revisa commit por commit**, sin detección de renombres y sin distinguir mayúsculas: agregarla y deshacerla en otro commit se rechaza, y moverla fuera también. Con o sin barra final protege el archivo de ese nombre y todo lo de debajo.
5. **Los prefijos de commit** se comparan con el comienzo del asunto, sin distinguir mayúsculas y sin los espacios iniciales.
6. **El agente llega al remoto solo por su hash.** El branch del sandbox se trae a `refs/cm-incoming/<id>` (con `--refmap=` para que git no toque otras referencias y con `fetch.fsckObjects=true`) y el push es `<hash>:refs/heads/<branch>`. La carpeta de trabajo del espejo no recibe nada del agente. La referencia temporal se borra siempre.
7. **Sin commits nuevos no hay push** y la ejecución termina bien, con un evento `push` de estado `unchanged`. Si el branch no existía, sigue sin existir en el remoto.
8. **Si el motor falla, no se sube nada**, aunque haya commits.
9. **Límites de la revisión**: como mucho 500 commits nuevos por push; la salida de `git` que decide algo se lee entera o se rechaza (nunca se decide con media lista).
10. **Push rechazado ≠ fallo de git.** Lo que rechaza una barrera o el remoto deja `failed` con `Push rechazado: <motivo>` y un evento `push` de estado `rejected`. Un fallo de `git` antes del push (red, credenciales al consultar el remoto) deja `failed` con `No se pudo subir el branch …` y sin evento `push`. Un fallo del propio `git push` (credenciales, el remoto avanzó mientras tanto) sale como rechazo, con el texto de git.
11. **Cancelar y tiempo máximo.** Hasta que empieza `git push`, detener la ejecución corta todo (los `git` previos reciben la señal y se revisa otra vez justo antes del push): no se sube nada. Una vez que `git push` empezó **no se corta**: es una sola referencia, el remoto la mueve entera o no la mueve, y matar el proceso dejaría sin saber cuál de las dos. En ese caso el evento `push` queda registrado y la ejecución termina `cancelled` o `timed_out` con el branch ya subido. El sandbox se elimina antes de informar el final, como siempre.
12. **Sin el hook no hay push.** `RepoMirror.assertHook` comprueba antes de cada push que `pre-push` existe y es ejecutable (git se salta en silencio un hook que no lo es), y el runner con driver `sbx` no arranca sin él.
13. **Relanzar** una ejecución que escribía crea otra que también escribe, en un branch nuevo.
14. **Las barreras del proyecto se leen al reclamar**, no al crear la ejecución: valen las vigentes.
15. El push va con `--no-follow-tags`, `--recurse-submodules=no` y `--no-signed`, para que la configuración de git del host no le sume nada.

### Desvíos del plan

- **La barrera 2 hace más de lo que decía la tarea.** La tarea pedía que el hook rechazara "lo que no sea el prefijo, los borrados y lo que no sea avance rápido"; el criterio de terminado pide que cada barrera rechace **por su cuenta** también la ruta protegida y el prefijo prohibido. Se siguió el criterio: el hook revisa además rutas protegidas, prefijos de commit y la lista de branch base y prohibidos. Recibe las listas como `-c codemill.protectedpath=…`, `-c codemill.forbiddenprefix=…` y `-c codemill.forbiddenbranch=…` en el mismo comando `git push`, igual que `core.hooksPath`. No comparte código con la barrera 1 (una es TypeScript, la otra `sh`). `docs/arquitectura.md` quedó actualizado. No relaja ninguna regla.
- **`buildRunPrompt` gana `writeBranch`.** No estaba en las tareas, pero sin decirle al agente que trabaje en su branch, que deje commits y que no haga push, el criterio de terminado dependía de la suerte. Solo las ejecuciones que escriben reciben esa nota. La vista previa de un agente muestra el prompt de solo lectura.
- **Las opciones `-c` no van después de `--`** (git no lo admite): cada una es un solo argumento con la clave fija delante. El remoto y el refspec sí van tras `--`.
- **`RepoSource.use` recibe el trabajo, no el proyecto**, y la interfaz gana `deliver`. `NoRepo` (driver `fake`) responde `unchanged`: con `RUNNER_DRIVER=fake` no se prueba el push.

### Lo que la fase siguiente necesita saber

- Lo comprobado de `sbx` v0.55.0 con `--clone`: el sandbox arranca en el branch que el espejo tiene activo; el repo del host se monta en el sandbox en **solo lectura** (`/run/sandbox/source`; un `git push` desde dentro falla); el remoto `sandbox-<nombre>` usa `sbx upload-pack` y desaparece al eliminar el sandbox, pero deja en el espejo referencias `refs/sandboxes/<nombre>/*` que nadie borra.
- Los commits del agente salen con autor `agent <agent@<sandbox>.docker.internal>`. Si el proyecto necesita otro autor, hay que configurarlo dentro del sandbox antes del motor (no está hecho).
- Lo que el agente deje sin commit se pierde. El prompt se lo dice; un agente padre (fase 13) debería insistir.
- El espejo acumula branches locales `code-mill/*` y referencias `refs/sandboxes/*`. No estorban; limpiarlos está fuera de esta fase, igual que borrar los branches viejos del remoto.
- Si un runner muere después del push y antes de informar, la ejecución vuelve a la cola y el nuevo intento parte del branch ya subido.
- Registrar el proyecto de referencia: revisar sus `protected_paths` (los proyectos existentes quedaron con `.github/`) y cargar sus branches prohibidos.

### Prueba manual pendiente

Hace falta un repo propio en GitHub al que el host del runner pueda hacer `git push` con sus credenciales (`git ls-remote <url>` y un push de prueba desde una terminal deben funcionar sin preguntar nada).

1. Aplicar la migración y levantar el código nuevo: `docker compose up -d --build` (o `docker compose stop app`, `pnpm db:migrate` y `pnpm dev`). `pnpm build` si el runner se va a correr compilado.
2. En **Proyectos**, crear o editar el proyecto con la URL de ese repo. Comprobar que se ve "Branch base", que "Rutas protegidas" trae `.github/`, y agregar un branch prohibido y un prefijo (`[skip ci]`). Revisar la pantalla en tema claro y oscuro.
3. Arrancar el runner real: `pnpm runner` (con `RUNNER_DRIVER=sbx` en `.env.runner`).
4. **Camino feliz.** En Ejecuciones → Nueva ejecución, marcar "Escribe en un branch" con un pedido como "Agrega una línea al README y haz commit". Esperar a `Terminada`. Comprobar: el detalle muestra `code-mill/<id>` y el botón lo copia; la línea de tiempo tiene un evento "Push" con el commit; `git ls-remote <url> 'refs/heads/code-mill/*'` muestra el branch; el branch base no cambió.
5. **Solo lectura.** Lanzar el mismo pedido sin marcar la casilla. Debe terminar bien, sin evento "Push" y sin branch nuevo en el remoto.
6. **Ruta protegida.** Con la casilla marcada: "Crea `.github/workflows/prueba.yml` con cualquier contenido y haz commit". Debe quedar `Fallida` con `Push rechazado: el commit … toca la ruta protegida …`, y el remoto sin branch nuevo.
7. **Prefijo prohibido.** Con la casilla marcada: "Cambia el README y haz commit con el asunto `[skip ci] prueba`". Debe quedar `Fallida` con `Push rechazado: el asunto del commit … empieza con "[skip ci]"`.
8. **Barrera 2 a mano**, desde una terminal, en el espejo (`<RUNNER_WORK_DIR>/repos/<proyecto>-<huella>`), con un commit local cualquiera:
   `git -c core.hooksPath=<repo>/apps/runner/hooks push origin HEAD:refs/heads/<branch base>` → debe decir `code-mill pre-push: rechazado`. Lo mismo con `--force` sobre un `code-mill/<id>` ya subido tras un `git commit --amend`.
9. **Cancelar y reiniciar** (lo pide `CLAUDE.md` tras tocar el ciclo de una ejecución): cancelar una ejecución que escribe **mientras el sandbox se prepara** y otra en curso → `Cancelada`, sin branch en el remoto; reiniciar `app` a mitad de una → el log se reanuda y la ejecución termina.
10. Al final, `sbx ls` no debe mostrar sandboxes `cm-`.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Probado con un repo propio de GitHub por SSH y el runner real: una ejecución que escribe dejó `code-mill/<id>` en el remoto, con commits sucesivos en el mismo branch; las ejecuciones de solo lectura no subieron nada; un commit con asunto `WIP` (prefijo prohibido) se rechazó, el flujo falló con el motivo y el remoto no recibió el branch; cancelar mientras el sandbox se preparaba dejó la ejecución cancelada y `sbx ls` vacío; reiniciar `app` con el motor corriendo no perdió el push ni los eventos.

**Sin probar a mano:** el rechazo por ruta protegida (el agente se negó a tocar `.github/` porque un archivo de esa carpeta decía que no lo hiciera, así que la barrera no llegó a actuar) y la barrera 2 con `git push` directo. Los dos siguen cubiertos por las pruebas automáticas con `git` real.
