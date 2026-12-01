# Public Demo & Peer-Reviewer Guide

This guide explains how peer reviewers and external researchers can evaluate
PheMesh **without requiring a local PheWeb data mount**, including both live
public-biobank browsing and fully offline/hermetic synthetic-data verification.

## Zero-data public-browsing mode

PheMesh works out of the box with zero local data mounted:

- **Root page (`/`):** Defaults to **All datasets** (cross-biobank search and
  the filterable 19-source public biobank directory) when no local release is
  mounted.
- **Nineteen live public biobank sources (20 total datasets with an optional
  local GRCh38 PheWeb 1 release)** across **four transport adapters and five
  upstream schemas** (11 `PheWeb 1`
  REST, 2 `PheWeb 2` REST, 2 `FinnGen` REST, and 4 Cloud-Tabix `remote_tabix`
  archives: 3 Pan-UKBB AWS S3 + 1 NHGRI-EBI GWAS-SSF v1.0), **11 GRCh38 + 8
  GRCh37** public builds, and all **6 continental ancestries** plus
  multi-ancestry meta-analyses:
  - **European (6):** UK Biobank TOPMed (GRCh38), UK Biobank HRC/SAIGE (GRCh37),
    FinnGen R13 (GRCh38), Estonian Biobank (GRCh38), CARTaGENE Quebec (GRCh38),
    and EstBB-UKBB NMR Metabolomics (GRCh38).
  - **East Asian (4):** Taiwan Precision Medicine Initiative (TPMI, GRCh38),
    BioBank Japan (BBJ, GRCh37), China Kadoorie Biobank (CKB, GRCh38), and
    KoGES (National Biobank of Korea, GRCh37).
  - **African (1):** Pan-UK Biobank African (AFR, Cloud Tabix `remote_tabix`,
    GRCh37).
  - **South Asian (1):** Pan-UK Biobank South Asian (CSA, Cloud Tabix
    `remote_tabix`, GRCh37).
  - **Admixed American (1):** Pan-UK Biobank Admixed American (AMR, Cloud Tabix
    `remote_tabix`, GRCh37).
  - **Multi-ancestry (5):** FinnGen-MVP-UKBB Meta-Analysis (GRCh38), UKB Imaging
    Atlas (DXA & Cardiac MRI, PheWeb 2, GRCh38), Canadian Longitudinal Study on
    Aging (CLSA, PheWeb 2, GRCh38), MGI BioVU Labs Meta (GRCh37), and HELIOS
    Singapore Metabolomics SG10K (EBI GWAS-SSF Cloud Tabix `remote_tabix`,
    GRCh38, CC0 1.0).
  - **Middle Eastern (1):** Qatar Genome Programme (QGP, 45 Traits, GRCh37).

## Option 1: Run locally with Docker (zero data mount)

From a clone of the repository (typical first build time: ~1-3 minutes on a
standard 4-core desktop; no GPU or non-standard hardware required):

```bash
docker compose -f docker-compose.demo.yml up --build
```

