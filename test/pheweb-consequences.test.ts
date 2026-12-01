import { LOCAL_DATASET } from "@/lib/datasets";
import { filteredResultSnapshot } from "@/lib/pheweb/result-snapshots";
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { NextRequest } from "next/server";

const sourceFile = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/pheweb/paths", () => ({
  getPhewebPaths: () => ({ root: path.dirname(sourceFile.path) }),
  assertSeriesReadable: () => ({ data: sourceFile.path, index: `${sourceFile.path}.tbi` }),
}));
vi.mock("@/lib/pheweb/catalog", async () => {
  const { SAMPLE_ANCESTRIES } = await import("@/lib/ancestry-fixtures");
  return {
  getCatalog: () => ({ releaseId: "consequence-test", releaseKind: "live_fingerprint", ancestries: SAMPLE_ANCESTRIES }),
  phenocodeFor: () => "annotated-series",
}; });
vi.mock("@/lib/pheweb/queries", async () => {
  const { SAMPLE_LOOKUP } = await import("@/lib/ancestry-fixtures");
  return { getReleaseId: () => "consequence-test", getAncestries: () => SAMPLE_LOOKUP };
});

import { filteredManhattanSource, getSeriesScan } from "@/lib/pheweb/plots";
import { manhattanSourceFrom } from "@/lib/pheweb/series-scan";
import { loadFilteredManhattanWorkspace } from "@/features/visualizations-next/phenotype/server";
import { phenotypeDataExportDefinitions } from "@/features/visualizations-next/export/toolbar-actions";
import { GET } from "@/app/api/visualizations/phenotype/export/route";
import type { SeriesVariantEvidenceResult } from "@/lib/pheweb/tabix";
import type { ConsequenceCategory } from "@/lib/consequences";
import plotContract from "@/lib/plots/contracts/plot-contract.json";

type Row = { pos: number; consequence: string | null; pval: string; alt?: string; af?: string };
const rows: Row[] = [
  { pos: 100, consequence: "stop_gained", pval: "1e-8" },
  { pos: 150_100, consequence: "intron_variant", pval: "1e-10" },
  { pos: 300_100, consequence: "frameshift_variant", pval: "2e-8", alt: "AC", af: "0.025" },
  { pos: 600_100, consequence: "missense_variant", pval: "1e-9" },
  { pos: 900_100, consequence: "synonymous_variant", pval: "1e-12" },
  { pos: 1_200_100, consequence: "unknown_term", pval: "1e-11" },
  { pos: 1_500_100, consequence: null, pval: "1e-12", af: "NA" },
  ...Array.from({ length: 600 }, (_, index) => ({
    pos: 2_000_000 + index, consequence: "missense_variant", pval: "0.5",
  })),
];

const directories: string[] = [];
async function fixture(values = rows, annotated = true) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb-consequences-"));
  directories.push(directory);
  sourceFile.path = path.join(directory, "series.gz");
  vi.stubEnv("PHEWEB_SCAN_CACHE_DIR", path.join(directory, "cache"));
  // Deliberately reordered, with legacy gene/SE names: annotations must be read by header name.
  const columns = ["pval", "alt", "chrom", "pos", "ref", "genes", "rsids", "beta", "se", "af"];
  if (annotated) columns.unshift("consequence");
  const text = columns.join("\t") + "\n" + values.map((row) => {
    const fields: Record<string, string> = {
      consequence: row.consequence ?? "", pval: row.pval, alt: row.alt ?? "C",
      chrom: "1", pos: String(row.pos), ref: "A", genes: "GENE1", rsids: `rs${row.pos}`,
      beta: "0.1", se: "0.01", af: row.af ?? "0.02",
    };
    return columns.map((column) => fields[column]).join("\t");
  }).join("\n");
  await fs.writeFile(sourceFile.path, gzipSync(text));
}
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

async function filtered(preset = "all:all", category: ConsequenceCategory = "all") {
  const result = await filteredManhattanSource("TEST", "bangladesh", preset, category);
  if (!result) throw new Error("Fixture series should exist");
  return result;
}

