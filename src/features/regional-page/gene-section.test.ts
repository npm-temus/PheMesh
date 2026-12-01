import { describe, expect, it, vi } from "vitest";
import type { RegionRowsResponse } from "@/features/regional-page/contracts";
import { chooseSeries, loadGeneRegional, widenToInclude, type CatalogSeriesLookup } from "@/features/regional-page/gene-section";
import type { CoarseGeneAnnotation, GeneLocusAssociationRow, GeneLocusState } from "@/features/visualizations-next/gene-locus/contracts";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { MAX_REGION_SPAN } from "@/lib/constants";
import { spanOf } from "@/lib/genomics/region-window";

const row = (trait: string, ancestry: GeneLocusAssociationRow["ancestry"], best_pval = 1e-9, extra: Partial<GeneLocusAssociationRow> = {}): GeneLocusAssociationRow => ({
  trait, trait_label: trait.toUpperCase(), ancestry, best_pval, best_variant_id: null, beta: null, se: null, af: null, consequence: null, ...extra,
});

const rows = [row("hba1c", "bangladesh", 1e-300), row("hba1c", "all-mega", 1e-290), row("height", "pakistan", 1e-9)];
const none = { trait: null, ancestry: null, focus: null };
const hbb: CoarseGeneAnnotation = { gene_name: "HBB", gene_id: "ENSG00000244734", chrom: "11", start_pos: 5225465, end_pos: 5229395 };

/**
 * The catalog, as the gene page hands it over. `height` is analysed in two ancestries of which the
 * gene's table lists only one; `weight` is a phenotype the gene's table has no row for at all.
 * Listed in the catalog's own order (All-mega first). `nope` is in no catalog.
 */
const catalog: CatalogSeriesLookup = (trait) =>
  ({
    hba1c: [{ ancestry: "all-mega", traitLabel: "HbA1c" }, { ancestry: "bangladesh", traitLabel: "HbA1c" }],
    height: [{ ancestry: "all-mega", traitLabel: "Body Height" }, { ancestry: "pakistan", traitLabel: "Body Height" }, { ancestry: "srilanka", traitLabel: "Body Height" }],
    weight: [{ ancestry: "bangladesh", traitLabel: "Body Weight" }, { ancestry: "srilanka", traitLabel: "Body Weight" }],
  } as Record<string, ReturnType<CatalogSeriesLookup>>)[trait] ?? [];

const ready = (rowsCount = 3): RegionRowsResponse =>
  ({ status: "ready", trait: "hba1c", ancestry: "bangladesh", window: { chrom: "11", start: 1, end: 2 }, count: rowsCount, rows: [], releaseId: "r" });

