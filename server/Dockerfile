# Image of the server: price keeper, liquidator, indexer and API.
# The build context is the repository root, because the server uses the workspace
# packages:   docker build -f server/Dockerfile .
#
# Node runs the TypeScript sources as they are, there is no build step.
FROM node:26-slim

RUN npm install -g pnpm@12.26.0

WORKDIR /app

# Manifests first, so the dependency layer is reused until one of them changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/abi/package.json packages/abi/
COPY packages/math/package.json packages/math/
COPY server/package.json server/
RUN pnpm install --frozen-lockfile --prod --config.strict-dep-builds=false

COPY packages/abi packages/abi
COPY packages/math packages/math
COPY server server

# The SQLite file lives on a volume. Without one the indexer rebuilds it from the
# chain at every start, and the demo prices go back to their defaults.
RUN mkdir -p /data && chown node:node /data
VOLUME /data

ENV NODE_ENV=production \
    PORT=8787 \
    DB_PATH=/data/server.db

USER node
WORKDIR /app/server
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/index.ts"]
