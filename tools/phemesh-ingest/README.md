# `phemesh-ingest` — Streaming Rust GWAS-SSF Local Release Builder

Builds a canonical, immutable PheMesh local release (`./data/`) directly from any NHGRI-EBI GWAS Catalog PubMed ID serving harmonised GWAS-SSF v1.0 archives (`*.h.tsv.gz` + `*-meta.yaml`).

## Prerequisites

- **Rust toolchain `>= 1.88`** (edition 2024; `cargo`, `rustc`, and `clippy`).
- **System `curl >= 7.71`** (for `--retry-all-errors` resumable HTTP/FTP downloads).
- **C compiler (`cc` / `clang` / `gcc`)** to build bundled SQLite (`rusqlite`) and `libdeflate`.
- **Node.js `22.23.2`** (from the repository root) for `scripts/ingest-gwas-ssf.mjs`, manifest sealing, plot warming, and verification.

> **Sample-overlap governance:** `profiles/helios-sg10k.json` declares `"overlapGroups": ["helios-sg"]` (rather than `"declaredDisjointPublic": true`) so a locally ingested HELIOS SG10K release automatically blocks self-overlap against the live public `helios-sg` Cloud-Tabix source while remaining eligible alongside disjoint biobanks.

## One-Command Usage

Run the complete end-to-end pipeline (build Rust binary → ingest & index → seal SHA-256 `release-manifest.json` → parallel-warm Manhattan/QQ caches → 5/6-layer verification):

```bash
# HELIOS Singapore Metabolomics (SG10K, PMID 41469377, 153 metabolites)
npm run ingest:helios

# Preview the exact planned commands without modifying disk
npm run ingest:helios -- --dry-run

# Ingest any other EBI GWAS Catalog cohort via a custom profile or raw PMID
npm run ingest:gwas-ssf -- --profile tools/phemesh-ingest/profiles/<cohort>.json --out ./data
npm run ingest:gwas-ssf -- --pmid <PUBMED_ID> --out ./data

# Verify an existing release (optionally including Layer 6 live Next.js routes)
npm run verify:local-release -- \
  --profile tools/phemesh-ingest/profiles/helios-sg10k.json \
  --http-base http://127.0.0.1:3000

# Parallel plot-cache warming (default concurrency=1 remains unchanged)
npm run prepare:plots -- --qq --concurrency 8
```

## Pipeline Architecture

```text
scripts/ingest-gwas-ssf.mjs   (unified end-to-end orchestrator)
 ├─ 1. cargo build --release  (tools/phemesh-ingest)
 ├─ 2. phemesh-ingest         (Rust streaming ingest -> ./data/release + root metadata)
 │    ├─ Stage 1: EBI REST v2 catalog + GENCODE v37 GRCh38 BED + HGNC alias SQLite
 │    ├─ Stage 2–3: Pipelined resumable curl download + MD5 verify
 │    │             -> per-chromosome streaming BGZF + Tabix (.tbi) + QQ + 200 kb peaks
 │    │             (~100 MB RAM/worker; raw .h.tsv.gz deleted immediately after processing)
 │    └─ Stage 4: 25-chromosome parallel k-way BGZF merge -> matrix.tsv.gz + .tbi,
 │                cpras-rsids.sqlite3, best-phenos-by-gene.sqlite3, catalog JSONs
 ├─ 3. scripts/create-release-manifest.mjs  (immutable SHA-256 release-manifest.json)
 ├─ 4. scripts/prepare-plots.mjs --qq --concurrency 8  (Manhattan + QQ binary snapshots)
 └─ 5. scripts/verify-local-release.mjs     (manifest, EBI parity, matrix, SQLite, Coloc, HTTP)
```

## Module Layout

```text
tools/phemesh-ingest/
├─ Cargo.toml
├─ profiles/
│  └─ helios-sg10k.json      # Declarative cohort metadata, pathway rules & verifier checks
└─ src/
   ├─ main.rs                # Stage orchestration & bounded download -> process pipeline
   ├─ config.rs              # Profile schema, CLI parsing & declarative category classifier
   ├─ catalog.rs             # Live EBI GWAS Catalog v2 API & sidecar -meta.yaml parser
   ├─ genes.rs               # GENCODE v37 GRCh38 interval index & HGNC alias SQLite builder
   ├─ stats.rs               # Acklam normal quantile, λ_GC, O(N) quantile & 200 kb peak clustering
   ├─ trait_ingest.rs        # Resumable MD5-verified download & streaming per-chrom trait writer
   ├─ matrix.rs              # Chromosome-parallel k-way merge & BGZF/Tabix virtual-offset joiner
   └─ release_files.rs       # rsID & gene SQLite builders + dataset/ancestries/catalog JSON writers
```

## Testing

```bash
cd tools/phemesh-ingest
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```
