import { describe, expect, it } from "vitest";

import { searchAutocomplete } from "@/lib/pheweb/autocomplete";
import { geneLocusSource } from "@/lib/pheweb/gene-locus";
import { geneByName, geneLengthBp, geneNamesWithPrefix, getNearbyGenes, resolveGene } from "@/lib/pheweb/genes";

describe("the gene model", () => {
  it("reads coordinates as 1-based inclusive from a 0-based BED", () => {
    const hbb = geneByName("HBB");
    expect(hbb).not.toBeNull();
    expect(hbb!.chrom).toBe("11");
    // BED start is 0-based; the app is 1-based everywhere else.
    expect(hbb!.start).toBeGreaterThan(0);
    expect(hbb!.end).toBeGreaterThan(hbb!.start);
    expect(hbb!.geneId).toMatch(/^ENSG/);
  });

  it("resolves an alias to its canonical symbol", () => {
    const resolved = resolveGene("1-8D");
    expect(resolved?.gene.name).toBe("IFITM2");
    expect(resolved?.resolvedFrom).toBe("1-8D");
  });

  it("prefers an exact symbol over an alias or a case fold", () => {
    expect(resolveGene("HBB")?.resolvedFrom).toBeNull();
    expect(resolveGene("hbb")?.gene.name).toBe("HBB");
  });

  it("returns null for an unknown symbol", () => {
    expect(resolveGene("NOT_A_GENE_AT_ALL")).toBeNull();
  });

  it("prefix-searches shortest-first, matching the retired SQL ordering", () => {
    const hits = geneNamesWithPrefix("HB", 5);
    expect(hits.length).toBeGreaterThan(0);
    for (let i = 1; i < hits.length; i += 1) {
      expect(hits[i].name.length).toBeGreaterThanOrEqual(hits[i - 1].name.length);
    }
  });
});

describe("the gene page source", () => {
  it("serves a gene with associations", () => {
    const result = geneLocusSource("HBB");
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.gene?.gene_name).toBe("HBB");
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) {
      expect(row.ancestry).toBeTruthy();
      // Always null: no VEP annotation in this drop.
      expect(row.consequence).toBeNull();
    }
  });

  it("orders rows by p-value", () => {
    const result = geneLocusSource("HBB");
    if (result.status !== "ready") throw new Error("expected ready");
    for (let i = 1; i < result.rows.length; i += 1) {
      expect(result.rows[i].best_pval).toBeGreaterThanOrEqual(result.rows[i - 1].best_pval);
    }
  });

  it("attaches a lead variant where top_hits has one", () => {
    const result = geneLocusSource("HBB");
    if (result.status !== "ready") throw new Error("expected ready");
    // HBB carries the cohort's strongest hit, so at least one row has a lead.
    expect(result.rows.some((r) => r.best_variant_id !== null)).toBe(true);
  });

  it("tolerates rows with NO lead variant rather than throwing", () => {
    // The failure this guards: `canonicalRowVariant` used to throw on a missing
    // id, and it sits on the path of every row's evidence record and hrefs — so
    // one such row took the entire table down.
    const result = geneLocusSource("OR4F5");
    expect(["ready", "empty"]).toContain(result.status);
    if (result.status !== "ready") return;
    expect(result.rows.every((r) => r.best_variant_id === null || typeof r.best_variant_id === "string")).toBe(true);
  });

  it("distinguishes a gene with no associations from an unknown one", () => {
    expect(geneLocusSource("NOT_A_GENE_AT_ALL").status).toBe("gene_not_found");
  });
});

