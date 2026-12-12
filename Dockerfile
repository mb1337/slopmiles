# syntax=docker/dockerfile:1

# --- Stage 1: Build client (Vite) & server (TypeScript) ---
FROM node:24-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY public ./public
COPY shared ./shared
COPY src ./src
COPY server ./server

RUN npm run build

# --- Stage 2: Production runtime ---
FROM node:24-bookworm-slim AS runtime

ARG INSTALL_AGY=true
ARG INSTALL_CODEX=true
ARG INSTALL_PI=true

WORKDIR /app

# Install runtime utilities + tzdata (for accurate weekly cron timezone)
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl tzdata && \
    rm -rf /var/lib/apt/lists/*

# Install Antigravity CLI (agy) inside the container for Google AI Pro models
RUN if [ "$INSTALL_AGY" = "true" ]; then \
      curl -fsSL https://antigravity.google/cli/install.sh | bash && \
      if [ -f /root/.local/bin/agy ]; then ln -sf /root/.local/bin/agy /usr/local/bin/agy; fi; \
    fi

# Install OpenAI Codex CLI (codex) inside the container
RUN if [ "$INSTALL_CODEX" = "true" ]; then \
      npm install -g @openai/codex && npm cache clean --force; \
    fi

# Install Pi Agent (pi) inside the container
RUN if [ "$INSTALL_PI" = "true" ]; then \
      npm install -g --ignore-scripts @earendil-works/pi-coding-agent && npm cache clean --force; \
    fi

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data \
    AGY_CLI_PATH=/usr/local/bin/agy \
    CODEX_CLI_PATH=/usr/local/bin/codex \
    PI_CLI_PATH=/usr/local/bin/pi \
    PATH="/root/.local/bin:/usr/local/bin:${PATH}"

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY scripts ./scripts

RUN mkdir -p /app/data /root/.gemini /root/.codex /root/.pi/agent

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/api/health || exit 1

CMD ["node", "dist/server/index.js"]
