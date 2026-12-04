FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS build

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates g++ make python3 \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable

WORKDIR /repo

COPY . .

RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@omnyo/relay..." --filter "@omnyo/app..." --filter "@omnyo/plugin-registry..." --filter "@omnyo/plugin-build..." --filter omnyo \
  && pnpm --filter @omnyo/relay rebuild better-sqlite3 \
  && pnpm --filter @omnyo/plugin-registry run generate \
  && pnpm --filter @omnyo/templates run generate:templates \
  && pnpm --filter @omnyo/templates run generate:plugin-scaffold \
  && pnpm --filter @omnyo/plugin-build run generate \
  && pnpm --filter "@omnyo/app^..." run --if-present build \
  && OMNYO_WEB_SOURCE_REVISION=0000000000000000000000000000000000000000 pnpm --filter @omnyo/app exec vite build --logLevel warn \
  && node /repo/scripts/prepare-web-sourcemaps.mjs /repo/apps/app/dist /tmp/omnyo-sourcemaps \
  && rm -rf /tmp/omnyo-sourcemaps \
  && node /repo/scripts/precompress-app-dist.mjs /repo/apps/app/dist \
  && pnpm --filter @omnyo/relay run build \
  && pnpm --filter @omnyo/relay deploy --legacy --prod --ignore-scripts /out \
  && mkdir -p /out/public-assets/assets \
  && cp -a /repo/apps/app/dist/assets/. /out/public-assets/assets/ \
  && node /repo/scripts/write-public-asset-manifest.mjs --dist /repo/apps/app/dist --out /out/public-assets \
  && cd /out \
  && npm rebuild better-sqlite3

FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c

RUN apt-get update \
  && apt-get install -y --no-install-recommends util-linux wget \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production

ENV NODE_OPTIONS=--max-semi-space-size=8

WORKDIR /app

COPY --from=build /out /app

RUN mkdir -p /data && chown node:node /data

USER node

EXPOSE 8443 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=300s --retries=3 \
  CMD wget -q -O - "http://127.0.0.1:${HEALTH_PORT}/healthz" | grep -qx live

CMD ["sh", "-c", "exec flock -F -n /data/relay.lock node dist/main.js"]
