import plotContract from "./plots/contracts/plot-contract.json";
import { computedLambda } from "./plots/contracts/normal-quantile.mjs";

export const APP_TITLE = "PheMesh";

/* ------------------------------------------------------------------ thresholds
 * One module for every significance constant. The ETL and the UI must agree, so
 * anything that appears in both places lives here and nowhere else.
 * Values follow the upstream PheWeb threshold contract, not invented ad hoc.
 */

/** Genome-wide significant. Upstream hardcodes this in the Manhattan JS. */
export const GENOME_WIDE_SIG = plotContract.thresholds.genome_wide_p;
/** −log10(GENOME_WIDE_SIG): the height at which every plot draws the genome-wide line. */
export const GENOME_WIDE_Q = -Math.log10(GENOME_WIDE_SIG);
/** Manhattan peak detection opens at this p-value. */
export const PEAK_PVAL_THRESHOLD = plotContract.thresholds.peak_candidate_p;
/** A peak keeps extending while the next variant is within this distance. */
export const PEAK_SPRAWL_DIST = plotContract.peak.sprawl_bp;
/** Top-hits inclusion cutoff. */
export const TOP_HITS_PVAL_CUTOFF = plotContract.thresholds.top_hit_p;
/** Top-hits table cap. */
export const TOP_HITS_LIMIT = 1000;
/** Manhattan: individually-drawn variants, and peak representatives. */
export const MANHATTAN_NUM_UNBINNED = plotContract.manhattan.max_unbinned;
export const MANHATTAN_PEAK_MAX_COUNT = plotContract.manhattan.max_peaks;
/** Positional bin width for the Manhattan density layer. */
export const MANHATTAN_BIN_LENGTH = plotContract.manhattan.position_bin_bp;
/** LocusZoom's own cap, and the region-view ceiling. */
export const MAX_REGION_SPAN = 500_000;
/** Gene padding for a region view: 100 kb per side, total clamped to MAX_REGION_SPAN. */
export const GENE_PAD_BP = 100_000;

/** Genome build. Verified from gene coordinates and the fork's hg_build_number. */
export const GENOME_BUILD = plotContract.genome_build as "GRCh38";

/* ------------------------------------------------------------------- ancestry */
/**
 * Which strata exist, and how each is labelled, coloured and ordered, is a
 * property of the release, not of the code: it lives in `./ancestry.ts` and
 * reaches the app through `catalog.ancestries`. Only the type is re-exported
 * here, so the many modules that merely name an `Ancestry` keep one import.
 */
export type { Ancestry } from "./ancestry";

export function isGenomeWideSignificant(
  pval: number | null | undefined,
): boolean {
  return typeof pval === "number" && Number.isFinite(pval) &&
    pval >= 0 && pval <= GENOME_WIDE_SIG;
}

/* ----------------------------------------------------------------- chromosomes
 * Explicit order including the sex chromosomes. Do NOT derive the axis by
 * sorting observed keys numerically (upstream's pheno.js does, which silently
 * drops X/Y) and do NOT rely on lexicographic SQL ordering.
 */
export const CHROM_ORDER = plotContract.chromosomes.map(({ name }) => name) as unknown as readonly [
  "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17",
  "18", "19", "20", "21", "22", "X", "Y", "MT",
];

export function chromRank(chrom: string): number {
  const i = (CHROM_ORDER as readonly string[]).indexOf(chrom);
  return i === -1 ? CHROM_ORDER.length : i;
}

/** GRCh38 reference lengths. Manhattan panel widths must come from these, not
 *  from observed min/max position — otherwise a sparse chromosome renders narrow. */
export const CHROM_LENGTHS: Record<string, number> = Object.fromEntries(
  plotContract.chromosomes.map(({ name, length }) => [name, length]),
);

/** Chromosome aliases applied at ingest. */
export function normalizeChrom(raw: string): string {
  const c = raw.replace(/^chr/i, "").toUpperCase();
  if (c === "23") return "X";
  if (c === "24") return "Y";
  if (c === "25" || c === "M") return "MT";
  return c;
}

/* ------------------------------------------------------------------- p-values */

/**
 * λ_GC from the median autosomal p-value of the variant set actually being served.
 *
 * Deliberately recomputed via `computedLambda` rather than reusing an optional
 * reported `GC_lambda`, which may describe a different upstream analysis set.
 *
 * Note: for a pooled stratum (`pooled` in `AncestryInfo`) the upstream analysis may
 * already have corrected for genomic inflation, in which case λ is ≈1 by
 * construction and is not evidence of anything. Callers ANNOTATE it with
 * `lambdaCaveat` rather than suppressing it -- the summary files do not state
 * whether a pooled stratum is a meta-analysis or a pooled regression, and
 * hiding a number we cannot interpret is worse than showing it with its caveat.
 *
 * Do NOT source this from `phenotypes.json`'s `gc_lambda_hundred`. Despite the
 * name, that field is λ at the 0.01 quantile (`qq/<code>.json`'s
 * `overall.gc_lambda["0.01"]`), whereas median λ_GC corresponds to `["0.5"]`
 * and the two can diverge substantially.
 */
export function lambdaGC(medianPval: number | null): number | null {
  return computedLambda(medianPval);
}

/** The −log10(p) a p of zero is plotted at, and the cap on every −log10(p): LocusZoom's `neglog10_or_323` convention. */
export const P_VALUE_FLOOR_Q = 323;

/** -log10(p) with a finite floor, so p=0 plots near the top instead of at +∞. */
export function negLog10(p: number | null): number | null {
  if (p == null || !Number.isFinite(p) || p < 0 || p > 1) return null;
  if (p === 0) return P_VALUE_FLOOR_Q; // matches LocusZoom's neglog10_or_323 convention
  const score = -Math.log10(p);
  if (!Number.isFinite(score)) return null;
  return score === 0 ? 0 : Math.min(P_VALUE_FLOOR_Q, score);
}