describe("exact consequence-filtered Manhattan data", () => {
  it("recomputes peaks after excluding a stronger representative and a connecting variant", async () => {
    await fixture();
    const all = await filtered();
    expect(all.manhattan.peaks.some((point) => point.pos === 150_100)).toBe(true);
    const lof = await filtered("all:all", "lof");
    expect(lof.manhattan.peaks.map((point) => point.pos)).toEqual([100, 300_100]);
    expect(lof.manhattan.peaks.map((point) => point.significantInPeak)).toEqual([1, 1]);
    expect(lof.filter.counts).toMatchObject({ sourceVariants: 607, eligibleVariants: 2, excludedVariants: 605, eligibleDistinctLoci: 2 });
    expect(lof.manhattan.peaks.every((point) => point.consequence !== null)).toBe(true);
  });

  it("reconciles retained points and density while combining consequence, class, and exact MAF", async () => {
    await fixture();
    const result = await filtered("snv:custom:0.012:0.035", "nonsyn");
    const model = result.manhattan;
    expect(result.filter).toMatchObject({ consequenceCategory: "nonsyn", consequenceAvailable: true });
    expect(result.filter.counts).toMatchObject({ sourceVariants: 607, eligibleVariants: 602, sourceNullAfVariants: 1, eligibleNullAfVariants: 0 });
    expect(model.densityBins.reduce((sum, bin) => sum + bin.count, 0)
      + model.peaks.length + model.unbinned.length).toBe(602);
    expect(model.counts.binnedVariants).toBeGreaterThan(0);
    expect([...model.peaks, ...model.unbinned].every((point) => point.consequence === "stop_gained" || point.consequence === "missense_variant")).toBe(true);
    expect((await filtered("indel:0.01-0.05", "nonsyn")).filter.counts.eligibleVariants).toBe(1);
    expect((await filtered("all:custom:0.02:0.025", "lof")).filter.counts.eligibleVariants).toBe(1);
  });

  it("keeps annotation availability when MAF or consequence matches no rows", async () => {
    await fixture([{ pos: 100, consequence: "synonymous_variant", pval: "0.5" }]);
    const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: "TEST", ancestry: "bangladesh", preset: "all:custom:0.001:0.002", consequenceCategory: "lof", focus: null,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.filter.consequenceAvailable).toBe(true);
    expect(result.data.model.countReconciliation.tested).toBe(0);
    expect(result.data.model.points).toEqual([]);
  });

  it.each([false, true])("reports missing annotations (column present: %s) without a false empty result", async (annotated) => {
    await fixture([{ pos: 100, consequence: null, pval: "1e-8" }], annotated);
    expect((await filtered()).filter).toMatchObject({ consequenceAvailable: false, counts: { eligibleVariants: 1 } });
    const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
      trait: "TEST", ancestry: "bangladesh", preset: "all:all", consequenceCategory: "lof", focus: null,
    });
    expect(result).toMatchObject({ status: "unavailable", code: "source_not_supplied" });
  });

  it("keeps exact evidence only when the focused variant matches the consequence category", async () => {
    await fixture();
    for (const [pos, consequence, expected] of [[100, "stop_gained", "ready"], [600_100, "missense_variant", "ineligible"]] as const) {
      const variantId = `1:${pos}:A:C`;
      const evidence: SeriesVariantEvidenceResult = { status: "ready", data: {
        variant_id: variantId, chrom: "1", pos, ref: "A", alt: "C", pval: 1e-8,
        beta: 0.1, se: 0.01, af: 0.02, maf: 0.02, gene_name: "GENE1", consequence,
      } };
      const result = await loadFilteredManhattanWorkspace({ dataset: LOCAL_DATASET,
        trait: "TEST", ancestry: "bangladesh", preset: "all:all", consequenceCategory: "lof", focus: variantId,
      }, { filteredManhattanSource, seriesVariantEvidence: async () => evidence });
      expect(result.status).toBe("ready");
      if (result.status !== "ready") continue;
      expect(result.data.focusStatus.status).toBe(expected);
      expect(result.data.selectedEvidence?.consequence ?? null).toBe(expected === "ready" ? consequence : null);
      if (expected === "ineligible") expect(result.data.model.selectedPoint).toBeNull();
    }
  });

  it("does not reuse a scan from a different consequence category", async () => {
    await fixture();
    const all = await getSeriesScan("annotated-series");
    const lof = await getSeriesScan("annotated-series", undefined, "lof");
    const nonsyn = await getSeriesScan("annotated-series", undefined, "nonsyn");
    expect([all.total, lof.total, nonsyn.total]).toEqual([607, 2, 603]);
    expect(lof.annotatedVariants).toBe(606);
    expect(await getSeriesScan("annotated-series", undefined, "lof")).toBe(lof);
    expect(() => manhattanSourceFrom(all, {
      releaseId: "consequence-test", genomeBuild: "GRCh38", trait: "TEST", ancestry: "bangladesh", chromosomes: plotContract.chromosomes,
    }, "all:all", "lof")).toThrow(/matching source rows/);
  });
});

