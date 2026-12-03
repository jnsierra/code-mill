# Fase 6. Runner y cola

## Objetivo

Que una ejecución creada por API recorra todo su ciclo a través de un runner, usando un sandbox falso.

## Requisitos previos

Fase 5 terminada.

## Tareas

- [x] `POST /api/runs` (agente, proyecto, instrucción): crea la ejecución `en cola` con la versión vigente del agente y de sus skills.
- [x] Protocolo del runner, todo iniciado por el runner:
  - registro con token (creado en la pantalla Runners; se guarda solo su hash)
  - reclamo de trabajo con `FOR UPDATE SKIP LOCKED`, respetando la concurrencia global, la capacidad del runner y la pausa general
  - envío de eventos por lotes
  - latido que devuelve órdenes pendientes (cancelar)
  - cierre con estado final y artefactos
- [x] El trabajo que recibe el runner incluye todo lo necesario: repo, motor, modelo, prompt, skills con su contenido, límites.
- [x] Interfaz `SandboxDriver` en `packages/sandbox` (crear, ejecutar con flujo de salida, copiar, eliminar, listar) y una implementación falsa para pruebas.
- [x] `apps/runner`: bucle de reclamo, ejecución con el driver, tiempo máximo, cancelación, eliminación del sandbox pase lo que pase.
- [x] Recuperación: ejecuciones cuyo runner dejó de latir vuelven a la cola o se marcan como fallidas; al arrancar, el runner elimina sandboxes huérfanos.
- [x] Pantalla Runners: lista, estado, último latido, crear y revocar token.

## Fuera de alcance

`sbx` real, motores reales, log en vivo en el panel, Slack.

## Criterio de terminado

Una ejecución creada por API pasa de `en cola` a `terminada` con eventos simulados guardados; dos runners simultáneos nunca reclaman la misma; cancelar la detiene; matar el runner a mitad no deja la ejecución colgada.

## Cómo verificar

Pruebas de integración contra Postgres real para el reclamo concurrente y la recuperación. Ejecutar el runner en el host contra el Compose local.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Protocolo del runner** (`packages/core/src/runner-protocol.ts`). Todas las llamadas las hace el runner con `Authorization: Bearer <token>` a rutas declaradas con `access: 'runner'`, un nivel nuevo del punto único de control: solo vale el token de un runner habilitado; no usan cookie, CSRF ni rol, y una sesión del panel no sirve en ellas.

| Ruta | Qué hace |
|---|---|
| `POST /api/runner/register` | Declara driver y capacidad. Un runner que se registra acaba de arrancar: lo que tuviera asignado se recupera. |
| `POST /api/runner/heartbeat` | Envía las ejecuciones que tiene en marcha; recibe las que debe detener (cancelación pedida, o ya no son suyas). |
| `POST /api/runner/claim` | Entrega la ejecución más antigua en cola, o `null`. |
| `POST /api/runner/runs/:id/started` | `preparing` → `running`. |
| `POST /api/runner/runs/:id/events` | Lote de eventos con `firstIndex`; la respuesta también avisa si hay que detener. |
| `POST /api/runner/runs/:id/artifacts/:name` | Sube un artefacto como bytes. |
| `POST /api/runner/runs/:id/finish` | Estado final, error y costo. |
| `POST /api/runner/runs/:id/release` | El runner se detiene con orden y devuelve la ejecución a la cola, sin gastar un intento. |

**Token del runner.** `cmr_` más 32 bytes aleatorios. Se muestra una sola vez (al crear el runner o al pedir "Token nuevo") y en la base queda su SHA-256 (`runners.token_hash`). Revocar es `enabled = false`.

**Reclamo** (`claimRun` en `apps/server/src/runs/service.ts`). Dentro de una transacción: candado de aviso (`pg_advisory_xact_lock`) para que contar y reclamar sean una sola operación, lectura de `paused` y `max_concurrent_runs`, conteo de las ejecuciones en `preparing`, `running` o `cancelling` (global y del runner) y `SELECT … FOR UPDATE SKIP LOCKED` sobre la más antigua en cola. `SKIP LOCKED` solo no bastaba: dos reclamos simultáneos podían pasar los dos el conteo del tope global.

**Eventos.** Cada cambio de estado deja un evento `status` escrito por el plano de control. Los del runner llegan por lotes; `runs.runner_event_cursor` guarda cuántos se aceptaron en el intento, de modo que un lote reenviado no se duplica y uno adelantado se rechaza con 409. Tipos comunes: `status`, `log`, `message`, `tool_use`, `tool_result`, `result`, `error`, `usage`.

