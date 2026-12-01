import "server-only";
import { publicDatasetContext } from "./dataset-context";

import { createAncestryLookup, type Ancestry, type AncestryInfo, type AncestryLookup } from "@/lib/ancestry";
import { traitHaystack, wordMatcher } from "@/lib/search-text";

import { getCatalog, type PhewebCatalog, type PhewebSeries, type PhewebTopHit } from "./catalog";
import { isNoValidRelease } from "./paths";

/**
 * In-memory phenotype catalog, top hits, and summary count queries.
 *
 * Catalog and top-hit summaries are compact enough to filter and sort directly
 * in memory with no external SQL query engine or connection pool.
 */

const SEARCH_MAX_PAGE = 100_000;

/**
 * Thousands-separated positions ("136,120,091") for the phenotype search text. The same text as
 * `pos.toLocaleString("en-US")`, from one formatter built once instead of one per phenotype searched.
 */
const POSITION_WITH_COMMAS = new Intl.NumberFormat("en-US");

export interface CatalogCounts {
  /** Distinct phenotypes, ignoring which strata they were analysed in. */
  traits: number;
  /** Distinct ancestry strata the catalog carries; a pooled stratum counts as one. */
  ancestries: number;
  /** Phenotype x ancestry series -- the row count of the catalog. */
  series: number;
}

/**
 * Lightweight catalog counts read solely from the in-memory catalog without
 * opening SQLite or scanning gene summary blobs.
 */
export function getCatalogCounts(): CatalogCounts {
  const selected = publicDatasetContext();
  if (selected) {
    return {
      traits: selected.catalog.traits.length,
      ancestries: selected.catalog.ancestries.length,
      series: selected.catalog.series.length,
    };
  }
  const catalog = getCatalog();
  return {
    traits: catalog.traits.length,
    ancestries: new Set(catalog.series.map((s) => s.ancestry)).size,
    series: catalog.series.length,
  };
}

/**
 * The domains, each with how many PHENOTYPES it holds. Not series: the list shows one row per
 * phenotype, so a count has to be the rows a selection gives (9 Anthropometry, not 36). It is
 * read off the same series that stands for each phenotype on the list, so a count and the
 * filter it sits beside cannot disagree.
 */
export function getCategories(): Array<{ category: string; count: number }> {
  const catalog = getCatalog();
  const order = catalog.ancestries.map((info) => info.id);
  const counts = new Map<string, number>();
  for (const rows of catalog.byTrait.values()) {
    const { category } = strongestSeries(rows, order);
    if (category !== null) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => a.category.localeCompare(b.category));
}

/**
 * Sort keys the catalog page offers.
 *
 * `num_samples`, `num_cases`, and `num_tested` are only exposed in the UI when
 * the active catalog actually supplies those counts.
 */
export const PHENO_SORT_KEYS = [
  "best_pval",
  "trait",
  "num_peaks",
  "num_samples",
  "num_cases",
  "num_tested",
] as const;
export type PhenoSortKey = (typeof PHENO_SORT_KEYS)[number];

export function isPhenoSortKey(value: string): value is PhenoSortKey {
  return (PHENO_SORT_KEYS as readonly string[]).includes(value);
}

export interface SearchPhenotypesParams {
  q?: string;
  categories?: readonly string[];
  sigOnly?: boolean;
  sortBy?: PhenoSortKey;
  page?: number;
  limit?: number;
}

function bestPvalOf(series: PhewebSeries): number {
  // A series with no best locus sorts last rather than first: `null` must not
  // read as "strongest possible".
  return series.best?.pval ?? Number.POSITIVE_INFINITY;
}

/** Effective total sample count for sorting: reported N, or cases + controls when both are supplied. */
function totalSamplesForSort(series: PhewebSeries): number | null {
  if (series.numSamples != null) return series.numSamples;
  if (series.numCases != null && series.numControls != null) {
    return series.numCases + series.numControls;
  }
  return series.numCases ?? series.numControls ?? null;
}

/** Lead-locus identifiers (variant coordinate, rsIDs, nearest genes) for phenotype table search. */
function leadLocusHaystack(series: PhewebSeries): string {
  const best = series.best;
  if (!best) return "";
  return [
    best.variantId,
    `${best.chrom}:${best.pos}`,
    `${best.chrom}:${POSITION_WITH_COMMAS.format(best.pos)}`,
    ...best.rsids,
    ...best.nearestGenes,
  ].join(" ");
}

