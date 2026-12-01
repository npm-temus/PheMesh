import type {
  QqFrame,
  QqModel,
  QqPlotPoint,
  QqSeriesModel,
  QqSourceDto,
  QqSourcePoint,
  QqTableRow,
} from "@/features/visualizations-next/phenotype/qq/contracts";
import { bandExcess, qqSeriesStats } from "@/features/visualizations-next/phenotype/qq/qq-series";
import { QQ_OVERALL_COLOR, QQ_STRATUM_COLORS } from "@/features/visualizations-next/phenotype/qq/qq-palette";
import { lambdaCaveat, type AncestryLookup } from "@/lib/ancestry";

/**
 * Below this many sampled ranks a series is not a quantile curve.
 *
 * The `[0, 0.005)` stratum supplies 2 / 4 / 31 / 28 points across this
 * release's four artifacts, and `drawn` (count > 0 && points.length > 0) let
 * every one of them through. A "curve" of two ranks would get its own 1.0×2.0
 * domain, its own identity line, its own rank axis over N = 2 and a
 * "confidence band" drawn from two Beta quantiles -- a picture of nothing,
 * rendered with the full apparatus of a result. Above this line the series gets
 * the apparatus; below it the marks are drawn and the apparatus is suppressed,
 * because the records are real and excluding them outright would lose data.
 */
const MIN_CURVE_RANKS = 100;

/**
 * THE FRAME, AT THE MANHATTAN'S COORDINATE DENSITY.
 *
 * This was 600×560 with `side = Math.min(width - 120, height - 80)` forcing a
 * 480×480 square panel, and the chart capped its stage at `max-w-[52rem]`.
 * Measured against the ~960 CSS px stage a workspace card actually leaves:
 *
 *   QQ         832 px / 600 units = 1.3867 CSS px per unit
 *   Manhattan  960 px / 1200 units = 0.8000
 *
 * so the QQ's `fontSize="10"` tick labels painted at 13.87 CSS px and its
 * `fontSize="12"` axis titles at 16.64 -- 116% and 139% of the 12 px body text
 * beneath them, where the Manhattan's are 73% and 80%. The chart's furniture
 * was larger than the page's prose. 1200 units against the same stage is
 * 0.8000 px per unit exactly, and below `md` the 900 px floor gives 0.7500,
 * again the Manhattan's own number.
 *
 * THE PANEL IS NO LONGER SQUARE, and that is a consequence rather than a
 * preference: px-per-unit is set by `frame.width` against the stage, so the
 * width is fixed at ~1200 by the complaint this fixes, while a square panel at
 * that width would need `height ≥ 1104` -- a 955 CSS px tall plot. Squareness
 * bought a steeper identity line and nothing else, and the axes have been
 * domain-decoupled since before this change, so the line was already not a 45°
 * diagonal. The two mitigations are in the chart: "Fit to band", which puts the
 * reference at ~23.7° on a strong-locus trait and ~23.4° on the null traits, and the
 * deviation projection, where the reference is horizontal by construction.
 */
function frameFor(width = 1200, height = 680): QqFrame {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 900 || height < 480) {
    throw new TypeError("QQ dimensions must be finite, at least 900 wide and 480 tall");
  }
  const frame = { width, height, left: 72, right: width - 24, top: 50, bottom: height - 62 };
  if (frame.right <= frame.left || frame.bottom <= frame.top) {
    throw new TypeError("QQ dimensions are too small for the scientific frame");
  }
  return frame;
}

function stratumLabel(min: number, max: number, includeMax: boolean): string {
  return `${min} ≤ folded AF ${includeMax ? "≤" : "<"} ${max}`;
}