describe("chooseSeries", () => {
  it("opens the strongest row when the URL names nothing, as the old gene page did", () => {
    expect(chooseSeries(rows, none, catalog)).toEqual({ trait: "hba1c", ancestry: "bangladesh", label: "HBA1C", listed: true });
  });

  it("does not ask the catalog anything when the URL names nothing", () => {
    const lookup = vi.fn(catalog);
    chooseSeries(rows, none, lookup);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("opens the exact phenotype and ancestry the URL names, from the gene's own table when it is there", () => {
    expect(chooseSeries(rows, { trait: "height", ancestry: "pakistan" }, catalog)).toEqual({ trait: "height", ancestry: "pakistan", label: "HEIGHT", listed: true });
    expect(chooseSeries(rows, { trait: "hba1c", ancestry: "all-mega" }, catalog)).toMatchObject({ trait: "hba1c", ancestry: "all-mega", listed: true });
  });

  it("opens the exact series the URL names even when the gene's table does not list it, because the link said which one", () => {
    // The table keeps a gene's few strongest series; a top hit's nearest gene can lack the hit's own.
    expect(chooseSeries(rows, { trait: "height", ancestry: "srilanka" }, catalog)).toEqual({ trait: "height", ancestry: "srilanka", label: "Body Height", listed: false });
    expect(chooseSeries(rows, { trait: "weight", ancestry: "bangladesh" }, catalog)).toEqual({ trait: "weight", ancestry: "bangladesh", label: "Body Weight", listed: false });
  });

  it("opens the same series for a gene whose table is empty", () => {
    expect(chooseSeries([], { trait: "height", ancestry: "srilanka" }, catalog)).toMatchObject({ trait: "height", ancestry: "srilanka", listed: false });
  });

  it("takes the phenotype alone, which is all the legacy region redirect carries, at the gene's strongest ancestry for it", () => {
    expect(chooseSeries(rows, { trait: "hba1c", ancestry: null }, catalog)).toMatchObject({ trait: "hba1c", ancestry: "bangladesh", listed: true });
  });

  it("takes a phenotype the gene's table lacks at its first analysed ancestry, from the catalog", () => {
    expect(chooseSeries(rows, { trait: "weight", ancestry: null }, catalog)).toEqual({ trait: "weight", ancestry: "bangladesh", label: "Body Weight", listed: false });
  });

  it("prefers the gene's own row for the phenotype to the catalog's first ancestry when the ancestry named is not analysed", () => {
    // hba1c is analysed in all-mega and bangladesh only: pakistan names nothing, so the gene's own hba1c row wins.
    expect(chooseSeries(rows, { trait: "hba1c", ancestry: "pakistan" }, catalog)).toMatchObject({ trait: "hba1c", ancestry: "bangladesh", listed: true });
    // weight is not in the table: the catalog's first analysed ancestry stands in for the one that is not analysed.
    expect(chooseSeries(rows, { trait: "weight", ancestry: "pakistan" }, catalog)).toMatchObject({ trait: "weight", ancestry: "bangladesh", listed: false });
  });

  it("falls back to the strongest row for a phenotype that is in no catalog", () => {
    expect(chooseSeries(rows, { trait: "nope", ancestry: "bangladesh" }, catalog)).toMatchObject({ trait: "hba1c", ancestry: "bangladesh", listed: true });
    expect(chooseSeries(rows, { trait: "nope", ancestry: null }, catalog)).toMatchObject({ trait: "hba1c", listed: true });
  });

  it("is null for a gene with no rows and nothing named", () => {
    expect(chooseSeries([], none, catalog)).toBeNull();
    expect(chooseSeries([], { trait: "nope", ancestry: "pakistan" }, catalog)).toBeNull();
  });
});

describe("loadGeneRegional", () => {
  type Loader = Parameters<typeof loadGeneRegional>[1];
  const load = (failed = false) =>
    vi.fn(async () => (failed ? ({ status: "failed", code: "series_missing" } as const) : ({ status: "ready", response: ready() } as const)));
  const input = (state: GeneLocusState = none, over: Partial<Parameters<typeof loadGeneRegional>[0]> = {}) =>
    ({ genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" as const, ...over });

  it("does not invent a reference build when coordinates cannot be interpreted", async () => {
    const loader = load();
    expect(await loadGeneRegional(input(none, { genomeBuild: null }), loader as unknown as Loader))
      .toMatchObject({ status: "none", plottable: false, message: expect.stringContaining("unconfirmed") });
    expect(loader).not.toHaveBeenCalled();
  });

  it("opens HBB with its flanks, for the strongest phenotype, with the gene marked", async () => {
    const loader = load();
    const result = await loadGeneRegional(input(), loader as unknown as Loader);
    expect(result).toMatchObject({
      status: "ready",
      trait: "hba1c",
      ancestry: "bangladesh",
      traitLabel: "HBA1C",
      window: { chrom: "11", start: 5125465, end: 5329395 },
      cut: null,
      initialFocus: null,
      highlight: { name: "HBB", start: 5225465, end: 5229395 },
    });
    expect(loader).toHaveBeenCalledWith("hba1c", "bangladesh", { chrom: "11", start: 5125465, end: 5329395 });
  });

  it("offers every row of the table as a choice, in its order", async () => {
    const result = await loadGeneRegional(input(), load() as unknown as Loader);
    expect(result.status === "ready" && result.options.map((option) => option.label)).toEqual([
      "HBA1C · Bangladesh", "HBA1C · All-mega", "HEIGHT · Pakistan",
    ]);
  });

  it("carries the focus the URL named, and only for the series it named", async () => {
    const named = await loadGeneRegional(input({ trait: "height", ancestry: "pakistan", focus: "11:5226943:C:T" }), load() as unknown as Loader);
    expect(named.status === "ready" && named.initialFocus).toBe("11:5226943:C:T");
    // A phenotype in no catalog falls back to the strongest series, which is not what the focus was chosen in.
    const other = await loadGeneRegional(input({ trait: "nope", ancestry: "pakistan", focus: "11:5226943:C:T" }), load() as unknown as Loader);
    expect(other.status === "ready" && other.initialFocus).toBeNull();
  });

  it("centres a gene longer than the region limit and says it was cut", async () => {
    const result = await loadGeneRegional(input(none, {
      genomeBuild: "GRCh38" as const, canonicalGeneName: "CNTNAP2",
      gene: { gene_name: "CNTNAP2", gene_id: null, chrom: "7", start_pos: 145_813_453, end_pos: 148_118_090 },
    }), load() as unknown as Loader);
    expect(result.status === "ready" && result.cut).toEqual({ reason: "gene", moved: false });
    expect(result.status === "ready" && spanOf(result.window)).toBe(MAX_REGION_SPAN);
  });

  it("says what is true of a gene whose rows could not be listed, not that nothing is associated with it", async () => {
    const message = async (listing: "listed" | "too_many" | "unreadable", over: Partial<Parameters<typeof loadGeneRegional>[0]> = {}) => {
      const result = await loadGeneRegional(input(none, { rows: [], listing, ...over }));
      return result.status === "none" ? result.message : null;
    };
    expect(await message("listed")).toMatch(/^No phenotype has an association recorded for this gene/);
    expect(await message("too_many")).toMatch(/^This gene has more associations than this page lists/);
    expect(await message("unreadable")).toMatch(/^This gene's associations could not be read/);
    expect(await message("too_many")).not.toMatch(/No phenotype has an association/);
    expect(await message("listed", { gene: null })).toMatch(/no coordinates on record/);
    expect(await message("unreadable", { gene: null })).toMatch(/data could not be read/);
    expect(await message("unreadable", { gene: null })).not.toMatch(/no coordinates/);
  });

  it("still plots the series the URL names for a gene whose rows could not be listed", async () => {
    const result = await loadGeneRegional(input({ trait: "height", ancestry: "srilanka", focus: null }, { rows: [], listing: "too_many" }), load() as unknown as Loader);
    expect(result).toMatchObject({ status: "ready", trait: "height", ancestry: "srilanka" });
  });

  it("says why there is no plot, without pretending there is one", async () => {
    // `plottable` is whether choosing another row could draw a plot: not for a gene with no coordinates or no plottable chromosome.
    expect(await loadGeneRegional(input(none, { genomeBuild: "GRCh38" as const, canonicalGeneName: "X", gene: null }))).toMatchObject({ status: "none", message: expect.stringMatching(/no coordinates/), plottable: false });
    expect(await loadGeneRegional(input(none, { rows: [] }))).toMatchObject({ status: "none", message: expect.stringMatching(/No phenotype has an association/), plottable: true });
    expect(await loadGeneRegional(input(none, { genomeBuild: "GRCh38" as const, canonicalGeneName: "MT-ND1", gene: { ...hbb, chrom: "MT" } }))).toMatchObject({ status: "none", message: expect.stringMatching(/no regional plot/), plottable: false });
    // A series that failed to load may not be the only one: another row could still draw.
    expect(await loadGeneRegional(input(), load(true) as unknown as Loader)).toMatchObject({ status: "none", message: expect.stringMatching(/could not be read/), plottable: true });
  });
});

describe("loadGeneRegional with a series the gene's table does not list", () => {
  type Loader = Parameters<typeof loadGeneRegional>[1];
  const load = () => vi.fn(async () => ({ status: "ready", response: ready() } as const));
  // The link a top hit makes: the hit's own series, at its own variant, from the gene nearest it.
  const named = { trait: "height", ancestry: "srilanka", focus: "11:5400000:C:T" } as const;

  it("plots the series the link named, not the gene's strongest, and loads that series' rows", async () => {
    const loader = load();
    const result = await loadGeneRegional({ genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state: named, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" }, loader as unknown as Loader);
    expect(result).toMatchObject({ status: "ready", trait: "height", ancestry: "srilanka", traitLabel: "Body Height" });
    expect(loader).toHaveBeenCalledWith("height", "srilanka", expect.objectContaining({ chrom: "11" }));
  });

  it("honours the focus it came with: the window reaches the variant and the variant is selected", async () => {
    const result = await loadGeneRegional({ genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state: named, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" }, load() as unknown as Loader);
    expect(result.status === "ready" && result.initialFocus).toBe("11:5400000:C:T");
    expect(result.status === "ready" && result.window.end).toBeGreaterThanOrEqual(5_400_000);
  });

  it("adds it to the menu after the table's rows, so the menu shows what is plotted instead of reading as the first row", async () => {
    const result = await loadGeneRegional({ genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state: named, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" }, load() as unknown as Loader);
    expect(result.status === "ready" && result.options.map((option) => option.label)).toEqual([
      "HBA1C · Bangladesh", "HBA1C · All-mega", "HEIGHT · Pakistan", "Body Height · Sri Lanka",
    ]);
    expect(result.status === "ready" && result.options.some((option) => option.trait === result.trait && option.ancestry === result.ancestry)).toBe(true);
  });

  it("does not add a row the table already lists a second time", async () => {
    const result = await loadGeneRegional({ genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state: { trait: "height", ancestry: "pakistan", focus: null }, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" }, load() as unknown as Loader);
    expect(result.status === "ready" && result.options).toHaveLength(3);
  });

  it("plots it for a gene with no table at all, which the old page did too", async () => {
    const result = await loadGeneRegional({ genomeBuild: "GRCh38" as const, canonicalGeneName: "ACE2", gene: hbb, rows: [], state: named, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" }, load() as unknown as Loader);
    expect(result).toMatchObject({ status: "ready", trait: "height", ancestry: "srilanka" });
    expect(result.status === "ready" && result.options).toHaveLength(1);
  });

  it("still reports a series whose rows cannot be read, rather than a plot of something else", async () => {
    const failed = vi.fn(async () => ({ status: "failed", code: "series_missing" } as const));
    const result = await loadGeneRegional({ genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state: named, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" }, failed as unknown as Loader);
    expect(result).toMatchObject({ status: "none", message: expect.stringMatching(/could not be read/) });
  });
});

describe("loadGeneRegional when the gene and the variant do not fit in one window", () => {
  type Loader = Parameters<typeof loadGeneRegional>[1];
  const load = () => vi.fn(async () => ({ status: "ready", response: ready() } as const));
  const state = (focus: string | null) => ({ trait: "hba1c", ancestry: "bangladesh", focus }) as const;
  const open = (gene: CoarseGeneAnnotation, focus: string | null, loader = load()) =>
    loadGeneRegional({ genomeBuild: "GRCh38" as const, canonicalGeneName: gene.gene_name, gene, rows, state: state(focus), catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" }, loader as unknown as Loader);
  const contains = (window: { start: number; end: number }, pos: number) => window.start <= pos && pos <= window.end;

  // LAMA2 on the shipped data: 633 kb long, and a top hit 96 bp inside its start, outside the middle 500 kb.
  const lama2: CoarseGeneAnnotation = { gene_name: "LAMA2", gene_id: null, chrom: "6", start_pos: 128_883_138, end_pos: 129_516_566 };
  // EPHA7: 180 kb, and a top hit 516 kb upstream of it.
  const epha7: CoarseGeneAnnotation = { gene_name: "EPHA7", gene_id: null, chrom: "6", start_pos: 93_240_020, end_pos: 93_419_687 };

  it("opens the middle of a long gene when the variant is inside it, and says only that", async () => {
    const result = await open(lama2, "6:129200000:A:G");
    expect(result.status === "ready" && result.cut).toEqual({ reason: "gene", moved: false });
    expect(result.status === "ready" && contains(result.window, 129_200_000)).toBe(true);
    expect(result.status === "ready" && result.window).toEqual({ chrom: "6", start: 128_949_852, end: 129_449_851 });
  });

  it("moves the window to the variant when the middle of a long gene does not reach it", async () => {
    const loader = load();
    const result = await open(lama2, "6:128883234:A:G", loader);
    expect(result.status === "ready" && result.cut).toEqual({ reason: "gene", moved: true });
    expect(result.status === "ready" && contains(result.window, 128_883_234)).toBe(true);
    // The variant is not on the window's very edge, and the window is still the plot's width.
    expect(result.status === "ready" && result.window.start).toBeLessThanOrEqual(128_883_234 - 25_000);
    expect(result.status === "ready" && spanOf(result.window)).toBe(MAX_REGION_SPAN);
    // The rows are read for the window that is shown, not the one that was first computed.
    const [, , asked] = loader.mock.calls[0] as unknown as [string, string, { start: number; end: number }];
    expect(asked).toEqual(result.status === "ready" ? result.window : null);
  });

  it("keeps a variant in view when it is too far from a gene that is not long, and says that instead", async () => {
    const result = await open(epha7, "6:92723826:T:C");
    expect(result.status === "ready" && result.cut).toEqual({ reason: "variant", moved: true });
    expect(result.status === "ready" && contains(result.window, 92_723_826)).toBe(true);
    expect(result.status === "ready" && spanOf(result.window)).toBe(MAX_REGION_SPAN);
    expect(result.status === "ready" && result.initialFocus).toBe("6:92723826:T:C");
  });

  it("does not move anything when nothing was named, or when the variant is on another chromosome", async () => {
    const nothing = await open(lama2, null);
    expect(nothing.status === "ready" && nothing.cut).toEqual({ reason: "gene", moved: false });
    const elsewhere = await open(lama2, "7:128883234:A:G");
    expect(elsewhere.status === "ready" && elsewhere.cut).toEqual({ reason: "gene", moved: false });
    expect(elsewhere.status === "ready" && elsewhere.window).toEqual({ chrom: "6", start: 128_949_852, end: 129_449_851 });
  });

  it("has no cut when the gene and the variant fit", async () => {
    const result = await open(hbb, "11:5400000:C:T");
    expect(result.status === "ready" && result.cut).toBeNull();
  });
});

describe("widenToInclude", () => {
  const gene = { chrom: "11", start: 5_225_465, end: 5_229_395 };

  it("leaves a gene alone when the variant is inside it, absent, or on another chromosome", () => {
    expect(widenToInclude(gene, "11:5226943:C:T")).toBe(gene);
    expect(widenToInclude(gene, null)).toBe(gene);
    expect(widenToInclude(gene, "12:5400000:C:T")).toBe(gene);
    expect(widenToInclude(gene, "not a variant")).toBe(gene);
  });

  it("reaches a variant past the end by the gene's own 1%, as the old include= did", () => {
    // 3,930 bp long: 1% is 39.3, so the end is ceil(5,400,000 + 39.3).
    expect(widenToInclude(gene, "11:5400000:C:T")).toEqual({ chrom: "11", start: 5_225_465, end: 5_400_040 });
  });

  it("reaches a variant before the start", () => {
    expect(widenToInclude(gene, "11:5100000:C:T")).toEqual({ chrom: "11", start: 5_099_960, end: 5_229_395 });
  });

  it("never goes below the start of the chromosome or past its end", () => {
    expect(widenToInclude({ chrom: "11", start: 20, end: 4_000 }, "11:1:C:T").start).toBe(1);
    const length = 135_086_622; // GRCh38 chr11
    expect(widenToInclude({ chrom: "11", start: length - 500_000, end: length - 10_000 }, `11:${length}:C:T`, "GRCh38").end).toBe(length);
  });
});

describe("loadGeneRegional with a focus outside the gene", () => {
  type Loader = Parameters<typeof loadGeneRegional>[1];

  it("opens a window that contains the variant, and passes the focus on", async () => {
    const loader = vi.fn(async () => ({ status: "ready", response: ready() } as const));
    const result = await loadGeneRegional(
      { genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state: { trait: "hba1c", ancestry: "bangladesh", focus: "11:5400000:C:T" }, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" },
      loader as unknown as Loader,
    );
    expect(result.status === "ready" && result.window.start).toBeLessThanOrEqual(5_225_465);
    expect(result.status === "ready" && result.window.end).toBeGreaterThanOrEqual(5_400_000);
    expect(result.status === "ready" && result.initialFocus).toBe("11:5400000:C:T");
  });

  it("does not widen the window for a focus that belongs to another series", async () => {
    const loader = vi.fn(async () => ({ status: "ready", response: ready() } as const));
    const result = await loadGeneRegional(
      { genomeBuild: "GRCh38" as const, canonicalGeneName: "HBB", gene: hbb, rows, state: { trait: "nope", ancestry: "bangladesh", focus: "11:5400000:C:T" }, catalogSeries: catalog, ancestries: SAMPLE_LOOKUP, listing: "listed" },
      loader as unknown as Loader,
    );
    expect(result.status === "ready" && result.window).toEqual({ chrom: "11", start: 5125465, end: 5329395 });
  });
});
