# Dataset reference

The authoritative registry is `src/lib/datasets.ts`. It defines study IDs,
source URLs, wire protocols / API contracts, genome builds, ancestry groups,
and trait modalities across **20 registered datasets** (1 optional local
GRCh38 PheWeb 1 release with zero upload of local summary statistics and
**19 public GWAS releases**: **11 GRCh38** and **8 GRCh37**, spanning
**four transport adapters across five upstream schemas** and all **6 continental
ancestries** plus multi-ancestry meta-analyses). Public catalogs load on demand;
static summary counts are not a guarantee of the current source contents.

## Registered studies

| Study | ID and home | Source contract | Build | Ancestry group | Modality |
| --- | --- | --- | --- | --- | --- |
| Local dataset (default label) | `local` · `/local` | Local PheWeb 1 files | GRCh38 | Configurable in `dataset.json` (defaults to unverified until supplied) | Multi-domain |
| UK Biobank TOPMed-imputed | `ukb-topmed` · `/datasets/ukb-topmed` | PheWeb 1 | GRCh38 | European | EHR & Disease |
| UK Biobank HRC-imputed | `ukb-saige` · `/datasets/ukb-saige` | PheWeb 1 | GRCh37 | European | EHR & Disease |
| FinnGen R13 | `finngen-r13` · `/datasets/finngen-r13` | FinnGen | GRCh38 | European | EHR & Disease |
| Estonian Biobank | `estbb` · `/datasets/estbb` | PheWeb 1 | GRCh38 | European | EHR & Disease |
| CARTaGENE Quebec | `cartagene` · `/datasets/cartagene` | PheWeb 1 | GRCh38 | European | Multi-domain |
| EstBB-UKBB NMR Metabolomics | `estbb-ukb-nmr` · `/datasets/estbb-ukb-nmr` | PheWeb 1 | GRCh38 | European | Metabolomics |
| MGI BioVU Labs Meta | `mgi-biovu` · `/datasets/mgi-biovu` | PheWeb 1 | GRCh37 | Multi-ancestry | Biomarkers & Labs |
| Canadian Longitudinal Study on Aging | `clsa` · `/datasets/clsa` | PheWeb 2 | GRCh38 | Multi-ancestry | Multi-domain |
| UKB Imaging Atlas (DXA & Cardiac MRI) | `ukb-imaging` · `/datasets/ukb-imaging` | PheWeb 2 | GRCh38 | Multi-ancestry | Imaging |
| FinnGen-MVP-UKBB Meta-Analysis | `finngen-mvp-ukbb` · `/datasets/finngen-mvp-ukbb` | FinnGen | GRCh38 | Multi-ancestry | EHR & Disease |
| Taiwan Precision Medicine Initiative | `tpmi` · `/datasets/tpmi` | PheWeb 1 | GRCh38 | East Asian | EHR & Disease |
| BioBank Japan PheWeb | `bbj` · `/datasets/bbj` | PheWeb 1 | GRCh37 | East Asian | Multi-domain |
| China Kadoorie Biobank | `ckb` · `/datasets/ckb` | PheWeb 1 | GRCh38 | East Asian | Multi-domain |
| KoGES (National Biobank of Korea) | `koges` · `/datasets/koges` | PheWeb 1 | GRCh37 | East Asian | Multi-domain |
| Qatar Genome Programme (45 Traits) | `qgp` · `/datasets/qgp` | PheWeb 1 | GRCh37 | Middle Eastern | Biomarkers & Labs |
| Pan-UK Biobank African (AFR) | `pan-ukbb-afr` · `/datasets/pan-ukbb-afr` | Cloud Tabix (`remote_tabix`) | GRCh37 | African | Multi-domain |
| Pan-UK Biobank South Asian (CSA) | `pan-ukbb-csa` · `/datasets/pan-ukbb-csa` | Cloud Tabix (`remote_tabix`) | GRCh37 | South Asian | Multi-domain |
| Pan-UK Biobank Admixed American (AMR) | `pan-ukbb-amr` · `/datasets/pan-ukbb-amr` | Cloud Tabix (`remote_tabix`) | GRCh37 | Admixed American | Multi-domain |
| HELIOS Singapore Metabolomics (SG10K) | `helios-sg` · `/datasets/helios-sg` | Cloud Tabix (`remote_tabix`, GWAS-SSF v1.0) | GRCh38 | Multi-ancestry | Metabolomics |

