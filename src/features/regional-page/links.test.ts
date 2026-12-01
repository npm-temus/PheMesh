import { describe, expect, it } from "vitest";
import { geneRegionHref, variantRegionHref } from "@/features/regional-page/links";
import { regionHref } from "@/lib/genomics/region-href";
import { parseRegionLoose } from "@/lib/genomics/region-window";
import { parseGeneLocusState } from "@/features/visualizations-next/gene-locus/state";

const parse = (href: string) => new URL(href, "http://localhost");

describe("regionHref", () => {
  it("names the trait and window in the path, and the ancestry and focus in the query", () => {
    const url = parse(regionHref({ trait: "dlab27_hba1c_percent", ancestry: "bangladesh", window: { chrom: "11", start: 5026943, end: 5426943 }, focus: "11:5226943:C:T" }));
    expect(url.pathname).toBe("/region/dlab27_hba1c_percent/11%3A5026943-5426943");
    expect(url.searchParams.get("ancestry")).toBe("bangladesh");
    expect(url.searchParams.get("focus")).toBe("11:5226943:C:T");
  });

  it("omits an absent focus", () => {
    expect(parse(regionHref({ trait: "t", ancestry: "pakistan", window: { chrom: "1", start: 1, end: 100 } })).searchParams.has("focus")).toBe(false);
  });

  it("encodes a trait id that needs it, and the page can read the window back", () => {
    const url = parse(regionHref({ trait: "Type 2 diabetes", ancestry: "srilanka", window: { chrom: "X", start: 10, end: 20 } }));
    expect(url.pathname).toBe("/region/Type%202%20diabetes/X%3A10-20");
    // What the route handler receives (`params`) is this encoded segment, and the page decodes it.
    const segment = url.pathname.split("/")[3];
    expect(parseRegionLoose(decodeURIComponent(segment))).toEqual({ chrom: "X", start: 10, end: 20 });
  });
});

describe("variantRegionHref", () => {
  it("opens ±200 kb around the variant, with it selected, as the old Manhattan did", () => {
    const url = parse(variantRegionHref("dlab27_hba1c_percent", "all-mega", { chrom: "11", pos: 5226943, id: "11:5226943:C:T" }, "GRCh38"));
    expect(decodeURIComponent(url.pathname)).toBe("/region/dlab27_hba1c_percent/11:5026943-5426943");
    expect(url.searchParams.get("focus")).toBe("11:5226943:C:T");
    expect(url.searchParams.get("ancestry")).toBe("all-mega");
  });

  it("stays on the chromosome for a variant near its start", () => {
    expect(decodeURIComponent(parse(variantRegionHref("t", "pakistan", { chrom: "1", pos: 50_000, id: "1:50000:A:G" }, "GRCh38")).pathname)).toBe("/region/t/1:1-250000");
  });
});

describe("geneRegionHref", () => {
  it("carries the phenotype, ancestry and variant, which the gene page reads as its own state", () => {
    const url = parse(geneRegionHref("HBB", { trait: "dlab27_hba1c_percent", ancestry: "bangladesh", focus: "11:5226943:C:T" }));
    expect(url.pathname).toBe("/gene/HBB");
    expect(parseGeneLocusState(url.searchParams)).toEqual({ trait: "dlab27_hba1c_percent", ancestry: "bangladesh", focus: "11:5226943:C:T" });
  });

  it("omits the focus when there is none, and encodes a gene symbol that needs it", () => {
    const url = parse(geneRegionHref("HLA-A/B", { trait: "t", ancestry: "pakistan" }));
    expect(url.pathname).toBe("/gene/HLA-A%2FB");
    expect(url.searchParams.has("focus")).toBe(false);
  });
});
