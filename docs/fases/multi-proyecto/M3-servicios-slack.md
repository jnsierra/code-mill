# Fase M3. Ejecuciones, flujos y Slack con alcance de proyecto

## Objetivo

Que toda referencia entre agentes, skills, flujos y secretos se resuelva y valide dentro de un solo proyecto, que crear un proyecto lo deje usable (agentes de sistema) y que Slack respete el proyecto de cada canal y de cada agente.

## Requisitos previos

M2. Leer `CLAUDE.md` (Proyectos y skills, Agentes y secretos, Runner y cola, Flujos, Slack) y `docs/alta-de-agente.md`.

## Tareas

- [ ] `runs/service.ts` (`createRun`, `createRecordingRun`, `claimRun`…): el agente, el flujo y la versión resuelta deben ser del `projectId` de la ejecución; error claro si no.
- [ ] `agents/service.ts`: `resolveAgentSkills`, `resolveMcpServers` y `resolveExternalApis` buscan skills y secretos solo del proyecto del agente. `readSecretValue` recibe el proyecto y falla si el secreto es de otro.
- [ ] `flows/service.ts` y `flows/definitions.ts`: los pasos citan agentes por nombre y ahora se resuelven dentro del proyecto del flujo; `validateFlowDefinition` y `problems` de `GET /flows/:id` lo reflejan.
- [ ] Rutas que asignan cosas entre sí (skill a agente, flujo a agente, secreto a agente o a MCP/API, token de Slack): rechazar un id de otro proyecto con el mismo error que "no existe".
- [ ] Función `bootstrapProject` (única): al crear un proyecto, crea sus agentes de sistema (`mejorador-de-skills`, `analista-de-corridas`) y las skills que necesitan, a partir de `seeds/`, por `saveSkill` y `addVersion`. La usa crear proyecto y la migración de la M1. `SKILL_IMPROVER_AGENT_NAME` y `FLOW_ANALYST_AGENT_NAME` se buscan en el proyecto de la ejecución.
- [ ] `skills/improvements.ts` y `flows/feedback.ts`: usan el agente de sistema del proyecto; el material y los artefactos no cruzan proyectos.
- [ ] Slack: `handler.ts` ignora (con registro) un agente cuyo proyecto no sea el del canal; al asociar un canal o dar de alta un agente con Slack, validar que el canal y el agente son del mismo proyecto. `SlackManager` sigue siendo un listener por agente.
- [ ] `slack/notifier.ts`, `questions.ts` y `handleSlackAction`: comprobar el proyecto del flujo y del usuario permitido.
- [ ] Una ejecución activa por hilo y agente (regla 3) sigue valiendo; comprobar que dos agentes homónimos en proyectos distintos no chocan.
- [ ] Pruebas con **dos proyectos** y mismos nombres de agente, skill y flujo: ejecución simple, flujo con Pregunta, mención en Slack de cada canal, y todos los cruces rechazados.
- [ ] Anotar en las notas de cierre cualquier consulta que todavía no filtre por proyecto.

## Fuera de alcance

Perfiles de suscripción de IA (M4), panel (M5), clonado entre proyectos (M6).

## Criterio de terminado

Con dos proyectos en la misma base, cada uno corre sus flujos y recibe Slack sin ver nada del otro; ningún cruce de referencias pasa; `pnpm lint && pnpm typecheck && pnpm test` en verde.

## Cómo verificar

`pnpm test --project server`; recorrido con runner `RUNNER_DRIVER=fake` y dos proyectos; menciones de prueba en dos canales; buscar en el código consultas a `agents`, `skills`, `flows` y `secrets` sin filtro de proyecto.

## Notas de cierre

_Pendiente._
