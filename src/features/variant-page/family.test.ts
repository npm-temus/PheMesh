import { describe, expect, it, vi } from "vitest";
import { resolveSelection, type FamilyView } from "@/features/variant-page/family";
import { filterAndSort, EMPTY_FILTER } from "@/features/variant-page/table-model";
import { buildPhewasExactFamily } from "@/features/visualizations-next/phewas/view-model";
import { makeRow, sampleView, singleAncestryRows, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";
import { SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";

const codesOf = (view: FamilyView, positions: ArrayLike<number>) => Array.from(positions, (t) => view.code[t]);

describe("the one family the page shows", () => {
  const view = sampleView(smallRows());

  it("holds every phenotype with a result in at least one ancestry, including those only one ancestry tested", () => {
    // ldl and mystery have a result in all-mega ONLY, and are in the family all the same.
    expect(view.n).toBe(6);
    expect(codesOf(view, view.ranked)).toContain("ldl");
    expect(codesOf(view, view.ranked)).toContain("mystery");
  });

  it("gives each ancestry that supplied anything a panel, in ancestry order, and none to one that did not", () => {
    expect(view.panels.map((panel) => panel.ancestry)).toEqual(["all-mega", "bangladesh", "pakistan", "srilanka"]);
    const sparse = sampleView(singleAncestryRows());
    expect(sparse.panels.map((panel) => panel.ancestry)).toEqual(["bangladesh", "pakistan"]);
    expect(sparse.panelOf).toEqual([-1, 0, 1, -1]);
    expect(sparse.summaries.map((summary) => summary.tested)).toEqual([0, 1, 1, 0]);
  });

  it("tests each ancestry against 0.05 divided by the phenotypes tested in THAT ancestry", () => {
    expect(view.panels.map((panel) => panel.denominator)).toEqual([6, 4, 1, 1]);
    view.panels.forEach((panel) => expect(panel.threshold).toBeCloseTo(0.05 / panel.denominator, 12));
  });

  it("summarises each ancestry for the table header, empty ones included", () => {
    expect(view.summaries.map((s) => [s.ancestry, s.tested, s.significant])).toEqual([
      ["all-mega", 6, 4], ["bangladesh", 4, 2], ["pakistan", 1, 1], ["srilanka", 1, 0],
    ]);
    expect(view.summaries[0].threshold).toBeCloseTo(0.05 / 6, 12);
    expect(view.summaries[0].af).toBeCloseTo(0.3, 12);
    const withNothing = sampleView(singleAncestryRows()).summaries[0];
    expect(withNothing).toEqual({ ancestry: "all-mega", tested: 0, significant: 0, threshold: null, af: null });
  });

  it("summarises the allele frequency itself, not its minor-allele fold", () => {
    // The alternate allele is the common one here: AF 0.9 and 0.7 fold to MAF 0.1 and 0.3, whose mean would be 0.2.
    const common = sampleView([
      makeRow("a", "C", { "all-mega": { pval: 0.1, af: 0.9, maf: 0.1 } }),
      makeRow("b", "C", { "all-mega": { pval: 0.2, af: 0.7, maf: 0.3 } }),
    ]);
    expect(common.summaries[0].af).toBeCloseTo(0.8, 12);
  });

  it("counts a phenotype as significant when it passes in ANY ancestry, against that ancestry's own threshold", () => {
    // hba1c: p = 0.004 in all-mega passes 0.05/6; its Bangladesh p of 0.4 does not. One passing is enough.
    expect(codesOf(view, view.sigByX)).toEqual(["bmi", "weight", "hba1c", "hdl"]);
    const bmi = view.indexOfCode.get("bmi")!;
    // bmi p = 0.02 in Pakistan passes ITS threshold (0.05/1) though it would fail the all-mega one (0.05/6): per ancestry.
    expect(view.cols[2].sig[bmi]).toBe(1);
    expect(view.cols[3].sig[view.indexOfCode.get("hba1c")!]).toBe(0);
  });

  it("ranks by the strongest p across ancestries and remembers which ancestry supplied it", () => {
    expect(codesOf(view, view.ranked)).toEqual(["bmi", "weight", "hdl", "hba1c", "mystery", "ldl"]);
    expect(view.bestPanel[view.indexOfCode.get("bmi")!]).toBe(0);
    const only = sampleView([makeRow("x", "C", { pakistan: { pval: 0.001 }, srilanka: { pval: 0.5 } })]);
    expect(only.panels[only.bestPanel[0]].ancestry).toBe("pakistan");
  });

  it("orders phenotypes by category then label, uncategorised last, in contiguous category runs", () => {
    expect(codesOf(view, Array.from({ length: view.n }, (_, t) => t))).toEqual(["bmi", "weight", "hba1c", "hdl", "ldl", "mystery"]);
    expect(view.categories.map((c) => c.name)).toEqual(["Anthropometry", "Clinical chemistry", "Lipids", "Uncategorized"]);
    // Each category is one contiguous run along x: its index never goes back.
    expect(Array.from(view.categoryOf)).toEqual([0, 0, 1, 2, 2, 3]);
    expect(view.inCategory).toEqual([2, 1, 2, 1]);
  });

  it("marks a missing value as NaN, never zero", () => {
    const mystery = view.indexOfCode.get("mystery")!;
    expect(Number.isNaN(view.cols[0].beta[mystery])).toBe(true);
    expect(Number.isNaN(view.cols[0].se[mystery])).toBe(true);
    expect(Number.isNaN(view.cols[0].numCases[mystery])).toBe(true);
    expect(Number.isNaN(view.cols[0].numControls[mystery])).toBe(true);
    expect(view.cols[0].p[mystery]).toBe(0.07);
    // A phenotype an ancestry did not test has no p at all in that ancestry's column.
    expect(Number.isNaN(view.cols[1].p[mystery])).toBe(true);
  });

  it("carries supplied case and control counts in typed columns, preserving zero and keeping absent values as NaN", () => {
    const withCounts = sampleView([
      makeRow("bin", "Disease", {
        "all-mega": { pval: 1e-6, num_samples: 5000, num_cases: 1200, num_controls: 3800 },
        bangladesh: { pval: 0.2, num_samples: 200, num_cases: 0, num_controls: 200 },
      }),
      makeRow("quant", "Biomarker", {
        "all-mega": { pval: 0.05, num_samples: 5000 },
      }),
    ]);
    const bin = withCounts.indexOfCode.get("bin")!;
    const quant = withCounts.indexOfCode.get("quant")!;
    expect(withCounts.cols[0].numCases[bin]).toBe(1200);
    expect(withCounts.cols[0].numControls[bin]).toBe(3800);
    expect(withCounts.cols[1].numCases[bin]).toBe(0);
    expect(withCounts.cols[1].numControls[bin]).toBe(200);
    expect(Number.isNaN(withCounts.cols[0].numCases[quant])).toBe(true);
    expect(Number.isNaN(withCounts.cols[0].numControls[quant])).toBe(true);
  });

  it("builds an empty view for a variant with no result anywhere, instead of failing", () => {
    const empty = sampleView([makeRow("x", "C", {})]);
    expect(empty.n).toBe(0);
    expect(empty.panels).toEqual([]);
    expect(empty.summaries.every((s) => s.tested === 0)).toBe(true);
    expect(resolveSelection(empty, null)).toBeNull();
  });
});

describe("the rules are defined once: agreement with buildPhewasExactFamily", () => {
  const rows = syntheticRows(300);
  const view = sampleView(rows);
  const family = buildPhewasExactFamily(rows, ANCESTRIES);

  it.each(ANCESTRIES)("an ancestry's panel here is the family's panel for it, with the same numbers (%s)", (ancestry) => {
    const exact = family.panels.find((panel) => panel.ancestry === ancestry);
    expect(exact).toBeDefined();
    const panelIndex = view.panelOf[ANCESTRIES.indexOf(ancestry)];
    expect(panelIndex).toBeGreaterThanOrEqual(0);
    const panel = view.panels[panelIndex];
    expect(panel.denominator).toBe(exact!.denominator);
    expect(panel.threshold).toBe(exact!.threshold);
    // Same hypotheses with the same numbers, at the same position in the plot.
    const columns = view.cols[panelIndex];
    for (const hypothesis of exact!.hypotheses) {
      const t = hypothesis.traitIndex;
      expect(view.code[t]).toBe(hypothesis.trait);
      expect(columns.p[t]).toBe(hypothesis.pval);
      expect(columns.q[t]).toBe(hypothesis.q);
      expect(columns.atFloor[t] === 1).toBe(hypothesis.atPValueFloor);
      expect(columns.sig[t] === 1).toBe(exact!.threshold !== null && hypothesis.pval < exact!.threshold);
    }
    expect(columns.p.filter((p) => !Number.isNaN(p))).toHaveLength(exact!.denominator);
  });

  it.each(ANCESTRIES)("an ancestry's denominator is the number of phenotypes it supplied, counted from the rows (%s)", (ancestry) => {
    const supplied = rows.filter((row) => row.stats[ancestry].pval !== null).length;
    const panelIndex = view.panelOf[ANCESTRIES.indexOf(ancestry)];
    expect(view.panels[panelIndex].denominator).toBe(supplied);
    expect(view.panels[panelIndex].threshold).toBe(0.05 / supplied);
  });

  it("holds every phenotype with a result in some ancestry, including those only one ancestry tested", () => {
    const withResult = rows.filter((row) => ANCESTRIES.some((ancestry) => row.stats[ancestry].pval !== null));
    expect(view.n).toBe(withResult.length);
    expect(new Set(view.code)).toEqual(new Set(withResult.map((row) => row.trait)));
    const inOneAncestry = withResult.filter((row) => ANCESTRIES.filter((ancestry) => row.stats[ancestry].pval !== null).length === 1);
    expect(inOneAncestry.length).toBeGreaterThan(0);
  });
});

describe("selection", () => {
  const view = sampleView(smallRows());

  it("selects the strongest result by default", () => {
    const selection = resolveSelection(view, null)!;
    expect(view.code[selection.t]).toBe("bmi");
    expect(selection.missingFocus).toBeNull();
  });

  it("honours a requested phenotype", () => {
    expect(view.code[resolveSelection(view, "hdl")!.t]).toBe("hdl");
  });

  it("selects the strongest result AND reports a requested phenotype that has no result anywhere", () => {
    const selection = resolveSelection(view, "not-a-trait")!;
    expect(view.code[selection.t]).toBe("bmi");
    expect(selection.missingFocus).toBe("not-a-trait");
  });
});

describe("at the 10,000-phenotype cap", () => {
  it("builds the view and filters it within an interactive budget", () => {
    const rows = syntheticRows(10_000);
    const started = performance.now();
    const view = sampleView(rows);
    const built = performance.now() - started;
    expect(view.n).toBeGreaterThan(9_000);
    expect(view.summaries[0].tested).toBeGreaterThan(9_000);
    const filtering = performance.now();
    const result = filterAndSort(view, { ...EMPTY_FILTER, query: "category 3 phenotype 12", sort: "name" });
    const filterMs = performance.now() - filtering;
    expect(result.length).toBeGreaterThan(0);
    // Generous ceilings: this guards against an accidental O(n^2), not a benchmark.
    expect(built).toBeLessThan(8_000);
    expect(filterMs).toBeLessThan(1_000);
  });
});

describe("row order is the same in every reader's locale", () => {
  const rows = ["Banana", "apple", "Äpple", "zebra"].map((label, i) =>
    makeRow(`t${i}`, "Cat", { "all-mega": { pval: 0.5, beta: 0.1, se: 0.1, af: 0.2, maf: 0.2 } }, label));

  it("orders labels as English does, not by code point", () => {
    // Code-point order would put "Banana" and "Äpple" before "apple".
    expect(Array.from(sampleView(rows).label)).toEqual(["apple", "Äpple", "Banana", "zebra"]);
  });

  it("never falls back to the runtime's default locale", () => {
    // `localeCompare` with no locale collates in the READER's locale. The family now
    // also runs in the browser, so one stray call would let the client order rows
    // differently from the server-rendered HTML.
    const spy = vi.spyOn(String.prototype, "localeCompare");
    const view = sampleView(rows);
    filterAndSort(view, { ...EMPTY_FILTER, sort: "name" });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
