import { describe, expect, it } from "vitest";
import { buildQqModel } from "@/features/visualizations-next/phenotype/qq/qq-model";
import { qqFixtureSource, qqNullFixtureSource } from "@/features/visualizations-next/phenotype/qq/qq-fixture";
import {
  MATERIAL_EXCESS_Q,
  bandExcess,
  displayExcess,
  qqLandmarkAbsences,
  qqLandmarks,
  qqSeriesStats,
  samplingGapAt,
} from "@/features/visualizations-next/phenotype/qq/qq-series";
import { deriveQqRows } from "@/features/visualizations-next/phenotype/qq/qq-rows";
import {
  bandFitAvailable,
  bandFitCeiling,
  describeQqViewport,
  envelopeStatus,
  expectedOfRank,
  expectedOfX,
  qqReadoutAt,
  qqScale,
  qqTicks,
  rankAxisStops,
  rankOfExpected,
  valueOfY,
  viewportForBandFit,
  viewportForFocusPoint,
  viewportForPoint,
  viewportForTopRanks,
  visibleEpsilonQ,
  xOfExpected,
  yOfValue,
} from "@/features/visualizations-next/phenotype/qq/qq-viewport";
import {
  fullViewport,
  partitionByViewport,
  zoomViewport,
} from "@/features/visualizations-next/plot-viewport";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

/**
 * The maths, with no DOM in it.
 *
 * `qq-chart.test.tsx` covers what a reader touches. This covers what the chart
 * is built on: the frame, the per-series nulls, the two projections, the exact
 * rank axis, the viewport presets and the row derivation.
 */

const model = buildQqModel(qqFixtureSource(), SAMPLE_LOOKUP);
const nullModel = buildQqModel(qqNullFixtureSource(), SAMPLE_LOOKUP);
const frame = model.frame;
const allMaf = model.series[0];
const subThreshold = model.series[1];
const unsupplied = model.series[2];
const conservative = model.series[4];
const GENOME_WIDE_Q = -Math.log10(5e-8);

describe("qq frame", () => {
  it("renders at the Manhattan's coordinate density instead of 1.7x its text", () => {
    /* 1200 units against the ~960 CSS px stage a workspace card leaves is
       0.8000 px per unit, the Manhattan's own number. At the old 600x560 with
       its `max-w-[52rem]` cap it was 1.3867, which painted 10px tick labels at
       13.87 CSS px -- larger than the 12px prose beneath the plot. */
    expect(frame).toEqual({ width: 1200, height: 680, left: 72, right: 1176, top: 50, bottom: 618 });
  });

  it("refuses a frame too small to carry the scientific furniture", () => {
    expect(() => buildQqModel(qqFixtureSource(), SAMPLE_LOOKUP, { width: 600, height: 560 })).toThrow(TypeError);
    expect(() => buildQqModel(qqFixtureSource(), SAMPLE_LOOKUP, { width: 1200, height: 100 })).toThrow(TypeError);
    expect(() => buildQqModel(qqFixtureSource(), SAMPLE_LOOKUP, { width: Number.NaN })).toThrow(TypeError);
  });

  it("no longer forces a square panel out of the frame", () => {
    /* `side = Math.min(width - 120, height - 80)` put 20% of the viewBox into
       dead right margin AND guaranteed that the upper-left triangle -- which a
       monotone QQ curve cannot enter -- was half the plotting area. */
    expect(frame.right - frame.left).not.toBe(frame.bottom - frame.top);
    expect(frame.right - frame.left).toBe(1104);
  });
});

