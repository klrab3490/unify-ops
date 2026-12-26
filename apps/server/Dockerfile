# Dedicated Unify Ops server. Build from the repo root:
#   docker build -f apps/server/Dockerfile -t unify-ops-server .
FROM node:22-alpine AS build
WORKDIR /repo
RUN npm install -g pnpm@12.30.1
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/mcp-core/package.json packages/mcp-core/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --filter @unify-ops/server...
COPY packages/mcp-core packages/mcp-core
COPY apps/server apps/server
RUN pnpm --filter @unify-ops/server build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4100 UNIFY_DATA_DIR=/data
COPY --from=build /repo/apps/server/dist/server.mjs ./server.mjs
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4100
# UNIFY_API_TOKEN must be provided at runtime; the server refuses to start without it on 0.0.0.0.
CMD ["node", "server.mjs"]
