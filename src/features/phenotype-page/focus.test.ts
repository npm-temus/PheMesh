import { describe, expect, it } from "vitest";
import { canonicalFocus } from "@/features/phenotype-page/focus";

describe("canonicalFocus", () => {
  it("keeps an absent focus absent", () => {
    expect(canonicalFocus(null)).toBeNull();
  });

  it("leaves a canonical id as it is", () => {
    expect(canonicalFocus("15:48134287:A:G")).toBe("15:48134287:A:G");
  });

  it("turns every accepted spelling of a real candidate locus into the canonical id the table compares with", () => {
    for (const alias of ["chr15-48134287-A-G", "15_48134287_A_G", "chr15:48134287:A:G", "15 48134287 A/G", "CHR15-48134287-a-g"]) {
      expect(canonicalFocus(alias), alias).toBe("15:48134287:A:G");
    }
  });

  it("upper-cases the alleles and normalises the chromosome", () => {
    expect(canonicalFocus("chr15:48134287:a:g")).toBe("15:48134287:A:G");
    expect(canonicalFocus("chr23-2781479-G-A")).toBe("X:2781479:G:A");
  });

  it("handles an indel and an id with thousands separators", () => {
    expect(canonicalFocus("chr1-54712-TTTTC-T")).toBe("1:54712:TTTTC:T");
    expect(canonicalFocus("15:48,134,287:A:G")).toBe("15:48134287:A:G");
  });

  it("passes anything that is not a variant through unchanged, so the page can still say what it was asked for", () => {
    for (const junk of ["not-a-variant", "<script>alert(1)</script>", "15:abc:A:G", "rs1426654", "100%"]) {
      expect(canonicalFocus(junk), junk).toBe(junk);
    }
  });

  it("passes an empty or blank value through unchanged (the search-param layer never delivers one)", () => {
    expect(canonicalFocus("")).toBe("");
    expect(canonicalFocus("   ")).toBe("   ");
  });
});