The local reader currently requires GRCh38. Incompatible or invalid local
metadata blocks association views. Supply verified cohort identity and
provenance in `dataset.json` before publishing study-specific claims.

## URLs and selection

Local routes include `/local`, `/phenotypes`, `/pheno/<trait>`, `/variant/<id>`,
`/gene/<name>`, and `/region/<trait>/<region>`. Public equivalents begin
with `/datasets/<dataset>`, such as `/datasets/ukb-topmed/pheno/250.2`,
`/datasets/finngen-r13/pheno/E4_DM2`, or `/datasets/ukb-imaging/phenotypes`.
Public data APIs use `/api/datasets/<dataset>/...`. Cross-dataset discovery and
per-study search live at `/` and `/search`, and live allele-aligned cross-biobank
variant comparison lives at `/variants/compare` (backed by
`/api/variants/compare`).

The URL determines the selected dataset on server and client. Links and
requests retain that scope. An unknown scoped dataset does not fall back to
local results. Switching studies resets to the destination home page because
phenotype codes, groups, and coordinates may have different meanings.

## Public source behavior and transport budgets

Public studies are served through **four verified server-side transport
adapters across five upstream schemas** declared per dataset in
`src/lib/datasets.ts` and governed by `src/lib/dataset-capabilities.ts`:

- **PheWeb 1 REST** (11 cohorts: `ukb-topmed`, `ukb-saige`, `estbb`, `cartagene`,
  `estbb-ukb-nmr`, `mgi-biovu`, `tpmi`, `bbj`, `ckb`, `koges`, `qgp`): uses
  each portal's catalog (`/api/phenotypes.json`), top hits (`/api/top_hits.json`),
  Manhattan (`/api/manhattan/pheno/<pheno>.json`), QQ
  (`/api/qq/pheno/<pheno>.json`), variant (`/api/variant/<id>`), regional
  LocusZoom (`/api/region/<pheno>/lz-results/`), and autocomplete
  (`/api/autocomplete`) endpoints. Gene summaries are parsed from the source
  page's `window.significant_phenos` JSON assignment without executing its HTML.
- **PheWeb 2 REST** (2 cohorts: `clsa`, `ukb-imaging`): uses the stratified
  `/api/v1` contract via `src/lib/pheweb/pheweb2-source.ts`.
- **FinnGen REST** (2 cohorts: `finngen-r13`, `finngen-mvp-ukbb`): uses the
  FinnGen REST contract via `src/lib/pheweb/finngen-source.ts`.
- **Cloud-Tabix (`remote_tabix`)** (4 cohorts across two upstream schemas):
  - **Pan-UK Biobank AWS S3 (`pan-ukbb-afr`, `pan-ukbb-csa`, `pan-ukbb-amr`):**
    queries the public Pan-UK Biobank AWS Open Data bucket
    (`https://pan-ukb-us-east-1.s3.amazonaws.com`) directly via zero-mirroring
    HTTP byte-range seeks in `src/lib/pheweb/remote-tabix-source.ts`
    (`@gmod/tabix` + `generic-filehandle2`), loading
    `sumstats_release/phenotype_manifest.tsv.bgz` (1-hour TTL, 8 MiB compressed /
    64 MiB uncompressed caps) and per-trait `sumstats_flat_files/<stem>.tsv.bgz`
    + `.tbi` indexes with a bounded 24-reader / 4 MiB chunk cache and
    `supportsTopHits: false`. For variant-wide PheWAS in `/variants/compare`,
    probes are bounded to **17 core cardiometabolic/anthropometric stems**
    (`CORE_PAN_UKBB_STEMS` of 2,646 catalog traits), whereas regional colocalization
    accesses the full trait catalog on demand.
  - **NHGRI-EBI GWAS Catalog GWAS-SSF v1.0 (`helios-sg`):** queries the EBI
    GWAS Catalog REST v2 study metadata API (`https://www.ebi.ac.uk`) and
    harmonised BGZF/Tabix GWAS-SSF v1.0 files on `https://ftp.ebi.ac.uk` via
    HTTP byte-range seeks in `src/lib/pheweb/gwas-ssf-tabix-source.ts`
    (`GCST90557814–GCST90557966`, PMID `41469377`, GRCh38, `supportsTopHits: false`).
    Variant-wide PheWAS in `/variants/compare` scans the **first 12 alphabetically
    sorted named metabolites** (`MAX_VARIANT_SCAN_STUDIES = 12`, excluding `X-*`)
    of 153 traits, whereas regional colocalization and trait views stream any
    requested study directly by accession.

