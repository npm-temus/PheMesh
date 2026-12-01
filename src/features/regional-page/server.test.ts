import { InvalidSourceFrequency } from "@/lib/association-filters/frequency";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { LOCAL_DATASET } from "@/lib/datasets";
import { describe, expect, it, vi } from "vitest";
import type { RegionGene } from "@/features/regional-page/contracts";
import { PORTAL_SOURCE_LABEL } from "@/features/regional-page/sources";
import {
  linksToGenePage,
  loadGeneModel,
  loadRegionContext,
  loadRegionLd,
  loadRegionRows,
  toRow,
  type ContextDeps,
  type LdDeps,
  type RowsDeps,
} from "@/features/regional-page/server";
import { resolveGene } from "@/lib/pheweb/genes";
import { SeriesRowLimitError, type SeriesRow } from "@/lib/pheweb/tabix";

/* The real gene list is a 20,000-line file; `linksToGenePage` is tested against what `resolveGene` answers. */
vi.mock("@/lib/pheweb/genes", () => ({ resolveGene: vi.fn(), genesInWindow: vi.fn(() => []) }));

const window = { chrom: "11", start: 5_026_943, end: 5_426_943 };

const seriesRow = (pos: number, ref: string, alt: string, pval = 1e-5, extra: Partial<SeriesRow> = {}): SeriesRow => ({
  variantId: `11:${pos}:${ref}:${alt}`,
  chrom: "11",
  pos,
  ref,
  alt,
  rsids: [],
  nearestGenes: [],
  consequence: null,
  pval,
  beta: 0.1,
  se: 0.01,
  af: 0.2,
  maf: 0.2,
  ...extra,
});

const rowsDeps = (rows: readonly SeriesRow[] | null, overrides: Partial<RowsDeps> = {}): RowsDeps => ({
  hasSeries: () => true,
  readRows: vi.fn(async () => rows),
  releaseId: () => "release-1",
  ...overrides,
});

describe("toRow", () => {
  it("sends the source AF to the regional table and plot even when it exceeds 0.5", () => {
    expect(toRow(seriesRow(1, "A", "G", 0.5, { af: 0.8, maf: 0.2 }))[6]).toBe(0.8);
  });

  it("keeps the first gene and first rsid, and the p of exactly zero", () => {
    expect(toRow(seriesRow(5226943, "C", "T", 0, { nearestGenes: ["HBB", "HBD"], rsids: ["rs33950507", "rs1"] }))).toEqual([
      5226943, "C", "T", 0, 0.1, 0.01, 0.2, "HBB", "rs33950507",
    ]);
  });

  it("carries nulls through as nulls", () => {
    expect(toRow(seriesRow(1, "A", "G", 0.5, { beta: null, se: null, af: null, maf: null }))).toEqual([1, "A", "G", 0.5, null, null, null, null, null]);
  });
});

