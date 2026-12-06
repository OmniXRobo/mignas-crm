# syntax=docker/dockerfile:1.7
# FlyDesk API image. Build from the repo root:
#   docker build -f apps/api/Dockerfile -t flydesk-api .                           # runtime (default)
#   docker build -f apps/api/Dockerfile --target migrate -t flydesk-migrate .     # migration job
#
# The `migrate` target carries the Prisma CLI, the migrations and the seed script; it runs as the
# one-shot `migrate` service in infra/docker-compose.yml. The runtime image has no Prisma CLI.
#
# node:22-alpine already ships libssl3 (Prisma's schema engine) and the musl builds of native deps
# (@node-rs/argon2) are installed by pnpm. The runtime adds only ffmpeg (voice notes). Run the containers with an
# init process (`init: true` in compose, `--init` with docker run) for signal/zombie handling.

ARG NODE_IMAGE=node:22-alpine
ARG TURBO_VERSION=2.11.4

# ── base: Node + pnpm (version pinned by "packageManager" in the root package.json) ──
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1 \
    CI=true
WORKDIR /repo
COPY package.json ./
RUN corepack enable && corepack install

# ── prune: keep only @flydesk/api and its workspace deps, with a matching pruned lockfile ──
FROM base AS prune
ARG TURBO_VERSION
RUN npm install -g "turbo@${TURBO_VERSION}"
COPY . .
RUN turbo prune @flydesk/api --docker

# ── build ──
FROM base AS build
# 1) Download every package in the pruned lockfile (layer cached until dependencies change).
COPY --from=prune /repo/out/pnpm-lock.yaml /repo/out/pnpm-workspace.yaml ./
RUN pnpm fetch
# 2) Install offline from the store using only the package.json files.
COPY --from=prune /repo/out/json/ ./
RUN pnpm install --frozen-lockfile --offline
# 3) Sources, compile, then produce self-contained bundles (workspace deps copied in).
COPY --from=prune /repo/out/full/ ./
COPY tsconfig.base.json ./
RUN pnpm --filter "@flydesk/api..." run build
# auto-install-peers=false: @prisma/client lists the Prisma CLI (and typescript) as optional peers;
# without this they would be installed into the runtime image (~230 MB). The CLI lives in `migrate`.
RUN pnpm --filter @flydesk/api deploy --prod --legacy --config.auto-install-peers=false /out/api \
 && pnpm --filter @flydesk/db deploy --legacy /out/db

# ── migrate: prisma migrate deploy (and `pnpm seed`-equivalent: node_modules/.bin/tsx src/seed.ts) ──
FROM ${NODE_IMAGE} AS migrate
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/db/package.json /out/db/prisma.config.ts ./
COPY --from=build --chown=node:node /out/db/node_modules ./node_modules
COPY --from=build --chown=node:node /out/db/prisma ./prisma
COPY --from=build --chown=node:node /out/db/src ./src
COPY --from=build --chown=node:node /out/db/generated ./generated
# Business profiles for the seed's BUSINESS_PROFILE (ADR 0043)
COPY --from=build --chown=node:node /out/db/profiles ./profiles
# The base image's own npm, corepack and yarn aren't used at runtime and carry their own CVEs (e.g. cross-spawn).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ── runtime (default target) ──
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=4000
WORKDIR /app
# ffmpeg turns recorded voice notes into Ogg Opus, the format WhatsApp plays as a voice message.
RUN apk add --no-cache ffmpeg
# Only what runs: compiled JS, production node_modules, package.json ("type": "module").
COPY --from=build --chown=node:node /out/api/package.json ./package.json
COPY --from=build --chown=node:node /out/api/node_modules ./node_modules
COPY --from=build --chown=node:node /out/api/dist ./dist
# The base image's own npm, corepack and yarn aren't used at runtime and carry their own CVEs (e.g. cross-spawn).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
