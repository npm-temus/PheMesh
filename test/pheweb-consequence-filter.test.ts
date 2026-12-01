import { LOCAL_DATASET } from "@/lib/datasets";
import { filteredResultSnapshot } from "@/lib/pheweb/result-snapshots";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { NextRequest } from "next/server";

const fixture = vi.hoisted(() => ({ file: "", header: "", rows: [] as string[], commented: false }));
vi.mock("@/lib/pheweb/paths", () => ({
  getPhewebPaths: () => ({ root: path.dirname(fixture.file) }),
  assertSeriesReadable: () => ({ data: fixture.file, index: fixture.file + ".tbi" }),
}));
vi.mock("@/lib/pheweb/catalog", async () => {
  const { SAMPLE_ANCESTRIES } = await import("@/lib/ancestry-fixtures");
  return {
  getCatalog: () => ({ releaseId: "consequence-test", releaseKind: "live_fingerprint", ancestries: SAMPLE_ANCESTRIES }),
  phenocodeFor: () => "fixture",
  mafFromAf: (af: number | null) => af === null ? null : Math.min(af, 1 - af),
}; });
vi.mock("@/lib/pheweb/queries", async () => {
  const { SAMPLE_LOOKUP } = await import("@/lib/ancestry-fixtures");
  return { getReleaseId: () => "consequence-test", getAncestries: () => SAMPLE_LOOKUP };
});
vi.mock("@gmod/tabix", () => ({
  TabixIndexedFile: class {
    async getHeader() { return fixture.commented ? "#" + fixture.header : ""; }
    async getSkippedLines() { return fixture.commented ? [] : [fixture.header]; }
    async getLines(chrom: string, start: number, end: number, line: (value: string) => void) {
      for (const row of fixture.rows) {
        const fields = row.split("\t");
        const pos = Number(fields[1]);
        if (fields[0] === chrom && pos > start && pos <= end) line(row);
      }
    }
    clearChunkCache() {}
  },
}));

import { filteredManhattanSource } from "@/lib/pheweb/plots";
import { seriesVariantEvidence } from "@/lib/pheweb/tabix";
import { loadFilteredManhattanWorkspace, normalizePhenotypePageSearchParams } from "@/features/visualizations-next/phenotype/server";
import { GET } from "@/app/api/visualizations/phenotype/export/route";
import { parseDecodedVariantId } from "@/lib/variants";
import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import { buildPhenotypeExportHref } from "@/features/visualizations-next/export/toolbar-actions";

let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb-consequences-"));
  vi.stubEnv("PHEWEB_SCAN_CACHE_DIR", path.join(directory, "cache"));
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.scan-scheduler.v5"));
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.tabix"));
  fixture.commented = false;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(directory, { recursive: true, force: true });
});

async function writeFixture(annotated = true, synonymousOnly = false, annotationOverride?: string) {
  // Insert consequence and reorder the other columns to expose positional parsing bugs.
  const columns = ["chrom", "pos", "ref", "alt", ...(annotated ? ["consequence"] : []), "af", "nearest_genes", "rsids", "pval", "sebeta", "beta"];
  const row = (pos: number, consequence: string, pval = "0.5", af = "0.02", alt = "C") => {
    const values: Record<string, string> = {
      chrom: "1", pos: String(pos), ref: "A", alt, consequence: annotationOverride ?? (synonymousOnly ? "synonymous_variant" : consequence),
      af, nearest_genes: "GENE", rsids: "rs" + pos, pval, sebeta: "0.01", beta: "0.1",
    };
    return columns.map((column) => values[column]).join("\t");
  };
  fixture.header = columns.join("\t");
  fixture.rows = [
    row(100, "stop_gained", "1e-9"),
    row(150_000, "synonymous_variant", "1e-10", "0.02", "G"),
    row(300_000, "frameshift_variant", "5e-8", "0.98", "T"),
    row(400_000, "missense_variant", "1e-8", "0.002", "AC"),
    row(500_000, "stop_gained", "1e-7", "NA", "AT"),
    row(550_000, "unknown", "1e-5", "0.02", "AG"),
    row(600_000, "", "1e-5", "0.2", "G"),
    row(650_000, ".", "1e-5", "0.2", "T"),
    ...Array.from({ length: 600 }, (_, i) => row(900_000 + i, "stop_gained")),
  ];
  fixture.file = path.join(directory, "series.gz");
  await fs.writeFile(fixture.file, gzipSync([fixture.header, ...fixture.rows].join("\n")));
  await fs.writeFile(`${fixture.file}.tbi`, "fixture index identity");
}

