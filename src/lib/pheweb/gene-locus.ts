import "server-only";
import { publicDatasetContext } from "./dataset-context";
import { publicGeneSource } from "./public-adapter";

import { type Ancestry } from "@/lib/constants";

import { getCatalog } from "./catalog";
import { resolveGene } from "./genes";
import { phenotypesForGene } from "./sqlite";

function isNoValidReleaseError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "NO_VALID_RELEASE";
}

/**
 * The gene page's source: gene coordinates plus its best association per
 * phenotype.
 *
 * Two files, joined on the gene symbol. `resources/genes-v37-hg38.bed` supplies
 * the coordinates and Ensembl id; `best-phenos-by-gene.sqlite3` supplies the
 * associations. The two are separately sourced, so a gene can be in one and not
 * the other — and those are genuinely different states the page must not
 * conflate:
 *
 *   - not in the BED and not in the associations -> `gene_not_found`
 *   - in the BED with no associations            -> `empty` (a real answer)
 *
 * The retired mart made these indistinguishable, so `empty` was unreachable.
 */

export type GeneLocusAnnotation = {
  gene_name: string;
  gene_id: string | null;
  chrom: string;
  start_pos: number;
  end_pos: number;
};

export type GeneLocusAssociationRow = Readonly<{
  trait: string;
  trait_label: string | null;
  ancestry: Ancestry;
  best_pval: number;
  /**
   * The lead variant, when one is known.
   *
   * `best_phenos_for_each_gene` names no variant, so this is joined from
   * `top_hits.json` where that gene has a top hit for the same phenocode. Most
   * genes have none — 1,014 of 19,405 appear in top hits at all — so this is
   * null far more often than not, and every consumer must handle that rather
   * than throw.
   */
  best_variant_id: string | null;
  beta: number | null;
  se: number | null;
  af: number | null;
  /** No VEP annotation exists in this drop. */
  consequence: string | null;
}>;

export type GeneLocusSourceResult =
  | { status: "ready"; gene: GeneLocusAnnotation | null; rows: readonly GeneLocusAssociationRow[]; exactCount: number }
  | { status: "empty"; gene: GeneLocusAnnotation | null }
  | { status: "gene_not_found" }
  | { status: "result_limit_exceeded"; limit: number; gene: GeneLocusAnnotation | null }
  | { status: "no_valid_release" | "source_invalid" | "query_timeout" | "unknown_failure" };

/** Rows one gene page will render before it refuses rather than truncate. */
const GENE_ROW_LIMIT = 200;

export function geneLocusSource(query: string): GeneLocusSourceResult {
  const selected = publicDatasetContext();
  if (selected) return publicGeneSource(selected);
  let resolution;
  try {
    resolution = resolveGene(query);
  } catch (error) {
    return { status: isNoValidReleaseError(error) ? "no_valid_release" : "source_invalid" };
  }

  let catalog;
  try {
    catalog = getCatalog();
  } catch (error) {
    if (isNoValidReleaseError(error)) return { status: "no_valid_release" };
    throw error;
  }
  // Look associations up under the CANONICAL symbol when an alias resolved, and
  // under the raw query otherwise, so an alias page still finds its results.
  const lookupName = resolution?.gene.name ?? query.trim();
  let entries;
  try {
    entries = phenotypesForGene(lookupName);
  } catch (error) {
    return { status: isNoValidReleaseError(error) ? "no_valid_release" : "source_invalid" };
  }

  const gene: GeneLocusAnnotation | null = resolution === null ? null : {
    gene_name: resolution.gene.name,
    gene_id: resolution.gene.geneId,
    chrom: resolution.gene.chrom,
    start_pos: resolution.gene.start,
    end_pos: resolution.gene.end,
  };

  const rows = rowsFrom(entries, lookupName, catalog);
  if (rows.length === 0) {
    return gene === null ? { status: "gene_not_found" } : { status: "empty", gene };
  }
  if (rows.length > GENE_ROW_LIMIT) {
    return { status: "result_limit_exceeded", limit: GENE_ROW_LIMIT, gene };
  }
  return { status: "ready", gene, rows, exactCount: rows.length };
}

function rowsFrom(
  entries: ReturnType<typeof phenotypesForGene>,
  geneName: string,
  catalog: ReturnType<typeof getCatalog>,
): readonly GeneLocusAssociationRow[] {
  /* Lead variants, where top_hits has one for this (gene, phenocode). Built
     once per page rather than searched per row. */
  const leadByPhenocode = new Map<string, string>();
  for (const hit of catalog.topHits) {
    if (!hit.nearestGenes.includes(geneName)) continue;
    // topHits is p-value sorted, so the first match is the strongest.
    if (!leadByPhenocode.has(hit.phenocode)) leadByPhenocode.set(hit.phenocode, hit.variantId);
  }

  const rows: GeneLocusAssociationRow[] = [];
  for (const entry of entries) {
    const series = catalog.byPhenocode.get(entry.phenocode);
    // A phenocode the catalog does not declare cannot be given an ancestry, and
    // a row with an unknown stratum is worse than an absent one.
    if (!series) continue;
    rows.push(Object.freeze({
      trait: series.trait,
      trait_label: entry.traitLabel ?? series.traitLabel,
      ancestry: series.ancestry,
      best_pval: entry.pval,
      best_variant_id: leadByPhenocode.get(entry.phenocode) ?? null,
      beta: entry.beta,
      se: entry.se,
      af: entry.af,
      consequence: null,
    }));
  }
  rows.sort((a, b) => a.best_pval - b.best_pval || a.trait.localeCompare(b.trait));
  return Object.freeze(rows);
}
