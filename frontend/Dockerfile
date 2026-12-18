# Stage 1: Build Vite React production bundle
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
COPY backend/package.json ./backend/package.json

RUN npm ci --workspace=@hsc-twin/frontend --include-workspace-root

COPY frontend/index.html ./frontend/index.html
COPY frontend/tsconfig.json ./frontend/tsconfig.json
COPY frontend/vite.config.ts ./frontend/vite.config.ts
COPY frontend/src ./frontend/src
COPY shared ./shared

# Enforce same-origin relative API and dynamic WebSocket URLs in production
ENV VITE_API_BASE_URL=""
ENV VITE_WS_BASE_URL=""

RUN npm run build --workspace=@hsc-twin/frontend

# Stage 2: Serve compiled static bundle with Nginx
FROM nginx:1.27-alpine AS runtime

RUN rm -f /etc/nginx/conf.d/default.conf

COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/frontend/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
