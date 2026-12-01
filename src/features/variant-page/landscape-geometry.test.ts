import { describe, expect, it } from "vitest";
import { type FamilyView } from "@/features/variant-page/family";
import {
  buildGeometry,
  COLUMN_HIT_MAX,
  HIT_RADIUS,
  hitTest,
  plotDims,
  TOP_PAD,
  type Geometry,
} from "@/features/variant-page/landscape-geometry";
import { makeRow, sampleView, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { type Ancestry } from "@/lib/constants";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";

/**
 * Layout and hit-testing are pure functions of the family's columns, so the
 * expected numbers below are worked out by hand from the documented formulas
 * rather than read back from the code under test:
 *
 *   smallRows() at 900px wide, regular layout: 46px left margin and 14px right
 *   margin leave 840px of plot, six phenotypes make 140px slots, so phenotype t
 *   sits at x = 46 + 140 * (t + 0.5). Four lanes of 100px, each under a 22px
 *   title and followed by a 6px gap, start at y = 24 + 128 * lane. The strongest
 *   result is 1e-12 (-log10 p = 12), which makes the axis run 0..15.
 */

const stat = (pval: number, beta: number | null = 0.1) => ({ pval, beta, se: 0.01, af: 0.2, maf: 0.2 });

/** Mark indexes of one lane, in the order the geometry stores them. */
const laneMarks = (geo: Geometry, lane: number): number[] =>
  Array.from({ length: geo.panelStart[lane + 1] - geo.panelStart[lane] }, (_, i) => geo.panelStart[lane] + i);

/** The mark that phenotype `code` has in `lane`. */
function markOf(view: FamilyView, geo: Geometry, code: string, lane: number): number {
  const t = view.indexOfCode.get(code);
  const mark = laneMarks(geo, lane).find((candidate) => geo.pointT[candidate] === t);
  if (t === undefined || mark === undefined) throw new Error(`${code} has no mark in lane ${lane}`);
  return mark;
}

/** Zero-padded codes sort numerically, so a phenotype's x position equals its creation index. */
const codeOf = (index: number) => `t${String(index).padStart(4, "0")}`;

/** `count` phenotypes, each with an All-mega result of p = 0.5 unless `strong` overrides it by index. */
function denseView(count: number, strong: Readonly<Record<number, number>> = {}): FamilyView {
  return sampleView(
    Array.from({ length: count }, (_, i) => makeRow(codeOf(i), "C", { "all-mega": stat(strong[i] ?? 0.5) })),
  );
}

/** The p-value `rows` supplied for one phenotype in one ancestry. */
function suppliedP(rows: ReturnType<typeof smallRows>, code: string, ancestry: Ancestry): number {
  const p = rows.find((row) => row.trait === code)?.stats[ancestry].pval;
  if (p === null || p === undefined) throw new Error(`${code} has no ${ancestry} result`);
  return p;
}

describe("plotDims", () => {
  it("stacks the lanes from a 2px margin: a 22px title, a 100px plot and a 6px gap each, then the category strip", () => {
    expect(plotDims(false, 4)).toEqual({
      panelHeight: 100,
      tops: [24, 152, 280, 408],
      stripTop: 516,
      stripHeight: 20,
      height: 542,
    });
  });

  it("uses shorter lanes when compact", () => {
    expect(plotDims(true, 4)).toEqual({
      panelHeight: 76,
      tops: [24, 128, 232, 336],
      stripTop: 420,
      stripHeight: 20,
      height: 446,
    });
    expect(plotDims(true, 1).height).toBeLessThan(plotDims(false, 1).height);
  });

  it("gives a single-lane plot generous vertical breathing room while keeping multi-lane heights compact", () => {
    expect(plotDims(false, 1)).toEqual({
      panelHeight: 148,
      tops: [24],
      stripTop: 180,
      stripHeight: 20,
      height: 206,
    });
    expect(plotDims(true, 1)).toEqual({
      panelHeight: 104,
      tops: [24],
      stripTop: 136,
      stripHeight: 20,
      height: 162,
    });
    expect(plotDims(false, 3).height - plotDims(false, 2).height).toBe(22 + 100 + 6);
    expect(plotDims(true, 3).height - plotDims(true, 2).height).toBe(22 + 76 + 6);
  });

  it("always reserves one lane, even for a view in which no ancestry supplied anything", () => {
    expect(plotDims(false, 0)).toEqual(plotDims(false, 1));
    expect(plotDims(true, 0)).toEqual(plotDims(true, 1));
    expect(plotDims(false, 0).tops).toHaveLength(1);
  });

  it("compacts lane heights for 5 or more lanes so multi-group stacks fit better above the fold", () => {
    expect(plotDims(false, 6)).toEqual({
      panelHeight: 78,
      tops: [24, 130, 236, 342, 448, 554],
      stripTop: 640,
      stripHeight: 20,
      height: 666,
    });
    expect(plotDims(true, 6).panelHeight).toBe(64);
    expect(plotDims(false, 6).height).toBeLessThan(2 + 6 * 128 + 2 + 26);
  });

  it("leaves room for each lane's title above it and keeps the category strip below the last lane", () => {
    for (const compact of [false, true]) {
      for (const lanes of [1, 2, 3, 4, 5, 6]) {
        const dims = plotDims(compact, lanes);
        expect(dims.tops).toHaveLength(lanes);
        dims.tops.slice(1).forEach((top, i) => {
          expect(top - 22).toBeGreaterThanOrEqual(dims.tops[i] + dims.panelHeight);
        });
        expect(dims.stripTop).toBeGreaterThan(dims.tops[lanes - 1] + dims.panelHeight);
        expect(dims.height).toBeGreaterThanOrEqual(dims.stripTop + dims.stripHeight);
      }
    }
  });
});

describe("buildGeometry", () => {
  const rows = smallRows();
  const view = sampleView(rows);
  const geo = buildGeometry(view, 900, false);
  const lane = (ancestry: Ancestry) => ANCESTRIES.indexOf(ancestry);

  describe("lanes and marks", () => {
    it("lays out one lane per ancestry that supplied results", () => {
      expect(view.panels).toHaveLength(4);
      expect(geo.dims).toEqual(plotDims(false, 4));
      expect(geo.panelStart).toHaveLength(5);
    });

    it("gives a view that only some ancestries supplied only those lanes, with no empty lane for the others", () => {
      const partial = sampleView([
        makeRow("a", "C", { "all-mega": stat(0.01), pakistan: stat(0.2) }),
        makeRow("b", "C", { "all-mega": stat(0.3) }),
      ]);
      const g = buildGeometry(partial, 900, false);
      expect(partial.panels.map((panel) => panel.ancestry)).toEqual(["all-mega", "pakistan"]);
      expect(g.dims.tops).toHaveLength(2);
      expect(g.panelStart).toEqual([0, 2, 3]);
      expect(Array.from(g.pointPanel.slice(0, 3))).toEqual([0, 0, 1]);
    });

    it("draws one mark per supplied result and none for a result that was not supplied", () => {
      expect(geo.panelStart).toEqual([0, 6, 10, 11, 12]);
      const codes = (index: number) => laneMarks(geo, index).map((mark) => view.code[geo.pointT[mark]]);
      expect(codes(lane("all-mega"))).toEqual(["bmi", "weight", "hba1c", "hdl", "ldl", "mystery"]);
      expect(codes(lane("bangladesh"))).toEqual(["bmi", "weight", "hba1c", "hdl"]);
      expect(codes(lane("pakistan"))).toEqual(["bmi"]);
      expect(codes(lane("srilanka"))).toEqual(["hba1c"]);
      expect(Array.from(geo.pointPanel.slice(0, 12))).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 3]);
    });

    it("puts each phenotype in its own x slot, evenly across the plot and half a slot in from either edge", () => {
      expect(geo).toMatchObject({ width: 900, left: 46, right: 14, plotWidth: 840, count: 6 });
      [0, 1, 2, 3, 4, 5].forEach((t) => expect(geo.xOf(t)).toBeCloseTo(46 + 140 * (t + 0.5), 9));
      for (let mark = 0; mark < geo.panelStart[4]; mark += 1) {
        expect(geo.px[mark]).toBeCloseTo(46 + 140 * (geo.pointT[mark] + 0.5), 3);
      }
    });

    it("puts every mark at the height of its -log10(p) on the one axis, inside its own lane with top inner padding", () => {
      let checked = 0;
      const innerHeight = 100 - TOP_PAD;
      ANCESTRIES.forEach((ancestry, index) => {
        for (const mark of laneMarks(geo, index)) {
          const q = -Math.log10(suppliedP(rows, view.code[geo.pointT[mark]], ancestry));
          const top = 24 + 128 * index;
          expect(geo.py[mark]).toBeCloseTo(top + 100 - (q / 15) * innerHeight, 3);
          expect(geo.py[mark]).toBeGreaterThanOrEqual(top + TOP_PAD);
          expect(geo.py[mark]).toBeLessThanOrEqual(top + 100);
          checked += 1;
        }
      });
      expect(checked).toBe(12);
      // The strongest result, bmi in All-mega at 1e-12, is 12 of the axis's 15 within the 90px inner span: 124 - 72 = 52.
      expect(geo.py[markOf(view, geo, "bmi", lane("all-mega"))]).toBeCloseTo(52, 3);
    });

    it("flags a mark significant against its own ancestry's threshold", () => {
      const flags = (index: number) => laneMarks(geo, index).map((mark) => geo.pointSig[mark]);
      expect(flags(lane("all-mega"))).toEqual([1, 1, 1, 1, 0, 0]);
      expect(flags(lane("bangladesh"))).toEqual([1, 1, 0, 0]);
      expect(flags(lane("pakistan"))).toEqual([1]);
      expect(flags(lane("srilanka"))).toEqual([0]);
      // Pakistan tested a single phenotype (threshold 0.05), so bmi's 0.02 counts there. And a phenotype that
      // is significant somewhere (hba1c, in All-mega) is not significant in the lane where it is weak.
      expect(geo.pointSig[markOf(view, geo, "bmi", lane("pakistan"))]).toBe(1);
      expect(geo.pointSig[markOf(view, geo, "hba1c", lane("all-mega"))]).toBe(1);
      expect(geo.pointSig[markOf(view, geo, "hba1c", lane("bangladesh"))]).toBe(0);
    });

    it("judges one p-value differently in two lanes when their denominators differ", () => {
      // All-mega tests 8 phenotypes (threshold 0.00625) and Bangladesh tests one (0.05): p = 0.01 fails the first and passes the second.
      const filler = Array.from({ length: 7 }, (_, i) => makeRow(`f${i}`, "C", { "all-mega": stat(0.9) }));
      const contrast = sampleView([makeRow("x", "C", { "all-mega": stat(0.01), bangladesh: stat(0.01) }), ...filler]);
      const g = buildGeometry(contrast, 900, false);
      expect(g.pointSig[markOf(contrast, g, "x", 0)]).toBe(0);
      expect(g.pointSig[markOf(contrast, g, "x", 1)]).toBe(1);
    });

    it("agrees with the family's own per-ancestry significance columns", () => {
      view.panels.forEach((_panel, index) => {
        for (const mark of laneMarks(geo, index)) {
          expect(geo.pointSig[mark]).toBe(view.cols[index].sig[geo.pointT[mark]]);
        }
      });
      expect(Array.from(geo.pointSig.slice(0, 12)).filter(Boolean)).toHaveLength(7);
    });
  });

  describe("the y axis", () => {
    it("is linear while every result is within reach, and clamps anything beyond its top with TOP_PAD clearance", () => {
      expect(geo.axis).toEqual({ max: 15, ticks: [0, 5, 10, 15], breakAt: null });
      const top = geo.dims.tops[0];
      expect(geo.yOf(0, top)).toBe(top + 100);
      expect(geo.yOf(7.5, top)).toBeCloseTo(top + 100 - (100 - TOP_PAD) / 2, 9);
      expect(geo.yOf(15, top)).toBe(top + TOP_PAD);
      expect(geo.yOf(1e9, top)).toBe(top + TOP_PAD);
    });

    it("is shared by every lane, so equal p-values stand equally high above their own lane's floor", () => {
      const same = sampleView([
        makeRow("same", "C", { "all-mega": stat(1e-9), bangladesh: stat(1e-9), pakistan: stat(1e-9) }),
        makeRow("other", "C", { "all-mega": stat(0.4) }),
      ]);
      const g = buildGeometry(same, 900, false);
      const heights = [0, 1, 2].map((index) => {
        const mark = markOf(same, g, "same", index);
        return g.dims.tops[index] + 100 - g.py[mark];
      });
      expect(heights[0]).toBeGreaterThan(50);
      expect(heights[1]).toBeCloseTo(heights[0], 3);
      expect(heights[2]).toBeCloseTo(heights[0], 3);
    });

    it("does not stretch a lane to its own strongest result", () => {
      // Bangladesh's best is 4e-6 (q 5.4) but the axis is sized by All-mega's 12: it reaches only a third of the way up the lane.
      const mark = markOf(view, geo, "bmi", lane("bangladesh"));
      const climb = geo.dims.tops[1] + 100 - geo.py[mark];
      expect(climb).toBeCloseTo((-Math.log10(4e-6) / 15) * (100 - TOP_PAD), 3);
      expect(climb).toBeLessThan(40);
    });

    it("always reaches the highest threshold line, even when every result is weaker than it", () => {
      // 200 phenotypes, all p = 0.5: the threshold 0.05 / 200 = 2.5e-4 (q 3.6) is far above the strongest result (q 0.3),
      // and above the 0..3 axis that a floor of 2 would give on its own.
      const weak = denseView(200);
      const g = buildGeometry(weak, 900, false);
      const thresholdQ = -Math.log10(0.05 / 200);
      const top = g.dims.tops[0];
      expect(g.axis.max).toBeGreaterThanOrEqual(thresholdQ);
      expect(g.yOf(thresholdQ, top)).toBeGreaterThan(top + TOP_PAD);
      expect(g.yOf(thresholdQ, top)).toBeLessThan(top + g.dims.panelHeight);
    });

    it("keeps every lane's threshold line inside the lane", () => {
      view.panels.forEach((panel, index) => {
        const y = geo.yOf(-Math.log10(panel.threshold!), geo.dims.tops[index]);
        expect(y).toBeGreaterThan(geo.dims.tops[index] + TOP_PAD);
        expect(y).toBeLessThan(geo.dims.tops[index] + 100);
      });
    });

    describe("when a result is far stronger than the rest", () => {
      const strong = sampleView([
        makeRow("big", "C", { "all-mega": stat(1e-120) }),
        makeRow("small", "C", { "all-mega": stat(0.2) }),
      ]);
      const broken = buildGeometry(strong, 900, false);
      const top = broken.dims.tops[0]; // 24; single lane runs 24..172 (panelHeight 148, innerHeight 138)
      const bottom = top + broken.dims.panelHeight;
      const innerHeight = broken.dims.panelHeight - TOP_PAD;
      const lowHeight = innerHeight * 0.78;

      it("compresses the axis above 20 and ends it at the strongest result", () => {
        expect(broken.axis.breakAt).toBe(20);
        expect(broken.axis.max).toBeGreaterThanOrEqual(120);
        expect(broken.axis.ticks).toEqual([0, 5, 10, 15, 20, 50, 100, broken.axis.max]);
      });

      it("gives the first 20 units 78% of the inner span, leaves a 6px gap at the break, and keeps the top padded by TOP_PAD", () => {
        expect(broken.yOf(0, top)).toBe(bottom);
        expect(broken.yOf(20, top)).toBeCloseTo(bottom - lowHeight, 9);
        expect(broken.yOf(20.0001, top)).toBeCloseTo(bottom - lowHeight - 6, 3);
        const halfway = 20 + (broken.axis.max - 20) / 2;
        const yBreakTop = bottom - lowHeight - 6;
        expect(broken.yOf(halfway, top)).toBeCloseTo((yBreakTop + top + TOP_PAD) / 2, 9);
        expect(broken.yOf(broken.axis.max, top)).toBeCloseTo(top + TOP_PAD, 9);
        expect(broken.yOf(1e9, top)).toBeCloseTo(top + TOP_PAD, 9);
        // Above the break 100 units occupy less height than the 20 below it.
        expect(broken.yOf(20, top) - broken.yOf(120, top)).toBeLessThan(bottom - broken.yOf(20, top));
      });

      it("never draws a stronger result lower than a weaker one", () => {
        let previous = Number.POSITIVE_INFINITY;
        for (let q = 0; q <= broken.axis.max; q += 0.5) {
          const y = broken.yOf(q, top);
          expect(y).toBeLessThanOrEqual(previous);
          previous = y;
        }
        expect(previous).toBeCloseTo(top + TOP_PAD, 9);
      });

      it("applies to every lane, because the scale is shared", () => {
        const twoLanes = sampleView([
          makeRow("big", "C", { "all-mega": stat(1e-120), bangladesh: stat(0.2) }),
          makeRow("small", "C", { "all-mega": stat(0.2), bangladesh: stat(0.3) }),
        ]);
        const g = buildGeometry(twoLanes, 900, false);
        expect(g.axis.breakAt).toBe(20);
        // Bangladesh has nothing strong, yet its p = 0.2 (q 0.699) sits on the compressed scale: 0.699 / 20 of the 70.2px below the break.
        const mark = markOf(twoLanes, g, "big", 1);
        expect(g.py[mark]).toBeCloseTo(g.dims.tops[1] + 100 - (-Math.log10(0.2) / 20) * ((100 - TOP_PAD) * 0.78), 3);
      });
    });

    const axisFor = (strongest: number) => buildGeometry(sampleView([
      makeRow("a", "C", { "all-mega": stat(strongest) }),
      makeRow("b", "C", { "all-mega": stat(0.5) }),
    ]), 900, false).axis;

    it("keeps a plain axis when the strongest result is 1e-39, which a linear axis can still show", () => {
      expect(axisFor(1e-39).breakAt).toBeNull();
    });

    it("breaks the axis at 20 when the strongest result is 1e-45, beyond what a linear axis shows", () => {
      expect(axisFor(1e-45).breakAt).toBe(20);
    });
  });

  describe("category runs", () => {
    it("groups the phenotypes of each category into one run along x", () => {
      expect(geo.runs).toEqual([
        { category: 0, from: 0, to: 1 },
        { category: 1, from: 2, to: 2 },
        { category: 2, from: 3, to: 4 },
        { category: 3, from: 5, to: 5 },
      ]);
    });

    it("covers every phenotype exactly once, in order, whatever the number of categories", () => {
      const big = sampleView(syntheticRows(300));
      const g = buildGeometry(big, 900, false);
      expect(g.runs).toHaveLength(big.categories.length);
      expect(g.runs.length).toBeGreaterThan(5);
      expect(g.runs[0].from).toBe(0);
      expect(g.runs[g.runs.length - 1].to).toBe(big.n - 1);
      g.runs.slice(1).forEach((run, i) => expect(run.from).toBe(g.runs[i].to + 1));
      g.runs.forEach((run, i) => expect(run.category).toBe(i));
    });
  });

  describe("sizing", () => {
    it("keeps tighter margins and shorter lanes when compact", () => {
      const compact = buildGeometry(view, 400, true);
      expect(compact).toMatchObject({ width: 400, left: 44, right: 8, plotWidth: 348 });
      expect(compact.dims).toEqual(plotDims(true, 4));
      expect(compact.xOf(0)).toBeCloseTo(44 + (0.5 / 6) * 348, 9);
    });

    it("never lets the plot area collapse below a pixel, however narrow the width", () => {
      const sliver = buildGeometry(view, 10, false);
      expect(sliver.plotWidth).toBe(1);
      expect(Number.isFinite(sliver.xOf(5))).toBe(true);
    });

    it("centres a lone phenotype", () => {
      const lone = sampleView([makeRow("only", "C", { "all-mega": stat(0.3) })]);
      expect(buildGeometry(lone, 900, false).xOf(0)).toBeCloseTo(46 + 420, 9);
    });

    it("copes with a view that has no results at all, still reserving one lane", () => {
      const empty = sampleView([makeRow("nothing", "C", {})]);
      expect(empty.n).toBe(0);
      const g = buildGeometry(empty, 600, true);
      expect(g.count).toBe(0);
      expect(g.panelStart).toEqual([0]);
      expect(g.runs).toEqual([]);
      expect(g.dims).toEqual(plotDims(true, 1));
      expect(hitTest(g, 100, 100)).toBeNull();
    });
  });
});

