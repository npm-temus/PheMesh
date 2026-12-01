import { describe, expect, it } from "vitest";
import { FOREST_WIDTH, forestRows, forestScale, interval } from "@/features/variant-page/forest";
import { makeRow, sampleView, smallRows } from "@/features/variant-page/test-fixtures";

describe("forest rows", () => {
  const view = sampleView(smallRows());
  const bmi = view.indexOfCode.get("bmi")!;

  it("has a row for every ancestry that supplied ANY result, in ancestry order", () => {
    expect(forestRows(view, bmi).map((row) => row.ancestry)).toEqual(["all-mega", "bangladesh", "pakistan", "srilanka"]);
    const sparse = sampleView([makeRow("a", "C", { bangladesh: { pval: 0.1 } }), makeRow("b", "C", { srilanka: { pval: 0.2 } })]);
    expect(forestRows(sparse, 0).map((row) => row.ancestry)).toEqual(["bangladesh", "srilanka"]);
  });

  it("marks an ancestry that tested other phenotypes but not this one as not supplied, with nothing invented", () => {
    const row = forestRows(view, bmi).find((r) => r.ancestry === "srilanka")!;
    expect(row).toMatchObject({ supplied: false, p: null, beta: null, se: null, af: null, significant: false, atFloor: false });
  });

  it("carries p, beta, se, allele frequency and significance for a supplied result", () => {
    const row = forestRows(view, bmi).find((r) => r.ancestry === "bangladesh")!;
    expect(row).toMatchObject({ supplied: true, p: 4e-6, beta: 0.09, se: 0.02, af: 0.3, significant: true });
  });

  it("keeps a missing estimate as null, never zero", () => {
    const mystery = forestRows(view, view.indexOfCode.get("mystery")!)[0];
    expect(mystery).toMatchObject({ supplied: true, p: 0.07, beta: null, se: null });
  });

  it("flags a p-value at the floor", () => {
    const floor = sampleView([makeRow("a", "C", { "all-mega": { pval: 0, beta: 1, se: 0.1 } })]);
    expect(forestRows(floor, 0)[0]).toMatchObject({ supplied: true, atFloor: true, significant: true });
  });

  it("carries each phenotype and stratum's supplied sample, case, and control counts without replacing zero", () => {
    const view = sampleView([
      makeRow("a", "C", {
        "all-mega": { pval: 0.1, num_samples: 4321, num_cases: 1200, num_controls: 3121 },
        bangladesh: { pval: 0.2, num_samples: 0, num_cases: 0, num_controls: 0 },
      }),
      makeRow("b", "C", { "all-mega": { pval: 0.3, num_samples: 1234 } }),
    ]);
    expect(forestRows(view, 0).map((row) => row.numSamples)).toEqual([4321, 0]);
    expect(forestRows(view, 0).map((row) => [row.numCases, row.numControls])).toEqual([[1200, 3121], [0, 0]]);
    expect(forestRows(view, 1).map((row) => row.numSamples)).toEqual([1234, null]);
    expect(forestRows(view, 1).map((row) => [row.numCases, row.numControls])).toEqual([[null, null], [null, null]]);
  });
});

describe("the 95% interval", () => {
  it("is beta plus and minus 1.96 standard errors", () => {
    const [low, high] = interval({ beta: 0.5, se: 0.1 })!;
    expect(low).toBeCloseTo(0.304, 10);
    expect(high).toBeCloseTo(0.696, 10);
  });

  it("is absent without an estimate or without a positive standard error", () => {
    expect(interval({ beta: null, se: 0.1 })).toBeNull();
    expect(interval({ beta: 0.5, se: null })).toBeNull();
    expect(interval({ beta: 0.5, se: 0 })).toBeNull();
    expect(interval({ beta: 0.5, se: -0.2 })).toBeNull();
  });
});

