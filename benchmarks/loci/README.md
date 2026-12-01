# Locus Manifests for Reproducible Federated Biobank Audits

This directory holds the curated smoke manifest (`seed-loci.json`, 5 European + 5 East Asian cardiometabolic/pleiotropic loci), the 500-locus primary EUR/EAS manifest (`loci-500-eur-eas.json`, 250 European + 250 East Asian lead loci), the 91-locus Pan-UKBB non-European Cloud-Tabix subset (`pan-ukbb-91-loci.json`), and the 135-locus SG10K/HELIOS metabolomics panel (`sg10k-135-loci.json`). It also defines the JSON/TSV input schema for reproducible federated audits.

## Manifest Schema (`phemesh-locus-manifest-v1`)

Each entry in `loci[]` (or each row in a TSV with matching header columns) specifies:

| Field | Required | Description |
| --- | --- | --- |
| `locusId` | Yes | Unique locus identifier (e.g. `EUR-001`, `EAS-001`) |
| `discoveryAncestry` | Yes | `"European"` or `"East Asian"` |
| `gene` | Optional | Nearest/landmark gene symbol |
| `rsid` | Yes | dbSNP identifier (`rs...`) |
| `chrom` | Yes | Chromosome (`1`–`22`, `X`) |
| `pos38` | Yes | GRCh38 1-based position |
| `pos37` | Optional | GRCh37 1-based position (lifted automatically if omitted) |
| `ref` | Yes | Forward-strand reference allele |
| `alt` | Yes | Forward-strand effect allele |
| `traitQuery` | Yes | Cross-biobank phenotype keyword (`type 2 diabetes`, `LDL`, `BMI`, etc.) |
| `discoveryDataset` | Optional | Primary discovery biobank ID for 500 kb coloc follow-up |
| `discoveryTrait` | Optional | Discovery phenocode for 500 kb coloc follow-up |
| `targetDataset` | Optional | Cross-ancestry target biobank ID for 500 kb coloc follow-up |
| `targetTrait` | Optional | Target phenocode for 500 kb coloc follow-up |

## Running the 500-Locus Empirical Audit

```bash
# Dry-run plan verification (zero network requests):
npm run audit:loci -- --input benchmarks/loci/seed-loci.json --dry-run

# Run against a running local PheMesh server (e.g. `npm run start` on :3000):
npm run audit:loci -- \
  --input benchmarks/loci/seed-loci.json \
  --api-base http://127.0.0.1:3000 \
  --regional \
  --concurrency 2 \
  --out-dir benchmarks/results/audit-500

# Resume an interrupted 500-locus run cleanly without re-querying completed loci:
npm run audit:loci -- \
  --input benchmarks/loci/loci-500-eur-eas.json \
  --api-base http://127.0.0.1:3000 \
  --regional \
  --resume \
  --out-dir benchmarks/results/audit-500
```

Outputs are written under `benchmarks/results/` (gitignored) as:
- `audit-records.ndjson` — per-locus harmonization, scale, overlap, MIS heterogeneity, 500 kb coloc, transferability, and full SHA-256 `SourceReceipt` logs (ready for Zenodo archival)
- `audit-summary.md` — publication-ready Markdown summary tables quantifying harmonization failure rates, liftover rescues, overlap incidence, and 5-state transferability counts.
