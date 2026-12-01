# Contributing to PheMesh

Thank you for your interest in contributing to this open-source genomics research browser.

## Development setup

Use the exact Node.js version pinned in `.nvmrc` (`22.23.2`) so built-in SQLite (`node:sqlite`) and floating-point validation match CI:

```bash
nvm install
nvm use
npm ci
cp .env.example .env.local
npm run dev
```

No local PheWeb dataset or external credentials are required to develop against the 19 live public biobank sources or to run the hermetic test suite.

## Before opening a pull request

Run the full local verification suite from the repository root:

```bash
npm run test:inventory
npm test
npm run lint
npm run typecheck
npm run build
npm run test:smoke
```

If your changes modify `tools/phemesh-ingest/`, also run the Rust unit tests and strict Clippy lint checks (requires Rust `>= 1.88` and a C compiler for bundled SQLite):

```bash
cd tools/phemesh-ingest
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```

If your changes modify `docs/`, `mkdocs.yml`, `pyproject.toml`, or `README.md`, also validate the documentation site with Python 3.12+ and [uv](https://docs.astral.sh/uv/getting-started/installation/):

```bash
uv lock --check
uv sync --frozen --group docs
uv run --frozen --group docs mkdocs build --strict
```

## Architecture & scientific conventions

- Read the version-matched guides in `node_modules/next/dist/docs/` before modifying Next.js 16 routing, proxy, or server/client boundaries.
- Never import ETL code from `scripts/` inside `src/`, and keep `src/lib/` independent of `src/features/` and `src/app/` (enforced by ESLint).
- Preserve source provenance, genome-build separation (`GRCh37` vs `GRCh38`), and exact-statistic reporting across all plots, tables, and exports.
- Never commit cohort data files, credentials, or `.env*.local` files.

## Licensing & community standards

By contributing to this repository, you agree to abide by the [Code of Conduct](CODE_OF_CONDUCT.md) and license your contributions under the [MIT License](LICENSE). Third-party notices are maintained in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