describe("hitTest with few phenotypes, which it hits by column", () => {
  const view = sampleView(smallRows());
  const geo = buildGeometry(view, 900, false);
  const tops = geo.dims.tops;

  it("is in column mode for this view", () => {
    expect(view.n).toBeLessThanOrEqual(COLUMN_HIT_MAX);
  });

  it("returns the phenotype under the pointer and the lane nearest it, anchored on the column's centre at the pointer's height", () => {
    const hit = hitTest(geo, 406, tops[2] + 50)!; // 10px right of phenotype 2's centre (396), in the middle of the third lane
    expect(hit).toMatchObject({ t: 2, panel: 2, y: tops[2] + 50 });
    expect(hit.x).toBeCloseTo(396, 9);
  });

  it("reads the column from the horizontal position alone", () => {
    [0, 1, 2, 3, 4, 5].forEach((t) => {
      expect(hitTest(geo, 46 + 140 * t + 20, tops[0] + 50)?.t).toBe(t);
      expect(hitTest(geo, 46 + 140 * t + 120, tops[0] + 50)?.t).toBe(t);
    });
  });

  it("reads the lane from the pointer's height, including the title above a lane and the gap below one", () => {
    tops.forEach((top, index) => {
      expect(hitTest(geo, 300, top + 50)?.panel).toBe(index);
      expect(hitTest(geo, 300, top + 100 + 4)?.panel).toBe(index); // just under the lane, in the gap: still this lane
    });
    expect(hitTest(geo, 300, tops[0] - 10)?.panel).toBe(0); // the first lane's title strip
    expect(hitTest(geo, 300, tops[1] - 8)?.panel).toBe(1); // the title strip is closer to the lane beneath it
  });

  it("hits a column even in a lane where that phenotype has no result, because the card lists every ancestry", () => {
    const mystery = view.indexOfCode.get("mystery")!; // All-mega only
    const srilanka = ANCESTRIES.indexOf("srilanka");
    expect(hitTest(geo, geo.xOf(mystery), tops[srilanka] + 50)).toMatchObject({ t: mystery, panel: srilanka });
  });

  it("clamps to the first and last phenotype just beyond the plot area's edges", () => {
    expect(hitTest(geo, geo.left - 1, tops[0] + 50)?.t).toBe(0);
    expect(hitTest(geo, geo.left + geo.plotWidth + 1, tops[0] + 50)?.t).toBe(5);
  });

  it("misses beside the plot area", () => {
    expect(hitTest(geo, geo.left - 3, tops[0] + 50)).toBeNull();
    expect(hitTest(geo, geo.left + geo.plotWidth + 3, tops[0] + 50)).toBeNull();
    expect(hitTest(geo, 0, tops[0] + 50)).toBeNull();
    expect(hitTest(geo, geo.width, tops[0] + 50)).toBeNull();
  });

  it("misses above the first lane's title and in the category strip below the last lane", () => {
    expect(hitTest(geo, 300, 0)).toBeNull();
    expect(hitTest(geo, 300, geo.dims.stripTop + 1)).toBeNull();
    expect(hitTest(geo, 300, geo.dims.height)).toBeNull();
  });

  it("does not need a touch radius: a finger and a cursor hit the same column", () => {
    expect(hitTest(geo, 300, tops[1] + 50, true)).toEqual(hitTest(geo, 300, tops[1] + 50, false));
  });
});

