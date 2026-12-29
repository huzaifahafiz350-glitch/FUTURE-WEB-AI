# One file, four images:  docker build -f deployment/docker/Dockerfile --target api|worker|web|migrate .
# The full image has the openssl that Prisma's migration tool needs. The running services use the small one.
FROM node:22-bookworm AS source
WORKDIR /app
COPY . .
RUN npm ci --no-audit --no-fund && npx prisma generate

# Runs "prisma migrate deploy" and "admin:create", then stops.
FROM source AS migrate
USER node
CMD ["sh", "-c", "npx prisma migrate deploy && npm run db:seed"]

FROM source AS build
RUN npm run build -w @fwai/api && npm run build -w @fwai/whatsapp-worker && npm run build -w @fwai/web && npm prune --omit=dev --no-audit --no-fund

# HTTPS, the website and the way to the API, all on one address.
FROM caddy:2-alpine AS web
COPY deployment/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/package.json ./
USER node

FROM runtime AS api
COPY --from=build --chown=node:node /app/apps/api ./apps/api
WORKDIR /app/apps/api
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:4000/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/index.js"]

FROM runtime AS worker
COPY --from=build --chown=node:node /app/apps/whatsapp-worker ./apps/whatsapp-worker
WORKDIR /app/apps/whatsapp-worker
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:4100').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/index.js"]
