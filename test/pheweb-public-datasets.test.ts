import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getDataset, scopeDatasetHref } from "@/lib/datasets";
import { chromosomeLengths } from "@/lib/genomics/genome-build";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { association, PUBLIC_COHORT } from "@/lib/pheweb/public-model";
import {
  publicDatasetContext,
  withPublicDataset,
} from "@/lib/pheweb/dataset-context";
import { getTraitSeries } from "@/lib/pheweb/queries";
import { seriesRegion } from "@/lib/pheweb/tabix";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import { geneLocusSource } from "@/lib/pheweb/gene-locus";
import { loadFilteredManhattanWorkspace } from "@/features/visualizations-next/phenotype/server";
import { locusFromHit, locusFromPoint } from "@/features/phenotype-page/locus";
import { loadVariantPage } from "@/features/variant-page/server";
import {
  loadRegionContext,
  loadRegionLd,
} from "@/features/regional-page/server";
import * as source from "@/lib/pheweb/public-source";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { GET } from "@/app/api/datasets/[dataset]/[...resource]/route";

vi.mock("@/lib/pheweb/public-source", async (original) => ({
  ...(await original<typeof import("@/lib/pheweb/public-source")>()),
  publicPhenotypes: vi.fn(),
  publicTopHits: vi.fn(),
  publicManhattan: vi.fn(),
  publicQqSummary: vi.fn(),
  publicVariant: vi.fn(),
  publicRegion: vi.fn(),
  publicGene: vi.fn(),
  publicSearch: vi.fn(),
}));

const topmed = getDataset("ukb-topmed")!;
const hrc = getDataset("ukb-saige")!;
const identity = { chrom: "1", pos: 100, ref: "A", alt: "G" };
const raw = {
  ...identity,
  phenocode: "trait-one",
  pval: 1e-10,
  num_peaks: 1,
  peak: true,
  nearest_genes: "HBB",
};

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.stubEnv("REGION_ANNOTATIONS_ENABLED", "false");
  vi.mocked(source.publicPhenotypes).mockImplementation(async (dataset) => [
    association({ ...raw, phenostring: dataset.id }, true),
    association(
      {
        phenocode: "trait-two",
        phenostring: "No supplied result",
        num_peaks: 0,
      },
      true,
    ),
  ]);
  vi.mocked(source.publicTopHits).mockResolvedValue([association(raw, true)]);
  vi.mocked(source.publicManhattan).mockResolvedValue({
    variants: [
      association(raw),
      association({ ...identity, pos: 200, pval: 0.02 }),
    ],
    bins: [
      { chrom: "1", pos: 1500000, values: [3.5], extents: [[0.05, 3.25]] },
    ],
  });
  vi.mocked(source.publicQqSummary).mockResolvedValue({
    count: 10000,
    lambda: 1.2,
  });
  vi.mocked(source.publicVariant).mockResolvedValue({
    identity: association({ ...identity, nearest_genes: "HBB", rsids: "rs1" }),
    rows: [
      association(
        { phenocode: "trait-one", pval: 0, maf: 0.2, num_samples: 4321 },
        true,
      ),
    ],
  });
  vi.mocked(source.publicRegion).mockResolvedValue([
    association({ ...raw, maf: 0.2 }),
  ]);
  vi.mocked(source.publicGene).mockResolvedValue([
    association({ phenocode: "trait-one", pval: 1e-10 }, true),
  ]);
  vi.mocked(source.publicSearch).mockResolvedValue([
    { type: "gene", value: "HBB", label: "HBB", href: `/datasets/${hrc.id}/gene/HBB` },
  ]);
});