describe("consequence-filtered Manhattan sources", () => {
  it("refreshes cached exact readers when annotations arrive in a replaced source", async () => {
    const variant = parseDecodedVariantId("1:400000:A:AC")!;
    await writeFixture(false);
    expect(await seriesVariantEvidence("test", "bangladesh", variant)).toMatchObject({ status: "ready", data: { consequence: null, af: 0.002, maf: null } });
    await writeFixture();
    expect(await seriesVariantEvidence("test", "bangladesh", variant)).toMatchObject({ status: "ready", data: { consequence: "missense_variant", af: 0.002, maf: null, pval: 1e-8 } });
    expect(await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET, trait: "test", ancestry: "bangladesh", preset: "all:all", consequenceCategory: "nonsyn", focus: "1:400000:A:AC" })).toMatchObject({ status: "ready", data: { filter: { consequenceAvailable: true }, focusStatus: { status: "ready" } } });
  });
  it("keeps narrower filters unavailable when the annotation column is entirely empty", async () => {
    await writeFixture(true, false, "NA");
    const all = (await filteredManhattanSource("test", "bangladesh", "all:all"))!;
    expect(all.filter).toMatchObject({ consequenceAvailable: false, counts: { eligibleVariants: 608 } });
    await expect(filteredManhattanSource("test", "bangladesh", "all:all", "nonsyn")).rejects.toMatchObject({ code: "CONSEQUENCE_ANNOTATIONS_UNAVAILABLE" });
  });
  it("filters before density, point retention, and peak detection, with exact counts", async () => {
    await writeFixture();
    const all = (await filteredManhattanSource("test", "bangladesh", "all:all"))!;
    const lof = (await filteredManhattanSource("test", "bangladesh", "all:all", "lof"))!;
    const nonsyn = (await filteredManhattanSource("test", "bangladesh", "all:all", "nonsyn"))!;
    expect(all.filter).toMatchObject({ consequenceCategory: "all", consequenceAvailable: true });
    expect(all.filter.counts.eligibleVariants).toBe(608);
    expect(lof.filter.counts).toMatchObject({ sourceVariants: 608, eligibleVariants: 603, excludedVariants: 5, eligibleDistinctLoci: 603, sourceNullAfVariants: 1, eligibleNullAfVariants: 1 });
    expect(nonsyn.filter.counts.eligibleVariants).toBe(604);
    // Removing the synonymous bridge separates two connected peaks.
    expect(all.manhattan.peaks).toHaveLength(1);
    expect(lof.manhattan.peaks).toHaveLength(2);
    for (const source of [lof, nonsyn]) {
      const partition = source.manhattan.densityBins.reduce((sum, bin) => sum + bin.count, 0)
        + source.manhattan.peaks.length + source.manhattan.unbinned.length;
      expect(partition).toBe(source.filter.counts.eligibleVariants);
      expect(source.manhattan.densityBins.length).toBeGreaterThan(0);
      expect(() => buildManhattanModel(source.manhattan, { focus: null })).not.toThrow();
      expect([...source.manhattan.peaks, ...source.manhattan.unbinned].every((point) => point.consequence !== null)).toBe(true);
    }
  });

  it("combines consequence, variant class, fixed MAF, and exact custom MAF", async () => {
    await writeFixture();
    const snv = (await filteredManhattanSource("test", "bangladesh", "snv:all", "lof"))!;
    expect(snv.filter.counts.eligibleVariants).toBe(602);
    expect(snv.filter.counts.eligibleNullAfVariants).toBe(0);
    const fixed = (await filteredManhattanSource("test", "bangladesh", "indel:0-0.005", "nonsyn"))!;
    expect(fixed.filter.counts.eligibleVariants).toBe(1);
    const custom = (await filteredManhattanSource("test", "bangladesh", "snv:custom:0.01:0.03", "lof"))!;
    expect(custom.filter.counts).toMatchObject({ sourceVariants: 608, eligibleVariants: 601, eligibleNullAfVariants: 0 });
  });

  it("distinguishes missing annotations from annotated data with no matching consequences", async () => {
    await writeFixture(false);
    const all = (await filteredManhattanSource("test", "bangladesh", "all:all"))!;
    expect(all.filter.consequenceAvailable).toBe(false);
    const input = { dataset: LOCAL_DATASET, trait: "test", ancestry: "bangladesh" as const, preset: "all:all" as const, focus: null, consequenceCategory: "lof" as const };
    expect(await loadFilteredManhattanWorkspace(input)).toMatchObject({ status: "unavailable", code: "source_not_supplied" });
    await writeFixture(true, true);
    const empty = (await filteredManhattanSource("test", "bangladesh", "all:all", "lof"))!;
    expect(empty.filter.consequenceAvailable).toBe(true);
    expect(empty.filter.counts.eligibleVariants).toBe(0);
    expect(() => buildManhattanModel(empty.manhattan, { focus: null })).not.toThrow();
    expect(await loadFilteredManhattanWorkspace(input)).toMatchObject({ status: "ready", data: { filter: { counts: { eligibleVariants: 0 } } } });
  });

  it.each([false, true])("reads exact annotated evidence from a commented=%s header", async (commented) => {
    await writeFixture();
    fixture.commented = commented;
    const exact = await seriesVariantEvidence("test", "bangladesh", parseDecodedVariantId("1:400000:A:AC")!);
    expect(exact).toMatchObject({ status: "ready", data: { consequence: "missense_variant", pval: 1e-8, af: 0.002, maf: null, beta: 0.1, se: 0.01 } });
    const input = { dataset: LOCAL_DATASET, trait: "test", ancestry: "bangladesh" as const, preset: "all:all" as const, focus: "1:400000:A:AC" };
    expect(await loadFilteredManhattanWorkspace({ ...input, consequenceCategory: "nonsyn" })).toMatchObject({ status: "ready", data: { focusStatus: { status: "ready" }, selectedEvidence: { consequence: "missense_variant" } } });
    expect(await loadFilteredManhattanWorkspace({ ...input, consequenceCategory: "lof" })).toMatchObject({ status: "ready", data: { focusStatus: { status: "ineligible" }, selectedEvidence: null, model: { selectedPoint: null } } });
  });

  it("normalizes URL state while retaining exact MAF and consequence choice", () => {
    expect(normalizePhenotypePageSearchParams({ csq: "lof", afFilterPreset: "snv:custom:0.01:0.03" })).toEqual({ focus: null, filterPreset: "snv:custom:0.01:0.03", consequenceCategory: "lof", frequencyNotice: null });
    expect(normalizePhenotypePageSearchParams({}).consequenceCategory).toBe("all");
  });
});

