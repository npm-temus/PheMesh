import { describe, expect, it } from "vitest";
import {
  MIN_REGION_SPAN,
  clampToChromosome,
  contextWindowFor,
  flankWindow,
  formatWindowMb,
  limitSpan,
  padGene,
  panWindow,
  parseRegionLoose,
  shiftToContain,
  snapOut,
  spanOf,
  startsPastChromosome,
  windowCutNote,
  windowWithin,
  zoomWindow,
} from "@/lib/genomics/region-window";
import { CHROM_LENGTHS, MAX_REGION_SPAN } from "@/lib/constants";

const w = (start: number, end: number, chrom = "11") => ({ chrom, start, end });

describe("startsPastChromosome", () => {
  it("is true only for a window that starts after the chromosome's last base", () => {
    const length = CHROM_LENGTHS["11"];
    expect(startsPastChromosome({ chrom: "11", start: length }, "GRCh38")).toBe(false);
    expect(startsPastChromosome({ chrom: "11", start: length + 1 }, "GRCh38")).toBe(true);
    expect(startsPastChromosome({ chrom: "11", start: 1 }, "GRCh38")).toBe(false);
  });

  it("leaves a chromosome it has no length for unbounded, as the clamping functions do", () => {
    expect(startsPastChromosome({ chrom: "not-a-chromosome", start: 9_999_999_999 }, "GRCh38")).toBe(false);
  });
});

describe("padGene", () => {
  /* PheWeb's own asserts (`pheweb/utils.py`), as (start, end) -> (start, end) in ITS
     0-based half-open coordinates. Ours are 1-based and inclusive, so the start is
     held at 1 and a window PheWeb makes exactly 500 kb wide gives up its last base. */
  it.each([
    [[1000, 2345], [1, 102345]],
    [[1000, 400000], [1, 500000]],
    [[200000, 400000], [100000, 500000]],
    [[200000, 500000], [100000, 599999]],
    [[200000, 500001], [100001, 600000]],
    [[200000, 599999], [150000, 649999]],
  ])("reproduces PheWeb for %j", ([start, end], [wantStart, wantEnd]) => {
    const { window, truncated } = padGene({ chrom: "11", start, end }, "GRCh38");
    expect([window.start, window.end]).toEqual([wantStart, wantEnd]);
    expect(truncated).toBe(false);
  });

  it("never produces a window the region parser would refuse", () => {
    for (const [start, end] of [[1000, 2345], [200000, 500000], [200000, 700000 - 1], [5225465, 5229395], [1, 300000]]) {
      const { window } = padGene({ chrom: "11", start, end }, "GRCh38");
      expect(spanOf(window)).toBeLessThanOrEqual(MAX_REGION_SPAN);
      expect(window.start).toBeGreaterThanOrEqual(1);
    }
  });

  it("opens HBB with its flanks", () => {
    const { window } = padGene({ chrom: "11", start: 5225465, end: 5229395 }, "GRCh38");
    // 3,931 bp gene: 200 kb of padding, 100 kb on each side.
    expect(window).toEqual(w(5125465, 5329395));
  });

  it("centres a gene longer than the limit and says it was cut", () => {
    const { window, truncated } = padGene({ chrom: "16", start: 6_000_000, end: 7_700_000 }, "GRCh38");
    expect(truncated).toBe(true);
    expect(spanOf(window)).toBe(MAX_REGION_SPAN);
    expect(window.start).toBeLessThan(6_850_000);
    expect(window.end).toBeGreaterThan(6_850_000);
  });
});

describe("shiftToContain", () => {
  const view = w(1_000_000, 1_499_999);

  it("returns a window that already has the variant well inside it, unchanged", () => {
    expect(shiftToContain(view, 1_250_000, "GRCh38")).toBe(view);
    expect(shiftToContain(view, 1_025_000, "GRCh38")).toBe(view);
    expect(shiftToContain(view, 1_474_999, "GRCh38")).toBe(view);
  });

  it("moves left, at the same width, to keep the variant 25 kb in from the start", () => {
    const moved = shiftToContain(view, 900_000, "GRCh38");
    expect(moved).toEqual(w(875_000, 1_374_999));
    expect(spanOf(moved)).toBe(spanOf(view));
  });

  it("moves right to keep it 25 kb in from the end", () => {
    const moved = shiftToContain(view, 1_700_000, "GRCh38");
    expect(moved).toEqual(w(1_225_001, 1_725_000));
    expect(spanOf(moved)).toBe(spanOf(view));
  });

  it("moves a window the variant is only near the edge of, not only one that misses it", () => {
    expect(shiftToContain(view, 1_010_000, "GRCh38").start).toBe(985_000);
  });

  it("stays on the chromosome, with the variant still in", () => {
    const moved = shiftToContain(w(10_000, 509_999), 5_000, "GRCh38");
    expect(moved.start).toBe(1);
    expect(moved.end).toBeGreaterThanOrEqual(5_000);
    expect(spanOf(moved)).toBe(500_000);
    const length = CHROM_LENGTHS["11"];
    const tail = shiftToContain(w(length - 600_000, length - 100_001), length - 10, "GRCh38");
    expect(tail.end).toBe(length);
    expect(tail.start).toBeLessThanOrEqual(length - 10);
  });

  it("never asks for more clearance than a quarter of a small window", () => {
    const small = w(1_000_000, 1_009_999);
    // A quarter of 10 kb is 2.5 kb, not the 25 kb a full-width window keeps.
    expect(shiftToContain(small, 1_020_000, "GRCh38")).toEqual(w(1_012_501, 1_022_500));
  });
});

