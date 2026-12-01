import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExportMetadata } from "@/features/visualizations-next/export-metadata";

const mocks = vi.hoisted(() => ({
  announce: vi.fn(),
  createClient: vi.fn(),
  downloadBlob: vi.fn(),
  cancel: vi.fn(),
  renderCanvasPng: vi.fn(),
  renderVectorSvg: vi.fn(),
}));

vi.mock("@/features/visualizations-next/export/download-client", () => ({
  announceVisualizationExport: (...args: unknown[]) => mocks.announce(...args),
  createExportDownloadClient: (...args: unknown[]) => mocks.createClient(...args),
}));
vi.mock("@/features/visualizations-next/export/canvas-export", () => ({
  renderCanvasPng: (...args: unknown[]) => mocks.renderCanvasPng(...args),
}));
vi.mock("@/features/visualizations-next/export/svg-export", () => ({
  renderVectorSvg: (...args: unknown[]) => mocks.renderVectorSvg(...args),
}));

import {
  canvasPngExportAction,
  phenotypeDataExportDefinitions,
  regionDataExportDefinitions,
  routeExportActions,
  vectorPngExportAction,
  vectorSvgExportAction,
} from "@/features/visualizations-next/export/toolbar-actions";
import { EXPORT_FILENAME_STEM_MAX_LENGTH, boundExportFilenameStem, exportFilenamePart } from "@/features/visualizations-next/export/filename";
import { getDataset } from "@/lib/datasets";

const metadata = { render: { width: 640, height: 480 } } as unknown as ExportMetadata;

let stageId = 0;

function stage(withCanvas = true, withSvg = true): string {
  const rootId = `stage-${++stageId}`;
  document.body.innerHTML = `<div data-visualization-workspace><div id="${rootId}">${
    withCanvas ? "<canvas></canvas>" : ""
  }${withSvg ? '<svg xmlns="http://www.w3.org/2000/svg"></svg>' : ""}</div></div>`;
  return rootId;
}

/** Let every already-resolved dynamic import and promise chain settle. */
async function drain(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const actions = [
  {
    name: "canvasPngExportAction",
    renderer: mocks.renderCanvasPng,
    build: (rootId: string, filename: string) =>
      canvasPngExportAction({ label: "Canvas PNG", rootId, metadata, filename, scale: 2 }),
    breakStage: () => stage(false, true),
  },
  {
    name: "vectorSvgExportAction",
    renderer: mocks.renderVectorSvg,
    build: (rootId: string, filename: string) =>
      vectorSvgExportAction({ label: "Vector SVG", rootId, metadata, filename }),
    breakStage: () => stage(true, false),
  },
  {
    name: "vectorPngExportAction",
    renderer: mocks.renderCanvasPng,
    build: (rootId: string, filename: string) =>
      vectorPngExportAction({ label: "Vector PNG", rootId, metadata, filename, scale: 1 }),
    breakStage: () => stage(true, false),
  },
] as const;

describe.each(actions)("$name", ({ renderer, build, breakStage }) => {
  beforeEach(() => {
    mocks.createClient.mockImplementation(() => ({
      download: vi.fn(),
      downloadBlob: (...args: unknown[]) => mocks.downloadBlob(...args),
      cancel: () => mocks.cancel(),
    }));
    mocks.downloadBlob.mockImplementation(async () => "downloaded");
    mocks.renderCanvasPng.mockImplementation(async () => new Blob(["png"]));
    mocks.renderVectorSvg.mockImplementation(async () => new Blob(["svg"]));
  });

  it("cancels the in-flight client, announces preparation, then downloads the blob", async () => {
    const action = build(stage(), "only.bin");
    action.onSelect();
    await vi.waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalledTimes(1));
    expect(mocks.cancel).toHaveBeenCalled();
    expect(mocks.announce).toHaveBeenCalledWith(
      `Preparing ${action.label}.`,
      document.querySelector("[data-visualization-workspace]"),
    );
    expect(renderer).toHaveBeenCalledTimes(1);
    expect(mocks.downloadBlob).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "only.bin" }),
    );
  });

  it("announces its own failure when the stage is unavailable", async () => {
    const action = build(breakStage(), "broken.bin");
    action.onSelect();
    await vi.waitFor(() =>
      expect(mocks.announce).toHaveBeenCalledWith(`${action.label} failed.`, expect.anything()),
    );
    expect(mocks.downloadBlob).not.toHaveBeenCalled();
  });

  it("leaves a download-client failure to the download client", async () => {
    mocks.downloadBlob.mockRejectedValueOnce(new Error("download failed"));
    const action = build(stage(), "failing.bin");
    action.onSelect();
    await vi.waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalledTimes(1));
    await drain();
    expect(mocks.announce).not.toHaveBeenCalledWith(`${action.label} failed.`, expect.anything());
  });

  it("drops a run superseded while its own blob was still rendering", async () => {
    let release: ((blob: Blob) => void) | null = null;
    renderer.mockImplementationOnce(
      () => new Promise<Blob>((resolve) => {
        release = resolve;
      }),
    );
    build(stage(), "superseded.bin").onSelect();
    await vi.waitFor(() => expect(release).not.toBeNull());

    // A second run claims the generation while the first is stuck in its renderer.
    build(stage(), "winner.bin").onSelect();
    release!(new Blob(["stale"]));
    await vi.waitFor(() =>
      expect(mocks.downloadBlob).toHaveBeenCalledWith(
        expect.objectContaining({ filename: "winner.bin" }),
      ),
    );
    await drain();

    expect(mocks.downloadBlob).toHaveBeenCalledTimes(1);
    expect(mocks.downloadBlob).not.toHaveBeenCalledWith(
      expect.objectContaining({ filename: "superseded.bin" }),
    );
  });
});

