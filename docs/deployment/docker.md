# Docker and standalone deployment

For the first container run, follow [Run with Docker](index.md#run-with-docker).
This page covers the image, cache permissions, and the standalone Node.js
server.

## Build and run locally

The [Docker steps](index.md#run-with-docker) use the supplied `Dockerfile`.
It builds Next.js standalone output and starts `node server.js` as the
non-root `node` user on port 3000.

All build stages use the same pinned Node image digest. Data and environment
files are excluded from the build. Supply them when starting the container.

For zero-data public evaluation without building a custom mount, run
`docker compose -f docker-compose.demo.yml up --build`.

Check a running container with:

```bash
docker inspect --format '{{json .State.Health}}' phemesh
docker logs phemesh
```

## Cache permissions

The image gives the `node` user write access to `/app/.next/cache`. Each
container starts with its own plot cache.

To keep the cache between container replacements, mount a separate private
writable directory and set `PHEWEB_SCAN_CACHE_DIR` to it. Give the container
user read/write access. Keep it outside public assets and the read-only data
release.

The disk cache is limited to 2 GiB plus a bounded temporary file. Allow space
for the image and other runtime files as well. A read-only container root
requires separate writable mounts.

## Run standalone without Docker

Use the Node version in `.nvmrc`:

```bash
nvm use
npm ci
npm run build
cp -R .next/static .next/standalone/.next/
PHEWEB_DATA_DIR=/absolute/path/to/pheweb-release \
HOSTNAME=127.0.0.1 PORT=3000 \
node .next/standalone/server.js
```

Supply the remaining environment settings through your process manager.
The standalone directory does not include your data or a populated
`.env.local`. Its cache directory must be private and writable.

Put the server behind an HTTPS reverse proxy (and an institutional SSO or VPN
gate if hosting restricted summary statistics). Preserve host/origin headers,
allow streamed responses without buffering, and honor `private, no-store` cache
headers. Use the [same health and page checks](index.md#verify-before-routing-researchers)
as the container deployment.