describe("gene information", () => {
  const hbb = geneByName("HBB")!;

  it("calculates length from inclusive coordinates", () => {
    // The source BED spans [5225464, 5229395), independently of display coordinates.
    expect(geneLengthBp(hbb)).toBe(3_931);
    expect(geneLengthBp({ start: 1, end: 1 })).toBe(1);
  });

  it("finds the eight closest other genes on HBB's chromosome", () => {
    const nearby = getNearbyGenes(hbb);
    expect(nearby.map((gene) => gene.name)).toEqual([
      "HBD", "HBG1", "AC104389.6", "OR51V1", "HBG2", "AC104389.5", "HBE1", "OR51B4",
    ]);
    expect(nearby.every((gene) => gene.chrom === "11" && gene.name !== "HBB")).toBe(true);
  });

  it("includes starts exactly at either window boundary, but excludes those just beyond it", () => {
    const atBoundary = (offset: number) => getNearbyGenes({ name: "BOUNDARY_TEST", chrom: hbb.chrom, start: hbb.start + offset }, 500_000, 20_352).some((gene) => gene.name === "HBB");
    expect(atBoundary(500_000)).toBe(true);
    expect(atBoundary(-500_000)).toBe(true);
    expect(atBoundary(500_001)).toBe(false);
    expect(atBoundary(-500_001)).toBe(false);
  });

  it("handles a window with no other gene starts", () => {
    expect(getNearbyGenes(hbb, 0)).toEqual([]);
    expect(getNearbyGenes(hbb, 500_000, 0)).toEqual([]);
  });
});

describe("autocomplete", () => {
  it("suggests traits", () => {
    const hits = searchAutocomplete("HbA1c", 10, undefined, "GRCh38");
    expect(hits.some((h) => h.kind === "trait")).toBe(true);
  });

  it("suggests genes", () => {
    const hits = searchAutocomplete("HBB", 10, "gene", "GRCh38");
    expect(hits[0]?.kind).toBe("gene");
    expect(hits[0]?.value).toBe("HBB");
  });

  it("RESOLVES AN RSID — the variant kind that could never return a row before", () => {
    const hits = searchAutocomplete("rs33950507", 10, "variant", "GRCh38");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].kind).toBe("variant");
    expect(hits[0].value).toBe("11:5226943:C:T");
  });

  it("resolves an rsID regardless of query case", () => {
    const hits = searchAutocomplete("RS33950507", 10, "variant", "GRCh38");
    expect(hits[0]).toMatchObject({
      kind: "variant", value: "11:5226943:C:T", label: "rs33950507",
    });
  });

  it("keeps the two-character floor", () => {
    expect(searchAutocomplete("r", 10, undefined, "GRCh38")).toEqual([]);
    expect(searchAutocomplete("", 10, undefined, "GRCh38")).toEqual([]);
  });

  it("filters by kind before applying the limit", () => {
    // Filtering after the limit lets a scoped search return nothing while
    // matches exist just past the cut.
    const genes = searchAutocomplete("HB", 3, "gene", "GRCh38");
    expect(genes.length).toBeGreaterThan(0);
    for (const hit of genes) expect(hit.kind).toBe("gene");
  });

  it("respects the limit", () => {
    expect(searchAutocomplete("fan", 3, undefined, "GRCh38").length).toBeLessThanOrEqual(3);
  });
});

/*
 * Domains, loci and full variant ids, against the real tree. The windows are the cohort's
 * own, measured from `top_hits.json`: chr15:48.0-48.3 Mb (SLC24A5) has a hit in eight
 * phenotypes, chr11:5.1-5.4 Mb (HBB) only in HbA1c, and the FTO region has none at all.
 */
describe("autocomplete: domains", () => {
  it("offers a domain by a piece of its name, ahead of the phenotypes in it", () => {
    const hits = searchAutocomplete("anthro", 10, undefined, "GRCh38");
    expect(hits[0]).toEqual({
      kind: "domain",
      value: "Anthropometry",
      label: "Anthropometry",
      extra: "9 phenotypes",
      href: "/phenotypes?cat=Anthropometry",
    });
    // ...then the nine phenotypes that carry it, and not HbA1c, which does not.
    const traits = hits.filter((hit) => hit.kind === "trait");
    expect(traits).toHaveLength(9);
    expect(traits.every((hit) => hit.extra === "Anthropometry")).toBe(true);
  });

  it("puts a one-phenotype domain's row before its phenotype", () => {
    const hits = searchAutocomplete("chemistry", 10, undefined, "GRCh38");
    expect(hits.map((hit) => [hit.kind, hit.label])).toEqual([["domain", "Clinical Chemistry"], ["trait", "HbA1c"]]);
    expect(hits[0].extra).toBe("1 phenotype");
  });

  it("takes a domain and a phenotype word together", () => {
    const hits = searchAutocomplete("anthropometry height", 10, undefined, "GRCh38");
    expect(hits.map((hit) => hit.label)).toEqual(["Body Height"]);
  });

  it("can be asked for on its own", () => {
    const hits = searchAutocomplete("anthro", 10, "domain", "GRCh38");
    expect(hits.map((hit) => hit.kind)).toEqual(["domain"]);
  });
});

