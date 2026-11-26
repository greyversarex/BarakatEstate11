# syntax=docker/dockerfile:1

# ---- Builder: install deps and build api + both web apps ----
FROM node:24-slim AS builder
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @workspace/api-server run build \
 && PORT=3000 BASE_PATH=/ pnpm --filter @workspace/barakat run build \
 && PORT=3001 pnpm --filter @workspace/barakat-admin run build

# ---- API runtime: lightweight Node image with the bundled server ----
FROM node:24-slim AS api
WORKDIR /app
ENV NODE_ENV=production
# The server bundle (dist/index.mjs) is otherwise self-contained, but `sharp`
# is a native module and is intentionally left out of the esbuild bundle, so it
# must be installed here. Its prebuilt binary bundles libvips with HEIF support,
# which is what lets the API decode iPhone HEIC/HEIF uploads — no extra system
# packages needed. Object storage uses the local filesystem (UPLOAD_DIR,
# default ./data/uploads), backed by a persistent volume in docker-compose.yml.
RUN npm install --omit=dev --no-package-lock --no-save sharp@0.35.3
COPY --from=builder /app/artifacts/api-server/dist ./dist
# index.html сайта — шаблон для SEO-страниц (/api/seo/page)
COPY --from=builder /app/artifacts/barakat/dist/public/index.html ./web/index.html
EXPOSE 8080
CMD ["node", "--enable-source-maps", "./dist/index.mjs"]

# ---- Web runtime: Caddy serves static sites + reverse-proxies /api ----
FROM caddy:2-alpine AS web
COPY --from=builder /app/artifacts/barakat/dist/public /srv/barakat
COPY --from=builder /app/artifacts/barakat-admin/dist /srv/barakat-admin
