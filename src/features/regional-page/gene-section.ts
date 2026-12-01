import "server-only";
import { chromosomeLengths, type GenomeBuild } from "@/lib/genomics/genome-build";

import type { RegionRowsResponse, RegionWindow } from "@/features/regional-page/contracts";
import { loadRegionRows, type RowsDeps, type RowsOutcome } from "@/features/regional-page/server";
import { padGene, shiftToContain, spanOf, type WindowCut } from "@/lib/genomics/region-window";
import type { CoarseGeneAnnotation, GeneLocusAssociationRow, GeneLocusState } from "@/features/visualizations-next/gene-locus/contracts";
import type { Ancestry, AncestryLookup } from "@/lib/ancestry";
import { CHROM_ORDER, GENOME_BUILD, MAX_REGION_SPAN } from "@/lib/constants";
import { parseDecodedVariantId } from "@/lib/variants";

/** One phenotype-and-ancestry the gene page can plot: a row of its table, as the menu lists it. */
export type GeneSeriesOption = Readonly<{
  trait: string;
  ancestry: Ancestry;
  label: string;
}>;

export type GeneRegional =
  | Readonly<{
      status: "ready";
      trait: string;
      traitLabel: string;
      ancestry: Ancestry;
      window: RegionWindow;
      /** Why the window is not the gene with its flanks, when it is not; null when it is. */
      cut: WindowCut | null;
      initialRows: RegionRowsResponse;
      /** A variant the URL named: selected, and the LD reference. Never a guess. */
      initialFocus: string | null;
      highlight: Readonly<{ name: string; start: number; end: number }>;
      options: readonly GeneSeriesOption[];
    }>
  | Readonly<{
      status: "none";
      message: string;
      /**
       * Whether choosing another row of the table could draw a plot. Not for a gene with no coordinates or on a chromosome with
       * no plot, where the table's "Regional plot" button could only rewrite the address; yes where the series that was chosen failed
       * to load, because another may not.
       */
      plottable: boolean;
    }>;

/** A series of the catalog, as the gene page needs to know it: which ancestry, and what the phenotype is called. */
export type CatalogSeries = Readonly<{ ancestry: Ancestry; traitLabel: string }>;

/** Every analysed ancestry of one phenotype, in the catalog's order; none for a phenotype it does not have. */
export type CatalogSeriesLookup = (trait: string) => readonly CatalogSeries[];

/** What the plot shows: a row of the gene's table, or a series of the catalog that the URL named and the table does not list. */
export type ChosenSeries = Readonly<{
  trait: string;
  ancestry: Ancestry;
  /** The phenotype's own name. */
  label: string;
  /** A row of the gene's table. The table keeps only the few strongest series a gene has, so a link can name one it left out. */
  listed: boolean;
}>;

/**
 * Which series the plot shows.
 *
 * What the URL names, most specific first, because the old page plotted exactly the
 * phenocode in the address (`/region/<phenocode>/gene/<gene>`) whether or not that
 * phenotype was among the gene's best:
 *   1. the exact phenotype and ancestry, as a row of the gene's table;
 *   2. the same, from the catalog, when the table does not list it. The gene's table
 *      keeps only its few strongest series, and a top hit's nearest gene can have
 *      that hit's series outside them (2 of 1,490 hits in the shipped data), so
 *      without this the link opened a different phenotype than the one clicked;
 *   3. the phenotype alone (the legacy redirect carries only that, as `?trait=`),
 *      at the gene's strongest ancestry for it;
 *   4. the phenotype alone, from the catalog, at its first analysed ancestry;
 *   5. the strongest row, which is what the old page opened (`gene_page` ->
 *      `get_best_phenos_for_gene(gene)[0]`). The table lists rows strongest first,
 *      so the head is the strongest.
 * The catalog is asked only when the URL names a phenotype.
 */
