# Using PheMesh

## Select a dataset

Choose a study from the dataset dropdown in the top bar. Its name and genome
build identify the results you are browsing. Switching studies opens that
study's home page.

The default landing page (`/`) always opens **All datasets** with cross-study
search and the filterable directory of every available dataset (all 19 live
public GWAS releases, plus the mounted local release at `/local` when
configured).

## Search

Search within the current dataset for a phenotype, category/domain, gene symbol,
rsID, complete variant identifier, or genomic locus. For example, a complete
variant has the form `11-5226943-T-G`; a locus can have the form
`chr15:48.0-48.3 Mb`. To query all 19 public GWAS releases (plus the local release
when mounted) at once, open **All-datasets search** at `/search`.

Available identifiers depend on the selected source. A locus opens the regional
view for the phenotype with the strongest available hit there. Always check the
assembly before interpreting coordinates.

## Explore a phenotype

1. Open **Phenotypes** or select a phenotype from search.
2. Choose an available ancestry or analysis group.
3. Read the phenotype metadata and source notices.
4. Inspect the Manhattan plot and select a reported variant for details.
5. Review the candidate-loci table and open a regional view.

Local Manhattan plots use complete generated association series. Their toolbar
can filter variant class, source allele frequency, and available consequences.
AF is the supplied value over 0-1, including values above 0.5; it is not
automatically folded to minor-allele frequency. A narrower AF range excludes
records with missing AF.

LOF and Non-synonymous filters require source consequence annotations. An
unavailable control or empty filtered result should be read with its notice.
The candidate-loci table has an independent coverage and snapshot from the
filtered plot.

Public plots display the points and summary ranges supplied upstream. They do
not imply that every tested variant was returned. Unsupported full-series
filters remain disabled. Switch to the **QQ plot** tab (`?plot=qq`) to load
quantile-quantile summaries and genomic inflation (λ<sub>GC</sub>) on
demand without delaying the initial Manhattan view.

## Explore a variant, gene, or region

The variant page presents a PheWAS across the source's available phenotypes and
groups. Use its table to read exact supplied statistics. Missing evidence stays
missing.

A gene page combines a regional view where evidence is available with phenotype
association summaries. A nearest-gene label is positional context.

The regional view shows the selected phenotype's association rows. Optional
gene, recombination, GWAS Catalog, and LD layers come from external reference
services. A failed layer is reported separately. The LD population and panel
describe the reference data, rather than the study's own participants.

## Compare a variant across biobanks

Open `/variants/compare` (or follow a variant link from `/search`) to inspect a
single variant across all 19 public GWAS releases (and the local release when
mounted):

- Enter an rsID (for example `rs7903146`) or a canonical `chrom:pos:ref:alt`
  identifier with an explicit genome build (`GRCh38` or `GRCh37`).
- Results stream progressively as each cohort responds; for coordinate queries
  without an rsID, cohorts on the opposite genome build are lifted over via
  bundled reciprocal primary-chromosome UCSC `hg38ToHg19` / `hg19ToHg38`
  chains (and explicitly badged **Lifted**), failing closed to `build_mismatch`
  when a site cannot be mapped 1-to-1.
- Same-build and lifted associations are allele-aligned to a consistent effect
  orientation (with REF↔ALT swap and opposite-strand non-palindromic SNV
  support). Ambiguous palindromic SNV swaps across cohorts and same-ancestry
  complementary palindromic EAF flips (`STRAND_FLIP_SUSPECTED`, outside the
  uninformative `[0.42, 0.58]` band) fail closed and are excluded from
  harmonized effect-size (β), OR, and EAF plots.
- Confirmed regression scales (**Logistic log-odds β** vs **Quantitative / SD
  β**) are strictly partitioned onto separate forest axes, while cohorts with
  unconfirmed binary scales stay table-only (retaining aligned direction and
  p-values) so magnitudes are never conflated across scales.
- When two or more strictly zero-overlap cohorts share a confirmed regression
  scale, PheMesh selects the **Maximal Independent Subset (MIS)** over the
  participant-overlap conflict graph and reports hierarchical Cochran's Q
  (`Q_total = Q_within-ancestry + Q_between-ancestry`), `I²`, and exact
  Shapley EAF-vs-β genetic-variance attribution (`h² = 2 f(1−f) β²`) without
  ever pooling overlapping cohorts.
- Use the **Live 500 kb Cross-Build Colocalization (`coloc.abf`)** panel inside
  `/variants/compare` to run live Wakefield colocalization across any two
  eligible biobanks (automatically lifting GRCh38 ↔ GRCh37 SNPs), inspect
  mirrored 500 kb regional plots, joint `SNP.PP_H4` 95% credible-set narrowing,
  Wallace prior sensitivity (`p₁₂ ∈ {10⁻⁶, 5×10⁻⁶, 10⁻⁵, 5×10⁻⁵}`), 5-state
  Zhong–Prentice cross-ancestry transferability, and fail-closed coverage /
  `SPA_DISCORDANCE` / `MULTI_SIGNAL_WARNING` / HLA gates.
- Export the aligned comparison table, MIS decomposition, forest plot, and
  500 kb coloc credible sets as CSV, TSV, JSON (embedding full `SourceReceipt`
  records and `snapshotId`), or standalone SVG.

## Compare analysis groups

Within a single stratified study, open its comparison view and choose two
declared groups:

- `/compare/<trait>` for paired additive Manhattan evidence.
- `/compare/<trait>/<chrom:start-end>` for paired regional views.
- Public studies add `/datasets/<dataset>` before these paths.

Each side retains its own source evidence and snapshot. A missing panel does
not erase the other side. Within-study comparisons do not perform meta-analysis,
cross-study allele harmonization, or coordinate lift-over. Overlapping groups
are not independent replications.

For CLSA, use **Interactions** or the **Additive associations / Interactions**
switch on a trait page. Interaction terms and source tests remain explicit;
interaction coefficients are not interchangeable with additive effects.

## Export and share

Use **Export** to download the data represented by a view and its available
chart formats. Read the coverage and scientific metadata accompanying the
download.

Local phenotype menus can also download the complete supplied generated
association series as `.tsv.gz` with a JSON manifest. PheWeb 2 studies (CLSA
and UKB Imaging) link to verified upstream study downloads where available.
Other public studies point to source download options. Source usage terms
continue to apply.

Exports validate the page's expected snapshot. If a download reports that the
data changed, refresh the page and generate a new export. An old link cannot
retrieve an archived historical result.

**Copy current view** preserves filters, selection, table settings, and available
regional display settings in a link without changing browser history. A snapshot
notice indicates when the current evidence differs from the shared view.

Export controls disappear when the deployment sets `EXPORTS_ENABLED=false`.
The visible page data remains readable on screen.

## Common problems

| What you see | Next step |
| --- | --- |
| Local dataset unavailable on `/local` | Configure `PHEWEB_DATA_DIR` or browse any of the 19 public GWAS releases |
| Public source unavailable | Retry the same study later; another study is not substituted |
| Annotation layer unavailable | Read the association plot with the stated missing context |
| Unknown phenotype or variant | Check the dataset, identifier, and assembly |
| Export says the snapshot changed | Refresh the view and create a new export |
| Consequence annotations unavailable | Use All or a source that supplies those annotations |

For support, record the URL, selected dataset/group, time, and visible error.
