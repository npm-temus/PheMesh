import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { publicDatasetContext, withPublicDataset } from "@/lib/pheweb/dataset-context";
import {
  publicGene,
  publicManhattan,
  publicPhenotypes,
  publicQqSummary,
  publicRegion,
  publicSearch,
  publicStrata,
  publicSuggestionHref,
  publicTopHits,
  publicVariant,
} from "@/lib/pheweb/public-source";
import { clearPublicSourceCache } from "@/lib/pheweb/public-http";

const tier1Biobanks = [
  {
    id: "tpmi",
    trait: "250.2",
    label: "Type 2 diabetes",
    gene: "TCF7L2",
    chrom: "10",
    pos: 112998590,
    ref: "C",
    alt: "T",
    pval: 1e-45,
    build: "GRCh38",
    cohortLabel: "Han Chinese (EAS)",
  },
  {
    id: "estbb",
    trait: "E11",
    label: "Type 2 diabetes mellitus",
    gene: "TCF7L2",
    chrom: "10",
    pos: 112998590,
    ref: "C",
    alt: "T",
    pval: 2.3e-80,
    build: "GRCh38",
    cohortLabel: "Estonian (EUR)",
  },
  {
    id: "koges",
    trait: "T2D",
    label: "Type 2 diabetes",
    gene: "CDKAL1",
    chrom: "6",
    pos: 20679709,
    ref: "C",
    alt: "T",
    pval: 4.1e-32,
    build: "GRCh37",
    cohortLabel: "Korean (EAS)",
  },
  {
    id: "estbb-ukb-nmr",
    trait: "ApoB",
    label: "Apolipoprotein B",
    gene: "PCSK9",
    chrom: "1",
    pos: 55039974,
    ref: "G",
    alt: "T",
    pval: 0,
    build: "GRCh38",
    cohortLabel: "European meta-analysis (EUR)",
  },
  {
    id: "cartagene",
    trait: "LDL",
    label: "LDL cholesterol",
    gene: "APOE",
    chrom: "19",
    pos: 44908822,
    ref: "C",
    alt: "T",
    pval: 1.5e-60,
    build: "GRCh38",
    cohortLabel: "Quebec European (EUR)",
  },
  {
    id: "qgp",
    trait: "HbA1c",
    label: "Hemoglobin A1c",
    gene: "G6PC2",
    chrom: "2",
    pos: 169763148,
    ref: "C",
    alt: "T",
    pval: 8.2e-18,
    build: "GRCh37",
    cohortLabel: "Qatari / Middle Eastern (MID)",
  },
] as const;