Public requests originate on the server, use the registry's host allowlist, do
not forward browser credentials (`credentials: "omit"`), reject redirects, and
retain TLS verification. No bulk dataset download or additional local data
directory is needed.

Responses are validated and deduplicated in flight (up to **16 concurrent
pending requests per source**, so a slow portal cannot starve other cohorts
during `/search`). Each process keeps a bounded LRU response cache (`src/lib/pheweb/public-http.ts`):

- **Cache capacity:** at most **256 entries** and **64 MiB** total payload
  budget, with a **1-hour TTL** for successful responses.
- **Per-response limits:** **8 MiB** default cap, with an explicit **36 MiB**
  upper bound (`MAX_LARGE_RESPONSE_BYTES`) for dense multi-cohort meta-analysis
  Manhattan summaries (such as `finngen-mvp-ukbb`, where upstream JSON includes
  unused leave-one-out columns). When a raw response exceeds 8 MiB, the cache
  accounts for the **retained normalized JSON size** so one large raw payload
  does not evict unrelated cache entries.
- **Timeouts:** **15 seconds** by default, **25 seconds** for FinnGen Manhattan
  and gene endpoints, and **30 seconds** for PheWeb 2 gene endpoints.
- **Failures and disk cache:** HTTP 404 responses are negatively cached for
  2 minutes (`0` bytes) to avoid repeated misses on absent optional endpoints;
  HTTP 5xx errors, timeouts, and malformed payloads are never cached. Public
  requests bypass Next.js's disk cache (`cache: "no-store"`). These are
  response-cache budgets, rather than total process-memory limits.

Source outages or unsupported payloads produce source-specific notices. A
summary endpoint may cap its rows. Summary ranges have unknown density counts
when the source does not supply them; full-series AF and consequence filtering
cannot be inferred from those summaries.

## PheWeb 2 capabilities and analysis semantics

Two registered cohorts use the PheWeb 2 adapter (`src/lib/pheweb/pheweb2-source.ts`):

- **CLSA (`clsa`):** 6 overlapping ancestry × sex analysis groups using
  `combined` as the combined-sex token (default `all.combined`, e.g.
  `?ancestry=all-female` or `?ancestry=european-female`). Declares
  `supportsInteractions: true`, exposing genotype × covariate interaction
  analyses under `/datasets/clsa/interactions` (backed by
  `/api/v1/phenotypes/interaction_list` and
  `/api/v1/phenotypes/<trait>/.interaction-<term>.<group>/manhattan`) while
  preserving each analysis's interaction term and source test.
- **UKB Imaging Atlas (`ukb-imaging`):** 7 overlapping ancestry × sex analysis
  groups (`all.both`, `all.female`, `all.male`, `AFR.both`, `CSA.both`,
  `EAS.both`, `EUR.both`) using `both` as the combined-sex token (default
  `all.both`) and expanding ancestry codes (`AFR`, `CSA`, `EAS`, `EUR`) to
  human-readable labels (`African ancestry`, `Central/South Asian ancestry`,
  `East Asian ancestry`, `European ancestry`). Declares
  `supportsInteractions: false` because the upstream imaging portal has no
  interaction endpoint; navigation omits Interactions and direct
  `/datasets/ukb-imaging/interactions` visits render a capability notice
  without issuing an upstream request.

For both PheWeb 2 studies:

- Analysis groups overlap and must not be interpreted as independent
  replications. Same-study additive comparisons are available at
  `/datasets/<dataset>/compare/<trait>` and
  `/datasets/<dataset>/compare/<trait>/<region>`.
- Only the selected group's Manhattan and QQ summaries are requested on
  phenotype pages. Variant PheWAS requests all declared groups concurrently
  (up to 6 on CLSA, 7 on UKB Imaging) while preserving per-group missingness.
