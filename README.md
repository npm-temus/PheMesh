# PheMesh

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release: v1.0.0](https://img.shields.io/badge/Release-v1.0.0-0072B2.svg)](https://github.com/npm-temus/PheMesh/releases/tag/v1.0.0)
[![CI](https://github.com/npm-temus/PheMesh/actions/workflows/ci.yml/badge.svg)](https://github.com/npm-temus/PheMesh/actions/workflows/ci.yml)
[![Docs](https://github.com/npm-temus/PheMesh/actions/workflows/docs.yml/badge.svg)](https://github.com/npm-temus/PheMesh/actions/workflows/docs.yml)

PheMesh is an open-source Next.js web application for exploring and comparing GWAS and PheWAS summary statistics across **19 public GWAS releases** and an optional **local GRCh38 PheWeb release** (20 datasets total). It queries public PheWeb, FinnGen, AWS S3, and NHGRI-EBI GWAS-SSF Cloud Tabix archives on demand and reads local Tabix/SQLite PheWeb trees in place with no separate database server (an optional Rust utility in `tools/phemesh-ingest` can also build local releases directly from EBI GWAS-SSF archives).

![PheMesh live 500 kb cross-build colocalization at TCF7L2 (rs7903146) between FinnGen R13 (GRCh38) and BioBank Japan (GRCh37)](docs/assets/demo-coloc-tcf7l2.png)

*Live 500 kb colocalization at `TCF7L2` (`rs7903146`) between FinnGen R13 (GRCh38) and BioBank Japan (GRCh37): automatic liftover (`1,409 / 1,410` SNPs lifted), 5-hypothesis posterior bar, mirrored EUR/EAS LD plot with GENCODE gene track and synchronized LocusCompare scatter (*r*<sub>Z</sub> = +0.66), Wallace prior sensitivity sweep, and joint 95% credible set narrowing to `rs7903146` (`PP_H4 = 0.996`).*

## What PheMesh does

- **Browse 20 GWAS datasets in one interface:** Interactive Manhattan plots, on-demand QQ plots (`?plot=qq`), variant PheWAS, gene and regional LD views, CLSA genotype-by-covariate interactions, within-study paired comparisons (`/compare`), and cross-study search (`/search`).
- **Compare variants across builds and ancestries (`/variants/compare`):** Aligns effect alleles across biobanks, lifts coordinates reciprocally between GRCh38 and GRCh37 (badged **Lifted**), checks same-ancestry palindromic strand flips (`STRAND_FLIP_SUSPECTED`), and keeps logistic log-odds and quantitative betas on separate forest axes.
- **Avoid silent pooling discrepancies:** Computes hierarchical heterogeneity (`Q_within`, `Q_between`, `I²`, Paule–Mandel `τ²`, and Shapley EAF-vs-β variance shares) only over scale-matched, zero-overlap Maximal Independent Subsets (MIS). Overlapping pairs — including undeclared `local` cohorts and validated `overlapGroups` in `dataset.json` — are blocked fail-closed in colocalization (`OVERLAP_FORBIDDEN`) unless explicitly overridden (`allowOverlap=true`), and quantitative cohorts failing upstream truncation checks are blocked fail-closed (`PVAL_TRUNCATED_SUMMARY_STATS`, default `blockOnPvalTruncation = "quant"`) while flagging display-filtered case-control REST portals unless overridden (`allowPvalTruncated=true`). Outbound portal fetches send an explicit identifying `User-Agent` header (`PheMesh/1.0 (+https://github.com/npm-temus/PheMesh)`).
- **Run live cross-build colocalization (`/api/variants/coloc`):** Implements Wakefield `coloc.abf` over configurable `100 / 250 / 500 kb` windows with empirical `sdY.est`, upstream clamped-`pval` Wald recovery (`|β/SE|`), 5-hypothesis posteriors (`H0–H4` & `PP_H4 / (PP_H3 + PP_H4)`), Wallace `p₁₂` sensitivity sweeps, configurable `minCsCoverage` credible-set coverage checks (`50–95%`, `80%` default), default HLA exclusion, SPA/multi-signal diagnostics (with focal-window narrowing), joint `P(SNP | H4)` credible-set narrowing, a synchronized dual-panel mirrored regional (`−log₁₀(p)` / `PIP` + GENCODE gene track + piecewise axis breaks) and LocusCompare (`Signed Z₁ vs Z₂`) workbench, two-panel publication SVG exports, and 5-state Zhong–Prentice cross-ancestry transferability.
- **Mount local GRCh38 cohorts with zero upload (`tools/phemesh-ingest`):** An optional streaming Rust CLI (`noodles-bgzf`/`libdeflate`/`rusqlite`, ~100 MB RAM per worker) builds read-only BGZF/Tabix + SQLite local releases directly from NHGRI-EBI GWAS-SSF archives (e.g., 153 Singapore HELIOS metabolites / 1.55 billion rows indexed in ~39 min; 13 ms median pure local 500 kb Tabix seek) with no database server and no upload of local summary statistics.
- **Export verifiable results:** CSV, TSV, JSON, PNG, and SVG downloads include dataset provenance, SHA-256 `SourceReceipt` hashes, and snapshot IDs (returning HTTP 409 if underlying local files change).

> **Scientific scope:** PheMesh works exclusively on pre-computed summary statistics. It does not run new GWAS, establish causation, or store individual-level participant data. Live regional screening uses single-causal Wakefield `coloc.abf` because public GWAS portals do not expose in-sample LD matrices (making online multi-signal fine-mapping prone to out-of-sample LD false positives); loci flagged for multiple signals should be followed up offline with `coloc.susie` or `SuSiE`.

## Quick start (zero local data)

Launch the demo container with Docker Compose:

```bash
git clone https://github.com/npm-temus/PheMesh.git
cd PheMesh
docker compose -f docker-compose.demo.yml up --build
```

Or run locally with Node `22.23.2` (pinned in `.nvmrc`):

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to browse all 19 public GWAS releases, search genes at `/search?q=TCF7L2`, or run live cross-biobank comparison and colocalization at `/variants/compare?q=rs7903146`.

## Supported datasets (20 total)

The dataset registry in [src/lib/datasets.ts](src/lib/datasets.ts) connects **1 optional local GRCh38 PheWeb 1 release** (configured via `dataset.json`) and **19 public GWAS releases** (**11 GRCh38**, **8 GRCh37**) across **6 continental ancestries** and **four transport adapters across five upstream schemas** (11 PheWeb 1 REST, 2 PheWeb 2 REST, 2 FinnGen REST, and 4 Cloud-Tabix `remote_tabix` archives: 3 Pan-UKBB AWS S3 + 1 NHGRI-EBI GWAS-SSF v1.0):

| Ancestry group | Public studies (live upstream APIs & Cloud Tabix) |
| --- | --- |
| **European (6)** | **UK Biobank TOPMed-imputed** (`ukb-topmed`, GRCh38, PheWeb 1), **UK Biobank HRC-imputed** (`ukb-saige`, GRCh37, PheWeb 1), **FinnGen R13** (`finngen-r13`, GRCh38, FinnGen), **Estonian Biobank** (`estbb`, GRCh38, PheWeb 1), **CARTaGENE Quebec** (`cartagene`, GRCh38, PheWeb 1), **EstBB-UKBB NMR Metabolomics** (`estbb-ukb-nmr`, GRCh38, PheWeb 1) |
| **East Asian (4)** | **Taiwan Precision Medicine Initiative** (`tpmi`, GRCh38, PheWeb 1), **BioBank Japan** (`bbj`, GRCh37, PheWeb 1), **China Kadoorie Biobank** (`ckb`, GRCh38, PheWeb 1, CC BY 4.0), **KoGES (National Biobank of Korea)** (`koges`, GRCh37, PheWeb 1) |
| **African (1)** | **Pan-UK Biobank African (AFR)** (`pan-ukbb-afr`, GRCh37, Cloud Tabix) |
| **South Asian (1)** | **Pan-UK Biobank South Asian (CSA)** (`pan-ukbb-csa`, GRCh37, Cloud Tabix) |
| **Admixed American (1)** | **Pan-UK Biobank Admixed American (AMR)** (`pan-ukbb-amr`, GRCh37, Cloud Tabix) |
| **Multi-ancestry (5)** | **FinnGen-MVP-UKBB Meta-Analysis** (`finngen-mvp-ukbb`, GRCh38, FinnGen), **Canadian Longitudinal Study on Aging** (`clsa`, GRCh38, PheWeb 2 + G×E interactions), **UKB Imaging Atlas (DXA & Cardiac MRI)** (`ukb-imaging`, GRCh38, PheWeb 2), **MGI BioVU Labs Meta** (`mgi-biovu`, GRCh37, PheWeb 1), **HELIOS Singapore Metabolomics (SG10K)** (`helios-sg`, GRCh38, EBI GWAS-SSF Cloud Tabix, CC0 1.0) |
| **Middle Eastern (1)** | **Qatar Genome Programme (45 Traits)** (`qgp`, GRCh37, PheWeb 1) |

See [docs/datasets.md](docs/datasets.md) for endpoints, capability flags, cache limits, citations, and upstream data-use terms.

## Statistical methods & codebase map

Reviewers and contributors inspecting the statistical implementations can jump directly to the core modules and their unit tests:

| Method / component | Implementation | Unit tests |
| --- | --- | --- |
| Allele alignment & palindromic strand checks | [allele-alignment.ts](src/lib/genomics/allele-alignment.ts) | [allele-alignment.test.ts](src/lib/genomics/allele-alignment.test.ts) |
| Reciprocal `GRCh38 ↔ GRCh37` liftover (UCSC chains) | [liftover.ts](src/lib/genomics/liftover.ts) | [test/liftover.test.ts](test/liftover.test.ts) & compare suites |
| Wakefield `coloc.abf`, `sdY.est`, clamped-`pval` recovery, Wallace sweep, CS/HLA gates | [coloc.ts](src/lib/genomics/coloc.ts), [coloc-eligibility.ts](src/lib/genomics/coloc-eligibility.ts) | [coloc.test.ts](src/lib/genomics/coloc.test.ts), [coloc-eligibility.test.ts](src/lib/genomics/coloc-eligibility.test.ts), [CRAN R `coloc` parity](scripts/verify-r-coloc-parity.mjs) ([R](scripts/verify-r-coloc-parity.R)) |
| Dual-panel mirrored regional (`−log₁₀p` / `PIP` + genes), LocusCompare (`Signed Z`) & SVG export | [mirror-plot-geometry.ts](src/features/global-coloc/mirror-plot-geometry.ts), [coloc-panel.tsx](src/features/global-coloc/coloc-panel.tsx), [coloc-export.ts](src/features/global-coloc/coloc-export.ts) | [coloc-panel.test.tsx](src/features/global-coloc/coloc-panel.test.tsx), [server.test.ts](src/features/global-coloc/server.test.ts) |
| Multi-ancestry joint `SNP.PP_H4` credible-set narrowing | [multi-ancestry-coloc.ts](src/lib/genomics/multi-ancestry-coloc.ts) | [multi-ancestry-coloc.test.ts](src/lib/genomics/multi-ancestry-coloc.test.ts) |
| Zero-overlap MIS heterogeneity (`Q`, `I²`, Paule–Mandel `τ²`, Shapley) | [heterogeneity.ts](src/lib/genomics/heterogeneity.ts) | [heterogeneity.test.ts](src/lib/genomics/heterogeneity.test.ts) |
| 5-state Zhong–Prentice cross-ancestry transferability | [transferability.ts](src/lib/genomics/transferability.ts) | [transferability.test.ts](src/lib/genomics/transferability.test.ts) |
| SHA-256 offline replay bundle & provenance receipts | [replay-bundle.ts](src/lib/pheweb/replay-bundle.ts), [provenance.ts](src/lib/pheweb/provenance.ts) | [replay-bundle.test.ts](src/lib/pheweb/replay-bundle.test.ts) |
| Cloud Tabix HTTP byte-range readers (AWS S3 & EBI GWAS-SSF) & PheWeb adapters | [remote-tabix-source.ts](src/lib/pheweb/remote-tabix-source.ts), [gwas-ssf-tabix-source.ts](src/lib/pheweb/gwas-ssf-tabix-source.ts), [public-source.ts](src/lib/pheweb/public-source.ts) | [remote-tabix-source.test.ts](src/lib/pheweb/remote-tabix-source.test.ts), [gwas-ssf-tabix-source.test.ts](src/lib/pheweb/gwas-ssf-tabix-source.test.ts), [public-source.test.ts](src/lib/pheweb/public-source.test.ts) |
| Optional streaming Rust GWAS-SSF local-release ingestion | [tools/phemesh-ingest/](tools/phemesh-ingest/README.md), [ingest-gwas-ssf.mjs](scripts/ingest-gwas-ssf.mjs) | `cargo test --locked` (in `tools/phemesh-ingest/`) |

## System requirements

- **Operating systems tested:**
  - Linux: Ubuntu 24.04 LTS x86_64 (GitHub Actions `ubuntu-latest`) and Debian 12 Bookworm (Docker image).
  - macOS: Apple Silicon and Intel (developed and verified on macOS; Node `22.23.2` or Docker).
  - Windows: supported via Docker Desktop or WSL 2.
- **Software dependencies (pinned):**
  - **Node.js `>=22.13.0 <23`** (required for unflagged `node:sqlite`). Version **`22.23.2`** is pinned in `.nvmrc` and checked at build time in `Dockerfile` (`node:22-bookworm-slim` digest) so V8 floating-point checks match CI.
  - **npm** (bundled with Node 22; locked in `package-lock.json`). Main runtime packages: Next.js `16.4.6`, React `19.2.8`, `@gmod/tabix` `^3.8.2`.
  - **Docker & Docker Compose v2 (optional):** for containerized demo/production runs (supplies Node `22.23.2` automatically).
  - **Python `>=3.12` and [uv](https://docs.astral.sh/uv/getting-started/installation/) (optional):** only needed to build the MkDocs manual (`--group docs`, locked in `uv.lock`).
  - **Rust `>=1.88`, `curl >=7.71`, and a C compiler (optional):** only needed if building a local PheMesh release directly from NHGRI-EBI GWAS-SSF archives via `tools/phemesh-ingest` (`npm run ingest:gwas-ssf` / `npm run ingest:helios`).
- **Browsers:** Current desktop or mobile Chromium, Firefox, or Safari.
- **Hardware:** No GPU or specialized hardware is required. A standard 4-core desktop or laptop with 4–8 GB RAM is sufficient for development, the live demo, and the test suite.

## Installation guide

Clone the repository (`main` carries post-`v1.0.0` updates until the next release tag is cut; pass `git checkout v1.0.0` for the frozen release snapshot) and install dependencies:

```bash
git clone https://github.com/npm-temus/PheMesh.git
cd PheMesh
# git checkout v1.0.0       # optional: pin strictly to the frozen v1.0.0 tag
nvm install && nvm use      # optional if Node 22.23.2 is already on PATH
npm ci
```

- **Typical install time:** 1–2 minutes on a standard desktop with broadband (`npm ci` takes ~30–60 s; the first Docker build takes 1–3 minutes).
- No local dataset, API keys, or external credentials are required to install dependencies, browse the 19 public GWAS releases, or run the offline test suite.

## Demo & reproducing results

You can evaluate PheMesh in three ways: live browsing against the 19 public GWAS releases (zero local data), offline verification with synthetic fixtures, or running the CRAN R `coloc` parity check and offline evaluations.

### Option A: Live public biobank demo (zero local data, runtime <2 min)

Start the app with either Docker or Node:

```bash
docker compose -f docker-compose.demo.yml up --build
# or, with Node 22.23.2:
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and check these routes:

| URL | What you should see |
| --- | --- |
| `/` | Defaults to **All datasets**: cross-study search and the filterable GWAS directory across all 19 public biobanks (plus the mounted local release at `/local`, when configured). |
| `/search?q=TCF7L2` | Streaming search results across all 19 public GWAS releases, grouped by study and genome build (`GRCh38` vs `GRCh37`). |
| `/variants/compare?q=rs7903146` | Allele-aligned cross-biobank forest plot split by regression scale, Zero-Overlap MIS heterogeneity card, interactive `100 / 250 / 500 kb` `coloc.abf` workbench (5-hypothesis posterior strip, mirrored `−log₁₀(p)` / `PIP` plot with gene track, synchronized LocusCompare `Signed Z` scatter, Wallace sweep, and audit trail), and two-panel publication SVG / TSV / JSON exports. |
| `/datasets/ukb-topmed/pheno/250.2` | Type 2 diabetes Manhattan plot, on-demand QQ plot (`?plot=qq`), candidate-loci table, regional LD view, and exports. |
| `/datasets/clsa`, `/datasets/finngen-r13` & `/datasets/helios-sg` | Multi-group PheWeb 2 views (including `/datasets/clsa/interactions` and `/datasets/clsa/compare/...`), FinnGen R13 endpoints, and HELIOS Singapore SG10K metabolomics streamed via EBI GWAS-SSF Cloud Tabix (where `/top-hits` is omitted when the upstream API does not expose it). |

![PheMesh UK Biobank TOPMed Type 2 diabetes Manhattan plot and selected TCF7L2 locus inspector](docs/assets/demo-manhattan-t2d.png)

*Interactive Type 2 diabetes (`250.2`) Manhattan plot and selected-locus panel in UK Biobank TOPMed (`/datasets/ukb-topmed/pheno/250.2`).*

See [docs/reviewer-demo.md](docs/reviewer-demo.md) for a 5-minute guided walkthrough.

### Option B: Offline verification with synthetic data (runtime ~45 s)

If you are behind a firewall or want to test without contacting upstream portals, run the offline verification suite. It generates synthetic BGZF, Tabix `.tbi`, SQLite, and upstream mock fixtures in Node:

```bash
npm run test:inventory   # ~0.3 s: verifies disjoint UI / Node / real-data test discovery
npm test                 # ~15–20 s: unit, component, and axe accessibility tests
npm run lint             # ~10 s: ESLint and module boundary checks
npm run typecheck        # ~2 s: TypeScript strict check
npm run build            # ~5–10 s: standalone Next.js production build
npm run test:smoke       # ~12–15 s: boots standalone server across absent/invalid/valid data
# Optional (if Rust >=1.88 is installed):
(cd tools/phemesh-ingest && cargo test --locked)
```

- **Expected output:** Every command exits `0` with zero skipped tests. `test:smoke` verifies absent, invalid, and valid synthetic local releases plus all 20 dataset routes with zero outbound network calls.
- To benchmark PheWeb2 filtered-Manhattan binning on a temporary 100,000-row synthetic release (~5 s, offline):

```bash
npm run benchmark:pheweb2-filters
```

### Option C: CRAN R `coloc` parity & reproducible evaluations

All evaluation and verification scripts live under `scripts/` and `benchmarks/` (full details in [benchmarks/README.md](benchmarks/README.md) and [benchmarks/loci/README.md](benchmarks/loci/README.md)).

**1. Official CRAN R `coloc::coloc.abf()` numerical parity verification (works offline on built-in synthetic windows, or on real harmonized windows when staged):**

```bash
npm run verify:r-coloc-parity -- --out /tmp/phemesh-r-parity
```

**2. Dry-run sanity checks (<5 s, zero network requests):**

```bash
npm run audit:loci -- --manifest benchmarks/loci/seed-loci.json --dry-run
npm run audit:panukbb -- --dry-run
npm run audit:sg10k-135 -- --dry-run --data-dir /tmp/nonexistent-dir
npm run prepare:susie -- --dry-run
npm run calibrate:susie -- --dry-run
```

**3. Offline clean-room replay & SuSiE reference comparison:**

Because upstream public biobanks maintain distinct redistribution terms, raw third-party HTTP replay archives are not distributed publicly on GitHub or Zenodo (complete replay archives are available to journal editors and reviewers upon request, and sanitized Source Data / SHA-256 `SourceReceipt` manifests are archived separately). When a replay archive is staged locally under `benchmarks/results/`, all workload evaluations run strictly offline:

```bash
npm run replay:verify -- benchmarks/results/phemesh-replay-bundle.tar.gz
npm run audit:loci -- --manifest benchmarks/loci/loci-500-eur-eas.json --out /tmp/phemesh-replay/audit-500 --replay-bundle benchmarks/results/phemesh-replay-bundle.tar.gz
npm run audit:panukbb -- --cache /tmp/phemesh-replay/audit-500/coloc-inputs-500.ndjson.gz --out /tmp/phemesh-replay/pan-ukbb --replay-bundle benchmarks/results/phemesh-replay-bundle.tar.gz
npm run audit:truncation -- --audit-dir /tmp/phemesh-replay/audit-500 --out-dir /tmp/phemesh-replay/truncation
npm run audit:sg10k-135 -- --data-dir ./data --out /tmp/phemesh-replay/sg10k --replay-bundle benchmarks/results/sg10k-135-loci/sg10k-135-replay-bundle.tar.gz
```

Published FinnGen R13 and BioBank Japan (`hum0197.v5`) SuSiE fine-mapping tables remain governed by each biobank's access terms and are not redistributed in git. Download the 16 FinnGen R13 endpoints from [finngen.fi](https://www.finngen.fi/en/access_results) and BBJ `hum0197.v5` from [pheweb.jp/downloads](https://pheweb.jp/downloads) (or NBDC `hum0197-v5`), stage them with `npm run prepare:susie`, and run:

```bash
npm run prepare:susie -- --verify
npm run calibrate:susie -- --audit-dir /tmp/phemesh-replay/audit-500 --inputs /tmp/phemesh-replay/audit-500/coloc-inputs-500.ndjson.gz --out-dir /tmp/phemesh-replay/audit-500
```

## Using PheMesh with your own local PheWeb release

To serve a local PheWeb output tree alongside the 19 public GWAS releases:

1. Copy `.env.example` to `.env.local` and point `PHEWEB_DATA_DIR` at the directory containing `pheno-list.json` and `release/` (standard upstream `generated-by-pheweb/` trees are detected automatically). Alternatively, build a local release directly from any NHGRI-EBI GWAS Catalog harmonised GWAS-SSF PubMed ID using the optional Rust pipeline ([tools/phemesh-ingest/README.md](tools/phemesh-ingest/README.md)):

```bash
npm run ingest:helios -- --dry-run   # preview HELIOS SG10K (PMID 41469377) build
npm run ingest:gwas-ssf -- --pmid <PUBMED_ID> --out ./data
```

2. Optionally add `dataset.json` ([example](examples/dataset.sample.json)) and `ancestries.json` ([example](examples/ancestries.sample.json)) next to `pheno-list.json` to document cohort provenance, stratum colors/order, and sample overlap:
   - Leave `identityStatus: "unverified"` until cohort identity is confirmed.
   - By default, a mounted local cohort is treated as having unknown overlap with all 19 public sources (excluded from MIS heterogeneity and blocked in `coloc.abf` with `OVERLAP_FORBIDDEN`).
   - To include the local cohort in cross-biobank statistics, set either `overlapGroups` (for example `["ukb"]`, `["finngen"]`, or `["helios-sg"]`) or `declaredDisjointPublic: true` (custodian attestation of zero overlap with the 19 public sources; mutually exclusive with non-empty `overlapGroups`).
3. Optionally create a SHA-256 release manifest and warm persistent Manhattan/QQ plot caches:

```bash
node scripts/create-release-manifest.mjs /absolute/path/to/pheweb-data
npm run prepare:plots                  # optional cache warmup (adjust 128-entry cap via PHEWEB_SCAN_CACHE_MAX_ENTRIES)
npm run prepare:plots -- <trait> --qq  # warm one trait plus its QQ scan
npm run prepare:plots -- --qq --concurrency 8  # parallel multi-worker warmup
```

4. Run the opt-in local-release checks against your mounted files (never required in CI):

```bash
npm run verify:local-release  # generic 5/6-layer local release verifier (manifest, Tabix, SQLite, Coloc)
npm run verify:pages          # verifies shared feature controller rendering
npm run test:data             # cohort-specific checks in test/real-data/ (for multi-stratum fixture)
```

> **Local data privacy:** No research cohort files are included in this repository (`data/*` is gitignored and excluded from Docker builds). Mounted local summary statistics (effect sizes, standard errors, *P* values, allele frequencies, and sample sizes) remain strictly on-host and are never uploaded to external portals; however, live federated queries transmit queried coordinates, alleles, and partner trait identifiers to allowlisted public portals and LD servers unless optional annotations are disabled or public archives are mirrored inside a private VPC. If you deploy PheMesh on restricted summary statistics, put it behind your own reverse proxy, VPN, or institutional SSO.

## Architecture & design notes

```mermaid
flowchart LR
    R["Researcher"] --> APP["Next.js 16.4 PheMesh"]
    APP --> LOCAL["Read-only PheWeb tree<br/>Tabix, SQLite & bounded scan cache"]
    APP --> PUBLIC["Allowlisted public sources<br/>PheWeb 1 / PheWeb 2 / FinnGen / Cloud Tabix"]
    APP --> CONTEXT["Optional LocusZoom annotations<br/>& ClinVar/PubMed/Open Targets"]
```

- **Study isolation:** Switching datasets always opens the destination study's home page without carrying over phenotype codes or genomic coordinates. Within-study views (`/compare/<trait>`) compare declared groups inside one study without meta-analysis or liftover.
- **Exact local plots & LD joins:** Local Manhattan plots compute exact per-bin densities and full-series unfolded AF (`0–1`) and consequence filters in a bounded streaming pass. Regional LD joins variants by exact `pos:ref:alt` (handling SNV ref/alt swaps, never swapping indels). Abandoned `.scan-cache.lock` files auto-reclaim after 60 s.
- **PheWeb2-compatible local API:** Mounted local releases expose `/api/v1` (documented at `/api/v1/docs`) and respect the runtime `EXPORTS_ENABLED` switch.

Full details live in [docs/architecture.md](docs/architecture.md) and [docs/api.md](docs/api.md).

## Documentation manual

All guides live in `docs/` (readable on GitHub or locally via MkDocs Material):

| Topic | Guide |
| --- | --- |
| Evaluate PheMesh with zero local data | [Public Demo & Peer-Reviewer Guide](docs/reviewer-demo.md) |
| Researcher workflows (search, compare, export) | [Using PheMesh](docs/using-the-browser.md) |
| All 20 datasets, builds, adapters, and citations | [Dataset Reference](docs/datasets.md) |
| System architecture and cache budgets | [Architecture](docs/architecture.md) |
| Local data setup, provenance, and environment variables | [Data and Configuration](docs/data-and-configuration.md) |
| Application APIs and local `/api/v1` endpoints | [API Reference](docs/api.md) |
| Development, testing, and documentation checks | [Development and Documentation](docs/development.md) |
| Deployment and operations | [Deployment](docs/deployment/index.md) · [Docker](docs/deployment/docker.md) · [AWS ECS Fargate](docs/deployment/aws-fargate.md) · [Operations](docs/deployment/operations.md) |

Preview or validate the [MkDocs manual](docs/index.md) with Python 3.12+ and [uv](https://docs.astral.sh/uv/getting-started/installation/):

```bash
uv sync --frozen --group docs
uv run --frozen --group docs mkdocs serve           # preview at http://127.0.0.1:8000
uv run --frozen --group docs mkdocs build --strict  # validate nav, links, and anchors into site/
```

## Authors, affiliations & citation

**Authors:** Nathan Guo<sup>1,2,\*</sup> ([ORCID: 0009-0006-1872-6530](https://orcid.org/0009-0006-1872-6530)) and Max Lam<sup>2,3</sup> ([ORCID: 0000-0002-4256-7844](https://orcid.org/0000-0002-4256-7844))

1. Data & AI, Temus, Singapore
2. Precision Health Research, Singapore (PRECISE), Singapore
3. Lee Kong Chian School of Medicine, Nanyang Technological University, Singapore

<sup>\*</sup>Correspondence: [kl.nathan.guo@gmail.com](mailto:kl.nathan.guo@gmail.com)

**Funding:** Developed without external grant funding.

If you use PheMesh in academic work, please cite it using [CITATION.cff](CITATION.cff) and [.zenodo.json](.zenodo.json) (alongside each biobank's primary paper listed in [docs/datasets.md](docs/datasets.md)):

```bibtex
@software{guo_phemesh_2026,
  author       = {Guo, Nathan and Lam, Max},
  title        = {PheMesh enables harmonized, zero-upload exploration across global and local GWAS biobanks},
  year         = {2026},
  version      = {1.0.0},
  url          = {https://github.com/npm-temus/PheMesh},
  license      = {MIT},
  note         = {Data \& AI, Temus, Singapore; Precision Health Research, Singapore (PRECISE), Singapore; Lee Kong Chian School of Medicine, Nanyang Technological University, Singapore}
}
```

## License, third-party notices & code availability

- **Source code:** [https://github.com/npm-temus/PheMesh](https://github.com/npm-temus/PheMesh) (initial release `v1.0.0`, with manuscript-revision updates on `main`; release history in [CHANGELOG.md](CHANGELOG.md)).
- **License:** [MIT License](LICENSE).
- **Third-party notices:** Adapted components (including PheWeb2-API binning) and upstream acknowledgements are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Citation & archival metadata:** [CITATION.cff](CITATION.cff) and [.zenodo.json](.zenodo.json).
- **Contributing, conduct & security:** [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md).
