import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import { loadPheweb2ApiResource } from "@/lib/pheweb/pheweb2-api";
import { getCatalog } from "@/lib/pheweb/catalog";
import { precomputedPlotFiles } from "@/lib/pheweb/paths";
import { matrixVariantSuggestions } from "@/lib/pheweb/tabix";

describe("PheWeb2 contract over the mounted local release", () => {
  const catalog = getCatalog();
  const series = catalog.series.find(row => row.phenocode === "B_dlab27_hba1c_percent")!;
  const get = (resource: string[], query = "") => loadPheweb2ApiResource(resource, new URLSearchParams(query));

  it("preserves the complete native Manhattan and QQ response", async () => {
    for (const resource of ["manhattan", "qq"] as const) {
      const source = JSON.parse(await fs.readFile(precomputedPlotFiles(series.phenocode)[resource], "utf8"));
      expect((await get(["phenotypes", series.trait, `.${series.ancestry}`, resource])).data).toEqual(source);
    }
  });

  it("returns every declared analysis series and preserves its summary p-value", async () => {
    const rows = (await get(["phenotypes"])).data as { phenocode: string; stratification: { ancestry: string }; pval: number }[];
    expect(rows).toHaveLength(catalog.series.length);
    for (const row of rows) {
      const expected = catalog.byTrait.get(row.phenocode)!.find(item => item.ancestry === row.stratification.ancestry)!;
      expect(row.pval).toBe(expected.best?.pval ?? -1);
    }
  });

  it("resolves a partial variant identity with the shared matrix index", async () => {
    const lead = series.best!;
    const suggestions = await matrixVariantSuggestions(lead.chrom, lead.pos, `${lead.chrom}-${lead.pos}-${lead.ref}`);
    expect(suggestions.some(row => row.variant.ref === lead.ref && row.variant.alt === lead.alt)).toBe(true);
    expect(suggestions.every(row => row.variant.pos === lead.pos && row.variant.chrom === lead.chrom)).toBe(true);
    const response = await get(["autocomplete"], `query=${lead.chrom}:${lead.pos}:${lead.ref}`);
    expect(response.data).toMatchObject({ suggestions: expect.arrayContaining([{ variant_id: `${lead.chrom}-${lead.pos}-${lead.ref}-${lead.alt}`, rsid: lead.rsids.join(","), feature: "variant" }]) });
  });

  it("keeps zero p-values in the strongest-association filter", async () => {
    const result = (await get(["phenotypes", series.trait, `.${series.ancestry}`, "filter"])).data as { unbinned_variants: { pval: number; af: number; maf: number }[]; weakest_pval: number };
    expect(result.unbinned_variants.length).toBeGreaterThan(0);
    expect(result.unbinned_variants[0].pval).toBe(0);
    for (const row of result.unbinned_variants) expect(row.maf).toBe(Math.min(row.af, 1 - row.af));
    expect(result.weakest_pval).toBeGreaterThan(0);
  });
});
