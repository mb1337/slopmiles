# syntax=docker/dockerfile:1
# SlopMiles push relay: signs notifications from self-hosted servers for the iOS app and passes them to Apple.
FROM node:24-alpine

WORKDIR /app
COPY server.mjs ./

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8788

USER node
EXPOSE 8788

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8788/healthz >/dev/null || exit 1

CMD ["node", "server.mjs"]