describe("toolbar-actions hardening and regressions", () => {
  beforeEach(() => {
    mocks.createClient.mockImplementation(() => ({
      download: vi.fn(),
      downloadBlob: (...args: unknown[]) => mocks.downloadBlob(...args),
      cancel: () => mocks.cancel(),
    }));
    mocks.downloadBlob.mockImplementation(async () => "downloaded");
    mocks.renderCanvasPng.mockImplementation(async () => new Blob(["png"]));
  });

  it("hardens client filename parts and enforces the 145-char stem budget", () => {
    expect(exportFilenamePart("..foo..bar")).toBe("foo-bar");
    expect(exportFilenamePart("___lead")).toBe("lead");
    expect(exportFilenamePart("...")).toBe("export");
    expect(exportFilenamePart("")).toBe("export");

    const longTrait = "trait_".repeat(40);
    const longAncestry = "population-subgroup-".repeat(12);
    const defs = phenotypeDataExportDefinitions({
      family: "filtered-manhattan",
      releaseId: "rel-1",
      trait: longTrait,
      ancestry: longAncestry,
      afFilterPreset: "all:custom:0.001:0.05",
      consequenceCategory: "lof",
    });
    for (const def of defs) {
      const stem = def.filename.slice(0, def.filename.lastIndexOf("."));
      expect(stem.length).toBeLessThanOrEqual(EXPORT_FILENAME_STEM_MAX_LENGTH);
      expect(def.filename).not.toContain("..");
      expect(def.filename).toMatch(/^[A-Za-z0-9]/);
    }

    const regionDefs = regionDataExportDefinitions({
      releaseId: "rel-1",
      state: {
        trait: "..trait..",
        ancestry: "..unsafe..ancestry..",
        window: { chrom: "1", start: 1, end: 1000 },
        focus: null,
        sort: "position",
      },
    });
    expect(regionDefs[0].filename).toBe("trait-unsafe-ancestry-1-1-1000-region.csv");
    expect(boundExportFilenameStem("a".repeat(200)).length).toBeLessThanOrEqual(EXPORT_FILENAME_STEM_MAX_LENGTH);
  });

  it("passes dataset and snapshotId on genetic-correlations source_rows exports", () => {
    const dataset = getDataset("ukb-saige")!;
    const defs = phenotypeDataExportDefinitions({
      dataset,
      snapshotId: "snap-gc-1",
      family: "genetic-correlations",
      releaseId: "rel-1",
      trait: "bmi",
      ancestry: "study-cohort",
      filter: "",
      sort: "pValue",
      direction: "asc",
    });
    const sourceRowCsv = defs.find((def) => def.href.includes("scope=source_rows"));
    expect(sourceRowCsv).toBeDefined();
    expect(sourceRowCsv!.href).toContain(`/api/datasets/${dataset.id}/`);
    expect(new URL(sourceRowCsv!.href, "http://localhost").searchParams.get("snapshot")).toBe("snap-gc-1");
  });

  it("resets consequenceCategory to all on public summary exports", () => {
    const dataset = getDataset("ukb-saige")!;
    const defs = phenotypeDataExportDefinitions({
      dataset,
      snapshotId: "snap-pub-1",
      family: "filtered-manhattan",
      releaseId: "rel-1",
      trait: "height",
      ancestry: "study-cohort",
      afFilterPreset: "snv:0.01-0.05",
      consequenceCategory: "lof",
    });
    expect(defs).toHaveLength(6);
    for (const def of defs) {
      const params = new URL(def.href, "http://localhost").searchParams;
      expect(params.get("afFilterPreset")).toBe("all:all");
      expect(params.has("csq")).toBe(false);
    }
  });

  it("clears the temporary canvas backing store after vectorPngExportAction completes or fails", async () => {
    let capturedCanvas: HTMLCanvasElement | null = null;
    mocks.renderCanvasPng.mockImplementationOnce(async ({ canvas }: { canvas: HTMLCanvasElement }) => {
      capturedCanvas = canvas;
      expect(canvas.width).toBe(640);
      expect(canvas.height).toBe(480);
      return new Blob(["png"]);
    });

    const action = vectorPngExportAction({ label: "Vector PNG", rootId: stage(false, true), metadata, filename: "vec.png", scale: 2 });
    action.onSelect();
    await vi.waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalledTimes(1));
    expect(capturedCanvas).not.toBeNull();
    expect(capturedCanvas!.width).toBe(0);
    expect(capturedCanvas!.height).toBe(0);
  });

  it("evicts rejected downloadClient promises so subsequent exports can recover", async () => {
    const rootId = stage();
    const workspace = document.querySelector("[data-visualization-workspace]")!;
    mocks.createClient.mockImplementationOnce(() => {
      throw new Error("transient init failure");
    });

    const first = canvasPngExportAction({ label: "Canvas PNG", rootId, metadata, filename: "first.png", scale: 2 });
    first.onSelect(workspace);
    await vi.waitFor(() =>
      expect(mocks.announce).toHaveBeenCalledWith("Canvas PNG failed.", workspace),
    );

    const second = canvasPngExportAction({ label: "Canvas PNG", rootId, metadata, filename: "second.png", scale: 2 });
    second.onSelect(workspace);
    await vi.waitFor(() =>
      expect(mocks.downloadBlob).toHaveBeenCalledWith(expect.objectContaining({ filename: "second.png" })),
    );
  });

  it("announces initialization failures in routeExportActions assertively and recovers on retry", async () => {
    stage();
    const workspace = document.querySelector("[data-visualization-workspace]")!;
    const download = vi.fn().mockResolvedValue("downloaded");
    mocks.createClient
      .mockImplementationOnce(() => {
        throw new Error("download client init failed");
      })
      .mockImplementation(() => ({
        download,
        downloadBlob: (...args: unknown[]) => mocks.downloadBlob(...args),
        cancel: () => mocks.cancel(),
      }));

    const [csv] = routeExportActions([
      { label: "Results · CSV", href: "/api/visualizations/phewas/export?format=csv", filename: "results.csv" },
    ]);

    csv.onSelect(workspace);
    await vi.waitFor(() =>
      expect(mocks.announce).toHaveBeenCalledWith(
        "Results · CSV failed.",
        workspace,
        { politeness: "assertive", isError: true },
      ),
    );
    expect(download).not.toHaveBeenCalled();

    csv.onSelect(workspace);
    await vi.waitFor(() =>
      expect(download).toHaveBeenCalledWith({
        url: "/api/visualizations/phewas/export?format=csv",
        filename: "results.csv",
      }),
    );
  });

  it("leaves client.download failures in routeExportActions to the download client", async () => {
    stage();
    const workspace = document.querySelector("[data-visualization-workspace]")!;
    const download = vi.fn().mockRejectedValueOnce(new Error("HTTP 503"));
    mocks.createClient.mockImplementation(() => ({
      download,
      downloadBlob: (...args: unknown[]) => mocks.downloadBlob(...args),
      cancel: () => mocks.cancel(),
    }));

    const [csv] = routeExportActions([
      { label: "Results · CSV", href: "/api/visualizations/phewas/export?format=csv", filename: "results.csv" },
    ]);

    csv.onSelect(workspace);
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    await drain();
    expect(mocks.announce).not.toHaveBeenCalledWith("Results · CSV failed.", workspace, expect.anything());
  });
});
