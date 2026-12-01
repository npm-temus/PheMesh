import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhewebRegionResult } from "@/lib/pheweb/region";
import { GET } from "@/app/api/visualizations/region/export/route";

const state = vi.hoisted(() => ({
  regionSource: vi.fn<() => Promise<PhewebRegionResult>>(),
}));

vi.mock("@/lib/pheweb/queries", () => ({ getReleaseId: () => "rel-1" }));
vi.mock("@/lib/pheweb/region", () => ({ regionSource: state.regionSource }));

function ask(query: Record<string, string> = {}) {
  const params = new URLSearchParams({
    format: "json",
    scope: "exact_eligible_rows",
    release: "rel-1",
    snapshot: "snap-1",
    trait: "bmi",
    ancestry: "bangladesh",
    region: "1:100-200",
    ...query,
  });
  return GET(new NextRequest(`http://localhost/api/visualizations/region/export?${params}`));
}

beforeEach(() => {
  vi.stubEnv("EXPORTS_ENABLED", "true");
  state.regionSource.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("/api/visualizations/region/export error handling and filename sanitization", () => {
  it("maps density_limit_exceeded to 413 result_limit_exceeded instead of 422", async () => {
    state.regionSource.mockResolvedValueOnce({ status: "density_limit_exceeded", limit: 200_000 });
    const response = await ask();
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "result_limit_exceeded" });
  });

  it("maps thrown SOURCE_INVALID errors and source_invalid status to 422 source_invalid", async () => {
    state.regionSource.mockRejectedValueOnce(Object.assign(new TypeError("bad number"), { code: "SOURCE_INVALID" }));
    const thrown = await ask();
    expect(thrown.status).toBe(422);
    expect(await thrown.json()).toMatchObject({ code: "source_invalid" });

    state.regionSource.mockResolvedValueOnce({ status: "source_invalid" });
    const status = await ask();
    expect(status.status).toBe(422);
    expect(await status.json()).toMatchObject({ code: "source_invalid" });
  });

  it("maps thrown NoValidReleaseError and no_valid_release status to 503 source_unavailable", async () => {
    state.regionSource.mockRejectedValueOnce(
      Object.assign(new Error("Series missing"), { code: "NO_VALID_RELEASE" }),
    );
    const thrown = await ask();
    expect(thrown.status).toBe(503);
    expect(await thrown.json()).toMatchObject({ code: "source_unavailable" });

    state.regionSource.mockResolvedValueOnce({ status: "no_valid_release" });
    const status = await ask();
    expect(status.status).toBe(503);
    expect(await status.json()).toMatchObject({ code: "source_unavailable" });
  });

  it("sanitizes long ancestry slugs in the export Content-Disposition filename", async () => {
    const longAncestry = "a".repeat(200);
    state.regionSource.mockResolvedValueOnce({
      status: "ready",
      snapshotId: "snap-1",
      releaseKind: "live_fingerprint",
      sources: [],
      exactCount: 1,
      variants: [{
        variant_id: "1:150:A:G",
        chrom: "1",
        pos: 150,
        ref: "A",
        alt: "G",
        rsids: "rs150",
        gene_name: "GENE1",
        consequence: null,
        pval: 1e-8,
        beta: 0.1,
        se: 0.02,
        af: 0.85,
        maf: 0.15,
      }],
    });
    const response = await ask({ ancestry: longAncestry });
    expect(response.status).toBe(200);
    const disposition = response.headers.get("Content-Disposition") ?? "";
    expect(disposition).toMatch(/filename="bmi-a{80}-1-100-200-region\.json"/);
  });

  it("exports unfolded af, rsids, and maf columns in local regional CSV and JSON exports", async () => {
    const variant = {
      variant_id: "1:150:A:G",
      chrom: "1",
      pos: 150,
      ref: "A",
      alt: "G",
      rsids: "rs150;rs1500",
      gene_name: "GENE1",
      consequence: null,
      pval: 1e-8,
      beta: 0.1,
      se: 0.02,
      af: 0.85,
      maf: null,
    };
    state.regionSource.mockResolvedValueOnce({
      status: "ready",
      snapshotId: "snap-1",
      releaseKind: "live_fingerprint",
      sources: [],
      exactCount: 1,
      variants: [variant],
    });
    const csvRes = await ask({ format: "csv" });
    expect(csvRes.status).toBe(200);
    const csvLines = (await csvRes.text()).trim().split(/\r?\n/);
    const header = csvLines[0].split(",");
    expect(header).toContain("rsids");
    expect(header).toContain("af");
    expect(header).toContain("maf");
    const values = csvLines[1].split(",");
    expect(values[header.indexOf("rsids")]).toBe("rs150;rs1500");
    expect(values[header.indexOf("af")]).toBe("0.85");
    expect(values[header.indexOf("maf")]).toBe("");

    state.regionSource.mockResolvedValueOnce({
      status: "ready",
      snapshotId: "snap-1",
      releaseKind: "live_fingerprint",
      sources: [],
      exactCount: 1,
      variants: [variant],
    });
    const jsonRes = await ask({ format: "json" });
    expect(jsonRes.status).toBe(200);
    const body = await jsonRes.json();
    expect(body.rows[0]).toMatchObject({ rsids: "rs150;rs1500", af: 0.85, maf: null });
  });
});