describe("windowCutNote", () => {
  it("says a long gene opens on its middle", () => {
    expect(windowCutNote("DOCK3", { reason: "gene", moved: false })).toBe("DOCK3 is longer than the 500 kb the plot can draw, so it shows the middle 500 kb of the gene.");
  });

  it("says when the window was moved to keep the variant in view", () => {
    expect(windowCutNote("LAMA2", { reason: "gene", moved: true })).toMatch(/moved to keep the variant you came from in view/);
  });

  it("does not call a gene long when it is the distance to the variant that does not fit", () => {
    const note = windowCutNote("EPHA7", { reason: "variant", moved: true });
    expect(note).not.toMatch(/longer than/);
    expect(note).toMatch(/too far from EPHA7/);
  });
});

describe("snapOut", () => {
  it("widens a window outward to the grid, and a window already on it is unchanged", () => {
    expect(snapOut(w(5_026_943, 5_426_943), 10_000, "GRCh38")).toEqual(w(5_020_000, 5_430_000));
    expect(snapOut(w(5_020_000, 5_430_000), 10_000, "GRCh38")).toEqual(w(5_020_000, 5_430_000));
  });

  it("puts windows a few bases apart in the same cell", () => {
    expect(snapOut(w(5_020_001, 5_429_999), 10_000, "GRCh38")).toEqual(snapOut(w(5_029_999, 5_420_001), 10_000, "GRCh38"));
  });

  it("stays on the chromosome", () => {
    expect(snapOut(w(3, 5_000), 10_000, "GRCh38")).toEqual(w(1, 10_000));
    const length = CHROM_LENGTHS["11"];
    expect(snapOut(w(length - 5_000, length - 10), 10_000, "GRCh38").end).toBe(length);
  });
});

describe("flankWindow", () => {
  it("is ±200 kb, as the old Manhattan link was", () => {
    expect(flankWindow("11", 5226943, "GRCh38")).toEqual(w(5026943, 5426943));
  });

  it("stays on the chromosome", () => {
    expect(flankWindow("1", 50_000, "GRCh38").start).toBe(1);
    const length = CHROM_LENGTHS["21"];
    expect(flankWindow("21", length - 10, "GRCh38").end).toBe(length);
  });
});