describe("qq per-series nulls", () => {
  it("gives every series its own domain, from its own points alone", () => {
    const domains = model.series.map((series) => `${series.domain.x}/${series.domain.y}`);
    expect(new Set(domains).size).toBeGreaterThan(1);
    /* One shared domain let a strong association in the common band set the
       axis for the rare band, whose own null ends far lower. */
    expect(allMaf.domain.y).toBeGreaterThan(conservative.domain.y);
  });

  it("sizes the x axis from expected quantiles ALONE", () => {
    /* `lowerQ`/`upperQ` are the interval around an OBSERVED value; feeding them
       into the x domain stretches the expected axis by a quantity never plotted
       on it, and they alone floor it at ~9.5 at this release's N. */
    const expectedMax = Math.max(...allMaf.points.map((point) => point.expectedQ));
    const upperMax = Math.max(...allMaf.points.map((point) => point.upperQ));
    expect(upperMax).toBeGreaterThan(expectedMax);
    expect(allMaf.domain.x).toBeLessThan(upperMax * 1.05 + 0.5);
    expect(allMaf.domain.x).toBeGreaterThanOrEqual(expectedMax);
  });

  it("catches a stratum given the POOLED interval, not only pooled quantiles", () => {
    /* The sentence this gates is about the INTERVAL, so checking only
       `expectedQ` would pass an artifact whose bounds were the all-MAF ones. */
    const source = qqFixtureSource();
    const pooled = new Map(source.overall.points.map((point) => [point.rank, point]));
    const damaged = {
      ...source,
      strata: source.strata.map((stratum, index) => index !== 3 ? stratum : {
        ...stratum,
        points: stratum.points.map((point) => {
          const overall = pooled.get(point.rank);
          return overall ? { ...point, lowerQ: overall.lowerQ, upperQ: overall.upperQ } : point;
        }),
      }),
    };
    expect(buildQqModel(damaged, SAMPLE_LOOKUP).perSeriesNullVerified).toBe(false);
  });

  it("verifies each stratum is ranked against its own record count", () => {
    /* The artifact really does supply five independent quantile plots -- this
       is what makes per-series bands honest rather than convenient. */
    expect(model.perSeriesNullVerified).toBe(true);
    expect(buildQqModel(qqFixtureSource({ breakStratumNull: true }), SAMPLE_LOOKUP).perSeriesNullVerified).toBe(false);
  });

  it("keeps the identity line on y = x rather than corner to corner", () => {
    expect(allMaf.identity.q0).toBe(0);
    expect(allMaf.identity.q1).toBe(Math.min(allMaf.domain.x, allMaf.domain.y));
  });

  it("marks a series with too few ranks as not a curve, and keeps it selectable", () => {
    /* A "curve" of three ranks would get its own identity line, its own rank
       axis over N = 3 and a band from three Beta quantiles -- a picture of
       nothing with the full apparatus of a result. */
    expect(subThreshold.supplied).toBe(true);
    expect(subThreshold.curve).toBe(false);
    expect(unsupplied.supplied).toBe(false);
    expect(unsupplied.disabledReason).toBe("source supplied none");
  });

  it("keeps `parameters` byte-compatible for the export route", () => {
    /* `app/api/visualizations/phenotype/export/route.ts` reads exactly these. */
    expect(Object.keys(model.parameters).sort()).toEqual(
      ["algorithmVersion", "confidence", "lambda", "overallCount", "strata"],
    );
    expect(model.parameters.strata[0]).toEqual({ min: 0, max: 0.005, includeMax: false, count: 3 });
  });
});

describe("qq scale", () => {
  const scale = qqScale(frame, allMaf, "quantile");

  it("is the exact inverse of the projection the model already used", () => {
    for (const point of allMaf.points.slice(0, 12)) {
      expect(expectedOfX(scale, xOfExpected(scale, point.expectedQ))).toBeCloseTo(point.expectedQ, 9);
      expect(valueOfY(scale, yOfValue(scale, point.observedQ))).toBeCloseTo(point.observedQ, 9);
      expect(xOfExpected(scale, point.expectedQ)).toBeCloseTo(point.x, 9);
    }
  });

  it("clamps rather than extrapolating outside the domain", () => {
    expect(xOfExpected(scale, scale.domainX * 5)).toBe(frame.right);
    expect(yOfValue(scale, -12)).toBe(frame.bottom);
  });

  it("plots a signed quantity in the deviation projection", () => {
    const deviation = qqScale(frame, allMaf, "deviation");
    expect(deviation.domainYLow).toBeLessThan(0);
    expect(deviation.domainYHigh).toBeGreaterThan(0);
    /* Zero is a real position on the axis, not the floor. */
    expect(yOfValue(deviation, 0)).toBeLessThan(frame.bottom);
    expect(yOfValue(deviation, 0)).toBeGreaterThan(frame.top);
  });

  it("reports the deviation and the rank the plot exists to show", () => {
    const point = allMaf.points[0];
    const readout = qqReadoutAt(scale, "quantile", allMaf.count, point.x, yOfValue(scale, point.observedQ));
    expect(readout.expected).toBeCloseTo(point.expectedQ, 6);
    expect(readout.observed).toBeCloseTo(point.observedQ, 6);
    expect(readout.deviation).toBeCloseTo(point.observedQ - point.expectedQ, 6);
    expect(readout.rank).toBeCloseTo(point.rank, 3);
  });

  it("recovers the same observed quantile through the deviation projection", () => {
    const deviation = qqScale(frame, allMaf, "deviation");
    const point = allMaf.points[0];
    const y = yOfValue(deviation, point.observedQ - point.expectedQ);
    const readout = qqReadoutAt(deviation, "deviation", allMaf.count, point.x, y);
    expect(readout.observed).toBeCloseTo(point.observedQ, 6);
  });
});

