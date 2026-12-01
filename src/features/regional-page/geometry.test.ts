import { describe, expect, it } from "vitest";
import {
  GENE_ROW_HEIGHT,
  RECOMB_CEILING,
  bpAt,
  formatCatalogPValue,
  logP,
  recombY,
  regionDims,
  regionScale,
  regionXTicks,
  regionYTicks,
  xScale,
} from "@/features/regional-page/geometry";
import { yOfQ } from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";

describe("regionDims", () => {
  it("stacks the catalog track, the association panel and the genes, top to bottom", () => {
    const dims = regionDims(1000, { catalog: true, geneRows: 3 });
    expect(dims.catalog).not.toBeNull();
    expect(dims.catalog!.bottom).toBeLessThan(dims.assoc.top);
    expect(dims.assoc.top).toBeLessThan(dims.assoc.dataTop);
    expect(dims.assoc.dataTop).toBeLessThan(dims.assoc.bottom);
    expect(dims.assoc.bottom).toBeLessThan(dims.tickY);
    expect(dims.tickY).toBeLessThan(dims.titleY);
    expect(dims.titleY).toBeLessThan(dims.genes.top);
    expect(dims.genes.bottom).toBeLessThan(dims.height);
  });

  it("leaves out the catalog track when there is none, and grows with the gene rows", () => {
    const without = regionDims(1000, { catalog: false, geneRows: 1 });
    expect(without.catalog).toBeNull();
    expect(regionDims(1000, { catalog: true, geneRows: 1 }).height).toBeGreaterThan(without.height);
    expect(regionDims(1000, { catalog: false, geneRows: 4 }).height).toBeGreaterThan(without.height);
  });

  it("has no limit on gene rows, as LocusZoom's gene panel has none: every row asked for gets its height", () => {
    const one = regionDims(1000, { catalog: false, geneRows: 1 });
    for (const rows of [10, 11, 34, 65]) {
      expect(regionDims(1000, { catalog: false, geneRows: rows }).height).toBe(one.height + (rows - 1) * GENE_ROW_HEIGHT);
    }
  });

  it("keeps one row for a window with no genes", () => {
    expect(regionDims(1000, { catalog: false, geneRows: 0 }).height).toBe(regionDims(1000, { catalog: false, geneRows: 1 }).height);
  });

  it("is compact on a phone, shorter and with narrower gutters, and never narrower than a usable minimum", () => {
    const wide = regionDims(1200, { catalog: false, geneRows: 2 });
    const phone = regionDims(360, { catalog: false, geneRows: 2 });
    expect(wide.compact).toBe(false);
    expect(phone.compact).toBe(true);
    expect(phone.left).toBeLessThan(wide.left);
    expect(phone.height).toBeLessThan(wide.height);
    expect(regionDims(10, { catalog: false, geneRows: 1 }).width).toBeGreaterThanOrEqual(240);
    expect(phone.right).toBeGreaterThan(phone.left);
  });
});

describe("xScale and bpAt", () => {
  const view = { start: 5_000_000, end: 5_400_000 };

  it("maps the view's ends to the plot's edges", () => {
    const x = xScale(view, 54, 942);
    expect(x(5_000_000)).toBe(54);
    expect(x(5_400_000)).toBeCloseTo(942, 8);
  });

  it("is inverted by bpAt", () => {
    const x = xScale(view, 54, 942);
    for (const bp of [5_000_000, 5_123_456, 5_400_000]) expect(bpAt(view, 54, 942, x(bp))).toBeCloseTo(bp, 3);
  });
});

describe("logP", () => {
  it("is -log10 p, with a p of exactly zero at the floor and anything below it capped there", () => {
    expect(logP(1e-8)).toBeCloseTo(8, 10);
    expect(logP(1)).toBe(0);
    expect(logP(0)).toBe(323);
    expect(logP(1e-400)).toBe(323);
  });

  it("is null for what is not a probability", () => {
    expect(logP(Number.NaN)).toBeNull();
    expect(logP(-0.1)).toBeNull();
    expect(logP(1.5)).toBeNull();
  });
});