describe("autocomplete: ranking a phenotype against a gene", () => {
  it("puts the exact name of a phenotype ahead of a gene that merely starts with it", () => {
    const hits = searchAutocomplete("bmi", 10, undefined, "GRCh38");
    expect(hits[0]).toMatchObject({ kind: "trait", value: "fan31_bmi", label: "BMI" });
    // BMI1 is a real gene, and is still offered.
    expect(hits.some((hit) => hit.kind === "gene" && hit.value === "BMI1")).toBe(true);
  });

  it("still puts the exact gene first", () => {
    expect(searchAutocomplete("HBB", 10, undefined, "GRCh38")[0]).toMatchObject({ kind: "gene", value: "HBB" });
  });
});

describe("autocomplete: loci", () => {
  const regionOf = (href: string) => decodeURIComponent(href.split("?")[0].split("/")[3]);
  const paramsOf = (href: string) => new URLSearchParams(href.split("?")[1]);

  it("lists the phenotypes with a hit in the window, strongest first", () => {
    const hits = searchAutocomplete("chr15:48.0-48.3Mb", 10, undefined, "GRCh38");
    expect(hits.map((hit) => hit.label)).toEqual([
      "Body Weight", "Hip circumference", "BMI", "Waist Circumference", "Body Height",
    ]);
    expect(hits.every((hit) => hit.kind === "locus")).toBe(true);
    expect(hits[0].extra).toBe("chr15:48,000,000-48,300,000 · p 4.2e-26 (All-mega) · SLC24A5");
  });

  it("opens each row in the stratum of its own hit, on the window that was typed, with the hit selected", () => {
    const hits = searchAutocomplete("chr15:48.0-48.3Mb", 10, undefined, "GRCh38");
    const weight = hits[0].href!;
    expect(weight.startsWith("/region/fan21_weight_value/")).toBe(true);
    expect(regionOf(weight)).toBe("15:48000000-48300000");
    expect(paramsOf(weight).get("ancestry")).toBe("all-mega");
    expect(paramsOf(weight).get("focus")).toBe("15:48134287:A:G");
    // BMI's strongest signal in this window is in Bangladesh, not the pooled stratum.
    expect(paramsOf(hits.find((hit) => hit.label === "BMI")!.href!).get("ancestry")).toBe("bangladesh");
  });

  it("is the same locus however it is spelled", () => {
    const hrefs = (text: string) => searchAutocomplete(text, 10, undefined, "GRCh38").map((hit) => hit.href);
    const expected = hrefs("chr15:48000000-48300000");
    for (const text of ["15:48,000,000-48,300,000", "chr15:48.0 - 48.3 Mb", "chr15:48000000..48300000", "15-48000000-48300000"]) {
      expect(hrefs(text), text).toEqual(expected);
    }
  });

  it("reads back the heading the region page prints", () => {
    // `chr11:5.03-5.43 Mb`, as `formatWindowMb` writes it, with an en dash.
    const [row] = searchAutocomplete("chr11:5.03-5.43 Mb", 10, undefined, "GRCh38");
    expect(row.label).toBe("HbA1c");
    expect(regionOf(row.href!)).toBe("11:5030000-5430000");
  });

  it("answers p = 0 as below the floor", () => {
    const [row] = searchAutocomplete("chr11:5.1-5.4Mb", 10, undefined, "GRCh38");
    expect(row.extra).toBe("chr11:5,100,000-5,400,000 · p < 1e-308 (All-mega) · HBB");
    expect(paramsOf(row.href!).get("focus")).toBe("11:5226943:C:T");
  });

  it("narrows by the words around it: a phenotype, or a domain", () => {
    expect(searchAutocomplete("weight chr15:48.0-48.3Mb", 10, undefined, "GRCh38").map((hit) => hit.label)).toEqual(["Body Weight"]);
    expect(searchAutocomplete("chr11:5.1-5.4Mb chemistry", 10, undefined, "GRCh38").map((hit) => hit.label)).toEqual(["HbA1c"]);
    // No Clinical Chemistry phenotype has a hit at SLC24A5: the one fallback row, saying so, not the eight anthropometric ones.
    const none = searchAutocomplete("chr15:48.0-48.3Mb chemistry", 10, undefined, "GRCh38");
    expect(none.map((hit) => hit.label)).toEqual(["HbA1c"]);
    expect(none[0].extra).toContain("no top hit in this window");
    expect(searchAutocomplete("anthropometry chr15:48.0-48.3Mb", 25, undefined, "GRCh38")).toHaveLength(5);
  });

  it("opens a single position on +-200 kb around it", () => {
    const [row] = searchAutocomplete("chr15:48134287", 10, undefined, "GRCh38");
    expect(regionOf(row.href!)).toBe("15:47934287-48334287");
    expect(row.extra).toContain("chr15:48,134,287 ± 200 kb");
  });

  it("falls back to the strongest phenotype overall when the window has no hit, and says so", () => {
    // The FTO region: not a place this cohort has a top hit.
    const hits = searchAutocomplete("chr16:53.6-54.2Mb", 10, undefined, "GRCh38");
    expect(hits).toHaveLength(1);
    expect(hits[0].label).toBe("HbA1c");
    expect(hits[0].extra).toContain("no top hit in this window");
    expect(paramsOf(hits[0].href!).has("focus")).toBe(false);
  });

  it("finds a hit in the half of a wide request the plot cannot draw, and opens 500 kb around it", () => {
    // chr1:1-2 Mb: one hit, at 1,020,230, 270 kb outside the middle 500 kb.
    const [row] = searchAutocomplete("chr1:1.0-2.0Mb", 10, undefined, "GRCh38");
    expect(row.label).toBe("Muscle Mass");
    expect(regionOf(row.href!)).toBe(`1:${1_020_230 - 249_999}-${1_020_230 + 250_000}`);
    expect(paramsOf(row.href!).get("focus")).toBe("1:1020230:G:A");
    expect(row.extra).toContain("500 kb around the hit");
  });

  it("offers nothing on a chromosome with no association data", () => {
    expect(searchAutocomplete("chrX:1000-2000", 10, undefined, "GRCh38")).toEqual([]);
    expect(searchAutocomplete("chrY:1000-2000", 10, undefined, "GRCh38")).toEqual([]);
  });

  it("offers nothing past the end of a chromosome, or for a bare chromosome", () => {
    expect(searchAutocomplete("chr21:50000000", 10, undefined, "GRCh38").every((hit) => hit.kind !== "locus")).toBe(true);
    expect(searchAutocomplete("chr15", 10, undefined, "GRCh38").every((hit) => hit.kind !== "locus")).toBe(true);
  });

  it("is not offered to a phenotype-only search, nor for a gene alias that looks like one", () => {
    expect(searchAutocomplete("chr15:48.0-48.3Mb", 10, "trait", "GRCh38")).toEqual([]);
    expect(searchAutocomplete("1-8D", 10, undefined, "GRCh38").every((hit) => hit.kind !== "locus")).toBe(true);
  });

  it("can be asked for on its own, and then is nothing else", () => {
    expect(searchAutocomplete("chr15:48.0-48.3Mb", 10, "locus", "GRCh38")).toHaveLength(5);
    expect(searchAutocomplete("bmi", 10, "locus", "GRCh38")).toEqual([]);
  });
});

describe("autocomplete: a full variant id", () => {
  it("is a variant, in any spelling the variant page takes, and never a locus", () => {
    for (const text of ["1-12345-A-G", "chr1:12345:A:G", "1_12345_A_G", "chr1:12345 A G", "1:12345 A/G"]) {
      expect(searchAutocomplete(text, 10, undefined, "GRCh38"), text).toEqual([
        { kind: "variant", value: "1:12345:A:G", label: "1:12345:A:G", extra: null },
      ]);
    }
  });

  it("is answered by the variant scope too", () => {
    expect(searchAutocomplete("11-5226943-C-T", 10, "variant", "GRCh38")[0]).toMatchObject({ kind: "variant", value: "11:5226943:C:T" });
  });
});
