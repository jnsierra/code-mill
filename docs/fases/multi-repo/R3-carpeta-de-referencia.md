# Fase R3. Carpeta de referencia (solo lectura)

## Objetivo

Que todo agente de un proyecto tenga en `/home/agent/referencia` los demás repos del proyecto (de trabajo y de referencia), en su branch base y de solo lectura, mantenidos al día por el runner.

## Requisitos previos

R1 y R2. `docs/fases/evidencias.md` completo: el montaje de solo lectura de evidencias es el recorrido que se copia. `CLAUDE.md`: reglas 5 y 10, «Sandbox y motores».

## Esta fase cambia una regla

`CLAUDE.md` y la regla 5 de `docs/arquitectura.md` dicen que lo único del host que se monta en un sandbox es la carpeta de evidencias. Pasa a ser: «la carpeta de evidencias del proyecto y la de referencia del proyecto (`RUNNER_REFERENCE_DIR/<proyecto>`, en `/home/agent/referencia`), las dos de solo lectura; nunca la raíz ni algo escribible. El plano de control envía nombre, URL, branch y cuenta de cada repo, nunca una ruta del host». Se cambia en el mismo commit que el código.

## Tareas

- [x] Trabajo: `referenceRepos: [{ name, repoUrl, branch, gitAccount }]` con todos los repos activos del proyecto salvo el de la ejecución, para toda ejecución de agente (con o sin flujo).
- [x] Runner: `RUNNER_REFERENCE_DIR`, con el mismo recorrido que `RUNNER_EVIDENCE_DIR` (`config.ts`, `stat` al arrancar, `forbiddenDirs`, `.env.example`). Carpeta por proyecto con las defensas de `projectEvidenceDir` (`realpath`, sin enlaces simbólicos). El nombre del repo se valida otra vez en el runner.
- [x] Sincronización dentro de `RepoMirror` (el único que invoca `git`): espejo por URL y cuenta, `gitEnvFor` para la llave, `core.hooksPath=/dev/null`, sin submódulos ni filtros, argumentos después de `--`. En el host no corre nada del repo (regla 10).
- [x] Sincronizar con sandboxes leyendo: la copia nueva se saca en `<raíz>/.tmp/` y solo si el commit cambió se intercambia con `rename`, bajo la cola de `RepoMirror`. _La copia vieja se borra en el acto: ver desvíos._
- [x] Fallos (red, perfil que falta, sin `RUNNER_REFERENCE_DIR`): aviso `warn` y la copia anterior, o la carpeta vacía creada en el sandbox. Nunca hacen fallar la ejecución.
- [x] Montaje: un `ReadOnlyMount` más en `job.ts`. `SbxDriver.readOnlyWorkspace` no cambia.
- [x] Prompt: `SANDBOX_REFERENCE_DIR` y un bloque con la lista de repos («solo lectura; tu trabajo va en tu repo») en los tres usos de `buildRunPrompt`.
- [x] Quitar el aviso provisional de la pestaña «Repos».

## Fuera de alcance

Elegir qué repos ve cada agente (los ven todos). Branches distintos del base. Escribir en la carpeta.

## Criterio de terminado

Un agente que trabaja en Web lee el código de Backend y de un repo de referencia en `/home/agent/referencia`, no puede escribir ahí, y ve el commit reciente del branch base de cada uno.

## Cómo verificar

`pnpm test:sbx` con evidencias y referencia montadas a la vez (leer funciona, `touch` falla); dos ejecuciones simultáneas del mismo proyecto mientras cambia el commit de un repo de referencia; `sbx ls` sin sandboxes `cm-` al final.

## Notas de cierre

Hecha el 12 dic 2026, en la misma sesión que la R1 y la R2.

### Qué quedó

