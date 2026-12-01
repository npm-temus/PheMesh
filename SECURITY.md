# Security & Data-Governance Policy

## Data boundaries

PheMesh serves two classes of summary-statistic data:

- **Optional local PheWeb release (`PHEWEB_DATA_DIR`):** Read in place from a mounted read-only directory on the host. PheMesh does not bundle an authentication layer; if your deployment serves non-public or restricted cohort summaries, terminate access control at an upstream reverse proxy, VPN, or institutional SSO gateway. All pages, local APIs, and export responses emit `Cache-Control: private, no-store` and `Vary: Cookie` so responses are never stored in shared proxies or browser disk caches.
- **19 public biobank sources (15 REST portals plus 4 Cloud Tabix archives — 3 Pan-UKBB African/South Asian/Admixed American AWS S3 archives and the NHGRI-EBI GWAS-SSF v1.0 HELIOS Singapore SG10K archive: UK Biobank TOPMed, UK Biobank HRC/SAIGE, FinnGen R13, Estonian Biobank, CARTaGENE Quebec, EstBB-UKBB NMR Metabolomics, TPMI Taiwan, BioBank Japan, China Kadoorie Biobank, KoGES Korea, FinnGen-MVP-UKBB Meta-Analysis, UKB Imaging Atlas, CLSA, MGI BioVU, Qatar QGP, Pan-UKBB AFR/CSA/AMR, and HELIOS SG10K):** Queried on demand from allowlisted public PheWeb REST APIs, AWS Open Data Cloud Tabix buckets (`https://pan-ukb-us-east-1.s3.amazonaws.com`), and NHGRI-EBI GWAS Catalog hosts (`https://www.ebi.ac.uk`, `https://ftp.ebi.ac.uk`) without forwarding browser credentials or following HTTP redirects.
- **Cross-biobank workspaces (`/search`, `/variants/compare`, `/api/variants/compare`, and `/api/variants/coloc`):** Query the 19 allowlisted public biobank sources alongside any mounted local release; both `/api/variants/compare` and `/api/variants/coloc` always respond with `Cache-Control: private, no-store` and `Vary: Cookie` and never forward browser credentials or follow upstream HTTP redirects.

PheMesh presents pre-computed summary statistics only and never stores or exposes participant-level genomic or clinical records.

## Persistent scan cache (`PHEWEB_SCAN_CACHE_DIR`)

The optional persistent plot-scan cache (default `.next/cache/pheweb-scans`, configurable via `PHEWEB_SCAN_CACHE_DIR`) stores compressed derived association summaries serialized with Node's `v8.serialize` / `v8.deserialize`. Because `v8.deserialize` must only read trusted application-written files and the cache contains derived local summary statistics:

- Always point `PHEWEB_SCAN_CACHE_DIR` at a private, container-local or strictly application-owned writable directory (mode `0700` / files `0600`) that is not writable by untrusted users or shared across untrusted tenants.
- Keep the cache outside public static assets and outside the read-only mounted data release tree.

## Reporting a vulnerability

Please **do not** open a public issue for security vulnerabilities or data exposure risks.

Instead, report vulnerabilities privately via one of the following channels:

- **GitHub Security Advisories (preferred):** [Report a vulnerability privately](https://github.com/npm-temus/PheMesh/security/advisories/new)
- **Maintainer email:** [kl.nathan.guo@gmail.com](mailto:kl.nathan.guo@gmail.com)

Please include:

1. A clear description of the issue and affected route, component, or API handler.
2. Step-by-step reproduction instructions (against the public-browsing demo or synthetic test fixtures — never include real restricted cohort data).
3. Any suggested mitigation or patch.
