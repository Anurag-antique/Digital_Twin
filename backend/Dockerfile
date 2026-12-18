# Stage 1: Type-check backend TypeScript sources
FROM node:22-bookworm-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --workspace=@hsc-twin/backend --include-workspace-root

COPY backend/tsconfig.json ./backend/tsconfig.json
COPY backend/src ./backend/src
COPY shared ./shared

RUN npm run build --workspace=@hsc-twin/backend

# Stage 2: Install production-only dependencies with native SQLite build support
FROM node:22-bookworm-slim AS prod-deps

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --omit=dev --workspace=@hsc-twin/backend --include-workspace-root \
  && npm cache clean --force

# Stage 3: Minimal non-root runtime image
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY backend/package.json ./backend/package.json
COPY backend/tsconfig.json ./backend/tsconfig.json
COPY backend/src ./backend/src
COPY shared ./shared

RUN mkdir -p /app/backend/data && chown -R node:node /app

USER node
WORKDIR /app/backend

EXPOSE 3000

CMD ["node", "../node_modules/tsx/dist/cli.mjs", "src/server.ts"]
