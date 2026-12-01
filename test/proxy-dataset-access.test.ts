import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { DATASETS, datasetForRequestPath } from "../src/lib/datasets";
import { proxy } from "../src/proxy";

const request = (pathname: string) => new NextRequest(`https://example.test${pathname}`);
const passed = (response: Response) => expect(response.headers.get("x-middleware-next")).toBe("1");

describe("proxy dataset routing and canonicalization", () => {
  it.each(DATASETS.filter((dataset) => dataset.source === "public").map((dataset) => dataset.id))(
    "passes through %s pages with no-store and lets API Route Handlers own Cache-Control",
    (dataset) => {
      const pageResponse = proxy(request(`/datasets/${dataset}/pheno/250.11`));
      passed(pageResponse);
      expect(pageResponse.headers.get("cache-control")).toContain("no-store");

      // API pass-throughs omit Cache-Control/Vary so Route Handlers keep their own cache headers in Next 16.
      const apiResponse = proxy(request(`/api/datasets/${dataset}/search/autocomplete?q=HBB`));
      passed(apiResponse);
      expect(apiResponse.headers.has("cache-control")).toBe(false);
      expect(apiResponse.headers.has("vary")).toBe(false);
    },
  );

  it.each([
    "/",
    "/local",
    "/phenotypes",
    "/gene/foo.json",
    "/pheno/250.11",
    "/variant/1%3A100%3AA%3AG",
    "/region/height/1%3A1-1000",
    "/search",
    "/search?q=TCF7L2",
    "/variants/compare",
    "/variants/compare?q=rs7903146",
  ])("passes local and global page %s through with no-store headers", (pathname) => {
    const response = proxy(request(pathname));
    passed(response);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it.each([
    "/api/search/autocomplete",
    "/api/region/association",
    "/api/variant/links",
    "/api/variants/compare?q=rs7903146",
    "/api/visualizations/phenotype/export",
    "/api/visualizations/phewas/export",
    "/api/visualizations/region/export",
  ])("passes API %s through without overriding Route Handler cache headers", (pathname) => {
    const response = proxy(request(pathname));
    passed(response);
    expect(response.headers.has("cache-control")).toBe(false);
    expect(response.headers.has("vary")).toBe(false);
  });

  it("preserves PheWeb 2 collection trailing slashes on /api/v1/ without redirecting", () => {
    for (const pathname of ["/api/v1/", "/api/v1/phenotypes/", "/api/v1/gene/"]) {
      const response = proxy(request(pathname));
      passed(response);
      expect(response.headers.has("location")).toBe(false);
    }
  });

  it("redirects trailing slashes with 308 and preserves query parameters on non-v1 paths", () => {
    const response = proxy(request("/pheno/trait/?ancestry=group"));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://example.test/pheno/trait?ancestry=group");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it.each([
    "/datasets/unknown",
    "/datasets/ukb-topmed-extra",
    "/api/datasets/unknown/search/autocomplete",
    "/datasets/local",
    "/datasets/ukb-topmed%2Fpheno",
    "/datasets/%",
  ])("rejects unregistered dataset path %s with 404 and no-store headers", (pathname) => {
    expect(datasetForRequestPath(pathname)).toBeUndefined();
    const response = proxy(request(pathname));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("recognizes an encoded known dataset without broadening its identity", () => {
    expect(datasetForRequestPath("/datasets/%75kb-topmed/pheno/250.2")?.id).toBe("ukb-topmed");
    passed(proxy(request("/datasets/%75kb-topmed/pheno/250.2")));
  });
});