describe("qq rank axis", () => {
  const scale = qqScale(frame, allMaf, "quantile");

  it("inverts exactly, because expected_q IS a log-rank axis", () => {
    for (const rank of [1, 2, 100, 1_000, 50_000, allMaf.count]) {
      expect(rankOfExpected(allMaf.count, expectedOfRank(allMaf.count, rank))).toBeCloseTo(rank, 6);
    }
  });

  it("places decade stops inside the visible window", () => {
    const stops = rankAxisStops(scale, fullViewport(frame), allMaf.count);
    expect(stops.map((stop) => stop.label)).toEqual(["1", "10", "100", "1k", "10k", "100k"]);
    for (const stop of stops) {
      expect(stop.x).toBeGreaterThanOrEqual(frame.left - 1);
      expect(stop.x).toBeLessThanOrEqual(frame.right + 1);
    }
  });

  it("falls back to 1/2/5 stops when a zoom leaves fewer than two decades", () => {
    const window = {
      x0: xOfExpected(scale, expectedOfRank(allMaf.count, 90)),
      x1: xOfExpected(scale, expectedOfRank(allMaf.count, 12)),
      y0: frame.top,
      y1: frame.bottom,
    };
    const stops = rankAxisStops(scale, window, allMaf.count);
    expect(stops.length).toBeGreaterThanOrEqual(2);
    expect(stops.map((stop) => stop.rank)).toContain(20);
  });
});

describe("qq ticks", () => {
  const scale = qqScale(frame, allMaf, "quantile");

  it("produces round stops instead of sixths of the domain", () => {
    const ticks = qqTicks(scale, fullViewport(frame));
    for (const tick of [...ticks.expected, ...ticks.value]) {
      expect(Number(tick.label)).toBeCloseTo(tick.value, 6);
      expect(tick.value * 10).toBeCloseTo(Math.round(tick.value * 10), 6);
    }
  });

  it("subdivides a zoomed window rather than keeping whole-range stops", () => {
    const zoomed = zoomViewport(fullViewport(frame), frame, 0.2, { x: 600, y: 300 }, "both");
    const wide = qqTicks(scale, fullViewport(frame));
    const near = qqTicks(scale, zoomed);
    const step = (ticks: { value: number }[]) => ticks[1].value - ticks[0].value;
    expect(step(near.expected)).toBeLessThan(step(wide.expected));
  });
});

