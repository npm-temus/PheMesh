# Third-party notices

## PheWeb2-API

The filtered Manhattan binning implementation in
`src/lib/pheweb/pheweb2-binner.ts` is adapted from
[GaglianoTaliun-Lab/PheWeb2-API](https://github.com/GaglianoTaliun-Lab/PheWeb2-API).
The following notice applies to that adapted code.

MIT License

Copyright (c) 2025 Gagliano and Taliun Labs

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Additional upstream acknowledgements

- **PheWeb (`statgen/pheweb`, MIT License):** Local release file formats,
  catalog/Tabix/SQLite conventions, and PheWeb 1 public API semantics follow
  the upstream [PheWeb](https://github.com/statgen/pheweb) project (Center for
  Statistical Genetics, University of Michigan).
- **LocusZoom.js (`statgen/locuszoom`, MIT License):** Regional association
  linkage-disequilibrium color bins in `src/features/regional-page/ld.ts` follow
  the standard `association_pvalues` LD color ramp from LocusZoom 0.13, and
  optional regional annotation/LD tracks query the University of Michigan
  LocusZoom portal API.
- **UCSC Genome Browser Liftover Chains (University of California Santa Cruz Genomics Institute):**
  Compact primary-chromosome (`chr1-22`, `chrX`, `chrY`, `chrM`) coordinate
  liftover chains in `src/lib/genomics/chains/` are derived from UCSC's publicly
  distributed `hg38ToHg19.over.chain.gz` and `hg19ToHg38.over.chain.gz` files
  (`https://hgdownload.soe.ucsc.edu/goldenPath/`) using
  `scripts/build-compact-chains.mjs`.
- **R `coloc` statistical framework (`chr1swallace/coloc`, MIT License):**
  PheMesh's clean-room TypeScript implementation of Wakefield Approximate Bayes
  Factor colocalization (`src/lib/genomics/coloc.ts`), empirical quantitative
  trait variance estimation (`estimateSdY` matching `coloc:::sdY.est`), and
  prior-sensitivity sweeps (`p12 ∈ {1e-6, 5e-6, 1e-5, 5e-5}`) follows the
  published statistical methods of Giambartolomei et al. (*PLOS Genetics* 2014)
  and Wallace (*PLOS Genetics* 2020).
- **Winner's-curse shrinkage & random-effects heterogeneity methods:**
  The conditional-MLE ascertainment-bias solver in
  `src/lib/genomics/transferability.ts` implements Zhong & Prentice
  (*Biostatistics* 2008), and the iterative between-study variance estimator in
  `src/lib/genomics/heterogeneity.ts` implements Paule & Mandel (*J. Res. Natl.
  Bur. Stand.* 1982).
- **HELIOS Singapore Metabolomics (SG10K) & NHGRI-EBI GWAS Catalog GWAS-SSF v1.0:**
  Live Cloud-Tabix queries (`src/lib/pheweb/gwas-ssf-tabix-source.ts`) and the
  optional `helios-sg10k.json` ingestion profile reference harmonised GWAS-SSF
  v1.0 summary statistics hosted by the NHGRI-EBI GWAS Catalog
  (`GCST90557814–GCST90557966`, CC0 1.0 Public Domain; Wang, Mina et al.,
  *Nature Communications* 2025, `doi:10.1038/s41467-025-65774-0`, PMID
  `41469377`).
- **GENCODE & HGNC gene reference resources (optional local ingestion):**
  When run by an operator, `tools/phemesh-ingest` downloads GENCODE v37 GRCh38
  gene annotations (EMBL-EBI / GENCODE) and HGNC complete gene symbol tables
  (HUGO Gene Nomenclature Committee) directly from upstream public mirrors to
  populate local gene-index files; neither dataset is redistributed in git.
- **Rust crate dependencies (`tools/phemesh-ingest`):**
  The optional standalone Rust ingestion utility depends on permissively
  licensed crates locked in `tools/phemesh-ingest/Cargo.lock`, including
  `noodles-bgzf` / `noodles-core` / `noodles-csi` / `noodles-tabix` (MIT),
  `rusqlite` (MIT, bundling Public Domain SQLite), `flate2` / `zlib-rs`
  (MIT/Apache-2.0/Zlib), `rayon` (MIT/Apache-2.0), `md-5` (MIT/Apache-2.0), and
  `serde` / `serde_json` (MIT/Apache-2.0).
