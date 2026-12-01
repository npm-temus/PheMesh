import { describe, expect, it } from "vitest";
import { type FamilyView } from "@/features/variant-page/family";
import { FIND_LIMIT, findPhenotypes } from "@/features/variant-page/phenotype-search";
import { makeRow, sampleView, smallRows, syntheticRows } from "@/features/variant-page/test-fixtures";

const codes = (view: FamilyView, positions: readonly number[]) => positions.map((t) => view.code[t]);

describe("finding a phenotype by name", () => {
  const view = sampleView(smallRows());

  it("finds nothing for an empty or blank query, and says there are no matches", () => {
    expect(findPhenotypes(view, "")).toEqual({ hits: [], total: 0 });
    expect(findPhenotypes(view, "   ")).toEqual({ hits: [], total: 0 });
  });

  it("matches every word against label, code and category, ignoring case", () => {
    expect(codes(view, findPhenotypes(view, "BODY").hits)).toEqual(["bmi", "weight"]);
    expect(codes(view, findPhenotypes(view, "lipids chol").hits)).toEqual(["ldl"]);
    expect(codes(view, findPhenotypes(view, "hba1c").hits)).toEqual(["hba1c"]);
    expect(findPhenotypes(view, "qqqq").total).toBe(0);
  });

  it("puts significant results first, then the strongest p, then plot order", () => {
    // "i" matches every phenotype with an i somewhere (bmi, weight, hba1c, hdl, ldl, mystery... via category or label).
    const hits = codes(view, findPhenotypes(view, "a").hits);
    const sig = new Set(["bmi", "weight", "hba1c", "hdl"]);
    const firstNonSig = hits.findIndex((code) => !sig.has(code));
    expect(firstNonSig === -1 || hits.slice(firstNonSig).every((code) => !sig.has(code))).toBe(true);
    // Among the significant ones, the strongest p leads.
    expect(hits.filter((code) => sig.has(code))).toEqual(["bmi", "weight", "hdl", "hba1c"].filter((code) => hits.includes(code)));
  });

  it("breaks ties by plot position", () => {
    const tied = sampleView(["b", "a", "c"].map((t) => makeRow(t, "Cat", { "all-mega": { pval: 0.5 } }, `Trait ${t}`)));
    expect(codes(tied, findPhenotypes(tied, "trait").hits)).toEqual(["a", "b", "c"]);
  });
});

describe("a long list of matches", () => {
  const big = sampleView(syntheticRows(500));

  it("returns the best few and reports how many there are in all", () => {
    const { hits, total } = findPhenotypes(big, "synthetic");
    expect(hits).toHaveLength(FIND_LIMIT);
    // Every phenotype matches "synthetic" (the label prefix). One of the 500 happens to have no result in any
    // ancestry, so it is not in the family at all: the total is the family's size, not 500.
    expect(total).toBe(big.n);
    expect(big.n).toBeGreaterThan(450);
  });

  it("returns the strongest of them, not the first in plot order", () => {
    const { hits } = findPhenotypes(big, "synthetic");
    const strongest = [...big.ranked].filter((t) => big.sig[t] === 1).slice(0, FIND_LIMIT);
    // Significant first: the top hits are drawn from the significant set, ranked by p.
    const sigCount = big.sigByX.length;
    expect(hits.slice(0, Math.min(FIND_LIMIT, sigCount))).toEqual(strongest.slice(0, Math.min(FIND_LIMIT, sigCount)));
  });
});
