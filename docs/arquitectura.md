# Arquitectura de code-mill

## Contexto

El repo `code-mill` está vacío. Se quiere una fábrica que recibe pedidos por Slack (`@agente-question`, `@agente-fabric`) y ejecuta Claude Code o Codex dentro de Docker Sandboxes sobre el repo de un proyecto.

Este plan cubre **cómo se administra y cómo se lanza**: despliegue con Docker, base de datos y panel web para administrar agentes, skills, proyectos y ejecuciones. Queda fuera por ahora qué hace cada agente por dentro (las etapas de `agente-fabric`, las pruebas e2e); el diseño las deja como datos configurables para agregarlas después.

Decisiones previas que se mantienen: se desarrolla y corre primero en el Mac y luego en Linux en AWS; se empieza de cero; los sandboxes lanzan Claude Code y Codex con la sesión del host.

## El punto crítico: "todo en Docker" y los sandboxes

Docker Sandboxes (`sbx`) crea microVM desde un CLI en el host y necesita virtualización (Apple silicon en macOS, KVM en Ubuntu 24.04+). No se puede lanzar desde dentro de un contenedor, y menos en Mac, donde los contenedores ya viven en una VM.

Solución: separar en dos piezas, como hacen los runners de GitHub Actions.

- **Plano de control, 100 % en Docker Compose:** base de datos, API, listener de Slack, panel web.
- **Runner, un proceso pequeño en el host:** pide trabajos al plano de control por HTTP saliente y ejecuta `sbx`. Es lo único fuera de Docker.

El runner tiene dos drivers intercambiables:

| Driver | Aislamiento | Dónde corre el runner | Cuándo |
|---|---|---|---|
| `sbx` | microVM, proxy de credenciales, red denegada por defecto | Proceso en el host | Mac ahora; Linux con KVM |
| `docker` | Contenedor normal (más débil) | Contenedor con acceso al socket de Docker | Hosts sin KVM (EC2 normal, Amazon WorkSpaces) |

Con el driver `docker` sí queda todo en Docker, a cambio de menos aislamiento y de pasar las credenciales como secretos al contenedor. Recomiendo `sbx` mientras el host lo permita.

## Arquitectura

```
Slack (una app por agente, Socket Mode)          Navegador
        │                                            │
        ▼                                            ▼
┌──────────────────── docker compose ────────────────────┐
│  app  (Node): API REST + SSE, listeners de Slack,      │
│               planificador de ejecuciones, panel (SPA) │
│  db   (Postgres): configuración, cola, eventos         │
└────────────────────────────────────────────────────────┘
        ▲  HTTP saliente: reclamar trabajo, enviar eventos, latido
        │
   Runner (host) ──► sbx create / exec / cp / rm ──► sandbox por ejecución
                                                     (clon del repo + agente + skills)
```

El plano de control es determinista: no hay un LLM escuchando Slack. Los LLM viven solo dentro de los sandboxes.

## Qué se administra (modelo de datos)

- **Proyectos:** repo, rama por defecto, canales de Slack asociados, lista de red permitida, motor por defecto.
- **Agentes:** nombre, app de Slack (tokens cifrados), motor (`claude` | `codex`), modelo, prompt de rol, skills asignadas, límites (tiempo, turnos), activo/inactivo. Versionados: cada edición crea una versión y cada ejecución guarda con cuál corrió.
- **Skills:** nombre, descripción, `SKILL.md` y archivos adjuntos, versionadas. Se asignan a agentes. Se pueden importar y exportar como carpeta.
- **Runners:** nombre, token, driver, capacidad, último latido, estado.
- **Ejecuciones:** agente y versión, proyecto, origen (Slack, panel, API), hilo de Slack, estado, eventos, duración, costo, artefactos.
- **Secretos:** cifrados en la base con una clave maestra que llega por variable de entorno.
- **Usuarios del panel:** roles `admin`, `operador`, `lector`. **Usuarios de Slack permitidos** por proyecto.
- **Ajustes globales:** concurrencia máxima, pausa general.

## Cómo se lanza una ejecución

Tres entradas, un mismo camino:

1. **Slack:** mención a la app de un agente en un canal asociado a un proyecto. El hilo queda ligado a la ejecución; las respuestas en el hilo son nuevas entradas.
2. **Panel:** botón "Nueva ejecución" (agente, proyecto, instrucción).
3. **API:** `POST /api/runs`, para automatizar después.

Camino común:

1. El plano de control crea la ejecución en estado `en cola`.
2. Un runner libre la reclama (`SELECT … FOR UPDATE SKIP LOCKED`, sin Redis).
3. El runner mantiene en el host una copia del repo del proyecto y crea el sandbox a partir de ella (`sbx create --clone --skills=off`, con `--memory` y `--cpus` fijos). Copia las skills del agente a la carpeta de usuario del sandbox (fuera del repo, para que no entren en commits) y ejecuta el motor en modo headless.
4. Los eventos del motor suben al plano de control, se guardan y se ven en vivo en el panel; el resumen se publica en el hilo de Slack. Para Slack, el plano de control revisa cada pocos segundos qué ejecuciones terminaron sin publicar (`runs.slack_reported_at`) y publica la última respuesta del motor.
5. Al terminar, el runner trae al repo del host las ramas que creó el agente (`git fetch sandbox-<nombre>`), entrega artefactos y elimina el sandbox. Cancelar desde el panel o Slack llega al runner en el siguiente latido; el runner cancela eliminando el sandbox con `sbx rm --force`, porque matar el `sbx exec` del host no detiene el proceso dentro del sandbox.

