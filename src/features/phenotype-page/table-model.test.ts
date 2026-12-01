import { describe, expect, it, vi } from "vitest";
import { LOCI, locus } from "@/features/phenotype-page/test-fixtures";
import { EMPTY_FILTER, filterAndSort, isMafOnlyLoci, paginate } from "@/features/phenotype-page/table-model";

describe("isMafOnlyLoci", () => {
  it("identifies MAF-only datasets and rejects AF-bearing or empty lists", () => {
    expect(isMafOnlyLoci([])).toBe(false);
    expect(isMafOnlyLoci(LOCI)).toBe(false);
    expect(
      isMafOnlyLoci([
        locus({ id: "1:1:A:G", p: 1e-10, af: null, maf: 0.26 }),
        locus({ id: "2:2:C:T", p: 1e-8, af: null, maf: null }),
      ]),
    ).toBe(true);
    expect(
      isMafOnlyLoci([
        locus({ id: "1:1:A:G", p: 1e-10, af: null, maf: 0.26 }),
        locus({ id: "2:2:C:T", p: 1e-8, af: 0.4, maf: 0.4 }),
      ]),
    ).toBe(false);
  });
});

describe("filterAndSort", () => {
  it("orders by p-value by default, strongest first", () => {
    const rows = filterAndSort([LOCI[2], LOCI[0], LOCI[3], LOCI[1]], EMPTY_FILTER);
    expect(rows.map((row) => row.id)).toEqual([LOCI[0].id, LOCI[1].id, LOCI[2].id, LOCI[3].id]);
  });

  it("keeps the release's own order between equal p-values", () => {
    const tied = [locus({ id: "1:1:A:C", p: 1e-8 }), locus({ id: "1:2:A:C", p: 1e-8 }), locus({ id: "1:3:A:C", p: 1e-8 })];
    expect(filterAndSort(tied, EMPTY_FILTER).map((row) => row.id)).toEqual(tied.map((row) => row.id));
  });

  it("sorts source AF descending, including values above 0.5, with missing AF last", () => {
    const rows = filterAndSort(LOCI, { ...EMPTY_FILTER, sort: "af" });
    expect(rows.map((row) => row.af)).toEqual([0.981, 0.421, 0.162, null]);
  });

  it("falls back to MAF when sorting AF on MAF-only datasets, keeping missing values last", () => {
    const mafOnly = [
      locus({ id: "1:1:A:G", p: 1e-9, af: null, maf: 0.08 }),
      locus({ id: "2:2:A:G", p: 1e-10, af: null, maf: null }),
      locus({ id: "3:3:A:G", p: 1e-8, af: null, maf: 0.41 }),
      locus({ id: "4:4:A:G", p: 1e-7, af: null, maf: 0.26 }),
    ];
    const rows = filterAndSort(mafOnly, { ...EMPTY_FILTER, sort: "af" });
    expect(rows.map((row) => row.maf)).toEqual([0.41, 0.26, 0.08, null]);
  });

  it("sorts by gene A-Z", () => {
    const rows = filterAndSort(LOCI, { ...EMPTY_FILTER, sort: "gene" });
    expect(rows.map((row) => row.genes[0])).toEqual(["ADIPOQ", "APOA5", "POC5", "POMC"]);
  });

  describe("gene order", () => {
    const byGene = (...names: string[][]) =>
      names.map((genes, index) => locus({ id: `1:${index + 1}:A:C`, p: 1e-8, genes }));
    const sorted = (rows: ReturnType<typeof byGene>) =>
      filterAndSort(rows, { ...EMPTY_FILTER, sort: "gene" }).map((row) => row.genes.join(","));

    it("reads the digits in a symbol as a number, so ADCY2 comes before ADCY10", () => {
      expect(sorted(byGene(["ADCY10"], ["ADCY2"], ["ADCY1"]))).toEqual(["ADCY1", "ADCY2", "ADCY10"]);
    });

    it("ignores case, and keeps the release's own order between genes that differ only by it", () => {
      expect(sorted(byGene(["tp53"], ["ABCA1"], ["TP53"]))).toEqual(["ABCA1", "tp53", "TP53"]);
      expect(sorted(byGene(["TP53"], ["tp53"], ["ABCA1"]))).toEqual(["ABCA1", "TP53", "tp53"]);
    });

    it("keeps the release's own order between loci on the same gene", () => {
      const rows = byGene(["POC5"], ["POC5"], ["POC5"]);
      expect(filterAndSort(rows, { ...EMPTY_FILTER, sort: "gene" }).map((row) => row.id)).toEqual(rows.map((row) => row.id));
    });

    it("compares a locus with several genes by the whole list, in order", () => {
      expect(sorted(byGene(["APOA5", "ZPR1"], ["APOA5", "APOA4"], ["APOA5"]))).toEqual(["APOA5", "APOA5,APOA4", "APOA5,ZPR1"]);
    });

    it("does not depend on the reader's locale, since it never calls localeCompare", () => {
      const spy = vi.spyOn(String.prototype, "localeCompare");
      sorted(byGene(["B"], ["A"], ["C"]));
      expect(spy).not.toHaveBeenCalled();
    });

    it("sorts intergenic loci with no nearest genes last while preserving their release order", () => {
      const rows = [
        locus({ id: "1:1:A:C", p: 1e-10, genes: [] }),
        locus({ id: "1:2:A:C", p: 1e-9, genes: ["POMC"] }),
        locus({ id: "1:3:A:C", p: 1e-8, genes: [] }),
        locus({ id: "1:4:A:C", p: 1e-7, genes: ["ADIPOQ"] }),
      ];
      expect(filterAndSort(rows, { ...EMPTY_FILTER, sort: "gene" }).map((row) => row.id)).toEqual([
        "1:4:A:C",
        "1:2:A:C",
        "1:1:A:C",
        "1:3:A:C",
      ]);
    });
  });

  it("does not mutate its input", () => {
    const input = [LOCI[3], LOCI[0]];
    filterAndSort(input, EMPTY_FILTER);
    expect(input.map((row) => row.id)).toEqual([LOCI[3].id, LOCI[0].id]);
  });
});

describe("filterAndSort's text query", () => {
  const matches = (row: (typeof LOCI)[number], query: string) => filterAndSort([row], { ...EMPTY_FILTER, query }).length === 1;

  it("matches the variant id, an rsID or any one of several genes, ignoring case", () => {
    expect(matches(LOCI[0], "154176115")).toBe(true);
    expect(matches(LOCI[0], "RS1")).toBe(true);
    expect(matches(LOCI[2], "zpr1")).toBe(true);
    expect(matches(LOCI[2], "poc5")).toBe(false);
  });

  it("matches everything for an empty or blank query", () => {
    expect(matches(LOCI[0], "")).toBe(true);
    expect(matches(LOCI[0], "   ")).toBe(true);
  });
});

describe("paginate", () => {
  const rows = Array.from({ length: 23 }, (_, index) => locus({ id: `1:${index + 1}:A:C`, p: 1e-8 }));

  it("returns one page and reports the rest", () => {
    const page = paginate(rows, 2, 10);
    expect(page).toMatchObject({ page: 2, pages: 3, start: 10 });
    expect(page.rows).toHaveLength(10);
  });

  it("clamps a page that no longer exists, as after a search narrows the list", () => {
    expect(paginate(rows, 9, 10).page).toBe(3);
    expect(paginate(rows, 0, 10).page).toBe(1);
    expect(paginate([], 4, 10)).toMatchObject({ page: 1, pages: 1, rows: [] });
  });
});
