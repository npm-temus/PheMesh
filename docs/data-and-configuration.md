# Data and configuration

Use `.env.example` as the environment template. All application settings are
server-side; never expose operational paths or private URLs with a
`NEXT_PUBLIC_` prefix.

## Mount a generated PheWeb tree

`PHEWEB_DATA_DIR` defaults to `./data`. It names the directory containing
`pheno-list.json` and `release/` (unmodified legacy upstream
`generated-by-pheweb/` trees are also detected automatically as a fallback),
rather than the release subdirectory itself. Use an absolute container path in
production.

```text
$PHEWEB_DATA_DIR/
├── pheno-list.json
├── config.py                              optional source settings
├── dataset.json                           optional identity and methods
├── ancestries.json                        optional presentation and pooling
├── release-manifest.json                  optional immutable publication identity
└── release/                               (also accepts legacy generated-by-pheweb/)
    ├── phenotypes.json
    ├── top_hits.json
    ├── matrix.tsv.gz
    ├── matrix.tsv.gz.tbi
    ├── pheno_gz/
    │   ├── <phenocode>.gz
    │   └── <phenocode>.gz.tbi
    ├── best-phenos-by-gene.sqlite3
    ├── sites/cpras-rsids.sqlite3
    └── resources/
        ├── genes-v37-hg38.bed
        └── gene_aliases-v37.sqlite3
```

The root declarations, generated catalogs, matrix, and matching index must be
readable. Each served series needs its BGZF association file and matching
Tabix index. Gene and rsID features need their corresponding lookup artifacts.

The local PheWeb2-compatible API additionally uses native
`manhattan/<phenocode>.json`, `qq/<phenocode>.json`,
`best_of_pheno/<phenocode>`, and `top_hits_1k.json` for the respective
endpoints. Missing optional artifacts produce explicit unavailable responses.

Raw summary-statistic downloads are not this generated tree. Prepare them
with the upstream PheWeb pipeline, or — for harmonised NHGRI-EBI GWAS Catalog
GWAS-SSF v1.0 releases — build a canonical local tree offline using the
optional Rust CLI in `tools/phemesh-ingest/` (`npm run ingest:gwas-ssf` or
`npm run ingest:helios`; requires Rust `>= 1.88`, `curl >= 7.71`, and a C
compiler):

```bash
npm run ingest:helios -- --dry-run
npm run ingest:gwas-ssf -- --pmid <PUBMED_ID> --out ./data
npm run verify:local-release -- --data-dir ./data
```

The Next.js web runtime itself never ingests raw GWAS files.

## Dataset identity and methods

Start from `examples/dataset.sample.json` and place `dataset.json` beside
`pheno-list.json`:

```json
{
  "schemaVersion": 1,
  "name": "Local dataset",
  "shortName": "Local",
  "identityStatus": "unverified",
  "genomeBuild": "GRCh38",
  "description": "Genome-wide association results from the mounted PheWeb data tree.",
  "provenance": "Replace with the custodian's verified release evidence.",
  "participants": "Not supplied",
  "overlapGroups": [],
  "declaredDisjointPublic": false,
  "methods": []
}
```

Retain `unverified` until the custodian confirms the cohort identity and source
release. Optional verified fields `ancestryGroup` (`"East Asian"`, `"European"`,
`"African"`, `"South Asian"`, `"Admixed American"`, `"Middle Eastern"`, or
`"Multi-ancestry"`), `modality`, `binaryEffectScale` (`"log_odds"`),
`defaultLdPopulation` (`"ALL"`, `"AFR"`, `"AMR"`, `"EAS"`, `"EUR"`, `"SAS"`),
and overlap declarations (`overlapGroups` or mutually exclusive
`declaredDisjointPublic: true`) configure cohort classification and cross-cohort
eligibility once confirmed, so the local dataset never renders under an
`"Unverified"` ancestry filter or export value.
Record the actual analysis methods as `{ "title": "...", "text": "..." }`
entries. The local reader supports GRCh38; invalid or incompatible metadata
blocks results rather than silently relabeling coordinates.

Optional `releaseNotesFile` points to a relative Markdown file within the
mounted tree. Notes use release headings such as `## v1.1 - 2026-10-20`
followed by list items. No dataset-specific release claims are displayed when
that setting is absent.

## Groups and pooling

Group identities come from `pheno-list.json`. An optional `ancestries.json`
controls display order, labels, colors, and whether a group pools other groups:

```json
{
  "ancestries": [
    { "id": "EUR", "label": "European", "color": "#2d5da1" },
    { "id": "EAS", "label": "East Asian", "color": "#e07b39" },
    { "id": "AFR", "label": "African", "color": "#2ca02c" },
    { "id": "All", "label": "All ancestries", "pooled": true, "color": "#9467bd" }
  ]
}
```

This is a format example, rather than a declaration of groups in the active
release. Use the exact IDs declared by that release. Changing a label does not
create or recalculate an association group.

## Immutable publication and warming

Stage the complete release at its final filesystem destination, stop writers,
and generate its optional manifest:

```bash
node scripts/create-release-manifest.mjs /absolute/path/to/final-pheweb-release
```