/**
 * THE RECOMPUTED λGC, with the reported one beside it rather than instead of it.
 *
 * This read `source.lambda.reported ?? source.lambda.computed` and so preferred
 * the upstream figure, while every other surface that prints λGC under the same
 * label -- the phenotype page's details strip, ancestry tiles and About table --
 * shows `PhewebSeries.lambdaGC`, the median-quantile value the scan recomputes
 * (PheWeb's own `gc_lambda["0.5"]`, matched to 5 dp). The project's own policy
 * (README, "λ_GC is recomputed") is that the recomputed
 * value describes the variant set actually served while a reported `GC_lambda`
 * "may describe a different analysis set", so the one chart whose subject IS
 * genomic inflation was the only surface showing the number the documentation
 * calls unattested. Latent across this release only because
 * `gc_lambda_reported` is null for all four series; it activates on the first
 * real METAL output.
 *
 * The reported value is not discarded, but be precise about where it surfaces.
 * `summary` appends it as its own sentence, named as the upstream figure -- it
 * is provenance, not a second opinion on the same quantity. Of the two surfaces
 * that print this model's λ, only `qq-workspace.tsx` renders `summary`
 * verbatim (subtitle, facts row, figure caption); `qq-chart.tsx`'s in-SVG λ
 * badge reads `summary` only when the computed value is null, so on the
 * ordinary path the badge shows the recomputed figure alone.
 *
 * The POOLED stratum used to take an early return here that suppressed λ
 * entirely, on the grounds that METAL had pre-adjusted it. That assumed a
 * meta-analysis; this cohort's `All-mega` may instead be a single pooled
 * regression, where λ is a real measurement. Since the drop does not say which,
 * the value is computed and shown with `lambdaCaveat` appended -- annotating a
 * number we cannot fully interpret asserts less than hiding it.
 *
 * `parameters.lambda` is the unconditional carrier: it spreads the whole
 * triple -- computed, reported, median autosomal p -- into the export payload
 * unchanged, so the reported value is always in the CSV whatever the panel
 * chose to say.
 */
function lambdaSummary(source: QqSourceDto, ancestries: AncestryLookup): QqModel["lambda"] {
  const qualification = "Genomic-control values are descriptive and do not diagnose the cause of deviation.";
  const value = source.lambda.computed;
  const provenance = source.lambda.reported === null
    ? ""
    : ` Upstream-reported GC_lambda ${source.lambda.reported.toFixed(3)} is retained as provenance and may describe a different analysis set.`;
  // `QqSourceDto.ancestry` is a bare string; a stratum the release does not know
  // simply gets no caveat instead of throwing from inside a summary builder.
  const pooled = ancestries.has(source.ancestry) && ancestries.isPooled(source.ancestry)
    ? ` ${lambdaCaveat(ancestries, source.ancestry)}`
    : "";
  return {
    value,
    summary: (value === null
      ? "A recomputed autosomal λGC was not supplied."
      : `Autosomal genomic inflation λGC ${value.toFixed(3)}, recomputed from the autosomal variants served.`) + provenance + pooled,
    qualification,
  };
}

const nice = (value: number) => Math.ceil(value * 1.05 * 2) / 2;

/**
 * One series' geometry, from its own points and nothing else.
 *
 * TWO DOMAINS, SPLIT BY AXIS, AND NOW ALSO BY SERIES.
 *
 * By axis: `lowerQ`/`upperQ` are the interval around an OBSERVED value, so
 * feeding them into the x domain stretches the expected axis by a quantity that
 * is never plotted on it -- they alone force an x floor of ~9.5 at this
 * release's N, so even a perfectly null trait could use only 78% of the axis.
 * And one shared domain let a single strong association set BOTH axes: measured
 * on a strong-locus trait, expected tops out at 7.386 and observed at 32.06, so the
 * whole x range of the data occupied 21.7% of the frame.
 *
 * By series: one domain across all five series let a strong association in the
 * common band set the y axis for the rare band, whose own null tops out at 8.0.
 * Measured on a strong-locus trait the five domains are 8/34, 1/2, 6.5/8, 7.5/8.5 and
 * 8/34 -- one shared 8/34 wasted three quarters of the axis on four of them.
 */
