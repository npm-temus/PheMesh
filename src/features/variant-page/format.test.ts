import { describe, expect, it } from "vitest";
import {
  formatCaseControl,
  formatConsequence,
  formatFreq,
  formatPClause,
  formatPShort,
  formatSe,
  hasPositiveSe,
  NO_VALUE,
  P_UNDERFLOW,
} from "@/features/variant-page/format";

/** The no-break space reads as a space to a person, and as something else to a string comparison. */
const asTyped = (text: string) => text.replace(/\s/g, " ");

describe("a p-value too small to show as a number", () => {
  it("is the bound '< 1e−308', with a true minus and a space that cannot break", () => {
    expect(asTyped(P_UNDERFLOW)).toBe("< 1e−308");
    expect(P_UNDERFLOW).toContain(String.fromCharCode(0xa0));
  });

  it("takes a '<' in a clause, never '= <', and an '=' before a number", () => {
    expect(asTyped(formatPClause(0, true))).toBe("p < 1e−308");
    expect(asTyped(formatPClause(1e-320, false))).toBe("p < 1e−308");
    expect(asTyped(formatPClause(1e-308, false))).toBe("p < 1e−308");
    expect(formatPClause(1e-305, false)).toBe("p = 1.00e−305");
    expect(formatPClause(9.02e-20, false)).toBe("p = 9.02e−20");
  });

  it("reads as the same bound in the compact form, beside 0.37 and 4.8e−9", () => {
    expect(formatPShort(0, true)).toBe(P_UNDERFLOW);
    expect(formatPShort(1e-320, false)).toBe(P_UNDERFLOW);
    expect(formatPShort(1e-308, false)).toBe(P_UNDERFLOW);
    expect(formatPShort(1e-305, false)).toBe("1.0e−305");
    expect(formatPShort(0.37, false)).toBe("0.37");
    expect(formatPShort(4.8e-9, false)).toBe("4.8e−9");
  });
});

describe("formatFreq", () => {
  it("uses a typographic minus in scientific notation for rare allele frequencies", () => {
    expect(formatFreq(0.0004)).toBe("4.0e−4");
    expect(formatFreq(0.0004)).not.toContain("-");
    expect(formatFreq(0.25)).toBe("0.250");
    expect(formatFreq(0)).toBe("0");
    expect(formatFreq(null)).toBe(NO_VALUE);
  });
});

describe("hasPositiveSe", () => {
  it("accepts only finite strictly positive standard errors", () => {
    expect(hasPositiveSe(0.02)).toBe(true);
    expect(hasPositiveSe(1e-5)).toBe(true);
    expect(hasPositiveSe(0)).toBe(false);
    expect(hasPositiveSe(-0.01)).toBe(false);
    expect(hasPositiveSe(null)).toBe(false);
    expect(hasPositiveSe(undefined)).toBe(false);
    expect(hasPositiveSe(Number.NaN)).toBe(false);
    expect(hasPositiveSe(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe("formatCaseControl", () => {
  it("formats nonnegative finite case and control pairs with thousands separators", () => {
    expect(formatCaseControl(1234, 56789)).toBe("1,234 / 56,789");
    expect(formatCaseControl(0, 4321)).toBe("0 / 4,321");
    expect(formatCaseControl(0, 0)).toBe("0 / 0");
  });

  it("returns null when either count is missing, NaN, infinite, or negative", () => {
    expect(formatCaseControl(null, 100)).toBeNull();
    expect(formatCaseControl(100, null)).toBeNull();
    expect(formatCaseControl(undefined, 100)).toBeNull();
    expect(formatCaseControl(Number.NaN, 100)).toBeNull();
    expect(formatCaseControl(100, Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatCaseControl(-1, 100)).toBeNull();
    expect(formatCaseControl(100, -5)).toBeNull();
  });
});

describe("formatSe", () => {
  it("never displays 0.0000 for zero or negative standard errors and formats valid SEs", () => {
    expect(formatSe(0)).toBe(NO_VALUE);
    expect(formatSe(-0)).toBe(NO_VALUE);
    expect(formatSe(-0.02)).toBe(NO_VALUE);
    expect(formatSe(null)).toBe(NO_VALUE);
    expect(formatSe(undefined)).toBe(NO_VALUE);
    expect(formatSe(Number.NaN)).toBe(NO_VALUE);
    expect(formatSe(Number.POSITIVE_INFINITY)).toBe(NO_VALUE);
    expect(formatSe(0.0147)).toBe("0.0147");
    expect(formatSe(0.0004)).toBe("4.00e−4");
  });
});

describe("formatConsequence", () => {
  it("formats common VEP/SO terms cleanly for UI display", () => {
    expect(formatConsequence("intergenic_variant")).toBe("Intergenic variant");
    expect(formatConsequence("regulatory_region_variant")).toBe("Regulatory region");
    expect(formatConsequence("intron_variant")).toBe("Intron variant");
    expect(formatConsequence("missense_variant")).toBe("Missense variant");
    expect(formatConsequence("non_coding_transcript_exon_variant")).toBe("Non-coding exon");
    expect(formatConsequence("3_prime_UTR_variant")).toBe("3' UTR variant");
    expect(formatConsequence("5_prime_UTR_variant")).toBe("5' UTR variant");
    expect(formatConsequence("TF_binding_site_variant")).toBe("TF binding site");
  });

  it("handles fallback terms, multi-term lists, and missing placeholders", () => {
    expect(formatConsequence("novel_custom_effect")).toBe("Novel custom effect");
    expect(formatConsequence("missense_variant,intron_variant")).toBe("Missense variant, Intron variant");
    expect(formatConsequence("missense_variant&splice_region_variant")).toBe("Missense variant, Splice region");
    expect(formatConsequence("missense_variant, missense_variant")).toBe("Missense variant");
    expect(formatConsequence(null)).toBeNull();
    expect(formatConsequence(undefined)).toBeNull();
    expect(formatConsequence("")).toBeNull();
    expect(formatConsequence("   ")).toBeNull();
    expect(formatConsequence(".")).toBeNull();
    expect(formatConsequence("NA")).toBeNull();
  });
});