describe("formatCatalogPValue", () => {
  it("formats normal -log10(p) values matching scientific exponent typography", () => {
    expect(formatCatalogPValue(33.4)).toBe("3.98e−34");
    expect(formatCatalogPValue(9)).toBe("1.00e−9");
    expect(formatCatalogPValue(0)).toBe("1.00e+0");
    expect(formatCatalogPValue(Math.log10(2))).toBe("5.00e−1");
  });

  it("renormalizes mantissas that round up to 10.00", () => {
    expect(formatCatalogPValue(8.0001)).toBe("1.00e−8");
    expect(formatCatalogPValue(0.0001)).toBe("1.00e+0");
    expect(formatCatalogPValue(324.0001)).toBe("1.00e−324");
  });

  it("avoids IEEE-754 underflow and subnormal precision loss for large -log10(p)", () => {
    expect(formatCatalogPValue(322.5)).toBe("3.16e−323");
    expect(formatCatalogPValue(324)).toBe("1.00e−324");
    expect(formatCatalogPValue(400)).toBe("1.00e−400");
    expect(formatCatalogPValue(400.5)).toBe("3.16e−401");
  });

  it("returns an em dash for non-finite or negative -log10(p)", () => {
    expect(formatCatalogPValue(Number.NaN)).toBe("—");
    expect(formatCatalogPValue(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatCatalogPValue(-1)).toBe("—");
  });
});

describe("regionScale and regionYTicks", () => {
  const frame = { top: 100, bottom: 370 };

  it("never shows less than 0-10, so a window with nothing significant still shows the 5e-8 line", () => {
    const scale = regionScale(frame, 2);
    expect(scale.active).toBe(false);
    expect(scale.maxQ).toBe(10);
    expect(yOfQ(scale, 7.3)).toBeGreaterThan(frame.top);
  });

  it("gives the strongest value 10% headroom on a linear axis", () => {
    expect(regionScale(frame, 20).maxQ).toBeCloseTo(22, 10);
  });

  it("breaks the axis at 20 once the strongest value passes 40, as the Manhattan plot does", () => {
    const scale = regionScale(frame, 323);
    expect(scale.active).toBe(true);
    expect(scale.breakQ).toBe(20);
    expect(scale.maxQ).toBe(323);
    expect(yOfQ(scale, 323)).toBe(frame.top);
    expect(yOfQ(scale, 0)).toBe(frame.bottom);
  });

  it("ticks round numbers on a linear axis, from zero", () => {
    const ticks = regionYTicks(regionScale(frame, 12));
    expect(ticks[0]).toMatchObject({ q: 0, label: "0" });
    expect(ticks.every((tick) => tick.y >= frame.top && tick.y <= frame.bottom)).toBe(true);
    const qs = ticks.map((tick) => tick.q);
    expect(qs).toEqual([...qs].sort((a, b) => a - b));
  });

  it("labels the ceiling of a compressed axis and ticks its two segments separately", () => {
    const ticks = regionYTicks(regionScale(frame, 323));
    const qs = ticks.map((tick) => tick.q);
    expect(qs).toContain(0);
    expect(qs).toContain(323);
    expect(qs.some((q) => q > 0 && q <= 20)).toBe(true);
    expect(qs.some((q) => q > 20 && q < 323)).toBe(true);
    expect(new Set(qs).size).toBe(qs.length);
    // No two labels on top of each other near the ceiling.
    const labels = ticks.map((tick) => tick.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("regionXTicks", () => {
  it("labels in Mb with the decimals the step needs", () => {
    const wide = regionXTicks({ start: 5_026_943, end: 5_426_943 });
    expect(wide.map((tick) => tick.label)).toEqual(["5.1", "5.2", "5.3", "5.4"]);
    expect(wide[0].bp).toBe(5_100_000);
    const narrow = regionXTicks({ start: 5_225_000, end: 5_229_000 });
    expect(narrow.every((tick) => /^5\.22\d{1,3}$/.test(tick.label))).toBe(true);
    expect(new Set(narrow.map((tick) => tick.label)).size).toBe(narrow.length);
  });

  it("stays inside the view", () => {
    for (const view of [{ start: 5_026_943, end: 5_426_943 }, { start: 1, end: 5_000 }, { start: 100_000_000, end: 100_050_000 }]) {
      for (const tick of regionXTicks(view)) {
        expect(tick.bp).toBeGreaterThanOrEqual(view.start);
        expect(tick.bp).toBeLessThanOrEqual(view.end);
      }
    }
  });
});

describe("recombY", () => {
  const box = { dataTop: 50, bottom: 250 };

  it("puts 0 on the baseline and the 100 cM/Mb ceiling at the top, and clips beyond it", () => {
    expect(recombY(box, 0)).toBe(250);
    expect(recombY(box, RECOMB_CEILING)).toBe(50);
    expect(recombY(box, 500)).toBe(50);
    expect(recombY(box, 50)).toBe(150);
    expect(recombY(box, -3)).toBe(250);
  });
});
