import * as localDatasetMetadata from "@/lib/pheweb/local-dataset";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as association } from "@/app/api/region/association/route";
import { GET as context } from "@/app/api/region/context/route";
import { GET as ld } from "@/app/api/region/ld/route";
import { handleRegionContextRequest } from "@/server/handlers/region-context";
import { handleRegionLdRequest } from "@/server/handlers/region-ld";
import * as datasets from "@/lib/datasets";

const server = vi.hoisted(() => ({
  loadRegionRows: vi.fn(),
  loadRegionContext: vi.fn(),
  loadRegionLd: vi.fn(),
}));
vi.mock("@/features/regional-page/server", () => server);
vi.mock("@/lib/pheweb/dataset-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pheweb/dataset-context")>();
  return {
    ...actual,
    withDatasetData: async <T,>(_dataset: unknown, _view: readonly string[], run: () => Promise<T>) => run(),
  };
});

const call = (handler: typeof association, path: string) => handler(new NextRequest(`http://localhost${path}`));
const SERIES = "trait=dlab27_hba1c_percent&ancestry=bangladesh&region=11:5026943-5426943";

beforeEach(() => {
  server.loadRegionRows.mockResolvedValue({ status: "ready", response: { status: "ready", count: 1, rows: [[1, "A", "G", 0.5, null, null, null, null, null]] } });
  server.loadRegionContext.mockResolvedValue({ genes: { status: "unavailable", reason: "disabled" } });
  server.loadRegionLd.mockResolvedValue({ status: "ok", response: { status: "ready", entries: [] } });
});

describe.each([
  ["association", association, `/api/region/association?${SERIES}`],
  ["context", context, "/api/region/context?region=11:5026943-5426943"],
  ["ld", ld, `/api/region/ld?${SERIES}&ref=11:5226943:C:T&pop=SAS`],
] as const)("/api/region/%s", (_name, handler, path) => {
  it("is private and no-store and may not be stored in shared caches", async () => {
    const response = await call(handler, path);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
  });

  it("answers a handled 503 without reading coordinates when the dataset build is unknown", async () => {
    vi.spyOn(localDatasetMetadata, "getLocalDataset").mockReturnValue({ ...datasets.LOCAL_DATASET, genomeBuild: null });
    const response = await call(handler, path);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "genome_build_unconfirmed" });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect(server.loadRegionRows).not.toHaveBeenCalled();
    expect(server.loadRegionContext).not.toHaveBeenCalled();
    expect(server.loadRegionLd).not.toHaveBeenCalled();
  });

  it.each(["", "&region=nonsense", "&region=11:100-50", "&region=11:1-4000000", "&region=11:200000000-200100000"])("refuses a bad region %j", async (suffix) => {
    const bad = path.replace(/region=[^&]*/, "").replace(/\?&/, "?") + suffix;
    const response = await call(handler, bad);
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
  });
});

describe("/api/region/association", () => {
  it("returns the rows the loader read", async () => {
    const body = await (await call(association, `/api/region/association?${SERIES}`)).json();
    expect(body).toMatchObject({ status: "ready", count: 1 });
    expect(server.loadRegionRows).toHaveBeenCalledWith("dlab27_hba1c_percent", "bangladesh", { chrom: "11", start: 5026943, end: 5426943 });
  });

  it("needs a trait and an ancestry that can be a name", async () => {
    expect((await call(association, "/api/region/association?ancestry=bangladesh&region=11:1-100")).status).toBe(400);
    expect((await call(association, "/api/region/association?trait=x&ancestry=Mars%21&region=11:1-100")).status).toBe(400);
    expect((await call(association, "/api/region/association?trait=x&region=11:1-100")).status).toBe(400);
    expect(server.loadRegionRows).not.toHaveBeenCalled();
  });

  it("leaves it to the release to say that a well-formed name is no stratum of it: that is a missing series, not a malformed request", async () => {
    server.loadRegionRows.mockResolvedValueOnce({ status: "failed", code: "series_missing" });
    expect((await call(association, "/api/region/association?trait=x&ancestry=martian&region=11:1-100")).status).toBe(404);
    expect(server.loadRegionRows).toHaveBeenCalledWith("x", "martian", { chrom: "11", start: 1, end: 100 });
  });

  it.each([
    ["series_missing", 404],
    ["region_too_wide", 400],
    ["density_limit_exceeded", 413],
    ["no_valid_release", 503],
    ["source_unavailable", 503],
    ["source_invalid", 422],
    ["unknown_failure", 500],
  ])("maps %s to %i without leaking more than the code", async (code, status) => {
    server.loadRegionRows.mockResolvedValueOnce({ status: "failed", code });
    const response = await call(association, `/api/region/association?${SERIES}`);
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect(await response.json()).toEqual({ error: code });
  });

  it("accepts the region the way the page URLs spell it", async () => {
    await call(association, "/api/region/association?trait=t&ancestry=pakistan&region=chr11:5,026,943-5,426,943");
    expect(server.loadRegionRows).toHaveBeenCalledWith("t", "pakistan", { chrom: "11", start: 5026943, end: 5426943 });
  });
});

