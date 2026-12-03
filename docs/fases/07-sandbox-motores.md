# Fase 7. Sandbox real y motores

## Objetivo

Ejecuciones reales: el runner crea un Docker Sandbox, corre Claude Code o Codex con las skills del agente y devuelve la respuesta.

## Requisitos previos

Fase 6 terminada. Notas de cierre de la fase 0 (comandos de `sbx` validados y rutas de skills por motor).

## Tareas

- [x] Driver `sbx` de `SandboxDriver`, invocando el CLI con argumentos en lista (nunca interpolando en una cadena de shell).
- [x] Espejo local de cada repo de proyecto en el host del runner, actualizado antes de cada ejecución; el sandbox se crea con `--clone` sobre ese espejo.
- [x] `packages/engines`: adaptador por motor que construye el comando headless y convierte su salida en eventos comunes (mensaje, uso de herramienta, resultado, error, uso de tokens y costo).
- [x] Copia de las skills del agente a la carpeta de usuario del sandbox, fuera del repo.
- [x] El prompt se arma con el rol del agente y la instrucción del usuario marcada como dato.
- [x] Política de red: la restrictiva más la lista permitida del proyecto.
- [x] Recolección de artefactos desde una carpeta acordada del sandbox.
- [x] Límites: tiempo máximo y turnos; eliminación del sandbox al terminar, fallar o cancelar.

## Fuera de alcance

Push de ramas y pull requests. Pruebas e2e con video. Driver `docker` (fase 11).

## Criterio de terminado

Con cada motor, una ejecución lanzada por API responde una pregunta sobre un repo de ejemplo y el registro de eventos muestra que usó una skill asignada; después no queda ningún sandbox (`sbx ls`).

## Cómo verificar

Pruebas unitarias de los adaptadores con salidas grabadas de cada motor. Prueba de integración real, marcada para correr solo a pedido, con un motor y luego con el otro.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Driver `sbx`** (`packages/sandbox/src/sbx.ts`). Cada operación es un proceso `sbx` lanzado con `spawn` sin shell y con los argumentos en lista; la entrada estándar va cerrada.

| Operación | Comando |
|---|---|
| crear | `sbx --no-input create --no-progress --name <n> --clone --skills=off --memory <m> --cpus <c> <motor> <repo>` y, por cada host permitido, `sbx --no-input policy allow network --sandbox <n> <host>` |
| ejecutar | `sbx exec [--workdir <dir>] <n> -- <comando…>` |
| copiar | `sbx exec <n> -- mkdir -p <carpeta>` y `sbx cp <host> <n>:<ruta>`; hacia fuera, `sbx cp <n>:<ruta> <host>` |
| eliminar | `sbx --no-input rm --force <n>`; "not found" no es un error |
| listar | `sbx ls --json` |

El driver valida antes de llamar a `sbx`: nombre del sandbox, memoria, CPU, hosts y rutas (absolutas y sin `:`, que `sbx cp` leería como `SANDBOX:RUTA`). Si tras eliminar un sandbox su `sbx exec` del host sigue vivo 10 s, se mata.

**`sbx exec` acepta `--`** y todo lo que sigue es el comando del sandbox. Los dos motores también aceptan `--` antes del prompt, así que un pedido que empiece con guion no se lee como opción.

**Espejo del repo** (`apps/runner/src/repo-mirror.ts`). Carpeta `<RUNNER_WORK_DIR>/repos/<proyecto>-<huella de la URL>`. La primera vez `git clone --branch <rama> -- <url> <dir>`; después `fetch --prune`, `checkout --force -B <rama> refs/remotes/origin/<rama>` y `clean -ffdx`. Actualizar el espejo y crear el sandbox ocurren bajo una cola por repo. `git` corre con `protocol.ext.allow=never` y sin preguntar credenciales; URL y rama se validan otra vez en el runner con los mismos esquemas del panel. El espejo nunca recibe cambios del agente: el sandbox trabaja sobre su propio clon.

**Adaptadores** (`packages/engines`). Cada uno da la carpeta de skills, arma el comando y convierte la salida en eventos comunes.

