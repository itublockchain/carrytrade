# Image of the web interface: built with Vite, served as static files.
# The build context is the repository root, because the interface uses the workspace
# packages:   docker build -f web/Dockerfile .
FROM node:26-slim AS build

RUN npm install -g pnpm@12.26.0
WORKDIR /app

# Manifests first, so the dependency layer is reused until one of them changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/abi/package.json packages/abi/
COPY packages/math/package.json packages/math/
COPY server/package.json server/
COPY web/package.json web/
# A dependency of the wallet connector ships an install script that nobody approved.
# It is not needed for the build, so the install goes on without running it.
RUN pnpm install --frozen-lockfile --config.strict-dep-builds=false

COPY packages/abi packages/abi
COPY packages/math packages/math
COPY web web
RUN pnpm --filter @carrywall/web build

FROM nginx:1.29-alpine
COPY --from=build /app/web/dist /usr/share/nginx/html
# Every path is the single page app, except files that exist.
RUN printf 'server {\n  listen 80;\n  root /usr/share/nginx/html;\n  location / {\n    try_files $uri $uri/ /index.html;\n  }\n  location /assets/ {\n    add_header Cache-Control "public, max-age=31536000, immutable";\n  }\n}\n' > /etc/nginx/conf.d/default.conf
EXPOSE 80