describe("the shared axis", () => {
  it("is symmetric about zero and puts beta = 0 in the middle", () => {
    const scale = forestScale([{ beta: 0.4, se: 0.1 }, { beta: -0.2, se: null }]);
    expect(scale.x(0)).toBeCloseTo(FOREST_WIDTH / 2, 10);
    expect(scale.x(0.3) - scale.x(0)).toBeCloseTo(scale.x(0) - scale.x(-0.3), 10);
  });

  it("brackets every point and 95% interval cleanly inside the labeled outer ticks", () => {
    const rows = [{ beta: 0.4, se: 0.1 }, { beta: -0.2, se: 0.3 }];
    const scale = forestScale(rows);
    expect(scale.step).toBe(1);
    expect(scale.extent).toBeCloseTo(1.1, 10);
    for (const row of rows) {
      const [low, high] = interval(row)!;
      expect(low).toBeGreaterThanOrEqual(-scale.step);
      expect(high).toBeLessThanOrEqual(scale.step);
      expect(scale.x(low)).toBeGreaterThanOrEqual(scale.x(-scale.step));
      expect(scale.x(high)).toBeLessThanOrEqual(scale.x(scale.step));
      expect(scale.x(low)).toBeGreaterThanOrEqual(0);
      expect(scale.x(high)).toBeLessThanOrEqual(FOREST_WIDTH);
    }

    // Regression case: β = +1.2 with SE = 0 must sit inside −1.5 .. +1.5, never overshoot +1.
    const single = forestScale([{ beta: 1.2, se: 0 }]);
    expect(single.step).toBe(1.5);
    expect(single.extent).toBeCloseTo(1.65, 10);
    expect(single.x(1.2)).toBeLessThan(single.x(single.step));
    expect(single.x(single.step)).toBeLessThan(FOREST_WIDTH);
  });

  it("has a minimum extent, so a tiny estimate is not stretched across the whole plot", () => {
    expect(forestScale([{ beta: 0.001, se: 0.0001 }]).step).toBe(0.1);
    expect(forestScale([{ beta: 0.001, se: 0.0001 }]).extent).toBeCloseTo(0.1 * 1.1, 10);
    expect(forestScale([]).step).toBe(0.1);
    expect(forestScale([]).extent).toBeCloseTo(0.1 * 1.1, 10);
  });

  it("still scales to a point with no positive SE, and ignores rows with no estimate", () => {
    expect(forestScale([{ beta: 2, se: null }, { beta: null, se: null }]).step).toBe(2);
    expect(forestScale([{ beta: 2, se: null }, { beta: null, se: null }]).extent).toBeCloseTo(2 * 1.1, 10);
    expect(forestScale([{ beta: 2, se: 0 }, { beta: 1, se: -5 }]).step).toBe(2);
    expect(forestScale([{ beta: 2, se: 0 }, { beta: 1, se: -5 }]).extent).toBeCloseTo(2 * 1.1, 10);
  });

  it("picks the smallest 1 / 1.5 / 2 / 2.5 / 5 × 10^k outer tick step >= max bound, scaling past 5", () => {
    expect(forestScale([{ beta: 0.05, se: null }]).step).toBe(0.1);
    expect(forestScale([{ beta: 0.12, se: null }]).step).toBe(0.15);
    expect(forestScale([{ beta: 1, se: null }]).step).toBe(1);
    expect(forestScale([{ beta: 1.2, se: null }]).step).toBe(1.5);
    expect(forestScale([{ beta: 2.1, se: null }]).step).toBe(2.5);
    expect(forestScale([{ beta: 40, se: null }]).step).toBe(50);
    expect(forestScale([{ beta: 100, se: null }]).step).toBe(100);
    expect(forestScale([{ beta: 500, se: null }]).step).toBe(500);
    expect(forestScale([{ beta: 1000, se: null }]).step).toBe(1000);
    expect(forestScale([]).step).toBe(0.1);
  });

  it("stays finite without NaN or Infinity for extreme finite beta and se values (>= 5e307)", () => {
    expect(interval({ beta: 1e308, se: 1e308 })).toBeNull();
    expect(interval({ beta: 1e308, se: 5e307 })).toBeNull();

    for (const rows of [
      [{ beta: 5e307, se: null }],
      [{ beta: 9e307, se: null }],
      [{ beta: 1e308, se: 1e308 }],
      [{ beta: 1.7e308, se: 0 }],
      [{ beta: Number.MAX_VALUE, se: null }],
      [{ beta: -1e308, se: 1e307 }],
    ]) {
      const scale = forestScale(rows);
      expect(Number.isFinite(scale.step)).toBe(true);
      expect(Number.isFinite(scale.extent)).toBe(true);
      expect(scale.step).toBeGreaterThan(0);
      expect(scale.extent).toBeGreaterThanOrEqual(scale.step);
      for (const value of [-scale.step, 0, scale.step, rows[0].beta!]) {
        const px = scale.x(value);
        expect(Number.isFinite(px)).toBe(true);
        expect(px).toBeGreaterThanOrEqual(0);
        expect(px).toBeLessThanOrEqual(FOREST_WIDTH);
      }
      expect(scale.x(0)).toBeCloseTo(FOREST_WIDTH / 2, 10);
    }
  });
});
