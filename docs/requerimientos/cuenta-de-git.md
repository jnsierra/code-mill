# Cuenta de git por repo

- **Pedido:** 4 dic 2026. **Estado:** terminado (4 dic 2026); desde R1 (12 dic 2026) la cuenta es de cada repo, no del proyecto.
- **Commits:** `25d8b61` (por proyecto), `0b43889` (pasa a `project_repos`).

## Qué se pidió

Que cada proyecto pueda clonar y subir con una cuenta de git distinta (por ejemplo, la del banco y una personal), sin que la credencial salga del host del runner.

## Qué se hizo

- El repo guarda solo un **nombre de perfil**: `project_repos.git_account`. No es una credencial.
- La llave vive en el host del runner, en el archivo JSON que señala `RUNNER_GIT_ACCOUNTS` (fuera del repo; ver `.env.example`). `apps/runner/src/git-accounts.ts` lo lee.
- `RepoMirror.gitEnvFor` convierte el perfil en `GIT_SSH_COMMAND` solo para `clone`, `fetch` de `origin` y `push`. Un perfil que no existe o una URL https con perfil fallan antes de tocar el espejo.
- Una cuenta solo vale con URL ssh: `gitAccountProblem` (`core`) lo valida, y el `PATCH` del repo lo comprueba con la fila completa.
- Con cuenta, el espejo del repo va en otra carpeta (`dirFor`); sin cuenta, en la de siempre.
- El trabajo del runner lleva el nombre en `job.project.gitAccount`, y sale del repo de la ejecución.

## Dónde vive

| Pieza | Archivo |
|---|---|
| Lectura de perfiles | `apps/runner/src/git-accounts.ts` |
| Uso en `git` | `apps/runner/src/repo-mirror.ts` (`gitEnvFor`, `dirFor`) |
| Validación | `packages/core/src/api.ts` (`gitAccountProblem`) |
| Columna | `packages/db/src/schema/projects.ts`; migraciones 0012 y 0020 |
| Panel | pestaña «Repos» de Ajustes del proyecto (`apps/web/src/pages/ProjectRepos.tsx`) |

## Reglas que no se rompen

- Regla 11: las credenciales de git viven solo en el host del runner. El plano de control y la base solo conocen el nombre.
- La llave no va en un argumento, evento, registro ni error.
- El nombre del perfil acaba en un argumento de `git`: si se relaja su validación en `core`, hay que revisar que no pueda leerse como opción.

## Qué falta

- La prueba con dos repos reales y dos cuentas está pendiente con el resto de multi-repo: [`../fases/multi-repo/README.md`](../fases/multi-repo/README.md).
