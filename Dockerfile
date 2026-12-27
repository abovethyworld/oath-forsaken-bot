# Oath Forsaken bot image. State (data/) is mounted at runtime, secrets come from --env-file.

# Install deps on the build machine's native arch. Every dependency is pure JS (no native
# addons), so the same node_modules works on amd64 and arm64, and nothing runs under QEMU
# (Node segfaults under emulation in CI).
FROM --platform=$BUILDPLATFORM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && mkdir data

# Runtime image for the target arch. No RUN steps here, so cross-arch builds need no emulation.
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps --chown=node:node /app/data ./data
COPY package.json config.json ./
COPY src ./src
# Only the named asset folders survive .dockerignore: party-board
# (skill icons + font atlas for the team finder party board) and the
# two panel header pictures (modnotes, modmail). Pure-JS renderer,
# no native deps.
COPY assets ./assets

USER node

# Health check: the bot writes a heartbeat file every 60s after login.
# If the gateway drops or the event loop stalls, the file goes stale.
HEALTHCHECK --interval=90s --timeout=10s --start-period=120s --retries=3 \
  CMD node -e "const fs=require('fs');const s=fs.statSync('/tmp/bot-heartbeat',{throwIfNoEntry:false});if(!s||Date.now()-s.mtimeMs>180000){process.exit(1)}"

CMD ["node", "src/index.js"]