- The additive adapter accepts `ADD` and `ADD-CONDTL` (the main additive effect
  from an interaction model). The upstream `pval: -1` sentinel represents
  missing evidence, never zero.
- Export menus link directly to the selected group's verified upstream
  whole-series download endpoint
  (`/api/v1/phenotypes/<trait>/.<group>/download`).

## FinnGen adapter (`finngen-r13` and `finngen-mvp-ukbb`)

Both **FinnGen R13** (`https://r13.finngen.fi`) and the **FinnGen-MVP-UKBB
Meta-Analysis** (`https://mvp-ukbb.finngen.fi`) run on GRCh38 and use
`src/lib/pheweb/finngen-source.ts`:

- `GET /api/phenos`: loads the endpoint catalog, mapping `num_gw_significant`
  to genome-wide locus peak counts, `gc_lambda["0.01"]` to `lambdaHundred`, and
  normalizing `"NA"` strings to `null` (while preserving honest `0` control
  counts on quantitative laboratory traits). Because `/api/phenos` omits
  per-trait lead variants, the phenotype table defaults to sorting by locus
  count (`num_peaks`).
- `GET /api/manhattan/pheno/<pheno>` (no `.json` suffix, 25 s timeout, 36 MiB
  upper bound with retained-size cache accounting): maps `af_alt`,
  `af_alt_cases`, `af_alt_controls`, `most_severe` consequence,
  `nearest_genes` (falling back to `gene_most_severe`), `mlogp` → `pval`
  conversion when `pval` is null (`mlogp >= 323` → `0`), and `neglog10_pvals` /
  `neglog10_pval_extents` bins.
- `GET /api/qq/pheno/<pheno>` (no `.json` suffix): loads QQ curve points,
  median `gc_lambda["0.5"]`, and tested variant counts for phenotype and
  regional views.
- `GET /api/variant/<id>`: loads variant annotations (`rsids`,
  `gene_most_severe`, `most_severe`, `AF`) and PheWAS rows, supporting both
  `phenocode` (R13) and `#pheno` (MVP-UKBB) keys while normalizing `"NA"`
  values and verifying canonical variant identity.
- `GET /api/region/<pheno>/lz-results/`: queries columnar regional associations
  using `filter=analysis in 3 and chromosome in '<chr>' and position ge <start> and position le <end>`
  (capped at 500 kb), normalizing string `AF` and `"NA"` entries and enforcing
  window bounds.
- `GET /api/gene_phenos/<gene>` (25 s timeout): one shared cached request
  populates both gene-level phenotype associations and the gene's genomic
  coordinates (`region.chrom/start/end`).
- `GET /api/autocomplete?query=<q>`: maps `gene`, `pheno`, and `variant`
  suggestions (canonicalizing FinnGen's `chr:pos-ref-alt` format to
  `chr:pos:ref:alt`). Complete variant IDs resolve directly without an upstream
  fetch, and numeric prefixes search `/api/phenos`.

**Why cross-phenotype `/top-hits` is unavailable:** FinnGen portals do not
publish a cross-phenotype top-hits summary endpoint (`supportsTopHits: false`
in the registry and `datasetCapabilities(dataset).topHits === false`). PheMesh
omits **Top hits** from FinnGen navigation and quick-access cards, rejects
`publicTopHits()` locally without hitting upstream, and renders an explicit
capability notice on `/datasets/<dataset>/top-hits` directing researchers to
the phenotype catalog sorted by genome-wide locus count. Export menus link to
`${dataset.url}/pheno/<trait>` for upstream download options.

## Sample-overlap governance and ancestry partitions

Cross-biobank heterogeneity (`src/lib/genomics/heterogeneity.ts`), pairwise
500 kb colocalization (`/api/variants/coloc`), and multi-ancestry joint
credible-set narrowing (`src/lib/genomics/multi-ancestry-coloc.ts`) enforce a
**fail-closed sample-overlap graph** (`COHORT_OVERLAP_GROUPS` and
`BBJ_EXTERNAL_META_PEERS` in `src/lib/genomics/allele-alignment.ts`):