- **Trabajo**: `referenceRepos` (`referenceReposFor`, en `apps/server/src/projects/repos.ts`): los repos activos del proyecto menos el de la ejecución, con nombre, URL, branch base y nombre de la cuenta de git. Se lee al reclamar. Un proyecto con un solo repo lleva la lista vacía.
- **Prompt**: bloque de `buildRunPrompt` (`reference`) después del rol y antes del pedido, con cada carpeta y su branch; sin repos el prompt no cambia. Lo usan la ejecución, la vista previa del agente y la de un paso (`previewReferenceRepos`: el repo propio es el del paso, si no el del agente, si no el principal; en una Revisión, el de su autor).
- **Runner**: `RUNNER_REFERENCE_DIR` (ruta absoluta, sin `:`, debe existir, distinta de la de evidencias, y ningún archivo de credenciales puede vivir dentro). `apps/runner/src/reference.ts` valida otra vez cada repo y arma las carpetas (`realpath`, sin enlaces simbólicos); `RepoMirror.syncReference` hace los `git`. `runJob` monta `<raíz>/<proyecto>` en `/home/agent/referencia` como un `ReadOnlyMount` más.
- **La copia** lleva la historia (es un clon local del espejo, con los objetos enlazados) y su origen es la URL del repo, no la ruta del espejo del host.
- **Cancelar**: la sincronización recibe la señal de la ejecución; cancelar mientras trae un repo corta el `git` y no se crea ningún sandbox.
- **Limpieza**: lo que hay en la carpeta del proyecto y no es un repo suyo se borra en cada ejecución. El repo propio de la ejecución se conserva, porque otra ejecución del proyecto lo tiene como referencia.
- **Regla 5** cambiada en `docs/arquitectura.md` y en `CLAUDE.md`, en el mismo cambio.
- El aviso provisional de la pestaña «Repos» ya dice cómo funciona.

### Pruebas

- `repo-mirror.test.ts`, con `git` de verdad: copia al día con su historia, sin tocar nada si ya está en el commit, cambio de una vez cuando el remoto avanza, una carpeta ensuciada se reemplaza, un branch que no existe no toca la copia, validaciones, y la llave de la cuenta solo en `clone` y `fetch`.
- `runner.test.ts`: montaje de la carpeta del proyecto, los dos montajes a la vez, proyecto con un solo repo, repo que falla, datos inválidos que no llegan a `git`, limpieza, runner sin carpeta y carpeta que es un enlace, y cancelar mientras se trae un repo.
- `multi-repo.test.ts` (servidor) y `prompt.test.ts` (`core`): lista del trabajo, prompt y las dos vistas previas.
- **Con `sbx` de verdad** (`sbx.integration.test.ts`, «sin motor», no gasta tokens; corrida el 12 dic 2026 con `sbx` v0.55.0): los dos montajes de solo lectura a la vez; leer funciona; `touch`, agregar a un archivo, `rm` y `mkdir` fallan; y al avanzar el otro repo, la copia se cambia con el sandbox vivo y el sandbox ve la nueva. No quedó ningún sandbox `cm-`.

### Desvíos del plan

1. **La copia vieja se borra en el acto**, no «cuando ningún sandbox la tenga montada». Lo que se monta es la carpeta del proyecto, y el cambio es un `rename` dentro de ella: quien lee por ruta ve la copia nueva completa. Un agente que esté recorriendo la carpeta justo en ese momento puede ver archivos de las dos versiones; se acepta.
2. **La carpeta incluye `.git`, solo con el branch base.** Sirve para consultar la historia: `git log` funciona dentro de la copia sin opciones especiales (comprobado con `sbx`). La copia se saca con `git clone --no-local --single-branch`, no enlazando los objetos del espejo, para que no lleve el trabajo de otros branches; a cambio, cada actualización copia los objetos en vez de enlazarlos.
3. **Cuesta un `git fetch` por repo antes de cada ejecución**, uno tras otro. Con 20 repos (el tope) y una red lenta se nota; no hay caché por tiempo.

### Pendiente con el usuario

- Definir `RUNNER_REFERENCE_DIR` en `.env.runner` (una carpeta que exista, fuera del repo y distinta de la de evidencias) y reiniciar el runner. Sin ella, las ejecuciones de un proyecto con más de un repo avisan y siguen con la carpeta vacía.
- Probar con repos reales y cuentas de git distintas, y con un agente real que consulte la carpeta.
- Los avisos de un repo que no se pudo traer llevan el mensaje de `git` tal cual, que puede nombrar una ruta del host (igual que ya pasa con el repo de trabajo y con evidencias).
- Dos ejecuciones simultáneas del mismo proyecto mientras cambia el commit de un repo de referencia (la cola de `RepoMirror` lo ordena y hay prueba de la cola, pero no de este caso con `sbx`).
