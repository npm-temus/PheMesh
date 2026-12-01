import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { PublicSourceError } from "@/lib/pheweb/public-http";

const handlers = vi.hoisted(() => ({
  association: vi.fn(),
  context: vi.fn(),
  ld: vi.fn(),
  autocomplete: vi.fn(),
  publicExport: vi.fn(),
  comparison: vi.fn(),
  comparisonExport: vi.fn(),
}));

vi.mock("@/server/handlers/region-association", () => ({ handleAssociationRequest: handlers.association }));
vi.mock("@/server/handlers/region-context", () => ({ handleRegionContextRequest: handlers.context }));
vi.mock("@/server/handlers/region-ld", () => ({ handleRegionLdRequest: handlers.ld }));
vi.mock("@/server/handlers/search-autocomplete", () => ({ handleAutocompleteRequest: handlers.autocomplete }));
vi.mock("@/server/handlers/public-exports", () => ({ handlePublicExport: handlers.publicExport }));
vi.mock("@/features/comparison/api", () => ({
  handleComparisonRequest: handlers.comparison,
  handleComparisonExport: handlers.comparisonExport,
}));

import { GET } from "./route";

const call = (dataset: string, resource: string[]) =>
  GET(new NextRequest(`http://localhost/api/datasets/${encodeURIComponent(dataset)}/test`), {
    params: Promise.resolve({ dataset, resource }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of Object.values(handlers)) {
    fn.mockResolvedValue(Response.json({ ok: true }));
  }
});

describe("/api/datasets/[dataset]/[...resource]", () => {
  it.each([
    [["100%"]],
    [["foo%bar"]],
    [["region", "100%"]],
  ])("returns clean 404 (not URIError 500) for literal percent segment %j", async (resource) => {
    const response = await call("ukb-topmed", resource);
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect(await response.json()).toEqual({ error: "source_not_supplied" });
    for (const fn of Object.values(handlers)) expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    [["region/association"]],
    [["region\\association"]],
    [["comparison/export"]],
    [["visualizations", "phenotype/export"]],
  ])("rejects single-segment path smuggling %j with 404", async (resource) => {
    const response = await call("ukb-topmed", resource);
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect(await response.json()).toEqual({ error: "source_not_supplied" });
    for (const fn of Object.values(handlers)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(["local", "unknown", "ukb%2Dtopmed", "100%"])(
    "returns 404 for non-public, unknown, or double-encoded dataset %j",
    async (dataset) => {
      const response = await call(dataset, ["region", "association"]);
      expect(response.status).toBe(404);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Vary")).toBe("Cookie");
      expect(await response.json()).toEqual({ error: "source_not_supplied" });
      expect(handlers.association).not.toHaveBeenCalled();
    },
  );

  it("dispatches valid public dataset routes cleanly", async () => {
    const ukb = getDataset("ukb-topmed")!;
    const clsa = getDataset("clsa")!;

    const assocRes = await call("ukb-topmed", ["region", "association"]);
    expect(assocRes.status).toBe(200);
    expect(handlers.association).toHaveBeenCalledWith(expect.any(NextRequest), ukb);

    const compRes = await call("clsa", ["comparison"]);
    expect(compRes.status).toBe(200);
    expect(handlers.comparison).toHaveBeenCalledWith(expect.any(NextRequest), clsa);

    const expRes = await call("ukb-topmed", ["visualizations", "phenotype", "export"]);
    expect(expRes.status).toBe(200);
    expect(handlers.publicExport).toHaveBeenCalledWith(expect.any(NextRequest), ukb, "phenotype");
  });

  it("maps public source errors to private uncached status responses", async () => {
    handlers.association.mockRejectedValueOnce(new PublicSourceError("not_found", "missing"));
    const notFound = await call("ukb-topmed", ["region", "association"]);
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get("Cache-Control")).toBe("private, no-store");
    expect(notFound.headers.get("Vary")).toBe("Cookie");
    expect(await notFound.json()).toEqual({ error: "result_not_found" });

    handlers.association.mockRejectedValueOnce(new InvalidPublicData());
    const invalid = await call("ukb-topmed", ["region", "association"]);
    expect(invalid.status).toBe(422);
    expect(invalid.headers.get("Cache-Control")).toBe("private, no-store");
    expect(invalid.headers.get("Vary")).toBe("Cookie");
    expect(await invalid.json()).toEqual({ error: "source_invalid" });

    handlers.association.mockRejectedValueOnce(new PublicSourceError("unavailable", "down"));
    const unavailable = await call("ukb-topmed", ["region", "association"]);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unavailable.headers.get("Vary")).toBe("Cookie");
    expect(await unavailable.json()).toEqual({ error: "source_unavailable" });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    handlers.association.mockRejectedValueOnce(new Error("unexpected internal detail"));
    const unexpected = await call("ukb-topmed", ["region", "association"]);
    expect(unexpected.status).toBe(500);
    expect(unexpected.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unexpected.headers.get("Vary")).toBe("Cookie");
    expect(await unexpected.json()).toEqual({ error: "Internal server error" });
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();
  });
});
