# Fase 2. Base de datos y modelo

## Objetivo

Definir el modelo de datos completo del plano de control con migraciones versionadas.

## Requisitos previos

Fase 1 terminada.

## Tareas

- [ ] `packages/db` con Drizzle y migraciones que corren al arrancar `app`.
- [ ] Tablas:
  - `projects`, `project_slack_channels`, `project_slack_users` (permitidos)
  - `agents`, `agent_versions` (motor, modelo, prompt, límites), `agent_version_skills`
  - `skills`, `skill_versions`, `skill_files`
  - `runners`
  - `runs` (agente y versión, proyecto, origen, hilo de Slack, estado, runner, tiempos, costo), `run_events`, `run_artifacts`
  - `secrets` (valor cifrado), `users`, `sessions`, `audit_log`, `settings`
  - `slack_events` (para deduplicar por `event_id`)
- [ ] Estados de ejecución y sus transiciones válidas en `packages/core`, con esquemas Zod de cada entidad.
- [ ] Restricción en base: una sola ejecución activa por hilo de Slack.
- [ ] `seeds/`: un proyecto de ejemplo, un agente y una skill iniciales; comando para cargarlos.

## Fuera de alcance

API, panel, cifrado de secretos (la columna existe; el cifrado llega en la fase 5).

## Criterio de terminado

Con la base vacía, `app` arranca, aplica las migraciones y carga los datos iniciales; las pruebas de transiciones de estado y de restricciones pasan.

## Cómo verificar

Borrar el volumen de Postgres, `docker compose up`, y comprobar las tablas y los datos iniciales. `pnpm test` en `packages/core` y `packages/db`.

## Notas de cierre

_Pendiente._