/**
 * The series that stands for a phenotype on the list: the stratum whose best locus has the
 * lowest p-value. When two are equal (HbA1c is exactly 0 in both All-mega and Bangladesh) the
 * one earlier in `order` wins, which puts the pooled All-mega first in the sample release. A
 * stratum with no best locus ranks last, so a phenotype with none anywhere is shown by its
 * first stratum.
 *
 * ONE series, never the best p of one stratum beside the most loci of another: the row's
 * p-value, loci, variants tested and nearest gene, its gene links and the stratum it opens are
 * all this series', so a row cannot say "30 sig." and open a page that says 5, and cannot pass
 * "significant only" while its own chip reads 0.
 *
 * `order` is the registry's (`catalog.ancestries`), not the data file's, so a release that lists
 * Bangladesh first still ties to All-mega. `series` is never empty: the catalog makes a trait
 * from a series.
 */
export function strongestSeries(series: readonly PhewebSeries[], order: readonly Ancestry[]): PhewebSeries {
  let strongest = series[0];
  if (strongest === undefined) throw new RangeError("strongestSeries needs at least one series");
  for (const candidate of series) {
    const p = bestPvalOf(candidate);
    const strongestP = bestPvalOf(strongest);
    if (p < strongestP || (p === strongestP && order.indexOf(candidate.ancestry) < order.indexOf(strongest.ancestry))) {
      strongest = candidate;
    }
  }
  return strongest;
}

/**
 * The phenotype list: ONE row per phenotype, and the row is that phenotype's
 * `strongestSeries`, so ancestry is not a dimension of the list at all.
 *
 * `catalog` is a parameter, defaulting to the real one, so a test can hand in a few
 * phenotypes and see which stratum each is shown in; only `byTrait` and `ancestries` are read.
 */
export function searchPhenotypes(
  params: SearchPhenotypesParams,
  catalog: Pick<PhewebCatalog, "byTrait" | "ancestries"> = getCatalog(),
): { rows: PhewebSeries[]; total: number } {
  const {
    q = "", categories = [], sigOnly = false,
    sortBy = "best_pval", page = 1, limit = 25,
  } = params;

  const categorySet = new Set(categories);
  /* Every word of `q` must occur in the label, trait id, category (the domain),
     lead-locus metadata (variant coordinate, rsID, nearest gene), or the
     phenocode of ANY of the phenotype's strata, in any order: `anthropometry height`
     finds Body Height, `B_fan31` finds BMI, and `ABO` or `rs9411471` finds
     phenotypes led by that locus. */
  const matchesQuery = wordMatcher(
    q,
    ({ series, rows }: { series: PhewebSeries; rows: readonly PhewebSeries[] }) =>
      `${traitHaystack(series)} ${leadLocusHaystack(series)} ${rows.map((row) => row.phenocode).join(" ")}`,
  );

  const order = catalog.ancestries.map((info) => info.id);
  const matched: PhewebSeries[] = [];
  for (const rows of catalog.byTrait.values()) {
    const series = strongestSeries(rows, order);
    if (sigOnly && series.numPeaks <= 0) continue;
    if (categorySet.size > 0 && (series.category === null || !categorySet.has(series.category))) continue;
    if (matchesQuery({ series, rows })) matched.push(series);
  }

  // Ties break on label then trait id so paging is stable across requests --
  // an unstable sort here silently duplicates or drops rows between pages.
  const tiebreak = (a: PhewebSeries, b: PhewebSeries) =>
    a.traitLabel.localeCompare(b.traitLabel) || a.trait.localeCompare(b.trait);
  const sorted = matched.sort((a, b) => {
    switch (sortBy) {
      case "trait":
        return a.traitLabel.localeCompare(b.traitLabel) || tiebreak(a, b);
      case "num_peaks":
        return b.numPeaks - a.numPeaks || tiebreak(a, b);
      case "num_samples":
        return (totalSamplesForSort(b) ?? -1) - (totalSamplesForSort(a) ?? -1) || tiebreak(a, b);
      case "num_cases":
        return (
          (b.numCases ?? -1) - (a.numCases ?? -1) ||
          (totalSamplesForSort(b) ?? -1) - (totalSamplesForSort(a) ?? -1) ||
          tiebreak(a, b)
        );
      case "num_tested":
        return (b.numVariantsTested ?? -1) - (a.numVariantsTested ?? -1) || tiebreak(a, b);
      case "best_pval":
      default:
        return bestPvalOf(a) - bestPvalOf(b) || tiebreak(a, b);
    }
  });

  const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
  const safePage = Math.max(1, Math.min(SEARCH_MAX_PAGE, Math.trunc(page)));
  const start = (safePage - 1) * safeLimit;
  return { rows: sorted.slice(start, start + safeLimit), total: sorted.length };
}