describe("qq viewport presets", () => {
  const scale = qqScale(frame, allMaf, "quantile");

  it("crops to RANK <= N, not to the Nth SAMPLED rank", () => {
    /* Indexing `sortedRanks` gave the 40th SAMPLED rank, which on a log-spaced
       curve is a far deeper true rank -- so a control labelled "Top 40" cropped
       to ranks 1..(the 40th sample) and its tooltip named a different set. */
    const window = viewportForTopRanks(frame, scale, "quantile", allMaf, 40);
    const lowExpected = expectedOfX(scale, window.x0);
    expect(allMaf.sortedRanks[39]).toBeGreaterThan(40);
    expect(lowExpected).toBeLessThan(expectedOfRank(allMaf.count, 40));
    expect(lowExpected).toBeGreaterThan(expectedOfRank(allMaf.count, 40) - 1);
    /* Every rank the label promised is in the window, and nothing far past it
       is. The window carries a 6% pad, so a rank just outside 40 can fall in
       it -- that is the pad, not the crop. */
    const inWindow = allMaf.points.filter((point) => point.x >= window.x0 && point.x <= window.x1);
    expect(allMaf.points.filter((point) => point.rank <= 40).every(
      (point) => point.x >= window.x0 && point.x <= window.x1,
    )).toBe(true);
    expect(inWindow.every((point) => point.rank < 100)).toBe(true);
  });

  it("offers the band fit in the DEVIATION projection, where the axis is not the band", () => {
    /* `bandFitCeiling` returned `deviationDomain.high`, which IS the deviation
       axis, so the availability test collapsed to `0.2 * span < 0` and the
       control was permanently disabled in the projection that needs it most:
       the axis runs to the strongest rank's deviation while the band ends near 1. */
    const deviation = qqScale(frame, allMaf, "deviation");
    const ceiling = bandFitCeiling("deviation", allMaf, GENOME_WIDE_Q);
    expect(ceiling).toBeLessThan(deviation.domainYHigh);
    expect(bandFitAvailable(deviation, "deviation", allMaf, GENOME_WIDE_Q)).toBe(true);
    const fitted = viewportForBandFit(frame, deviation, fullViewport(frame), "deviation", allMaf, GENOME_WIDE_Q);
    expect(valueOfY(deviation, fitted.y0)).toBeCloseTo(ceiling, 6);
    /* And it is still one-sided in the sense that matters: the window it
       produces is strictly inside the axis. */
    expect(fitted.y0).toBeGreaterThan(frame.top);
  });

  it("takes the tail's observed window from observedQ and upperQ, never lowerQ", () => {
    const window = viewportForTopRanks(frame, scale, "quantile", allMaf, 40);
    const inTail = allMaf.points.filter((point) => point.rank <= allMaf.sortedRanks[39]);
    const lowestObserved = Math.min(...inTail.map((point) => point.observedQ));
    const lowestLower = Math.min(...inTail.map((point) => point.lowerQ));
    expect(lowestLower).toBeLessThan(lowestObserved);
    /* The floor tracks the lowest OBSERVATION, not the lowest bound: on
       a strong-locus stratum the bound put the bottom ~9% of the view below every point
       in it, carrying nothing but the envelope's lower edge. */
    expect(valueOfY(scale, window.y1)).toBeGreaterThan(lowestLower - 0.6);
  });

  it("keeps the CI upper edge in frame when all top-N points lie well above the band", () => {
    const base = qqFixtureSource();
    const lifted = {
      ...base,
      overall: {
        ...base.overall,
        points: base.overall.points.map((point) =>
          point.rank <= 100
            ? { ...point, observedQ: point.upperQ + 4, pval: 10 ** -(point.upperQ + 4) }
            : point,
        ),
      },
    };
    const liftedSeries = buildQqModel(lifted, SAMPLE_LOOKUP).series[0];
    const inTail = liftedSeries.points.filter((point) => point.rank <= 100);

    const qScale = qqScale(frame, liftedSeries, "quantile");
    const qWindow = viewportForTopRanks(frame, qScale, "quantile", liftedSeries, 100);
    const minUpperQ = Math.min(...inTail.map((point) => point.upperQ));
    const minObservedQ = Math.min(...inTail.map((point) => point.observedQ));
    expect(minUpperQ).toBeLessThan(minObservedQ);
    expect(valueOfY(qScale, qWindow.y1)).toBeLessThanOrEqual(minUpperQ);

    const dScale = qqScale(frame, liftedSeries, "deviation");
    const dWindow = viewportForTopRanks(frame, dScale, "deviation", liftedSeries, 100);
    const minUpperDev = Math.min(...inTail.map((point) => point.upperQ - point.expectedQ));
    expect(valueOfY(dScale, dWindow.y1)).toBeLessThanOrEqual(minUpperDev);
  });

  it("focuses a point by zooming from full range and re-centring when already zoomed", () => {
    const target = { x: frame.left + 420, y: frame.top + 260 };
    const fromFull = viewportForFocusPoint(frame, fullViewport(frame), target);
    expect(fromFull.x1 - fromFull.x0).toBeLessThan(frame.right - frame.left);
    expect(fromFull.y1 - fromFull.y0).toBeLessThan(frame.bottom - frame.top);
    expect((fromFull.x0 + fromFull.x1) / 2).toBeCloseTo(target.x, 6);
    expect((fromFull.y0 + fromFull.y1) / 2).toBeCloseTo(target.y, 6);

    /* When already zoomed with the target near the left edge of the viewport,
       focusing still re-centres the active span on the target. */
    const offCentreZoom = { x0: target.x - 10, x1: target.x + 290, y0: target.y - 10, y1: target.y + 190 };
    const recentred = viewportForFocusPoint(frame, offCentreZoom, target);
    expect(recentred.x1 - recentred.x0).toBeCloseTo(300, 6);
    expect(recentred.y1 - recentred.y0).toBeCloseTo(200, 6);
    expect((recentred.x0 + recentred.x1) / 2).toBeCloseTo(target.x, 6);
    expect((recentred.y0 + recentred.y1) / 2).toBeCloseTo(target.y, 6);
  });

  it("offers the band fit only where there is empty axis to reclaim", () => {
    /* Strong tail: the axis runs to 13 because one rank does, while the whole
       interval ends near 5.7. */
    expect(bandFitAvailable(scale, "quantile", allMaf, GENOME_WIDE_Q)).toBe(true);
    const nullSeries = nullModel.series[0];
    const nullScale = qqScale(frame, nullSeries, "quantile");
    expect(bandFitAvailable(nullScale, "quantile", nullSeries, GENOME_WIDE_Q)).toBe(false);
    /* And never for a series that is not a curve. */
    expect(bandFitAvailable(qqScale(frame, subThreshold, "quantile"), "quantile", subThreshold, GENOME_WIDE_Q))
      .toBe(false);
  });

  it("fits one-sidedly: the ceiling moves, the floor does not", () => {
    const fitted = viewportForBandFit(frame, scale, fullViewport(frame), "quantile", allMaf, GENOME_WIDE_Q);
    expect(fitted.y1).toBe(frame.bottom);
    expect(fitted.y0).toBeGreaterThan(frame.top);
    expect(fitted.x0).toBe(frame.left);
  });

  it("re-centres on a point without changing the span", () => {
    const zoomed = zoomViewport(fullViewport(frame), frame, 0.25, { x: 200, y: 400 }, "both");
    const target = { x: 900, y: 120 };
    const flown = viewportForPoint(frame, zoomed, target);
    expect(flown.x1 - flown.x0).toBeCloseTo(zoomed.x1 - zoomed.x0, 6);
    expect(target.x).toBeGreaterThanOrEqual(flown.x0);
    expect(target.x).toBeLessThanOrEqual(flown.x1);
  });

  it("describes the window, and which projection it is a window onto", () => {
    expect(describeQqViewport(frame, scale, fullViewport(frame), "quantile")).toBe("full range · observed view");
    expect(describeQqViewport(frame, scale, fullViewport(frame), "deviation")).toBe("full range · deviation view");
    const zoomed = zoomViewport(fullViewport(frame), frame, 0.3, { x: 600, y: 300 }, "both");
    expect(describeQqViewport(frame, scale, zoomed, "quantile")).toMatch(/^expected \d/);
  });

  it("shrinks the visible-pixel epsilon as the view zooms in", () => {
    const wide = visibleEpsilonQ(scale, fullViewport(frame));
    const near = visibleEpsilonQ(scale, zoomViewport(fullViewport(frame), frame, 0.1, { x: 600, y: 300 }, "both"));
    expect(near).toBeLessThan(wide);
  });
});