Then open [http://localhost:3000](http://localhost:3000). The demo compose file
overrides the container health check to probe `/` so the container reports
healthy without a local `/data` mount.

## Option 2: Run locally with Node.js

Use Node.js `>=22.13.0 <23` — exact version `22.23.2` is pinned in `.nvmrc`
(typical install time: ~1-2 minutes; startup: <5 seconds):

```bash
nvm install && nvm use
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). All 19 public dataset
routes, cross-dataset global search (`/search`), allele-aligned cross-biobank
variant comparison (`/variants/compare`), regional LD/gene annotations, variant
lookups, and exports work immediately without configuring `PHEWEB_DATA_DIR`.

## Suggested 5-minute walkthrough

Expected runtime: **<2 minutes** of interactive browsing once started.

1. **Zero-data landing page (`/`):** Confirm that the home page defaults to
   **All datasets** (19 public GWAS releases) with cross-study search and the filterable
   19-source public directory (filter by ancestry group across all 6 continental
   ancestries, GRCh38/GRCh37 build, or keyword).
2. **All-datasets search (`/search?q=TCF7L2`):** Search for a well-known locus
   or variant (for example `TCF7L2`, `APOE`, or `rs7903146`) to see streaming
   per-study results across all 19 public sources (and the local release when
   mounted), strictly separated by genome build and phenotype coding with
   client-side match, build, and ancestry filters.
3. **Cross-biobank comparison, MIS heterogeneity & live 500 kb `coloc.abf` (`/variants/compare?q=rs7903146`):**
   Query an rsID or canonical `chrom:pos:ref:alt` variant (with explicit
   `GRCh38` or `GRCh37` build) to stream PheWAS rows across all 19 public
   GWAS sources in parallel, inspect allele alignment (REF↔ALT swap support,
   reciprocal `GRCh38 ↔ GRCh37` liftover badged **Lifted**, strict `log_odds`
   vs `quantitative` forest-axis partitioning, and same-ancestry palindromic
   `STRAND_FLIP_SUSPECTED` guards), review the **Zero-Overlap MIS Heterogeneity
   Decomposition** card (Cochran's `Q_within` / `Q_between`,
   Paule–Mandel τ², and EAF-vs-β variance shares), click **Run
   500 kb coloc.abf** to run live cross-build Wakefield colocalization (with
   fail-closed `OVERLAP_FORBIDDEN` and `PVAL_TRUNCATED_SUMMARY_STATS` blocking
   and explicit diagnostic overrides, ancestry-matched LD coloring,
   Wallace prior sensitivity sweep, 5-state transferability, and joint 95%
   credible-set narrowing), and test CSV/TSV/JSON (embedding SHA-256
   `SourceReceipt` provenance)/SVG exports.
4. **Phenotype Manhattan, QQ & loci explorer (PheWeb 1 cohorts, e.g.
   `/datasets/ukb-topmed/pheno/250.2`, `/datasets/tpmi/phenotypes`,
   `/datasets/estbb/phenotypes`, or `/datasets/bbj/phenotypes`):** Open any
   trait to inspect the interactive Manhattan plot, switch to the on-demand
   **QQ plot** tab (`?plot=qq`), browse the candidate-loci table and
   selected-locus inspector, test "Copy current view" URL sharing, and download
   CSV/TSV/JSON/PNG/SVG exports.
5. **Variant PheWAS & regional LD:** Click any lead variant to open its
   phenome-wide association profile, or open a regional view to pan/zoom across
   the locus with LocusZoom gene models, recombination rate, GWAS Catalog hits,
   and linkage disequilibrium coloring joined by exact `pos:ref:alt` (with SNV
   swap handling) matching the study's genome build and default 1000 Genomes
   reference population.
6. **PheWeb 2 multi-stratum views, FinnGen endpoints & Cloud Tabix (`remote_tabix`):**
   - Open **CLSA** (`/datasets/clsa`) for multi-group additive phenotypes,
     within-study Miami and paired regional comparisons, and dedicated G×E
     interaction views (`/datasets/clsa/interactions`).
   - Open **UKB Imaging Atlas** (`/datasets/ukb-imaging`) for ancestry- and
     sex-stratified DXA and cardiac MRI phenotypes (`AFR`, `CSA`, `EAS`, `EUR`,
     and sex strata) where unsupported interaction routes are cleanly gated.
   - Open **FinnGen R13** (`/datasets/finngen-r13`) or **FinnGen-MVP-UKBB**
     (`/datasets/finngen-mvp-ukbb`) to explore FinnGen REST endpoints sorted by
     genome-wide locus count, noting that unavailable cross-phenotype
     `/top-hits` is honestly omitted from navigation and explained if visited
     directly.
   - Open **Pan-UK Biobank African (AFR)** (`/datasets/pan-ukbb-afr`), **South
     Asian (CSA)** (`/datasets/pan-ukbb-csa`), or **Admixed American (AMR)**
     (`/datasets/pan-ukbb-amr`) to inspect zero-mirroring AWS S3 HTTP
     byte-range Cloud Tabix (`remote_tabix`) catalogs and 500 kb regional
     association windows (with unavailable `/top-hits` cleanly gated).
   - Open **HELIOS Singapore Metabolomics (SG10K)** (`/datasets/helios-sg`) to
     inspect zero-mirroring NHGRI-EBI GWAS-SSF v1.0 HTTP byte-range Cloud Tabix
     (`remote_tabix`) metabolomics catalogs and GRCh38 regional windows.

## Offline / hermetic automated verification

Reviewers evaluating behind a strict firewall — or when an external public
biobank portal is temporarily unreachable — can run the complete offline
verification pipeline without local cohort data or internet access (expected
total runtime on a standard 4-core desktop: **~45-60 seconds**):

```bash
npm run test:inventory   # ~0.3 s — verifies disjoint UI / Node / real-data discovery
npm test                 # ~15-20 s — all hermetic UI, axe accessibility & Node unit tests
npm run lint             # ~10 s — ESLint + layer boundary rules
npm run typecheck        # ~2 s — TypeScript strict checking
npm run build            # ~5-10 s — standalone Next.js production build
npm run test:smoke       # ~12-15 s — standalone server + synthetic BGZF/Tabix/SQLite
```

**Expected output:**

- `npm run test:inventory` exits `0` and prints disjoint `ui`, `node`, and
  `data` test counts.
- `npm test` exits `0` with all hermetic UI and Node test files passing and
  zero skipped tests.
- `npm run lint`, `npm run typecheck`, and `npm run build` exit `0` with zero
  errors.
- `npm run test:smoke` exits `0` after booting fresh compiled standalone server
  instances against absent, invalid, and valid synthetic local releases (built
  in Node without `htslib`), verifying all 20 dataset routes and local `/api/v1`
  endpoints with fixed upstream fixtures and zero unexpected outbound requests.

To also benchmark PheWeb2-compatible filtered-Manhattan binning on a temporary
100,000-row synthetic release (~5 seconds, offline):

```bash
npm run benchmark:pheweb2-filters
```

## CRAN R `coloc` numerical parity & offline clean-room replay

To verify exact numerical agreement between PheMesh's TypeScript `runColocAbf`
implementation and official CRAN R `coloc::coloc.abf()`, run (requires R with
the `coloc` and `jsonlite` packages):

```bash
npm run verify:r-coloc-parity -- --out /tmp/phemesh-r-parity
```

Without staged third-party audit caches, the parity script automatically runs
self-contained synthetic binary, quantitative, and extreme-Z test cases.

In `--replay-bundle` mode (`src/lib/pheweb/replay-bundle.ts`), `strictOffline`
defaults to `true`: every HTTP/LD/S3 request (including `HEAD` and
`206 Partial Content` binary BGZF byte-range seeks) is verified by SHA-256 and
served exclusively from the archive, throwing `ReplayMissError` immediately if
any unrecorded network request is attempted. Setting
`PHEMESH_REPLAY_BUNDLE=/path/to/replay-bundle.tar.gz` applies the same
strict-offline interceptor to any PheMesh runtime process.

Because upstream public biobanks carry distinct redistribution terms, raw
third-party HTTP replay archives are not publicly redistributed on GitHub or
Zenodo; complete replay archives are available to editors and peer reviewers
upon request (while sanitized Source Data, SHA-256 `SourceReceipt` manifests,
and CC0 1.0 / synthetic fixtures are archived publicly). Once an archive and
upstream FinnGen R13 / BioBank Japan SuSiE reference tables are staged locally,
run:

```bash
npm run replay:verify -- benchmarks/results/phemesh-replay-bundle.tar.gz
npm run audit:loci -- \
  --manifest benchmarks/loci/loci-500-eur-eas.json \
  --out /tmp/phemesh-cleanroom/audit-500 \
  --replay-bundle benchmarks/results/phemesh-replay-bundle.tar.gz
npm run audit:panukbb -- \
  --cache /tmp/phemesh-cleanroom/audit-500/coloc-inputs-500.ndjson.gz \
  --out /tmp/phemesh-cleanroom/pan-ukbb-multi-ancestry \
  --replay-bundle benchmarks/results/phemesh-replay-bundle.tar.gz
npm run audit:truncation -- \
  --audit-dir /tmp/phemesh-cleanroom/audit-500 \
  --out-dir /tmp/phemesh-cleanroom/truncation-sensitivity
npm run prepare:susie -- --verify
npm run calibrate:susie -- \
  --audit-dir /tmp/phemesh-cleanroom/audit-500 \
  --inputs /tmp/phemesh-cleanroom/audit-500/coloc-inputs-500.ndjson.gz \
  --out-dir /tmp/phemesh-cleanroom/audit-500
```

## Licensing & archival citation

The source code is hosted at
[https://github.com/npm-temus/PheMesh](https://github.com/npm-temus/PheMesh)
(`v1.0.0`) and released under the OSI-approved **MIT License** (see `LICENSE`
and `THIRD_PARTY_NOTICES.md` in the repository root). Machine-readable citation
and archival metadata are provided in `CITATION.cff` and `.zenodo.json`.