/** All strata of one trait, in the registry's order. */
export function getTraitSeries(trait: string): PhewebSeries[] {
  const rows = getCatalog().byTrait.get(trait);
  return rows ? [...rows] : [];
}

const NUMERIC_PHENOCODE = /^(\d+)(?:\.(\d+))?$/;
const NEARBY_PHENOCODE_RADIUS = 5;

function parseNumericPhenocode(code: string): { major: number; minor: string | null } | null {
  const match = NUMERIC_PHENOCODE.exec(code.trim());
  if (!match) return null;
  const major = Number(match[1]);
  if (!Number.isSafeInteger(major)) return null;
  return { major, minor: match[2] ?? null };
}

function phenocodeFamilyProximity(
  selected: { major: number; minor: string | null } | null,
  candidate: { major: number; minor: string | null } | null,
): { tier: 0 | 1 | 2; distance: number } {
  if (!selected || !candidate) return { tier: 0, distance: Number.POSITIVE_INFINITY };
  const distance = Math.abs(candidate.major - selected.major);
  if (distance === 0) return { tier: 2, distance: 0 };
  if (distance <= NEARBY_PHENOCODE_RADIUS) return { tier: 1, distance };
  return { tier: 0, distance };
}

function collectSeriesGenes(
  series: PhewebSeries,
  topHitsByTrait: ReadonlyMap<string, readonly PhewebTopHit[]>,
): Set<string> {
  const genes = new Set<string>();
  const addAll = (list: readonly string[] | undefined) => {
    if (!list) return;
    for (const gene of list) {
      const normalized = gene.trim().toUpperCase();
      if (normalized) genes.add(normalized);
    }
  };
  addAll(series.best?.nearestGenes);
  const hits = topHitsByTrait.get(series.trait);
  if (hits) {
    for (const hit of hits) addAll(hit.nearestGenes);
  }
  return genes;
}

/**
 * Other traits in the selected series' category and ancestry, once per trait,
 * ranked by scientific relevance: phenocode family proximity (for numeric/dotted
 * codes), shared nearest genes across top hits, signal richness, then label.
 */
export function getRelatedTraits(
  trait: string,
  ancestry: Ancestry,
  limit = 8,
  catalog: Pick<PhewebCatalog, "byTrait" | "series" | "topHits"> = getCatalog(),
): PhewebSeries[] {
  const cap = Math.trunc(Math.max(0, limit));
  if (!(cap > 0)) return [];
  const selected = catalog.byTrait.get(trait)?.find((row) => row.ancestry === ancestry);
  if (!selected?.category) return [];

  // The catalog guarantees one series per (trait, ancestry), so restricting
  // ancestry also prevents listing the same trait once for every population.
  const candidates = catalog.series.filter(
    (row) => row.trait !== trait && row.ancestry === ancestry && row.category === selected.category,
  );
  if (candidates.length === 0) return [];

  const relevantTraits = new Set(candidates.map((row) => row.trait));
  relevantTraits.add(trait);
  const topHitsByTrait = new Map<string, PhewebTopHit[]>();
  for (const hit of catalog.topHits) {
    if (hit.ancestry !== ancestry || !relevantTraits.has(hit.trait)) continue;
    const list = topHitsByTrait.get(hit.trait);
    if (list) list.push(hit);
    else topHitsByTrait.set(hit.trait, [hit]);
  }

  const selectedCode = parseNumericPhenocode(selected.trait);
  const selectedGenes = collectSeriesGenes(selected, topHitsByTrait);

  const ranked = candidates.map((row) => {
    const { tier: familyTier, distance: codeDistance } = phenocodeFamilyProximity(
      selectedCode,
      parseNumericPhenocode(row.trait),
    );
    let sharedGenes = 0;
    if (selectedGenes.size > 0) {
      for (const gene of collectSeriesGenes(row, topHitsByTrait)) {
        if (selectedGenes.has(gene)) sharedGenes += 1;
      }
    }
    return {
      row,
      familyTier,
      codeDistance,
      sharedGenes,
      hasPeaks: row.numPeaks > 0 ? 1 : 0,
      numPeaks: row.numPeaks,
      bestPval: bestPvalOf(row),
    };
  });

  ranked.sort((a, b) => {
    const pvalDiff = a.bestPval === b.bestPval ? 0 : a.bestPval - b.bestPval;
    return (
      b.familyTier - a.familyTier ||
      b.sharedGenes - a.sharedGenes ||
      b.hasPeaks - a.hasPeaks ||
      b.numPeaks - a.numPeaks ||
      pvalDiff ||
      (a.familyTier > 0 ? a.codeDistance - b.codeDistance : 0) ||
      a.row.traitLabel.localeCompare(b.row.traitLabel) ||
      a.row.trait.localeCompare(b.row.trait)
    );
  });

  return ranked.slice(0, cap).map((entry) => entry.row);
}

