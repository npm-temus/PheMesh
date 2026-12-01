import type {
  QqFrame,
  QqProjection,
  QqSeriesModel,
} from "@/features/visualizations-next/phenotype/qq/contracts";
import { linearTicks, type LinearTick } from "@/features/visualizations-next/plot-ticks";
import {
  clampViewport,
  fullViewport,
  isFullViewport,
  type PlotViewport,
} from "@/features/visualizations-next/plot-viewport";

/**
 * The QQ plot's coordinate system, and the inverses the chart is built on.
 *
 * TWO linear ramps, one per axis, PER SERIES. They used to be one shared pair --
 * the shape a textbook QQ has, where equal units on both axes put the identity
 * line at 45° and a reader judges deviation as distance from it. That does not
 * survive contact with real data: on a strong-locus trait expected tops out at 7.4
 * and observed at 32.1, so one shared domain spent 78% of the x axis on range
 * the expected quantiles never reach, and one domain shared ACROSS SERIES let
 * the common-MAF band's strongest association set the axis for the rare band,
 * whose own null ends at 8.0.
 *
 * The y ramp is a RANGE (`domainYLow`..`domainYHigh`) rather than a ceiling,
 * because the chart draws two projections: observed quantiles, which start at
 * zero, and observed − expected, which is signed. The quantile projection
 * passes `domainYLow = 0`, so its arithmetic is byte-identical to the single
 * ceiling this replaced.
 *
 * AXIS BREAK -- CHECKED AND REJECTED. `axis-break.ts` triggers at q = 40 and
 * the largest QQ y domain in this release is 34, so the shared break never
 * fires; lowering the trigger for the QQ alone would be a second, disagreeing
 * convention, which that module's own header forbids.
 */
export type QqScale = {
  left: number;
  bottom: number;
  width: number;
  height: number;
  /** Expected-quantile domain, from this series' expectedQ alone. */
  domainX: number;
  /** Bottom of the vertical domain: 0 in quantile mode, signed in deviation. */
  domainYLow: number;
  domainYHigh: number;
};

export function qqScale(
  frame: QqFrame,
  series: QqSeriesModel,
  projection: QqProjection,
): QqScale {
  return {
    left: frame.left,
    bottom: frame.bottom,
    width: frame.right - frame.left,
    height: frame.bottom - frame.top,
    domainX: series.domain.x,
    domainYLow: projection === "deviation" ? series.deviationDomain.low : 0,
    domainYHigh: projection === "deviation" ? series.deviationDomain.high : series.domain.y,
  };
}

const clamp = (value: number, low: number, high: number): number =>
  value < low ? low : value > high ? high : value;

/** Matches `buildSeries`'s `xOf` exactly, clamping included. */
export function xOfExpected(scale: QqScale, q: number): number {
  return scale.left + (clamp(q, 0, scale.domainX) / scale.domainX) * scale.width;
}

/** The vertical map, in whichever quantity the current projection plots. */
export function yOfValue(scale: QqScale, value: number): number {
  const span = scale.domainYHigh - scale.domainYLow;
  return scale.bottom - ((clamp(value, scale.domainYLow, scale.domainYHigh) - scale.domainYLow) / span) * scale.height;
}

export function expectedOfX(scale: QqScale, x: number): number {
  return ((x - scale.left) / scale.width) * scale.domainX;
}

export function valueOfY(scale: QqScale, y: number): number {
  const span = scale.domainYHigh - scale.domainYLow;
  return scale.domainYLow + ((scale.bottom - y) / scale.height) * span;
}

/**
 * THE RANK AXIS, AND WHY IT IS EXACT.
 *
 * `expected_q = -log10((rank - 0.5) / N)`, verified against every point of
 * every series in a reference multi-ancestry GWAS release to 8.9e-16. So the expected
 * axis IS a log-rank axis with a change of label, and the inverse below is
 * arithmetic rather than an estimate. This is what lets the chart say "the top
 * 1,204 of 12,153,630" instead of "expected 5.81 to 7.39", which is the form a
 * GWAS reader can act on.
 */
export function expectedOfRank(count: number, rank: number): number {
  return Math.log10(count) - Math.log10(rank - 0.5);
}

export function rankOfExpected(count: number, q: number): number {
  return 0.5 + count * 10 ** -q;
}

/** Decade stops inside the visible window, or a 1/2/5 fallback when zoomed
 *  past the point where two decades survive. */
