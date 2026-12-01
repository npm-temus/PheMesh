import { describe, expect, it } from "vitest";
import {
  buildVisualizationHref,
  canonicalizeVisualizationSearchParams,
} from "@/features/visualizations-next/url-state";

describe("url-state canonicalization and pathname guards", () => {
  it("stores trimmed values in canonicalizeVisualizationSearchParams", () => {
    const params = canonicalizeVisualizationSearchParams({
      trait: "  bmi  ",
      ancestry: "\t bangladesh \n",
      focus: "   ",
      ignored: "value",
    });
    expect(params.get("trait")).toBe("bmi");
    expect(params.get("ancestry")).toBe("bangladesh");
    expect(params.has("focus")).toBe(false);
    expect(params.has("ignored")).toBe(false);
  });

  it.each([
    "/\\evil.example",
    "/pheno\\bmi",
    "/pheno/bmi\nSet-Cookie: a=1",
    "/pheno/bmi\r\n",
    "/pheno/bmi\u0000",
    "/pheno/bmi\u007f",
    "//evil.example",
    "relative/path",
    "/pheno/bmi?a=1",
    "/pheno/bmi#frag",
  ])("rejects unsafe pathname %j", (pathname) => {
    expect(() => buildVisualizationHref(pathname, { trait: "bmi" })).toThrow(TypeError);
  });

  it("builds a canonical href for a safe pathname", () => {
    expect(buildVisualizationHref("/pheno/bmi", { ancestry: " bangladesh ", trait: " bmi " }))
      .toBe("/pheno/bmi?trait=bmi&ancestry=bangladesh");
  });
});
