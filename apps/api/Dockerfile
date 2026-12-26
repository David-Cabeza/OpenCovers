FROM node:22-slim AS widget

RUN corepack enable
WORKDIR /app

COPY .pnpmfile.cjs pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/widget/package.json apps/widget/package.json

RUN pnpm install --filter @opencovers/widget --frozen-lockfile

COPY apps/widget apps/widget

RUN pnpm --filter @opencovers/widget build

FROM node:22-slim

# The API is FSL-1.1-ALv2 and the widget it serves is Apache-2.0.
LABEL org.opencontainers.image.licenses="FSL-1.1-ALv2 AND Apache-2.0"

# Corepack keeps the pnpm it downloads under COREPACK_HOME. Put it where every user can read it, and fetch pnpm now,
# so the container needs no network and no writable home at run time.
ENV COREPACK_HOME=/usr/local/share/corepack
RUN corepack enable
WORKDIR /app

COPY .pnpmfile.cjs pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json

RUN pnpm install --filter @opencovers/api --prod --frozen-lockfile \
 && chmod -R a+rX /usr/local/share/corepack /app

COPY apps/api apps/api
COPY apps/widget/LICENSE apps/widget/LICENSE
# The API writes the widget page and serves its assets under /w/ (ADR-0017 section 1).
COPY --from=widget /app/apps/widget/dist apps/widget/dist

# An unprivileged user with a fixed id, no login shell and no home to write to. The app files stay owned by root and
# readable by all: the process needs to read them and never to write them. Its only writable path is /tmp (tsx's
# cache), which compose mounts as tmpfs.
RUN groupadd --system --gid 10001 opencovers \
 && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin opencovers \
 && chmod -R a+rX /app/apps
WORKDIR /app/apps/api
# Before every `pnpm run`, pnpm installs again when a package.json is newer than the install. A layer from Docker's
# cache is older than a fresh checkout, the install cannot write to the read-only image, and the API never starts.
ENV NODE_ENV=production HOME=/tmp pnpm_config_verify_deps_before_run=false
USER 10001:10001
EXPOSE 3000

# `exec` makes the API process 1, so the signal `docker stop` sends reaches it (ADR-0057). Behind `sh` and `pnpm` it never did.
CMD ["sh", "-c", "pnpm db:migrate && exec node --env-file-if-exists=../../.env --import tsx src/index.ts"]