describe("hitTest with many phenotypes, which it hits by nearest mark", () => {
  // 200 phenotypes, All-mega only: threshold 0.05 / 200 = 2.5e-4. Most are p = 0.5 (a grey crowd along the floor of the lane);
  // t100 is just under the threshold and t101 just over it, so they stand 4.2px apart at almost the same height, high in the lane.
  const view = denseView(200, { 100: 2.4e-4, 101: 2.6e-4 });
  const geo = buildGeometry(view, 900, false);
  const quiet = markOf(view, geo, codeOf(50), 0);
  const signif = markOf(view, geo, codeOf(100), 0);
  const nearQuiet = markOf(view, geo, codeOf(101), 0);
  const tOf = (index: number) => view.indexOfCode.get(codeOf(index))!;

  it("is past the column limit and has the marks these tests expect", () => {
    expect(view.n).toBeGreaterThan(COLUMN_HIT_MAX);
    expect(geo.pointSig[signif]).toBe(1);
    expect(geo.pointSig[nearQuiet]).toBe(0);
    expect(geo.pointSig[quiet]).toBe(0);
    expect(HIT_RADIUS.touch).toBeGreaterThan(HIT_RADIUS.mouse);
  });

  it("finds the mark under the pointer and anchors on that mark rather than on the pointer", () => {
    const hit = hitTest(geo, geo.px[quiet] + 2, geo.py[quiet] - 2)!;
    expect(hit.t).toBe(tOf(50));
    expect(hit.panel).toBe(0);
    expect(hit.x).toBe(geo.px[quiet]);
    expect(hit.y).toBe(geo.py[quiet]);
  });

  it("reaches a quiet mark only within the pointer radius, and a fingertip further than a cursor", () => {
    const x = geo.px[quiet];
    const y = geo.py[quiet];
    const inside = HIT_RADIUS.mouse - 2;
    const between = (HIT_RADIUS.mouse + HIT_RADIUS.touch) / 2;
    const outside = HIT_RADIUS.touch + 2;
    expect(hitTest(geo, x, y - inside)?.t).toBe(tOf(50));
    expect(hitTest(geo, x, y - between)).toBeNull();
    expect(hitTest(geo, x, y - between, true)?.t).toBe(tOf(50));
    expect(hitTest(geo, x, y - outside, true)).toBeNull();
  });

  it("enforces the unscaled pointer radius even for a significant mark", () => {
    // Only t100 is significant here. Both quiet and significant marks must be within the unscaled pointer radius.
    const lone = denseView(200, { 100: 2.4e-4 });
    const g = buildGeometry(lone, 900, false);
    const sig = markOf(lone, g, codeOf(100), 0);
    const grey = markOf(lone, g, codeOf(50), 0);
    expect(g.pointSig[sig]).toBe(1);
    const inside = HIT_RADIUS.mouse;
    const outside = HIT_RADIUS.mouse * 1.2;
    expect(hitTest(g, g.px[sig], g.py[sig] + inside)?.t).toBe(lone.indexOfCode.get(codeOf(100)));
    expect(hitTest(g, g.px[grey], g.py[grey] - outside)).toBeNull();
    expect(hitTest(g, g.px[sig], g.py[sig] + outside)).toBeNull();
    // Touch radius is larger, so 1.2 mouse radii is still inside the fingertip radius.
    expect(hitTest(g, g.px[sig], g.py[sig] + outside, true)?.t).toBe(lone.indexOfCode.get(codeOf(100)));
  });

  it("lets a significant mark win over a quiet one that is up to twice as close (squared weight 0.25)", () => {
    const along = (fraction: number) => ({
      x: geo.px[signif] + fraction * (geo.px[nearQuiet] - geo.px[signif]),
      y: geo.py[signif] + fraction * (geo.py[nearQuiet] - geo.py[signif]),
    });
    const distance = (mark: number, at: { x: number; y: number }) => Math.hypot(geo.px[mark] - at.x, geo.py[mark] - at.y);

    // 65% of the way to the quiet mark (< 2/3): the quiet one is nearly twice as close, but weighted distance still favours significant.
    const favoursSig = along(0.65);
    expect(distance(nearQuiet, favoursSig)).toBeLessThan(distance(signif, favoursSig));
    expect(hitTest(geo, favoursSig.x, favoursSig.y)?.t).toBe(tOf(100));

    // At 70% (> 2/3) the quiet mark is more than twice as close, so it wins.
    const favoursQuiet = along(0.70);
    expect(hitTest(geo, favoursQuiet.x, favoursQuiet.y)?.t).toBe(tOf(101));
  });

  it("returns null when no mark is within reach, for a cursor and for a finger", () => {
    // Mid-lane, mid-plot: 40px from the pair near the top and 42px from the crowd along the floor.
    const x = geo.left + geo.plotWidth / 2;
    const y = geo.dims.tops[0] + 50;
    expect(hitTest(geo, x, y)).toBeNull();
    expect(hitTest(geo, x, y, true)).toBeNull();
  });

  it("still refuses a pointer outside the plot's horizontal extent, even with a mark within reach", () => {
    const first = markOf(view, geo, codeOf(0), 0);
    const x = geo.left - 5;
    expect(Math.hypot(geo.px[first] - x, 0)).toBeLessThan(HIT_RADIUS.mouse);
    expect(hitTest(geo, x, geo.py[first])).toBeNull();
    const last = markOf(view, geo, codeOf(199), 0);
    const beyond = geo.left + geo.plotWidth + 5;
    expect(Math.hypot(geo.px[last] - beyond, 0)).toBeLessThan(HIT_RADIUS.mouse);
    expect(hitTest(geo, beyond, geo.py[last])).toBeNull();
  });

  it("reports the lane of the mark it found when a phenotype has results in several ancestries", () => {
    const two = sampleView(Array.from({ length: 150 }, (_, i) => makeRow(codeOf(i), "C", { "all-mega": stat(0.5), pakistan: stat(0.3) })));
    const g = buildGeometry(two, 900, false);
    expect(two.panels.map((panel) => panel.ancestry)).toEqual(["all-mega", "pakistan"]);
    const pakistan = markOf(two, g, codeOf(75), 1);
    expect(hitTest(g, g.px[pakistan], g.py[pakistan] - 3)).toMatchObject({ t: two.indexOfCode.get(codeOf(75)), panel: 1 });
    const allMega = markOf(two, g, codeOf(75), 0);
    expect(hitTest(g, g.px[allMega], g.py[allMega] - 3)).toMatchObject({ t: two.indexOfCode.get(codeOf(75)), panel: 0 });
  });

  it("switches from columns to marks exactly past 120 phenotypes", () => {
    // The same pointer, in empty space high in the lane: a column hit needs no mark under it, a mark hit does.
    const probe = (count: number) => {
      const v = denseView(count);
      const g = buildGeometry(v, 900, false);
      return hitTest(g, g.left + g.plotWidth / 2, g.dims.tops[0] + 20);
    };
    expect(COLUMN_HIT_MAX).toBe(120);
    expect(probe(120)).not.toBeNull();
    expect(probe(121)).toBeNull();
  });
});

