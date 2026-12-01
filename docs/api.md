# API reference

PheMesh exposes dataset-scoped application APIs and a PheWeb2-compatible
API over the mounted local dataset.

## Readiness

```text
GET /api/health
```

Returns no results or cohort counts. It parses the local catalog, checks the
first declared series' association file and Tabix index, and checks whether the
memoized catalog has become stale.

| Status | Body | Meaning |
| --- | --- | --- |
| 200 | `{"ok":true,"ready":true}` | The lightweight local readiness check passed |
| 200 | `{"ok":true,"ready":true,"mode":"public-only","localReady":false}` | `PHEMESH_ALLOW_ZERO_LOCAL_DATA=true` is enabled for public-only hosting without a local mount |
| 503 | `{"ok":false,"ready":false,"code":"no_valid_release"}` | The local tree is absent, invalid, incomplete, or changed (when `PHEMESH_ALLOW_ZERO_LOCAL_DATA` is not enabled) |

The response is `no-store`; failures include `Retry-After: 5`.
It does not read association rows, validate every series, verify all SQLite
databases, or check public upstream services. The default Docker image health
check calls `/api/health` (requiring a valid local mount unless
`PHEMESH_ALLOW_ZERO_LOCAL_DATA=true` is set); for zero-data public evaluation,
`docker-compose.demo.yml` overrides the health check to probe `/`.

## Application APIs

| Surface | Route family |
| --- | --- |
| Search | `/api/search/autocomplete` |
| Cross-biobank variant comparison | `/api/variants/compare` (`q`, optional `build`, `dataset`, `stream=1` NDJSON; schema `pheweb-global-variant-compare-v2` hashing full aligned statistics, local `releaseId`, and `SourceReceipt` identities into `snapshotId`; reciprocal `hg38 ↔ hg19` liftover; strict scale partitioning & same-ancestry palindromic `STRAND_FLIP_SUSPECTED` guard; always `private, no-store`) |
| Live cross-build colocalization | `/api/variants/coloc` (`dataset1`, `trait1`, `dataset2`, `trait2`, `chrom`, `pos`, optional `stratum1`, `stratum2`, `build`, `windowKb` in `100/250/500`, `minCsCoverage` in `0.50–0.95` [default `0.80`], `allowHla=false`, `allowOverlap=false`, `allowPvalTruncated=false`, `includeLd=true`; schema `phemesh-global-coloc-v1`; fail-closed 19-source eligibility, `OVERLAP_FORBIDDEN` sample-overlap blocking with `allowOverlap=true` override, `PVAL_TRUNCATED_SUMMARY_STATS` display-filter screening [default `blockOnPvalTruncation="quant"`, override `allowPvalTruncated=true`], empirical `sdY.est`, credible-set retention gate with *M*-normalized flat-cohort exemption, Wald-vs-SPA concordance via `mlogp`, Wallace `p12` sensitivity sweep, joint `SNP.PP_H4` 95% CS narrowing, `MULTI_SIGNAL_WARNING`, and `SourceReceipt` provenance; always `private, no-store`) |
| Within-study paired comparisons | `/api/comparison`, `/api/comparison/export` |
| Local regional associations and context | `/api/region/association`, `/api/region/context`, `/api/region/ld` |
| Optional variant links | `/api/variant/links` |
| Public study resources | `/api/datasets/<dataset>/<resource>` |
| Visualization exports | `/api/visualizations/phenotype/export`, `/api/visualizations/phewas/export`, `/api/visualizations/region/export` |
| Complete local series export | `/api/visualizations/series/export` |
| CLSA interaction export | `/api/datasets/clsa/interactions/<trait>/export` |

The UI generates the scoped resource paths and query parameters from its
current scientific model. Export URLs include the expected snapshot; use a
fresh URL from the rendered view after a data change.

Turning off exports makes the corresponding download endpoints return 404.
Changed or missing expected export snapshots return 409. Busy scans return
retryable 503 responses, scan deadlines 504, and invalid source evidence 422.

## PheWeb2-compatible local API

Open `/api/v1/docs` on a running application for the current JSON endpoint and
semantics reference (a JSON contract description rather than Swagger UI).
The implementation follows the upstream PheWeb2 serving conventions referenced
in the repository; it does not implement upstream Python ingestion commands.

Use the phenotype and group identifiers returned by this dataset:

```text
GET  /api/v1/phenotypes/
GET  /api/v1/variant/stratification_list
GET  /api/v1/phenotypes/<trait>/<group>/manhattan
GET  /api/v1/phenotypes/<trait>/<group>/qq
GET  /api/v1/phenotypes/<trait>/<group>/filter?min_maf=0.01&max_maf=0.5&indel=false
GET  /api/v1/phenotypes/<trait>/<group>/region/11:5000000-5500000
GET  /api/v1/phenotypes/<trait>/<group>/download
GET  /api/v1/variant/11-5226943-T-G/<group>
GET  /api/v1/gene/HBB
GET  /api/v1/autocomplete/?query=HBB
POST /api/v1/phenotypes/variants
```

Responses carry `Cache-Control: private, no-store` and `Vary: Cookie`. Browser
requests follow the app's origin policy; this is not an unrestricted public
cross-origin service.

### Coverage and filters

Native Manhattan and QQ responses preserve the mounted prepared JSON. Missing
artifacts return `source_not_supplied` rather than a substitute calculation.
The filter endpoint uses `best_of_pheno`, at most 100,000 strongest
associations, and reports `X-PheWeb2-Coverage: strongest-100000`.
Its MAF bounds are strict and AF is folded to MAF for that compatibility
contract. This differs from the browser's full-series source-AF filtering.

Downloads stream the complete supplied generated association series, with
optional MAF/indel filtering over that full series. They honor
`EXPORTS_ENABLED=false`.

### Batch requests and missingness

The batch JSON body maps native series names, or `<trait>.<group>`, to variant
identifier arrays. Limits are 16 series, 128 variants, 64 KiB request body, and
200,000 expanded result rows across keys. Excessive result density returns
`413 batch_too_dense`. Reads use Tabix; repeated variants and aliases share
indexed work within the request.

Results retain typed numbers and nulls. Source `pval: -1` denotes missing
PheWAS evidence. Supplied per-association sample counts remain distinct from
cohort sample counts. The local ancestry groups do not gain an invented sex
dimension, and unsupported interaction lists are empty.

Coordinate autocomplete uses a point lookup: `1-10` means position 10,
rather than numeric-prefix matches such as positions 100 or 1000.

| Status | Compatible API condition |
| --- | --- |
| 400 | Invalid input, unsupported parameters, or ambiguous group |
| 404 | Unknown result or disabled download |
| 413 | Oversized request or batch result |
| 422 | Invalid source artifact |
| 501 | Required artifact or capability not supplied |
| 503 | Bounded service is busy |

See `src/server/handlers/pheweb2-api.ts` and
`src/lib/pheweb/pheweb2-api.ts` for the serving contract.
