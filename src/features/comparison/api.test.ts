import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getDataset } from "@/lib/datasets";
import { NoValidReleaseError } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { comparisonFixture } from "./test-fixtures";
const calls = vi.hoisted(() => ({ load: vi.fn(), enabled: true }));
vi.mock("@/lib/exports-enabled", () => ({ exportsEnabled: () => calls.enabled }));
vi.mock("./server", () => ({ loadComparison: calls.load }));
import { ComparisonValidationError, comparisonExportRows, handleComparisonExport, handleComparisonRequest } from "./api";
const dataset = getDataset("clsa")!;
const request = (extra = "&snapshot=snapshot-pair&format=csv", init?: { signal?: AbortSignal }) => new NextRequest(`https://example.test/api/datasets/clsa/comparison/export?mode=region&trait=t&left=group-a&right=group-b&region=1:1000-2000${extra}`, init);
const apiRequest = (extra = "", init?: { signal?: AbortSignal }) => new NextRequest(`https://example.test/api/datasets/clsa/comparison?mode=region&trait=t&left=group-a&right=group-b&region=1:1000-2000${extra}`, init);
beforeEach(() => { calls.enabled = true; calls.load.mockReset().mockResolvedValue(comparisonFixture()); });
describe("comparison API and exports", () => {
  it("guards disabled downloads before reading scientific data", async () => {
    calls.enabled = false;
    expect((await handleComparisonExport(request(), dataset)).status).toBe(404);
    expect(calls.load).not.toHaveBeenCalled();
  });
  it("rejects changed snapshots and requires explicit snapshot identity", async () => {
    expect((await handleComparisonExport(request("&snapshot=older&format=csv"), dataset)).status).toBe(409);
    expect((await handleComparisonExport(request("&format=csv"), dataset)).status).toBe(409);
    expect(calls.load).toHaveBeenCalledTimes(1);
  });
  it("includes both series, test models, snapshots and unavailable-panel reasons in delimited files", async () => {
    const fixture = comparisonFixture();
    fixture.panels = [fixture.panels[0], { ...fixture.panels[1], status: "unavailable", code: "source_unavailable" }];
    fixture.rows = fixture.rows.map((row) => ({ ...row, stats: [row.stats[0], null] }));
    calls.load.mockResolvedValue(fixture);
    const result = await handleComparisonExport(request(), dataset);
    expect(result.status).toBe(200);
    const text = await result.text();
    expect(text).toContain("left_snapshot,right_snapshot");
    expect(text).toContain("right_status,right_error");
    expect(text).toContain("source_unavailable");
    expect(text).toContain("ADD-CONDTL");
    expect(comparisonExportRows(fixture)[0]).toMatchObject({ left_supplied: true, right_supplied: false, right_p: null, right_error: "source_unavailable" });
  });
  it("refuses metadata-free empty CSV while keeping JSON provenance available", async () => {
    calls.load.mockResolvedValue({ ...comparisonFixture(), rows: [] });
    expect((await handleComparisonExport(request(), dataset)).status).toBe(422);
    const json = await handleComparisonExport(request("&snapshot=snapshot-pair&format=json"), dataset);
    expect(json.status).toBe(200);
    const payload = await json.json();
    expect(payload.rows).toEqual([]);
    expect(payload.metadata.snapshot.snapshotId).toBe("snapshot-pair");
  });
  it("rejects a malformed, duplicate, or unknown-key request before loading", async () => {
    const invalid = new NextRequest("https://example.test/api/comparison?mode=miami&trait=t&left=group-a&right=group-a");
    expect((await handleComparisonRequest(invalid, dataset)).status).toBe(400);
    expect((await handleComparisonRequest(apiRequest("&unknown=1"), dataset)).status).toBe(400);
    expect((await handleComparisonRequest(new NextRequest("https://example.test/api/comparison?mode=miami&trait=t&left=group-a&right=group-b&region=1:1000-2000"), dataset)).status).toBe(400);
    expect((await handleComparisonExport(request("&snapshot=snapshot-pair&format=csv&extra=1"), dataset)).status).toBe(400);
    expect(calls.load).not.toHaveBeenCalled();
  });
  it.each([
    ["NoValidReleaseError", new NoValidReleaseError("missing release"), 503],
    ["PublicSourceError not_found", new PublicSourceError("not_found", "not found"), 404],
    ["PublicSourceError unavailable", new PublicSourceError("unavailable", "offline"), 503],
    ["InvalidPublicData", new InvalidPublicData(), 422],
    ["ComparisonValidationError", new ComparisonValidationError("incompatible assembly"), 422],
  ] as const)("maps %s to structured JSON with PRIVATE_NO_STORE on both request and export handlers", async (_name, thrown, expectedStatus) => {
    calls.load.mockRejectedValue(thrown);
    for (const response of [
      await handleComparisonRequest(apiRequest(), dataset),
      await handleComparisonExport(request(), dataset),
    ]) {
      expect(response.status).toBe(expectedStatus);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Vary")).toBe("Cookie");
      const body = await response.json();
      expect(typeof body.error).toBe("string");
    }
  });
  it("sanitizes unexpected TypeError into 500 unknown_failure without echoing internal error messages", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    calls.load.mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'internal')"));
    for (const response of [
      await handleComparisonRequest(apiRequest(), dataset),
      await handleComparisonExport(request(), dataset),
    ]) {
      expect(response.status).toBe(500);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Vary")).toBe("Cookie");
      expect(await response.json()).toEqual({ error: "unknown_failure", code: "unknown_failure" });
    }
    expect(errorSpy).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });
  it("sanitizes unsafe export filenames against traversal and dot prefixes", async () => {
    for (const trait of ["..", ".hidden", "foo..bar"]) {
      const fixture = comparisonFixture();
      fixture.query = { ...fixture.query, trait };
      calls.load.mockResolvedValue(fixture);
      const url = `https://example.test/api/datasets/clsa/comparison/export?mode=region&trait=${encodeURIComponent(trait)}&left=group-a&right=group-b&region=1:1000-2000&snapshot=snapshot-pair&format=csv`;
      const response = await handleComparisonExport(new NextRequest(url), dataset);
      expect(response.status).toBe(200);
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      expect(match).not.toBeNull();
      expect(match![1]).not.toContain("..");
      expect(match![1]).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*\.csv$/);
    }
  });
  it("terminates cancelled export streams with AbortError instead of silent EOF", async () => {
    const controller = new AbortController();
    const response = await handleComparisonExport(request("&snapshot=snapshot-pair&format=csv", { signal: controller.signal }), dataset);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    controller.abort();
    await expect(reader.read()).rejects.toMatchObject({ name: "AbortError", message: "Export stream cancelled" });
  });
  it("short-circuits already-aborted requests before loading", async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await handleComparisonRequest(apiRequest("", { signal: controller.signal }), dataset)).status).toBe(499);
    expect((await handleComparisonExport(request("&snapshot=snapshot-pair&format=csv", { signal: controller.signal }), dataset)).status).toBe(499);
    expect(calls.load).not.toHaveBeenCalled();
  });
});