function buildSeries(
  id: string,
  kind: QqSeriesModel["kind"],
  label: string,
  count: number,
  color: string,
  frame: QqFrame,
  points: readonly QqSourcePoint[],
): QqSeriesModel {
  /* Reduced, not spread. `Math.max(1, ...array)` passes every element as a call
     argument; that is safe at 345 ranks and would throw `RangeError: too many
     arguments` if `max_points` were raised by an order of magnitude, which is a
     release-parameter change rather than a code change and would fail nowhere
     near here. */
  let expectedMax = 1;
  let observedMax = 1;
  let deviationLow = 0;
  let deviationHigh = 0;
  let expectedAscending = true;
  let expectedDescending = true;
  let ranksAscending = true;
  let prevExpected = Number.NEGATIVE_INFINITY;
  let prevExpectedDesc = Number.POSITIVE_INFINITY;
  let prevRank = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    if (point.expectedQ > expectedMax) expectedMax = point.expectedQ;
    if (point.observedQ > observedMax) observedMax = point.observedQ;
    if (point.lowerQ > observedMax) observedMax = point.lowerQ;
    if (point.upperQ > observedMax) observedMax = point.upperQ;
    /* The deviation domain covers the BAND as well as the observations, or a
       null series would open with its own interval running off both edges. */
    const dObs = point.observedQ - point.expectedQ;
    const dLow = point.lowerQ - point.expectedQ;
    const dHigh = point.upperQ - point.expectedQ;
    if (dObs < deviationLow) deviationLow = dObs;
    if (dLow < deviationLow) deviationLow = dLow;
    if (dHigh < deviationLow) deviationLow = dHigh;
    if (dObs > deviationHigh) deviationHigh = dObs;
    if (dLow > deviationHigh) deviationHigh = dLow;
    if (dHigh > deviationHigh) deviationHigh = dHigh;
    if (point.expectedQ < prevExpected) expectedAscending = false;
    if (point.expectedQ > prevExpectedDesc) expectedDescending = false;
    if (point.rank < prevRank) ranksAscending = false;
    prevExpected = point.expectedQ;
    prevExpectedDesc = point.expectedQ;
    prevRank = point.rank;
  }
  if (!Number.isFinite(expectedMax) || !Number.isFinite(observedMax)) {
    throw new TypeError("QQ source geometry must be finite");
  }
  const domain = { x: nice(expectedMax), y: nice(observedMax) };
  const width = frame.right - frame.left;
  const xOf = (q: number) =>
    frame.left + (Math.max(0, Math.min(domain.x, q)) / domain.x) * width;

  const plotted: QqPlotPoint[] = points.map((point) => ({
    ...point,
    id: `${id}:${point.rank}`,
    seriesId: id,
    seriesLabel: label,
    x: xOf(point.expectedQ),
    color,
  }));
  if (plotted.some((point) => !Number.isFinite(point.x))) {
    throw new TypeError("QQ model emitted non-finite geometry");
  }

  const envelopeSource = expectedAscending
    ? points
    : expectedDescending
      ? [...points].reverse()
      : [...points].sort((left, right) => left.expectedQ - right.expectedQ);
  const envelope = envelopeSource.map((point) => ({
    rank: point.rank,
    expectedQ: point.expectedQ,
    lowerQ: point.lowerQ,
    upperQ: point.upperQ,
  }));

  const sortedRanks = points.map((point) => point.rank);
  if (!ranksAscending) sortedRanks.sort((left, right) => left - right);

  const curve = points.length >= MIN_CURVE_RANKS;
  return {
    id,
    kind,
    label,
    count,
    color,
    supplied: points.length > 0,
    curve,
    disabledReason: points.length === 0 ? "source supplied none" : null,
    domain,
    /* Padded by a tenth of a unit on each side so a series whose extreme
       observation defines the domain is not drawn on the frame edge. */
    deviationDomain: { low: deviationLow - 0.1, high: deviationHigh + 0.1 },
    /* y = x, drawn to wherever the narrower domain runs out. Corner-to-corner
       was only the identity line while the two axes shared a scale; with
       separate domains it would be a line the data does not satisfy. */
    identity: { q0: 0 as const, q1: Math.min(domain.x, domain.y) },
    envelope,
    points: plotted,
    sortedRanks,
    stats: qqSeriesStats(points),
  };
}

