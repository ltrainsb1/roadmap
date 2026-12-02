# Build context is the repository root: docker build -f apps/api/Dockerfile .
FROM node:24-alpine AS build
RUN npm install --global pnpm@9.0.0
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/telemetry/package.json packages/telemetry/
RUN pnpm install --frozen-lockfile --filter @roadmap/api...
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/telemetry packages/telemetry
COPY apps/api apps/api
RUN pnpm --filter @roadmap/api build
# Production dependencies only. The bundles leave every package external except @roadmap/shared and
# @roadmap/telemetry, which are TypeScript source that esbuild compiles into them.
RUN pnpm --filter @roadmap/api deploy --prod /out

FROM node:24-alpine
ENV NODE_ENV=production
# Take Alpine's security fixes that came out after the base image was built (the image scan only fails on fixed CVEs).
RUN apk upgrade --no-cache
# The image only runs node: drop npm, npx and corepack, whose bundled packages carry their own CVEs.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /repo/apps/api/dist ./dist
USER node
EXPOSE 3000
# dist/tracing.js starts OpenTelemetry before the app loads; without OTEL_EXPORTER_OTLP_ENDPOINT it does nothing.
CMD ["node", "--import", "./dist/tracing.js", "dist/server.js"]
