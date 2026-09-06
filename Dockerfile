# The Rewind worker — the long-running half of the fact-checker.
#
# This image runs `hatchet/worker.mjs` and nothing else. The Next app stays on
# Vercel; a Hatchet worker cannot live there, because it holds an open gRPC
# connection and waits for work rather than answering a request.
#
#   docker build -t rewind-worker .
#   docker run --env-file .env --restart unless-stopped rewind-worker
#
# `--restart` is not a nicety. The worker exits non-zero when it loses its
# connection to Hatchet — observed twice in one afternoon on an ordinary network
# blip, after the SDK gave up at 20 retries. Nothing inside the process can
# recover from that, and a stopped worker fails silently: the cron keeps firing
# server-side, runs queue with nobody to claim them, and quietly expire. Let the
# platform restart it.

FROM node:22-slim

# dumb-init makes the worker PID 1-safe: it forwards SIGTERM so `docker stop`
# and a Kubernetes eviction end the process promptly instead of waiting out the
# grace period. Losing an in-flight task costs nothing — Hatchet reassigns it.
RUN apt-get update \
  && apt-get install -y --no-install-recommends dumb-init \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
WORKDIR /app

# Dependencies first, so a code change does not re-install them.
#
# Note this pulls `next` and `react` too: they are runtime dependencies of the
# web app and share this package.json, though the worker's import graph reaches
# only @hatchet-dev/typescript-sdk, @geoprotocol/geo-sdk and viem. Splitting the
# worker into its own package would shed ~150MB; it is not worth a second
# manifest until the image size actually hurts.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# The vendored rating tables ship in the image: ratings.json, tiers.json and the
# 6.8MB gzipped authority list. `rateOutlet` reads them from disk on first use,
# so a worker without them starts fine and then rates nothing.
COPY . .

# Non-root, and it owns nothing it does not need to write. The worker only reads
# from disk — the Neo4j outbox is the one exception, and that lane is off unless
# NEO4J_PASSWORD is set.
RUN useradd --system --create-home --shell /usr/sbin/nologin rewind \
  && chown -R rewind:rewind /app
USER rewind

# No port, deliberately. Nothing calls this worker; it dials out to Hatchet and
# waits. A platform that insists on an HTTP health check needs a small server
# added here — the honest liveness signal today is "the process is still up",
# which a restart policy already acts on.

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "hatchet/worker.mjs"]