export function chooseSeries(
  rows: readonly GeneLocusAssociationRow[],
  state: Pick<GeneLocusState, "trait" | "ancestry">,
  catalogSeries: CatalogSeriesLookup,
): ChosenSeries | null {
  const listed = (row: GeneLocusAssociationRow): ChosenSeries => ({ trait: row.trait, ancestry: row.ancestry, label: row.trait_label ?? row.trait, listed: true });
  const named = (trait: string, series: CatalogSeries): ChosenSeries => ({ trait, ancestry: series.ancestry, label: series.traitLabel, listed: false });
  const { trait, ancestry } = state;
  if (trait !== null) {
    const known = catalogSeries(trait);
    if (ancestry !== null) {
      const exact = rows.find((row) => row.trait === trait && row.ancestry === ancestry);
      if (exact) return listed(exact);
      const inCatalog = known.find((series) => series.ancestry === ancestry);
      if (inCatalog) return named(trait, inCatalog);
    }
    const sameTrait = rows.find((row) => row.trait === trait);
    if (sameTrait) return listed(sameTrait);
    if (known.length > 0) return named(trait, known[0]);
  }
  return rows[0] ? listed(rows[0]) : null;
}

/**
 * The gene, widened to contain a variant that lies outside it.
 *
 * The old Top hits and Phenotypes pages linked each hit's nearest gene to
 * `/region/<pheno>/gene/<gene>?include=<chrom>-<pos>`, so the plot showed the gene
 * AND the hit that had brought the reader there, even when the hit was well
 * outside the gene body. Its rule, from `gene_phenocode_page`: past either end, the
 * span grows to the variant plus 1% of the gene's own length, and only then is the
 * gene padded. Here the variant arrives as `?focus=`, which is also what selects it
 * in the plot. A variant on another chromosome cannot widen anything and is ignored.
 */
export function widenToInclude(
  gene: Readonly<{ chrom: string; start: number; end: number }>,
  variantId: string | null,
  build: GenomeBuild = GENOME_BUILD,
): { chrom: string; start: number; end: number } {
  const variant = variantId === null ? null : parseDecodedVariantId(variantId);
  if (variant === null || variant.chrom !== gene.chrom) return gene;
  const length = gene.end - gene.start;
  if (variant.pos < gene.start) return { ...gene, start: Math.max(1, Math.trunc(variant.pos - length * 0.01)) };
  if (variant.pos > gene.end) {
    const chromLength = chromosomeLengths(build)[gene.chrom];
    const widenedEnd = Math.ceil(variant.pos + length * 0.01);
    const boundedEnd = chromLength !== undefined ? Math.max(gene.end, Math.min(chromLength, widenedEnd)) : widenedEnd;
    return { ...gene, end: boundedEnd };
  }
  return gene;
}

/**
 * The regional plot a gene page opens on: the gene with its flanks, drawn for one
 * of the phenotypes it is associated with. Everything the gene page already
 * decided -- which gene, which rows, which row the URL selected -- comes in; what
 * leaves is what the client explorer needs to paint on arrival, so the plot is on
 * screen with the page and the explorer's own fetches start from a drawn state.
 */
