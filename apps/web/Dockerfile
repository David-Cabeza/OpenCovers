FROM node:22-slim AS build

RUN corepack enable
WORKDIR /app

COPY .pnpmfile.cjs pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/package.json

RUN pnpm install --filter @opencovers/web --frozen-lockfile

COPY apps/web apps/web

RUN pnpm --filter @opencovers/web build

FROM caddy:2-alpine

COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY apps/web/LICENSE apps/web/NOTICE /usr/share/licenses/opencovers/
COPY --from=build /app/apps/web/dist /srv

EXPOSE 80 443
