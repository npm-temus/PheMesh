# Reproducible Evaluations & Verification Harnesses

This directory contains locus manifests (`benchmarks/loci/`) and instructions for running PheMesh's numerical parity checks and cross-portal evaluations. Generated outputs under `benchmarks/results/` are gitignored.

## 1. Official CRAN R `coloc::coloc.abf()` Numerical Parity Verification

`scripts/verify-r-coloc-parity.mjs` and `scripts/verify-r-coloc-parity.R` compare PheMesh's clean-room TypeScript implementation (`src/lib/genomics/coloc.ts`) against official CRAN R `coloc::coloc.abf()` on identical harmonized inputs (plus end-to-end quantitative `sdY.est` sensitivity).

When run without staged local audit files, the script automatically verifies built-in synthetic edge cases (requiring R with the `coloc` and `jsonlite` packages installed):

```bash
npm run verify:r-coloc-parity -- --out /tmp/phemesh-r-parity
```

## 2. Local Synthetic Serving Benchmarks

Self-contained local benchmarks (no external portal comparison):

```bash
# Synthetic 100k-row PheWeb2-compatible filtered-Manhattan & admission-control benchmark (~5 s, offline):
npm run benchmark:pheweb2-filters

# Local full-QQ vs compact-Manhattan scan benchmark (requires mounted PHEWEB_DATA_DIR):
npm run benchmark:pheweb
```

## 3. Cross-Portal & Local-to-Public Evaluation Harnesses

All locus manifest schemas are documented in [`benchmarks/loci/README.md`](loci/README.md).

- **EUR–EAS cross-portal workload** (`scripts/audit-500-loci.mjs`, `npm run audit:loci`):
  Queries 500 bidirectional EUR/EAS entries (`benchmarks/loci/loci-500-eur-eas.json`; 432 unique 500 kb windows), records SHA-256 `SourceReceipt` provenance and harmonized regional colocalization inputs (`coloc-inputs-500.ndjson.gz`), and summarizes liftover, allele alignment, scale separation, overlap guarding, `coloc.abf`, MIS heterogeneity, and 5-state transferability. Supports `--record-bundle`, `--pack-bundle`, and strict-offline `--replay-bundle`.
  ```bash
  npm run audit:loci -- --manifest benchmarks/loci/seed-loci.json --dry-run
  ```
- **Pan-UK Biobank multi-ancestry Cloud-Tabix evaluation** (`scripts/audit-multi-ancestry-panukbb.mjs`, `npm run audit:panukbb`):
  Queries 91 loci (`benchmarks/loci/pan-ukbb-91-loci.json`) across `pan-ukbb-afr`, `pan-ukbb-csa`, and `pan-ukbb-amr` via HTTP `206` byte-range Tabix reads over AWS S3, recording SHA-256 receipts and cross-ancestry colocalization summaries.
  ```bash
  npm run audit:panukbb -- --dry-run
  ```
- **Local-to-public Singapore HELIOS (SG10K) 135-locus evaluation** (`scripts/audit-sg10k-135-loci.mjs`, `npm run audit:sg10k-135`):
  Evaluates all 135 distinct 500 kb genome-wide significant loci (`benchmarks/loci/sg10k-135-loci.json`) from a locally built GRCh38 SG10K/HELIOS release (`./data`, via `npm run ingest:helios`) against four disjoint public partners (`estbb-ukb-nmr`, `bbj`, `finngen-r13`, and `pan-ukbb-csa`).
  ```bash
  npm run audit:sg10k-135 -- --dry-run
  ```
- **Offline display-filtered endpoint (*P* ≤ 0.05) counterfactual sensitivity** (`scripts/audit-truncation-sensitivity.mjs`, `npm run audit:truncation`):
  Runs strictly offline over `coloc-inputs-500.ndjson.gz` to characterize how display-filtered plotting feeds (*P* ≤ 0.05) behave under Wakefield colocalization compared with full-tail archives.
  ```bash
  npm run audit:truncation -- --audit-dir /tmp/phemesh-replay/audit-500 --out-dir /tmp/phemesh-replay/truncation
  ```
- **Published in-sample SuSiE reference comparison** (`scripts/prepare-susie-references.mjs`, `scripts/calibrate-susie.mjs`):
  Compares single-causal PheMesh posteriors against user-staged FinnGen R13 and BioBank Japan (`hum0197.v5`) SuSiE fine-mapping tables (which remain governed by each biobank's data-use terms and are not redistributed in git).
  ```bash
  npm run prepare:susie -- --dry-run
  npm run calibrate:susie -- --dry-run
  ```

## 4. Strict-Offline Content-Addressed Replay

PheMesh includes a SHA-256 content-addressed HTTP/LD/Cloud-Tabix replay interceptor (`src/lib/pheweb/replay-bundle.ts`) that throws `ReplayMissError` on any unrecorded network request in strict-offline mode.

Because federated public biobanks maintain distinct redistribution terms, raw third-party HTTP replay archives are **not** distributed publicly in git or public repositories; sanitized derived Source Data tables and SHA-256 `SourceReceipt` manifests are archived publicly, while complete raw replay archives remain available to journal editors and peer reviewers upon request.

When a replay archive is staged locally under `benchmarks/results/`, verify and replay it strictly offline:

```bash
# 1. Verify archive manifest, index, and SHA-256 blobs:
npm run replay:verify -- benchmarks/results/phemesh-replay-bundle.tar.gz

# 2. Replay EUR-EAS, Pan-UKBB, display-filter sensitivity, and SuSiE reference comparison:
npm run audit:loci -- \
  --manifest benchmarks/loci/loci-500-eur-eas.json \
  --out /tmp/phemesh-replay/audit-500 \
  --replay-bundle benchmarks/results/phemesh-replay-bundle.tar.gz

npm run audit:panukbb -- \
  --cache /tmp/phemesh-replay/audit-500/coloc-inputs-500.ndjson.gz \
  --out /tmp/phemesh-replay/pan-ukbb-multi-ancestry \
  --replay-bundle benchmarks/results/phemesh-replay-bundle.tar.gz

npm run audit:truncation -- \
  --audit-dir /tmp/phemesh-replay/audit-500 \
  --out-dir /tmp/phemesh-replay/truncation-sensitivity

npm run prepare:susie -- --verify
npm run calibrate:susie -- \
  --audit-dir /tmp/phemesh-replay/audit-500 \
  --inputs /tmp/phemesh-replay/audit-500/coloc-inputs-500.ndjson.gz \
  --out-dir /tmp/phemesh-replay/audit-500
```