export function rankAxisStops(
  scale: QqScale,
  viewport: PlotViewport,
  count: number,
): { rank: number; label: string; x: number }[] {
  const lowQ = expectedOfX(scale, viewport.x0);
  const highQ = expectedOfX(scale, viewport.x1);
  const lowRank = Math.max(1, rankOfExpected(count, highQ));
  const highRank = Math.min(count, rankOfExpected(count, lowQ));
  if (!(highRank > lowRank)) return [];

  const label = (rank: number): string => {
    if (rank >= 1e6) return `${rank / 1e6}M`;
    if (rank >= 1e3) return `${rank / 1e3}k`;
    return String(rank);
  };
  const collect = (multipliers: readonly number[]) => {
    const stops: { rank: number; label: string; x: number }[] = [];
    for (let power = 0; power <= 9; power += 1) {
      for (const multiplier of multipliers) {
        const rank = multiplier * 10 ** power;
        if (rank < lowRank || rank > highRank) continue;
        stops.push({ rank, label: label(rank), x: xOfExpected(scale, expectedOfRank(count, rank)) });
      }
    }
    return stops;
  };
  const decades = collect([1]);
  return decades.length >= 2 ? decades : collect([1, 2, 5]);
}

/** Where the cursor is, in the units the QQ is actually about. */
export type QqCursorReadout = {
  expected: number;
  observed: number;
  /** Observed − expected. The whole point of the plot. */
  deviation: number;
  /** The p-value the observed quantile corresponds to. */
  pValue: number;
  /** The rank the cursor's expected quantile stands for. */
  rank: number;
};

export function qqReadoutAt(
  scale: QqScale,
  projection: QqProjection,
  count: number,
  baseX: number,
  baseY: number,
): QqCursorReadout {
  const expected = expectedOfX(scale, baseX);
  const value = valueOfY(scale, baseY);
  const observed = projection === "deviation" ? expected + value : value;
  return {
    expected,
    observed,
    deviation: observed - expected,
    pValue: 10 ** -observed,
    rank: rankOfExpected(count, expected),
  };
}

/**
 * The strongest N ranks -- the part of a QQ plot anyone is actually reading.
 *
 * Replaces a `TAIL_FRACTION = 0.3` crop of the observed expected range. The
 * window now starts at an exact rank, which the artifact defines and a reader
 * can name; measured on a strong-locus trait the x span it produces (expected 5.087
 * to 7.386) is within a percentage point of what the fraction produced, so
 * nothing is lost and a magic number is.
 *
 * THE y WINDOW USES `observedQ` AND `upperQ`, NEVER `lowerQ`. Including the
 * lower bound dragged the floor below every point in the window: on
 * a strong-locus trait the lowest tail observation is 5.46 while the lowest `lowerQ`
 * is 5.06, so the bottom ~9% of a tail view carried nothing but the envelope's
 * lower edge. In the tail the question is whether a point has left the band
 * from ABOVE, so the upper edge must stay in frame beside it.
 */
export function viewportForTopRanks(
  frame: QqFrame,
  scale: QqScale,
  projection: QqProjection,
  series: QqSeriesModel,
  topN: number,
): PlotViewport {
  const points = series.points;
  if (points.length === 0) return fullViewport(frame);
  /* RANK <= topN, not "the first topN SAMPLED ranks".
     Indexing `sortedRanks` gave the 100th SAMPLED rank, which on a strong-locus trait
     is rank 826 -- so a control labelled "Top 100 ranks" cropped to ranks
     1-826 while its tooltip named a set eight times smaller than the window.
     The rank is the quantity the artifact defines and the reader reads. */
  const inTail = points.filter((point) => point.rank <= topN);
  if (inTail.length === 0) return fullViewport(frame);

  let expectedLow = Number.POSITIVE_INFINITY;
  let expectedHigh = Number.NEGATIVE_INFINITY;
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const point of inTail) {
    if (point.expectedQ < expectedLow) expectedLow = point.expectedQ;
    if (point.expectedQ > expectedHigh) expectedHigh = point.expectedQ;
    const observed = projection === "deviation" ? point.observedQ - point.expectedQ : point.observedQ;
    const upper = projection === "deviation" ? point.upperQ - point.expectedQ : point.upperQ;
    if (observed < low) low = observed;
    if (observed > high) high = observed;
    if (upper < low) low = upper;
    if (upper > high) high = upper;
  }
  const padX = Math.max((expectedHigh - expectedLow) * 0.06, expectedHigh * 0.01);
  const pad = Math.max(0.2, (high - low) * 0.08);
  return clampViewport(
    {
      x0: xOfExpected(scale, Math.max(0, expectedLow - padX)),
      x1: xOfExpected(scale, Math.min(scale.domainX, expectedHigh + padX)),
      y0: yOfValue(scale, Math.min(scale.domainYHigh, high + pad)),
      y1: yOfValue(scale, Math.max(scale.domainYLow, low - pad)),
    },
    frame,
  );
}