describe("panWindow and zoomWindow", () => {
  it("pans by a fraction of the width and keeps the width", () => {
    const window = w(5_000_001, 5_400_000);
    const next = panWindow(window, 0.25, "GRCh38");
    expect(spanOf(next)).toBe(spanOf(window));
    expect(next.start).toBe(5_000_001 + 100_000);
  });

  it("cannot pan past the start of the chromosome", () => {
    expect(panWindow(w(10_001, 110_000), -0.75, "GRCh38").start).toBe(1);
  });

  it("zooms in to half the span about the centre, and out to double", () => {
    const window = w(5_000_001, 5_400_000);
    expect(spanOf(zoomWindow(window, 0.5, "GRCh38"))).toBe(200_000);
    expect(spanOf(zoomWindow(window, 2, "GRCh38"))).toBe(MAX_REGION_SPAN);
    const centre = (window.start + window.end) / 2;
    const zoomed = zoomWindow(window, 0.5, "GRCh38");
    expect((zoomed.start + zoomed.end) / 2).toBeCloseTo(centre, -1);
  });

  it("holds the anchor in place when zooming about a point", () => {
    const window = w(5_000_001, 5_400_000);
    const anchor = 5_100_000;
    const zoomed = zoomWindow(window, 0.5, "GRCh38", anchor);
    const before = (anchor - window.start) / (spanOf(window) - 1);
    const after = (anchor - zoomed.start) / (spanOf(zoomed) - 1);
    expect(after).toBeCloseTo(before, 3);
  });

  it("stops at the narrowest and widest windows", () => {
    expect(spanOf(zoomWindow(w(5_000_001, 5_001_000), 0.5, "GRCh38"))).toBe(MIN_REGION_SPAN);
    expect(zoomWindow(w(5_000_001, 5_001_000), 0.5, "GRCh38")).toEqual(w(5_000_001, 5_001_000));
    expect(spanOf(zoomWindow(w(1, MAX_REGION_SPAN), 2, "GRCh38"))).toBe(MAX_REGION_SPAN);
  });

  it("brings an out-of-range edit back inside the limits, including chromosome end clamping", () => {
    expect(spanOf(limitSpan(w(1, 900_000), "GRCh38"))).toBe(MAX_REGION_SPAN);
    expect(spanOf(limitSpan(w(5, 50), "GRCh38"))).toBe(MIN_REGION_SPAN);
    const fine = w(1, 200_000);
    expect(limitSpan(fine, "GRCh38")).toBe(fine);
    const length = CHROM_LENGTHS["11"];
    const overEnd = limitSpan(w(length - 10_000, length + 50_000), "GRCh38");
    expect(overEnd.end).toBe(length);
    expect(overEnd.start).toBeLessThanOrEqual(overEnd.end);
  });

  it("centers a 1-bp window cleanly in zoomWindow without NaN", () => {
    const zoomed = zoomWindow(w(5_000_000, 5_000_000), 2, "GRCh38", 5_000_000);
    expect(Number.isFinite(zoomed.start)).toBe(true);
    expect(Number.isFinite(zoomed.end)).toBe(true);
    expect(spanOf(zoomed)).toBe(MIN_REGION_SPAN);
    expect(zoomed.start).toBeLessThanOrEqual(5_000_000);
    expect(zoomed.end).toBeGreaterThanOrEqual(5_000_000);
  });
});

describe("contextWindowFor", () => {
  it("covers the view with a view's width of margin, on a 10 kb grid", () => {
    const view = w(5_026_943, 5_426_943);
    const context = contextWindowFor(view, "GRCh38");
    expect(windowWithin(view, context)).toBe(true);
    expect(context.start % 10_000).toBe(0);
    expect(context.start).toBeLessThanOrEqual(view.start - spanOf(view) + 1);
    expect(spanOf(context)).toBeGreaterThan(spanOf(view) * 2.9);
  });

  it("still covers a view that sits at a chromosome's end", () => {
    const length = CHROM_LENGTHS["21"];
    const view = w(length - 300_000, length);
    expect(windowWithin(view, contextWindowFor(view, "GRCh38"))).toBe(true);
  });
});

describe("clampToChromosome and formatWindowMb", () => {
  it("leaves an unknown chromosome unbounded rather than refusing it", () => {
    expect(clampToChromosome({ chrom: "ZZ", start: 5, end: 9_999_999_999 }, "GRCh38")).toEqual({ chrom: "ZZ", start: 5, end: 9_999_999_999 });
  });

  it("names a window in Mb with digits that suit its width", () => {
    expect(formatWindowMb(w(5_026_943, 5_426_943))).toBe("chr11:5.03-5.43 Mb");
    expect(formatWindowMb(w(5_225_000, 5_235_000))).toBe("chr11:5.2250-5.2350 Mb");
  });
});

describe("parseRegionLoose", () => {
  it("reads the forms a region URL takes", () => {
    for (const raw of ["11:5026943-5426943", "chr11:5,026,943-5,426,943", "11-5026943-5426943", " 11:5026943-5426943 "]) {
      expect(parseRegionLoose(raw)).toEqual({ chrom: "11", start: 5026943, end: 5426943 });
    }
    expect(parseRegionLoose("x:1-100")).toEqual({ chrom: "X", start: 1, end: 100 });
    expect(parseRegionLoose("MT:1-100")).toEqual({ chrom: "MT", start: 1, end: 100 });
    expect(parseRegionLoose("chrM:1-100")).toEqual({ chrom: "MT", start: 1, end: 100 });
  });

  it("does not limit the width: that is the caller's", () => {
    expect(parseRegionLoose("11:1-90000000")).toEqual({ chrom: "11", start: 1, end: 90000000 });
  });

  it("refuses what is not a region", () => {
    for (const raw of ["", "nonsense", "11:0-100", "11:100-50", "23:1-100", "26:1-100", "0:1-100", "11:1-", "11:a-b", "1".repeat(80)]) {
      expect(parseRegionLoose(raw)).toBeNull();
    }
  });
});