describe("plot partition", () => {
  it("counts every direction, and keeps `above` meaning what the Manhattan reads", () => {
    const points = [
      { x: 100, y: 100 },
      { x: 100, y: 10 },
      { x: 100, y: 900 },
      { x: 10, y: 100 },
      { x: 900, y: 100 },
    ];
    const partition = partitionByViewport(points, { x0: 50, x1: 500, y0: 50, y1: 500 });
    expect(partition.visible).toHaveLength(1);
    expect(partition.above).toHaveLength(1);
    expect(partition.below).toHaveLength(1);
    expect(partition.left).toBe(1);
    expect(partition.right).toBe(1);
  });
});

describe("qq band excess", () => {
  it("prints as inside once it rounds to zero at the displayed precision", () => {
    /* Every surface prints four decimals, so a 1e-9 miss rendered as
       "−0.0000 under" -- a departure the reader is told about and cannot see. */
    expect(displayExcess(1e-9)).toBe(0);
    expect(displayExcess(-1e-9)).toBe(0);
    expect(displayExcess(0.4)).toBe(0.4);
  });

  it("is signed, zero inside, and agrees with the verdict word", () => {
    for (const point of [...allMaf.points, ...conservative.points]) {
      const excess = bandExcess(point);
      const status = envelopeStatus(point);
      if (status === "inside") expect(excess).toBe(0);
      if (status === "above") expect(excess).toBeGreaterThan(0);
      if (status === "below") expect(excess).toBeLessThan(0);
    }
  });

  it("counts only material departures, in both directions", () => {
    const stats = qqSeriesStats(allMaf.points);
    expect(stats.aboveMaterial).toBeGreaterThan(0);
    expect(stats.aboveMaterial).toBe(
      allMaf.points.filter((point) => bandExcess(point) >= MATERIAL_EXCESS_Q).length,
    );
    expect(qqSeriesStats(conservative.points).belowMaterial).toBeGreaterThan(0);
  });

  it("reports finite zeros for a series with no points, never -Infinity", () => {
    /* `createExportMetadata` runs during render and throws on any non-finite
       number, so `Math.max(...[])` here takes down the whole workspace. */
    const stats = qqSeriesStats([]);
    for (const value of Object.values(stats)) expect(Number.isFinite(value)).toBe(true);
    expect(stats.maxExcess).toBe(0);
    expect(stats.maxObservedQ).toBe(0);
  });

  it("finds nothing material on a null trait", () => {
    const stats = nullModel.series[0].stats;
    expect(stats.aboveMaterial).toBe(0);
    expect(stats.belowMaterial).toBe(0);
    expect(stats.genomeWideRanks).toBe(0);
  });
});

