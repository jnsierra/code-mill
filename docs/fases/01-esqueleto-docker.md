# Fase 1. Esqueleto y Docker

## Objetivo

Tener el monorepo y el despliegue con Docker funcionando, sin lógica de negocio.

## Requisitos previos

Fase 0 terminada. Node 22, pnpm y Docker instalados.

## Tareas

- [ ] `git init`, `.gitignore`, `.env.example`.
- [ ] Monorepo pnpm con `apps/server`, `apps/web`, `apps/runner` y `packages/core` (los demás paquetes se crean en su fase).
- [ ] TypeScript estricto con configuración base compartida, lint y formato, Vitest.
- [ ] `apps/server`: Fastify con `GET /health` que comprueba la conexión a Postgres.
- [ ] `apps/web`: Vite + React con una página mínima; `app` sirve su build.
- [ ] `Dockerfile` multietapa y `docker-compose.yml` con `app` y `db` (Postgres 17, volumen persistente, healthcheck).
- [ ] Modo desarrollo con recarga (Compose con override o `pnpm dev` contra la base en Docker).
- [ ] Documentar los comandos en la sección "Comandos" de `CLAUDE.md`, incluido cómo correr una sola prueba.

## Fuera de alcance

Esquema de base de datos, autenticación, Slack, runner funcional.

## Criterio de terminado

`docker compose up` levanta `app` y `db`, `/health` responde correcto con la base conectada, y lint y pruebas pasan.

## Cómo verificar

```
docker compose up -d --build
curl -f http://localhost:<puerto>/health
pnpm lint && pnpm test
```

## Notas de cierre

_Pendiente._
