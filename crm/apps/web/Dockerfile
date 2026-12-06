# syntax=docker/dockerfile:1.7
# FlyDesk web image (Next.js App Router, `output: 'standalone'`). Build from the repo root:
#   docker build -f apps/web/Dockerfile -t flydesk-web .
# Expects the standalone build at apps/web/.next/standalone with apps/web/server.js inside it
# (Next traces from the monorepo root). Static assets and public/ are copied next to it.
# Runtime env: API_INTERNAL_URL (server-side fetches, e.g. http://api:4000), PORTAL_HOST.
# Nothing NEXT_PUBLIC_* is baked in: the browser calls same-origin /api/*, which Caddy routes to the api.

ARG NODE_IMAGE=node:22-alpine
ARG TURBO_VERSION=2.11.4

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    CI=true
WORKDIR /repo
COPY package.json ./
RUN corepack enable && corepack install

FROM base AS prune
ARG TURBO_VERSION
RUN npm install -g "turbo@${TURBO_VERSION}"
COPY . .
RUN turbo prune @flydesk/web --docker

FROM base AS build
COPY --from=prune /repo/out/pnpm-lock.yaml /repo/out/pnpm-workspace.yaml ./
RUN pnpm fetch
COPY --from=prune /repo/out/json/ ./
RUN pnpm install --frozen-lockfile --offline
COPY --from=prune /repo/out/full/ ./
COPY tsconfig.base.json ./
# brand/ holds the logos the web app may import or copy at build time.
COPY brand ./brand
# next.config.ts bakes the /api rewrite target at build time (dev convenience; Caddy handles /api
# in production before it reaches Next). Point it at the compose service name.
ARG API_INTERNAL_URL=http://api:4000
ENV NODE_ENV=production \
    API_INTERNAL_URL=${API_INTERNAL_URL}
RUN pnpm --filter "@flydesk/web..." run build \
 && mkdir -p apps/web/public \
 && test -f apps/web/.next/standalone/apps/web/server.js

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
# The base image's own npm, corepack and yarn aren't used at runtime and carry their own CVEs (e.g. cross-spawn).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
EXPOSE 3000
# Any non-5xx answer (the root may redirect to /login) means the server is up.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/',{redirect:'manual'}).then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
