# Changelog

All notable changes to PheMesh are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-11-30

### Added

- **Federated 20-dataset GWAS/PheWAS analysis platform:** Supports an optional
  read-only local GRCh38 PheWeb 1 release (`PHEWEB_DATA_DIR`) alongside **19
  live public biobank sources** across **four transport adapters and five
  upstream schemas** (11 PheWeb 1 REST,
  2 PheWeb 2 REST, 2 FinnGen REST, 3 Pan-UKBB AWS S3 Cloud-Tabix
  `remote_tabix` archives covering AFR, CSA, and AMR ancestries, and 1 NHGRI-EBI
  GWAS Catalog harmonised GWAS-SSF v1.0 Cloud-Tabix adapter serving `helios-sg`
  — 153 circulating Metabolon plasma metabolites in 8,234 Singapore Chinese,
  Malay, and Indian WGS adults, GRCh38, PMID `41469377`,
  `GCST90557814–GCST90557966`, CC0 1.0 Public Domain; Wang, Mina et al.,
  *Nature Communications* **17**, 1, 2025) spanning all 6 continental ancestries and both
  GRCh38 (11 public + local) and GRCh37 (8 public) genome builds.
- **Fail-closed upstream p-value truncation guard (`PVAL_TRUNCATED_SUMMARY_STATS`):**
  Added automatic detection of p-value-truncated summary-statistic regional
  windows (for example display-filtered regional plotting endpoints or archived
  summary-statistic subsets pre-filtered at `p < 0.05`) in
  `src/lib/genomics/coloc.ts`, failing closed on quantitative cohorts
  (`status: "blocked"`, `verdict: "blocked_pval_truncated"`) and transparently
  flagging truncated case-control cohorts unless explicitly overridden via
  `allowPvalTruncated=true` in `/api/variants/coloc` or the interactive
  diagnostic override button in `coloc-panel.tsx`.
- **Optional streaming Rust GWAS-SSF local-release pipeline (`tools/phemesh-ingest`):**
  Added a standalone Rust 2024 crate (`phemesh-ingest`), unified orchestrator
  (`scripts/ingest-gwas-ssf.mjs`, `npm run ingest:gwas-ssf`, `npm run ingest:helios`),
  6-layer release verifier (`scripts/verify-local-release.mjs`,
  `npm run verify:local-release`), bounded parallel plot-cache warming
  (`scripts/prepare-plots.mjs --qq --concurrency` with opt-in commit-lock waiting),
  and CI `rust-ingest` job (`cargo test --locked` + `cargo clippy --locked --all-targets -- -D warnings`)
  to convert any NHGRI-EBI GWAS Catalog harmonised GWAS-SSF PubMed release into
  an immutable local PheMesh release tree (with `overlapGroups: ["helios-sg"]`
  self-overlap protection and `mlogp`-based extreme p-value ranking).
- **Local SG10K/HELIOS federation & display-filter sensitivity harnesses:**
  Added `scripts/audit-sg10k-135-loci.mjs` (`npm run audit:sg10k-135`, 135
  distinct local SG10K genome-wide significant loci × 4 disjoint public partners
  = 540 comparisons, 537/540 evaluated with 0 HTTP or overlap errors) and
  `scripts/audit-truncation-sensitivity.mjs` (`npm run audit:truncation`).
- **Statistically governed cross-biobank comparison (`/variants/compare` &
  `/api/variants/compare`):**
  - Streaming multi-biobank lookup by rsID or canonical `chrom:pos:ref:alt`
    with bundled reciprocal primary-chromosome UCSC `hg38 ↔ hg19` liftover
    chains (badged **Lifted**).
  - Fail-closed allele alignment with REF↔ALT swap handling, opposite-strand
    non-palindromic SNV support, and same-ancestry palindromic
    `STRAND_FLIP_SUSPECTED` guards.
  - Strict `log_odds` vs `quantitative` forest-axis partitioning and table-only
    isolation for unconfirmed binary effect scales.
  - **Zero-overlap Maximal Independent Subset (MIS) heterogeneity
    decomposition:** Hierarchical Cochran's `Q_within` / `Q_between`, `I²`,
    Paule–Mandel `τ²`, and exact Shapley EAF-vs-β variance attribution over
    verified non-overlapping cohorts (with fail-closed local overlap governance
    via `overlapGroups` / `declaredDisjointPublic` in `dataset.json`).
- **Live 500 kb cross-build, cross-ancestry Wakefield `coloc.abf` & joint
  credible-set narrowing (`/api/variants/coloc`):**
  - Automatic GRCh38 ↔ GRCh37 SNP liftover, fail-closed sample-overlap blocking
    (`OVERLAP_FORBIDDEN` with explicit `allowOverlap=true` diagnostic override),
    empirical quantitative `sdY.est`, M-normalized H1/H2-aware ≥80% credible-set
    coverage gate, default HLA exclusion, Wallace `p₁₂` prior sensitivity sweep,
    Wald-vs-SPA concordance (`mlogp`), signed conditional-Z multi-signal triage,
    multi-ancestry joint `SNP.PP_H4` credible-set narrowing, and 5-state
    Zhong–Prentice cross-ancestry transferability.
- **Interactive visualization, exports & PheWeb2-compatible local API:**
  - Exact-statistic Manhattan plots (full-series source-AF and consequence
    filters), on-demand QQ plots (`?plot=qq`), PheWAS, gene locus, regional LD
    (exact `pos:ref:alt` matching), within-study paired comparisons (`/compare`),
    CLSA G×E interactions, SHA-256 `SourceReceipt` and `snapshotId`-verified
    CSV/TSV/JSON/PNG/SVG exports, and a PheWeb2-compatible `/api/v1` surface.
- **Reproducible verification, CRAN R `coloc` parity & offline clean-room replay:**
  - Official CRAN R `coloc::coloc.abf()` numerical parity verification harness
    (`scripts/verify-r-coloc-parity.{mjs,R}`, `npm run verify:r-coloc-parity`),
    500-entry EUR–EAS cross-portal workload harness, 5-ancestry Pan-UKBB Cloud
    Tabix evaluation, FinnGen R13 + BBJ SuSiE reference comparison, optional
    zero-local-data `/api/health` readiness mode (`PHEMESH_ALLOW_ZERO_LOCAL_DATA`),
    and content-addressed SHA-256 strict-offline replay support
    (`src/lib/pheweb/replay-bundle.ts`).
- **Open-source & peer-review readiness:** MIT License, `CITATION.cff`,
  `.zenodo.json`, `THIRD_PARTY_NOTICES.md`, `SECURITY.md`, `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, zero-data `docker-compose.demo.yml`, strict MkDocs
  documentation (`docs/`), and hermetic CI + standalone production smoke gates.
