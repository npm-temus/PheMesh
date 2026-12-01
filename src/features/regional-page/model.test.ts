import { describe, expect, it } from "vitest";
import type { RegionRow } from "@/features/regional-page/contracts";
import {
  PAGE_SIZES,
  buildRegionTableCsv,
  countSignificant,
  defaultSortDirection,
  filterAndSortRegionIndices,
  filterRegionIndices,
  indexOfKey,
  labelOfRow,
  leadIndex,
  orderedIndices,
  pageOf,
  rowKeyOfVariantId,
} from "@/features/regional-page/model";

const row = (
  pos: number,
  p: number,
  beta: number | null = 0.1,
  se: number | null = 0.01,
  ref = "A",
  alt = "G",
  af: number | null = 0.2,
  gene: string | null = null,
  rsid: string | null = null,
): RegionRow => [pos, ref, alt, p, beta, se, af, gene, rsid];

describe("leadIndex", () => {
  it("is the smallest p-value", () => {
    expect(leadIndex([row(1, 1e-5), row(2, 1e-9), row(3, 1e-7)])).toBe(1);
  });

  it("is -1 for a window with no rows", () => {
    expect(leadIndex([])).toBe(-1);
  });

  it("breaks a tie at the p floor by the larger |beta / se|, which the floor hides", () => {
    // Three variants at p = 0: the middle has the strongest test statistic.
    expect(leadIndex([row(1, 0, 0.1, 0.01), row(2, 0, 0.43, 0.0085), row(3, 0, 0.2, 0.02)])).toBe(1);
  });

  it("treats a negative effect as strongly as a positive one", () => {
    expect(leadIndex([row(1, 0, 0.3, 0.01), row(2, 0, -0.5, 0.01)])).toBe(1);
  });

  it("falls back to position when nothing separates two variants, so the choice is stable", () => {
    expect(leadIndex([row(9, 1e-3, null, null), row(4, 1e-3, null, null)])).toBe(1);
    expect(leadIndex([row(4, 1e-3, null, null), row(9, 1e-3, null, null)])).toBe(0);
  });
});

describe("rowKeyOfVariantId", () => {
  it("drops the chromosome of an app variant id, which is the window's", () => {
    expect(rowKeyOfVariantId("11:5226943:C:T", "11")).toBe("5226943:C:T");
    expect(rowKeyOfVariantId("X:100:AT:A", "X")).toBe("100:AT:A");
    expect(rowKeyOfVariantId("19:55063061:A:AGGCGNCC", "19")).toBe("55063061:A:AGGCGNCC");
    expect(rowKeyOfVariantId("6:32315459:T:<CN0>", "6")).toBe("32315459:T:<CN0>");
  });

  it("is null for another chromosome, for nothing, and for what is not a variant", () => {
    expect(rowKeyOfVariantId("12:5226943:C:T", "11")).toBeNull();
    expect(rowKeyOfVariantId(null, "11")).toBeNull();
    expect(rowKeyOfVariantId("rs33950507", "11")).toBeNull();
    expect(rowKeyOfVariantId("11:abc:C:T", "11")).toBeNull();
  });
});

describe("indexOfKey", () => {
  const rows = [row(100, 0.1, 0, 0, "A", "G"), row(100, 0.2, 0, 0, "A", "T")];

  it("tells two alleles at one position apart", () => {
    expect(indexOfKey(rows, "100:A:T")).toBe(1);
    expect(indexOfKey(rows, "100:A:C")).toBe(-1);
    expect(indexOfKey(rows, null)).toBe(-1);
  });
});

describe("labelOfRow", () => {
  it("names a row by its chromosome, its position in grouped digits, and its alleles", () => {
    expect(labelOfRow("11", row(5_226_943, 1e-9, 0.1, 0.01, "C", "T"))).toBe("11:5,226,943 C/T");
    expect(labelOfRow("X", row(900, 0.5))).toBe("X:900 A/G");
  });
});

