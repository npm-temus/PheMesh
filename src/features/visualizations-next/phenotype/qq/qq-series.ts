import { GENOME_WIDE_P_VALUE } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type {
  QqSeriesModel,
  QqSeriesStats,
  QqSourcePoint,
} from "@/features/visualizations-next/phenotype/qq/contracts";

/**
 * What counts as a departure worth reporting, and the arithmetic behind every
 * number this workspace prints.
 *
 * Pure, no React, no pixels -- the chart, the readout, the table, the evidence
 * rail, the landmark chips and the export metadata all read their numbers from
 * here so they cannot disagree about what "outside the band" means.
 */

/**
 * THE COUNTING INVARIANT.
 *
 * Every COUNT displayed on any surface -- series chips, status line, landmark
 * chips, table filter, export metadata, live region -- is filtered by this
 * threshold. A raw `envelopeStatus` tally is never displayed anywhere.
 *
 * Why: the pointwise interval is a band around each order statistic, and the
 * order statistics of a sorted curve are strongly dependent, so a curve
 * wandering just outside it is the normal state rather than a finding. Measured
 * on a reference multi-ancestry GWAS release: 82.5% of a strong-locus trait's marks and 89.9%
 * of a second trait's fall outside their own bounds, and of the strong-locus trait's 1,118
 * such marks, 453 miss by under 0.25 rendered CSS px and the 472 "below" marks
 * miss by a MEDIAN of 0.089 px. On a null trait -- a trait with no
 * genome-wide locus at all -- 302 of 345 all-MAF ranks fall below their band.
 * Any surface that counts those at rest is lying before the reader touches it.
 *
 * 0.30 is log10(2): the observed p is at least twice as extreme as the bound
 * allows. It is a DISPLAY threshold calibrated on this release, NOT a test, and
 * the evidence rail says so in those words.
 */
export const MATERIAL_EXCESS_Q = 0.3;

/**
 * Below this a departure does not survive the four decimals every surface
 * prints, so it is reported as "inside" rather than as "−0.0000 under" -- a
 * departure the reader is told about and cannot see, in a chart whose whole
 * discipline is not doing that.
 */
export const DISPLAY_EXCESS_EPSILON = 5e-5;

/** The excess a surface should PRINT: exactly zero once it rounds to zero. */
export function displayExcess(excess: number): number {
  return Math.abs(excess) < DISPLAY_EXCESS_EPSILON ? 0 : excess;
}

/** A signed −log10(p) quantity as every QQ surface prints it: "+" or "−" (U+2212), then `digits` decimals. */
export function formatSignedQ(value: number, digits: number): string {
  return `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(digits)}`;
}

/** A band excess as words: "+0.4210 over" / "−0.0731 under". Callers print "inside" themselves when `displayExcess` is 0. */
export function excessPhrase(excess: number): string {
  return `${formatSignedQ(excess, 4)} ${excess > 0 ? "over" : "under"}`;
}

/**
 * The signed distance outside a rank's OWN interval, in −log10(p) units.
 *
 * Positive above the upper bound, negative below the lower bound, exactly zero
 * inside. This is the single definition; `envelopeStatus` is its sign.
 */
export function bandExcess(point: {
  observedQ: number;
  lowerQ: number;
  upperQ: number;
}): number {
  if (point.observedQ > point.upperQ) return point.observedQ - point.upperQ;
  if (point.observedQ < point.lowerQ) return point.observedQ - point.lowerQ;
  return 0;
}

/**
 * Series-level summaries.
 *
 * EVERY reduce is guarded on the empty array, and that is not defensive
 * habit: `createExportMetadata` runs DURING RENDER in `qq-workspace.tsx` and
 * `assertFiniteJson` throws on any non-finite number anywhere in
 * `scientificParameters`, so a single `Math.max(...[])` -- which is -Infinity --
 * takes down the whole QQ workspace rather than just the download. The
 * `[0, 0.005)` stratum supplies 2 to 31 ranks across this release's four
 * artifacts and the contract permits `count: 0`, so the empty case is reachable.
 */
export function qqSeriesStats(points: readonly QqSourcePoint[]): QqSeriesStats {
  let aboveMaterial = 0;
  let belowMaterial = 0;
  let maxExcess = 0;
  let minExcess = 0;
  let maxObservedQ = 0;
  let maxUpperQ = 0;
  let genomeWideRanks = 0;
  for (const point of points) {
    const excess = bandExcess(point);
    if (excess >= MATERIAL_EXCESS_Q) aboveMaterial += 1;
    if (excess <= -MATERIAL_EXCESS_Q) belowMaterial += 1;
    if (excess > maxExcess) maxExcess = excess;
    if (excess < minExcess) minExcess = excess;
    if (point.observedQ > maxObservedQ) maxObservedQ = point.observedQ;
    if (point.upperQ > maxUpperQ) maxUpperQ = point.upperQ;
    if (point.pval <= GENOME_WIDE_P_VALUE) genomeWideRanks += 1;
  }
  return {
    drawnRanks: points.length,
    aboveMaterial,
    belowMaterial,
    maxExcess,
    minExcess,
    maxObservedQ,
    maxUpperQ,
    genomeWideRanks,
  };
}

export type QqLandmark = {
  id: "strongest" | "above" | "below" | "deepest-significant";
  label: string;
  detail: string;
  pointId: string;
};