The helper hashes the inputs and writes `release-manifest.json`. Generate it
after copying to the final mount: later copies can change filesystem identities
and invalidate it. Freeze the tree before serving it. Invalid or changed
manifest entries downgrade provenance to `live_fingerprint`; browsing does not
become an archive of the previous files.

From a full source checkout with the pinned Node runtime, warm the private
plot cache against that final tree:

```bash
PHEWEB_DATA_DIR=/absolute/path/to/final-pheweb-release \
PHEWEB_SCAN_CACHE_DIR=/absolute/path/to/private-cache \
npm run prepare:plots
```

To warm a single trait, include QQ calculations, or warm in parallel across worker processes:

```bash
npm run prepare:plots -- <trait>
npm run prepare:plots -- <trait> --qq
npm run prepare:plots -- --qq --concurrency 8
```

Preparation defaults to sequential (`--concurrency 1`) and is optional. Parallel
workers pass `PHEWEB_SCAN_CACHE_WAIT_LOCK_MS` (default `15000` ms during
`--concurrency > 1`, `0` ms in web serving) so concurrent snapshot commits wait
for `.scan-cache.lock` without blocking normal HTTP traffic. The default
128-file / 2 GiB disk cache budget applies; raise `PHEWEB_SCAN_CACHE_MAX_ENTRIES`
if warming a larger release so earlier snapshots are not evicted. The minimal
runtime image does not include the preparation scripts or development tools.

## Runtime environment

| Setting | Default / purpose |
| --- | --- |
| `PHEWEB_DATA_DIR` | `./data` in source; image sets `/data`; filesystem root of the local tree |
| `PHEMESH_ALLOW_ZERO_LOCAL_DATA` | `false` when unset; set to `true` for public-only deployments so `/api/health` returns HTTP 200 (`mode: "public-only"`) without a local mount |
| `PHEWEB_SCAN_CACHE_DIR` | `.next/cache/pheweb-scans`; private, container-local writable derived-data cache (`v8.deserialize`) |
| `PHEWEB_SCAN_CACHE_MAX_ENTRIES` | `128`; optional positive integer override for the persistent scan-cache entry cap |
| `PHEWEB_SCAN_CACHE_WAIT_LOCK_MS` | `0` (non-blocking in web serving); optional wait budget in ms (capped at `60000`) used by parallel `prepare:plots --concurrency` workers when waiting on `.scan-cache.lock` |
| `EXPORTS_ENABLED` | On when unset; `false` disables app downloads and exports |
| `REGION_ANNOTATIONS_ENABLED` | On when unset; optional regional annotation requests |
| `LOCUSZOOM_API_URL` | Optional HTTP(S) annotation mirror |
| `LOCUSZOOM_LD_URL` | Optional HTTP(S) LD mirror |
| `VARIANT_LOOKUPS_ENABLED` | On when unset; optional ClinVar/PubMed/Open Targets requests |

The export and outbound-service switches accept `true/false`, `1/0`,
`yes/no`, and `on/off`; unrecognized values disable the feature and log a
warning. Change runtime settings by restarting the process or replacing the
container.

## Outbound services

| Destination | Used for | Runtime control |
| --- | --- | --- |
| `pheweb.org`, `pheweb.gi.ut.ee`, `nmrmeta.gi.ut.ee`, `cartagene-pheweb.cerc-genomic-medicine.ca`, `pheweb.ibms.sinica.edu.tw`, `pheweb.jp`, `pheweb.ckbiobank.org`, `koges.leelabsg.org`, `pheweb-qgptraits.qcri.org` | Registered public PheWeb 1 studies (11 cohorts) | Dataset registry and network access |
| `clsa-pheweb.cerc-genomic-medicine.ca`, `imaging-pheweb.cerc-genomic-medicine.ca` | Registered public PheWeb 2 studies (CLSA, UKB Imaging Atlas) | Dataset registry and network access |
| `r13.finngen.fi`, `mvp-ukbb.finngen.fi` | Registered public FinnGen studies (FinnGen R13, FinnGen-MVP-UKBB) | Dataset registry and network access |
| `pan-ukb-us-east-1.s3.amazonaws.com` | Pan-UK Biobank AWS Open Data Cloud Tabix (`pan-ukbb-afr`, `pan-ukbb-csa`, `pan-ukbb-amr`) | Dataset registry and network access |
| `www.ebi.ac.uk`, `ftp.ebi.ac.uk` | NHGRI-EBI GWAS Catalog metadata & harmonised GWAS-SSF v1.0 Cloud Tabix (`helios-sg`) | Dataset registry and network access |
| `portaldev.sph.umich.edu` | Gene models, recombination, catalog, and LD | `REGION_ANNOTATIONS_ENABLED` or mirror URLs |
| `eutils.ncbi.nlm.nih.gov` | ClinVar and PubMed discovery | `VARIANT_LOOKUPS_ENABLED` |
| `api.platform.opentargets.org` | Open Targets variant discovery | `VARIANT_LOOKUPS_ENABLED` |

Optional lookups send coordinates, rsIDs, or a variant identifier, rather than
phenotype statistics. Public-study requests necessarily identify the requested
public resource. Turning off optional layers does not turn off public studies.