- **Static overlap cliques and `allowOverlap` diagnostic override:** Known
  shared-participant cliques (`ukb`, `finngen`, `estbb`, `ukb-afr-imaging`,
  `ukb-csa-imaging`, `ukb-amr-imaging`) are never pooled in Maximal Independent
  Subset (MIS) heterogeneity and are blocked fail-closed in pairwise
  `coloc.abf` and multi-ancestry joint credible-set calculations
  (`status: "blocked_overlap"`, `blockCode: "OVERLAP_FORBIDDEN"`). Passing
  `allowOverlap=true` is permitted strictly as an explicit exploratory
  diagnostic override and stamps `OVERLAP_OVERRIDE_ACTIVE` into the response
  flags and provenance receipt.
- **Trait-conditional `bbj-external-meta` (`bbj-ext`) overlap:** The
  `bbj-external-meta` (`bbj-ext`) conflict edge is **trait-conditional** — it
  activates **only** when the selected BioBank Japan trait is an embedded
  cross-biobank or external-ancestry meta-analysis (`externalMetaTrait: true`),
  never for native single-cohort Japanese BBJ traits. When active, it conflicts
  with all **14 potentially included public peers** (`BBJ_EXTERNAL_META_PEERS`:
  `ukb-topmed`, `ukb-saige`, `ukb-imaging`, `estbb`, `estbb-ukb-nmr`,
  `finngen-r13`, `finngen-mvp-ukbb`, `mgi-biovu`, `ckb`, `koges`, `tpmi`,
  `pan-ukbb-afr`, `pan-ukbb-csa`, and `pan-ukbb-amr`). Similarly, `bbj-koges`
  is trait-conditional via `isKogesBbjOverlapTrait`: native `KoGES_*` traits
  without meta-analysis markers are disjoint from `bbj`, while `META_*`,
  `"Meta-analysis with BBJ"`, or unrecognized KoGES trait codes fail closed.
- **UK Biobank Return 2442 non-overlapping ancestry partition (`estbb-ukb-nmr`
  vs `pan-ukbb-{afr,csa,amr}`):** Under the UK Biobank Return 2442 genetic
  ancestry assignment partition, `estbb-ukb-nmr` (`meta_EUR`, European
  meta-analysis subset) and the three Pan-UKBB non-European strata
  (`pan-ukbb-afr`, `pan-ukbb-csa`, `pan-ukbb-amr`) have **zero shared
  participant IDs** (whereas `ukb-imaging` includes `AFR`, `CSA`, and pooled
  `all.both` UKB strata and therefore conflicts with `pan-ukbb-{afr,csa,amr}`
  via `ukb-afr-imaging`, `ukb-csa-imaging`, and `ukb-amr-imaging`). Because
  `estbb-ukb-nmr` (and EUR UKB studies) and `pan-ukbb-{afr,csa,amr}` still
  share the **UK Biobank sampling frame** (recruitment cohort, genotyping
  array, imputation pipeline, and phenotype ascertainment environment), PheMesh
  emits an explicit UK Biobank Return 2442 `sharedSamplingFrameNotice` whenever
  combining them in multi-ancestry joint fine-mapping.
- **Fail-closed `local` cohort unknown-overlap policy (`dataset.json`):** A
  mounted `local` cohort defaults to `overlapPolicy: "unknown"` and **fails
  closed** against all 19 public sources — it is excluded from zero-overlap MIS
  heterogeneity and blocked in `coloc.abf` / multi-ancestry joint credible sets
  unless the data custodian declares explicit overlap provenance in
  `dataset.json` (`src/lib/pheweb/local-dataset.ts`):
  - `overlapGroups`: non-empty array whose entries are validated strictly at
    metadata load time (`src/lib/pheweb/local-dataset.ts`) against static
    overlap group IDs (`COHORT_OVERLAP_GROUPS`, e.g., `"ukb"`, `"finngen"`),
    registered public `datasetId`s (e.g., `"helios-sg"`), or explicit
    `custom:<tag>` namespaces (`/^custom:[a-z0-9][a-z0-9._-]{0,63}$/i`), failing
    fast with `TypeError` on unrecognised typos; the local cohort conflicts with
    matching groups/peers and may participate alongside non-conflicting cohorts; **or**
  - `declaredDisjointPublic: true`: explicit custodian attestation that the
    local cohort shares zero participants with any of the 19 public sources.
  Setting `declaredDisjointPublic: true` together with non-empty `overlapGroups`
  is rejected as contradictory at metadata load time. Outbound federated lookups
  and 500 kb colocalisation send queried variant/region coordinates, alleles, and
  partner phenotype codes to upstream public portals and LD servers (with zero
  upload of local summary statistics, raw effect estimates, or sample counts);
  trusted-research deployments requiring zero outbound metadata queries should
  disable optional annotations or mirror public Cloud-Tabix archives inside a VPC.