/**
 * One to four findings, or none -- the QQ's honest answer to the Manhattan's
 * locus navigator.
 *
 * A QQ has no chromosomes, so there are no loci to list. What it does have is a
 * small number of ranks a reader would actually want to look at, and each chip
 * both selects a rank and flies the plot to it, because a rank is a few pixels
 * on a 1,104-unit axis and "select it" without "show it to me" leaves the
 * reader looking at the same indistinguishable pixel.
 *
 * NOT rank decades and NOT departure "runs". Decades produce eight chips
 * reading "none outside" on every null trait -- and a null trait is exactly the
 * case `defaultPlotFor` routes to this plot. Runs package the contiguity of the
 * order statistics of a monotone sorted curve -- which is guaranteed by
 * construction -- as if it were a discovery.
 */
export function qqLandmarks(series: QqSeriesModel): QqLandmark[] {
  if (!series.curve || series.points.length === 0) return [];
  const landmarks: QqLandmark[] = [];
  const byRank = [...series.points].sort((left, right) => left.rank - right.rank);
  const strongest = byRank[0];
  landmarks.push({
    id: "strongest",
    label: "Strongest observed",
    detail: `rank ${strongest.rank.toLocaleString("en-US")} · observed ${strongest.observedQ.toFixed(2)}`,
    pointId: strongest.id,
  });

  let above: (typeof series.points)[number] | null = null;
  let below: (typeof series.points)[number] | null = null;
  let deepest: (typeof series.points)[number] | null = null;
  for (const point of series.points) {
    const excess = bandExcess(point);
    if (excess >= MATERIAL_EXCESS_Q && (above === null || excess > bandExcess(above))) above = point;
    if (excess <= -MATERIAL_EXCESS_Q && (below === null || excess < bandExcess(below))) below = point;
    if (point.pval <= GENOME_WIDE_P_VALUE && (deepest === null || point.rank > deepest.rank)) {
      deepest = point;
    }
  }
  if (above) {
    landmarks.push({
      id: "above",
      label: "Furthest above its band",
      detail: `rank ${above.rank.toLocaleString("en-US")} · +${bandExcess(above).toFixed(2)} over`,
      pointId: above.id,
    });
  }
  if (below) {
    landmarks.push({
      id: "below",
      label: "Furthest below its band",
      detail: `rank ${below.rank.toLocaleString("en-US")} · ${bandExcess(below).toFixed(2)} under`,
      pointId: below.id,
    });
  }
  if (deepest) {
    landmarks.push({
      id: "deepest-significant",
      label: "Deepest at p ≤ 5×10⁻⁸",
      detail: `rank ${deepest.rank.toLocaleString("en-US")} · ${series.stats.genomeWideRanks.toLocaleString("en-US")} sampled ranks at or below`,
      pointId: deepest.id,
    });
  }
  return landmarks;
}

/**
 * The absences, PRINTED AS FINDINGS rather than left as disabled buttons.
 *
 * "No sampled rank exceeds its interval" is the answer a null trait's reader
 * came for, and a greyed-out chip does not say it.
 */
export function qqLandmarkAbsences(series: QqSeriesModel): string[] {
  if (!series.curve) return [];
  const absences: string[] = [];
  if (series.stats.aboveMaterial === 0) {
    absences.push(
      `No sampled rank in this series exceeds its own interval by ${MATERIAL_EXCESS_Q.toFixed(2)} or more.`,
    );
  }
  if (series.stats.genomeWideRanks === 0) {
    absences.push("No sampled rank in this series reaches p ≤ 5×10⁻⁸.");
  }
  return absences;
}

/**
 * Which unsampled stretch a cursor fell into.
 *
 * The white space in a QQ plot is not aggregation and it is not absence -- it is
 * RANKS THAT WERE NOT DRAWN. The artifact log-samples at most 400 ranks out of
 * ~12.15 million records, and measured on a strong-locus trait the gap between
 * consecutive sampled ranks has a median of 447 and a maximum of 486,880, with
 * 152 of 344 gaps over 1,000. The readout used to answer "what is here?" with
 * "No supplied rank in reach." and stop, which is the same question the
 * Manhattan answers with its aggregated-tile readout.
 */
export function samplingGapAt(
  sortedRanks: readonly number[],
  rank: number,
): { low: number; high: number; missing: number } | null {
  if (sortedRanks.length < 2) return null;
  if (rank < sortedRanks[0]) return null;
  /* `high` is the next sampled rank STRICTLY ABOVE `rank`, so the LAST sampled
     rank returns null rather than naming itself as its own successor -- the
     evidence rail printed "next sampled rank 12,153,630 · 486,880 ranks not
     drawn" on the row that IS rank 12,153,630.
     Binary search for the bracketing pair: 345 ranks per series and one call
     per pointermove frame is cheap either way, but this is the inverse of an
     exactly-invertible axis and should not be an approximate scan. */
  if (rank >= sortedRanks[sortedRanks.length - 1]) return null;
  let low = 0;
  let high = sortedRanks.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (sortedRanks[middle] <= rank) low = middle;
    else high = middle;
  }
  const missing = Math.max(0, sortedRanks[high] - sortedRanks[low] - 1);
  return { low: sortedRanks[low], high: sortedRanks[high], missing };
}
