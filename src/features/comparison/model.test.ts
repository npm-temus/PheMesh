import { describe, expect, it } from "vitest";
import { unpackDensityCells } from "@/features/visualizations-next/phenotype/manhattan/density-codec";
import { buildMiami, joinAssociations, miamiY } from "./model";
import { sourceFixture, stat } from "./test-fixtures";
import plotContract from "@/lib/plots/contracts/plot-contract.json";

describe("scientific comparison joins", () => {
  it("outer-joins full variant identities, including distinct alleles at the same position", () => {
    const rows = joinAssociations([{ chrom: "1", pos: 100, ref: "A", alt: "G", stat: stat(1e-9) }], [{ chrom: "1", pos: 100, ref: "A", alt: "T", stat: stat(1e-3) }]);
    expect(rows.map((row) => row.id)).toEqual(["1:100:A:G", "1:100:A:T"]);
    expect(rows[0].stats).toEqual([stat(1e-9), null]);
    expect(rows[1].stats).toEqual([null, stat(1e-3)]);
    expect(rows[0].stats[0]?.n).toBeNull();
  });
  it("preserves pair direction and refuses duplicate variant/model rows", () => {
    const a = { chrom: "1", pos: 100, ref: "A", alt: "G", stat: stat(1e-9) }, b = { ...a, stat: stat(1e-4, "ADD-CONDTL") };
    expect(joinAssociations([b], [a])[0].stats).toEqual([b.stat, a.stat]);
    expect(() => joinAssociations([a, b], [])).toThrow(/duplicate variant\/model/);
  });
});
describe("Miami shared geometry", () => {
  it("uses identical positions and mirrored magnitude, retaining each source's ranges independently", () => {
    const a = sourceFixture("group-a"), b = sourceFixture("group-b");
    a.manhattan.summaryBins = [{ chrom: "1", pos: 100, values: [50], extents: [[20, 70]] }];
    b.manhattan.summaryBins = [{ chrom: "2", pos: 200, values: [12], extents: [] }];
    const { geometry, layers } = buildMiami([a, b]);
    expect(geometry.qMax).toBe(70);
    expect(layers[0]!.points[0].x).toBe(layers[1]!.points[0].x);
    expect(geometry.topZero - miamiY(geometry, 0, 10)).toBeCloseTo(miamiY(geometry, 1, 10) - geometry.bottomZero);
    expect(layers[0]!.summaryRanges).toEqual(a.manhattan.summaryBins);
    expect(layers[1]!.summaryRanges).toEqual(b.manhattan.summaryBins);
    expect(layers[0]!.tested).toBeNull();
  });
  it("bounds zero-p floor magnitudes and refuses incompatible assemblies", () => {
    const a = sourceFixture("group-a"), b = sourceFixture("group-b");
    a.manhattan.peaks = a.manhattan.peaks.map((point) => ({ ...point, pval: 0, q: 323 }));
    expect(buildMiami([a, null]).geometry.qMax).toBe(323);
    b.manhattan.genomeBuild = "GRCh37";
    expect(() => buildMiami([a, b])).toThrow(/assemblies differ/);
  });
  it("clamps out-of-band positions on chrMT and prevents packDensityCells RangeError", () => {
    const a = sourceFixture("group-a");
    a.manhattan.chromosomes = [...a.manhattan.chromosomes, { name: "MT", length: 16_569 }];
    a.manhattan.peaks = [
      ...a.manhattan.peaks,
      { ...a.manhattan.peaks[0], chrom: "MT", pos: 25_000, variantId: "MT:25000:A:G", recordId: "MT:25000:A:G" },
    ];
    a.manhattan.densityBins = [
      { chrom: "MT", start: 0, end: 1_000_000, qMin: 0, qMax: 2, count: 5 },
    ];
    const { geometry, layers } = buildMiami([a, null]);
    const mtBand = geometry.bands.find((band) => band.chrom === "MT")!;
    expect(mtBand).toBeDefined();
    const mtPoint = layers[0]!.points.find((point) => point.chrom === "MT")!;
    expect(mtPoint.x).toBeCloseTo(mtBand.x1);
    const cells = unpackDensityCells(layers[0]!.densityPacked, geometry.bands);
    expect(cells).toHaveLength(1);
    expect(cells[0].x).toBeGreaterThanOrEqual(mtBand.x0 - 0.1);
    expect(cells[0].x).toBeLessThanOrEqual(mtBand.x1 + 0.1);
  });
  it("orders non-standard present chromosomes using chromRank with lexical tie-break instead of crashing", () => {
    const a = sourceFixture("group-a");
    a.manhattan.chromosomes = [
      ...a.manhattan.chromosomes,
      { name: "ALT_B", length: 1_000_000 },
      { name: "ALT_A", length: 1_000_000 },
    ];
    a.manhattan.peaks = [
      ...a.manhattan.peaks,
      { ...a.manhattan.peaks[0], chrom: "ALT_B", pos: 500, variantId: "ALT_B:500:A:G", recordId: "ALT_B:500:A:G" },
      { ...a.manhattan.peaks[0], chrom: "ALT_A", pos: 500, variantId: "ALT_A:500:A:G", recordId: "ALT_A:500:A:G" },
    ];
    const { geometry } = buildMiami([a, null]);
    expect(geometry.bands.map((band) => band.chrom)).toEqual(["1", "2", "ALT_A", "ALT_B"]);
  });
  it("retains all declared autosomes 1-22 and canonical rank parity when downstream or interior autosomes have no data", () => {
    const a = sourceFixture("group-a");
    a.manhattan.chromosomes = plotContract.chromosomes;
    a.manhattan.densityBins = [{ chrom: "1", start: 0, end: 3_000_000, qMin: 0, qMax: 2, count: 5 }];
    const { geometry } = buildMiami([a, null]);
    expect(geometry.bands.map((band) => band.chrom)).toEqual(
      Array.from({ length: 22 }, (_, i) => String(i + 1)),
    );
    expect(geometry.bands[0].color).toBe("#234f86");
    expect(geometry.bands[1].color).toBe("#78a6c8");
    expect(geometry.bands[2].color).toBe("#234f86");

    const skippedTwo = sourceFixture("group-a");
    skippedTwo.manhattan.chromosomes = [
      { name: "1", length: 248_956_422 },
      { name: "3", length: 198_295_559 },
    ];
    skippedTwo.manhattan.densityBins = [
      { chrom: "1", start: 0, end: 3_000_000, qMin: 0, qMax: 1, count: 1 },
      { chrom: "3", start: 0, end: 3_000_000, qMin: 0, qMax: 1, count: 1 },
    ];
    const skipped = buildMiami([skippedTwo, null]);
    expect(skipped.geometry.bands.map((band) => band.chrom)).toEqual(["1", "3"]);
    expect(skipped.geometry.bands[0].color).toBe(skipped.geometry.bands[1].color);
  });
});