describe("/api/region/context", () => {
  it("asks for a window and no series", async () => {
    await call(context, "/api/region/context?region=11:5026943-5426943");
    expect(server.loadRegionContext).toHaveBeenCalledWith(datasets.LOCAL_DATASET, { chrom: "11", start: 5026943, end: 5426943 });
  });

  it("takes a window wider than a view, because the plot asks for margin either side", async () => {
    // 1.2 Mb: the association routes refuse this (500 kb), the context route is bounded by its own, wider limit.
    expect((await call(context, "/api/region/context?region=11:4726943-5926943")).status).toBe(200);
    expect(server.loadRegionContext).toHaveBeenCalledWith(datasets.LOCAL_DATASET, { chrom: "11", start: 4726943, end: 5926943 });
    expect((await call(association, `/api/region/association?trait=t&ancestry=pakistan&region=11:4726943-5926943`)).status).toBe(400);
  });

  it("still has a limit, and refuses what is not a window or not a chromosome", async () => {
    for (const region of ["11:1-2000000", "26:1-100", "0:1-100", "23:1-100", "11:0-100", "11:100-50", "x"]) {
      expect((await call(context, `/api/region/context?region=${region}`)).status).toBe(400);
    }
    expect(server.loadRegionContext).not.toHaveBeenCalled();
    expect((await call(context, "/api/region/context?region=chrM:1-100")).status).toBe(200);
    expect(server.loadRegionContext).toHaveBeenCalledWith(datasets.LOCAL_DATASET, { chrom: "MT", start: 1, end: 100 });
  });

  it("allows short public browser caching for public datasets while keeping local datasets private", async () => {
    const publicDataset = datasets.getDataset("ukb-topmed")!;
    const response = await handleRegionContextRequest(
      new NextRequest("http://localhost/api/datasets/ukb-topmed/region/context?region=11:5026943-5426943"),
      publicDataset,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("public");
    expect(response.headers.get("Cache-Control")).toContain("max-age=300");
  });
});

describe("/api/region/ld", () => {
  it("defaults to the ALL panel for local, uses dataset.defaultLdPopulation for public datasets, and passes the reference through", async () => {
    await call(ld, `/api/region/ld?${SERIES}&ref=11:5226943:C:T`);
    expect(server.loadRegionLd).toHaveBeenCalledWith(expect.objectContaining({ ref: "11:5226943:C:T", pop: "ALL", ancestry: "bangladesh" }));

    const bbj = datasets.getDataset("bbj")!;
    const bbjRes = await handleRegionLdRequest(
      new NextRequest(`http://localhost/api/datasets/bbj/region/ld?${SERIES}&ref=11:5226943:C:T`),
      bbj,
    );
    expect(bbjRes.status).toBe(200);
    expect(server.loadRegionLd).toHaveBeenLastCalledWith(expect.objectContaining({ ref: "11:5226943:C:T", pop: "EAS" }));
  });

  it("asks for the population it is given", async () => {
    await call(ld, `/api/region/ld?${SERIES}&ref=11:5226943:C:T&pop=SAS`);
    expect(server.loadRegionLd).toHaveBeenCalledWith(expect.objectContaining({ pop: "SAS" }));
  });

  it("refuses a population the LD server does not have, and a missing reference", async () => {
    expect((await call(ld, `/api/region/ld?${SERIES}&ref=11:5226943:C:T&pop=XXX`)).status).toBe(400);
    expect((await call(ld, `/api/region/ld?${SERIES}`)).status).toBe(400);
    expect(server.loadRegionLd).not.toHaveBeenCalled();
  });

  it("maps an unreadable reference to 400", async () => {
    server.loadRegionLd.mockResolvedValueOnce({ status: "failed", code: "invalid_reference" });
    expect((await call(ld, `/api/region/ld?${SERIES}&ref=garbage`)).status).toBe(400);
  });

  it("maps source_unavailable to 503", async () => {
    server.loadRegionLd.mockResolvedValueOnce({ status: "failed", code: "source_unavailable" });
    const response = await call(ld, `/api/region/ld?${SERIES}&ref=11:5226943:C:T`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "source_unavailable" });
  });

  it("accepts long indel references up to 2048 characters and rejects longer ones", async () => {
    const longRef = `11:5226943:${"A".repeat(500)}:G`;
    expect((await call(ld, `/api/region/ld?${SERIES}&ref=${longRef}`)).status).toBe(200);
    expect(server.loadRegionLd).toHaveBeenCalledWith(expect.objectContaining({ ref: longRef }));

    const tooLongRef = `11:5226943:${"A".repeat(2040)}:G`;
    server.loadRegionLd.mockClear();
    expect((await call(ld, `/api/region/ld?${SERIES}&ref=${tooLongRef}`)).status).toBe(400);
    expect(server.loadRegionLd).not.toHaveBeenCalled();
  });
});