/**
 * The top-hits table.
 *
 * `top_hits.json` holds 1,356 rows against a 1,000-row display cap, so the cap
 * genuinely truncates and the page must say so rather than implying it is the
 * complete set.
 */
export function getTopHits(limit: number): { rows: PhewebTopHit[]; total: number } {
  const all = getCatalog().topHits;
  return { rows: [...all].slice(0, Math.max(0, limit)), total: all.length };
}

/**
 * Top hits for EVERY stratum of one trait, read in a single pass. Each list holds
 * that stratum's hits in catalog order, capped at `limitPerAncestry`.
 *
 * The trait page needs the loci of the stratum on screen and the lead of each of
 * the others; filtering the whole array once per stratum would scan it four times.
 * Only a stratum with a hit is a key, so read it as `map.get(ancestry) ?? []`.
 */
export function getTraitTopLoci(trait: string, limitPerAncestry: number): Map<Ancestry, PhewebTopHit[]> {
  const byAncestry = new Map<Ancestry, PhewebTopHit[]>();
  // Truncated, as `slice` does with a fractional limit; a NaN limit gives nothing, as it does there.
  const cap = Math.trunc(Math.max(0, limitPerAncestry));
  if (!(cap > 0)) return byAncestry;
  for (const hit of getCatalog().topHits) {
    if (hit.trait !== trait) continue;
    const list = byAncestry.get(hit.ancestry);
    if (!list) byAncestry.set(hit.ancestry, [hit]);
    else if (list.length < cap) list.push(hit);
  }
  return byAncestry;
}

/**
 * The dataset publication identity or explicitly live operational fingerprint.
 * Per-result snapshot IDs provide the stronger query/export consistency check.
 */
export function getReleaseId(): string {
  return getCatalog().releaseId;
}

/**
 * The release's strata with their labels, colours and pooled flags: how a server
 * component names an ancestry. Throws `NO_VALID_RELEASE` like every other read of
 * the catalog. A client component gets the same list from `useAncestries()`.
 */
export function getAncestries(): AncestryLookup {
  return createAncestryLookup(getCatalog().ancestries);
}

export interface CoverageRange {
  readonly smallest: Readonly<{ ancestry: Ancestry; variants: number }>;
  readonly largest: Readonly<{ ancestry: Ancestry; variants: number }>;
  /** `largest / smallest`. */
  readonly fold: number;
}

/**
 * How unevenly the strata cover the genome: the series that tested the fewest
 * variants and the one that tested the most, across every phenotype. Null when
 * fewer than two series report a count, so there is nothing to compare. Read off
 * the catalog on each call (a pass over its series), not pinned.
 */
export function getCoverageRange(): CoverageRange | null {
  let smallest: CoverageRange["smallest"] | null = null;
  let largest: CoverageRange["largest"] | null = null;
  let reporting = 0;
  for (const series of getCatalog().series) {
    const variants = series.numVariantsTested;
    if (variants === null || variants <= 0) continue;
    reporting += 1;
    if (smallest === null || variants < smallest.variants) smallest = { ancestry: series.ancestry, variants };
    if (largest === null || variants > largest.variants) largest = { ancestry: series.ancestry, variants };
  }
  if (reporting < 2 || smallest === null || largest === null) return null;
  return { smallest, largest, fold: largest.variants / smallest.variants };
}

/**
 * The strata for the site layout to hand to client components. Never throws: with
 * no readable release there are none, and each page reports that for itself, so a
 * missing data tree must not take the layout (and with it the About page and the
 * error states) down. Anything else is logged and treated the same way: the page
 * that needed the catalog will surface the real failure.
 */
export function getAncestryInfos(): readonly AncestryInfo[] {
  try {
    return getCatalog().ancestries;
  } catch (error) {
    if (!isNoValidRelease(error)) console.error("[layout] the release's ancestries could not be read", error);
    return [];
  }
}
