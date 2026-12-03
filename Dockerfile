# ─── Stage 1: build ─────────────────────────────────────────────────────────
FROM oven/bun:1 AS builder

WORKDIR /app

# Install dependencies (leverage layer cache)
COPY package.json bun.lock ./
COPY project.inlang ./project.inlang
RUN bun install --frozen-lockfile

# Copy the rest of the source and build
COPY . .
RUN bun run build

# Prune dev dependencies so only production deps are kept
RUN bun install --frozen-lockfile --production --ignore-scripts

# ─── Stage 2: production image ───────────────────────────────────────────────
FROM node:26.12.1-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
# adapter-node refuses request bodies over 512 KB by default; analysis workers post Syft/Trivy
# results of several MB (docs/analysis-workers.md)
ENV BODY_SIZE_LIMIT=26214400

# GitDB clones and syncs its backing repository at runtime; openssh-client
# provides the ssh binary git needs for git@ remotes.
RUN apk add --no-cache git openssh-client && \
    mkdir -p /root/.ssh && \
    ssh-keyscan -t rsa,ecdsa,ed25519 github.com bitbucket.org gitlab.com >> /root/.ssh/known_hosts

# SvelteKit adapter-node output lives in build/
COPY --from=builder /app/build ./build
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
# email templates are read from disk at runtime (src/lib/server/infra/notifications/template.ts)
COPY --from=builder /app/src/notifications ./src/notifications
# standalone monitoring worker (`node src/worker/monitoring-worker.ts`): plain Node, no build step
# and no dependency, so the same image runs as a worker with another start command
COPY --from=builder /app/src/worker ./src/worker
COPY --from=builder /app/src/lib/monitoring ./src/lib/monitoring

# Persistent data directory (SQLite DB + gitdb clone)
# VOLUME ["/app/data"]

EXPOSE 3000

CMD ["node", "build"]
