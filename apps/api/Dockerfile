FROM node:22-slim AS widget

RUN corepack enable
WORKDIR /app

COPY .pnpmfile.cjs pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/widget/package.json apps/widget/package.json

RUN pnpm install --filter @opencovers/widget --frozen-lockfile

COPY apps/widget apps/widget

RUN pnpm --filter @opencovers/widget build

FROM node:22-slim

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
ENV NODE_ENV=production HOME=/tmp
USER 10001:10001
EXPOSE 3000

CMD ["sh", "-c", "pnpm db:migrate && pnpm start"]
