import { describe, expect, it } from "vitest";
import { makeRow, sampleView, singleAncestryRows, smallRows } from "@/features/variant-page/test-fixtures";
import { buildFamilyView } from "@/features/variant-page/family";
import { buildVerdict, describeSelection, verdictRule } from "@/features/variant-page/verdict";
import { SECOND_RELEASE_ANCESTRIES } from "@/lib/ancestry-fixtures";

const stat = (pval: number) => ({ pval, beta: 0.1, se: 0.1, af: 0.2, maf: 0.2 });

describe("the verdict", () => {
  it("counts the phenotypes that pass in at least one ancestry, out of every phenotype", () => {
    const verdict = buildVerdict(sampleView(smallRows()));
    expect(verdict.headline).toBe("4 of 6 phenotypes are significant in at least one ancestry");
    expect(verdict.closest).toBeNull();
  });

  it("agrees in number with one phenotype, and says 'is' not 'are'", () => {
    const one = buildVerdict(sampleView([makeRow("a", "C", { "all-mega": stat(1e-9) })]));
    expect(one.headline).toBe("1 of 1 phenotype is significant in at least one ancestry");
  });

  it("separates thousands in the counts", () => {
    const many = Array.from({ length: 1200 }, (_, i) => makeRow(`t${i}`, "C", { "all-mega": stat(i < 1100 ? 1e-12 : 0.9) }));
    expect(buildVerdict(sampleView(many)).headline).toBe("1,100 of 1,200 phenotypes are significant in at least one ancestry");
  });

  it("says so, and names the nearest miss, when nothing passes", () => {
    const quiet = sampleView([
      makeRow("a", "Cat", { "all-mega": stat(0.3) }, "Alpha trait"),
      makeRow("b", "Cat", { "all-mega": stat(0.04), bangladesh: stat(0.2) }, "Beta trait"),
    ]);
    const verdict = buildVerdict(quiet);
    expect(verdict.headline).toBe("No phenotype passes its ancestry’s threshold");
    expect(verdict.closest).toEqual({
      label: "Beta trait", ancestry: "all-mega", ancestryLabel: "All-mega", p: 0.04, atFloor: false, threshold: 0.05 / 2,
    });
  });

  it("takes the nearest miss from whichever ancestry holds it, with THAT ancestry's threshold", () => {
    const verdict = buildVerdict(sampleView([
      // Sri Lanka tested one phenotype, so its threshold is 0.05; 0.07 misses it. All-mega's 0.5 misses by far more.
      makeRow("a", "C", { "all-mega": stat(0.5), srilanka: stat(0.07) }, "Gamma"),
    ]));
    expect(verdict.closest).toMatchObject({ label: "Gamma", ancestry: "srilanka", p: 0.07, threshold: 0.05 });
  });

  it("never calls a p-value at the floor a near miss: it is significant", () => {
    const verdict = buildVerdict(sampleView([makeRow("a", "C", { "all-mega": stat(0) }), ...Array.from({ length: 4 }, (_, i) => makeRow(`n${i}`, "C", { "all-mega": stat(0.5) }))]));
    expect(verdict.closest).toBeNull();
    expect(verdict.headline).toBe("1 of 5 phenotypes are significant in at least one ancestry");
  });

  it("names the ancestries with nothing to say, as missing evidence", () => {
    expect(buildVerdict(sampleView(smallRows())).absent).toBeNull();
    expect(buildVerdict(sampleView(singleAncestryRows())).absent)
      .toBe("All-mega and Sri Lanka have no results for this variant: missing evidence, not a negative finding.");
    expect(buildVerdict(sampleView([makeRow("a", "C", { "all-mega": stat(0.5), bangladesh: stat(0.5), srilanka: stat(0.5) })])).absent)
      .toBe("Pakistan has no results for this variant: missing evidence, not a negative finding.");
    expect(buildVerdict(sampleView([makeRow("a", "C", { bangladesh: stat(0.5) })])).absent)
      .toBe("All-mega, Pakistan and Sri Lanka have no results for this variant: missing evidence, not a negative finding.");
  });

  it("has no headline for a variant with nothing, and states the rule once", () => {
    const empty = buildVerdict(sampleView([makeRow("a", "C", {})]));
    expect(empty.headline).toBe("");
    expect(empty.absent).toMatch(/^All-mega, Bangladesh, Pakistan and Sri Lanka have no results/);
    expect(empty.rule).toBe(verdictRule(sampleView([makeRow("a", "C", {})])));
    expect(empty.rule).toMatch(/Bonferroni threshold \(0\.05 ÷ phenotypes tested in it\)/);
  });

  it("omits the repeated overlap disclaimer for PheWeb 2 analysis groups because the layout banner already carries it", () => {
    const rule = verdictRule(sampleView(smallRows()), true);
    expect(rule).toBe("Each analysis group is tested against its own Bonferroni threshold (0.05 ÷ phenotypes tested in it).");
  });
});