export async function loadGeneRegional(
  input: Readonly<{
    genomeBuild: GenomeBuild | null;
    canonicalGeneName: string;
    gene: CoarseGeneAnnotation | null;
    rows: readonly GeneLocusAssociationRow[];
    state: GeneLocusState;
    /** Required, not defaulted: a caller that forgot it would silently get the old fallback. */
    catalogSeries: CatalogSeriesLookup;
    /** Names the ancestry in each option of the plot's series menu. */
    ancestries: AncestryLookup;
    /**
     * Whether the gene's rows could be listed, which decides what to say when there is no plot:
     * a gene with nothing associated, a gene with more than the page lists, and a gene whose data
     * could not be read are three different things, and "no phenotype has an association" is true
     * of only the first.
     */
    listing: "listed" | "too_many" | "unreadable";
    /**
     * When false, omit options already represented by `rows` (keeping only an unlisted chosen series)
     * so RSC callers passing `rows` separately do not serialize the list twice. Defaults to true.
     */
    includeRowOptions?: boolean;
  }>,
  load: (trait: string, ancestry: Ancestry, window: RegionWindow, deps?: RowsDeps) => Promise<RowsOutcome> = loadRegionRows,
): Promise<GeneRegional> {
  const { gene, rows, state, canonicalGeneName, catalogSeries, ancestries, listing, genomeBuild, includeRowOptions = true } = input;
  if (gene === null) {
    return {
      status: "none",
      message: listing === "unreadable"
        ? "This gene's data could not be read, so there is no region to plot."
        : "This gene has no coordinates on record, so there is no region to plot.",
      plottable: false,
    };
  }
  if (!genomeBuild) return { status: "none", message: "The genome build is unconfirmed, so there is no regional plot to open.", plottable: false };
  if (!(CHROM_ORDER as readonly string[]).includes(gene.chrom) || gene.chrom === "MT") {
    return { status: "none", message: `This gene is on chromosome ${gene.chrom}, which has no regional plot.`, plottable: false };
  }
  const chosen = chooseSeries(rows, state, catalogSeries);
  if (chosen === null) {
    const choose = "Open a phenotype's Manhattan plot to choose a region.";
    return {
      status: "none",
      message:
        listing === "too_many"
          ? `This gene has more associations than this page lists, so no phenotype is chosen for its regional plot. ${choose}`
          : listing === "unreadable"
            ? `This gene's associations could not be read, so no phenotype is chosen for its regional plot. ${choose}`
            : `No phenotype has an association recorded for this gene, so there is no regional plot to open. ${choose}`,
      plottable: true,
    };
  }
  // The focus belongs to the series the URL named, not to whichever one was chosen in its place.
  const named = state.trait === chosen.trait && state.ancestry === chosen.ancestry;
  const focus = named ? state.focus : null;
  const padded = padGene(widenToInclude({ chrom: gene.chrom, start: gene.start_pos, end: gene.end_pos }, focus, genomeBuild), genomeBuild);
  /* A window the gene could not fill is its middle (or the middle of the gene and the variant), and
     the variant the link came from can fall outside it: 17 of the 1,490 gene links on the shipped Top
     hits page did, all but one for a gene longer than 500 kb. The reader came for that variant, so the
     window moves just far enough to hold it. */
  const variant = focus === null ? null : parseDecodedVariantId(focus);
  const reaches = variant === null || variant.chrom !== gene.chrom || (variant.pos >= padded.window.start && variant.pos <= padded.window.end);
  const moved = padded.truncated && !reaches;
  const window = moved && variant !== null ? shiftToContain(padded.window, variant.pos, genomeBuild) : padded.window;
  const cut: WindowCut | null = padded.truncated
    ? { reason: spanOf({ start: gene.start_pos, end: gene.end_pos }) > MAX_REGION_SPAN ? "gene" : "variant", moved }
    : null;
  const outcome = await load(chosen.trait, chosen.ancestry, window);
  if (outcome.status === "failed") {
    return { status: "none", message: "The regional association for this gene could not be read.", plottable: true };
  }
  const options: GeneSeriesOption[] = includeRowOptions
    ? rows.map((candidate) => ({
        trait: candidate.trait,
        ancestry: candidate.ancestry,
        label: `${candidate.trait_label ?? candidate.trait} · ${ancestries.label(candidate.ancestry)}`,
      }))
    : [];
  // A series the table does not list is still the one on screen, so the menu has to offer it: a menu
  // that cannot show what is plotted would read as the first row instead.
  if (!chosen.listed) options.push({ trait: chosen.trait, ancestry: chosen.ancestry, label: `${chosen.label} · ${ancestries.label(chosen.ancestry)}` });
  return {
    status: "ready",
    trait: chosen.trait,
    traitLabel: chosen.label,
    ancestry: chosen.ancestry,
    window,
    cut,
    initialRows: outcome.response,
    initialFocus: focus,
    highlight: { name: canonicalGeneName, start: gene.start_pos, end: gene.end_pos },
    options,
  };
}