Si un runner deja de latir (45 s), el plano de control devuelve sus ejecuciones a la cola; a la tercera vez que una pierde su runner, queda fallida. Los artefactos se guardan como archivos en un volumen del servicio `app`. Para pruebas existe un tercer driver, `fake`, que simula el sandbox sin `sbx` ni motores. Lo que el agente deje en `/home/agent/artifacts` se adjunta a la ejecución como artefactos.

**Alta de un agente desde el panel:** el panel genera el manifiesto de la app de Slack, el administrador la crea en Slack y pega los dos tokens, y el servidor arranca ese listener sin reiniciar.

**Credenciales de los motores:** se configuran una vez en el host del runner (`sbx secret set`, `--oauth` para Codex, `/login` para Claude). El proxy de `sbx` las inyecta; el sandbox no las ve y el plano de control no las guarda.

**Preparación del host del runner:** `sbx login` con una cuenta de Docker y `sbx policy init deny-all`. Con esa política cada sandbox solo alcanza al proveedor de su motor; la lista de red permitida de cada proyecto se agrega por sandbox con `sbx policy allow network <host> --sandbox <nombre>`.

Los comandos exactos, las rutas de skills y las medidas de capacidad están en las notas de cierre de la [fase 0](fases/00-descubrimiento.md).

## Panel web (pantallas)

- Tablero: ejecuciones activas, cola, estado de runners, pausa general.
- Ejecuciones: lista con filtros; detalle con log en vivo, artefactos, cancelar y relanzar.
- Agentes: crear, editar, activar, historial de versiones, asistente de conexión con Slack.
- Skills: editor de `SKILL.md`, archivos, versiones, a qué agentes está asignada.
- Proyectos, Runners, Secretos, Usuarios, Ajustes.

## Tecnologías

| Pieza | Elección |
|---|---|
| Lenguaje | TypeScript, Node 22, pnpm workspaces |
| API | Fastify, SSE para logs en vivo |
| Base de datos | Postgres 17 + Drizzle (migraciones versionadas) |
| Cola | Tabla en Postgres con `SKIP LOCKED` |
| Slack | Bolt for JS en Socket Mode, una instancia por agente |
| Panel | React + Vite + TanStack Query, servido por el contenedor `app` |
| Validación | Zod, compartido entre API, panel y runner |
| Autenticación | Correo y contraseña (argon2id) con cookie de sesión `HttpOnly` y token CSRF; roles aplicados en un único punto de la API; inicio con Slack más adelante |
| Sandbox | Docker Sandboxes (`sbx`) detrás de la interfaz `SandboxDriver` |
| Despliegue | `docker compose` (servicios `app` y `db`); runner con launchd en Mac y systemd en Linux |
| Pruebas | Vitest |

## Estructura del repo

```
apps/server/       API, listeners de Slack, planificador
apps/web/          panel
apps/runner/       proceso del host: reclama trabajos y maneja sandboxes
packages/core/     tipos, esquemas Zod, estados de ejecución
packages/db/       esquema Drizzle y migraciones
packages/sandbox/  SandboxDriver: sbx y docker
packages/engines/  adaptadores claude y codex (comando headless, parseo de eventos)
seeds/             agentes y skills iniciales
docker-compose.yml, Dockerfile, CLAUDE.md, AGENTS.md
```

## Reglas

1. El plano de control nunca ejecuta en el host nada derivado de texto de Slack; ese texto viaja solo como dato al prompt dentro del sandbox.
2. El runner solo hace conexiones salientes y solo ejecuta lo que el plano de control le asigna.
3. Solo usuarios y canales permitidos lanzan ejecuciones; una ejecución activa por hilo y por agente; concurrencia global limitada.
4. Agentes y skills son datos versionados; cada ejecución registra las versiones exactas que usó.
5. Los secretos se guardan cifrados, nunca se devuelven completos por la API y no entran al sandbox.
6. Toda ejecución tiene tiempo máximo; al terminar o fallar, su sandbox se elimina.
7. Los eventos de Slack se deduplican por `event_id` y se responde en el hilo de origen.
8. Toda acción administrativa del panel queda en un registro de auditoría.

## Verificación

- `docker compose up` deja el panel accesible e iniciar sesión funciona con la base recién migrada.
- Unitarias (Vitest): estados de ejecución, reclamo concurrente sin duplicados, parseo de eventos de cada motor, con un `SandboxDriver` falso.
- Integración: el runner real en el Mac completa una ejecución lanzada por API con cada motor.
- De punta a punta:
  - Crear una skill y un agente en el panel, asignarla, lanzar desde el panel y ver en el log que el agente usó la skill.
  - Conectar el agente a Slack, mencionarlo en `#agente-poc` y recibir la respuesta en el hilo.
  - Editar el agente y confirmar que la ejecución anterior conserva su versión.
- Negativas: usuario de Slack no permitido es ignorado; evento duplicado no crea segunda ejecución; cancelar desde el panel elimina el sandbox; con el runner apagado la ejecución queda en cola y el panel lo muestra.

El desarrollo está dividido en fases: ver [fases/README.md](fases/README.md).