/** How much of the vertical domain a fit must reclaim before it is offered. */
const FIT_MIN_RECLAIM = 0.2;

/**
 * The window where this series' own interval and the genome-wide threshold
 * both end -- OFFERED, NEVER APPLIED.
 *
 * The default axis runs to the strongest single observation, which on a trait
 * with one strong locus is most of the frame showing nothing: on a strong-locus trait
 * the axis reaches 34 while the whole interval ends at 8.68. Rescaling that on
 * the reader's behalf would quietly hide the strongest result in the study, so
 * the control is explicit and the ranks it moves off the top are edge-marked
 * and counted.
 *
 * ONE-SIDED in quantile mode, for the reason transplanted from the tail window:
 * a floor taken from `lowerQ` puts the bottom of the view below every point in
 * it. The floor therefore stays at `frame.bottom`.
 */
/** The band's own extent in the deviation projection, which is NOT the axis. */
function deviationBand(series: QqSeriesModel): { low: number; high: number } {
  let low = 0;
  let high = 0;
  for (const entry of series.envelope) {
    const lower = entry.lowerQ - entry.expectedQ;
    const upper = entry.upperQ - entry.expectedQ;
    if (lower < low) low = lower;
    if (upper > high) high = upper;
  }
  return { low, high };
}

export function bandFitCeiling(
  projection: QqProjection,
  series: QqSeriesModel,
  genomeWideQ: number,
): number {
  /* THE BAND'S TOP, NOT `deviationDomain.high`.
     `deviationDomain` IS the deviation axis -- `qqScale` reads it as
     `domainYHigh` -- so returning it collapsed the availability test to
     `domainYHigh < domainYLow + 0.8 * span`, i.e. `0.2 * span < 0`, false for
     every series of every artifact. "Fit to band" was therefore permanently
     disabled in the one projection where it matters most: on a strong-locus trait
     the deviation axis runs to 25.5 because a single rank does, while the band
     ends at 1.30. */
  if (projection === "deviation") return deviationBand(series).high + 0.5;
  return Math.max(series.stats.maxUpperQ, genomeWideQ) * 1.08;
}

export function bandFitAvailable(
  scale: QqScale,
  projection: QqProjection,
  series: QqSeriesModel,
  genomeWideQ: number,
): boolean {
  if (!series.curve) return false;
  const ceiling = bandFitCeiling(projection, series, genomeWideQ);
  const span = scale.domainYHigh - scale.domainYLow;
  return ceiling < scale.domainYLow + span * (1 - FIT_MIN_RECLAIM);
}

export function viewportForBandFit(
  frame: QqFrame,
  scale: QqScale,
  viewport: PlotViewport,
  projection: QqProjection,
  series: QqSeriesModel,
  genomeWideQ: number,
): PlotViewport {
  const ceiling = bandFitCeiling(projection, series, genomeWideQ);
  const floor = projection === "deviation"
    ? Math.max(scale.domainYLow, deviationBand(series).low - 0.5)
    : scale.domainYLow;
  return clampViewport(
    { x0: viewport.x0, x1: viewport.x1, y0: yOfValue(scale, ceiling), y1: yOfValue(scale, floor) },
    frame,
  );
}

/** Default span fractions when zooming from full range to inspect a single rank. */
const FOCUS_X_SPAN_FRACTION = 0.35;
const FOCUS_Y_SPAN_FRACTION = 0.5;

/** Re-centre the current window on a point without changing its span, so a
 *  selection made in the table or from a landmark chip is actually visible. */
export function viewportForPoint(
  frame: QqFrame,
  viewport: PlotViewport,
  point: { x: number; y: number },
): PlotViewport {
  const halfWidth = (viewport.x1 - viewport.x0) / 2;
  const halfHeight = (viewport.y1 - viewport.y0) / 2;
  return clampViewport(
    {
      x0: point.x - halfWidth,
      x1: point.x + halfWidth,
      y0: point.y - halfHeight,
      y1: point.y + halfHeight,
    },
    frame,
  );
}

/**
 * Focus the view on a specific rank: when already zoomed, re-centres the active
 * window on the point (even if it is already near an edge inside the viewport);
 * when at full range, zooms into a centred window around the point so "Zoom to
 * landmark" and "Centre the view on this rank" are never silent no-ops.
 */
