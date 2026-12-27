# syntax=docker/dockerfile:1.7
# FlyDesk worker image (BullMQ consumers + schedulers). Build from the repo root:
#   docker build -f apps/worker/Dockerfile -t flydesk-worker .
# Same pipeline as apps/api/Dockerfile: turbo prune → pnpm fetch → offline install → build →
# pnpm deploy --prod. No HTTP port except the health endpoint on WORKER_HEALTH_PORT (GET /health).
# Run with an init process (`init: true` in compose). The same image runs the QR WhatsApp gateway
# with `node dist/qr-main.js` (ADR 0073).

ARG NODE_IMAGE=node:22-alpine
ARG TURBO_VERSION=2.11.4

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1 \
    CI=true
WORKDIR /repo
COPY package.json ./
RUN corepack enable && corepack install

FROM base AS prune
ARG TURBO_VERSION
RUN npm install -g "turbo@${TURBO_VERSION}"
COPY . .
RUN turbo prune @flydesk/worker --docker

FROM base AS build
COPY --from=prune /repo/out/pnpm-lock.yaml /repo/out/pnpm-workspace.yaml ./
RUN pnpm fetch
COPY --from=prune /repo/out/json/ ./
RUN pnpm install --frozen-lockfile --offline
COPY --from=prune /repo/out/full/ ./
COPY tsconfig.base.json ./
RUN pnpm --filter "@flydesk/worker..." run build
# auto-install-peers=false keeps optional peers such as the Prisma CLI out of the runtime image.
RUN pnpm --filter @flydesk/worker deploy --prod --legacy --config.auto-install-peers=false /out/worker

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    WORKER_HEALTH_PORT=4100
WORKDIR /app
COPY --from=build --chown=node:node /out/worker/package.json ./package.json
COPY --from=build --chown=node:node /out/worker/node_modules ./node_modules
COPY --from=build --chown=node:node /out/worker/dist ./dist
# The base image's own npm, corepack and yarn aren't used at runtime and carry their own CVEs (e.g. cross-spawn).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.WORKER_HEALTH_PORT||4100)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