describe("at the 10,000-phenotype cap", () => {
  const rows = syntheticRows(10_000);
  const view = sampleView(rows);

  it("lays out four lanes, gives every supplied result a mark, and does it in time that rules out quadratic work", () => {
    const supplied = rows.reduce((total, row) => total + ANCESTRIES.filter((a) => row.stats[a].pval !== null).length, 0);
    const started = performance.now();
    const geo = buildGeometry(view, 900, false);
    const elapsed = performance.now() - started;
    expect(view.panels).toHaveLength(4);
    expect(view.n).toBeGreaterThan(9_900);
    expect(geo.panelStart[geo.panelStart.length - 1]).toBe(supplied);
    // Measured 2026-10-11: 9,993 phenotypes and 28,286 marks laid out in 2.6 ms. The ceiling guards against O(n^2), not a benchmark.
    expect(elapsed).toBeLessThan(1_500);
  });

  it("hit-tests all those marks fast enough to follow the pointer", () => {
    const geo = buildGeometry(view, 900, false);
    const calls = 1_000;
    const started = performance.now();
    let hits = 0;
    for (let i = 0; i < calls; i += 1) {
      if (hitTest(geo, geo.left + ((i * 37) % geo.plotWidth), 20 + ((i * 11) % 480))) hits += 1;
    }
    const perCall = (performance.now() - started) / calls;
    expect(view.n).toBeGreaterThan(COLUMN_HIT_MAX);
    expect(hits).toBeGreaterThan(0);
    // Measured 2026-10-11: 0.055 ms per call over those 28,286 marks, against a ~16 ms frame. The ceiling leaves orders of magnitude of headroom.
    expect(perCall).toBeLessThan(5);
  });
});
