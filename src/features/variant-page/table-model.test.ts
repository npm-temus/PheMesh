import { describe, expect, it } from "vitest";
import { type FamilyView } from "@/features/variant-page/family";
import {
  describeFilters,
  EMPTY_FILTER,
  filterAndSort,
  isSortKey,
  paginate,
  sortAncestry,
} from "@/features/variant-page/table-model";
import { makeRow, sampleView, smallRows } from "@/features/variant-page/test-fixtures";

const codes = (view: FamilyView, positions: ArrayLike<number>) => Array.from(positions, (t) => view.code[t]);

describe("table model", () => {
  const view = sampleView(smallRows());
  const run = (patch: Partial<typeof EMPTY_FILTER>) => codes(view, filterAndSort(view, { ...EMPTY_FILTER, ...patch }));

  it("defaults to the strongest result in any ancestry", () => {
    expect(run({})).toEqual(["bmi", "weight", "hdl", "hba1c", "mystery", "ldl"]);
  });

  it("sorts by name in English order and by the largest effect, with beta=0 ahead of missing estimates", () => {
    expect(run({ sort: "name" })).toEqual(["hba1c", "bmi", "weight", "hdl", "ldl", "mystery"].sort((a, b) =>
      new Intl.Collator("en", { numeric: true }).compare(view.label[view.indexOfCode.get(a)!], view.label[view.indexOfCode.get(b)!])));
    const byEffect = run({ sort: "effect" });
    expect(byEffect[0]).toBe("bmi");
    // mystery has no estimate in any ancestry: it sorts after everything that has one, never first.
    expect(byEffect.at(-1)).toBe("mystery");

    const zeroVsMissing = sampleView([
      makeRow("missing_first", "C", { "all-mega": { pval: 0.01, beta: null } }),
      makeRow("zero_second", "C", { "all-mega": { pval: 0.02, beta: 0 } }),
      makeRow("nonzero_third", "C", { "all-mega": { pval: 0.03, beta: -0.05 } }),
    ]);
    expect(codes(zeroVsMissing, filterAndSort(zeroVsMissing, { ...EMPTY_FILTER, sort: "effect" }))).toEqual([
      "nonzero_third",
      "zero_second",
      "missing_first",
    ]);
  });

  it("sorts by one ancestry's p-value, with phenotypes it did not test last in plot order", () => {
    // Bangladesh tested bmi 4e-6, weight 0.003, hba1c 0.4, hdl 0.6; not ldl or mystery.
    expect(run({ sort: "anc:bangladesh" })).toEqual(["bmi", "weight", "hba1c", "hdl", "ldl", "mystery"]);
    // Sri Lanka tested only hba1c: it leads, and the rest keep plot order.
    expect(run({ sort: "anc:srilanka" })).toEqual(["hba1c", "bmi", "weight", "hdl", "ldl", "mystery"]);
  });

  it("falls back to strongest-in-any-ancestry ranking when sorting by an ancestry with no column", () => {
    const noPakistan = sampleView(smallRows().map((row) => ({ ...row, stats: { ...row.stats, pakistan: { ...row.stats.pakistan, pval: null } } })));
    const result = codes(noPakistan, filterAndSort(noPakistan, { ...EMPTY_FILTER, sort: "anc:pakistan" }));
    expect(result).toEqual(["bmi", "weight", "hdl", "hba1c", "mystery", "ldl"]);
  });

  it("searches every word against label, code and category", () => {
    expect(run({ query: "body" })).toEqual(["bmi", "weight"]);
    expect(run({ query: "lipids chol" })).toEqual(["ldl"]);
    expect(run({ query: "  HBA1C " })).toEqual(["hba1c"]);
    expect(run({ query: "no such thing" })).toEqual([]);
  });

  it("filters to significant results and to one category by name", () => {
    expect(run({ significantOnly: true })).toEqual(["bmi", "weight", "hdl", "hba1c"]);
    expect(run({ category: "Lipids" })).toEqual(["hdl", "ldl"]);
    expect(run({ category: "Lipids", significantOnly: true })).toEqual(["hdl"]);
  });

  it("ignores a category that is not in the family, instead of emptying the table", () => {
    expect(run({ category: "Not in this variant" })).toHaveLength(6);
  });

  it("never reorders the family's own ranking", () => {
    const before = Array.from(view.ranked);
    filterAndSort(view, { ...EMPTY_FILTER, sort: "name" });
    filterAndSort(view, { ...EMPTY_FILTER, sort: "anc:bangladesh" });
    filterAndSort(view, { ...EMPTY_FILTER, query: "b" });
    expect(Array.from(view.ranked)).toEqual(before);
  });

  it("breaks ties by plot position so the order is stable", () => {
    const tied = sampleView(["a", "b", "c"].map((t) => makeRow(t, "C", { "all-mega": { pval: 0.5, beta: 0.1 } })));
    expect(codes(tied, filterAndSort(tied, EMPTY_FILTER))).toEqual(["a", "b", "c"]);
    expect(codes(tied, filterAndSort(tied, { ...EMPTY_FILTER, sort: "anc:all-mega" }))).toEqual(["a", "b", "c"]);
  });
});

describe("sort keys", () => {
  const view = sampleView(smallRows());

  it("accepts the four kinds and nothing else, so a stray select value can never become the sort", () => {
    for (const key of ["p", "effect", "name", "anc:all-mega", "anc:srilanka"]) expect(isSortKey(key, view)).toBe(true);
    for (const key of ["category", "anc:", "anc:mars", "ANC:all-mega", "", "p "]) expect(isSortKey(key, view)).toBe(false);
  });

  it("names the ancestry a sort is by", () => {
    expect(sortAncestry("anc:pakistan")).toBe("pakistan");
    expect(sortAncestry("p")).toBeNull();
    expect(sortAncestry("name")).toBeNull();
  });
});

describe("paging", () => {
  const all = filterAndSort(sampleView(smallRows()), EMPTY_FILTER);

  it("paginates and clamps the page", () => {
    expect(paginate(all, 1, 4)).toMatchObject({ page: 1, pages: 2, start: 0, total: 6 });
    expect(paginate(all, 2, 4).rows).toHaveLength(2);
    expect(paginate(all, 99, 4).page).toBe(2);
    expect(paginate(all, 0, 4).page).toBe(1);
    expect(paginate(new Int32Array(0), 1, 25)).toMatchObject({ page: 1, pages: 1, total: 0 });
  });
});

describe("describing the filters", () => {
  it("says nothing when none is active, and ignores the sort", () => {
    expect(describeFilters(EMPTY_FILTER)).toBeNull();
    expect(describeFilters({ ...EMPTY_FILTER, sort: "anc:bangladesh" })).toBeNull();
  });

  it("lists the active ones in a fixed order", () => {
    expect(describeFilters({ query: " bmi ", category: "Lipids", significantOnly: true, sort: "p" }))
      .toBe("Filtered by 1 category · “bmi” · significant only");
    expect(describeFilters({ ...EMPTY_FILTER, significantOnly: true })).toBe("Filtered by significant only");
  });
});
