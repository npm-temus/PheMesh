import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { gzipSync, gunzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { LOCAL_DATASET } from "@/lib/datasets";
import { openFullSeries, fullSeriesDownloadLinks } from "@/lib/pheweb/full-series";
import { handleFullSeriesExport } from "@/server/handlers/full-series-export";

let directory = "";
const file = () => path.join(directory, "trait.gz");
vi.mock("@/lib/pheweb/catalog", () => ({ phenocodeFor: (trait: string, ancestry: string) => trait === "trait" && ancestry === "group" ? "trait" : null }));
vi.mock("@/lib/pheweb/paths", () => ({
  getPhewebPaths: () => ({ root: directory }),
  seriesFiles: () => ({ data: file(), index: `${file()}.tbi` }),
  localReleaseIdentity: () => ({ releaseId: "live-test", releaseKind: "live_fingerprint" }),
}));
vi.mock("@/lib/pheweb/local-dataset", () => ({ getLocalDataset: () => LOCAL_DATASET }));
const rows = "chrom\tpos\tref\talt\tpval\n1\t100\tA\tG\t1e-12\n1\t200\tC\tT\t0.8\n";
const source = gzipSync(rows);
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), "pheweb-full-series-")); await writeFile(file(), source); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
const dependencies = (overrides = {}) => ({ enabled: () => true, open: (trait: string, ancestry: string) => openFullSeries(trait, ancestry, LOCAL_DATASET), ...overrides });
async function request(format = "gz", overrides: Record<string, string> = {}) {
  const links = await fullSeriesDownloadLinks("trait", "group");
  const params = new URLSearchParams({ trait: "trait", ancestry: "group", file: links!.seriesId, format, ...overrides });
  return new NextRequest(`http://localhost/api/visualizations/series/export?${params}`);
}

