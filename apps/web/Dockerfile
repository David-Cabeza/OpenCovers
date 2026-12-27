FROM node:22-slim AS build

RUN corepack enable
WORKDIR /app

COPY .pnpmfile.cjs pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/package.json

# The sums are for scripts/check-images.sh (see apps/api/Dockerfile).
RUN pnpm install --filter @opencovers/web --frozen-lockfile \
 && find node_modules apps/web/node_modules -type f -exec sha256sum {} + > /deps.sums

COPY apps/web apps/web

RUN sha256sum --check --quiet /deps.sums \
 && pnpm --filter @opencovers/web build \
 && find apps/web -name node_modules -prune -o -type f -exec sha256sum {} + > /web.sums

FROM caddy:2-alpine

# The staff app is FSL-1.1-ALv2. Caddy and one contribution that NOTICE names are Apache-2.0, whose text travels too.
LABEL org.opencontainers.image.licenses="FSL-1.1-ALv2 AND Apache-2.0"
COPY apps/widget/LICENSE /usr/share/licenses/opencovers/LICENSE-APACHE

COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY apps/web/LICENSE apps/web/NOTICE /usr/share/licenses/opencovers/
COPY --from=build /app/apps/web/dist /srv
COPY --from=build /web.sums /build-sums/web

EXPOSE 80 443
