# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Qué es code-mill

Una fábrica de software autónoma. Usuarios de Slack mencionan a un agente (`@agente-question`, `@agente-fabric`) y la fábrica ejecuta Claude Code o Codex dentro de un Docker Sandbox sobre el repo del proyecto. Se administra desde un panel web: agentes, skills, proyectos, runners y ejecuciones.

El diseño completo está en `docs/arquitectura.md`. Léelo antes de tomar decisiones de estructura.

## Cómo se trabaja en este repo

El desarrollo va por fases pequeñas, documentadas en `docs/fases/`.

- Trabaja **una sola fase por sesión**. Antes de empezar, lee `docs/fases/README.md` para saber cuál sigue y luego el archivo de esa fase.
- Lee las "Notas de cierre" de la fase anterior: registran desvíos del plan que afectan a la siguiente.
- No adelantes trabajo de fases posteriores; cada archivo de fase tiene una sección "Fuera de alcance".
- Al terminar: comprueba el "Criterio de terminado", llena "Notas de cierre" y actualiza el estado en `docs/fases/README.md`.
- Si una fase obliga a cambiar la arquitectura, actualiza `docs/arquitectura.md` en el mismo cambio.

## Arquitectura en corto

- **Plano de control** (Docker Compose, servicios `app` y `db`): API Fastify, listeners de Slack (Bolt, Socket Mode, uno por agente), planificador, panel React servido por `app`, Postgres.
- **Runner** (proceso en el host, fuera de Docker): reclama ejecuciones por HTTP saliente y maneja los sandboxes con el CLI `sbx`. Está fuera de Docker porque `sbx` crea microVM y no funciona dentro de un contenedor.
- **Sandbox** (uno por ejecución): clon del repo del proyecto, el motor (`claude` o `codex`) en modo headless y las skills del agente.

El plano de control es determinista; no hay un LLM escuchando Slack. Los LLM corren solo dentro de los sandboxes.

Agentes y skills son datos versionados en la base, no código: agregar un agente es crear un registro desde el panel.

## Estructura prevista

```
apps/server/       API, listeners de Slack, planificador
apps/web/          panel
apps/runner/       proceso del host
packages/core/     tipos, esquemas Zod, estados de ejecución
packages/db/       esquema Drizzle y migraciones
packages/sandbox/  interfaz SandboxDriver; drivers sbx y docker
packages/engines/  adaptadores claude y codex
seeds/             agentes y skills iniciales
```

## Tecnologías

TypeScript, Node 22, pnpm workspaces, Fastify, Postgres 17 con Drizzle, Zod, Bolt for JS, React con Vite y TanStack Query, Vitest. La cola es una tabla en Postgres con `FOR UPDATE SKIP LOCKED`; no se usa Redis.

## Reglas que el código debe respetar

1. El plano de control nunca ejecuta en el host nada derivado de texto de Slack; ese texto viaja solo como dato al prompt dentro del sandbox.
2. El runner solo hace conexiones salientes y solo ejecuta lo que el plano de control le asigna.
3. Solo usuarios y canales permitidos lanzan ejecuciones; una ejecución activa por hilo de Slack; concurrencia global limitada.
4. Cada ejecución registra la versión exacta del agente y de las skills que usó.
5. Los secretos se guardan cifrados, nunca se devuelven completos por la API y no entran al sandbox. Las credenciales de los motores las inyecta el proxy de `sbx` desde el host.
6. Toda ejecución tiene tiempo máximo; al terminar o fallar, su sandbox se elimina.
7. Los eventos de Slack se deduplican por `event_id` y se responde en el hilo de origen.
8. Toda acción administrativa del panel queda en el registro de auditoría.
9. Los motores corren con permisos omitidos (`--dangerously-skip-permissions` y equivalente en Codex) únicamente dentro del sandbox, nunca en el host.

## Comandos

Requisitos: Node 22, Docker y Corepack activo (`corepack enable`); la versión de pnpm la fija `packageManager`. Antes de nada, copia `.env.example` a `.env` y define `POSTGRES_PASSWORD`.

| Para | Comando |
|---|---|
| Instalar dependencias | `pnpm install` |
| Desarrollo con recarga | `pnpm db:up` y luego `pnpm dev` |
| Build de todo | `pnpm build` |
| Lint y formato (ESLint + Prettier) | `pnpm lint` |
| Corregir formato | `pnpm format` |
| Tipos | `pnpm typecheck` |
| Todas las pruebas (necesitan `pnpm db:up`) | `pnpm test` |
| Un archivo de pruebas | `pnpm test apps/server/src/app.test.ts` |
| Una prueba por nombre | `pnpm test -t "responde 503"` |
| Las pruebas de un paquete | `pnpm test --project db` (`server`, `web`, `core`, `db`) |
| Pruebas en modo observador | `pnpm test:watch` |
| Aplicar migraciones desde el host | `pnpm db:migrate` |
| Generar una migración tras cambiar el esquema | `pnpm db:generate --name <nombre>` |
| Cargar los datos iniciales que falten | `pnpm db:seed` |
| Levantar Docker (`app` y `db`) | `docker compose up -d --build` (o `pnpm docker:up`) |
| Bajar Docker | `docker compose down` (o `pnpm docker:down`); con `-v` borra también la base |
| Logs de `app` | `pnpm docker:logs` |
| Comprobar salud | `curl -f http://localhost:3100/health` |

Puertos, todos en `127.0.0.1` y configurables en `.env`: **3100** panel y API (`APP_PORT` en Docker, `PORT` en desarrollo), **5433** Postgres en el host (`DB_PORT`), **5173** Vite en desarrollo.

`pnpm dev` corre el servidor (`tsx watch`, puerto 3100) y Vite (puerto 5173, reenvía `/health` y `/api` al servidor); el panel se abre en `http://localhost:5173`. Usa el mismo puerto 3100 que el contenedor `app`, así que antes hay que detenerlo: `docker compose stop app`.

Las pruebas de `packages/db` corren contra el Postgres de Docker: cada archivo crea una base temporal, le aplica las migraciones y la borra. Usan `DATABASE_URL` del `.env` (o `TEST_DATABASE_URL`).

`app` aplica las migraciones al arrancar y, si la base no tiene proyectos, skills ni agentes, carga `seeds/`. El esquema vive en `packages/db/src/schema/` y cada tabla tiene su esquema Zod en `packages/core/src/entities.ts`; `pnpm typecheck` falla si dejan de coincidir. Las migraciones ya aplicadas no se editan: se genera una nueva.

Los paquetes internos (`@code-mill/core`, `@code-mill/db`) se consumen desde su código fuente en desarrollo, pruebas, lint y typecheck mediante la condición de exports `@code-mill/source`; no hace falta compilarlos antes. Solo los builds y Docker usan `dist/`. Un paquete nuevo debe copiar el `package.json` y los dos `tsconfig` de `packages/core`.

Al agregar un paquete del que dependa el servidor, inclúyelo en las etapas `manifests` y `runtime` del `Dockerfile`. Si una dependencia nueva trae script de instalación, pnpm falla hasta que se apruebe o deniegue en `allowBuilds` de `pnpm-workspace.yaml`.