describe("consequence-filtered exports", () => {
  const exportUrl = async (format: "json" | "csv" | "tsv", scope: "displayed_subset" | "aggregate_bins" = "displayed_subset") => {
    const source = await filteredManhattanSource("test", "bangladesh", "all:all", "lof").catch(() => null);
    const snapshotId = source ? filteredResultSnapshot(LOCAL_DATASET, source).snapshotId : "source-unavailable";
    return "http://localhost" + buildPhenotypeExportHref({ family: "filtered-manhattan", snapshotId, releaseId: "consequence-test", trait: "test", ancestry: "bangladesh", afFilterPreset: "all:all", consequenceCategory: "lof", format, scope });
  };

  it.each(["json", "csv", "tsv"] as const)("exports the same eligible rows and consequence metadata as the plot in %s", async (format) => {
    await writeFixture();
    const source = (await filteredManhattanSource("test", "bangladesh", "all:all", "lof"))!;
    const response = await GET(new NextRequest(await exportUrl(format)));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toContain("-lof-");
    const body = await response.text();
    expect(body).toContain("stop_gained");
    expect(body).not.toContain("missense_variant");
    expect(body).not.toContain("synonymous_variant");
    if (format === "json") {
      const payload = JSON.parse(body);
      expect(payload.metadata.normalizedState.csq).toBe("lof");
      expect(payload.metadata.scientificParameters.consequenceCategory).toBe("lof");
      expect(payload.rows).toHaveLength(source.manhattan.peaks.length + source.manhattan.unbinned.length);
      expect(payload.metadata.scientificParameters.counts.eligibleVariants).toBe(603);
      expect(payload.metadata.visualization.provenance.sources).toEqual(expect.arrayContaining([
        expect.objectContaining({ sourceId: "local:series.gz", identityKind: "live_file", contentDigest: expect.stringMatching(/^[a-f0-9]{64}$/) }),
      ]));
    }
  });

  it("exports matching aggregate density counts", async () => {
    await writeFixture();
    const source = (await filteredManhattanSource("test", "bangladesh", "all:all", "lof"))!;
    const response = await GET(new NextRequest(await exportUrl("json", "aggregate_bins")));
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload.rows.reduce((sum: number, row: { count: number }) => sum + row.count, 0)).toBe(source.manhattan.counts.binnedVariants);
    expect(payload.metadata.normalizedState.csq).toBe("lof");
  });

  it("returns source_unavailable when annotations are missing", async () => {
    await writeFixture(false);
    const response = await GET(new NextRequest(await exportUrl("json")));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "source_unavailable" });
  });
});