export function viewportForFocusPoint(
  frame: QqFrame,
  viewport: PlotViewport,
  point: { x: number; y: number },
): PlotViewport {
  if (!isFullViewport(viewport, frame)) {
    return viewportForPoint(frame, viewport, point);
  }
  const halfWidth = ((frame.right - frame.left) * FOCUS_X_SPAN_FRACTION) / 2;
  const halfHeight = ((frame.bottom - frame.top) * FOCUS_Y_SPAN_FRACTION) / 2;
  return clampViewport(
    {
      x0: point.x - halfWidth,
      x1: point.x + halfWidth,
      y0: point.y - halfHeight,
      y1: point.y + halfHeight,
    },
    frame,
  );
}

/**
 * Half a rendered pixel, in the units of the current projection.
 *
 * The interval verdict fires on 82.5-89.9% of marks, and most of those misses
 * are invisible: on a strong-locus trait the 472 "below the interval" marks miss by a
 * MEDIAN of 0.089 CSS px. The readout uses this to say so, rather than
 * reporting a departure the reader cannot see as though it were one they could.
 */
/** CSS px per viewBox unit at the design stage width -- the same 0.8000 the
 *  Manhattan renders at, and the number the frame was chosen to produce. */
const DESIGN_PX_PER_UNIT = 0.8;

export function visibleEpsilonQ(scale: QqScale, viewport: PlotViewport): number {
  const span = scale.domainYHigh - scale.domainYLow;
  /* q per base unit at this zoom, converted to q per rendered CSS px, halved.
     Full frame on a strong-locus trait: 34 q over 568 units at 0.8 px/unit gives
     0.037 q to half a pixel -- which is why the 472 marks missing their band by
     a median of 0.089 CSS px are reported as sub-pixel rather than as a finding. */
  const qPerBaseUnit = (span * (viewport.y1 - viewport.y0)) / (scale.height * scale.height);
  return (qPerBaseUnit / DESIGN_PX_PER_UNIT) * 0.5;
}

export type QqAxisTicks = { expected: LinearTick[]; value: LinearTick[] };

/**
 * Stops for the visible window on each axis.
 *
 * Round 1/2/5 stops from `plot-ticks.ts`, generated for whatever range is on
 * screen. The chart previously divided its one domain into a fixed six and
 * printed each stop to one decimal, which is only readable when the domain
 * happens to be a round multiple: a strong-locus trait was labelled 0.0, 6.8, 13.6,
 * 20.4, 27.2, 34.0 on BOTH axes.
 *
 * The two target counts differ because the plot rect is no longer square: 8
 * stops across 1,104 units is one per 110 CSS px, 6 across 568 is one per 76.
 */
export function qqTicks(scale: QqScale, viewport: PlotViewport): QqAxisTicks {
  return {
    expected: linearTicks(expectedOfX(scale, viewport.x0), expectedOfX(scale, viewport.x1), 8),
    value: linearTicks(valueOfY(scale, viewport.y1), valueOfY(scale, viewport.y0), 6),
  };
}

/**
 * A human label for the visible window, and the export provenance string.
 *
 * A PNG taken while zoomed, or in the deviation projection, must not carry
 * provenance implying the whole curve in quantile space; `render` states
 * 1200×680 and nothing else describes the window.
 */
export function describeQqViewport(
  frame: QqFrame,
  scale: QqScale,
  viewport: PlotViewport,
  projection: QqProjection,
): string {
  const axis = projection === "deviation" ? "deviation" : "observed";
  if (isFullViewport(viewport, frame)) return `full range · ${axis} view`;
  const expectedLow = expectedOfX(scale, viewport.x0);
  const expectedHigh = expectedOfX(scale, viewport.x1);
  const valueLow = valueOfY(scale, viewport.y1);
  const valueHigh = valueOfY(scale, viewport.y0);
  return (
    `expected ${expectedLow.toFixed(2)}-${expectedHigh.toFixed(2)}` +
    ` · ${axis} ${valueLow.toFixed(2)}-${valueHigh.toFixed(2)}`
  );
}

/**
 * Which side of the supplied interval a point falls on.
 *
 * Kept as the PER-POINT verdict, and it always travels with its signed
 * magnitude (`bandExcess` in `qq-series.ts`). It is never counted on any
 * surface -- see the counting invariant there.
 */
export function envelopeStatus(point: {
  observedQ: number;
  lowerQ: number;
  upperQ: number;
}): "above" | "below" | "inside" {
  if (point.observedQ > point.upperQ) return "above";
  if (point.observedQ < point.lowerQ) return "below";
  return "inside";
}
