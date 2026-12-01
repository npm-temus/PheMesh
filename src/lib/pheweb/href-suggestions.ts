import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { RegionWindow } from "@/lib/genomics/region-window";
import { regionHref } from "@/lib/genomics/region-href";
import type { LocusQuery } from "@/lib/genomics/locus-query";
import {
  VARIANT_FLANK_BP, clampToChromosome, flankWindow, limitSpan, parseRegionLoose, regionString, spanOf,
} from "@/lib/genomics/region-window";
import { createAncestryLookup, type Ancestry, type AncestryLookup } from "@/lib/ancestry";
import { MAX_REGION_SPAN } from "@/lib/constants";
import { getPValueDisplayParts } from "@/lib/pvalues";
import type { Suggestion } from "@/lib/search-kinds";
import { traitHaystack, wordMatcher } from "@/lib/search-text";

import type { PhewebCatalog, PhewebTopHit, PhewebTrait } from "./catalog";

/**
 * The suggestions that carry their own destination: a domain opens the phenotype
 * list filtered to it, a locus opens a regional plot. The others (a phenotype, gene
 * or variant) are named by their `value` and routed by the search box.
 *
 * Pure, over the catalog handed in, so a test can give it three rows. Nothing here
 * reads an association file: a position is answered from the 1,356 top hits the
 * catalog already holds (a tabix read per phenotype is about a second for a 1 Mb
 * window and would evict every cached reader), which is also why a locus only ever
 * offers phenotypes that have a top hit in it, or the one fallback row.
 */
export type SuggestionCatalog = Pick<PhewebCatalog, "traits" | "topHits" | "byTrait" | "categories" | "ancestries">;

/** One row per phenotype, strongest first; more is a list nobody reads. */
export const LOCUS_ROW_LIMIT = 5;

const AUTOSOMES = new Set(Array.from({ length: 22 }, (_, index) => String(index + 1)));
const integer = new Intl.NumberFormat("en-US");

/**
 * Where a domain goes. `/phenotypes?cat=` matches the name exactly and case-sensitively
 * and silently drops one it does not know -- which makes the page list EVERYTHING -- and
 * it splits the value on commas, so a name containing one cannot be expressed and is sent
 * to the text search instead, which matches the category word by word.
 */
export function domainHref(category: string): string {
  return category.includes(",")
    ? `/phenotypes?q=${encodeURIComponent(category)}`
    : `/phenotypes?cat=${encodeURIComponent(category)}`;
}

export function domainSuggestions(catalog: SuggestionCatalog, query: string): Suggestion[] {
  const matches = wordMatcher(query, (category: string) => category);
  const rows: Suggestion[] = [];
  for (const category of catalog.categories.keys()) {
    if (!matches(category)) continue;
    // The map counts series (36 for Anthropometry); a reader means phenotypes (9).
    const phenotypes = catalog.traits.filter((trait) => trait.category === category).length;
    rows.push({
      kind: "domain",
      value: category,
      label: category,
      extra: `${phenotypes} phenotype${phenotypes === 1 ? "" : "s"}`,
      href: domainHref(category),
    });
  }
  return rows;
}

function pText(pval: number): string {
  const parts = getPValueDisplayParts(pval);
  if (parts.kind === "scientific") return `p ${Number(parts.mantissa)}e${parts.exponent}`;
  // The cohort's strongest hit (HbA1c at HBB) is exactly 0: say "below", never `0e+0`.
  return parts.kind === "underflow" ? `p < 1e${parts.exponent}` : "p unavailable";
}

function windowText(window: RegionWindow): string {
  return `chr${window.chrom}:${integer.format(window.start)}-${integer.format(window.end)}`;
}

/**
 * The window the plot opens on for a request, and what to tell the reader if it is not
 * the request. The plot draws at most 500 kb, counted inclusively.
 *
 *  - Up to that: the request, widened to the plot's 1 kb floor if it is a sliver.
 *    `48.0-48.5Mb` is 500,001 bases counted that way; one base off the end is plainly
 *    what was meant, and the region page would otherwise announce it had been cut.
 *  - Wider: 500 kb around the strongest hit, or the middle of the request when there
 *    is none. Not `shiftToContain`, which would leave the hit at the plot's edge.
 *
 * Either way it stays on its chromosome.
 */
function shownWindow(requested: RegionWindow, hitPos: number | null, build: GenomeBuild): { window: RegionWindow; note: string | null } {
  const span = spanOf(requested);
  if (span <= MAX_REGION_SPAN + 1) {
    const fitted = span === MAX_REGION_SPAN + 1 ? { ...requested, end: requested.end - 1 } : requested;
    return { window: clampToChromosome(limitSpan(fitted, build), build), note: null };
  }
  const centre = hitPos ?? Math.round((requested.start + requested.end) / 2);
  const half = MAX_REGION_SPAN / 2;
  return {
    window: clampToChromosome({ chrom: requested.chrom, start: centre - (half - 1), end: centre + half }, build),
    note: hitPos === null ? "middle 500 kb" : "500 kb around the hit",
  };
}