describe("full supplied association series", () => {
  it("downloads the entire compressed source and a matching honest live-file manifest", async () => {
    const req = await request();
    const response = await handleFullSeriesExport(req, dependencies());
    expect(response.status).toBe(200);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body).toEqual(source);
    expect(gunzipSync(body).toString()).toBe(rows);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBe(String(source.length));
    const manifestResponse = await handleFullSeriesExport(await request("json"), dependencies());
    expect(await manifestResponse.json()).toMatchObject({ scope: "complete_supplied_series", sha256: null, consistency: "live_file", bytes: source.length, seriesId: response.headers.get("x-pheweb-series-identity") });
  });

  it("rejects changed source bytes independently of any plot snapshot", async () => {
    const req = await request();
    await writeFile(file(), gzipSync(rows + "1\t999\tA\tT\t0.7\n"));
    const response = await handleFullSeriesExport(req, dependencies());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "source_changed" });
  });

  it("refuses a changed file identity rather than reopening a replacement path", async () => {
    const req = await request();
    const opened = await openFullSeries("trait", "group", LOCAL_DATASET);
    await rm(file());
    await writeFile(file(), gzipSync("different path version"));
    const response = await handleFullSeriesExport(req, dependencies({ open: async () => opened }));
    expect(response.status).toBe(409);
  });

  it("detects in-place mutation rather than returning a complete-looking mixed stream", async () => {
    await writeFile(file(), gzipSync(randomBytes(400_000)));
    const req = await request();
    const response = await handleFullSeriesExport(req, dependencies());
    const reader = response.body!.getReader();
    expect((await reader.read()).value!.length).toBeLessThanOrEqual(64 * 1024);
    await writeFile(file(), gzipSync(rows + "changed in place"));
    await expect((async () => { while (!(await reader.read()).done) { /* Drain until mutation is detected. */ } })()).rejects.toThrow();
  });

  it("does not open data for export-disabled requests", async () => {
    const opener = vi.fn();
    expect((await handleFullSeriesExport(await request(), dependencies({ enabled: () => false, open: opener }))).status).toBe(404);
    expect(opener).not.toHaveBeenCalled();
  });

  it("closes the source on cancellation and rejects arbitrary file paths", async () => {
    const req = await request();
    const opened = await openFullSeries("trait", "group", LOCAL_DATASET);
    const close = vi.spyOn(opened!.handle, "close");
    const response = await handleFullSeriesExport(req, dependencies({ open: async () => opened }));
    await response.body!.cancel();
    expect(close).toHaveBeenCalledOnce();
    const opener = vi.fn();
    expect((await handleFullSeriesExport(await request("gz", { file: "../../secret" }), dependencies({ open: opener }))).status).toBe(400);
    expect(opener).not.toHaveBeenCalled();
  });

  it("closes the handle and returns 499 without unhandled rejection when aborted during open or assertUnchanged", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      const links = await fullSeriesDownloadLinks("trait", "group");
      const params = new URLSearchParams({ trait: "trait", ancestry: "group", file: links!.seriesId, format: "gz" });

      const abortDuringOpen = new AbortController();
      const openReq = new NextRequest(`http://localhost/api/visualizations/series/export?${params}`, { signal: abortDuringOpen.signal });
      const opened1 = await openFullSeries("trait", "group", LOCAL_DATASET);
      const close1 = vi.spyOn(opened1!.handle, "close");
      const res1 = await handleFullSeriesExport(openReq, dependencies({
        open: async () => {
          abortDuringOpen.abort();
          return opened1;
        },
      }));
      expect(res1.status).toBe(499);
      expect(await res1.json()).toEqual({ error: "cancelled" });
      expect(close1).toHaveBeenCalledOnce();

      const abortDuringAssert = new AbortController();
      const assertReq = new NextRequest(`http://localhost/api/visualizations/series/export?${params}`, { signal: abortDuringAssert.signal });
      const opened2 = await openFullSeries("trait", "group", LOCAL_DATASET);
      const close2 = vi.spyOn(opened2!.handle, "close");
      const res2 = await handleFullSeriesExport(assertReq, dependencies({
        open: async () => ({
          ...opened2!,
          assertUnchanged: async () => {
            abortDuringAssert.abort();
          },
        }),
      }));
      expect(res2.status).toBe(499);
      expect(await res2.json()).toEqual({ error: "cancelled" });
      expect(close2).toHaveBeenCalledOnce();

      const abortDuringRead = new AbortController();
      const readReq = new NextRequest(`http://localhost/api/visualizations/series/export?${params}`, { signal: abortDuringRead.signal });
      const opened3 = await openFullSeries("trait", "group", LOCAL_DATASET);
      let resolveRead!: (value: { bytesRead: number; buffer: Uint8Array }) => void;
      let markReadStarted!: () => void;
      const readStarted = new Promise<void>((resolve) => { markReadStarted = resolve; });
      const close3 = vi.spyOn(opened3!.handle, "close").mockImplementationOnce(async () => {
        throw new Error("close failed on abort");
      });
      const fakeHandle = Object.assign(Object.create(Object.getPrototypeOf(opened3!.handle)), opened3!.handle, {
        close: close3,
        read: (buffer: Uint8Array) => {
          markReadStarted();
          return new Promise<{ bytesRead: number; buffer: Uint8Array }>((resolve) => {
            resolveRead = (value) => resolve({ ...value, buffer });
          });
        },
      });
      const res3 = await handleFullSeriesExport(readReq, dependencies({
        open: async () => ({ ...opened3!, handle: fakeHandle }),
      }));
      const reader = res3.body!.getReader();
      const reading = reader.read();
      const expectedAbort = expect(reading).rejects.toThrow(/Download cancelled/i);
      await readStarted;
      abortDuringRead.abort();
      resolveRead({ bytesRead: 4, buffer: new Uint8Array(4) });
      await expectedAbort;
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(close3).toHaveBeenCalledOnce();
      await opened3!.handle.close().catch(() => undefined);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
