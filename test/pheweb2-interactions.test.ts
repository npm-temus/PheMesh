import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { interactionAnalyses, interactionManhattanPlot, parseAssociations } from "@/lib/pheweb/pheweb2-source";
import { loadInteractionPage } from "@/features/interaction-page/server";
import { GET } from "@/app/api/datasets/[dataset]/interactions/[trait]/export/route";
import { clearPublicSourceCache } from "@/lib/pheweb/public-http";

const dataset = getDataset("clsa")!;
const trait = "SMK_WHLCG_COM";
const rawDefinition = (ancestry = "all") => ({
  phenocode: trait, phenostring: "Ever smoked a whole cigarette", category: "Lifestyle and health behaviours",
  interaction: "sex", stratification: { ancestry, sex: "combined" }, num_samples: 26488,
  chrom: "16", pos: 85673683, ref: "C", alt: "G", pval: 2.4e-11,
});
const rawPoint = (overrides: Record<string, unknown> = {}) => ({
  chrom: "16", pos: 85673683, ref: "C", alt: "G", rsids: "rs76785102", nearest_genes: "GSE1",
  test: "ADD-INT_SNPxsex", pval: 2.4e-11, beta: -2, sebeta: 0.32, af: 0.0053, n_samples: 26488,
  peak: true, ...overrides,
});
let source: { unbinned_variants: Record<string, unknown>[]; variant_bins: unknown[] };
const fetcher = vi.fn();

