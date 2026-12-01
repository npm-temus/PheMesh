import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { withPublicDataset, publicDatasetContext } from "@/lib/pheweb/dataset-context";
import { getCatalogCounts, getTraitSeries } from "@/lib/pheweb/queries";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import { geneLocusSource } from "@/lib/pheweb/gene-locus";
import { seriesRegion } from "@/lib/pheweb/tabix";
import { publicManhattan, publicPhenotypes, publicQqSummary, publicRegion, publicSearch, publicStrata, publicVariant } from "@/lib/pheweb/public-source";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { geneAnnotation, interactionAnalyses, interactionManhattanPlot, parseAssociations, stratification } from "@/lib/pheweb/pheweb2-source";
import { upstreamStatisticsLink } from "@/lib/pheweb/upstream-download";
import { searchDataset } from "@/features/global-search/server";
import { loadFilteredManhattanWorkspace } from "@/features/visualizations-next/phenotype/server";
import { buildFamilyView } from "@/features/variant-page/family";
import { buildVerdict } from "@/features/variant-page/verdict";
import { clearPublicSourceCache, PublicSourceError } from "@/lib/pheweb/public-http";

const dataset = getDataset("clsa")!;
const trait = "BLD_LDL_COM";
const groups = ["all.combined", "all.female", "all.male", "european.combined", "european.female", "european.male"];
const identity = { chrom: "19", pos: 44908822, ref: "C", alt: "T", rsids: "rs7412", nearest_genes: "APOE" };
const id = "19-44908822-C-T";
const groupObject = (code: string) => {
  const [ancestry, sex] = code.split(".");
  return { ancestry, sex };
};
const definition = (code: string, index = 0) => ({
  ...identity, phenocode: trait, phenostring: "Low-Density Lipoprotein, calculated",
  category: "Laboratory measures", stratification: groupObject(code), interaction: null,
  pval: index === 1 ? 0 : 2.5e-126, num_peaks: index + 1,
  num_samples: 25823 - index * 1000, num_cases: "", num_controls: "",
});
const point = (index: number) => ({
  ...identity, test: "ADD-CONDTL", pval: index === 1 ? 0 : 10 ** (-12 - index),
  beta: -0.37, sebeta: 0.016, af: 0.08, n_samples: 25000 - index * 1000,
  peak: true, num_significant_in_peak: 138,
});

const fetcher = vi.fn();
const response = (path: string, query: URLSearchParams) => {
  if (path === "/variant/stratification_list") return Response.json([...groups].reverse());
  if (path === "/phenotypes/") return Response.json(groups.map(definition));
  if (path === "/phenotypes/tophits") return Response.json([{ ...definition(groups[0]), ...point(0) }]);
  const plot = /^\/phenotypes\/BLD_LDL_COM\/\.([^/]+)\/(manhattan|qq)$/.exec(path);
  if (plot) {
    const index = groups.indexOf(plot[1]);
    if (index < 0) throw new Error(`Unexpected group ${plot[1]}`);
    return Response.json(plot[2] === "qq"
      ? { overall: { count: 48028652 - index, gc_lambda: { "0.5": 1.01 + index / 100 } } }
      : { unbinned_variants: [point(index)], variant_bins: [{ chrom: "1", pos: 1500000, qvals: [], qval_extents: [[0.05, 3.85]] }] });
  }
  const variant = /^\/variant\/19-44908822-C-T\/([^/]+)$/.exec(path);
  if (variant) {
    const index = groups.indexOf(variant[1]);
    return Response.json({ ...identity, phenos: [
      { ...definition(variant[1], index), ...point(index) },
      { ...definition(variant[1]), phenocode: "unreported", test: "", pval: -1, beta: "", sebeta: "", af: null, num_samples: 0 },
    ] });
  }
  if (path === "/gene/PCSK9") return Response.json({ gene: "PCSK9", data: [
    { ...definition(groups[0]), phenocode: `${trait}.${groups[0]}`, ...point(0), interaction: "sex" },
    { ...definition(groups[1]), phenocode: `${trait}.${groups[1]}`, ...point(1), test: "ADD" },
    { ...definition(groups[0]), phenocode: `${trait}.${groups[0]}`, ...point(0), test: "ADD-INT_SNPxsex", interaction: "sex", pval: 1e-99 },
  ] });
  if (/\/region\//.test(path)) return Response.json({ data: {
    chr: ["19"], position: [44908822], ref: ["C"], alt: ["T"], pvalue: [1e-12],
    rsid: ["rs7412"], beta: [-0.37], sebeta: [0.016], af: [0.08], n_samples: [25823],
    nearest_genes: ["APOE"], test: ["ADD-CONDTL"], max_log10p: 12,
  }, lastpage: null });
  if (path === "/autocomplete/") return Response.json({ suggestions: query.get("query") === "PCSK9"
    ? [{ gene: "PCSK9", chrom: "1", start: 55039447, stop: 55064852, feature: "gene" }]
    : [{ phenocode: trait, phenostring: "LDL", feature: "pheno" }, { variant_id: id, rsid: "rs7412", feature: "variant" }] });
  throw new Error(`Unexpected PheWeb 2 request ${path}`);
};