describe("qq landmarks", () => {
  it("names the findings a reader would open", () => {
    const ids = qqLandmarks(allMaf).map((landmark) => landmark.id);
    expect(ids).toContain("strongest");
    expect(ids).toContain("above");
    expect(ids).toContain("deepest-significant");
    expect(qqLandmarkAbsences(allMaf)).toHaveLength(0);
  });

  it("prints the absences as findings on a null series", () => {
    const nullSeries = nullModel.series[0];
    expect(qqLandmarks(nullSeries).map((landmark) => landmark.id)).toEqual(["strongest"]);
    expect(qqLandmarkAbsences(nullSeries)).toHaveLength(2);
  });

  it("offers a below-band landmark only where one exists", () => {
    expect(qqLandmarks(conservative).map((landmark) => landmark.id)).toContain("below");
    expect(qqLandmarks(allMaf).map((landmark) => landmark.id)).not.toContain("below");
  });

  it("offers nothing at all for a series that is not a curve", () => {
    expect(qqLandmarks(subThreshold)).toHaveLength(0);
    expect(qqLandmarkAbsences(subThreshold)).toHaveLength(0);
  });
});

describe("qq sampling gaps", () => {
  it("names the unsampled stretch a cursor fell into", () => {
    const ranks = allMaf.sortedRanks;
    const wide = ranks[ranks.length - 1];
    const previous = ranks[ranks.length - 2];
    const gap = samplingGapAt(ranks, (previous + wide) / 2);
    expect(gap).toEqual({ low: previous, high: wide, missing: wide - previous - 1 });
  });

  it("reports nothing beyond the sampled range", () => {
    expect(samplingGapAt(allMaf.sortedRanks, 0)).toBeNull();
    expect(samplingGapAt(allMaf.sortedRanks, allMaf.count * 2)).toBeNull();
  });

  it("brackets an exactly-sampled rank by itself, and names its successor", () => {
    const gap = samplingGapAt(allMaf.sortedRanks, allMaf.sortedRanks[3]);
    expect(gap!.low).toBe(allMaf.sortedRanks[3]);
    expect(gap!.high).toBe(allMaf.sortedRanks[4]);
  });

  it("reports NO gap at the deepest sampled rank", () => {
    /* It has no successor, and returning itself made the evidence rail print
       "next sampled rank 12,153,630" on the row that IS rank 12,153,630. */
    const deepest = allMaf.sortedRanks[allMaf.sortedRanks.length - 1];
    expect(samplingGapAt(allMaf.sortedRanks, deepest)).toBeNull();
  });
});

