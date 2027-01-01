# syntax=docker/dockerfile:1
# SlopMiles Strava sign-in service: adds the Strava app's client secret to the iOS app's token requests.
FROM node:24-alpine

WORKDIR /app
COPY server.mjs ./

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1

CMD ["node", "server.mjs"]
