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

Aún no hay código. Los comandos de instalación, pruebas, lint y arranque se definen en la fase 1 y se documentan aquí al cerrarla.
