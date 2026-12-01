import { describe, expect, it } from "vitest";
import { canonicalVariantId, parseDecodedVariantId } from "./variants";
import { parseRegionWindow } from "@/features/visualizations-next/region/state";

/**
 * Next 16's App Router hands a page `params` values that are percent-ENCODED and
 * `searchParams` values that are already DECODED. `getParamValue`
 * (node_modules/next/dist/shared/lib/router/utils/get-dynamic-param.js) runs
 * `encodeURIComponent` over the matched segment and create-component-tree.js
 * passes that exact string through to the page.
 *
 * None of the parsers below decode -- deliberately, because they also serve
 * `searchParams`, where a second decode would corrupt a literal `%`. The
 * consequence is a contract every dynamic page has to honour: decode `params`
 * at the page boundary before parsing.
 *
 * These tests pin the half of that contract that is checkable without a
 * database: the ENCODED form of a canonical id does not parse. A page that
 * forgets to decode therefore gets `null` and answers 404 for every valid URL,
 * which is exactly what /variant/[id] and /region/[trait]/[region] did.
 */
describe("App Router params arrive percent-encoded", () => {
  const VARIANTS = ["1:54712:TTTTC:T", "19:12717268:C:CT", "X:2781479:G:A"];
  const REGIONS = ["1:54512-55912", "19:12617268-12817268"];

  it.each(VARIANTS)("a decoded variant id parses: %s", (id) => {
    const parsed = parseDecodedVariantId(id);
    expect(parsed).not.toBeNull();
    expect(canonicalVariantId(parsed!)).toBe(id);
  });

  it.each(VARIANTS)("the ENCODED form of the same id does not: %s", (id) => {
    const encoded = encodeURIComponent(id);
    expect(encoded).not.toBe(id); // guard: the case must actually exercise encoding
    expect(parseDecodedVariantId(encoded)).toBeNull();
    // ...and decoding first restores it, which is what the page must do.
    expect(parseDecodedVariantId(decodeURIComponent(encoded))).not.toBeNull();
  });

  it.each(REGIONS)("a decoded region window parses: %s", (region) => {
    expect(parseRegionWindow(region).status).not.toBe("invalid_region");
  });

  it.each(REGIONS)("the ENCODED form of the same window does not: %s", (region) => {
    const encoded = encodeURIComponent(region);
    expect(encoded).not.toBe(region);
    expect(parseRegionWindow(encoded).status).toBe("invalid_region");
    expect(parseRegionWindow(decodeURIComponent(encoded)).status).not.toBe(
      "invalid_region",
    );
  });

  /**
   * The reason the parsers must NOT decode internally: trait keys and gene names
   * are free text and can carry a literal `%`, which is legal in an already
   * decoded `searchParams` value. Decoding inside the parser would throw
   * URIError on it. Decoding at the page boundary is safe because what the
   * router delivers there is always well-formed percent-encoding.
   */
  it("a literal percent survives a decoded value without throwing", () => {
    expect(() => parseDecodedVariantId("100% something")).not.toThrow();
    expect(parseDecodedVariantId("100% something")).toBeNull();
    expect(() => decodeURIComponent(encodeURIComponent("100% x"))).not.toThrow();
  });
});
