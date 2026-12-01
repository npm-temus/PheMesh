import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { publicDatasetContext, withPublicDataset } from "@/lib/pheweb/dataset-context";
import { geneLocusSource } from "@/lib/pheweb/gene-locus";
import { publicFilteredManhattan } from "@/lib/pheweb/public-adapter";
import { clearPublicSourceCache } from "@/lib/pheweb/public-http";
import { InvalidPublicData, PUBLIC_COHORT } from "@/lib/pheweb/public-model";
import {
  publicGene,
  publicGeneAnnotation,
  publicManhattan,
  publicPhenotypes,
  publicQqSummary,
  publicRegion,
  publicSearch,
  publicStrata,
  publicTopHits,
  publicVariant,
} from "@/lib/pheweb/public-source";
import { getTraitSeries } from "@/lib/pheweb/queries";
import { upstreamStatisticsLink } from "@/lib/pheweb/upstream-download";
import { searchDataset } from "@/features/global-search/server";

const r13 = getDataset("finngen-r13")!;
const mvpUkbb = getDataset("finngen-mvp-ukbb")!;

const fetcher = vi.fn();

beforeEach(() => {
  clearPublicSourceCache();
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  clearPublicSourceCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FinnGen Tier 3 adapter (FinnGen R13 and FinnGen-MVP-UKBB)", () => {
  it("normalizes /api/phenos for R13 and MVP-UKBB including gc_lambda['0.01'], NA cleaning, and zero quantitative controls", async () => {
    fetcher.mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.origin === r13.url && url.pathname === "/api/phenos") {
        return Response.json([
          {
            phenocode: "E4_DM2",
            phenostring: "Type 2 diabetes",
            category: "Endocrine, nutritional and metabolic diseases",
            num_cases: 76_410,
            num_controls: 414_000,
            num_gw_significant: 142,
            gc_lambda: { "0.5": 1.12, "0.01": 1.28 },
          },
        ]);
      }
      if (url.origin === mvpUkbb.url && url.pathname === "/api/phenos") {
        return Response.json([
          {
            phenocode: "T2D",
            phenostring: "Type 2 diabetes meta",
            category: "Endocrine",
            num_cases: 220_000,
            num_controls: 1_200_000,
            num_gw_significant: 310,
            gc_lambda: { "0.5": 1.08, "0.01": 1.19 },
          },
          {
            phenocode: "Lab_LDL",
            phenostring: "LDL cholesterol",
            category: "NA",
            num_cases: 450_000,
            num_controls: 0,
            num_gw_significant: "NA",
            gc_lambda: null,
          },
          {
            phenocode: "Lab_HDL",
            phenostring: "HDL cholesterol",
            category: "Labs",
            num_cases: "410000",
            num_controls: "NA",
            num_gw_significant: 85,
            gc_lambda: { "0.01": "NA" },
          },
        ]);
      }
      throw new Error(`Unexpected FinnGen URL: ${input}`);
    });

    const r13Phenos = await publicPhenotypes(r13);
    expect(r13Phenos).toHaveLength(1);
    expect(r13Phenos[0]).toMatchObject({
      phenocode: "E4_DM2",
      label: "Type 2 diabetes",
      category: "Endocrine, nutritional and metabolic diseases",
      cases: 76_410,
      controls: 414_000,
      peaks: 142,
      lambdaHundred: 1.28,
      chrom: null,
      pos: null,
      pval: null,
    });

    const mvpPhenos = await publicPhenotypes(mvpUkbb);
    expect(mvpPhenos).toHaveLength(3);
    expect(mvpPhenos[0]).toMatchObject({
      phenocode: "T2D",
      cases: 220_000,
      controls: 1_200_000,
      peaks: 310,
      lambdaHundred: 1.19,
    });
    // Quantitative lab trait with num_controls === 0 preserves 0 honestly; "NA" fields normalize to null.
    expect(mvpPhenos[1]).toMatchObject({
      phenocode: "Lab_LDL",
      category: null,
      cases: 450_000,
      controls: 0,
      peaks: null,
      lambdaHundred: null,
    });
    expect(mvpPhenos[2]).toMatchObject({
      phenocode: "Lab_HDL",
      cases: 410_000,
      controls: null,
      peaks: 85,
      lambdaHundred: null,
    });
    expect((await publicStrata(r13))[0]?.label).toBe("Finnish (FIN)");
    expect((await publicStrata(mvpUkbb))[0]?.label).toBe("FinnGen + MVP + UKBB meta-analysis");
  });

  it("parses Manhattan summaries without .json, maps af_alt/mlogp/most_severe/NA fallbacks, and handles >8 MiB payloads", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const extraLooFiller = "x".repeat(9 * 1024 * 1024);
    const largePayload = JSON.stringify({
      variant_bins: [
        {
          chrom: "1",
          pos: 1_500_000,
          neglog10_pvals: [4.25],
          neglog10_pval_extents: [[0.05, 3.85]],
        },
      ],
      unbinned_variants: [
        {
          chrom: "1",
          pos: 55_039_974,
          ref: "G",
          alt: "T",
          rsids: "rs11591147",
          nearest_genes: "NA",
          gene_most_severe: "PCSK9",
          most_severe: "missense_variant",
          pval: null,
          mlogp: 10,
          beta: "-0.42",
          sebeta: "0.04",
          af_alt: "0.015",
          af_alt_cases: 0.01,
          af_alt_controls: 0.016,
          maf: 0.015,
          peak: true,
          unused_loo_column: extraLooFiller,
        },
        {
          chrom: "10",
          pos: 112_998_590,
          ref: "C",
          alt: "T",
          rsids: "NA",
          nearest_genes: "TCF7L2",
          gene_most_severe: "OTHER",
          most_severe: "NA",
          mlogp: 350,
          beta: "NA",
          sebeta: 0,
          af_alt: "NA",
          peak: true,
        },
      ],
    });
    expect(Buffer.byteLength(largePayload, "utf8")).toBeGreaterThan(8 * 1024 * 1024);

    fetcher.mockResolvedValueOnce(
      new Response(largePayload, { headers: { "Content-Type": "application/json" } }),
    );

    const plot = await publicManhattan(mvpUkbb, "T2D");
    expect(String(fetcher.mock.calls[0][0])).toBe("https://mvp-ukbb.finngen.fi/api/manhattan/pheno/T2D");
    expect(timeoutSpy).toHaveBeenCalledWith(25_000);
    expect(plot.bins).toEqual([
      { chrom: "1", pos: 1_500_000, values: [4.25], extents: [[0.05, 3.85]] },
    ]);
    expect(plot.variants).toHaveLength(2);
    expect(plot.variants[0]).toMatchObject({
      chrom: "1",
      pos: 55_039_974,
      ref: "G",
      alt: "T",
      rsids: "rs11591147",
      genes: "PCSK9",
      consequence: "missense_variant",
      beta: -0.42,
      se: 0.04,
      af: 0.015,
      caseAf: 0.01,
      controlAf: 0.016,
      maf: 0.015,
      peak: true,
    });
    expect(plot.variants[0].pval).toBeCloseTo(1e-10, 15);
    expect(plot.variants[1]).toMatchObject({
      chrom: "10",
      pos: 112_998_590,
      rsids: null,
      genes: "TCF7L2",
      consequence: null,
      pval: 0,
      beta: null,
      se: null,
      af: null,
      peak: true,
    });
  });

  it("recovers finite p-values from mlogp when upstream pval underflowed to 0 while keeping (0, 0) and extreme mlogp >= 323 at 0", async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({
        variant_bins: [],
        unbinned_variants: [
          { chrom: "1", pos: 100, ref: "A", alt: "G", pval: 0, mlogp: 45, beta: 0.3, sebeta: 0.02, af_alt: 0.1 },
          { chrom: "1", pos: 200, ref: "A", alt: "G", pval: 0, mlogp: 0, beta: 0.3, sebeta: 0.02, af_alt: 0.1 },
          { chrom: "1", pos: 300, ref: "A", alt: "G", pval: 0, mlogp: 350, beta: 0.3, sebeta: 0.02, af_alt: 0.1 },
        ],
      }),
    );

    const plot = await publicManhattan(r13, "E4_DM2");
    expect(plot.variants[0].pval).toBeCloseTo(1e-45, 55);
    expect(plot.variants[0].mlogp).toBe(45);
    expect(plot.variants[1].pval).toBe(0);
    expect(plot.variants[2].pval).toBe(0);
    expect(plot.variants[2].mlogp).toBe(350);
  });

  it("parses QQ summaries from /api/qq/pheno/<phenocode> without .json suffix", async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({
        overall: {
          count: 21_306_340,
          gc_lambda: { "0.5": 1.11, "0.01": 1.24 },
          qq: { bins: [[0, 0], [5.0, 6.4]], max_exp_qval: 7.3 },
        },
      }),
    );

    const qq = await publicQqSummary(r13, "E4_DM2");
    expect(String(fetcher.mock.calls[0][0])).toBe("https://r13.finngen.fi/api/qq/pheno/E4_DM2");
    expect(qq).toMatchObject({
      count: 21_306_340,
      lambda: 1.11,
      gcLambda: { "0.5": 1.11, "0.01": 1.24 },
      overall: { maxExpQval: 7.3, points: [[0, 0], [5.0, 6.4]] },
    });
  });

  it("parses /api/variant/<id> for both R13 (phenocode) and MVP-UKBB (#pheno) and enforces variant identity", async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({
        variant: {
          chr: "1",
          pos: 55_039_974,
          ref: "G",
          alt: "T",
          annotation: {
            rsids: "rs11591147",
            annot: {
              most_severe: "missense_variant",
              gene_most_severe: "PCSK9",
              AF: "0.0148",
            },
          },
        },
        results: [
          {
            "#pheno": "T2D",
            phenostring: "Type 2 diabetes",
            category: "Endocrine",
            mlogp: 12,
            beta: "-0.18",
            sebeta: "0.025",
            af_alt: "0.0148",
            maf: 0.0148,
            n_case: 220_000,
            n_control: 1_200_000,
            n_sample: "NA",
          },
          {
            phenocode: "E4_HYPERCHOL",
            phenostring: "Hypercholesterolaemia",
            pval: 1e-80,
            beta: -0.45,
            sebeta: 0.02,
            n_case: 40_000,
            n_control: 450_000,
            n_sample: 490_000,
          },
        ],
      }),
    );

    const result = await publicVariant(mvpUkbb, "1-55039974-G-T");
    expect(String(fetcher.mock.calls[0][0])).toBe(
      "https://mvp-ukbb.finngen.fi/api/variant/1-55039974-G-T",
    );
    expect(result.identity).toMatchObject({
      chrom: "1",
      pos: 55_039_974,
      ref: "G",
      alt: "T",
      rsids: "rs11591147",
      genes: "PCSK9",
      consequence: "missense_variant",
      af: 0.0148,
    });
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      phenocode: "T2D",
      label: "Type 2 diabetes",
      beta: -0.18,
      se: 0.025,
      af: 0.0148,
      maf: 0.0148,
      cases: 220_000,
      controls: 1_200_000,
      samples: null,
    });
    expect(result.rows[0].pval).toBeCloseTo(1e-12, 16);
    expect(result.rows[1]).toMatchObject({
      phenocode: "E4_HYPERCHOL",
      pval: 1e-80,
      samples: 490_000,
    });

    // Empty or null variant -> PublicSourceError("not_found").
    fetcher.mockResolvedValueOnce(Response.json({ variant: {}, results: [] }));
    await expect(publicVariant(r13, "1-100-A-G")).rejects.toMatchObject({ reason: "not_found" });
    fetcher.mockResolvedValueOnce(Response.json(null));
    await expect(publicVariant(r13, "1-101-A-G")).rejects.toMatchObject({ reason: "not_found" });

    // Mismatched canonical identity -> InvalidPublicData.
    fetcher.mockResolvedValueOnce(
      Response.json({
        variant: { chr: "2", pos: 55_039_974, ref: "G", alt: "T" },
        results: [],
      }),
    );
    await expect(publicVariant(r13, "1-55039974-G-T")).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("queries regional lz-results with 'analysis in 3', parses string AF and NA values, and validates window bounds", async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({
        data: {
          chr: ["1", "1"],
          position: [55_039_974, 55_040_100],
          ref: ["G", "C"],
          alt: ["T", "A"],
          pvalue: [null, 2.5e-9],
          mlogp: [20, 8.6],
          beta: ["-0.41", 0.08],
          sebeta: ["0.03", 0.013],
          AF: ["0.006163", "NA"],
          maf: [0.006163, 0.22],
          rsid: ["rs11591147", "NA"],
          nearest_genes: ["PCSK9", "NA"],
          most_severe: ["missense_variant", "NA"],
        },
        lastpage: null,
      }),
    );

    const rows = await publicRegion(r13, "E4_HYPERCHOL", {
      chrom: "1",
      start: 55_000_000,
      end: 55_100_000,
    });
    const reqUrl = new URL(String(fetcher.mock.calls[0][0]));
    expect(reqUrl.pathname).toBe("/api/region/E4_HYPERCHOL/lz-results/");
    expect(reqUrl.searchParams.get("filter")).toBe(
      "analysis in 3 and chromosome in '1' and position ge 55000000 and position le 55100000",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      chrom: "1",
      pos: 55_039_974,
      af: 0.006163,
      maf: 0.006163,
      rsids: "rs11591147",
      genes: "PCSK9",
      consequence: "missense_variant",
      beta: -0.41,
      se: 0.03,
      mlogp: 20,
    });
    expect(rows[0].pval).toBeCloseTo(1e-20, 25);
    expect(rows[1]).toMatchObject({
      chrom: "1",
      pos: 55_040_100,
      pval: 2.5e-9,
      af: null,
      rsids: null,
      genes: null,
      consequence: null,
    });

    // Rejects out-of-window variants and paginated responses.
    fetcher.mockResolvedValueOnce(
      Response.json({
        data: { chr: ["1"], position: [10], ref: ["A"], alt: ["G"], pvalue: [1e-5] },
        lastpage: null,
      }),
    );
    await expect(
      publicRegion(r13, "E4_HYPERCHOL", { chrom: "1", start: 55_000_000, end: 55_050_000 }),
    ).rejects.toBeInstanceOf(InvalidPublicData);

    fetcher.mockResolvedValueOnce(Response.json({ data: { position: [] }, lastpage: "2" }));
    await expect(
      publicRegion(r13, "E4_HYPERCHOL", { chrom: "1", start: 55_000_000, end: 55_060_000 }),
    ).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("loads /api/gene_phenos/<symbol> once for both gene rows and geneAnnotation with 25s timeout", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    fetcher.mockResolvedValueOnce(
      Response.json({
        region: { chrom: "1", start: 55_039_448, end: 55_064_852 },
        phenotypes: [
          {
            assoc: {
              phenocode: "E4_HYPERCHOL",
              phenostring: "Pure hypercholesterolaemia",
              category: "Endocrine",
              mlogp: 45,
              beta: -0.41,
              sebeta: 0.029,
              af_alt: 0.015,
              maf: 0.015,
              n_case: 45_000,
              n_control: 400_000,
              chrom: "1",
              pos: 55_039_974,
              ref: "G",
              alt: "T",
              most_severe: "missense_variant",
            },
          },
        ],
      }),
    );

    await withPublicDataset(r13, ["gene", "PCSK9"], async () => {
      const source = geneLocusSource("PCSK9");
      expect(source.status).toBe("ready");
      if (source.status !== "ready") throw new Error("Expected ready FinnGen gene locus");
      expect(source.gene).toEqual({
        gene_name: "PCSK9",
        gene_id: null,
        chrom: "1",
        start_pos: 55_039_448,
        end_pos: 55_064_852,
      });
      expect(source.rows).toHaveLength(1);
      expect(source.rows[0]).toMatchObject({
        trait: "E4_HYPERCHOL",
        trait_label: "Pure hypercholesterolaemia",
        ancestry: PUBLIC_COHORT,
        best_variant_id: "1:55039974:G:T",
        beta: -0.41,
        se: 0.029,
        af: 0.015,
        consequence: "missense_variant",
      });
      expect(source.rows[0].best_pval).toBeCloseTo(1e-45, 50);
    });

    // Both publicGene and publicGeneAnnotation share a single upstream request.
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toBe("https://r13.finngen.fi/api/gene_phenos/PCSK9");
    expect(timeoutSpy).toHaveBeenCalledWith(25_000);

    // Cached annotation returns directly; missing gene returns null on geneAnnotation.
    expect(await publicGeneAnnotation(r13, "PCSK9")).toMatchObject({ chrom: "1", start_pos: 55_039_448 });
    expect(await publicGene(r13, "PCSK9")).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    fetcher.mockResolvedValueOnce(new Response("Not found", { status: 404 }));
    expect(await publicGeneAnnotation(r13, "NO_SUCH_GENE")).toBeNull();
  });

  it("maps FinnGen autocomplete (gene/pheno/variant), deduplicates, skips invalid segments, and handles direct variant + numeric queries", async () => {
    // Full variant ID resolves directly without upstream fetch.
    expect(await publicSearch(r13, "1:55039974-G-T")).toEqual([
      {
        type: "variant",
        value: "1:55039974:G:T",
        label: "1:55039974:G:T",
        href: "/datasets/finngen-r13/variant/1%3A55039974%3AG%3AT",
      },
    ]);
    expect(fetcher).not.toHaveBeenCalled();

    // Autocomplete response mapping + deduplication + invalid segment filtering.
    fetcher.mockResolvedValueOnce(
      Response.json([
        { display: "PCSK9", gene: "PCSK9" },
        { display: "PCSK9 duplicate", gene: "PCSK9" },
        { display: "Type 2 diabetes (E4_DM2)", pheno: "E4_DM2" },
        { display: "rs11591147 (1:55039974-G-T)", variant: "1:55039974-G-T" },
        { display: "rs7903146 10:112998590-C-T", variant: "10:112998590-C-T" },
        { display: "10:112998591-C-T rs7903147", variant: "10:112998591-C-T" },
        { display: "1:55039975-A-C", variant: "1:55039975-A-C" },
        { display: "Bad gene", gene: ".." },
        { display: "Bad pheno", pheno: "a/b" },
        { display: "Unparseable variant", variant: "not-a-variant" },
      ]),
    );
    expect(await publicSearch(r13, "PCSK9")).toEqual([
      {
        type: "gene",
        value: "PCSK9",
        label: "PCSK9",
        href: "/datasets/finngen-r13/gene/PCSK9",
      },
      {
        type: "trait",
        value: "E4_DM2",
        label: "Type 2 diabetes (E4_DM2)",
        href: "/datasets/finngen-r13/pheno/E4_DM2",
      },
      {
        type: "variant",
        value: "1:55039974:G:T",
        label: "rs11591147 · 1:55039974:G:T",
        href: "/datasets/finngen-r13/variant/1%3A55039974%3AG%3AT",
      },
      {
        type: "variant",
        value: "10:112998590:C:T",
        label: "rs7903146 · 10:112998590:C:T",
        href: "/datasets/finngen-r13/variant/10%3A112998590%3AC%3AT",
      },
      {
        type: "variant",
        value: "10:112998591:C:T",
        label: "rs7903147 · 10:112998591:C:T",
        href: "/datasets/finngen-r13/variant/10%3A112998591%3AC%3AT",
      },
      {
        type: "variant",
        value: "1:55039975:A:C",
        label: "1:55039975:A:C",
        href: "/datasets/finngen-r13/variant/1%3A55039975%3AA%3AC",
      },
    ]);
    expect(String(fetcher.mock.calls[0][0])).toBe("https://r13.finngen.fi/api/autocomplete?query=pcsk9");

    // Numeric prefix searches consult /api/phenos rather than scanning upstream variants.
    fetcher.mockResolvedValueOnce(
      Response.json([
        { phenocode: "250.2", phenostring: "Type 2 diabetes", num_cases: 1000, num_controls: 9000 },
        { phenocode: "E4_DM2", phenostring: "Type 2 diabetes", num_cases: 5000, num_controls: 90000 },
      ]),
    );
    expect(await publicSearch(r13, "250")).toEqual([
      {
        type: "trait",
        value: "250.2",
        label: "Type 2 diabetes (250.2)",
        href: "/datasets/finngen-r13/pheno/250.2",
      },
    ]);
    expect(String(fetcher.mock.calls[1][0])).toBe("https://r13.finngen.fi/api/phenos");
  });

  it("rejects topHits without fetching, skips topHits in dataset-context, and wires FinnGen algorithmVersion + upstream downloads + regional QQ", async () => {
    await expect(publicTopHits(r13)).rejects.toMatchObject({
      reason: "not_found",
      message: "This study does not supply a top-hits summary endpoint.",
    });
    await expect(publicTopHits(mvpUkbb)).rejects.toMatchObject({ reason: "not_found" });
    expect(fetcher).not.toHaveBeenCalled();

    // dataset-context skips publicTopHits completely when !capabilities.topHits.
    await withPublicDataset(r13, ["top-hits"], async () => {
      expect(publicDatasetContext()?.catalog.topHits).toEqual([]);
    });
    expect(fetcher).not.toHaveBeenCalled();

    // Full pheno context: speculative concurrent load + public-finngen-summary-v1 + download link.
    const requestedUrls: string[] = [];
    fetcher.mockImplementation(async (input: string) => {
      requestedUrls.push(input);
      const url = new URL(input);
      if (url.pathname === "/api/phenos") {
        return Response.json([
          {
            phenocode: "E4_DM2",
            phenostring: "Type 2 diabetes",
            category: "Endocrine",
            num_cases: 76_410,
            num_controls: 414_000,
            num_gw_significant: 1,
          },
        ]);
      }
      if (url.pathname === "/api/manhattan/pheno/E4_DM2") {
        return Response.json({
          variant_bins: [],
          unbinned_variants: [
            {
              chrom: "10",
              pos: 112_998_590,
              ref: "C",
              alt: "T",
              pval: 1e-120,
              peak: true,
              af_alt: 0.28,
            },
          ],
        });
      }
      if (url.pathname === "/api/qq/pheno/E4_DM2") {
        return Response.json({
          overall: { count: 20_000_000, gc_lambda: { "0.5": 1.12 } },
        });
      }
      if (url.pathname === "/api/region/E4_DM2/lz-results/") {
        return Response.json({
          data: {
            chr: ["10"],
            position: [112_998_590],
            ref: ["C"],
            alt: ["T"],
            pvalue: [1e-120],
          },
          lastpage: null,
        });
      }
      throw new Error(`Unexpected URL ${input}`);
    });

    await withPublicDataset(r13, ["pheno", "E4_DM2", PUBLIC_COHORT], async () => {
      const ctx = publicDatasetContext()!;
      expect(ctx.plot?.variants).toHaveLength(1);
      expect(ctx.qqStatus).toBe("ready");
      expect(getTraitSeries("E4_DM2")[0]).toMatchObject({
        lambdaGC: 1.12,
        numVariantsTested: 20_000_000,
        best: { variantId: "10:112998590:C:T", pval: 1e-120 },
      });
      const dto = await publicFilteredManhattan(ctx, "E4_DM2", PUBLIC_COHORT, "all:all", "all");
      expect(dto?.algorithmVersion).toBe("public-finngen-summary-v1");
      expect(upstreamStatisticsLink(r13, "E4_DM2", PUBLIC_COHORT)).toEqual({
        href: "https://r13.finngen.fi/pheno/E4_DM2",
        label: "Study download options",
      });
    });

    // Regional page loads λGC even though /api/phenos has no lead variant pval.
    clearPublicSourceCache();
    await withPublicDataset(r13, ["region", "E4_DM2", "10:112900000-113100000"], async () => {
      expect(getTraitSeries("E4_DM2")[0]).toMatchObject({
        lambdaGC: 1.12,
        numVariantsTested: 20_000_000,
      });
    });
  });

  it("works end-to-end through global-search server for FinnGen text and typed-variant queries", async () => {
    fetcher.mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/api/variant/1-55039974-G-T") {
        return Response.json({
          variant: {
            chr: "1",
            pos: 55_039_974,
            ref: "G",
            alt: "T",
            annotation: { rsids: "rs11591147" },
          },
          results: [{ "#pheno": "T2D", mlogp: 15 }, { "#pheno": "LDL", pval: 1e-40 }],
        });
      }
      if (url.pathname === "/api/autocomplete") {
        return Response.json([{ display: "PCSK9", gene: "PCSK9" }]);
      }
      throw new Error(`Unexpected URL ${input}`);
    });

    expect(await searchDataset(mvpUkbb, "1:55039974:G:T")).toMatchObject({
      status: "ready",
      rows: [
        {
          kind: "variant",
          label: "1:55039974:G:T",
          detail: "rs11591147 · 2 association results",
          href: "/datasets/finngen-mvp-ukbb/variant/1%3A55039974%3AG%3AT",
        },
      ],
    });
    expect(await searchDataset(r13, "PCSK9")).toMatchObject({
      status: "ready",
      rows: [
        {
          kind: "gene",
          label: "PCSK9",
          detail: null,
          href: "/datasets/finngen-r13/gene/PCSK9",
        },
      ],
    });
  });

  it("derives lead variant and effect on FinnGen phenotype views when /api/phenos omits lead variants", async () => {
    fetcher.mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/api/phenos") {
        return Response.json([
          {
            phenocode: "T2D",
            phenostring: "Type 2 diabetes, definitions combined",
            category: "Diabetes endpoints",
            num_cases: 89_727,
            num_controls: 396_292,
            num_gw_significant: 400,
          },
        ]);
      }
      if (url.pathname === "/api/manhattan/pheno/T2D") {
        return Response.json({
          unbinned_variants: [
            {
              chrom: "10",
              pos: 112_998_590,
              ref: "C",
              alt: "T",
              rsids: "rs7903146",
              nearest_genes: "TCF7L2",
              pval: 1.43e-284,
              mlogp: 283.84,
              beta: 0.2494,
              sebeta: 0.0069,
              af_alt: 0.199,
              peak: true,
            },
          ],
          variant_bins: [{ chrom: "1", pos: 1_500_000, neglog10_pvals: [], neglog10_pval_extents: [[0, 3]] }],
        });
      }
      if (url.pathname === "/api/qq/pheno/T2D") {
        return Response.json({ overall: { count: 21_326_899, gc_lambda: { "0.5": 1.3886 } } });
      }
      throw new Error(`Unexpected URL ${input}`);
    });

    await withPublicDataset(r13, ["pheno", "T2D", PUBLIC_COHORT], async () => {
      const [series] = getTraitSeries("T2D");
      expect(series.best).toMatchObject({
        variantId: "10:112998590:C:T",
        pval: 1.43e-284,
        rsids: ["rs7903146"],
        nearestGenes: ["TCF7L2"],
      });
      expect(series.bestEffect).toEqual({ beta: 0.2494, se: 0.0069, af: 0.199 });
      expect(series.numPeaks).toBe(400);
      expect(series.secondaryNumPeaks).toBe(1);
      expect(series.numVariantsTested).toBe(21_326_899);
      expect(series.lambdaGC).toBe(1.3886);
    });
  });

  it("folds live FinnGen R13 regional maf > 0.5 values into minor allele frequency [0, 0.5] instead of rejecting the region", async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({
        data: {
          chr: ["10", "10"],
          position: [112_761_860, 112_998_590],
          ref: ["C", "C"],
          alt: ["T", "T"],
          pvalue: [0.05, 1e-200],
          mlogp: [1.3, 200],
          beta: [0.01, 0.25],
          sebeta: [0.005, 0.008],
          AF: [0.700077, 0.20],
          maf: [0.700077, 0.20],
          maf_cases: [0.71, 0.24],
          maf_controls: [0.70, 0.19],
          rsid: ["rs10631289", "rs7903146"],
        },
        lastpage: null,
      }),
    );

    const rows = await publicRegion(r13, "T2D", { chrom: "10", start: 112_748_590, end: 113_248_590 });
    expect(rows).toHaveLength(2);
    expect(rows[0].maf).toBeCloseTo(1 - 0.700077, 6);
    expect(rows[0].af).toBeCloseTo(0.700077, 6);
    expect(rows[1].maf).toBeCloseTo(0.2, 6);
    expect(rows[1].mlogp).toBe(200);
  });
});
