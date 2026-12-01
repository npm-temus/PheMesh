import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { getDataset } from "@/lib/datasets";
import { association } from "@/lib/pheweb/public-model";
import * as source from "@/lib/pheweb/public-source";
import { withPublicDataset } from "@/lib/pheweb/dataset-context";
import { loadFilteredManhattanWorkspace } from "@/features/visualizations-next/phenotype/server";
import { loadVariantPage } from "@/features/variant-page/server";
import { loadRegionRows } from "@/features/regional-page/server";
import { phenotypeDataExportDefinitions, regionDataExportDefinitions, phewasDataExportDefinitions } from "@/features/visualizations-next/export/toolbar-actions";
import { GET } from "@/app/api/datasets/[dataset]/[...resource]/route";
import { PublicSourceError } from "@/lib/pheweb/public-http";

vi.mock("@/lib/pheweb/public-source", async (original) => ({
  ...await original<typeof import("@/lib/pheweb/public-source")>(), publicPhenotypes: vi.fn(), publicManhattan: vi.fn(), publicQqSummary: vi.fn(), publicVariant: vi.fn(), publicRegion: vi.fn(),
}));
const dataset = getDataset("ukb-saige")!;
const identity = { chrom: "1", pos: 100, ref: "A", alt: "G" };
const raw = { ...identity, phenocode: "height", phenostring: "Height", test: "ADD-CONDTL", pval: 1e-10, num_peaks: 1, peak: true, af: 0.9, maf: 0.1, beta: 0.2, sebeta: 0.03, num_samples: 1234 };

beforeEach(() => {
  vi.stubEnv("PHEWEB_DATA_DIR", "/no-mounted-local-release");
  vi.stubEnv("EXPORTS_ENABLED", "true");
  vi.mocked(source.publicPhenotypes).mockResolvedValue([association(raw, true)]);
  vi.mocked(source.publicManhattan).mockResolvedValue({ variants: [association(raw)], bins: [{ chrom: "1", pos: 150, values: [2], extents: [[1, 3]] }] });
  vi.mocked(source.publicQqSummary).mockResolvedValue({ count: 1_000_000, lambda: 1 });
  vi.mocked(source.publicVariant).mockResolvedValue({ identity: association(identity), rows: [association(raw, true)] });
  vi.mocked(source.publicRegion).mockResolvedValue([association(raw)]);
});
afterEach(() => vi.unstubAllEnvs());

function ask(href: string, init?: { signal?: AbortSignal }) {
  const url = new URL(href, "http://localhost");
  const resource = url.pathname.split("/").slice(4);
  return GET(new NextRequest(url, init), { params: Promise.resolve({ dataset: dataset.id, resource }) });
}
async function plot() {
  const result = await withPublicDataset(dataset, ["pheno", "height", "study-cohort"], () => loadFilteredManhattanWorkspace({ dataset, trait: "height", ancestry: "study-cohort", preset: "all:all", focus: null }));
  if (result.status !== "ready") throw new Error(JSON.stringify(result));
  return result;
}