describe("public sources through the existing data interfaces", () => {
  it.each([[], ["phenotypes"], ["variant", "1:100:A:G"], ["region", "trait-one", "1:1-1000"]])(
    "loads a healthy catalog for %j without depending on top hits",
    async (...view) => {
      vi.mocked(source.publicTopHits).mockRejectedValue(
        new PublicSourceError("unavailable", "Top hits unavailable"),
      );
      await withPublicDataset(hrc, view, async () => {
        expect(getTraitSeries("trait-one")).toHaveLength(1);
      });
      expect(source.publicTopHits).not.toHaveBeenCalled();
      expect(source.publicManhattan).not.toHaveBeenCalled();
      expect(source.publicGene).not.toHaveBeenCalled();
    },
  );

  it("keeps dataset information available without association sources", async () => {
    vi.mocked(source.publicPhenotypes).mockRejectedValue(new Error("Catalog down"));
    vi.mocked(source.publicTopHits).mockRejectedValue(new Error("Top hits down"));
    await withPublicDataset(hrc, ["about"], async () => {
      expect((publicDatasetContext()?.dataset ?? getLocalDataset())).toMatchObject({ id: hrc.id, description: hrc.description });
    });
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
    expect(source.publicTopHits).not.toHaveBeenCalled();
    expect(source.publicManhattan).not.toHaveBeenCalled();
    expect(source.publicGene).not.toHaveBeenCalled();
    expect(source.publicQqSummary).not.toHaveBeenCalled();
  });

  it("loads top hits even when the unrelated phenotype catalog is unavailable", async () => {
    vi.mocked(source.publicPhenotypes).mockRejectedValue(
      new PublicSourceError("unavailable", "Catalog unavailable"),
    );
    await withPublicDataset(hrc, ["top-hits"], async () => {
      expect(publicDatasetContext()?.catalog.topHits).toHaveLength(1);
    });
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
    expect(source.publicTopHits).toHaveBeenCalledOnce();
  });

  it("uses a phenotype's own reported peaks and keeps optional QQ failure local", async () => {
    vi.mocked(source.publicTopHits).mockRejectedValue(
      new PublicSourceError("unavailable", "Top hits unavailable"),
    );
    vi.mocked(source.publicQqSummary).mockRejectedValue(
      new PublicSourceError("unavailable", "QQ unavailable"),
    );
    await withPublicDataset(hrc, ["pheno", "trait-one"], async () => {
      expect(publicDatasetContext()?.catalog.topHits).toMatchObject([
        { phenocode: "trait-one", variantId: "1:100:A:G", pval: 1e-10 },
      ]);
      expect(getTraitSeries("trait-one")[0]).toMatchObject({
        lambdaGC: null,
        numVariantsTested: null,
      });
    });
    expect(source.publicTopHits).not.toHaveBeenCalled();
  });

  it("loads a gene summary without unrelated catalog or top-hit sources", async () => {
    vi.mocked(source.publicPhenotypes).mockRejectedValue(new Error("Catalog down"));
    vi.mocked(source.publicTopHits).mockRejectedValue(new Error("Top hits down"));
    await withPublicDataset(hrc, ["gene", "HBB"], async () => {
      expect(await geneLocusSource("HBB")).toMatchObject({ status: "ready", exactCount: 1 });
    });
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
    expect(source.publicTopHits).not.toHaveBeenCalled();
  });

  it("returns a typed missing-variant result through the page loader", async () => {
    vi.mocked(source.publicVariant).mockRejectedValue(
      new PublicSourceError("not_found", "Variant not found"),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await withPublicDataset(hrc, ["variant", "1:100:A:G"], () => loadVariantPage(publicDatasetContext()!.dataset, identity)))
      .toEqual({ status: "not_found" });
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps transport failures distinct from missing variants", async () => {
    vi.mocked(source.publicVariant).mockRejectedValue(
      new PublicSourceError("unavailable", "Source unavailable"),
    );
    const error = await withPublicDataset(hrc, ["variant", "1:100:A:G"], () =>
      loadVariantPage(publicDatasetContext()!.dataset, identity),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicSourceError);
    expect((error as PublicSourceError).reason).toBe("unavailable");
  });

  it("isolates overlapping requests, including their catalogs and genome builds", async () => {
    let releaseFirst!: () => void;
    let firstEntered!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      firstEntered = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = withPublicDataset(topmed, [], async () => {
      firstEntered();
      await barrier;
      expect((publicDatasetContext()?.dataset ?? getLocalDataset()).id).toBe(topmed.id);
      expect(getTraitSeries("trait-one")[0].traitLabel).toBe(topmed.id);
      expect(chromosomeLengths((publicDatasetContext()?.dataset ?? getLocalDataset()).genomeBuild!)["1"]).toBe(248956422);
    });
    await firstStarted;
    try {
      await withPublicDataset(hrc, [], async () => {
        await Promise.resolve();
        expect((publicDatasetContext()?.dataset ?? getLocalDataset()).id).toBe(hrc.id);
        expect(getTraitSeries("trait-one")[0].traitLabel).toBe(hrc.id);
        expect(chromosomeLengths((publicDatasetContext()?.dataset ?? getLocalDataset()).genomeBuild!)["1"]).toBe(249250621);
      });
    } finally {
      releaseFirst();
    }
    await first;
    expect(publicDatasetContext()).toBeUndefined();
    expect((publicDatasetContext()?.dataset ?? getLocalDataset()).source).toBe("local");
  });

  it("feeds the original Manhattan workspace without inventing tested or density counts", async () => {
    const result = await withPublicDataset(hrc, ["pheno", "trait-one"], () =>
      loadFilteredManhattanWorkspace({
        dataset: hrc,
        trait: "trait-one",
        ancestry: PUBLIC_COHORT,
        preset: "all:all",
        focus: null,
      }),
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected shared workspace");
    expect(result.metadata.provenance).toMatchObject({
      genomeBuild: { value: "GRCh37" },
      cohort: hrc.name,
    });
    expect(result.metadata.counts).toMatchObject({
      tested: null,
      eligible: null,
      aggregated: null,
    });
    expect(result.data.model.summaryBins?.[0]).not.toHaveProperty("count");
    expect(result.data.model.bands[0].length).toBe(249250621);
    expect(result.data.model.points).toHaveLength(2);
    expect(result.data.filter.publicSummary).toBe(true);
  });

  it("adapts variant identity without a p-value and preserves missing phenotype results", async () => {
    const result = await withPublicDataset(topmed, [], () =>
      variantPhewasSource("1", 100, "A", "G"),
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected shared PheWAS");
    expect(result.variant).toMatchObject({
      variant_id: "1:100:A:G",
      gene_name: "HBB",
      rsids: ["rs1"],
    });
    expect(result.rows[0].stats[PUBLIC_COHORT]).toMatchObject({
      pval: 0,
      af: null,
      maf: 0.2,
      num_samples: 4321,
    });
    expect(result.rows[1].stats[PUBLIC_COHORT]).toMatchObject({
      pval: null,
      beta: null,
      se: null,
    });
    expect(result.rows[1].num_ancestries_tested).toBe(0);
  });

  it("uses public region and gene results with the operator annotation switch off", async () => {
    await withPublicDataset(hrc, ["region", "trait-one", "1:1-1000"], async () => {
      const rows = await seriesRegion("trait-one", PUBLIC_COHORT, "1", 1, 1000);
      expect(rows?.[0]).toMatchObject({
        variantId: "1:100:A:G",
        maf: 0.2,
        af: null,
      });
      const window = { chrom: "1", start: 1, end: 1000 };
      const annotations = await loadRegionContext(publicDatasetContext()!.dataset, window);
      expect(annotations.genes).toEqual({
        status: "unavailable",
        reason: "disabled",
      });
      const ld = await loadRegionLd({ dataset: publicDatasetContext()!.dataset,
        trait: "trait-one",
        ancestry: PUBLIC_COHORT,
        window,
        ref: "1:100:A:G",
        pop: "ALL",
      });
      expect(ld).toMatchObject({
        status: "ok",
        response: { status: "unavailable", reason: "disabled" },
      });
    });
    await withPublicDataset(hrc, ["gene", "HBB"], async () => {
      expect(await geneLocusSource("HBB")).toMatchObject({
        status: "ready",
        gene: null,
        exactCount: 1,
        rows: [{ best_variant_id: null }],
      });
    });
  });

  it.each([
    ["search/autocomplete", "q=HBB", { suggestions: [{ type: "gene", value: "HBB" }] }],
    ["region/context", "region=1:1-1000", { genes: { status: "unavailable", reason: "disabled" } }],
    ["region/ld", "trait=trait-one&ancestry=study-cohort&region=1:1-1000&ref=1:100:A:G", { status: "unavailable", reason: "disabled" }],
  ])("keeps %s available during unrelated source outages", async (resource, query, expected) => {
    vi.mocked(source.publicPhenotypes).mockRejectedValue(new Error("Catalog down"));
    vi.mocked(source.publicTopHits).mockRejectedValue(new Error("Top hits down"));
    const response = await GET(
      new NextRequest(`http://localhost/api/datasets/${hrc.id}/${resource}?${query}`),
      { params: Promise.resolve({ dataset: hrc.id, resource: resource.split("/") }) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(expected);
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
    expect(source.publicTopHits).not.toHaveBeenCalled();
  });

  it("opens public sources and validates registered export requests", async () => {
    const request = new NextRequest(
      "http://localhost/api/datasets/ukb-saige/region/association?trait=trait-one&ancestry=study-cohort&region=1:1-1000",
    );
    const params = Promise.resolve({
      dataset: hrc.id,
      resource: ["region", "association"],
    });
    const invalidExport = await GET(request, {
      params: Promise.resolve({
        dataset: hrc.id,
        resource: ["visualizations", "region", "export"],
      }),
    });
    expect(invalidExport.status).toBe(400);
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
    const response = await GET(request, { params });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ trait: "trait-one", ancestry: PUBLIC_COHORT });
    expect(data.rows[0].slice(0, 4)).toEqual([100, "A", "G", 1e-10]);
    expect(response.headers.get("Cache-Control")).toContain("private");
  });

  it.each(["missing", "ukb-saige-extra", "local", "ukb-saige%2Fpheno", "%"])("rejects unknown or invalid dataset %s without reading a source", async (dataset) => {
    const response = await GET(new NextRequest("http://localhost/api/datasets/unknown/region/association"), {
      params: Promise.resolve({ dataset, resource: ["region", "association"] }),
    });
    expect(response.status).toBe(404);
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
  });

  it("keeps scoped navigation and global routes distinct", () => {
    expect(
      scopeDatasetHref(hrc, "/variant/1%3A100%3AA%3AG?focus=trait-one"),
    ).toBe("/datasets/ukb-saige/variant/1%3A100%3AA%3AG?focus=trait-one");
    expect(
      scopeDatasetHref(hrc, "/api/region/association?region=1:1-1000"),
    ).toBe("/api/datasets/ukb-saige/region/association?region=1:1-1000");
    // The all-datasets search belongs to no study, so a study must not claim it; `/search/x` is an ordinary path.
    expect(scopeDatasetHref(hrc, "/search")).toBe("/search");
    expect(scopeDatasetHref(hrc, "/search?q=TCF7L2")).toBe("/search?q=TCF7L2");
    expect(scopeDatasetHref(hrc, "/search/TCF7L2")).toBe("/datasets/ukb-saige/search/TCF7L2");
    expect(scopeDatasetHref(hrc, "/datasets/ukb-topmed")).toBe(
      "/datasets/ukb-topmed",
    );
  });

  it("does not request Manhattan or QQ plots for unknown PheWeb 1 traits", async () => {
    await withPublicDataset(hrc, ["pheno", "does-not-exist"], async () => {
      expect(publicDatasetContext()?.plot).toBeNull();
    });
    expect(source.publicManhattan).not.toHaveBeenCalled();
    expect(source.publicQqSummary).not.toHaveBeenCalled();
  });

  it("does not reuse another trait's cached plot and classifies variant classes consistently", async () => {
    vi.mocked(source.publicPhenotypes).mockResolvedValueOnce([
      association({ ...raw, phenocode: "trait-one" }, true),
      association({ ...raw, phenocode: "trait-two" }, true),
    ]);
    vi.mocked(source.publicManhattan)
      .mockResolvedValueOnce({
        variants: [
          association({ ...identity, pval: 1e-10, peak: true }),
          association({ chrom: "1", pos: 200, ref: "-", alt: "A", pval: 0.05 }),
          association({ chrom: "1", pos: 300, ref: "A", alt: "AT", pval: 0.02 }),
        ],
        bins: [],
      })
      .mockResolvedValueOnce({
        variants: [association({ chrom: "2", pos: 500, ref: "C", alt: "T", pval: 1e-9, peak: true })],
        bins: [],
      });

    await withPublicDataset(hrc, ["pheno", "trait-one"], async () => {
      expect(publicDatasetContext()?.plotTrait).toBe("trait-one");
      const first = await loadFilteredManhattanWorkspace({
        dataset: hrc, trait: "trait-one", ancestry: PUBLIC_COHORT, preset: "all:all", focus: null,
      });
      expect(first.status).toBe("ready");
      if (first.status !== "ready") throw new Error("expected ready");
      expect(first.data.filter.counts).toMatchObject({ snvVariants: 1, indelVariants: 1, otherVariants: 1 });

      const second = await loadFilteredManhattanWorkspace({
        dataset: hrc, trait: "trait-two", ancestry: PUBLIC_COHORT, preset: "all:all", focus: null,
      });
      expect(second.status).toBe("ready");
      if (second.status !== "ready") throw new Error("expected ready");
      expect(second.data.model.points[0].variantId).toBe("2:500:C:T");
    });
    expect(source.publicManhattan).toHaveBeenCalledTimes(2);
  });

  it("populates best_variant_id when gene rows include coordinates and returns empty when none exist", async () => {
    vi.mocked(source.publicGene).mockResolvedValueOnce([
      association({ ...identity, phenocode: "trait-one", pval: 1e-10 }, true),
    ]);
    await withPublicDataset(hrc, ["gene", "HBB"], async () => {
      expect(geneLocusSource("HBB")).toMatchObject({
        status: "ready",
        rows: [{ trait: "trait-one", best_variant_id: "1:100:A:G" }],
      });
    });

    vi.mocked(source.publicGene).mockResolvedValueOnce([]);
    await withPublicDataset(hrc, ["gene", "EMPTYGENE"], async () => {
      expect(geneLocusSource("EMPTYGENE")).toEqual({ status: "empty", gene: null });
    });
  });

  it("carries consequence, case/control AF, and normalized null SE from UKB TOPMed peaks into loci", async () => {
    vi.mocked(source.publicPhenotypes).mockResolvedValueOnce([
      association({ ...raw, phenocode: "557.1", phenostring: "Celiac disease", pval: 0, sebeta: 0 }, true),
    ]);
    vi.mocked(source.publicManhattan).mockResolvedValueOnce({
      variants: [
        association({
          chrom: "6",
          pos: 31321100,
          ref: "T",
          alt: "C",
          pval: 0,
          beta: 2.1,
          sebeta: 0,
          af: 0.141,
          case_af: 0.42,
          control_af: 0.14,
          consequence: "intergenic_variant",
          nearest_genes: "HLA-B",
          peak: true,
        }),
      ],
      bins: [],
    });

    await withPublicDataset(topmed, ["pheno", "557.1"], async () => {
      const topHit = publicDatasetContext()!.catalog.topHits[0];
      expect(topHit).toMatchObject({
        variantId: "6:31321100:T:C",
        pval: 0,
        se: null,
        af: 0.141,
        caseAf: 0.42,
        controlAf: 0.14,
        consequence: "intergenic_variant",
      });
      expect(locusFromHit(topHit)).toMatchObject({
        id: "6:31321100:T:C",
        atFloor: true,
        se: null,
        caseAf: 0.42,
        controlAf: 0.14,
        consequence: "intergenic_variant",
      });

      const workspace = await loadFilteredManhattanWorkspace({
        dataset: topmed,
        trait: "557.1",
        ancestry: PUBLIC_COHORT,
        preset: "all:all",
        focus: null,
      });
      expect(workspace.status).toBe("ready");
      if (workspace.status !== "ready") throw new Error("Expected Manhattan workspace");
      expect(locusFromPoint(workspace.data.model.points[0])).toMatchObject({
        id: "6:31321100:T:C",
        se: null,
        caseAf: 0.42,
        controlAf: 0.14,
        consequence: "intergenic_variant",
      });
    });
  });

  it("nulls significantInPeak when isPeak is forced false and sets candidateCountSupplied only when the series plot is loaded", async () => {
    vi.mocked(source.publicManhattan).mockResolvedValueOnce({
      variants: [
        association({ ...raw, pval: 1e-10, peak: true, num_significant_in_peak: 7 }),
        association({ ...identity, pos: 300, pval: 1e-4, peak: true, num_significant_in_peak: 9 }),
      ],
      bins: [],
    });

    // Without loading the phenotype's plot (e.g. /phenotypes), candidateCountSupplied must be false.
    await withPublicDataset(hrc, ["phenotypes"], async () => {
      expect(getTraitSeries("trait-one")[0].candidateCountSupplied).toBe(false);
    });

    // When loading /pheno/trait-one, candidateCountSupplied is true for the loaded series only.
    await withPublicDataset(hrc, ["pheno", "trait-one"], async () => {
      expect(getTraitSeries("trait-one")[0].candidateCountSupplied).toBe(true);
      expect(getTraitSeries("trait-two")[0].candidateCountSupplied).toBe(false);
      const workspace = await loadFilteredManhattanWorkspace({
        dataset: hrc,
        trait: "trait-one",
        ancestry: PUBLIC_COHORT,
        preset: "all:all",
        focus: null,
      });
      expect(workspace.status).toBe("ready");
      if (workspace.status !== "ready") throw new Error("Expected ready workspace");
      const peak = workspace.data.model.points.find((p) => p.pos === 100)!;
      const demoted = workspace.data.model.points.find((p) => p.pos === 300)!;
      expect(peak.isPeak).toBe(true);
      expect(peak.significantInPeak).toBe(7);
      expect(demoted.isPeak).toBe(false);
      expect(demoted.significantInPeak).toBeNull();
    });
  });
});
