import { describe, expect, it } from "vitest";
import { AXIS_BREAK_Q, AXIS_BREAK_TRIGGER_Q } from "@/features/visualizations-next/axis-break";
import { buildPhewasMetadata } from "@/features/visualizations-next/phewas/server";
import { buildPhewasExactFamily, yAxisForMaximum } from "@/features/visualizations-next/phewas/view-model";
import { makeRow, singleAncestryRows, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES, SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { LOCAL_DATASET } from "@/lib/datasets";
import { SMALLEST_NORMAL } from "@/lib/pvalues";

const stat = (pval: number) => ({ pval, beta: 0.1, se: 0.1, af: 0.2, maf: 0.2 });

describe("the family a variant is tested in", () => {
  const rows = smallRows();
  const family = buildPhewasExactFamily(rows, ANCESTRIES);

  it("holds every phenotype with a supplied result in at least one ancestry, category first", () => {
    expect(family.activeRows.map((row) => row.trait)).toEqual(["bmi", "weight", "hba1c", "hdl", "ldl", "mystery"]);
  });

  it("includes the phenotypes only one ancestry tested", () => {
    // ldl and mystery have a result in all-mega alone.
    for (const trait of ["ldl", "mystery"]) {
      expect(family.hypotheses.filter((hypothesis) => hypothesis.trait === trait).map((hypothesis) => hypothesis.ancestry)).toEqual(["all-mega"]);
    }
  });

  it("tests each ancestry against 0.05 divided by the phenotypes IT supplied, counted from the rows", () => {
    for (const panel of family.panels) {
      const supplied = rows.filter((row) => row.stats[panel.ancestry].pval !== null).length;
      expect(panel.denominator).toBe(supplied);
      expect(panel.threshold).toBe(0.05 / supplied);
    }
    expect(family.panels.map((panel) => panel.denominator)).toEqual([6, 4, 1, 1]);
  });

  it("carries the supplied numbers, unchanged, at the phenotype's position", () => {
    for (const hypothesis of family.hypotheses) {
      const row = family.activeRows[hypothesis.traitIndex];
      expect(row.trait).toBe(hypothesis.trait);
      const source = row.stats[hypothesis.ancestry];
      expect(hypothesis.pval).toBe(source.pval);
      expect(hypothesis.beta).toBe(source.beta);
      expect(hypothesis.se).toBe(source.se);
      expect(hypothesis.af).toBe(source.af);
      expect(hypothesis.maf).toBe(source.maf);
      expect(hypothesis.q).toBeCloseTo(-Math.log10(source.pval!), 12);
      expect(hypothesis.atPValueFloor).toBe(false);
    }
  });

  it("labels a phenotype with its label, or its code when it has none, and files a missing category last", () => {
    const byTrait = new Map(family.hypotheses.map((hypothesis) => [hypothesis.trait, hypothesis]));
    expect(byTrait.get("bmi")).toMatchObject({ traitLabel: "Body mass index", category: "Anthropometry" });
    expect(byTrait.get("mystery")).toMatchObject({ traitLabel: "mystery", category: "Uncategorized" });
  });

  it("gives a panel only to an ancestry that supplied something", () => {
    expect(family.panels.map((panel) => panel.ancestry)).toEqual(["all-mega", "bangladesh", "pakistan", "srilanka"]);
    expect(buildPhewasExactFamily(singleAncestryRows(), ANCESTRIES).panels.map((panel) => panel.ancestry)).toEqual(["bangladesh", "pakistan"]);
    expect(buildPhewasExactFamily([makeRow("x", "C", {})], ANCESTRIES).panels).toEqual([]);
  });

  it("flattens every panel's hypotheses, so an export of the family is every supplied result", () => {
    expect(family.hypotheses).toHaveLength(6 + 4 + 1 + 1);
    expect(new Set(family.hypotheses.map((hypothesis) => `${hypothesis.ancestry}:${hypothesis.trait}`)).size).toBe(family.hypotheses.length);
  });

  it("does not depend on the order the rows arrive in", () => {
    const reversed = buildPhewasExactFamily([...rows].reverse(), ANCESTRIES);
    expect(reversed.activeRows.map((row) => row.trait)).toEqual(family.activeRows.map((row) => row.trait));
    expect(reversed.panels.map((panel) => [panel.ancestry, panel.denominator])).toEqual(family.panels.map((panel) => [panel.ancestry, panel.denominator]));
  });

  it("does not change the rows it was given", () => {
    const before = rows.map((row) => row.trait);
    buildPhewasExactFamily(rows, ANCESTRIES);
    expect(rows.map((row) => row.trait)).toEqual(before);
  });

  it("rejects a duplicate phenotype", () => {
    expect(() => buildPhewasExactFamily([...rows, rows[0]], ANCESTRIES)).toThrow(/duplicate traits: bmi/);
  });

  it("considers every ancestry the build knows, however few supplied anything", () => {
    expect(ANCESTRIES).toHaveLength(4);
    const lone = buildPhewasExactFamily([makeRow("a", "C", { pakistan: stat(0.01) })], ANCESTRIES);
    expect(lone.panels).toHaveLength(1);
    expect(lone.panels[0]).toMatchObject({ ancestry: "pakistan", denominator: 1, threshold: 0.05 });
  });

  it("scales: a 10,000-phenotype variant is one pass, and every ancestry's denominator is its own count", () => {
    const big = syntheticRows(10_000);
    const bigFamily = buildPhewasExactFamily(big, ANCESTRIES);
    for (const panel of bigFamily.panels) {
      expect(panel.denominator).toBe(big.filter((row) => row.stats[panel.ancestry].pval !== null).length);
    }
    expect(bigFamily.activeRows.length).toBe(big.filter((row) => ANCESTRIES.some((ancestry) => row.stats[ancestry].pval !== null)).length);
  });
});

describe("a p-value at the representable floor", () => {
  const family = (pval: number) => buildPhewasExactFamily([makeRow("t", "C", { "all-mega": stat(pval) })], ANCESTRIES).hypotheses[0];

  it("flags zero and every subnormal as atPValueFloor while preserving finite subnormal -log10(p) up to 323", () => {
    for (const pval of [0, 5e-324]) {
      expect(family(pval)).toMatchObject({ atPValueFloor: true, q: 323, pval });
    }
    expect(family(1e-320)).toMatchObject({ atPValueFloor: true, pval: 1e-320 });
    expect(family(1e-320).q).toBeCloseTo(320, 4);
    expect(family(1e-308)).toMatchObject({ atPValueFloor: true, pval: 1e-308 });
    expect(family(1e-308).q).toBeCloseTo(308, 4);
  });

  it("records the p_value_floor provenance warning for subnormal p-values", () => {
    const exact = buildPhewasExactFamily([makeRow("t", "C", { "all-mega": stat(1e-320) })], ANCESTRIES);
    const metadata = buildPhewasMetadata(exact, { releaseId: "rel-1", sourceVersion: "v1" }, SAMPLE_LOOKUP, LOCAL_DATASET);
    expect(metadata.warnings.map((w) => w.code)).toContain("p_value_floor");
  });

  it("is not flagged for normal representable p-values at or above SMALLEST_NORMAL", () => {
    expect(family(SMALLEST_NORMAL)).toMatchObject({ atPValueFloor: false });
    expect(family(1e-305)).toMatchObject({ atPValueFloor: false });
    expect(family(1e-300)).toMatchObject({ atPValueFloor: false });
    expect(family(1e-300).q).toBeCloseTo(300, 9);
  });
});

describe("a source value that cannot be right", () => {
  const build = (patch: Record<string, number>) => () => buildPhewasExactFamily([makeRow("t", "C", { "all-mega": { ...stat(0.01), ...patch } })], ANCESTRIES);

  it("is refused instead of being plotted", () => {
    expect(build({ pval: 1.5 })).toThrow(/between zero and one/);
    expect(build({ pval: -0.1 })).toThrow(/between zero and one/);
    expect(build({ pval: Number.NaN })).toThrow(/between zero and one/);
    expect(build({ beta: Number.POSITIVE_INFINITY })).toThrow(/beta must be null or finite/);
    expect(build({ se: Number.NaN })).toThrow(/se must be null or finite/);
  });

  it("is refused for a sample count that is not a count", () => {
    const row = makeRow("t", "C", { "all-mega": stat(0.01) });
    expect(() => buildPhewasExactFamily([{ ...row, stats: { ...row.stats, "all-mega": { ...row.stats["all-mega"], num_samples: -3 } } }], ANCESTRIES)).toThrow(/num_samples/);
  });
});

describe("the -log10 p axis", () => {
  it("is linear up to the break trigger, with round ticks and tight headroom above the tallest point", () => {
    expect(yAxisForMaximum(1)).toEqual({ maximumQ: 2, ticks: [0, 0.5, 1, 1.5, 2], breakQ: null });
    expect(yAxisForMaximum(2)).toEqual({ maximumQ: 2.5, ticks: [0, 0.5, 1, 1.5, 2, 2.5], breakQ: null });
    expect(yAxisForMaximum(8)).toEqual({ maximumQ: 10, ticks: [0, 2, 4, 6, 8, 10], breakQ: null });
    expect(yAxisForMaximum(19.12)).toEqual({ maximumQ: 20, ticks: [0, 5, 10, 15, 20], breakQ: null });
    expect(yAxisForMaximum(22)).toEqual({ maximumQ: 25, ticks: [0, 5, 10, 15, 20, 25], breakQ: null });
    expect(yAxisForMaximum(AXIS_BREAK_TRIGGER_Q)).toEqual({ maximumQ: 50, ticks: [0, 10, 20, 30, 40, 50], breakQ: null });
  });

  it("breaks at 20 once the tallest point passes the trigger, emits intermediate upper-zone ticks, and ends 5% above it", () => {
    expect(yAxisForMaximum(AXIS_BREAK_TRIGGER_Q + 0.5)).toEqual({ maximumQ: 43, ticks: [0, 5, 10, 15, 20, 30, 43], breakQ: AXIS_BREAK_Q });
    expect(yAxisForMaximum(100)).toEqual({ maximumQ: 105, ticks: [0, 5, 10, 15, 20, 50, 75, 105], breakQ: AXIS_BREAK_Q });
  });

  it("never ends above the floor, which is where an underflowed p-value is drawn", () => {
    expect(yAxisForMaximum(400)).toEqual({ maximumQ: 323, ticks: [0, 5, 10, 15, 20, 100, 200, 323], breakQ: AXIS_BREAK_Q });
  });
});
