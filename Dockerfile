# syntax=docker/dockerfile:1

# --- Stage 1: Build client (Vite) & server (TypeScript) ---
# Runs on the build host's platform: its output is plain JS, so multi-arch builds
# don't need to emulate this stage.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS builder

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

WORKDIR /app

# Install runtime utilities + tzdata (for accurate weekly cron timezone and runtime harness installers),
# and bubblewrap + socat, which the coach CLIs' sandboxes use (see "Agent sandbox in Docker" in DEPLOY.md)
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl tzdata bubblewrap socat && \
    rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data \
    HARNESS_DIR=/app/harnesses \
    CLAUDE_CONFIG_DIR=/home/node/.claude \
    PATH="/app/harnesses/bin:/home/node/.local/bin:/usr/local/bin:${PATH}"

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder --chown=node:node /app/dist ./dist
COPY --chown=node:node scripts ./scripts
COPY --chmod=755 docker/slopmiles-server /usr/local/bin/slopmiles-server

RUN mkdir -p /app/data /app/harnesses/bin /home/node/.gemini /home/node/.codex /home/node/.pi/agent /home/node/.claude && \
    chown -R node:node /app/data /app/harnesses /home/node/.gemini /home/node/.codex /home/node/.pi/agent /home/node/.claude

USER node

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/api/health || exit 1

CMD ["slopmiles-server"]
