# Multi-stage standalone build for Coolify (Build Pack: Dockerfile).
#
# Why a Dockerfile: Nixpacks writes every build-time variable into the Dockerfile it generates,
# as ARG and ENV, so all 15 of this app's Coolify variables ended up in the shipped image's
# `docker history` and `Config.Env`, secrets included. Turning off "Inject Build Args to
# Dockerfile" does not help, because that setting only governs a user-supplied Dockerfile.
#
# THE ARG RULE. Coolify passes every build-time variable as `--build-arg KEY`, whatever the
# injection setting, but only an ARG declared here receives a value. So exactly three ARGs are
# allowed, and no more may be added:
#   - DATABASE_URL, because the build migrates (`bun run build` runs `prisma migrate deploy`);
#   - NEXT_PUBLIC_APP_URL, which Next inlines into the client bundle at build time and which
#     ships in JavaScript served to every browser, so it is public by definition;
#   - COOLIFY_BUILD_SECRETS_HASH, Coolify's hash of all build-time variables keyed with its
#     APP_KEY, so not a secret. It sits immediately before the build RUN so that changing any
#     Coolify variable and redeploying re-runs the migrations instead of reusing the layer.
# Everything else `next build` needs is a hardcoded placeholder ENV below: Coolify cannot
# substitute into those. scripts/dockerfile.test.ts enforces all of this.
#
# The runtime stage is built FROM base, never FROM build, so no build-stage layer (and no
# DATABASE_URL) ships. Coolify runs its own health check inside the container
# (`curl ... || wget ... || exit 1`), so the runtime stage installs both and declares no
# HEALTHCHECK of its own.
#
# Base is Debian slim, not Alpine: nothing moves from glibc to musl as part of a deploy change.

FROM node:24-bookworm-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# Dependencies: only the files that decide them, so this layer survives every source change.
# Dev dependencies are required (prisma.config.ts imports dotenv, and the build shells out to
# the Prisma CLI), so this must not be a production-only install.
#
# Built FROM base, which is real Node, with only the bun binary copied in. Running the whole
# stage on oven/bun would build on a different JavaScript engine than the one that serves
# production: `node` in that image is a symlink to bun, so `next build` and `prisma generate`
# ran under Bun's Node compatibility layer while the shipped server runs on Node 24. A Turbopack
# or Prisma path that behaves differently between the two would surface only after Coolify had
# swapped containers, and the liveness-only health check would not catch it.
#
# The bun tag is pinned, unlike the Node base: a new Bun minor can change install behaviour and
# break `--frozen-lockfile` on an unchanged commit. The Node base stays on the 24 line so
# security patches arrive without a repo change, with the major pinned.
FROM oven/bun:1.4.5-slim AS bun-bin

FROM base AS deps
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
COPY prisma/schema.prisma ./prisma/schema.prisma
# --ignore-scripts skips this repo's own `postinstall: prisma generate`, which would otherwise run
# here without prisma.config.ts (this stage carries only the schema). The build stage regenerates
# the client with the config anyway, as the first step of `bun run build`.
# PRISMA_SKIP_POSTINSTALL_GENERATE would NOT have covered this: it suppresses @prisma/client's own
# postinstall, not the root script bun runs, which is why generate ran here despite it.
RUN bun install --frozen-lockfile --ignore-scripts

# Build: generates the Prisma client, migrates, checks nothing else, then runs next build.
FROM deps AS build
ARG DATABASE_URL
ARG NEXT_PUBLIC_APP_URL
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
# Throwaway values so env.ts validation and lib/auth.ts module-level code survive `next build`,
# which loads every route. These are hardcoded ENV, never ARG, so Coolify can never fill them
# with the real secrets, and the runtime stage does not inherit them.
ENV BETTER_AUTH_SECRET=build-time-placeholder-not-a-real-secret-0000 \
    BETTER_AUTH_URL=http://localhost:3000 \
    GOOGLE_CLIENT_ID=build-time-placeholder \
    GOOGLE_CLIENT_SECRET=build-time-placeholder
COPY . .
ARG COOLIFY_BUILD_SECRETS_HASH
RUN bun run build

# Runtime: curl and wget for the Coolify health check, openssl and ca-certificates from base
# for outbound TLS.
FROM base AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl wget \
  && rm -rf /var/lib/apt/lists/*
RUN groupadd -g 1001 nodejs \
  && useradd -u 1001 -g nodejs -M nextjs
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=build --chown=nextjs:nodejs /app/public ./public
RUN mkdir -p .next/cache && chown nextjs:nodejs .next/cache
USER nextjs
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