describe("orderedIndices", () => {
  const rows = [row(30, 1e-3), row(10, 1e-9), row(20, 1e-5)];

  it("lists the strongest first, or along the chromosome", () => {
    expect(orderedIndices(rows, "p")).toEqual([1, 2, 0]);
    expect(orderedIndices(rows, "position")).toEqual([1, 2, 0]);
    expect(orderedIndices([row(30, 1e-9), row(10, 1e-3)], "p")).toEqual([0, 1]);
    expect(orderedIndices([row(30, 1e-9), row(10, 1e-3)], "position")).toEqual([1, 0]);
  });

  it("does not reorder its input", () => {
    const input = [row(2, 0.5), row(1, 0.1)];
    orderedIndices(input, "p");
    expect(input.map((entry) => entry[0])).toEqual([2, 1]);
  });
});

describe("PAGE_SIZES and pageOf", () => {
  const items = Array.from({ length: 23 }, (_, i) => i);

  it("includes 100 while keeping 10 as the default first page size", () => {
    expect(PAGE_SIZES).toEqual([10, 25, 50, 100]);
    expect(PAGE_SIZES[0]).toBe(10);
  });

  it("slices a page and counts them", () => {
    expect(pageOf(items, 1, 10)).toMatchObject({ page: 1, pages: 3, start: 0 });
    expect(pageOf(items, 3, 10).rows).toEqual([20, 21, 22]);
  });

  it("keeps the page in range, and always has one page", () => {
    expect(pageOf(items, 99, 10).page).toBe(3);
    expect(pageOf(items, 0, 10).page).toBe(1);
    expect(pageOf(items, Number.NaN, 10).page).toBe(1);
    expect(pageOf([], 1, 10)).toMatchObject({ rows: [], page: 1, pages: 1 });
  });
});

describe("countSignificant", () => {
  it("counts variants at or below 5e-8 including p = 0", () => {
    const rows = [
      row(100, 0),
      row(200, 5e-8),
      row(300, 5.01e-8),
      row(400, 1e-12),
      row(500, Number.NaN),
    ];
    expect(countSignificant(rows)).toBe(3);
    expect(countSignificant([])).toBe(0);
  });
});

describe("filterRegionIndices", () => {
  const rows = [
    row(31_338_643, 1e-15, 0.45, 0.02, "G", "A", 0.12, "HLA-B", "rs1050450"),
    row(31_340_100, 5e-8, -0.22, 0.03, "C", "T", 0.05, "MICA", "rs2596542"),
    row(31_350_000, 0.02, 0.05, 0.02, "A", "G", 0.41, "HLA-C", null),
    row(31_360_500, 0.5, null, null, "T", "C", null, null, "rs999999"),
  ];

  it("returns all indices when no filter is active", () => {
    expect(filterRegionIndices(rows, "6", { query: "", sigOnly: false })).toEqual([0, 1, 2, 3]);
    expect(filterRegionIndices(rows, "6", { query: "   ", sigOnly: false })).toEqual([0, 1, 2, 3]);
  });

  it("filters by rsID, gene, position, chrom:pos, and variantId case-insensitively", () => {
    expect(filterRegionIndices(rows, "6", { query: "RS1050", sigOnly: false })).toEqual([0]);
    expect(filterRegionIndices(rows, "6", { query: "hla", sigOnly: false })).toEqual([0, 2]);
    expect(filterRegionIndices(rows, "6", { query: "31340100", sigOnly: false })).toEqual([1]);
    expect(filterRegionIndices(rows, "6", { query: "31,338,643", sigOnly: false })).toEqual([0]);
    expect(filterRegionIndices(rows, "6", { query: "6:31350000", sigOnly: false })).toEqual([2]);
    expect(filterRegionIndices(rows, "6", { query: "chr6:31,340,100", sigOnly: false })).toEqual([1]);
    expect(filterRegionIndices(rows, "6", { query: "6:31338643:g:a", sigOnly: false })).toEqual([0]);
    expect(filterRegionIndices(rows, "6", { query: "hla rs1050", sigOnly: false })).toEqual([0]);
    expect(filterRegionIndices(rows, "6", { query: ",", sigOnly: false })).toEqual([]);
  });

  it("filters by genome-wide significance alone and combined with search", () => {
    expect(filterRegionIndices(rows, "6", { query: "", sigOnly: true })).toEqual([0, 1]);
    expect(filterRegionIndices(rows, "6", { query: "hla", sigOnly: true })).toEqual([0]);
    expect(filterRegionIndices(rows, "6", { query: "rs999999", sigOnly: true })).toEqual([]);
  });
});