describe("the selection announcement", () => {
  const view = sampleView(smallRows());

  it("says where the selected phenotype passes", () => {
    expect(describeSelection(view, view.indexOfCode.get("bmi")!)).toBe("Selected Body mass index: significant in All-mega, Bangladesh and Pakistan.");
    expect(describeSelection(view, view.indexOfCode.get("weight")!)).toBe("Selected Body weight: significant in All-mega and Bangladesh.");
  });

  it("says when it passes nowhere", () => {
    expect(describeSelection(view, view.indexOfCode.get("ldl")!)).toBe("Selected LDL cholesterol: not significant in any ancestry.");
  });
});

describe("the verdict for a release with other strata", () => {
  const rows = [{ ...makeRow("a", "C", {}, "Alpha"), stats: {
    chinese: { pval: 0.3, beta: 0.1, se: 0.1, af: 0.2, maf: 0.2, num_samples: null },
    malay: { pval: null, beta: null, se: null, af: null, maf: null, num_samples: null },
    indian: { pval: null, beta: null, se: null, af: null, maf: null, num_samples: null },
    trans: { pval: 0.2, beta: 0.1, se: 0.1, af: 0.2, maf: 0.2, num_samples: null },
  } }];

  it("states the rule with that release's pooled stratum, and names what is absent by its labels", () => {
    const view = buildFamilyView(rows, SECOND_RELEASE_ANCESTRIES);
    const verdict = buildVerdict(view);
    expect(verdict.rule).toBe(
      "Each ancestry is tested against its own Bonferroni threshold (0.05 ÷ phenotypes tested in it). Trans-ethnic pools the other three, so it is not an independent replication.",
    );
    expect(verdict.absent).toBe("Malay and Indian have no results for this variant: missing evidence, not a negative finding.");
    expect(verdict.closest).toMatchObject({ label: "Alpha", ancestry: "trans", ancestryLabel: "Trans-ethnic" });
  });

  it("describes a selection in that release's names", () => {
    const view = buildFamilyView(rows, SECOND_RELEASE_ANCESTRIES);
    expect(describeSelection(view, 0)).toBe("Selected Alpha: not significant in any ancestry.");
  });
});

describe("the verdict for a single-cohort release", () => {
  const cohort = [{ id: "all", label: "Study cohort", color: "#584199", pooled: false }] as const;
  const singleRow = (trait: string, label: string, pval: number | null) => ({
    trait,
    trait_label: label,
    category: "digestive",
    gene_name: null,
    consequence: null,
    num_ancestries_tested: pval === null ? 0 : 1,
    stats: {
      all: { pval, beta: pval === null ? null : 0.25, se: pval === null ? null : 0.05, af: 0.23, maf: 0.23, num_samples: 1000 },
    },
  });

  it("omits 'in at least one ancestry' and quotes the exact Bonferroni threshold", () => {
    const view = buildFamilyView([
      singleRow("a", "Alpha trait", 1e-6),
      singleRow("b", "Beta trait", 0.3),
    ], cohort);
    const verdict = buildVerdict(view);
    expect(verdict.headline).toBe("1 of 2 phenotypes are significant");
    expect(verdict.rule).toBe("Bonferroni threshold: 0.05 ÷ 2 phenotypes tested (p < 2.50e−2).");
    expect(verdict.closest).toBeNull();
    expect(verdict.absent).toBeNull();
  });

  it("uses singular grammar for a single tested phenotype", () => {
    const view = buildFamilyView([singleRow("a", "Alpha trait", 1e-6)], cohort);
    const verdict = buildVerdict(view);
    expect(verdict.headline).toBe("1 of 1 phenotype is significant");
    expect(verdict.rule).toBe("Bonferroni threshold: 0.05 ÷ 1 phenotype tested (p < 5.00e−2).");
  });

  it("marks the nearest miss as single-cohort and uses single-cohort empty headline when nothing passes", () => {
    const view = buildFamilyView([
      singleRow("a", "Alpha trait", 0.3),
      singleRow("b", "Beta trait", 0.04),
    ], cohort);
    const verdict = buildVerdict(view);
    expect(verdict.headline).toBe("No phenotype passes the Bonferroni threshold");
    expect(verdict.closest).toEqual({
      label: "Beta trait",
      ancestry: "all",
      ancestryLabel: "Study cohort",
      p: 0.04,
      atFloor: false,
      threshold: 0.025,
      singleCohort: true,
    });
  });

  it("uses the fallback single-cohort rule when no panel threshold exists", () => {
    const view = buildFamilyView([singleRow("a", "Alpha trait", null)], cohort);
    expect(verdictRule(view)).toBe("Tested against the Bonferroni threshold (0.05 ÷ phenotypes tested).");
  });

  it("describes selection cleanly without naming an ancestry", () => {
    const view = buildFamilyView([
      singleRow("a", "Alpha trait", 1e-6),
      singleRow("b", "Beta trait", 0.3),
    ], cohort);
    expect(describeSelection(view, view.indexOfCode.get("a")!)).toBe("Selected Alpha trait: significant.");
    expect(describeSelection(view, view.indexOfCode.get("b")!)).toBe("Selected Beta trait: not significant.");
  });
});
