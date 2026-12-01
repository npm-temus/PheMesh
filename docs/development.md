# Development and documentation

## Run the application

Use Node.js `>=22.13.0 <23` (unflagged `node:sqlite`) and preferably the exact
version pinned in `.nvmrc` (`22.23.2`) so numeric validation matches CI and
Docker.

```bash
nvm install
nvm use
npm ci
cp .env.example .env.local
npm run dev
```

Optionally configure `PHEWEB_DATA_DIR` in `.env.local` as described in
[data and configuration](data-and-configuration.md). All 19 public study pages,
cross-biobank search (`/search`), and variant comparison (`/variants/compare`)
work out of the box without a local data mount.

The development server is at [http://localhost:3000](http://localhost:3000).
Application and documentation servers use different ports.

## Application verification

```bash
npm run test:inventory
npm test
npm run lint
npm run typecheck
npm run build
npm run test:smoke
```

CI runs these checks for pull requests and pushes to `main`.
`npm test` contains the hermetic UI and Node projects and needs no mounted
research release. `test:smoke` runs the compiled standalone server with
synthetic BGZF/Tabix/SQLite fixtures and fixed upstream responses. It verifies
ready content across absent, invalid, and valid local releases plus all 20
dataset routes.

If modifying the optional Rust ingestion crate (`tools/phemesh-ingest/`), also
run the locked Rust checks that CI enforces:

```bash
cd tools/phemesh-ingest
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```

Run the independent local-release checks only with a local tree mounted:

```bash
npm run verify:local-release  # generic 5/6-layer local release verifier
npm run verify:pages          # shared feature controller rendering check
npm run test:data             # cohort-specific checks in test/real-data/ (multi-stratum fixture)
```

`verify:pages` exercises shared feature rendering. It does not replace the
production HTTP gate or browser interaction tests. A streamed not-found or
unavailable page can return HTTP 200, so a status-only check is insufficient.

For performance work, `benchmark:pheweb` requires the mounted tree.
`benchmark:pheweb2-filters` uses a temporary synthetic release. Their
measurements exclude HTTP and browser rendering.

## Framework guidance

Read the relevant installed Next.js guide under
`node_modules/next/dist/docs/` before changing framework code. This repository
uses Next.js 16.4 conventions, including `src/proxy.ts` and standalone output.
The installed guides are the version-matched reference for deployment,
environment variables, and output tracing.

## Documentation checks

The documentation uses MkDocs Material and a locked `uv` dependency group
(`pyproject.toml` + `uv.lock`). Python 3.12 or newer is required.

```bash
uv sync --frozen --group docs
uv run --frozen --group docs mkdocs serve
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Before committing:

```bash
uv run --frozen --group docs mkdocs build --strict
```

Run `uv lock --check` to verify that dependency declarations still match the
committed lockfile. CI checks this before installing the frozen environment.

Strict builds validate navigation, local document links, and anchors. They do
not exercise deployment commands or verify every external URL.
The separate `.github/workflows/docs.yml` performs the same strict build for
documentation changes on pull requests and pushes to `main`, and supports manual
runs. It uploads `phemesh-docs` for 14 days. It has read-only repository
permissions and does not deploy the application or publish a website.

Generated `site/` and the Python `.venv/` are ignored by Git and excluded
from Docker's build context. The documentation needs no research data.

## Update the manual

Add pages to `mkdocs.yml`, keep links relative to their document, and run the
strict build. Mermaid fences render architecture and release diagrams; code
blocks have copy controls. Both light and dark themes are available.

When updating dependencies:

```bash
uv lock --upgrade
uv sync --frozen --group docs
uv run --frozen --group docs mkdocs build --strict
```

Commit `pyproject.toml` and `uv.lock` together when dependency declarations
change.

## Host the documentation

Build `site/` and serve that directory through an approved static host.
Preserve its directory layout and use HTTP(S), since search and assets need a
web origin. A local preview of the build is:

```bash
python3 -m http.server 8000 --directory site
```

MkDocs also supports a separate `gh-pages` publishing branch via
`uv run --frozen --group docs mkdocs gh-deploy`. Set up the intended GitHub
Pages visibility and source branch before using that publishing command.
Publishing documentation does not deploy Next.js or provide access to mounted
results. See the [MkDocs publishing guide](https://www.mkdocs.org/user-guide/deploying-your-docs/)
for hosting options.
