import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as phenotypeExport } from "@/app/api/visualizations/phenotype/export/route";
import { GET as phewasExport } from "@/app/api/visualizations/phewas/export/route";
import { GET as regionExport } from "@/app/api/visualizations/region/export/route";

/**
 * Hiding the buttons is not turning exports off if the endpoints behind them
 * still answer. With the switch off the request is refused with 404
 * `exports_disabled`; with it on, the same incomplete request reaches parameter
 * validation (HTTP 400 `invalid_request`).
 */
const endpoints = [
  ["phenotype", phenotypeExport],
  ["phewas", phewasExport],
  ["region", regionExport],
] as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(endpoints)("/api/visualizations/%s/export", (name, GET) => {
  const request = () => new NextRequest(`http://localhost/api/visualizations/${name}/export?format=csv`);

  it("answers 404 exports_disabled, uncached, when EXPORTS_ENABLED=false", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "false");
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.json()).toEqual({
      schemaVersion: "visualization-export-v1",
      status: "error",
      code: "exports_disabled",
    });
  });

  it("is also closed by a value it does not recognise", async () => {
    vi.stubEnv("EXPORTS_ENABLED", "flase");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await GET(request())).status).toBe(404);
  });

  it.each([undefined, "true"])("reaches request validation when EXPORTS_ENABLED=%j", async (value) => {
    vi.stubEnv("EXPORTS_ENABLED", value);
    const response = await GET(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      schemaVersion: "visualization-export-v1",
      status: "error",
      code: "invalid_request",
    });
  });
});