function fixture(input: string): Response {
  const url = new URL(input);
  const study = tier1Biobanks.find((entry) => getDataset(entry.id)!.url === url.origin);
  if (!study) throw new Error(`Unexpected upstream origin: ${input}`);
  const { trait, label, gene, chrom, pos, ref, alt, pval } = study;
  const identity = { chrom, pos, ref, alt };
  const pheno = {
    ...identity,
    phenocode: trait,
    phenostring: label,
    category: "Clinical",
    pval,
    num_peaks: 2,
    num_samples: 50000,
  };
  if (url.pathname === "/api/phenotypes.json" || url.pathname === "/api/top_hits.json") {
    return Response.json([pheno]);
  }
  if (url.pathname === `/api/manhattan/pheno/${trait}.json`) {
    return Response.json({
      unbinned_variants: [{ ...identity, pval, peak: true, beta: 0.22, sebeta: 0.02, af: 0.18 }],
      variant_bins: [{ chrom, pos: 1500000, qvals: [4.1], qval_extents: [[0.05, 3.2]] }],
    });
  }
  if (url.pathname === `/api/qq/pheno/${trait}.json`) {
    return Response.json({
      overall: {
        count: 8_000_000,
        gc_lambda: { "0.5": 1.03 },
        qq: { bins: [[0, 0], [4.5, 5.1]], max_exp_qval: 6.2 },
      },
    });
  }
  if (url.pathname === `/api/variant/${chrom}-${pos}-${ref}-${alt}`) {
    return Response.json({ ...identity, rsids: "rs12345", nearest_genes: gene, phenos: [pheno] });
  }
  if (url.pathname === `/api/region/${trait}/lz-results/`) {
    return Response.json({
      data: {
        chr: [chrom],
        position: [pos],
        ref: [ref],
        alt: [alt],
        pvalue: [pval],
        beta: [0.22],
        sebeta: [0.02],
        af: [0.18],
        rsid: ["rs12345"],
        nearest_genes: [gene],
      },
      lastpage: null,
    });
  }
  if (url.pathname === `/gene/${gene}`) {
    return new Response(
      `<script>\n  window.significant_phenos = ${JSON.stringify([{ pheno, assoc: { pval, beta: 0.22 } }])};\n</script>\n`,
    );
  }
  if (url.pathname === "/api/autocomplete") {
    return Response.json([{ display: gene, url: `/gene/${gene}` }]);
  }
  throw new Error(`Unexpected endpoint for ${study.id}: ${input}`);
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

describe("Tier 1 PheWeb 1 biobank adapters (TPMI, EstBB, KoGES, EstBB-UKB NMR, CARTaGENE, QGP)", () => {
  it.each(tier1Biobanks)(
    "loads all PheWeb 1 endpoints from $id without credentials and enforces strict host isolation",
    async (study) => {
      const dataset = getDataset(study.id)!;
      expect(dataset.publicApi).toBe("pheweb1");
      expect(dataset.genomeBuild).toBe(study.build);

      const { trait, gene, chrom, pos, ref, alt } = study;
      const [catalog, hits, plot, qq, variant, region, genes, suggestions, strata] =
        await Promise.all([
          publicPhenotypes(dataset),
          publicTopHits(dataset),
          publicManhattan(dataset, trait),
          publicQqSummary(dataset, trait),
          publicVariant(dataset, `${chrom}-${pos}-${ref}-${alt}`),
          publicRegion(dataset, trait, { chrom, start: pos - 1000, end: pos + 1000 }),
          publicGene(dataset, gene),
          publicSearch(dataset, gene),
          publicStrata(dataset),
        ]);

      expect(catalog[0]).toMatchObject({ phenocode: trait, label: study.label, pval: study.pval });
      expect(hits[0]).toMatchObject({ phenocode: trait, pval: study.pval });
      expect(plot).toMatchObject({
        variants: [{ chrom, pos, pval: study.pval, af: 0.18 }],
        bins: [{ values: [4.1] }],
      });
      expect(qq).toMatchObject({ count: 8_000_000, lambda: 1.03 });
      expect(variant.identity).toMatchObject({ chrom, pos, ref, alt, rsids: "rs12345" });
      expect(variant.rows[0].phenocode).toBe(trait);
      expect(region[0]).toMatchObject({ chrom, pos, pval: study.pval, af: 0.18 });
      expect(genes[0]).toMatchObject({ phenocode: trait, pval: study.pval, beta: 0.22 });
      expect(suggestions).toEqual([
        { type: "gene", value: gene, label: gene, href: `/datasets/${study.id}/gene/${gene}` },
      ]);
      expect(strata[0]?.label).toBe(study.cohortLabel);

      expect(fetcher).toHaveBeenCalledTimes(8);
      for (const [url, options] of fetcher.mock.calls) {
        expect(new URL(url).origin).toBe(dataset.url);
        expect(options).toMatchObject({
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
        });
        expect(options.headers).not.toHaveProperty("Cookie");
        expect(options.headers).not.toHaveProperty("Authorization");
      }

      // Cross-origin suggestion targets from any other biobank must be rejected.
      const other = tier1Biobanks.find((entry) => entry.id !== study.id)!;
      expect(publicSuggestionHref(dataset, `/gene/${gene}`)).toBe(`/datasets/${study.id}/gene/${gene}`);
      expect(publicSuggestionHref(dataset, `${getDataset(other.id)!.url}/gene/${gene}`)).toBeNull();
      expect(publicSuggestionHref(dataset, "https://evil.example/gene/HBB")).toBeNull();
    },
  );

  it("keeps concurrent biobank contexts, catalogs, and GRCh37/GRCh38 genome builds strictly isolated", async () => {
    const resolved = await Promise.all(
      tier1Biobanks.map(async (study) => {
        const dataset = getDataset(study.id)!;
        return withPublicDataset(dataset, ["pheno", study.trait], async () => {
          await Promise.resolve();
          const ctx = publicDatasetContext()!;
          expect(ctx.dataset.id).toBe(study.id);
          expect(ctx.dataset.genomeBuild).toBe(study.build);
          expect(ctx.catalog.byTrait.has(study.trait)).toBe(true);
          for (const other of tier1Biobanks) {
            if (other.id !== study.id && other.trait !== study.trait) {
              expect(ctx.catalog.byTrait.has(other.trait)).toBe(false);
            }
          }
          expect(ctx.qq?.lambda).toBe(1.03);
          return { id: ctx.dataset.id, build: ctx.dataset.genomeBuild };
        });
      }),
    );

    expect(resolved).toEqual(tier1Biobanks.map(({ id, build }) => ({ id, build })));
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/api/phenotypes.json"))).toHaveLength(
      tier1Biobanks.length,
    );
    expect(publicDatasetContext()).toBeUndefined();
  });

  it.each(tier1Biobanks)(
    "reports an upstream outage for $id without cross-study fallback and recovers on retry",
    async (study) => {
      const dataset = getDataset(study.id)!;
      fetcher.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));
      await expect(publicPhenotypes(dataset)).rejects.toMatchObject({ reason: "unavailable" });
      await expect(publicPhenotypes(dataset)).resolves.toMatchObject([{ phenocode: study.trait }]);
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        `${dataset.url}/api/phenotypes.json`,
        `${dataset.url}/api/phenotypes.json`,
      ]);
    },
  );
});