function rows(series: QqSeriesModel): QqTableRow[] {
  return series.points.map((point) => ({
    id: point.id,
    seriesId: series.id,
    seriesLabel: series.label,
    associationId: point.associationId,
    rank: point.rank,
    pval: point.pval,
    expectedQ: point.expectedQ,
    observedQ: point.observedQ,
    lowerQ: point.lowerQ,
    upperQ: point.upperQ,
    bandExcess: bandExcess(point),
  }));
}

/**
 * Whether the artifact really does rank each stratum against its own null.
 *
 * Recomputed rather than assumed: `expected_q` must equal
 * `-log10((rank - 0.5) / count)` for the STRATUM's own count. Across
 * a reference multi-ancestry GWAS release every stratum matches to 8.9e-16 while the
 * same ranks against the all-MAF count differ by up to 6.78, so the per-series
 * bands this model draws are the ones the source actually supplied.
 *
 * If a future generation ranks strata against the pooled null, this goes false
 * and the chart prints the caveat instead of silently drawing five panels whose
 * bands do not describe them.
 */
function verifyPerSeriesNulls(source: QqSourceDto): boolean {
  /* The BOUNDS are checked as well as the quantiles, because the sentence this
     gates is about the interval. Recomputing a Beta quantile here would be a
     statistics library in a render path; what is checked instead is the
     necessary condition that a per-series bound cannot equal the pooled one at
     the same rank when the two counts differ -- which is exactly the regression
     a future generation ranking strata against the pooled null would cause. */
  const overallByRank = new Map(source.overall.points.map((point) => [point.rank, point]));
  for (const stratum of source.strata) {
    if (stratum.points.length === 0 || stratum.count <= 0) continue;
    for (const point of stratum.points) {
      if (point.rank <= 0.5) return false;
      const expected = Math.log10(stratum.count) - Math.log10(point.rank - 0.5);
      if (Math.abs(expected - point.expectedQ) > 1e-6) return false;
      if (stratum.count === source.overall.count) continue;
      const pooled = overallByRank.get(point.rank);
      if (!pooled) continue;
      if (
        Math.abs(pooled.lowerQ - point.lowerQ) < 1e-9 &&
        Math.abs(pooled.upperQ - point.upperQ) < 1e-9
      ) return false;
    }
  }
  return true;
}

/**
 * `ancestries` is required, not defaulted: it decides whether a pooled stratum's λ carries its
 * caveat, and a caller that forgot it would drop the caveat without any sign it had.
 */
export function buildQqModel(
  source: QqSourceDto,
  ancestries: AncestryLookup,
  options: { width?: number; height?: number } = {},
): QqModel {
  const frame = frameFor(options.width, options.height);
  if (source.overall.points.length === 0) throw new TypeError("QQ source must supply all-MAF points");

  const overall = buildSeries(
    "all-maf",
    "all-maf",
    "All AF",
    source.overall.count,
    QQ_OVERALL_COLOR,
    frame,
    source.overall.points,
  );
  const strata = source.strata.map((stratum, index) =>
    buildSeries(
      `maf-${stratum.min}-${stratum.max}-${stratum.includeMax ? "closed" : "open"}`,
      "stratum",
      stratumLabel(stratum.min, stratum.max, stratum.includeMax),
      stratum.count,
      QQ_STRATUM_COLORS[Math.min(index, QQ_STRATUM_COLORS.length - 1)],
      frame,
      stratum.points,
    ));
  const series = [overall, ...strata];

  return {
    trait: source.trait,
    ancestry: source.ancestry,
    parameters: {
      confidence: source.confidence,
      algorithmVersion: source.algorithmVersion,
      overallCount: source.overall.count,
      strata: source.strata.map(({ min, max, includeMax, count }) => ({ min, max, includeMax, count })),
      lambda: { ...source.lambda },
    },
    frame,
    confidence: source.confidence,
    series,
    /* What the ~345 drawn marks stand for. The artifact log-samples at most
       `max_points` ranks out of ~12.17 million association records, and the
       chart said so nowhere -- a reader counting dots was off by four orders of
       magnitude. */
    displayedRankCount: overall.points.length,
    perSeriesNullVerified: verifyPerSeriesNulls(source),
    tableRows: series.flatMap(rows),
    lambda: lambdaSummary(source, ancestries),
  };
}