describe("filterAndSortRegionIndices", () => {
  const rows = [
    row(300, 1e-3, -0.8, 0.05, "A", "G", 0.0, "G1", "rs1"),
    row(100, 1e-9, 0.2, 0.01, "C", "T", 0.45, "G2", "rs2"),
    row(200, 1e-5, null, null, "G", "A", null, "G3", "rs3"),
    row(400, 1e-7, 0.0, 0.02, "T", "C", 0.15, "G4", "rs4"),
  ];
  const ld = new Map<string, number>([
    ["300:A:G", 0.25],
    ["400:T:C", 0.85],
  ]);

  it("uses sensible default sort directions per column", () => {
    expect(defaultSortDirection("p")).toBe("asc");
    expect(defaultSortDirection("position")).toBe("asc");
    expect(defaultSortDirection("beta")).toBe("desc");
    expect(defaultSortDirection("af")).toBe("desc");
    expect(defaultSortDirection("r2")).toBe("desc");
  });

  it("sorts by p-value and position in both directions", () => {
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "p", direction: "asc" }, ld, "100:C:T")).toEqual([1, 3, 2, 0]);
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "p", direction: "desc" }, ld, "100:C:T")).toEqual([0, 2, 3, 1]);
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "position", direction: "asc" }, ld, "100:C:T")).toEqual([1, 2, 0, 3]);
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "position", direction: "desc" }, ld, "100:C:T")).toEqual([3, 0, 2, 1]);
  });

  it("sorts by |beta| with genuine 0 ahead of null, and null last in both directions", () => {
    // Magnitudes: idx0=0.8, idx1=0.2, idx3=0.0, idx2=null
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "beta", direction: "desc" }, ld, "100:C:T")).toEqual([0, 1, 3, 2]);
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "beta", direction: "asc" }, ld, "100:C:T")).toEqual([3, 1, 0, 2]);
  });

  it("sorts by AF with genuine 0 ahead of null, and null last in both directions", () => {
    // AF: idx1=0.45, idx3=0.15, idx0=0.0, idx2=null
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "af", direction: "desc" }, ld, "100:C:T")).toEqual([1, 3, 0, 2]);
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "af", direction: "asc" }, ld, "100:C:T")).toEqual([0, 3, 1, 2]);
  });

  it("sorts by r² treating the LD reference as 1.0 and putting unmapped rows last in both directions", () => {
    // r²: idx1=1.0 (ref), idx3=0.85, idx0=0.25, idx2=unmapped
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "r2", direction: "desc" }, ld, "100:C:T")).toEqual([1, 3, 0, 2]);
    expect(filterAndSortRegionIndices(rows, "1", { query: "", sigOnly: false }, { column: "r2", direction: "asc" }, ld, "100:C:T")).toEqual([0, 3, 1, 2]);
  });
});

describe("buildRegionTableCsv", () => {
  const rows = [
    row(1_000, 1e-10, -0.45, 0.02, "G", "A", 0.12, "HLA-B", "rs101"),
    row(2_000, 0.25, null, null, "C", "T", null, "=CMD", null),
  ];
  const ld = new Map<string, number>([["2000:C:T", 0.65]]);

  it("produces RFC-4180 CSV with exact columns, reference r², unquoted negative beta, and formula-safe strings", () => {
    const csv = buildRegionTableCsv(rows, [0, 1], {
      chrom: "6",
      ld,
      ldActive: true,
      referenceKey: "1000:G:A",
    });
    expect(csv).toBe(
      [
        "chrom,pos,ref,alt,rsid,nearest_gene,pval,beta,se,af,r2",
        "6,1000,G,A,rs101,HLA-B,1e-10,-0.45,0.02,0.12,1",
        `6,2000,C,T,,'=CMD,0.25,,,,0.65`,
        "",
      ].join("\r\n").replace("'=CMD", `"'=CMD"`),
    );
  });

  it("leaves r2 empty when ldActive is false", () => {
    const csv = buildRegionTableCsv(rows, [0], {
      chrom: "6",
      ld,
      ldActive: false,
      referenceKey: "1000:G:A",
    });
    expect(csv).toBe(
      [
        "chrom,pos,ref,alt,rsid,nearest_gene,pval,beta,se,af,r2",
        "6,1000,G,A,rs101,HLA-B,1e-10,-0.45,0.02,0.12,",
        "",
      ].join("\r\n"),
    );
  });
});