beforeEach(() => {
  clearPublicSourceCache();
  source = { unbinned_variants: [rawPoint(), rawPoint({ chrom: "3", pos: 152481434, test: "ADD-INT_SNPxsex", pval: 0, beta: null, sebeta: null, n_samples: null })],
    variant_bins: [{ chrom: "1", pos: 1500000, qvals: [3.925], qval_extents: [[0.025, 3.225]] }] };
  fetcher.mockReset().mockImplementation(async (input: string) => {
    const url = new URL(input);
    expect(url.origin).toBe(dataset.url);
    const resource = decodeURIComponent(url.pathname.slice("/api/v1/phenotypes/".length));
    if (resource === "interaction_list" || resource === `${trait}/interaction_list`) return Response.json([rawDefinition(), rawDefinition("european")]);
    if (resource === `${trait}/.interaction-sex.all.combined/manhattan` || resource === `${trait}/.interaction-sex.european.combined/manhattan`) return Response.json(source);
    throw new Error(`Unexpected source route ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetcher);
  vi.stubEnv("EXPORTS_ENABLED", "true");
});
afterEach(() => { clearPublicSourceCache(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("verified interaction source contract", () => {
  it("discovers explicit term/group identities independently of additive phenotypes", async () => {
    const analyses = await interactionAnalyses(dataset, trait);
    expect(analyses.map(({ effectKind, interaction, stratum, groupLabel }) => ({ effectKind, interaction, stratum, groupLabel }))).toEqual([
      { effectKind: "interaction", interaction: "sex", stratum: "all-combined", groupLabel: "All ancestries · All sexes" },
      { effectKind: "interaction", interaction: "sex", stratum: "european-combined", groupLabel: "European ancestry · All sexes" },
    ]);
    expect(fetcher.mock.calls[0][0]).toBe(`${dataset.url}/api/v1/phenotypes/${trait}/interaction_list`);
  });

  it("uses the interaction suffix, preserves p=0/N and leaves missing coefficients missing", async () => {
    const [definition] = await interactionAnalyses(dataset, trait);
    const result = await interactionManhattanPlot(dataset, definition);
    expect(result).toMatchObject({ effectKind: "interaction", sourceTest: "ADD-INT_SNPxsex", plot: { variants: [
      { beta: -2, se: 0.32, samples: 26488, sourceTest: "ADD-INT_SNPxsex" },
      { pval: 0, beta: null, se: null, samples: null },
    ] } });
    expect(fetcher.mock.calls[1][0]).toContain("/.interaction-sex.all.combined/manhattan");
    expect(fetcher.mock.calls[1][1]).toMatchObject({ credentials: "omit", redirect: "error" });
    expect(result.plot.bins[0]).not.toHaveProperty("count");
  });

  it("rejects distinct source groups that collapse to the same interaction URL slug", async () => {
    fetcher.mockResolvedValueOnce(Response.json([rawDefinition("east_asian"), rawDefinition("east-asian")]));
    await expect(interactionAnalyses(dataset, trait)).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("accepts the exact configurable test name from an interaction-bound resource without prefix guessing", async () => {
    source.unbinned_variants = [rawPoint({ test: "CUSTOM_GxCovariate" })];
    const [definition] = await interactionAnalyses(dataset, trait);
    expect((await interactionManhattanPlot(dataset, definition)).sourceTest).toBe("CUSTOM_GxCovariate");
  });

  it.each(["ADD", "ADD-CONDTL"])("never accepts main-effect test %s as an interaction coefficient", async (test) => {
    source.unbinned_variants = [rawPoint({ test })];
    const [definition] = await interactionAnalyses(dataset, trait);
    await expect(interactionManhattanPlot(dataset, definition)).rejects.toBeInstanceOf(InvalidPublicData);
    expect(parseAssociations([{ ...rawDefinition(), test }])).toHaveLength(1);
  });

  it("omits p=-1 records instead of turning missing evidence into significant points", async () => {
    source.unbinned_variants.push(rawPoint({ pos: 85673684, pval: -1, beta: -100 }));
    const [definition] = await interactionAnalyses(dataset, trait);
    expect((await interactionManhattanPlot(dataset, definition)).plot.variants).toHaveLength(2);
  });

  it("rejects mixed source tests, since source bins do not identify their model", async () => {
    source.unbinned_variants[1].test = "OTHER_INTERACTION";
    const [definition] = await interactionAnalyses(dataset, trait);
    await expect(interactionManhattanPlot(dataset, definition)).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("rejects a source model that contradicts the discovery metadata's declared test", async () => {
    fetcher.mockResolvedValueOnce(Response.json([{ ...rawDefinition(), test: "DECLARED_INTERACTION_MODEL" }]));
    const [definition] = await interactionAnalyses(dataset, trait);
    expect(definition.sourceTest).toBe("DECLARED_INTERACTION_MODEL");
    await expect(interactionManhattanPlot(dataset, definition)).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("revalidates current model metadata when reusing an otherwise valid cached plot", async () => {
    const [definition] = await interactionAnalyses(dataset, trait);
    await interactionManhattanPlot(dataset, definition);
    await expect(interactionManhattanPlot(dataset, { ...definition, sourceTest: "CHANGED_DECLARED_TEST" })).rejects.toBeInstanceOf(InvalidPublicData);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects contradictory interaction identities and unsafe trait routes", async () => {
    source.unbinned_variants[0].interaction = "age";
    const [definition] = await interactionAnalyses(dataset, trait);
    await expect(interactionManhattanPlot(dataset, definition)).rejects.toBeInstanceOf(InvalidPublicData);
    fetcher.mockClear();
    await expect(interactionAnalyses(dataset, "../private")).rejects.toMatchObject({ reason: "not_found" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("bounds the total number of marks in a valid but excessive source summary", async () => {
    source.variant_bins = [{ chrom: "1", pos: 1500000, qvals: Array(50_001).fill(3), qval_extents: [] }];
    const [definition] = await interactionAnalyses(dataset, trait);
    await expect(interactionManhattanPlot(dataset, definition)).rejects.toBeInstanceOf(InvalidPublicData);
  });
});

describe("interaction page and export capabilities", () => {
  it("loads only declared interaction resources with explicit result snapshots", async () => {
    const result = await loadInteractionPage(dataset, trait, {});
    expect(result).toMatchObject({ status: "ready", data: { interaction: "sex", sourceTest: "ADD-INT_SNPxsex", group: "all-combined", samples: 26488, releaseKind: "live_fingerprint" } });
    if (result.status !== "ready") throw new Error("Expected interaction view");
    expect(result.data.sources).toHaveLength(2);
    expect(result.data.snapshotId).toMatch(/^snapshot-v1-[a-f0-9]{64}$/);
    expect(fetcher.mock.calls).toHaveLength(2);
    expect(fetcher.mock.calls.every(([url]) => !String(url).includes("/variant/") && !String(url).includes("/region/") && !String(url).includes("/qq"))).toBe(true);
  });

  it("does not substitute another group or term when a requested analysis is unavailable", async () => {
    expect(await loadInteractionPage(dataset, trait, { group: "all-female", term: "sex" })).toMatchObject({ status: "invalid_selection" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("shows a declared but unavailable interaction summary without using an additive fallback", async () => {
    fetcher.mockResolvedValueOnce(Response.json([rawDefinition()])).mockResolvedValueOnce(Response.json({}, { status: 404 }));
    expect(await loadInteractionPage(dataset, trait, {})).toMatchObject({ status: "not_supplied", message: expect.stringContaining("declares this interaction") });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not open an unverified study API", async () => {
    expect(await loadInteractionPage(getDataset("ukb-saige")!, trait, {})).toMatchObject({ status: "unsupported" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("exports the supplied interaction rows/ranges with explicit model and incomplete-GWAS coverage", async () => {
    const view = await loadInteractionPage(dataset, trait, {});
    if (view.status !== "ready") throw new Error("Expected interaction view");
    const query = new URLSearchParams({ term: "sex", group: "all-combined", snapshot: view.data.snapshotId });
    const result = await GET(new NextRequest(`https://example.test/api/datasets/clsa/interactions/${trait}/export?${query}`), { params: Promise.resolve({ dataset: "clsa", trait }) });
    expect(result.status).toBe(200);
    const data = await result.json();
    expect(data.analysis).toMatchObject({ effectKind: "interaction", sourceTest: "ADD-INT_SNPxsex", interaction: "sex", group: "all.combined", samples: 26488 });
    expect(data.coverage).toMatchObject({ individuallyReportedRows: 2, suppliedPositionBins: 1, testedVariants: null, completeGwas: false });
    expect(data.provenance.snapshotId).toBe(view.data.snapshotId);
    expect(data.rows[1].pval).toBe(0);
    expect(data.ranges[0]).not.toHaveProperty("count");
  });

  it("rejects stale evidence when only an interaction coefficient changes", async () => {
    const view = await loadInteractionPage(dataset, trait, {});
    if (view.status !== "ready") throw new Error("Expected interaction view");
    clearPublicSourceCache();
    source.unbinned_variants[0].beta = -3;
    const query = new URLSearchParams({ term: "sex", group: "all-combined", snapshot: view.data.snapshotId });
    const result = await GET(new NextRequest(`https://example.test/api/datasets/clsa/interactions/${trait}/export?${query}`), { params: Promise.resolve({ dataset: "clsa", trait }) });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: "snapshot_mismatch" });
  });

  it("checks the export policy before loading any source data", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "false");
    const result = await GET(new NextRequest(`https://example.test/api/datasets/clsa/interactions/${trait}/export`), { params: Promise.resolve({ dataset: "clsa", trait }) });
    expect(result.status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
