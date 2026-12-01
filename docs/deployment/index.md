# Deployment guide

Run PheMesh as a standalone Docker container (with or without a mounted local
PheWeb release) or directly with Node.js behind an HTTPS reverse proxy.

| Task | Start here |
| --- | --- |
| Run PheMesh with Docker | [Run with Docker](#run-with-docker) below |
| Deploy on AWS ECS Fargate + EFS | [AWS ECS Fargate + EFS](aws-fargate.md) |
| Container caching, standalone Node, and reverse proxy setup | [Docker & standalone reference](docker.md) |
| Zero-data demo of the 19 public GWAS releases | [Public Demo & Reviewer Guide](../reviewer-demo.md) |
| Fix a failed deployment or restore a previous release | [Operations](operations.md) |

## Run with Docker

You need Docker with Buildx and (optionally) a generated PheWeb data tree.
Docker supplies Node.js; you do not need to install Node or Python for these
steps.

**A valid local data tree is required by the default container `/api/health`
check** (unless `PHEMESH_ALLOW_ZERO_LOCAL_DATA=true` is configured for public-only
hosting). For zero-data evaluation of the 19 public GWAS releases without a
local mount, use `docker compose -f docker-compose.demo.yml up --build` (see the
[Public Demo & Reviewer Guide](../reviewer-demo.md)).

### 1. Locate the data

Run the Docker steps from the repository root in the same terminal. Replace
the path below with your data directory:

```bash
PHEWEB_RELEASE=/absolute/path/to/pheweb-release
ls -d "$PHEWEB_RELEASE/pheno-list.json" "$PHEWEB_RELEASE/release"
```

You should see both paths (legacy upstream `generated-by-pheweb/` directories
are also detected automatically if `release/` is absent). Point
`PHEWEB_DATA_DIR` at the parent directory containing `pheno-list.json` and
`release/`, not at `release/` itself. See the
[full file layout](../data-and-configuration.md#mount-a-generated-pheweb-tree)
if either path is missing.

### 2. Create the environment file

For a new checkout:

```bash
cp .env.example .env.local
```

If `.env.local` already exists, edit it instead of replacing it. Use plain
`KEY=value` entries; Docker's `--env-file` does not expand shell variables.

### 3. Build and start

```bash
docker buildx build --platform linux/amd64 --load -t phemesh:local .

docker run --detach --rm \
  --name phemesh \
  --publish 127.0.0.1:3000:3000 \
  --env-file .env.local \
  --env PHEWEB_DATA_DIR=/data \
  --mount "type=bind,source=$PHEWEB_RELEASE,target=/data,readonly" \
  phemesh:local
```

The data is mounted read-only. The image keeps its writable plot cache at
`/app/.next/cache/pheweb-scans`.

### 4. Check the result

Give the container a moment to start, then run:

```bash
curl --fail-with-body http://127.0.0.1:3000/api/health
```

Expected response, with HTTP 200:

```json
{"ok": true, "ready": true}
```

If the response is 503, check the mount path, file permissions, and missing
series/index files. Read the error with `docker logs phemesh`.

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) for your local dataset,
or [UKB TOPMed](http://127.0.0.1:3000/datasets/ukb-topmed) to check public
browsing.

Stop the container with `docker stop phemesh`.
The [Docker reference](docker.md) covers cache permissions, reverse proxy
settings, and running standalone without Docker.

## Verify before routing researchers

Run this against your HTTPS domain:

```bash
curl --fail-with-body "https://<your-domain>/api/health"
```

Expect HTTP 200 and `{"ok":true,"ready":true}` (when a local release is
mounted). Then check the application:

| Check | Expected result |
| --- | --- |
| Open the home page (`/`) | All datasets search + filterable directory (20 datasets with mounted local release at `/local`, or 19 public GWAS releases if unmounted) |
| Open a public study | Results load; links keep the same `/datasets/<id>` prefix |
| Open `/search?q=TCF7L2` and `/variants/compare?q=rs7903146` | Streaming results populate across datasets |
| Open a known variant, gene, and region | Dataset, assembly, and group match your release |
| Download an enabled export | File matches the selected view and snapshot |

The health check reads the catalog and checks the first series and index. It
does not validate every file. Check the page content too: a streamed error
page can return HTTP 200.

Save the image digest and data directory path, and keep the previous image and
data directory for [rollback](operations.md#roll-back).
