# Architecture

PheMesh uses Next.js 16.4, React 19, TypeScript, and a standalone Node.js
runtime. Use the exact Node version in `.nvmrc` (currently 22.23.2). The
Dockerfile pins a matching image digest in every stage and asserts that the
builder's Node version matches that file.

## Request and dataset flow

```mermaid
flowchart TD
    URL["URL selects dataset"] --> GATE["Proxy canonicalization & dataset validation"]
    GATE --> FEATURE["Shared feature controller"]
    FEATURE --> LOCAL["Local PheWeb reader"]
    FEATURE --> PUBLIC["PheWeb 1 / PheWeb 2 / FinnGen / Cloud Tabix adapters"]
    LOCAL --> FILES["Mounted files<br/>JSON, Tabix, SQLite"]
    PUBLIC --> API["Allowlisted study APIs & Cloud Tabix (AWS S3 / EBI)"]
    LOCAL --> MODEL["Scientific page model<br/>release, snapshot, source receipts"]
    PUBLIC --> MODEL
    MODEL --> VIEW["Shared views and interactive plots"]
    VIEW --> EXPORT["Scoped exports and share links"]
```

Local and dataset-scoped route modules are thin framework adapters around
shared features. Dataset identity and genome build are explicit inputs.
Request-local AsyncLocalStorage is confined to server data loading; the
client dataset provider derives its selection from the URL.

`src/proxy.ts` handles trailing-slash 308 canonicalization (while preserving
`/api/v1/` trailing slashes for PheWeb 2 clients), rejects unknown
`/datasets/<id>` paths with 404 before route dispatch, and applies
`Cache-Control: private, no-store` to rendered page responses. Public-study
requests never forward browser credentials (`credentials: "omit"`).

## Local data readers

The data tree is mounted at runtime and excluded from Next.js output tracing.
The web application never ingests raw GWAS files at runtime (an optional offline
Rust CLI in `tools/phemesh-ingest/` can build local releases from NHGRI-EBI
GWAS-SSF v1.0 archives prior to mounting).

| Access pattern | Main use |
| --- | --- |
| In-memory catalogs | Phenotypes, top hits, groups, and gene spans |
| Tabix indexed reads | Variant PheWAS and regional associations |
| Read-only SQLite lookups | Gene/phenotype summaries, rsID lookup, and gene aliases |
| Bounded full-series scans | Local Manhattan density, filter presets, and separately prepared QQ data |

The phenotype UI computes local Manhattan summaries from the association series
because prepared PheWeb JSON does not supply the density counts and full-series
filtering that the UI needs. QQ preparation is separate and loaded on demand
when the reader switches to the QQ plot view (`?plot=qq`).

The PheWeb2-compatible API has a different contract: its native Manhattan and
QQ endpoints return the supplied prepared artifacts, and its filter endpoint
uses the supplied strongest-100,000 artifact. See the [API reference](api.md).

## Cache and concurrency boundaries

| Resource | Per-process or on-disk budget |
| --- | --- |
| Local Tabix readers | Eight series readers plus one matrix reader; each retains up to 16 MiB of decompressed chunks, subject to the library's largest-chunk behavior |
| Local scan execution | Two active loads, eight queued distinct jobs; 30-second queue wait and cooperative 120-second execution deadline |
| Completed scan memory | Four entries / 256 MiB serialized payload |
| Persistent scan cache | 128 files (configurable via `PHEWEB_SCAN_CACHE_MAX_ENTRIES`) / 2 GiB; seven-day inactivity expiry; abandoned locks auto-reclaim after 60 s |
| One persistent snapshot | 64 MiB compressed / 256 MiB decompressed |
| Public response cache | 256 entries / 64 MiB payload budget; one-hour TTL (2-minute 404 negative cache; up to 16 concurrent pending requests per source) |
| Public request | 8 MiB default (36 MiB `MAX_LARGE_RESPONSE_BYTES` for dense FinnGen meta-analysis Manhattan summaries); 15 s default (25 s FinnGen Manhattan/gene; 30 s PheWeb 2 gene) |

These budgets are not a total process-memory limit. Active reads, indexes,
parsed objects, and serialization add memory. Each container or Node process
maintains its own in-memory caches. A saturated scan queue can reject even a
disk-cached result with a retryable response.

Persistent scan identities include source identity, format, and V8 runtime
version. Invalid cache entries fall back to fresh scans. Base/consequence
snapshots persist; custom AF ranges remain memory-only. Cache directories
contain derived association data and must remain private.

## Scientific identity

The local release can use a SHA-256 publication manifest generated on its
final immutable tree. Without a valid manifest, its identity is explicitly a
`live_fingerprint`. That identity is weaker than a complete content checksum.
Neither identity proves the cohort's origin.

Each resolved query also has a scientific `snapshotId` over its supplied
evidence. Plot data, candidate loci, comparisons, and complete association
files can have distinct snapshots and coverage. Exports validate their
expected snapshot; a changed result requires a new export link.

## External context

Optional regional services supply gene models, recombination, catalog hits,
and LD. Optional variant lookups check ClinVar, PubMed, and Open Targets.
These are server requests, with independent enable switches and validated
responses. They send public coordinates or variant identifiers, rather than
phenotype statistics or participant records.

Public study browsing sends the selected study's query to its allowlisted
source. Disabling annotation and variant lookups does not disable those study
requests. The [configuration reference](data-and-configuration.md#outbound-services)
lists the network destinations.

## Source map

| Path | Responsibility |
| --- | --- |
| `src/app/` | Next.js page and API route adapters |
| `src/proxy.ts` | Canonicalization and dataset allowlist proxy |
| `src/server/` | Shared server controllers and API handlers |
| `src/features/` | Page features, cross-biobank search (`/search`), allele-aligned variant comparison (`/variants/compare`), live 500 kb cross-build `coloc.abf` (`global-coloc/`), visualization models, and views |
| `src/lib/datasets.ts` | Study registry (20 datasets: 19 public + 1 local) and URL scoping |
| `src/lib/genomics/` | Genome build guards, allele alignment & palindromic EAF-flip guard, Wakefield `coloc.abf` & `sdY.est`, 19-source eligibility & `PVAL_TRUNCATED_SUMMARY_STATS` guard, Zhong-Prentice transferability, zero-overlap MIS Cochran's Q / EAF-vs-β heterogeneity decomposition, multi-ancestry joint credible-set narrowing, locus parsing, and region windows |
| `src/lib/pheweb/` | Local readers, public adapters (`pheweb1`, `pheweb2`, `finngen`, `remote_tabix` for Pan-UKBB S3 and EBI GWAS-SSF), strict-offline replay bundle interceptor, caching, and compatible `/api/v1` |
| `scripts/` | Verification, parallel plot-cache preparation, benchmarks, GWAS-SSF ingest orchestration, and publication manifest |
| `tools/phemesh-ingest/` | Optional standalone Rust 2024 streaming GWAS-SSF → local PheMesh release builder (excluded from Next.js/Docker runtime) |

## Streamed not-found responses

Data pages with loading/Suspense boundaries may have started streaming before
`notFound()` runs. Such responses can be HTTP 200 with a rendered not-found
page and `noindex`. Operational checks must inspect ready content, rather than
treat every 200 response as a valid scientific result.