**Cancelar.** En cola pasa a `cancelled` en el acto. Con runner pasa a `cancelling`; el runner se entera en el siguiente latido o envío de eventos, elimina el sandbox y cierra. Si el motor terminó bien justo entonces, queda `cancelled` igual. Un runner no puede informar `cancelled` por su cuenta.

**Recuperación.** `recoverLostRuns` corre en `app` cada 10 s: toda ejecución en manos de un runner que lleva 45 s sin latir, fue revocado o borrado vuelve a `queued` con un evento que dice por qué. `runs.attempt` cuenta los reclamos; al tercer runner perdido queda `failed`. Si estaba en `cancelling`, queda `cancelled`. El latido también recupera lo que el plano de control cree que el runner tiene y él no informa (pasados 30 s del reclamo).

**Artefactos.** Archivos en `ARTIFACTS_DIR` (`/data/artifacts` en Docker, volumen `app-data`). La clave en disco la genera el servidor (`<run>/<uuid>`); el nombre que da el runner (un solo segmento, sin rutas) solo se guarda en la base. Hasta 50 MiB cada uno. Se sirven siempre como descarga.

**`SandboxDriver`** (`packages/sandbox`): `create`, `exec` (con salida en flujo y lista de argumentos), `copyIn`, `copyOut`, `remove`, `list`. `remove` es la forma de cancelar y no falla si el sandbox no existe. `FakeSandboxDriver` simula todo con un guion configurable y registra las llamadas.

**`apps/runner`.** `Runner` (registro, limpieza de huérfanos, latido, bucle de reclamo), `runJob` (un trabajo de principio a fin) y `EventSender` (lotes cada 500 ms). El sandbox se llama `cm-<id de la ejecución>`. El tiempo máximo cuenta desde que el runner toma el trabajo. El sandbox se elimina siempre antes de informar el final. Al arrancar se elimina todo sandbox con prefijo `cm-`. Con `SIGTERM` devuelve lo que tenía; si le revocan el token (401 en el latido), elimina sus sandboxes y se detiene. Se configura con `.env.runner` y se arranca con `pnpm runner`.

**Rutas del panel.**

| Ruta | Acceso | Auditoría |
|---|---|---|
| `GET /api/runners` | `lector` | no |
| `POST /api/runners`, `POST /api/runners/:id/token`, `PATCH /api/runners/:id`, `DELETE /api/runners/:id` | `admin` | `runner.create`, `runner.regenerate`, `runner.revoke`, `runner.enable`, `runner.delete` |
| `GET /api/runs`, `GET /api/runs/:id`, `GET /api/runs/:id/events?after=`, `GET /api/runs/:id/artifacts/:artifactId` | `lector` | no |
| `POST /api/runs`, `POST /api/runs/:id/cancel` | `operador` | `run.create`, `run.cancel` |

Las rutas del runner no escriben auditoría: son acciones de una máquina y quedan en los eventos de la ejecución.

### Desvíos del plan

- **Migración `0001_runner_y_cola`**: columnas `runs.attempt` y `runs.runner_event_cursor`, y el valor `fake` en el tipo `runner_driver`, para que un runner de prueba no figure como `sbx`.
- **Rutas de lectura de ejecuciones** (`GET /api/runs…`) adelantadas: sin ellas no se podía comprobar el ciclo. La pantalla sigue siendo de la fase 8.
- **`release`** no estaba en el plan; evita esperar 45 s cada vez que se reinicia un runner.
- **Borrar un runner** se agregó junto a revocarlo.
- El runner todavía no sube artefactos ni clona el repo: la ruta de subida existe y está probada, pero quién produce artefactos es el motor (fase 7).
- **Recorrido automatizado**: runners reales (`node apps/runner/dist/main.js`) en el host contra el Compose local, manejados por un script, con Chrome para la pantalla Runners. 22 comprobaciones, sin fallas.

### Pendientes para la fase 7

- `apps/runner/src/job.ts` ejecuta `[motor, '-p', prompt]` como marcador: hay que sustituirlo por el adaptador de cada motor y traducir su salida a los tipos de evento comunes (hoy todo sale como `log`).
- `RUNNER_DRIVER` solo acepta `fake`; falta el driver `sbx` y elegirlo por configuración.
- `runJob` pasa `repoDir = <workDir>/repos/<proyecto>` sin crearlo: falta la copia local del repo.
- Memoria y CPU del sandbox están fijas en `4g` y `2`.
- `allowedNetworkHosts` llega en el trabajo y se pasa al driver; el falso lo ignora.
- La ruta de skills por motor ya está en `job.ts` (`SKILLS_DIR`).
- Un `POST` con `content-type: application/json` y sin cuerpo da 400 en Fastify; el panel (`apiRequest`) ya no pone esa cabecera sin cuerpo.