describe("consequence-filtered exports", () => {
  it("exports the same LOF rows and filenames in CSV, TSV and JSON", async () => {
    await fixture();
    const definitions = phenotypeDataExportDefinitions({
      family: "filtered-manhattan", snapshotId: filteredResultSnapshot(LOCAL_DATASET, await filtered("all:all", "lof")).snapshotId,
      releaseId: "consequence-test", trait: "TEST", ancestry: "bangladesh", afFilterPreset: "all:all", consequenceCategory: "lof",
    });
    for (const definition of definitions.filter((item) => new URL(item.href, "http://localhost").searchParams.get("scope") === "displayed_subset")) {
      const response = await GET(new NextRequest(new URL(definition.href, "http://localhost")));
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Disposition")).toContain(definition.filename);
      const format = new URL(definition.href, "http://localhost").searchParams.get("format");
      if (format === "json") {
        const payload = await response.json();
        expect(payload.rows.map((row: { variant_id: string }) => row.variant_id)).toEqual(["1:100:A:C", "1:300100:A:AC"]);
        expect(payload.metadata.normalizedState.csq).toBe("lof");
        expect(payload.metadata.scientificParameters).toMatchObject({ consequenceCategory: "lof", consequenceAvailable: true });
      } else {
        const text = await response.text();
        expect(text).toContain("stop_gained");
        expect(text).toContain("frameshift_variant");
        expect(text).not.toContain("missense_variant");
        expect(text.trim().split("\n")).toHaveLength(3);
      }
    }
  });

  it("exports aggregate bins whose counts match the selected consequence filter", async () => {
    await fixture();
    const definition = phenotypeDataExportDefinitions({
      family: "filtered-manhattan", snapshotId: filteredResultSnapshot(LOCAL_DATASET, await filtered("all:all", "nonsyn")).snapshotId,
      releaseId: "consequence-test", trait: "TEST", ancestry: "bangladesh", afFilterPreset: "all:all", consequenceCategory: "nonsyn",
    }).find((item) => new URL(item.href, "http://localhost").searchParams.get("scope") === "aggregate_bins" && item.href.includes("format=json"))!;
    const response = await GET(new NextRequest(new URL(definition.href, "http://localhost")));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.metadata.normalizedState.csq).toBe("nonsyn");
    expect(payload.metadata.scientificParameters.counts.eligibleVariants).toBe(603);
    expect(payload.rows.reduce((sum: number, row: { count: number }) => sum + row.count, 0))
      .toBe(payload.metadata.visualization.counts.aggregated);
  });

  it("reports unavailable annotations instead of exporting an unfiltered substitute", async () => {
    await fixture([{ pos: 100, consequence: null, pval: "1e-8" }], false);
    const definition = phenotypeDataExportDefinitions({
      family: "filtered-manhattan", releaseId: "consequence-test", trait: "TEST", ancestry: "bangladesh", afFilterPreset: "all:all", consequenceCategory: "lof",
    })[0];
    const response = await GET(new NextRequest(new URL(definition.href, "http://localhost")));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "source_unavailable" });
  });
});
