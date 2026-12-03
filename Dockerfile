# syntax=docker/dockerfile:1

# ---------- base: Node 22 y pnpm (la versión la fija "packageManager" en package.json) ----------
FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

# ---------- manifests: solo lo que decide qué se instala, para aprovechar la caché ----------
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/sandbox/package.json packages/sandbox/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/runner/package.json apps/runner/

# ---------- build: todas las dependencias y compilación de server, web y sus paquetes ----------
FROM manifests AS build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @code-mill/server... --filter @code-mill/web... build

# ---------- prod-deps: dependencias de producción del servidor, sin herramientas de build ----------
FROM manifests AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @code-mill/server...

# ---------- runtime: el contenedor app ----------
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3100
ENV WEB_DIST=/repo/apps/web/dist
ENV SEEDS_DIR=/repo/seeds
ENV ARTIFACTS_DIR=/data/artifacts
WORKDIR /repo
COPY --from=prod-deps /repo/ ./
COPY --from=build /repo/packages/core/dist packages/core/dist
COPY --from=build /repo/packages/db/dist packages/db/dist
COPY packages/db/migrations packages/db/migrations
COPY seeds seeds
COPY --from=build /repo/apps/server/dist apps/server/dist
COPY --from=build /repo/apps/web/dist apps/web/dist
# El volumen de datos hereda este dueño la primera vez que se monta.
RUN mkdir -p /data/artifacts && chown -R node:node /data
USER node
EXPOSE 3100
CMD ["node", "apps/server/dist/main.js"]
