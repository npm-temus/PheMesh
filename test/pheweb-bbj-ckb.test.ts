import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { publicDatasetContext, withPublicDataset } from "@/lib/pheweb/dataset-context";
import {
  publicGene,
  publicManhattan,
  publicPhenotypes,
  publicRegion,
  publicSearch,
  publicTopHits,
  publicVariant,
} from "@/lib/pheweb/public-source";
import { clearPublicSourceCache } from "@/lib/pheweb/public-http";

const studies = [
  { id: "bbj", trait: "T2D", gene: "ALDH2", chrom: "12", pos: 112241766, ref: "G", alt: "A", pval: 0, build: "GRCh37" },
  { id: "ckb", trait: "ABO", gene: "ABO", chrom: "9", pos: 133261662, ref: "A", alt: "G", pval: 1e-300, build: "GRCh38" },
] as const;

function fixture(input: string) {
  const url = new URL(input);
  const study = studies.find((entry) => getDataset(entry.id)!.url === url.origin);
  if (!study) throw new Error(`Unexpected upstream: ${input}`);
  const { trait, gene, chrom, pos, ref, alt, pval } = study;
  const identity = { chrom, pos, ref, alt };
  // Match the observed contracts: CKB omits labels and case/control counts.
  const pheno = {
    ...identity, phenocode: trait, pval, num_peaks: 1,
    ...(study.id === "bbj"
      ? { phenostring: "Type 2 diabetes", category: "ICD10 E", num_cases: 45383, num_controls: 132032 }
      : { num_samples: 3968 }),
  };
  if (url.pathname === "/api/phenotypes.json" || url.pathname === "/api/top_hits.json") return Response.json([pheno]);
  if (url.pathname === `/api/manhattan/pheno/${trait}.json`) return Response.json({
    unbinned_variants: [{ ...identity, pval, peak: true }],
    variant_bins: [{ chrom, pos: 1500000, qvals: [4.05], qval_extents: [[0.05, 3.15]] }],
  });
  if (url.pathname === `/api/qq/pheno/${trait}.json`) return Response.json({ overall: { count: 1000, gc_lambda: { "0.5": 1 } } });
  if (url.pathname === `/api/variant/${chrom}-${pos}-${ref}-${alt}`) return Response.json({ ...identity, phenos: [pheno] });
  if (url.pathname === `/api/region/${trait}/lz-results/`) return Response.json({
    data: { chr: [chrom], position: [pos], ref: [ref], alt: [alt], pvalue: [pval] }, lastpage: null,
  });
  if (url.pathname === `/gene/${gene}`) return new Response(`window.significant_phenos = ${JSON.stringify([{ pheno, assoc: { pval } }])};\n`);
  if (url.pathname === "/api/autocomplete") return Response.json([{ display: gene, url: `/gene/${gene}` }]);
  throw new Error(`Unexpected endpoint: ${input}`);
}

const fetcher = vi.fn<(input: string, options: RequestInit) => Response>();
beforeEach(() => {
  clearPublicSourceCache();
  fetcher.mockReset().mockImplementation(fixture);
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  clearPublicSourceCache();
  vi.unstubAllGlobals();
});

describe("BioBank Japan and CKB browsing contracts", () => {
  it.each(studies)("loads the existing browsing surfaces from $id without credentials", async (study) => {
    const dataset = getDataset(study.id)!;
    const { trait, gene, chrom, pos, ref, alt } = study;
    const [catalog, hits, plot, variant, region, genes, suggestions] = await Promise.all([
      publicPhenotypes(dataset),
      publicTopHits(dataset),
      publicManhattan(dataset, trait),
      publicVariant(dataset, `${chrom}-${pos}-${ref}-${alt}`),
      publicRegion(dataset, trait, { chrom, start: pos - 1000, end: pos + 1000 }),
      publicGene(dataset, gene),
      publicSearch(dataset, gene),
    ]);
    expect(catalog[0]).toMatchObject({ phenocode: trait, pval: study.pval, beta: null, se: null, af: null });
    expect(hits[0].pval).toBe(study.pval);
    expect(plot).toMatchObject({ variants: [{ pval: study.pval }], bins: [{ values: [4.05] }] });
    expect(variant.rows[0].phenocode).toBe(trait);
    expect(region[0]).toMatchObject({ chrom, pos, pval: study.pval });
    expect(genes[0]).toMatchObject({ phenocode: trait, pval: study.pval });
    expect(suggestions).toEqual([{ type: "gene", value: gene, label: gene, href: `/datasets/${study.id}/gene/${gene}` }]);
    expect(fetcher).toHaveBeenCalledTimes(7);
    for (const [url, options] of fetcher.mock.calls) {
      expect(new URL(url).origin).toBe(dataset.url);
      expect(options).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
      expect(options.headers).not.toHaveProperty("Cookie");
      expect(options.headers).not.toHaveProperty("Authorization");
    }
  });

  it("keeps concurrent dataset contexts, cached catalogs and genome builds separate", async () => {
    const results = await Promise.all(studies.map(async (study) => {
      const dataset = getDataset(study.id)!;
      return withPublicDataset(dataset, ["pheno", study.trait], async () => {
        await Promise.resolve();
        const context = publicDatasetContext()!;
        const row = context.catalog.byTrait.get(study.trait)![0];
        expect(context.dataset.genomeBuild).toBe(study.build);
        expect(context.catalog.byTrait.has(study.id === "bbj" ? "ABO" : "T2D")).toBe(false);
        expect(row).toMatchObject({
          traitLabel: study.id === "bbj" ? "Type 2 diabetes" : "ABO",
          numCases: study.id === "bbj" ? 45383 : null,
          numControls: study.id === "bbj" ? 132032 : null,
          bestEffect: { beta: null, se: null, af: null },
        });
        expect((await publicPhenotypes(dataset))[0].phenocode).toBe(study.trait);
        return context.dataset.id;
      });
    }));
    expect(results).toEqual(["bbj", "ckb"]);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/api/phenotypes.json"))).toHaveLength(2);
    expect(publicDatasetContext()).toBeUndefined();
  });

  it.each(studies)("reports a $id outage without substituting another dataset and retries later", async (study) => {
    const dataset = getDataset(study.id)!;
    fetcher.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));
    await expect(publicPhenotypes(dataset)).rejects.toMatchObject({ reason: "unavailable" });
    await expect(publicPhenotypes(dataset)).resolves.toMatchObject([{ phenocode: study.trait }]);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `${dataset.url}/api/phenotypes.json`, `${dataset.url}/api/phenotypes.json`,
    ]);
  });
});
