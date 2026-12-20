# Casa Prumo: the panel (Next.js) and its worker in one image (B-38a, docs/BACKEND.md §12).
# deploy/compose.yml runs it three ways: `next start` (app), `node scripts/worker.mts` (worker)
# and `node scripts/migrate.mts` (migrate, once before the others start).
#
# No secret is ever in the image: every password and key comes from the server's deploy/.env at
# start (.dockerignore lets no .env file in). The image runs as the unprivileged `node` user, and
# only .next (Next.js's own cache) is writable by it; the code itself is read-only.
#
# Build: `docker compose -f deploy/compose.yml build` (CI does this on every PR).

ARG NODE_IMAGE=node:24.19.0-bookworm-slim

# 1. Build: every dependency (TypeScript, Tailwind) and `next build`.
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && rm -rf .next/cache

# 2. Runtime dependencies only (no dev tools in the running image).
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# 3. What runs on the server.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json next.config.ts ./
COPY public ./public
COPY drizzle ./drizzle
COPY scripts ./scripts
# The worker and the scripts run the TypeScript in src/ directly (scripts/worker.mts).
COPY src ./src
COPY --from=build --chown=node:node /app/.next ./.next
USER node
EXPOSE 3000
# The app's own check (src/app/api/health/route.ts); the worker and migrate turn it off.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "node_modules/next/dist/bin/next", "start"]
