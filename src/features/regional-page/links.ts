import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { flankWindow } from "@/lib/genomics/region-window";
import { GENE_LOCUS_SEARCH_PARAMS, serializeGeneLocusState } from "@/features/visualizations-next/gene-locus/state";
import { buildVisualizationHref } from "@/features/visualizations-next/url-state";
import type { Ancestry } from "@/lib/constants";

import { regionHref } from "@/lib/genomics/region-href";

/**
 * The regional plot of one variant: ±200 kb around it, with the variant selected. The
 * phenotype page's inspector ("Regional plot around this variant") and its loci table
 * link here. A click on a dot of the Manhattan plot does NOT: the old PheWeb opened this
 * from every dot (`get_link_to_LZ` in `pheno.js`), and the reader asked for that to go,
 * since the inspector already has the button.
 */
export function variantRegionHref(
  trait: string,
  ancestry: Ancestry,
  variant: Readonly<{ chrom: string; pos: number; id: string }>,
  build: GenomeBuild,
): string {
  return regionHref({ trait, ancestry, window: flankWindow(variant.chrom, variant.pos, build), focus: variant.id });
}

/**
 * A gene's page for one phenotype, with a variant of that phenotype selected: the
 * successor of the old `/region/<pheno>/gene/<gene>?include=<chrom>-<pos>` that its
 * Top hits and Phenotypes pages linked every hit's gene to. The gene page opens the
 * regional plot of THAT phenotype and widens the window to contain the variant.
 *
 * Built from the gene page's own state, so the keys it reads and the keys written here are
 * one list. It does not go through `buildGeneSelectionHref`, which throws on a symbol it
 * finds unsafe: a link in a table of hits must not be able to take the table down.
 */
export function geneRegionHref(
  gene: string,
  context: Readonly<{ trait: string; ancestry: Ancestry; focus?: string | null }>,
): string {
  return buildVisualizationHref(
    `/gene/${encodeURIComponent(gene)}`,
    serializeGeneLocusState({ trait: context.trait, ancestry: context.ancestry, focus: context.focus ?? null }),
    GENE_LOCUS_SEARCH_PARAMS,
  );
}