describe("loadRegionRows", () => {
  it("answers the rows of the window, compactly, with the release they came from", async () => {
    const deps = rowsDeps([seriesRow(100, "A", "G"), seriesRow(200, "C", "T")]);
    const outcome = await loadRegionRows("t", "bangladesh", window, deps);
    expect(outcome).toMatchObject({ status: "ready", response: { status: "ready", count: 2, trait: "t", ancestry: "bangladesh", window, releaseId: "release-1" } });
    expect(outcome.status === "ready" && outcome.response.rows[1]).toEqual([200, "C", "T", 1e-5, 0.1, 0.01, 0.2, null, null]);
    expect(deps.readRows).toHaveBeenCalledWith("t", "bangladesh", window);
  });

  it.each([new InvalidSourceFrequency(), new InvalidPublicData()])("fails closed for invalid regional source data", async (error) => {
    const deps = rowsDeps(null, { readRows: async () => { throw error; } });
    expect(await loadRegionRows("t", "bangladesh", window, deps)).toEqual({ status: "failed", code: "source_invalid" });
  });

  it("says empty for a window with no variants, which is an answer and not an error", async () => {
    expect(await loadRegionRows("t", "bangladesh", window, rowsDeps([]))).toMatchObject({ status: "empty", response: { count: 0, rows: [] } });
  });

  it("refuses a window past the region limit before it reads anything", async () => {
    const deps = rowsDeps([]);
    expect(await loadRegionRows("t", "bangladesh", { chrom: "11", start: 1, end: 600_000 }, deps)).toEqual({ status: "failed", code: "region_too_wide" });
    expect(deps.readRows).not.toHaveBeenCalled();
  });

  it("tells a series that was not analysed from a window with nothing in it", async () => {
    expect(await loadRegionRows("t", "bangladesh", window, rowsDeps([], { hasSeries: () => false }))).toEqual({ status: "failed", code: "series_missing" });
    expect(await loadRegionRows("t", "bangladesh", window, rowsDeps(null))).toEqual({ status: "failed", code: "series_missing" });
  });

  it("refuses a window too dense to draw", async () => {
    const dense = Array.from({ length: 200_001 }, (_, i) => seriesRow(i + 1, "A", "G"));
    expect(await loadRegionRows("t", "bangladesh", window, rowsDeps(dense))).toEqual({ status: "failed", code: "density_limit_exceeded" });
  });

  it("names an unreadable release, and does not leak any other error to the reader, though it logs it for the operator", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const noRelease = Object.assign(new Error("PheWeb data is not readable"), { code: "NO_VALID_RELEASE" });
    expect(await loadRegionRows("t", "bangladesh", window, rowsDeps(null, { readRows: async () => { throw noRelease; } }))).toEqual({ status: "failed", code: "no_valid_release" });
    expect(log).not.toHaveBeenCalled();
    const unknown = new Error("EACCES /secret/path");
    expect(await loadRegionRows("t", "bangladesh", window, rowsDeps(null, { readRows: async () => { throw unknown; } }))).toEqual({ status: "failed", code: "unknown_failure" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[region]"), unknown);
    log.mockRestore();
  });

  it("maps PublicSourceError and SeriesRowLimitError without logging them as 500s", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await loadRegionRows("t", "bangladesh", window, rowsDeps(null, { readRows: async () => { throw new PublicSourceError("not_found", "missing"); } })),
    ).toEqual({ status: "failed", code: "series_missing" });
    expect(
      await loadRegionRows("t", "bangladesh", window, rowsDeps(null, { readRows: async () => { throw new PublicSourceError("unavailable", "upstream 503"); } })),
    ).toEqual({ status: "failed", code: "source_unavailable" });
    expect(
      await loadRegionRows("t", "bangladesh", window, rowsDeps(null, { readRows: async () => { throw new SeriesRowLimitError(200_000); } })),
    ).toEqual({ status: "failed", code: "density_limit_exceeded" });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("loadRegionContext", () => {
  const hbb: RegionGene = { id: "ENSG1", name: "HBB", type: "protein_coding", start: 5225464, end: 5229395, strand: "-", exons: [[5225464, 5225726]], transcriptId: "ENST1", linked: false };
  const local: RegionGene = { id: "ENSG1", name: "HBB", type: null, start: 5225465, end: 5229395, strand: null, exons: [], transcriptId: null, linked: true };
  const deps = (overrides: Partial<ContextDeps> = {}): ContextDeps => ({
    genes: async () => ({ status: "ok", value: [hbb] }),
    recomb: async () => ({ status: "ok", value: { pos: [1, 2], rate: [0.1, 0.2] } }),
    catalog: async () => ({ status: "ok", value: [{ pos: 5, rsid: "rs5", trait: "T", logP: 9, count: 1 }] }),
    localGenes: () => [local],
    hasGenePage: () => true,
    ...overrides,
  });

  it("reports each layer with the portal as its source, for the window on the plot's own grid that covers what was asked", async () => {
    const context = await loadRegionContext( LOCAL_DATASET,window, deps());
    expect(context.window).toEqual({ chrom: "11", start: 5_020_000, end: 5_430_000 });
    expect(context.genes).toMatchObject({ status: "ok", source: "LocusZoom portal (University of Michigan)", value: [{ ...hbb, linked: true }] });
    expect(context.recomb).toMatchObject({ status: "ok", value: { pos: [1, 2] } });
    expect(context.catalog).toMatchObject({ status: "ok" });
  });

  it("marks a portal gene linked only when this app has a page for it", async () => {
    const other: RegionGene = { ...hbb, name: "AC104389.6" };
    const context = await loadRegionContext( LOCAL_DATASET,window, deps({
      genes: async () => ({ status: "ok", value: [hbb, other] }),
      hasGenePage: (gene) => gene.name === "HBB",
    }));
    expect(context.genes.status === "ok" && context.genes.value.map((gene) => [gene.name, gene.linked])).toEqual([["HBB", true], ["AC104389.6", false]]);
  });

  it("asks the portal for the snapped window, so views a few bases apart are one request, not two", async () => {
    const genes = vi.fn<ContextDeps["genes"]>(async () => ({ status: "ok", value: [hbb] }));
    const d = deps({ genes });
    const a = await loadRegionContext( LOCAL_DATASET,{ chrom: "11", start: 5_026_943, end: 5_426_943 }, d);
    const b = await loadRegionContext( LOCAL_DATASET,{ chrom: "11", start: 5_020_001, end: 5_429_999 }, d);
    expect(genes.mock.calls.map(([w]) => w)).toEqual([a.window, b.window]);
    expect(a.window).toEqual(b.window);
    expect(a.window).toEqual({ chrom: "11", start: 5_020_000, end: 5_430_000 });
  });

  it("never snaps below base 1 or past the end of the chromosome", async () => {
    const edge = await loadRegionContext( LOCAL_DATASET,{ chrom: "11", start: 3, end: 20_000 }, deps());
    expect(edge.window).toEqual({ chrom: "11", start: 1, end: 20_000 });
    const last = await loadRegionContext( LOCAL_DATASET,{ chrom: "11", start: 135_000_001, end: 135_086_000 }, deps());
    expect(last.window.end).toBe(135_086_622);
  });

  it("draws the gene track from the local list when the portal's models are unreachable, and says so", async () => {
    const context = await loadRegionContext( LOCAL_DATASET,window, deps({ genes: async () => ({ status: "unavailable", reason: "timeout" }) }));
    expect(context.genes).toMatchObject({ status: "fallback", source: "Local gene list", value: [local] });
    expect(context.genes.status === "fallback" && context.genes.note).toMatch(/could not be reached/);
  });

  it("words the fallback differently when the operator switched the portal off", async () => {
    const context = await loadRegionContext( LOCAL_DATASET,window, deps({ genes: async () => ({ status: "unavailable", reason: "disabled" }) }));
    expect(context.genes.status === "fallback" && context.genes.note).toMatch(/switched off/);
  });

  it("leaves a layer with no local answer unavailable, and lets the rest stand", async () => {
    const context = await loadRegionContext( LOCAL_DATASET,window, deps({
      genes: async () => ({ status: "unavailable", reason: "network" }),
      localGenes: () => [],
      recomb: async () => ({ status: "unavailable", reason: "http" }),
    }));
    expect(context.genes).toEqual({ status: "unavailable", reason: "network" });
    expect(context.recomb).toEqual({ status: "unavailable", reason: "http" });
    expect(context.catalog.status).toBe("ok");
  });

  it("serves public context without consulting the protected local gene catalog", async () => {
    const localGenes = vi.fn(() => [local]);
    const hasGenePage = vi.fn(() => true);
    const publicDataset = { ...LOCAL_DATASET, id: "public-test", source: "public" as const, publicApi: "pheweb1" as const, genomeBuild: "GRCh37" as const };
    const context = await loadRegionContext(publicDataset, window, deps({ localGenes, hasGenePage }));
    expect(context.genes).toMatchObject({ status: "ok", genomeBuild: "GRCh37", value: [{ linked: false }] });
    expect(localGenes).not.toHaveBeenCalled();
    expect(hasGenePage).not.toHaveBeenCalled();
    const failed = await loadRegionContext(publicDataset, window, deps({ localGenes, genes: async () => ({ status: "unavailable", reason: "timeout" }) }));
    expect(failed.genes).toEqual({ status: "unavailable", reason: "timeout" });
    expect(localGenes).not.toHaveBeenCalled();
  });

  it("survives an unreadable local gene list", async () => {
    const context = await loadRegionContext( LOCAL_DATASET,window, deps({ genes: async () => ({ status: "unavailable", reason: "network" }), localGenes: () => { throw new Error("ENOENT"); } }));
    expect(context.genes).toEqual({ status: "unavailable", reason: "network" });
  });
});

describe("loadRegionLd", () => {
  const rows = [seriesRow(5226943, "C", "T", 0), seriesRow(5226800, "A", "G"), seriesRow(5226900, "T", "C")];
  const rowOutcome = { status: "ready" as const, response: { status: "ready" as const, trait: "t", ancestry: "bangladesh" as const, window, count: 3, rows: rows.map(toRow), releaseId: "r" } };
  const ldDeps = (ld: LdDeps["ld"]): LdDeps => ({ rows: async () => rowOutcome, ld });
  const input = { dataset: LOCAL_DATASET, trait: "t", ancestry: "bangladesh" as const, window, ref: "11:5226943:C:T", pop: "SAS" as const };

  it("joins the panel's r² onto the rows and reports how many matched", async () => {
    const ld = vi.fn(async () => ({
      status: "ok" as const,
      value: { panel: "1000G-FRZ09", columns: { variant2: ["11:5226800_A/G", "11:5226900_C/T"], position2: [5226800, 5226900], correlation: [0.91, 0.02] } },
    }));
    const outcome = await loadRegionLd(input, ldDeps(ld));
    expect(outcome).toEqual({
      status: "ok",
      response: {
        status: "ready", ref: "11:5226943:C:T", pop: "SAS", panel: "1000G-FRZ09", genomeBuild: "GRCh38", source: PORTAL_SOURCE_LABEL, matched: 3, total: 3,
        // The reference is 1 to itself. The third row is T>C where the panel says C/T; equal-length SNV
        // orientation flips still match the swapped panel entry.
        entries: [[5226943, "C", "T", 1], [5226800, "A", "G", 0.91], [5226900, "T", "C", 0.02]],
      },
    });
    expect(ld).toHaveBeenCalledWith({ window, pop: "SAS", build: "GRCh38", panelVariants: ["11:5226943_C/T", "11:5226943_T/C"] });
  });

  it("asks for an indel reference as it is and never as its twin, which is another variant", async () => {
    const ld = vi.fn(async () => ({ status: "empty" as const }));
    await loadRegionLd({ ...input, ref: "11:5226943:TCGTCCC:T" }, ldDeps(ld));
    expect(ld).toHaveBeenCalledWith({ window, pop: "SAS", build: "GRCh38", panelVariants: ["11:5226943_TCGTCCC/T"] });
    await loadRegionLd({ ...input, ref: "11:5226943:AC:GT" }, ldDeps(ld));
    expect(ld).toHaveBeenLastCalledWith({ window, pop: "SAS", build: "GRCh38", panelVariants: ["11:5226943_AC/GT", "11:5226943_GT/AC"] });
  });

  it("uses the public study assembly and supplied rows for LD", async () => {
    const ld = vi.fn(async () => ({ status: "empty" as const }));
    const publicDataset = { ...LOCAL_DATASET, source: "public" as const, publicApi: "pheweb1" as const, genomeBuild: "GRCh37" as const };
    const outcome = await loadRegionLd({ ...input, dataset: publicDataset }, ldDeps(ld));
    expect(outcome).toMatchObject({ status: "ok", response: { reason: "ref_not_in_panel" } });
    expect(ld).toHaveBeenCalledWith(expect.objectContaining({ build: "GRCh37" }));
  });

  it("says the reference is not in the panel", async () => {
    expect(await loadRegionLd(input, ldDeps(async () => ({ status: "empty" })))).toEqual({
      status: "ok", response: { status: "unavailable", ref: input.ref, pop: "SAS", reason: "ref_not_in_panel" },
    });
  });

  it("says the service is unavailable, or switched off, and does not call the outage a missing variant", async () => {
    const down = await loadRegionLd(input, ldDeps(async () => ({ status: "unavailable", reason: "timeout" })));
    expect(down).toEqual({ status: "ok", response: { status: "unavailable", ref: input.ref, pop: "SAS", reason: "service_unavailable" } });
    const off = await loadRegionLd(input, ldDeps(async () => ({ status: "unavailable", reason: "disabled" })));
    expect(off).toEqual({ status: "ok", response: { status: "unavailable", ref: input.ref, pop: "SAS", reason: "disabled" } });
  });

  it("asks nothing of the LD server for a reference outside the window", async () => {
    const ld = vi.fn();
    const outcome = await loadRegionLd({ ...input, ref: "11:9000000:C:T" }, ldDeps(ld));
    expect(outcome).toMatchObject({ status: "ok", response: { status: "unavailable", reason: "ref_not_in_window" } });
    expect(ld).not.toHaveBeenCalled();
  });

  it("refuses a reference that is not a variant of this window's chromosome", async () => {
    const ld = vi.fn();
    for (const ref of ["rs33950507", "12:5226943:C:T", "11:5226943:C:*", ""]) {
      expect(await loadRegionLd({ ...input, ref }, ldDeps(ld))).toEqual({ status: "failed", code: "invalid_reference" });
    }
    expect(ld).not.toHaveBeenCalled();
  });

  it("passes a failure to read the rows through", async () => {
    const deps: LdDeps = { rows: async () => ({ status: "failed", code: "series_missing" }), ld: vi.fn() };
    expect(await loadRegionLd(input, deps)).toEqual({ status: "failed", code: "series_missing" });
    expect(deps.ld).not.toHaveBeenCalled();
  });
});

describe("loadGeneModel", () => {
  const hbb = { name: "HBB", chrom: "11", start: 5_225_465, end: 5_229_395, id: "ENSG00000244734" };
  const portalGene = (name: string, id: string | null, extra: Partial<RegionGene> = {}): RegionGene => ({
    id, name, type: "protein_coding", start: 5_225_464, end: 5_229_395, strand: "-", exons: [[5_225_464, 5_226_000], [5_226_576, 5_226_800]], transcriptId: "ENST00000335295.4", linked: false, ...extra,
  });
  const deps = (genes: RegionGene[] | "down", reason: "timeout" | "disabled" = "timeout") => ({
    genes: vi.fn(async () => (genes === "down" ? ({ status: "unavailable", reason } as const) : ({ status: "ok", value: genes } as const))),
  });

  it("asks the portal for the gene's own span, and answers the gene with its model and where it came from", async () => {
    const d = deps([portalGene("HBD", "ENSG00000223609.6"), portalGene("HBB", "ENSG00000244734.4")]);
    const outcome = await loadGeneModel(hbb, d);
    expect(d.genes).toHaveBeenCalledWith({ chrom: "11", start: 5_225_465, end: 5_229_395 });
    expect(outcome).toMatchObject({ status: "ok", gene: { name: "HBB", strand: "-", transcriptId: "ENST00000335295.4" }, source: "LocusZoom portal (University of Michigan)" });
  });

  it("picks the gene by symbol before anything else, so a neighbour that overlaps it is not mistaken for it", async () => {
    const outcome = await loadGeneModel(hbb, deps([portalGene("HBG1", "ENSG00000244734.9"), portalGene("HBB", "ENSG00000000001.1")]));
    expect(outcome.status === "ok" && outcome.gene.name).toBe("HBB");
  });

  it("falls back to the Ensembl id, which the portal versions and the local list does not, when the symbol differs", async () => {
    const outcome = await loadGeneModel(hbb, deps([portalGene("HBB-RENAMED", "ENSG00000244734.4")]));
    expect(outcome.status === "ok" && outcome.gene.name).toBe("HBB-RENAMED");
  });

  it("says the portal has no such gene, which is an answer, when it returns others but not this one", async () => {
    expect(await loadGeneModel(hbb, deps([portalGene("OTHER", "ENSG00000000002.1")]))).toEqual({ status: "absent" });
    expect(await loadGeneModel({ ...hbb, id: null }, deps([portalGene("OTHER", null)]))).toEqual({ status: "absent" });
    expect(await loadGeneModel(hbb, deps([]))).toEqual({ status: "absent" });
  });

  it("says it could not ask, and why, when the portal is down or switched off, which is not an answer", async () => {
    expect(await loadGeneModel(hbb, deps("down", "timeout"))).toEqual({ status: "unavailable", reason: "timeout" });
    expect(await loadGeneModel(hbb, deps("down", "disabled"))).toEqual({ status: "unavailable", reason: "disabled" });
  });

  it("fails closed without querying the portal when genome build is explicitly null, and propagates an explicit build", async () => {
    const d = deps([portalGene("HBB", "ENSG00000244734.4")]);
    expect(await loadGeneModel({ ...hbb, build: null }, d)).toEqual({ status: "unavailable", reason: "disabled" });
    expect(await loadGeneModel(hbb, { ...d, build: null })).toEqual({ status: "unavailable", reason: "disabled" });
    expect(d.genes).not.toHaveBeenCalled();

    const outcome = await loadGeneModel({ ...hbb, build: "GRCh37" }, d);
    expect(d.genes).toHaveBeenCalledWith({ chrom: "11", start: 5_225_465, end: 5_229_395 }, "GRCh37");
    expect(outcome).toMatchObject({ status: "ok", genomeBuild: "GRCh37", gene: { name: "HBB" } });
  });
});

describe("linksToGenePage", () => {
  const gene = (name: string, start: number, end: number): RegionGene => ({ id: null, name, type: null, start, end, strand: null, exons: [], transcriptId: null, linked: false });
  const resolves = (found: { name: string; chrom: string; start: number; end: number } | null, resolvedFrom: string | null = null) =>
    vi.mocked(resolveGene).mockReturnValueOnce(found === null ? null : { gene: { geneId: null, ...found }, resolvedFrom, alternatives: [] });

  it("links a gene whose own symbol is a page here, on the same chromosome and where the portal puts it", () => {
    resolves({ name: "HBB", chrom: "11", start: 5_225_465, end: 5_229_395 });
    expect(linksToGenePage(gene("HBB", 5_225_464, 5_229_395), "11")).toBe(true);
  });

  it("does not link a name that is only an ALIAS here, which opens a different gene", () => {
    // `MICE` is a symbol in the portal's list and an alias of CASP14, on chromosome 19, in this one.
    resolves({ name: "CASP14", chrom: "19", start: 15_000_000, end: 15_010_000 }, "MICE");
    expect(linksToGenePage(gene("MICE", 30_000_000, 30_001_000), "6")).toBe(false);
  });

  it("does not link a same-named gene on another chromosome, or elsewhere on this one", () => {
    resolves({ name: "X1", chrom: "7", start: 100, end: 900 });
    expect(linksToGenePage(gene("X1", 100, 900), "11")).toBe(false);
    resolves({ name: "X1", chrom: "11", start: 100, end: 900 });
    expect(linksToGenePage(gene("X1", 50_000, 60_000), "11")).toBe(false);
  });

  it("does not link a name with no page, or when the gene list cannot be read", () => {
    resolves(null);
    expect(linksToGenePage(gene("AC104389.6", 1, 2), "11")).toBe(false);
    vi.mocked(resolveGene).mockImplementationOnce(() => { throw new Error("ENOENT"); });
    expect(linksToGenePage(gene("HBB", 1, 2), "11")).toBe(false);
  });
});