describe("qq table rows", () => {
  const rows = model.tableRows;

  it("carries the series, the record id and the excess the table prints", () => {
    const row = rows[0];
    expect(row.seriesId).toBe(allMaf.id);
    expect(row.associationId).toMatch(/^assoc-/);
    expect(row.bandExcess).toBe(bandExcess(row));
  });

  it("filters to one series, which is what makes the table agree with the chart", () => {
    const derived = deriveQqRows(rows, { seriesId: conservative.id, filter: "all", sort: "rank" });
    expect(derived).toHaveLength(conservative.points.length);
    expect(derived.every((row) => row.seriesId === conservative.id)).toBe(true);
  });

  it("filters to material departures only, symmetrically", () => {
    const derived = deriveQqRows(rows, { seriesId: conservative.id, filter: "material", sort: "rank" });
    expect(derived.length).toBeGreaterThan(0);
    expect(derived.every((row) => Math.abs(row.bandExcess) >= MATERIAL_EXCESS_Q)).toBe(true);
    /* This series departs DOWNWARD; a filter that only looked up would be empty. */
    expect(derived.every((row) => row.bandExcess < 0)).toBe(true);
  });

  it("is a total order, so a row's page is determinate", () => {
    const shuffled = [...rows].reverse();
    for (const sort of ["rank", "excess", "deviation"] as const) {
      const left = deriveQqRows(rows, { seriesId: allMaf.id, filter: "all", sort });
      const right = deriveQqRows(shuffled, { seriesId: allMaf.id, filter: "all", sort });
      expect(left.map((row) => row.id)).toEqual(right.map((row) => row.id));
    }
  });

  it("puts the largest excess first when asked, and rank 1 first by default", () => {
    const byExcess = deriveQqRows(rows, { seriesId: allMaf.id, filter: "all", sort: "excess" });
    expect(byExcess[0].bandExcess).toBe(Math.max(...rows.filter((row) => row.seriesId === allMaf.id).map((row) => row.bandExcess)));
    const byRank = deriveQqRows(rows, { seriesId: allMaf.id, filter: "all", sort: "rank" });
    expect(byRank[0].rank).toBe(1);
  });
});

describe("qq model summaries", () => {
  it("reports how many ranks are drawn against how many records exist", () => {
    expect(model.displayedRankCount).toBe(allMaf.points.length);
    expect(model.parameters.overallCount).toBeGreaterThan(model.displayedRankCount * 100);
  });

  it("carries a lambda summary the chart can show", () => {
    expect(model.lambda.value).toBeCloseTo(1.042, 6);
    expect(model.lambda.summary).toContain("1.042");
  });

  /**
   * This used to assert the opposite -- that a pooled stratum reports NO lambda,
   * because METAL had pre-adjusted it. That reasoning assumed the pooled stratum
   * is a meta-analysis. This cohort's `All-mega` may instead be a single pooled
   * regression, where lambda is a real measurement, and the drop does not say
   * which. So the value is now computed for every stratum and the pooled one
   * carries a caveat instead of a blank.
   */
  it("computes a lambda for the pooled stratum and annotates it", () => {
    const pooled = buildQqModel(qqFixtureSource({ ancestry: "all-mega" }), SAMPLE_LOOKUP);
    expect(pooled.lambda.value).toBeCloseTo(1.042, 6);
    expect(pooled.lambda.summary).toContain("1.042");
    expect(pooled.lambda.summary).toContain("pools the three populations");
  });

  it("does not attach the pooled caveat to a sampled population", () => {
    const population = buildQqModel(qqFixtureSource({ ancestry: "bangladesh" }), SAMPLE_LOOKUP);
    expect(population.lambda.value).toBeCloseTo(1.042, 6);
    expect(population.lambda.summary).not.toContain("pools the three populations");
  });

  it("gives every series a mark colour with >= 3:1 contrast against white and the CI envelope at 0.9 opacity", () => {
    const hex = (h: string) => [1, 3, 5].map((index) => Number.parseInt(h.slice(index, index + 2), 16));
    const lin = (channel: number) => {
      const v = channel / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const lum = (rgb: readonly number[]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
    const contrast = (a: readonly number[], b: readonly number[]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const over = (fg: readonly number[], alpha: number, bg: readonly number[]) =>
      fg.map((value, index) => value * alpha + bg[index] * (1 - alpha));

    const white = [255, 255, 255];
    const envelope = over(hex("#98a2b3"), 0.22, white);
    for (const series of model.series) {
      const rgb = hex(series.color);
      expect(contrast(rgb, white)).toBeGreaterThanOrEqual(4.0);
      expect(contrast(over(rgb, 0.9, white), white)).toBeGreaterThanOrEqual(3.0);
      expect(contrast(over(rgb, 0.9, envelope), envelope)).toBeGreaterThanOrEqual(3.0);
    }
  });
});