beforeEach(() => {
  clearPublicSourceCache();
  fetcher.mockReset().mockImplementation(async (input: string) => {
    const url = new URL(input);
    expect(url.origin).toBe(dataset.url);
    expect(url.pathname.startsWith("/api/v1/")).toBe(true);
    return response(decodeURIComponent(url.pathname.slice("/api/v1".length)), url.searchParams);
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { clearPublicSourceCache(); vi.unstubAllGlobals(); });

describe("PheWeb 2 through the browser's existing data interfaces", () => {
  it("keeps one phenotype with six independently identified ancestry/sex series and flags pooled combined strata", async () => {
    await withPublicDataset(dataset, [], async () => {
      expect(getCatalogCounts()).toMatchObject({ traits: 1, series: 6, ancestries: 6 });
      expect(getTraitSeries(trait).map((row) => row.ancestry)).toEqual(groups.map((group) => group.replace(".", "-")));
      expect(publicDatasetContext()!.catalog.byPhenocode.size).toBe(6);
      expect(publicDatasetContext()!.catalog.ancestries[1].label).toBe("All ancestries · Female");
      expect(publicDatasetContext()!.catalog.ancestries.map((entry) => [entry.id, entry.pooled])).toEqual([
        ["all-combined", true],
        ["all-female", true],
        ["all-male", true],
        ["european-combined", true],
        ["european-female", false],
        ["european-male", false],
      ]);
    });
    expect(publicDatasetContext()).toBeUndefined();
  });

  it("leaves PheWeb 2 strata unpooled when no stratified siblings exist along that axis", async () => {
    fetcher.mockResolvedValueOnce(Response.json(["all.combined"]));
    expect((await publicStrata(dataset)).map((entry) => [entry.id, entry.pooled])).toEqual([
      ["all-combined", false],
    ]);

    clearPublicSourceCache();
    fetcher.mockResolvedValueOnce(Response.json(["EUR.both", "EAS.both"]));
    expect((await publicStrata(dataset)).map((entry) => [entry.id, entry.pooled])).toEqual([
      ["eas-both", false],
      ["eur-both", false],
    ]);
  });

  it("prefers ADD over ADD-CONDTL in parseAssociations while preserving sourceTest and rejecting true duplicates", () => {
    const addRow = { ...definition(groups[0]), test: "ADD", pval: 1e-10 };
    const condRow = { ...definition(groups[0]), test: "ADD-CONDTL", pval: 1e-8 };

    const addFirst = parseAssociations([addRow, condRow]);
    expect(addFirst).toHaveLength(1);
    expect(addFirst[0]).toMatchObject({ phenocode: trait, sourceTest: "ADD", pval: 1e-10 });

    const condFirst = parseAssociations([condRow, addRow]);
    expect(condFirst).toHaveLength(1);
    expect(condFirst[0]).toMatchObject({ phenocode: trait, sourceTest: "ADD", pval: 1e-10 });

    const condOnly = parseAssociations([condRow]);
    expect(condOnly).toHaveLength(1);
    expect(condOnly[0]).toMatchObject({ phenocode: trait, sourceTest: "ADD-CONDTL", pval: 1e-8 });

    expect(() => parseAssociations([addRow, addRow])).toThrow(InvalidPublicData);
    expect(() => parseAssociations([condRow, condRow])).toThrow(InvalidPublicData);
    expect(() => parseAssociations([addRow, condRow, condRow])).toThrow(InvalidPublicData);
  });

  it("skips PheWeb 2 sentinel pval: -1 rows in manhattanPlot and region", async () => {
    fetcher.mockResolvedValueOnce(Response.json({
      unbinned_variants: [
        { ...point(0), pval: -1 },
        { ...point(0), pos: 44908823, pval: 1e-9, test: "ADD-CONDTL" },
      ],
      variant_bins: [],
    }));
    const plot = await publicManhattan(dataset, trait, "all.combined");
    expect(plot.variants).toHaveLength(1);
    expect(plot.variants[0]).toMatchObject({ pos: 44908823, pval: 1e-9, sourceTest: "ADD-CONDTL" });

    fetcher.mockResolvedValueOnce(Response.json({
      data: {
        chr: ["19", "19"],
        position: [44908822, 44908823],
        ref: ["C", "C"],
        alt: ["T", "G"],
        pvalue: [-1, 1e-11],
        test: ["ADD-CONDTL", "ADD-CONDTL"],
        max_log10p: 11,
      },
      lastpage: null,
    }));
    const rows = await publicRegion(dataset, trait, { chrom: "19", start: 44908000, end: 44910000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pos: 44908823, pval: 1e-11, sourceTest: "ADD-CONDTL" });
  });

  it("loads the selected group's Manhattan, QQ and loci without loading the other five plots", async () => {
    await withPublicDataset(dataset, ["pheno", trait, "european-female"], async () => {
      const context = publicDatasetContext()!;
      expect(context.catalog.topHits).toMatchObject([{ ancestry: "european-female", trait, pval: 1e-16 }]);
      expect(getTraitSeries(trait)[4]).toMatchObject({ numSamples: 21823, lambdaGC: 1.05, numVariantsTested: 48028648 });
      const workspace = await loadFilteredManhattanWorkspace({ dataset, trait, ancestry: "european-female", preset: "all:all", focus: null });
      expect(workspace.status).toBe("ready");
      if (workspace.status !== "ready") throw new Error("Expected a rendered plot model");
      expect(workspace.metadata.provenance).toMatchObject({ genomeBuild: { value: "GRCh38" }, cohort: dataset.name });
      expect(workspace.data.model.points).toHaveLength(1);
      expect(workspace.data.model.summaryBins?.[0]).not.toHaveProperty("count");
      expect(workspace.data.filter.publicSummary).toBe(true);
    });
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/manhattan"))).toHaveLength(1);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/.european.female/manhattan"))).toBe(true);
  });

  it("populates λGC across analysed groups on regional routes and tolerates individual QQ failures", async () => {
    await withPublicDataset(dataset, ["region", trait, "19:44800000-45000000"], async () => {
      const series = getTraitSeries(trait);
      expect(series.map((row) => row.lambdaGC)).toEqual([1.01, 1.02, 1.03, 1.04, 1.05, 1.06]);
      expect(series[0].numVariantsTested).toBe(48028652);
    });

    clearPublicSourceCache();
    const ordinary = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((input: string) =>
      input.endsWith("/.european.male/qq") ? Response.json({}, { status: 503 }) : ordinary(input),
    );
    await withPublicDataset(dataset, ["region", trait, "19:44800000-45000000"], async () => {
      const series = getTraitSeries(trait);
      expect(series.slice(0, 5).map((row) => row.lambdaGC)).toEqual([1.01, 1.02, 1.03, 1.04, 1.05]);
      expect(series[5].lambdaGC).toBeNull();
    });
  });

  it("joins variant PheWAS by phenotype and group, preserving zero p-values and missing evidence", async () => {
    await withPublicDataset(dataset, ["variant", "19:44908822:C:T"], async () => {
      const source = await variantPhewasSource("19", 44908822, "C", "T");
      expect(source.status).toBe("ready");
      if (source.status !== "ready") throw new Error("Expected PheWAS");
      expect(source.rows).toHaveLength(1);
      expect(source.rows[0].stats["all-female"]).toMatchObject({ pval: 0, beta: -0.37, num_samples: 24000 });
      expect(source.rows[0].num_ancestries_tested).toBe(6);
      const view = buildFamilyView(source.rows, source.ancestries);
      expect(buildVerdict(view, true).headline).toContain("analysis group");
      expect(buildVerdict(view, true).rule).toContain("Each analysis group is tested against its own Bonferroni threshold");
    });
    const normalized = await publicVariant(dataset, id);
    expect(normalized.rows.find((row) => row.phenocode === "unreported")).toMatchObject({ pval: null, beta: null, se: null, samples: null });
  });

  it("does not turn a failed group request into absent scientific results", async () => {
    const ordinary = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((url: string) => url.includes(`/variant/${id}/all.male`) ? Response.json({}, { status: 503 }) : ordinary(url));
    await expect(withPublicDataset(dataset, ["variant", id], () => variantPhewasSource("19", 44908822, "C", "T"))).rejects.toMatchObject({ reason: "unavailable" });
  });

  it("can show a variant present in only some groups", async () => {
    const ordinary = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((url: string) => url.includes(`/variant/${id}/all.male`) ? Response.json({}, { status: 404 }) : ordinary(url));
    const result = await withPublicDataset(dataset, ["variant", id], () => variantPhewasSource("19", 44908822, "C", "T"));
    if (result.status !== "ready") throw new Error("Expected partial group coverage");
    expect(result.rows[0].stats["all-male"]).toMatchObject({ pval: null, beta: null, num_samples: null });
    expect(result.rows[0].num_ancestries_tested).toBe(5);
  });

  it("retains additive effects from interaction models while excluding interaction coefficients from gene tables", async () => {
    await withPublicDataset(dataset, ["gene", "PCSK9"], async () => {
      const source = geneLocusSource("PCSK9");
      expect(source.status).toBe("ready");
      if (source.status !== "ready") throw new Error("Expected gene associations");
      expect(source.rows).toHaveLength(2);
      expect(source.rows.every((row) => row.trait === trait)).toBe(true);
      expect(source.rows.every((row) => row.best_variant_id === "19:44908822:C:T")).toBe(true);
      expect(source.rows.map((row) => row.ancestry).sort()).toEqual(["all-combined", "all-female"]);
      expect(source.gene).toMatchObject({ gene_name: "PCSK9", chrom: "1", start_pos: 55039448, end_pos: 55064852 });
    });
  });

  it("adapts columnar regions, including max_log10p, through the existing regional reader", async () => {
    const rows = await withPublicDataset(dataset, ["api", "region", "association"], () => seriesRegion(trait, "european-female", "19", 44908000, 44910000));
    expect(rows).toMatchObject([{ chrom: "19", pos: 44908822, pval: 1e-12, numSamples: 25823 }]);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/.european.female/region/"))).toBe(true);
  });

  it("rejects paginated, mismatched or out-of-window region data", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ data: {}, lastpage: "next" }));
    await expect(publicRegion(dataset, trait, { chrom: "19", start: 44908000, end: 44910000 })).rejects.toBeInstanceOf(InvalidPublicData);
    fetcher.mockResolvedValueOnce(Response.json({ data: { chr: ["19"], position: [1], pvalue: [] }, lastpage: null }));
    await expect(publicRegion(dataset, trait, { chrom: "19", start: 44908000, end: 44910000 })).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("routes gene, phenotype and rsID search results within CLSA and avoids upstream redirects", async () => {
    expect(await publicSearch(dataset, "PCSK9")).toEqual([{ type: "gene", value: "PCSK9", label: "PCSK9", href: "/datasets/clsa/gene/PCSK9" }]);
    expect(await publicSearch(dataset, "LDL")).toEqual([
      { type: "trait", value: trait, label: "LDL", href: `/datasets/clsa/pheno/${trait}` },
      { type: "variant", value: "19:44908822:C:T", label: "rs7412 · 19:44908822:C:T", href: "/datasets/clsa/variant/19%3A44908822%3AC%3AT" },
    ]);
    expect(fetcher.mock.calls[0][0]).toContain("/autocomplete/?query=PCSK9");
    expect(fetcher.mock.calls[0][1]).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
    // PheWeb 2 returns HTTP 404 on some zero-match autocomplete queries (e.g. "HLA-D").
    fetcher.mockResolvedValueOnce(Response.json({ message: "Could not find any results" }, { status: 404 }));
    expect(await publicSearch(dataset, "HLA-D")).toEqual([]);
  });

  it("deduplicates benign duplicate rows in PheWeb 2 regions and rejects conflicting additive tests", async () => {
    fetcher.mockResolvedValueOnce(Response.json({
      data: {
        chr: ["19", "19"],
        position: [44908822, 44908822],
        ref: ["c", "C"],
        alt: ["t", "T"],
        pvalue: [1e-12, 1e-12],
        beta: [0.2, 0.2],
        sebeta: [0.02, 0.02],
        maf: [0.1, 0.12],
        test: ["ADD", "ADD"],
        max_log10p: 12,
      },
      lastpage: null,
    }));
    const rows = await publicRegion(dataset, trait, { chrom: "19", start: 44908000, end: 44910000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ref: "C", alt: "T", maf: null });

    fetcher.mockResolvedValueOnce(Response.json({
      data: {
        chr: ["19", "19"],
        position: [44908822, 44908822],
        ref: ["C", "C"],
        alt: ["T", "T"],
        pvalue: [1e-12, 1e-12],
        test: ["ADD", "ADD-CONDTL"],
        max_log10p: 12,
      },
      lastpage: null,
    }));
    await expect(publicRegion(dataset, trait, { chrom: "19", start: 44908001, end: 44910000 })).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("rejects contradictory group identities and invalid negative p-values", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ ...identity, phenos: [definition("all.female")] }));
    await expect(publicVariant(dataset, id, "all.combined")).rejects.toBeInstanceOf(InvalidPublicData);
    expect(() => parseAssociations([{ ...definition(groups[0]), pval: -0.5 }])).toThrow(InvalidPublicData);
    expect(() => parseAssociations([definition(groups[0]), definition(groups[0])])).toThrow(InvalidPublicData);
    expect(parseAssociations([{ ...definition(groups[0]), phenocode: "literal.all.combined" }])[0].phenocode).toBe("literal.all.combined");
  });

  it("rejects unsafe source identifiers before network access", async () => {
    await expect(publicManhattan(dataset, "../../private", "all.combined")).rejects.toMatchObject({ reason: "not_found" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("never silently collapses a duplicated catalog group", async () => {
    fetcher.mockResolvedValueOnce(Response.json([definition(groups[0]), definition(groups[0])]));
    await expect(publicPhenotypes(dataset)).rejects.toBeInstanceOf(InvalidPublicData);
  });

  it("allows Y and MT regions, rejects empty stratification slugs, and converts 0-based BED starts including 0", async () => {
    for (const chrom of ["Y", "MT"] as const) {
      fetcher.mockResolvedValueOnce(Response.json({
        data: { chr: [chrom], position: [100], ref: ["A"], alt: ["G"], pvalue: [1e-8], test: ["ADD"], max_log10p: 8 },
        lastpage: null,
      }));
      const rows = await publicRegion(dataset, trait, { chrom, start: 1, end: 200 });
      expect(rows).toMatchObject([{ chrom, pos: 100 }]);
    }
    expect(() => stratification({ ancestry: "___", sex: "---" })).toThrow(InvalidPublicData);
    fetcher.mockResolvedValueOnce(Response.json({
      suggestions: [{ gene: "MT-TF", chrom: "MT", start: 0, stop: 70, feature: "gene" }],
    }));
    expect(await geneAnnotation(dataset, "MT-TF")).toEqual({
      gene_name: "MT-TF", gene_id: null, chrom: "MT", start_pos: 1, end_pos: 70,
    });
  });

  it("normalizes M/chrM windows in PheWeb 2 regions and rejects invalid caller windows as not_found", async () => {
    fetcher.mockResolvedValueOnce(Response.json({
      data: { chr: ["MT"], position: [100], ref: ["A"], alt: ["G"], pvalue: [1e-8], test: ["ADD"], max_log10p: 8 },
      lastpage: null,
    }));
    expect(await publicRegion(dataset, trait, { chrom: "M", start: 1, end: 200 }))
      .toMatchObject([{ chrom: "MT", pos: 100 }]);
    // chrM normalizes to the same canonical MT window and shares the cached payload.
    expect(await publicRegion(dataset, trait, { chrom: "chrM", start: 1, end: 200 }))
      .toMatchObject([{ chrom: "MT", pos: 100 }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toContain("/region/MT%3A1-200");

    fetcher.mockResolvedValueOnce(Response.json({
      data: { chr: ["19"], position: [100], ref: ["A"], alt: ["G"], pvalue: [1e-8], test: ["ADD"], max_log10p: 8 },
      lastpage: null,
    }));
    expect(await publicRegion(dataset, trait, { chrom: "chr19", start: 1, end: 200 }))
      .toMatchObject([{ chrom: "19", pos: 100 }]);

    fetcher.mockClear();
    await expect(publicRegion(dataset, trait, { chrom: "19", start: 1, end: 500_002 }))
      .rejects.toMatchObject({ reason: "not_found" });
    await expect(publicRegion(dataset, trait, { chrom: "bogus", start: 1, end: 200 }))
      .rejects.toBeInstanceOf(PublicSourceError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("parses symbolic/deletion variant IDs, trims empty rsIDs, and skips unsafe suggestions in PheWeb 2 search", async () => {
    fetcher.mockResolvedValueOnce(Response.json({
      suggestions: [
        { variant_id: "1-1000-A-<INS-1>", rsid: "", feature: "variant" },
        { variant_id: "1-1001-A--", rsid: "   ", feature: "variant" },
        { variant_id: "1-1002-A-G", rsid: " rs42 ", feature: "variant" },
        { phenocode: "a/b", phenostring: "Unsafe slash", feature: "pheno" },
        { gene: "..", feature: "gene" },
        { phenocode: "", phenostring: "Empty code", feature: "pheno" },
        { gene: "APOE", feature: "gene" },
      ],
    }));
    expect(await publicSearch(dataset, "ins")).toEqual([
      {
        type: "variant",
        value: "1:1000:A:<INS-1>",
        label: "1:1000:A:<INS-1>",
        href: "/datasets/clsa/variant/1%3A1000%3AA%3A%3CINS-1%3E",
      },
      {
        type: "variant",
        value: "1:1001:A:-",
        label: "1:1001:A:-",
        href: "/datasets/clsa/variant/1%3A1001%3AA%3A-",
      },
      {
        type: "variant",
        value: "1:1002:A:G",
        label: "rs42 · 1:1002:A:G",
        href: "/datasets/clsa/variant/1%3A1002%3AA%3AG",
      },
      {
        type: "gene",
        value: "APOE",
        label: "APOE",
        href: "/datasets/clsa/gene/APOE",
      },
    ]);
  });
});

describe("UKB Imaging (PheWeb 2 with 'both' sex token and gated interactions)", () => {
  const imaging = getDataset("ukb-imaging")!;
  const imagingTrait = "DXA_VAT";
  const imagingGroups = [
    "EAS.both",
    "EUR.both",
    "all.male",
    "AFR.both",
    "CSA.both",
    "all.both",
    "all.female",
  ];

  beforeEach(() => {
    fetcher.mockReset().mockImplementation(async (input: string) => {
      const url = new URL(input);
      expect(url.origin).toBe(imaging.url);
      const path = decodeURIComponent(url.pathname.slice("/api/v1".length));
      if (path === "/variant/stratification_list") return Response.json(imagingGroups);
      if (path === "/phenotypes/") {
        return Response.json(
          imagingGroups.map((code, index) => ({
            ...identity,
            phenocode: imagingTrait,
            phenostring: "Visceral adipose tissue volume",
            category: "DXA adiposity",
            stratification: groupObject(code),
            interaction: null,
            pval: 1e-20 * (index + 1),
            num_peaks: 2,
            num_samples: 40_000 - index * 2000,
          })),
        );
      }
      const plot = /^\/phenotypes\/DXA_VAT\/\.([^/]+)\/(manhattan|qq)$/.exec(path);
      if (plot) {
        return Response.json(
          plot[2] === "qq"
            ? { overall: { count: 12_000_000, gc_lambda: { "0.5": 1.04 } } }
            : {
                unbinned_variants: [point(0)],
                variant_bins: [{ chrom: "19", pos: 45_000_000, qvals: [4.2], qval_extents: [[0.1, 3.8]] }],
              },
        );
      }
      const variantMatch = /^\/variant\/19-44908822-C-T\/([^/]+)$/.exec(path);
      if (variantMatch) {
        return Response.json({
          ...identity,
          phenos: [{ ...definition(variantMatch[1]), phenocode: imagingTrait, ...point(0) }],
        });
      }
      if (/^\/phenotypes\/DXA_VAT\/\.([^/]+)\/region\//.test(path)) {
        return Response.json({
          data: {
            chr: ["19"],
            position: [44908822],
            ref: ["C"],
            alt: ["T"],
            pvalue: [1e-12],
            rsid: ["rs7412"],
            beta: [-0.37],
            sebeta: [0.016],
            af: [0.08],
            n_samples: [40_000],
            nearest_genes: ["APOE"],
            test: ["ADD"],
            max_log10p: 12,
          },
          lastpage: null,
        });
      }
      throw new Error(`Unexpected UKB Imaging request ${path}`);
    });
  });

  it("sorts and labels UKB Imaging strata cleanly with 'both' and known ancestry abbreviations while preserving CLSA labels", async () => {
    const strataList = await publicStrata(imaging);
    expect(strataList.map((entry) => ({ id: entry.id, label: entry.label, sourceCode: "sourceCode" in entry ? entry.sourceCode : undefined }))).toEqual([
      { id: "all-both", label: "All ancestries · All sexes", sourceCode: "all.both" },
      { id: "all-female", label: "All ancestries · Female", sourceCode: "all.female" },
      { id: "all-male", label: "All ancestries · Male", sourceCode: "all.male" },
      { id: "afr-both", label: "African ancestry · All sexes", sourceCode: "AFR.both" },
      { id: "csa-both", label: "Central/South Asian ancestry · All sexes", sourceCode: "CSA.both" },
      { id: "eas-both", label: "East Asian ancestry · All sexes", sourceCode: "EAS.both" },
      { id: "eur-both", label: "European ancestry · All sexes", sourceCode: "EUR.both" },
    ]);

    expect(stratification({ ancestry: "AMR", sex: "both" }).label).toBe("Admixed American ancestry · All sexes");
    expect(stratification({ ancestry: "SAS", sex: "female" }).label).toBe("South Asian ancestry · Female");
    expect(stratification({ ancestry: "european", sex: "female" }).label).toBe("European ancestry · Female");
    expect(stratification({ ancestry: "all", sex: "combined" }).label).toBe("All ancestries · All sexes");
  });

  it("defaults omitted stratifications on ukb-imaging to 'all.both', supports downloads and global variant search", async () => {
    await publicManhattan(imaging, imagingTrait);
    await publicQqSummary(imaging, imagingTrait);
    await publicVariant(imaging, id);
    await publicRegion(imaging, imagingTrait, { chrom: "19", start: 44908000, end: 44910000 });

    const urls = fetcher.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual([
      `${imaging.url}/api/v1/phenotypes/DXA_VAT/.all.both/manhattan`,
      `${imaging.url}/api/v1/phenotypes/DXA_VAT/.all.both/qq`,
      `${imaging.url}/api/v1/variant/19-44908822-C-T/all.both`,
      `${imaging.url}/api/v1/phenotypes/DXA_VAT/.all.both/region/19%3A44908000-44910000`,
    ]);

    await withPublicDataset(imaging, ["pheno", imagingTrait, "eur-both"], async () => {
      expect(publicDatasetContext()?.plotStratum).toBe("eur-both");
      expect(upstreamStatisticsLink(imaging, imagingTrait, "eur-both")).toEqual({
        href: `${imaging.url}/api/v1/phenotypes/DXA_VAT/.EUR.both/download?min_maf=0&max_maf=0.5&indel=both`,
        label: "Full associations · study download",
      });
    });

    const found = await searchDataset(imaging, "19:44908822:C:T");
    expect(found).toMatchObject({
      status: "ready",
      rows: [
        {
          kind: "variant",
          label: "19:44908822:C:T",
          detail: "rs7412 · 7 association results",
          href: "/datasets/ukb-imaging/variant/19%3A44908822%3AC%3AT",
        },
      ],
    });
  });

  it("gates interaction APIs on ukb-imaging with PublicSourceError('not_found') without hitting upstream", async () => {
    fetcher.mockClear();
    await expect(interactionAnalyses(imaging)).rejects.toMatchObject({
      reason: "not_found",
    });
    await expect(interactionAnalyses(imaging, imagingTrait)).rejects.toMatchObject({
      reason: "not_found",
    });
    await expect(
      interactionManhattanPlot(imaging, {
        phenocode: imagingTrait,
        label: "DXA VAT",
        category: null,
        chrom: "19",
        pos: 44908822,
        ref: "C",
        alt: "T",
        rsids: null,
        genes: null,
        pval: 1e-10,
        beta: null,
        se: null,
        consequence: null,
        numSignificantInPeak: null,
        lambdaHundred: null,
        oddsRatio: null,
        af: null,
        maf: null,
        samples: null,
        cases: null,
        controls: null,
        peaks: null,
        peak: false,
        effectKind: "interaction",
        interaction: "sex",
        stratification: "all.both",
        stratum: "all-both",
        groupLabel: "All ancestries · All sexes",
      }),
    ).rejects.toBeInstanceOf(PublicSourceError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
