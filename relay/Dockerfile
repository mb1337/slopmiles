# syntax=docker/dockerfile:1
# SlopMiles Strava webhook relay: the only piece that is exposed to the internet.
FROM node:24-alpine

WORKDIR /app
COPY strava-relay.mjs ./

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1

CMD ["node", "strava-relay.mjs"]