## Provenance, snapshots, and usage

A dataset release identity and a query's scientific `snapshotId` are different.
Public sources without immutable published releases use `live_fingerprint`.
Exports validate the expected snapshot after loading the requested evidence;
missing or changed snapshot identities return HTTP 409.

Follow each study's attribution, citation, and data-use guidance on its source
portal (also surfaced on every study's in-app **About** page):

- **UK Biobank TOPMed, UK Biobank HRC/SAIGE & MGI BioVU:** [UKB-TOPMed](https://pheweb.org/UKB-TOPMed/about),
  [UKB-SAIGE](https://pheweb.org/UKB-SAIGE/about), and
  [MGI-BioVU](https://pheweb.org/MGI-BioVU/about).
- **FinnGen R13 & FinnGen-MVP-UKBB:** [FinnGen access results](https://www.finngen.fi/en/access_results) —
  cite Kurki et al., *Nature* 613, 508-518 (2023), include the FinnGen
  participant/investigator acknowledgement, and for the meta-analysis also
  acknowledge and cite the VA Million Veteran Program and UK Biobank.
- **Estonian Biobank:** [pheweb.gi.ut.ee/about](https://pheweb.gi.ut.ee/about) —
  REGENIE logistic regression across 5,491 ICD-10 endpoints (`binaryEffectScale:
  "log_odds"`); cite the Estonian Biobank PheWeb medRxiv preprint
  (`10.1101/2025.03.18.25324091v2`).
- **EstBB-UKBB NMR Metabolomics:** [nmrmeta.gi.ut.ee/about](https://nmrmeta.gi.ut.ee/about) —
  599,249 individuals in the European meta-analysis subset (`meta_EUR`); cite
  Tambets et al., "Genetic analysis of circulating metabolic traits in 619,372
  individuals", *Nature* (2026), `doi:10.1038/s41586-026-10532-5`.
- **CARTaGENE Quebec:** [cartagene-pheweb.cerc-genomic-medicine.ca/about](https://cartagene-pheweb.cerc-genomic-medicine.ca/about) —
  hosted by CERC Genomic Medicine; follow CARTaGENE citation and protocol notes.
- **CLSA:** [clsa-pheweb.cerc-genomic-medicine.ca/about](https://clsa-pheweb.cerc-genomic-medicine.ca/about) —
  CLSA Methods Application 23ME002; cite Bellavance et al. (2026), Gagliano
  Taliun et al. (2020), Forgetta et al. (2022), and Raina et al. (2019).
- **UKB Imaging Atlas:** [imaging-pheweb.cerc-genomic-medicine.ca/about](https://imaging-pheweb.cerc-genomic-medicine.ca/about) —
  hosted by CERC Genomic Medicine (McGill University); review the portal and
  Bellavance et al. (*Nature Genetics*, 2026).
- **Taiwan Precision Medicine Initiative (TPMI):** [pheweb.ibms.sinica.edu.tw/about](https://pheweb.ibms.sinica.edu.tw/about) —
  Academia Sinica; confirmed SAIGE logistic binary scale (`binaryEffectScale:
  "log_odds"`) for the 695 binary EHR phecodes while keeping the 24 quantitative
  biomarkers on quantitative scale; acknowledge TPMI and cite Chen et al.
  (*Nature*, 2025, `doi:10.1038/s41586-025-09350-y`) and Yang et al. (*Nature*,
  2025, `doi:10.1038/s41586-025-09680-x`).
- **BioBank Japan (BBJ):** [pheweb.jp/about](https://pheweb.jp/about) — mixed
  per-trait effect scales (`traitScalePolicy: "mixed_per_trait"`): confirmed
  single-trait ICD-10/ATC SAIGE binary endpoints resolve to `log_odds`, while
  GxE, multi-trait MTAG, and other binary traits remain fail-closed (`binary_unconfirmed`);
  cite the relevant studies listed on each source phenotype page.
- **China Kadoorie Biobank (CKB):** [pheweb.ckbiobank.org/about](https://pheweb.ckbiobank.org/about) —
  CC BY 4.0; mixed per-trait effect scales (`traitScalePolicy: "mixed_per_trait"`,
  classifying quantitative traits while failing closed on binary traits without
  confirmed logistic metadata); PheMesh queries only CKB's public CC BY 4.0
  browser REST endpoints (`GET /api/...`) for single-variant and locus-window
  lookups and never downloads, decrypts, or redistributes CKB's encrypted
  complete summary-statistic files (which retain publication-specific builds and
  require separate decryption-key application with sharing restrictions).
- **KoGES (National Biobank of Korea):** [koges.leelabsg.org/about](https://koges.leelabsg.org/about) —
  Seoul National University Lee Lab (72,298 KoreanChip participants; 132 catalog
  analyses comprising 76 KoGES traits, 32 KoGES-BBJ meta-analyses, 14 SPACox
  survival analyses, and 10 TAPE family-history analyses) with mixed per-trait
  scales (`traitScalePolicy: "mixed_per_trait"`): SAIGE binary and KoGES-BBJ
  meta-analyses resolve to `log_odds`, while SPACox survival and TAPE
  family-history models fail closed as `binary_unconfirmed`; cite Nam et al.,
  "Genome-wide study on 72,298 individuals in Korean biobank data for 76
  traits", *Cell Genomics* (2022).
- **Qatar Genome Programme (QGP):** [pheweb-qgptraits.qcri.org/about](https://pheweb-qgptraits.qcri.org/about) —
  QCRI GWAS PheWeb from public GWAS Catalog summary statistics; cite Thareja et
  al., *Nature Communications* 12, 1250 (2021), `doi:10.1038/s41467-021-21381-3`.
- **Pan-UK Biobank (`pan-ukbb-afr`, `pan-ukbb-csa`, `pan-ukbb-amr`):**
  [pan.ukbb.broadinstitute.org/docs/terms](https://pan.ukbb.broadinstitute.org/docs/terms) —
  queried live from the public AWS Open Data bucket
  (`pan-ukb-us-east-1.s3.amazonaws.com`) via HTTP byte-range Cloud Tabix
  (`remote_tabix`) on GRCh37 across African (6,636 participants, 2,380 traits),
  Central/South Asian (8,876 participants, 2,646 traits), and Admixed American
  (980 participants, 966 traits) SAIGE logistic (`binaryEffectScale: "log_odds"`)
  and IRNT linear models; cite Karczewski et al., *Nature Genetics* 57,
  2408-2417 (2025) and acknowledge UK Biobank participants.
- **HELIOS Singapore Metabolomics (SG10K, `helios-sg`):**
  [ebi.ac.uk/gwas/publications/41469377](https://www.ebi.ac.uk/gwas/publications/41469377) —
  queried live from NHGRI-EBI GWAS Catalog harmonised GWAS-SSF v1.0 archives
  (`GCST90557814–GCST90557966`, CC0 1.0 Public Domain) on GRCh38 across 153
  untargeted Metabolon plasma metabolites in 8,234 Singapore Chinese, Malay,
  and Indian WGS adults (disjoint from UK Biobank, FinnGen, EstBB, BBJ, and
  TPMI); cite Wang, Mina et al., *Nature Communications* **17**, 1 (2025),
  `doi:10.1038/s41467-025-65774-0` (PMID `41469377`). Queries are scoped strictly
  to the registered accession range, and PheMesh applies uniform tail-completeness
  checks (`PVAL_TRUNCATED_SUMMARY_STATS`) to all regional summary-statistic inputs.

## Adding or changing a study

Update `src/lib/datasets.ts`, declare its API contract (`pheweb1`, `pheweb2`,
`finngen`, or `remote_tabix`), assembly, ancestry group, modality, and
capability flags (`supportsInteractions`, `supportsTopHits`), and extend the
corresponding server adapter when needed. Verify catalogs, search, plots, gene
and variant summaries, regional evidence, export metadata, and scoped links. Use
source-specific fixtures and the production HTTP smoke gate (`scripts/verify-production.mjs`
and `scripts/smoke/upstream-preload.mjs`). Do not accept a caller-supplied
source host as a replacement for the allowlist.
