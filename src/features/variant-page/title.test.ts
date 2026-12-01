import { describe, expect, it } from "vitest";
import { variantTitle } from "@/features/variant-page/title";
import { APP_TITLE } from "@/lib/constants";

describe("variantTitle", () => {
  it("names the variant in the site's 'Page · Site' form", () => {
    expect(variantTitle("11:5226943:C:T")).toBe(`11:5226943:C:T · ${APP_TITLE}`);
  });

  it("takes the identity already decoded by the route adapter", () => {
    expect(variantTitle("11:5226943:C:T")).toBe(`11:5226943:C:T · ${APP_TITLE}`);
  });

  it("shows any accepted spelling in its canonical form, which is where the page redirects", () => {
    for (const spelling of ["chr11-5226943-C-T", "11_5226943_C_T", "chr11:5226943:c:t"]) {
      expect(variantTitle(spelling)).toBe(`11:5226943:C:T · ${APP_TITLE}`);
    }
  });

  it("handles indels and an empty allele", () => {
    expect(variantTitle("1:54712:TTTTC:T")).toBe(`1:54712:TTTTC:T · ${APP_TITLE}`);
    expect(variantTitle("1:54712::T")).toBe(`1:54712::T · ${APP_TITLE}`);
  });

  it("falls back to the plain site title for an id that will 404, rather than echoing it", () => {
    expect(variantTitle("not-a-variant")).toBe(APP_TITLE);
    expect(variantTitle("<script>alert(1)</script>")).toBe(APP_TITLE);
    expect(variantTitle("")).toBe(APP_TITLE);
  });

  it("never throws on a malformed percent escape", () => {
    expect(variantTitle("11%3A5226943%3AC%")).toBe(APP_TITLE);
    expect(variantTitle("%")).toBe(APP_TITLE);
  });
});
