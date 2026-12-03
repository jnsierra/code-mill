# Fase 1. Esqueleto y Docker

## Objetivo

Tener el monorepo y el despliegue con Docker funcionando, sin lógica de negocio.

## Requisitos previos

Fase 0 terminada. Node 22, pnpm y Docker instalados.

## Tareas

- [x] `git init`, `.gitignore`, `.env.example`.
- [x] Monorepo pnpm con `apps/server`, `apps/web`, `apps/runner` y `packages/core` (los demás paquetes se crean en su fase).
- [x] TypeScript estricto con configuración base compartida, lint y formato, Vitest.
- [x] `apps/server`: Fastify con `GET /health` que comprueba la conexión a Postgres.
- [x] `apps/web`: Vite + React con una página mínima; `app` sirve su build.
- [x] `Dockerfile` multietapa y `docker-compose.yml` con `app` y `db` (Postgres 17, volumen persistente, healthcheck).
- [x] Modo desarrollo con recarga (Compose con override o `pnpm dev` contra la base en Docker).
- [x] Documentar los comandos en la sección "Comandos" de `CLAUDE.md`, incluido cómo correr una sola prueba.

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

Fase cerrada el 3 de diciembre de 2026.

### Decisiones tomadas

**Puertos** (todos publicados solo en `127.0.0.1`; se cambian en `.env`):

| Puerto | Qué es | Variable |
|---|---|---|
| 3100 | Panel y API: contenedor `app`, o el servidor de `pnpm dev` | `APP_PORT` (Docker), `PORT` (desarrollo) |
| 5433 | Postgres del contenedor `db` visto desde el host | `DB_PORT` |
| 5173 | Vite en desarrollo; reenvía `/health` y `/api` al 3100 | fijo en `apps/web/vite.config.ts` |

Se eligió 5433 y no 5432 para no chocar con un Postgres instalado en el host. Dentro de la red de Compose, `app` habla con `db:5432`.

**Versiones.** Node 22, pnpm 12.26.0 (fijado en `packageManager`; Corepack lo descarga solo), TypeScript 6.0.3, Fastify 5, Zod 4, React 19, Vite 8, Vitest 5, ESLint 10, Prettier 3, imágenes `node:22-alpine` y `postgres:17-alpine`.

**TypeScript queda en 6.0.x, no en 7.** La última versión publicada es la 7.0.2, pero `typescript-eslint` 8.74 solo admite hasta la 6.0. Se sube cuando `typescript-eslint` la soporte.

**`/health`.** Ejecuta `SELECT 1` con 2 s de tiempo máximo. Responde `200 {"status":"ok","db":"up"}` o `503 {"status":"error","db":"down"}`. El esquema Zod de la respuesta vive en `packages/core` y lo usan el servidor, sus pruebas y el panel; es lo único que hay en `core` por ahora.

**Conexión a Postgres.** Driver `pg` con un `Pool`, sin Drizzle todavía. Está aislado en `apps/server/src/db.ts`.

**Paquetes internos sin compilar en desarrollo.** `@code-mill/core` publica dos entradas en su `package.json`: la condición `@code-mill/source` apunta a `src/index.ts` y la entrada normal a `dist/`. Typecheck, lint, pruebas, `tsx` y Vite en desarrollo usan la primera, así que no hay que compilar `core` para trabajar. Los builds (`tsconfig.build.json`, `vite build`) y el contenedor usan `dist/`. Los paquetes nuevos (`db`, `sandbox`, `engines`) deben copiar ese patrón.

**Modo desarrollo.** Se eligió `pnpm dev` contra la base en Docker, sin Compose override: `pnpm db:up` levanta solo `db`, y `pnpm dev` corre el servidor con `tsx watch` y Vite con recarga. El servidor lee `../../.env` con `--env-file`.

**El panel lo sirve `app`.** La imagen define `WEB_DIST`; con esa variable el servidor sirve el build del panel y devuelve `index.html` para cualquier ruta GET que no empiece por `/api` o `/health`. Sin la variable (desarrollo) solo expone la API y el panel lo sirve Vite.

**Lint y formato.** `pnpm lint` ejecuta ESLint (reglas `strictTypeChecked` de `typescript-eslint`) y `prettier --check`. Prettier no toca los `.md`.

**Docker.** Imagen multietapa; la etapa final lleva solo dependencias de producción y los `dist`, y corre como usuario `node`. Pesa 277 MB. `app` espera a que `db` esté sana, y si `db` cae después, `app` sigue viva y `/health` devuelve 503.

**pnpm 12 y scripts de instalación.** pnpm 12 falla la instalación si una dependencia trae script de instalación sin decisión explícita. `esbuild` (lo trae `tsx`) quedó denegado en `pnpm-workspace.yaml` (`allowBuilds: esbuild: false`); funciona igual sin él. Cada dependencia nueva con script de instalación necesita su entrada ahí.

### Desvíos del plan

- **`git init` ya estaba hecho.** El repo llegó con un commit inicial (`fccffb9`) que contiene la documentación y con el remoto `origin` configurado. No se rehízo ni se tocó el remoto; el trabajo de la fase va en un commit aparte y no se hizo push.
- **Se agregó TanStack Query al panel** aunque la tarea pedía una página mínima: es la tecnología fijada y la página la usa para consultar `/health`.
- **`apps/runner` es un cascarón** que compila e imprime un aviso. No tiene pruebas.
- Sin cambios en `docs/arquitectura.md`.

### Pendientes para la fase 2

- Crear `packages/db` con Drizzle sobre el driver `pg` que ya está instalado, y hacer que `apps/server/src/db.ts` use ese paquete en vez de crear su propio `Pool`.
- Decidir cuándo corren las migraciones al arrancar `app` en Docker. La imagen final no trae dependencias de desarrollo, así que `drizzle-kit` no está disponible ahí; las migraciones deben poder aplicarse con dependencias de producción.
- Agregar `packages/db/package.json` a la etapa `manifests` del `Dockerfile` y su `dist` a la etapa `runtime`. Vale para cada paquete nuevo del que dependa el servidor.
- `.env.example` aún no tiene la clave maestra de cifrado de secretos; se agrega en la fase que la use.
- `POSTGRES_PASSWORD` se inserta sin escapar en `DATABASE_URL` dentro de `docker-compose.yml`, por eso debe tener solo letras y números.
- Las pruebas no usan una base real: `/health` se prueba con una función falsa. La fase 2 necesita decidir contra qué Postgres corren las pruebas de migraciones.
- El panel y la API no tienen autenticación hasta la fase 3; por eso los puertos se publican solo en `127.0.0.1`.
