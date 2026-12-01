import { describe, expect, it } from "vitest";
import {
  buildManhattanModel,
  detectPartialGenomeCoverage,
  summarizeManhattanSource,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import plotContract from "@/lib/plots/contracts/plot-contract.json";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import {
  buildManhattanScale,
  qOfY,
  ticksForWindow,
  yOfQ,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";
import {
  buildPointIndex,
  clampViewport,
  fullViewport,
  isFullViewport,
  panViewport,
  partitionByViewport,
  pickPoint,
  projectViewport,
  zoomViewport,
} from "@/features/visualizations-next/plot-viewport";
import { xTicksForViewport } from "@/features/visualizations-next/phenotype/manhattan/manhattan-viewport";
import { viewportFor } from "@/features/phenotype-page/plot-geometry";
import {
  buildDensityLayerFromPacked,
  paintDensityLayer,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-density-layer";
import {
  packDensityBinsDirect,
  packDensityCells,
  unpackDensityCells,
} from "@/features/visualizations-next/phenotype/manhattan/density-codec";

const FRAME = { top: 28, bottom: 458 };

describe("manhattan scale", () => {
  it("round-trips q through y on an uncompressed axis", () => {
    const scale = buildManhattanScale(FRAME, 12);
    for (const q of [0, 0.37, 5, 7.30103, 11.99, 12]) {
      expect(qOfY(scale, yOfQ(scale, q))).toBeCloseTo(q, 9);
    }
  });

  it("round-trips q through y on both segments of a compressed axis", () => {
    const scale = buildManhattanScale(FRAME, 300);
    expect(scale.active).toBe(true);
    for (const q of [0, 4, 19.5, 20, 20.5, 120, 299, 300]) {
      expect(qOfY(scale, yOfQ(scale, q))).toBeCloseTo(q, 6);
    }
  });

  it("reports the break q for a y inside the unpainted break band", () => {
    const scale = buildManhattanScale(FRAME, 300);
    expect(qOfY(scale, scale.breakY)).toBe(scale.breakQ);
  });

  it("clamps q outside the data range rather than extrapolating", () => {
    const scale = buildManhattanScale(FRAME, 10);
    expect(yOfQ(scale, -5)).toBe(yOfQ(scale, 0));
    expect(yOfQ(scale, 99)).toBe(yOfQ(scale, 10));
  });

  it("ticks a zoomed window instead of the whole range", () => {
    const scale = buildManhattanScale(FRAME, 32);
    /* THE DEAD-BAND CASE. The model's whole-range ticks for maxQ = 32 are
       0/10/20/30, so a reader zoomed into 0-5 would see one gridline at zero.
       A window tick set has to subdivide what is actually on screen. */
    const ticks = ticksForWindow(scale, 0, 5, 6);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    expect(ticks.every((tick) => tick.q >= 0 && tick.q <= 5)).toBe(true);
    expect(new Set(ticks.map((tick) => tick.label)).size).toBe(ticks.length);
  });

  it("never emits a tick above the data ceiling", () => {
    const scale = buildManhattanScale(FRAME, 7.8);
    expect(ticksForWindow(scale, 0, 40, 6).every((tick) => tick.q <= 7.8)).toBe(true);
  });
});

describe("manhattan viewport", () => {
  const model = buildManhattanModel(manhattanFixtureSource(), { focus: null });
  const frame = model.frame;

  it("starts full and reports itself as full", () => {
    expect(isFullViewport(fullViewport(frame), frame)).toBe(true);
  });

  it("keeps the span when a pan runs off the edge", () => {
    const zoomedIn = clampViewport(
      { x0: frame.left + 100, x1: frame.left + 300, y0: frame.top, y1: frame.bottom },
      frame,
    );
    const panned = panViewport(zoomedIn, frame, -10_000, 0);
    expect(panned.x0).toBeCloseTo(frame.left, 6);
    /* Not shrunk to a sliver at the wall: a pan changes position, not zoom. */
    expect(panned.x1 - panned.x0).toBeCloseTo(zoomedIn.x1 - zoomedIn.x0, 6);
  });

  it("holds the anchor fixed while zooming", () => {
    const start = fullViewport(frame);
    const anchor = { x: frame.left + 400, y: frame.top + 100 };
    const zoomedIn = zoomViewport(start, frame, 0.5, anchor, "both");
    const before = projectViewport(start, frame);
    const after = projectViewport(zoomedIn, frame);
    expect(after.x(anchor.x)).toBeCloseTo(before.x(anchor.x), 6);
    expect(after.y(anchor.y)).toBeCloseTo(before.y(anchor.y), 6);
  });

  it("refuses to zoom past the minimum span", () => {
    let viewport = fullViewport(frame);
    for (let step = 0; step < 40; step += 1) {
      viewport = zoomViewport(viewport, frame, 0.5, { x: frame.left + 500, y: frame.top + 200 }, "both");
    }
    expect(viewport.x1 - viewport.x0).toBeGreaterThan(0);
    expect(viewport.y1 - viewport.y0).toBeGreaterThan(0);
  });

  it("projects and inverts consistently at any zoom", () => {
    const viewport = clampViewport(
      { x0: frame.left + 50, x1: frame.left + 250, y0: frame.top + 40, y1: frame.top + 140 },
      frame,
    );
    const projection = projectViewport(viewport, frame);
    expect(projection.inverseX(projection.x(frame.left + 120))).toBeCloseTo(frame.left + 120, 6);
    expect(projection.inverseY(projection.y(frame.top + 90))).toBeCloseTo(frame.top + 90, 6);
  });

  it("picks the nearest point in SCREEN space, so an x-zoom cannot skew the radius", () => {
    const index = buildPointIndex(model.points, frame);
    const target = model.points[0];
    const wide = clampViewport(
      { x0: target.x - 4, x1: target.x + 4, y0: frame.top, y1: frame.bottom },
      frame,
    );
    const projection = projectViewport(wide, frame);
    const hit = pickPoint(index, projection, projection.x(target.x) + 3, projection.y(target.y) + 3, 14);
    expect(hit?.variantId).toBe(target.variantId);
  });

  it("returns nothing when the cursor is beyond the pick radius", () => {
    const index = buildPointIndex(model.points, frame);
    const projection = projectViewport(fullViewport(frame), frame);
    const target = model.points[0];
    expect(pickPoint(index, projection, projection.x(target.x), projection.y(target.y) + 60, 14)).toBeNull();
  });

  it("separates points hidden above the window from those simply outside it", () => {
    const strongest = [...model.points].sort((left, right) => left.y - right.y)[0];
    const cropped = clampViewport(
      { x0: frame.left, x1: frame.right, y0: strongest.y + 10, y1: frame.bottom },
      frame,
    );
    const partition = partitionByViewport(model.points, cropped);
    expect(partition.above).toContain(strongest);
    expect(partition.visible).not.toContain(strongest);
  });

  it("labels the x-axis by chromosome genome-wide and by position within one", () => {
    const genomeWide = xTicksForViewport(fullViewport(frame), model.bands, projectViewport(fullViewport(frame), frame));
    expect(genomeWide.mode).toBe("chromosome");
    expect(genomeWide.ticks.map((tick) => tick.label)).toEqual(model.bands.map((band) => band.chrom));

    const single = viewportFor(frame, model.bands[0]);
    const zoomedAxis = xTicksForViewport(single, model.bands, projectViewport(single, frame));
    expect(zoomedAxis.mode).toBe("position");
    expect(zoomedAxis.chrom).toBe(model.bands[0].chrom);
    expect(zoomedAxis.ticks.length).toBeGreaterThan(1);
    expect(zoomedAxis.ticks.every((tick) => tick.label.endsWith("Mb"))).toBe(true);
  });

  it("formats sub-10kb ticks with enough precision for chrMT and deep zooms so labels stay unique", () => {
    const mtBand = { chrom: "MT", x0: frame.left, x1: frame.right, labelX: (frame.left + frame.right) / 2, length: 16_569, color: "#7878ba" };
    const mtViewport = { x0: mtBand.x0, x1: mtBand.x1, y0: frame.top, y1: frame.bottom };
    const mtTicks = xTicksForViewport(mtViewport, [mtBand], projectViewport(mtViewport, frame));
    expect(mtTicks.mode).toBe("position");
    expect(mtTicks.chrom).toBe("MT");
    expect(mtTicks.ticks.length).toBeGreaterThanOrEqual(3);
    expect(new Set(mtTicks.ticks.map((tick) => tick.label)).size).toBe(mtTicks.ticks.length);
    expect(mtTicks.ticks.every((tick) => tick.label.endsWith("kb"))).toBe(true);

    // Deep zoom (~5 kb window at 50 Mb on chr1) must keep distinct labels.
    const band1 = model.bands[0];
    const pxPerBp = (band1.x1 - band1.x0) / band1.length;
    const deepViewport = {
      x0: band1.x0 + 50_000_000 * pxPerBp,
      x1: band1.x0 + 50_005_000 * pxPerBp,
      y0: frame.top,
      y1: frame.bottom,
    };
    const deepTicks = xTicksForViewport(deepViewport, model.bands, projectViewport(deepViewport, frame));
    expect(deepTicks.mode).toBe("position");
    expect(deepTicks.ticks.length).toBeGreaterThanOrEqual(4);
    expect(new Set(deepTicks.ticks.map((tick) => tick.label)).size).toBe(deepTicks.ticks.length);
  });
});

describe("manhattan density layer", () => {
  const model = buildManhattanModel(manhattanFixtureSource(), { focus: null });
  const cells = unpackDensityCells(model.densityPacked, model.bands.map((band) => ({ color: band.color })));
  const layer = buildDensityLayerFromPacked(model.densityPacked, model.bands, model.scale, model.parameters);

  it("decodes the band index alongside the colour", () => {
    expect(cells.every((cell) => Number.isInteger(cell.chromIndex))).toBe(true);
    expect(cells.map((cell) => cell.color)).toEqual(
      cells.map((cell) => model.bands[cell.chromIndex].color),
    );
  });

  it("gives every bin the genomic width the release declares", () => {
    const band = model.bands[0];
    const expected = (model.parameters.positionBinBp / band.length) * (band.x1 - band.x0);
    for (let index = 0; index < layer.count; index += 1) {
      if (layer.band[index] !== 0) continue;
      expect(layer.width[index]).toBeCloseTo(expected, 4);
    }
  });

  it("gives every bin the height of its own q bucket", () => {
    /* 0.05 wide in q below 20. A dot at the centre carried no height at all,
       which is what made the aggregated layer a lattice rather than a field. */
    const bucketHeight = yOfQ(model.scale, 0) - yOfQ(model.scale, 0.05);
    for (let index = 0; index < layer.count; index += 1) {
      expect(layer.height[index]).toBeCloseTo(bucketHeight, 3);
    }
  });

  it("centres each tile on the coordinate the codec carried", () => {
    for (let index = 0; index < layer.count; index += 1) {
      expect(layer.x[index] + layer.width[index] / 2).toBeCloseTo(cells[index].x, 3);
    }
  });

  it("orders the draw list so canvas state changes are bounded, not per-cell", () => {
    const keys = Array.from(layer.order).map(
      (index) => layer.band[index] * 1000 + Math.round((layer.alpha[index] / 255) * 24),
    );
    expect([...keys].sort((left, right) => left - right)).toEqual(keys);
  });

  it("clips to the plot rectangle and culls what the window excludes", () => {
    const calls: { rect: number[]; clip: number[] } = { rect: [], clip: [] };
    const context = {
      setTransform: () => {},
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      rect: (...args: number[]) => { calls.clip = args; },
      clip: () => {},
      fillRect: (...args: number[]) => { calls.rect.push(args[0]); },
      globalAlpha: 1,
      fillStyle: "",
    };
    const frame = model.frame;
    const full = fullViewport(frame);
    const painted = paintDensityLayer(context, layer, {
      width: frame.width,
      height: frame.height,
      devicePixelRatio: 2,
      projection: projectViewport(full, frame),
      cull: full,
      clip: { left: frame.left, right: frame.right, top: frame.top, bottom: frame.bottom },
    });
    expect(painted).toBe(layer.count);
    expect(calls.clip).toEqual([frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top]);

    /* Zoomed onto chromosome 2, chromosome 1's tiles must not be drawn at all. */
    calls.rect = [];
    const band2 = model.bands[1];
    const zoomedIn = viewportFor(frame, band2);
    const culled = paintDensityLayer(context, layer, {
      width: frame.width,
      height: frame.height,
      devicePixelRatio: 2,
      projection: projectViewport(zoomedIn, frame),
      /* `cull` is in BASE space and follows the window; `clip` is in SCREEN
         space and stays the plot rectangle. Two different spaces, and the
         earlier single `clip` argument silently conflated them. */
      cull: zoomedIn,
      clip: { left: frame.left, right: frame.right, top: frame.top, bottom: frame.bottom },
    });
    expect(culled).toBeLessThan(painted);
    expect(culled).toBeGreaterThan(0);
  });

  it("never lets a tile vanish below one device pixel", () => {
    const widths: number[] = [];
    const context = {
      setTransform: () => {}, clearRect: () => {}, save: () => {}, restore: () => {},
      beginPath: () => {}, rect: () => {}, clip: () => {},
      fillRect: (_x: number, _y: number, width: number) => { widths.push(width); },
      globalAlpha: 1, fillStyle: "",
    };
    const frame = model.frame;
    paintDensityLayer(context, layer, {
      width: frame.width,
      height: frame.height,
      devicePixelRatio: 2,
      projection: projectViewport(fullViewport(frame), frame),
      cull: fullViewport(frame),
      clip: { left: frame.left, right: frame.right, top: frame.top, bottom: frame.bottom },
    });
    expect(widths.every((width) => width >= 0.5)).toBe(true);
  });

  it("keeps [20, 20.1) density tiles above the axis-break gap when the axis is compressed", () => {
    const compressedModel = buildManhattanModel(
      manhattanFixtureSource({
        peaks: [
          { pval: 0, q: 323, isPeak: true, geneName: "HBB", significantInPeak: 12, chrom: "1", pos: 20_000_000, variantId: "1:20000000:A:G" },
        ],
        densityBins: [
          { chrom: "1", start: 0, end: 3_000_000, qMin: 19.95, qMax: 20, count: 25 },
          { chrom: "1", start: 3_000_000, end: 6_000_000, qMin: 20, qMax: 20.1, count: 18 },
          { chrom: "1", start: 6_000_000, end: 9_000_000, qMin: 20.1, qMax: 20.2, count: 15 },
        ],
      }),
      { focus: null },
    );
    expect(compressedModel.scale.active).toBe(true);
    const compressedLayer = buildDensityLayerFromPacked(
      compressedModel.densityPacked,
      compressedModel.bands,
      compressedModel.scale,
      compressedModel.parameters,
    );

    const upperBottom = compressedModel.scale.breakY - compressedModel.scale.gap;
    const lowerTop = compressedModel.scale.breakY + compressedModel.scale.gap;
    // Index 0: [19.95, 20), Index 1: [20, 20.1), Index 2: [20.1, 20.2)
    expect(compressedLayer.y[0]).toBeCloseTo(lowerTop, 4);
    expect(compressedLayer.y[1]).toBeLessThan(upperBottom);
    expect(compressedLayer.y[1] + compressedLayer.height[1]).toBeCloseTo(upperBottom, 4);
    expect(compressedLayer.y[1] + compressedLayer.height[1]).toBeLessThan(compressedModel.scale.breakY);
    expect(compressedLayer.height[1]).toBeCloseTo(compressedLayer.height[2], 4);
    expect(compressedLayer.height[1]).toBeLessThan(compressedModel.scale.gap);
  });
});

describe("manhattan model", () => {
  it("carries the scale descriptor the client needs to invert its own geometry", () => {
    const model = buildManhattanModel(manhattanFixtureSource(), { focus: null });
    expect(qOfY(model.scale, model.threshold.y)).toBeCloseTo(model.threshold.q, 6);
    for (const point of model.points) {
      expect(Math.abs(yOfQ(model.scale, point.q) - point.y)).toBeLessThanOrEqual(0.0005);
      expect(point.x).toBe(Math.round(point.x * 1000) / 1000);
      expect(point.y).toBe(Math.round(point.y * 1000) / 1000);
      expect(point.q).toBe(Math.round(point.q * 1000) / 1000);
    }
  });

  it("packs density bins directly with byte-for-byte parity to packing one cell object per bin", () => {
    const source = manhattanFixtureSource();
    const model = buildManhattanModel(source, { focus: null });
    expect(model.densityCells).toEqual([]);
    expect(model.densityCellCount).toBe(source.densityBins.length);

    /* The object-per-cell projection the model used to materialise, kept here as the oracle. */
    const bandByChrom = new Map(model.bands.map((band) => [band.chrom, band]));
    const logMaxDensity = Math.log1p(source.densityBins.reduce((max, bin) => (bin.count > max ? bin.count : max), 1));
    const cells = source.densityBins.map((bin) => {
      const band = bandByChrom.get(bin.chrom)!;
      const pos = Math.max(0, Math.min(band.length, (bin.start + bin.end) / 2));
      return {
        chrom: bin.chrom,
        x: band.x0 + (pos / band.length) * (band.x1 - band.x0),
        y: yOfQ(model.scale, (bin.qMin + bin.qMax) / 2),
        count: bin.count,
        opacity: 0.18 + 0.62 * (Math.log1p(bin.count) / logMaxDensity),
        color: band.color,
      };
    });
    expect(model.densityPacked).toBe(packDensityCells(cells, model.bands));
    expect(packDensityBinsDirect(source.densityBins, model.bands, (q) => yOfQ(model.scale, q))).toBe(model.densityPacked);
  });

  it("summarizeManhattanSource matches buildManhattanModel counts and pValueFloor detection", () => {
    const base = manhattanFixtureSource();
    const baseModel = buildManhattanModel(base, { focus: null });
    expect(summarizeManhattanSource(base)).toEqual({
      pointCount: baseModel.points.length,
      pValueFloorActive: baseModel.pValueFloor.active,
    });

    const subnormalSource = manhattanFixtureSource({
      peaks: [{ chrom: "1", pos: 10_000_000, pval: 1e-320, q: 320, isPeak: true, variantId: "1:10000000:A:G" }],
      densityBins: [],
    });
    expect(summarizeManhattanSource(subnormalSource)).toEqual({ pointCount: 1, pValueFloorActive: true });

    const densityFloorSource = manhattanFixtureSource({
      peaks: [{ chrom: "1", pos: 10_000_000, pval: 1e-10, q: 10, isPeak: true, variantId: "1:10000000:A:G" }],
      densityBins: [{ chrom: "1", start: 0, end: 3_000_000, qMin: 322.5, qMax: 323, count: 2 }],
    });
    expect(summarizeManhattanSource(densityFloorSource)).toEqual({ pointCount: 1, pValueFloorActive: true });
  });

  it("includes all declared autosomes 1-22 with canonical rank parity and 3px band gaps even when chr 13-22 are absent", () => {
    const truncatedSource = {
      ...manhattanFixtureSource({
        chromosomes: plotContract.chromosomes,
        peaks: [
          { chrom: "1", pos: 12_000_000, pval: 1e-10, q: 10, isPeak: true, variantId: "1:12000000:A:G" },
          { chrom: "12", pos: 16_500_000, pval: 1e-8, q: 8, isPeak: true, variantId: "12:16500000:A:G" },
        ],
        densityBins: [],
      }),
      summaryBins: Array.from({ length: 12 }, (_, idx) => ({
        chrom: String(idx + 1),
        pos: idx === 11 ? 16_500_000 : 80_000_000,
        values: [2],
        extents: [[0.5, 2.5]] as [number, number][],
      })),
    };
    const model = buildManhattanModel(truncatedSource, { focus: null });
    expect(model.bands.map((band) => band.chrom)).toEqual(
      Array.from({ length: 22 }, (_, i) => String(i + 1)),
    );
    expect(model.bands[1].x0 - model.bands[0].x1).toBeCloseTo(3, 6);

    // Missing interior chromosome from chromosomes list must not flip canonical parity for chr 3.
    const skippedTwo = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: [
          { name: "1", length: 248_956_422 },
          { name: "3", length: 198_295_559 },
        ],
        peaks: [
          { chrom: "1", pos: 10_000_000, pval: 1e-9, q: 9, isPeak: true, variantId: "1:10000000:A:G" },
          { chrom: "3", pos: 10_000_000, pval: 1e-9, q: 9, isPeak: true, variantId: "3:10000000:A:G" },
        ],
        densityBins: [],
      }),
      { focus: null },
    );
    expect(skippedTwo.bands.map((band) => band.chrom)).toEqual(["1", "3"]);
    expect(skippedTwo.bands[0].color).toBe(skippedTwo.bands[1].color);

    // Non-autosomal chromosomes appear only when observed in data.
    const withX = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: plotContract.chromosomes,
        peaks: [{ chrom: "X", pos: 10_000_000, pval: 1e-9, q: 9, isPeak: true, variantId: "X:10000000:A:G" }],
        densityBins: [],
      }),
      { focus: null },
    );
    expect(withX.bands.map((band) => band.chrom)).toContain("X");
    expect(withX.bands.map((band) => band.chrom)).not.toContain("Y");
    expect(withX.bands.map((band) => band.chrom)).not.toContain("MT");
  });

  it("detects partial genome coverage and abrupt terminal chromosome cutoffs on full-genome sources", () => {
    // Minimal 2-chrom unit fixture returns null.
    expect(detectPartialGenomeCoverage(manhattanFixtureSource())).toBeNull();

    // Full 1-22 coverage returns null.
    const complete = manhattanFixtureSource({
      chromosomes: plotContract.chromosomes,
      peaks: [],
      densityBins: Array.from({ length: 22 }, (_, i) => ({
        chrom: String(i + 1), start: 0, end: 3_000_000, qMin: 0, qMax: 1, count: 5,
      })),
    });
    expect(detectPartialGenomeCoverage(complete)).toBeNull();

    // MGI-BioVU MCH-like truncation: chr 1-12 ending at chr12:16.5 Mb, chr 13-22 absent.
    const mchLike = {
      ...manhattanFixtureSource({
        chromosomes: plotContract.chromosomes,
        peaks: [{ chrom: "6", pos: 135_418_916, pval: 1.6e-132, q: 131.8, isPeak: true, variantId: "6:135418916:A:G" }],
        densityBins: [],
      }),
      summaryBins: Array.from({ length: 12 }, (_, idx) => ({
        chrom: String(idx + 1),
        pos: idx === 11 ? 16_500_000 : 100_000_000,
        values: [2],
        extents: [[0.5, 3]] as [number, number][],
      })),
    };
    const coverage = detectPartialGenomeCoverage(mchLike);
    expect(coverage).not.toBeNull();
    expect(coverage!.coveredAutosomes).toHaveLength(12);
    expect(coverage!.missingAutosomes).toEqual(["13", "14", "15", "16", "17", "18", "19", "20", "21", "22"]);
    expect(coverage!.terminalCutoff).toMatchObject({ chrom: "12", maxPos: 16_500_000 });
    expect(coverage!.message).toContain("1-12");
    expect(coverage!.message).toContain("chr12:16.5 Mb");
    expect(coverage!.message).toContain("13-22");
  });

  it("activates pValueFloor for subnormal points, summaryBins, and densityBins without falsely flagging normal p in (2.2e-308, 1e-300)", () => {
    const normalHighQ = buildManhattanModel(
      manhattanFixtureSource({
        peaks: [{ chrom: "1", pos: 10_000_000, pval: 4.3e-306, q: -Math.log10(4.3e-306), isPeak: true, variantId: "1:10000000:A:G" }],
        densityBins: [],
      }),
      { focus: null },
    );
    expect(normalHighQ.pValueFloor.active).toBe(false);
    expect(normalHighQ.points[0].atPValueFloor).toBe(false);

    const subnormal = buildManhattanModel(
      manhattanFixtureSource({
        peaks: [{ chrom: "1", pos: 10_000_000, pval: 1e-320, q: 320, isPeak: true, variantId: "1:10000000:A:G" }],
        densityBins: [],
      }),
      { focus: null },
    );
    expect(subnormal.pValueFloor.active).toBe(true);
    expect(subnormal.points[0].atPValueFloor).toBe(true);

    const summaryBinFloor = buildManhattanModel(
      {
        ...manhattanFixtureSource({
          peaks: [{ chrom: "1", pos: 10_000_000, pval: 1e-10, q: 10, isPeak: true, variantId: "1:10000000:A:G" }],
          densityBins: [],
        }),
        summaryBins: [{ chrom: "1", pos: 1_500_000, values: [], extents: [[10, 323]] }],
      },
      { focus: null },
    );
    expect(summaryBinFloor.pValueFloor.active).toBe(true);

    const densityBinFloor = buildManhattanModel(
      manhattanFixtureSource({
        peaks: [{ chrom: "1", pos: 10_000_000, pval: 1e-10, q: 10, isPeak: true, variantId: "1:10000000:A:G" }],
        densityBins: [{ chrom: "1", start: 0, end: 3_000_000, qMin: 322.5, qMax: 323, count: 2 }],
      }),
      { focus: null },
    );
    expect(densityBinFloor.pValueFloor.active).toBe(true);
  });
});