| | Claude | Codex |
|---|---|---|
| Comando | `claude --print --output-format stream-json --verbose --dangerously-skip-permissions --model <m> --max-turns <n> -- <prompt>` | `codex exec --json --dangerously-bypass-approvals-and-sandbox --model <m> -- <prompt>` |
| Skills | `/home/agent/.claude/skills/<skill>` | `/home/agent/.agents/skills/<skill>` |
| Resultado | evento `result` del motor | el último mensaje del agente, al llegar `turn.completed` |
| Fallo | `result` con error (incluye máximo de turnos), sin `result`, o código de salida ≠ 0 | `turn.failed`, turno sin completar, o código de salida ≠ 0; un evento `error` suelto no es fallo |
| Costo | `total_cost_usd` | no lo informa: `runs.cost_usd` queda vacío |
| Turnos máximos | `--max-turns` | no tiene; solo aplica el tiempo máximo |
| Se ve la skill | `tool_use` de `Skill` con el nombre | `tool_use` de `shell` que lee su `SKILL.md` |

Eventos comunes y su contenido: `message {text}`, `tool_use {id, name, input}`, `tool_result {toolUseId, content, isError}`, `result {text, turns, durationMs}`, `error {message}`, `usage {inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, turns}`, `log {text, stream|level}`. El runner recorta a 16 000 caracteres cada texto.

**Modelo `default`.** Con ese valor el adaptador no pasa `--model` y decide el motor. Hace falta para Codex con cuenta de ChatGPT, que rechaza nombres de modelo que no conoce.

**Artefactos.** La carpeta acordada es `/home/agent/artifacts` (`SANDBOX_ARTIFACTS_DIR` en `packages/core/src/prompt.ts`), fuera del repo. El runner la crea antes de correr el motor, `buildRunPrompt` le dice al agente que deje ahí lo que quiera entregar, y al terminar el motor se trae al host y se sube: hasta 20 archivos de 50 MiB, solo archivos normales (un enlace simbólico se omite y queda anotado), con las subcarpetas aplanadas en el nombre (`informes__resumen.md`). Si la ejecución se cancela o vence, no hay artefactos: el sandbox ya se eliminó.

**Red.** La política base del host es `deny-all`; el driver solo agrega, por sandbox, los hosts del proyecto. Las reglas desaparecen al eliminar el sandbox (comprobado con `sbx policy ls`).

**Recursos.** `RUNNER_SANDBOX_MEMORY` (4g) y `RUNNER_SANDBOX_CPUS` (2). `RUNNER_DRIVER` ahora es `sbx` por defecto; `fake` sigue para pruebas y usa un motor simulado que escribe con el formato real de cada motor.

### Verificación

- Unitarias: adaptadores contra salidas reales grabadas (`packages/engines/src/fixtures/`, sin datos de la cuenta), driver `sbx` con un `sbx` grabador, espejo con `git` real sobre un repo local.
- `pnpm test:sbx` (solo a pedido; gasta tokens): Claude y Codex responden sobre `octocat/Hello-World` usando la skill y dejan un artefacto; una ejecución que supera su tiempo máximo queda `timed_out`; al final no hay sandboxes `cm-`.
- De punta a punta, con el runner real en el host contra el Compose local y ejecuciones lanzadas por `POST /api/runs`: Claude 23 s y 0,14 USD; Codex 20 s; cancelar una en curso elimina el sandbox en 1 a 2 s; `sbx ls` vacío después de cada una.

### Desvíos del plan

- **`--max-turns` no existe en Codex.** El límite de turnos solo se aplica a Claude.
- **El costo solo lo informa Claude.**
- **El modelo `default`** no estaba previsto.
- **`buildRunPrompt` agrega dos líneas** sobre la carpeta de artefactos; la vista previa del agente las muestra.
- Sin cambios de esquema.

### Pendientes para la fase 8

- El panel puede pintar los eventos por tipo con los campos de la tabla de arriba; `status` trae `from`, `status` y a veces `reason`.
- Las rutas de lectura ya existen: `GET /api/runs`, `GET /api/runs/:id`, `GET /api/runs/:id/events?after=<seq>` y la descarga de artefactos. Falta el flujo en vivo (SSE).
- Relanzar es crear otra ejecución con el mismo agente, proyecto e instrucción.

### Pendientes para más adelante

- **Repos privados.** El espejo usa las credenciales de `git` del host del runner; no hay manejo de credenciales por proyecto.
- **La ruta del espejo aparece en los eventos**: dentro del sandbox el repo queda en la misma ruta que en el host (por ejemplo en la salida de `pwd`). Conviene un `RUNNER_WORK_DIR` neutro, como `/srv/code-mill`.
- Las ramas que cree el agente se pierden con el sandbox (push y pull requests están fuera de alcance).
- La imagen de Codex no trae Node; lo que cada proyecto necesite instalar sigue sin resolver.
- El espejo no se borra cuando un proyecto se elimina o cambia de URL.