function locusRow(
  trait: PhewebTrait,
  ancestry: Ancestry,
  hit: PhewebTopHit | null,
  requested: RegionWindow,
  locus: LocusQuery,
  ancestries: AncestryLookup,
  build: GenomeBuild,
): Suggestion | null {
  const shown = shownWindow(requested, hit?.pos ?? null, build);
  const { window } = shown;
  // The region page 404s a window it cannot parse, so a row that would lead there is not offered.
  if (parseRegionLoose(regionString(window)) === null) return null;
  const focus = hit !== null && hit.pos >= window.start && hit.pos <= window.end ? hit.variantId : null;

  const where = locus.position === null
    ? windowText(window)
    : `chr${locus.chrom}:${integer.format(locus.position)} ± ${VARIANT_FLANK_BP / 1000} kb`;
  const genes = hit === null ? "" : hit.nearestGenes.slice(0, 2).join(", ");
  const detail = [
    where,
    shown.note,
    hit === null ? "no top hit in this window" : `${pText(hit.pval)} (${ancestries.label(hit.ancestry)})`,
    genes.length > 0 ? genes : null,
  ].filter((part): part is string => part !== null);

  return {
    kind: "locus",
    value: `${trait.trait}|${regionString(window)}`,
    // The name alone: the window goes first in the sublabel, where a narrow screen cuts the end and not the coordinates.
    label: trait.traitLabel,
    extra: detail.join(" · "),
    href: regionHref({ trait: trait.trait, ancestry, window, focus }),
  };
}

/**
 * With no hit in the window, the phenotype whose strongest signal anywhere is lowest, in that series' own
 * ancestry. `candidates` is never empty (the caller returned before), so there is always a first one to
 * fall back on when no series of any of them has a p-value: it, in its first ancestry.
 */
function strongestOverall(
  catalog: SuggestionCatalog,
  candidates: ReadonlyMap<string, PhewebTrait>,
): { trait: PhewebTrait; ancestry: Ancestry } {
  const [first] = candidates.values();
  let best: { trait: PhewebTrait; ancestry: Ancestry; pval: number } = {
    trait: first,
    ancestry: first.ancestries[0] ?? catalog.ancestries[0].id,
    pval: Number.POSITIVE_INFINITY,
  };
  for (const trait of candidates.values()) {
    for (const series of catalog.byTrait.get(trait.trait) ?? []) {
      const pval = series.best?.pval;
      if (pval !== undefined && pval < best.pval) best = { trait, ancestry: series.ancestry, pval };
    }
  }
  return best;
}

/**
 * The rows for a locus query: one regional plot per phenotype that has a top hit in the
 * window, strongest first, each opening in the stratum of ITS hit (BMI's strongest signal
 * at SLC24A5 is in Bangladesh, so that is where its row goes) with the hit selected.
 * With no phenotype named, every phenotype is a candidate; with words, only those whose
 * name, id or domain contain every word.
 *
 * The scan is over the window AS TYPED, not the window shown: a 1 Mb request is drawn as
 * 500 kb, and a hit in the half that is cut would otherwise vanish.
 *
 * No candidate, or a chromosome the release has no data for (every association file has
 * 1-22; X and Y get rows only if a hit sits there), is no rows at all, so Enter falls
 * back to the phenotype list's own text search.
 */
export function locusSuggestions(catalog: SuggestionCatalog, locus: LocusQuery, limit: number, build: GenomeBuild): Suggestion[] {
  const cap = Math.max(1, Math.min(LOCUS_ROW_LIMIT, Math.trunc(limit)));
  const requested: RegionWindow = locus.position === null
    ? { chrom: locus.chrom, start: locus.start, end: locus.end }
    : flankWindow(locus.chrom, locus.position, build);

  const matches = wordMatcher(locus.words, traitHaystack);
  const candidates = new Map<string, PhewebTrait>();
  for (const trait of catalog.traits) {
    if (matches(trait)) candidates.set(trait.trait, trait);
  }
  if (candidates.size === 0) return [];
  if (!AUTOSOMES.has(requested.chrom) && !catalog.topHits.some((hit) => hit.chrom === requested.chrom)) return [];

  const ancestries = createAncestryLookup(catalog.ancestries);
  const rows: Suggestion[] = [];
  const seen = new Set<string>();
  // `topHits` is sorted by p-value, so the first hit of a phenotype is its strongest.
  for (const hit of catalog.topHits) {
    if (hit.chrom !== requested.chrom || hit.pos < requested.start || hit.pos > requested.end) continue;
    const trait = candidates.get(hit.trait);
    if (trait === undefined || seen.has(hit.trait)) continue;
    seen.add(hit.trait);
    const row = locusRow(trait, hit.ancestry, hit, requested, locus, ancestries, build);
    if (row !== null) rows.push(row);
    if (rows.length >= cap) break;
  }
  if (rows.length > 0) return rows;

  const fallback = strongestOverall(catalog, candidates);
  const row = locusRow(fallback.trait, fallback.ancestry, null, requested, locus, ancestries, build);
  return row === null ? [] : [row];
}