describe("public result exports", () => {
  it("exports reported points and actual source ranges with one snapshot and unknown counts", async () => {
    const ready = await plot();
    const definitions = phenotypeDataExportDefinitions({ dataset, snapshotId: ready.metadata.provenance.snapshotId, releaseId: ready.metadata.provenance.releaseId,
      family: "filtered-manhattan", trait: "height", ancestry: "study-cohort", afFilterPreset: "all:all" });
    expect(definitions).toHaveLength(6);
    expect(definitions.every((item) => item.href.startsWith(`/api/datasets/${dataset.id}/`))).toBe(true);
    const points = await ask(definitions[2].href);
    expect(points.status).toBe(200);
    const body = await points.json();
    expect(body.metadata.visualization.provenance).toMatchObject({ datasetId: dataset.id, snapshotId: ready.metadata.provenance.snapshotId });
    expect(body.rows[0]).toMatchObject({ variant_id: "1:100:A:G", af: 0.9, genome_build: "GRCh37", trait: "height", ancestry: "study-cohort" });
    const ranges = await ask(definitions[5].href);
    expect(ranges.status).toBe(200);
    const ranged = await ranges.json();
    expect(ranged.metadata.content.scope).toBe("source_rows");
    expect(ranged.metadata.visualization.counts.tested).toBeNull();
    expect(ranged.rows).toMatchObject([{ representation: "reported_q", q: 2, count: null }, { representation: "reported_extent", q_min: 1, q_max: 3, count: null }]);
  });

  it("marks truncated public Manhattan summaries honestly and reports complete coverage when all 22 autosomes are populated", async () => {
    // Default fixture only populates chr 1, simulating a truncated upstream summary.
    const partial = await plot();
    expect(partial.metadata.warnings.map((w) => w.code)).toContain("partial_genome_coverage");
    const partialDefs = phenotypeDataExportDefinitions({
      dataset,
      snapshotId: partial.metadata.provenance.snapshotId,
      releaseId: partial.metadata.provenance.releaseId,
      family: "filtered-manhattan",
      trait: "height",
      ancestry: "study-cohort",
      afFilterPreset: "all:all",
    });
    const partialRes = await ask(partialDefs[2].href);
    expect(partialRes.status).toBe(200);
    const partialBody = await partialRes.json();
    expect(partialBody.metadata.content.truncated).toBe(true);
    expect(partialBody.metadata.visualization.warnings.map((w: { code: string }) => w.code)).toContain("partial_genome_coverage");
    expect(partialBody.rows[0].coverage).toBe("partial_supplied_response");

    // Populate all 22 autosomes: export reports truncated: false and complete_supplied_response.
    vi.mocked(source.publicManhattan).mockResolvedValue({
      variants: [association(raw)],
      bins: Array.from({ length: 22 }, (_, i) => ({
        chrom: String(i + 1),
        pos: 1_500_000,
        values: [2],
        extents: [[1, 3]] as [number, number][],
      })),
    });
    const full = await plot();
    expect(full.metadata.warnings).toEqual([]);
    const fullDefs = phenotypeDataExportDefinitions({
      dataset,
      snapshotId: full.metadata.provenance.snapshotId,
      releaseId: full.metadata.provenance.releaseId,
      family: "filtered-manhattan",
      trait: "height",
      ancestry: "study-cohort",
      afFilterPreset: "all:all",
    });
    const fullRes = await ask(fullDefs[2].href);
    expect(fullRes.status).toBe(200);
    const fullBody = await fullRes.json();
    expect(fullBody.metadata.content.truncated).toBe(false);
    expect(fullBody.metadata.visualization.warnings).toEqual([]);
    expect(fullBody.rows[0].coverage).toBe("complete_supplied_response");

    // Reported public Manhattan points sort deterministically by chromosome order, position, ref, alt.
    vi.mocked(source.publicManhattan).mockResolvedValue({
      variants: [
        association({ ...raw, chrom: "10", pos: 200, ref: "A", alt: "T" }),
        association({ ...raw, chrom: "2", pos: 100, ref: "A", alt: "G" }),
        association({ ...raw, chrom: "10", pos: 200, ref: "A", alt: "C" }),
      ],
      bins: [],
    });
    const unsortedPlot = await plot();
    const sortedDefs = phenotypeDataExportDefinitions({
      dataset,
      snapshotId: unsortedPlot.metadata.provenance.snapshotId,
      releaseId: unsortedPlot.metadata.provenance.releaseId,
      family: "filtered-manhattan",
      trait: "height",
      ancestry: "study-cohort",
      afFilterPreset: "all:all",
    });
    const sortedRes = await ask(sortedDefs[2].href);
    expect(sortedRes.status).toBe(200);
    const sortedBody = await sortedRes.json();
    expect(sortedBody.rows.map((r: { variant_id: string }) => r.variant_id)).toEqual([
      "2:100:A:G",
      "10:200:A:C",
      "10:200:A:T",
    ]);
  });

  it("refuses changed plot evidence and legacy links instead of returning new data under an old snapshot", async () => {
    const ready = await plot();
    const [item] = phenotypeDataExportDefinitions({ dataset, snapshotId: ready.metadata.provenance.snapshotId, releaseId: ready.metadata.provenance.releaseId, family: "filtered-manhattan", trait: "height", ancestry: "study-cohort", afFilterPreset: "all:all" });
    vi.mocked(source.publicManhattan).mockResolvedValue({ variants: [association({ ...raw, pval: 1e-20 })], bins: [] });
    expect((await ask(item.href)).status).toBe(409);
    const legacy = new URL(item.href, "http://localhost"); legacy.searchParams.delete("snapshot");
    const response = await ask(legacy.href);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "snapshot_required" });
  });

  it.each([
    { test: "ADD", pval: 1e-10 },
    { test: "ADD-CONDTL", pval: 1e-20 },
    { test: "ADD-CONDTL", pval: 1e-10, beta: -0.2 },
  ])("rejects conflicting duplicate scientific/model rows instead of overwriting a point: %j", async (changed) => {
    vi.mocked(source.publicManhattan).mockResolvedValue({ variants: [association(raw), association({ ...raw, ...changed })], bins: [] });
    const result = await withPublicDataset(dataset, ["pheno", "height", "study-cohort"], () => loadFilteredManhattanWorkspace({ dataset, trait: "height", ancestry: "study-cohort", preset: "all:all", focus: null }));
    expect(result).toMatchObject({ status: "unavailable", code: "source_invalid" });
  });

  it("exports regional plot fields with source AF, source coverage and matching snapshot", async () => {
    const loaded = await withPublicDataset(dataset, ["api", "region", "association"], () => loadRegionRows("height", "study-cohort", { chrom: "1", start: 1, end: 200 }));
    if (loaded.status === "failed") throw new Error(loaded.code);
    const [definition] = regionDataExportDefinitions({ dataset, snapshotId: loaded.response.snapshotId, releaseId: loaded.response.releaseId,
      state: { trait: "height", ancestry: "study-cohort", window: loaded.response.window, focus: null, sort: "position" } });
    const response = await ask(definition.href.replace("format=csv", "format=json"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows[0]).toMatchObject({ af: 0.9, maf: 0.1, num_samples: 1234, variant_id: "1:100:A:G", coverage: "complete_supplied_response", export_scope: "source_rows" });
    expect(body.metadata.visualization.provenance.snapshotId).toBe(loaded.response.snapshotId);
    vi.mocked(source.publicRegion).mockResolvedValue([association({ ...raw, num_samples: 2345, consequence: "missense_variant" })]);
    expect((await ask(definition.href)).status).toBe(409);
  });

  it("exports PheWAS with source-specific metadata and retains each row's trait", async () => {
    const loaded = await withPublicDataset(dataset, ["variant", "1:100:A:G"], () => loadVariantPage(dataset, identity));
    if (loaded.status !== "ready") throw new Error(JSON.stringify(loaded));
    const definition = phewasDataExportDefinitions({ dataset, snapshotId: loaded.data.release.snapshotId, releaseId: loaded.data.release.releaseId, variantId: "1:100:A:G" })[2];
    const response = await ask(definition.href);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows).toMatchObject([{
      variant_id: "1:100:A:G",
      chrom: "1",
      pos: 100,
      ref: "A",
      alt: "G",
      trait: "height",
      ancestry: "study-cohort",
      af: 0.9,
      maf: 0.1,
      num_samples: 1234,
      num_cases: null,
      num_controls: null,
      source_test: "ADD-CONDTL",
    }]);
    expect(body.metadata.visualization.provenance.cohort).toBe(dataset.name);
    expect(body.metadata.visualization.provenance.sourceVersion).toBe("public-pheweb-api-v1");
  });

  it("enforces export policy before any source reads and rejects unsupported public full-series filters", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "false");
    const path = `/api/datasets/${dataset.id}/visualizations/phenotype/export?format=json`;
    expect((await ask(path)).status).toBe(404);
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
    vi.stubEnv("EXPORTS_ENABLED", "true");
    const response = await ask(`/api/datasets/${dataset.id}/visualizations/phenotype/export?family=filtered-manhattan&format=json&scope=displayed_subset&release=anything&snapshot=old&trait=height&ancestry=study-cohort&afFilterPreset=snv:all`);
    expect(response.status).toBe(422);
    expect(source.publicPhenotypes).not.toHaveBeenCalled();
  });

  it("maps upstream not_found to 404 result_not_found, uses regional floor/tie-breaking, and maps PheWAS validation errors to 422 source_invalid", async () => {
    vi.mocked(source.publicPhenotypes).mockRejectedValueOnce(new PublicSourceError("not_found", "Missing upstream"));
    const missing = await ask(`/api/datasets/${dataset.id}/visualizations/phenotype/export?family=filtered-manhattan&format=json&scope=displayed_subset&release=rel&snapshot=snap&trait=height&ancestry=study-cohort&afFilterPreset=all:all`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "result_not_found" });

    // Subnormal p-value triggers regional p_value_floor warning, and tied multi-allelic rows sort deterministically.
    vi.mocked(source.publicRegion).mockResolvedValue([
      association({ chrom: "1", pos: 100, ref: "A", alt: "T", pval: 5e-324 }),
      association({ chrom: "1", pos: 100, ref: "A", alt: "C", pval: 5e-324 }),
    ]);
    const loaded = await withPublicDataset(dataset, ["api", "region", "association"], () => loadRegionRows("height", "study-cohort", { chrom: "1", start: 1, end: 200 }));
    if (loaded.status === "failed") throw new Error(loaded.code);
    const [def] = regionDataExportDefinitions({
      dataset,
      snapshotId: loaded.response.snapshotId,
      releaseId: loaded.response.releaseId,
      state: { trait: "height", ancestry: "study-cohort", window: loaded.response.window, focus: null, sort: "pvalue" },
    });
    const regionRes = await ask(def.href.replace("format=csv", "format=json"));
    expect(regionRes.status).toBe(200);
    const regionBody = await regionRes.json();
    expect(regionBody.rows.map((r: { variant_id: string }) => r.variant_id)).toEqual(["1:100:A:C", "1:100:A:T"]);
    expect(regionBody.metadata.visualization.warnings.map((w: { code: string }) => w.code)).toContain("p_value_floor");

    // Validation error inside buildPhewasExactFamily maps to 422 source_invalid instead of 500.
    vi.mocked(source.publicVariant).mockResolvedValueOnce({
      identity: association(identity),
      rows: [association({ ...raw, pval: 1e-10 }, true)],
    });
    const loadedVar = await withPublicDataset(dataset, ["variant", "1:100:A:G"], () => loadVariantPage(dataset, identity));
    if (loadedVar.status !== "ready") throw new Error("expected ready");
    // Duplicate trait with invalid pval after snapshot check: trigger via duplicate traits in catalog? Better: pass duplicate traits that produce same snapshot?
    // Even simpler: mock publicVariant to return a NaN/out-of-range pval via bypassing association() so buildPhewasExactFamily rejects it!
    const badRow = { ...association(raw, true), pval: 2 };
    vi.mocked(source.publicVariant).mockResolvedValue({ identity: association(identity), rows: [badRow] });
    const badSnapshot = await withPublicDataset(dataset, ["variant", "1:100:A:G"], async () => {
      const { variantPhewasSource } = await import("@/lib/pheweb/phewas");
      const { phewasResultSnapshot } = await import("@/lib/pheweb/result-snapshots");
      const res = await variantPhewasSource("1", 100, "A", "G");
      if (res.status !== "ready") throw new Error("expected ready");
      return phewasResultSnapshot(dataset, res).snapshotId;
    });
    const phewasDef = phewasDataExportDefinitions({
      dataset, snapshotId: badSnapshot, releaseId: loadedVar.data.release.releaseId, variantId: "1:100:A:G",
    })[2];
    const invalidPhewas = await ask(phewasDef.href);
    expect(invalidPhewas.status).toBe(422);
    expect(await invalidPhewas.json()).toMatchObject({ code: "source_invalid" });
  });

  it("maps regional PublicSourceError unavailable to 503 with PRIVATE_NO_STORE and honours request.signal aborts", async () => {
    const regionHref = `/api/datasets/${dataset.id}/visualizations/region/export?format=json&scope=source_rows&release=rel&snapshot=snap&trait=height&ancestry=study-cohort&region=1:1-200`;

    vi.mocked(source.publicRegion).mockRejectedValueOnce(new PublicSourceError("unavailable", "upstream 503"));
    const unavailable = await ask(regionHref);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unavailable.headers.get("Vary")).toBe("Cookie");
    expect(unavailable.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await unavailable.json()).toMatchObject({ code: "source_unavailable" });

    // Mid-flight abort during publicRegion returns 499 cancelled cleanly.
    const controller = new AbortController();
    let releaseRegion: ((rows: ReturnType<typeof association>[]) => void) | null = null;
    vi.mocked(source.publicRegion).mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseRegion = resolve;
      }),
    );
    const pending = ask(regionHref, { signal: controller.signal });
    await vi.waitFor(() => expect(releaseRegion).not.toBeNull());
    controller.abort();
    const cancelled = await pending;
    expect(cancelled.status).toBe(499);
    expect(cancelled.headers.get("Cache-Control")).toBe("private, no-store");
    expect(cancelled.headers.get("Vary")).toBe("Cookie");
    expect(cancelled.headers.get("X-Content-Type-Options")).toBe("nosniff");
    releaseRegion!([]);

    // Upstream not_found 404 also carries PRIVATE_NO_STORE and nosniff.
    vi.mocked(source.publicPhenotypes).mockRejectedValueOnce(new PublicSourceError("not_found", "Missing"));
    const missing = await ask(regionHref);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Cache-Control")).toBe("private, no-store");
    expect(missing.headers.get("Vary")).toBe("Cookie");
    expect(missing.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
