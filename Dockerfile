# Pinned by digest, not by the floating `22-bookworm-slim` tag, and the SAME
# digest in all three stages. Read-time validators recompute Math.log10 and an
# inverse regularized beta and compare them to ETL-computed values with EXACT
# equality, so the tag silently moving V8 under a running release is a way for
# every plot page to go down without a commit. This is the multi-arch index
# digest, so arm64 builds still resolve. It carries Node 22.23.2, which is what
# .nvmrc pins and what CI reads.
# Refresh with: docker buildx imagetools inspect node:22-bookworm-slim
FROM node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS deps

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS builder

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The digest comment above asserts the pinned image carries the Node version
# .nvmrc pins; nothing used to check it, so a refreshed digest could quietly
# ship a different V8 than CI validated against and break the exact-equality
# float comparisons in the read-time validators. Assert it here, where .nvmrc
# is first in the build context, so the mismatch fails the build instead.
RUN test "v$(cat .nvmrc)" = "$(node --version)" \
  || { echo "Image Node $(node --version) does not match .nvmrc v$(cat .nvmrc); refresh the pinned digest." >&2; exit 1; }
RUN npm run build

FROM node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS runner

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
# The PheWeb tree is MOUNTED, not baked into the image: it is 3.5 GB and
# next.config.ts excludes it from output tracing. Mount it at /data and this
# points the reader at it.
ENV PHEWEB_DATA_DIR=/data

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/scripts/create-release-manifest.mjs ./scripts/create-release-manifest.mjs
RUN mkdir -p .next/cache \
  && chown -R node:node .next/cache

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
