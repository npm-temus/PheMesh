import { describe, expect, it } from "vitest";
import {
  REGION_ALLELE_MAX_BYTES,
  REGION_VARIANT_ID_MAX_BYTES,
  validateStrictRegionIdentity,
} from "@/features/visualizations-next/region/identity";
import { parseRegionWindow } from "@/features/visualizations-next/region/state";
import { buildLegacyGeneRegionRedirect } from "@/features/visualizations-next/region/navigation";
import { regionalPValueAtFloor } from "@/features/visualizations-next/region/view-model";

describe("region identity caps for long release indels", () => {
  it("raises allele and variant ID byte caps to 2048", () => {
    expect(REGION_ALLELE_MAX_BYTES).toBe(2048);
    expect(REGION_VARIANT_ID_MAX_BYTES).toBe(2048);
  });

  it("accepts a real 870 bp / 884-char release indel", () => {
    const ref = "A".repeat(870);
    const alt = "G";
    const variantId = `1:123456789:${ref}:${alt}`;
    expect(variantId.length).toBe(884);
    expect(validateStrictRegionIdentity({
      variantId,
      chrom: "1",
      pos: 123456789,
      ref,
      alt,
    })).toEqual({
      variantId,
      chrom: "1",
      pos: 123456789,
      ref,
      alt,
    });
  });

  it("enforces the 2048-byte variant ID and allele ceiling", () => {
    const prefix = "1:100:";
    const suffix = ":G";
    const maxRef = "A".repeat(REGION_VARIANT_ID_MAX_BYTES - prefix.length - suffix.length);
    const atLimitId = `${prefix}${maxRef}${suffix}`;
    expect(atLimitId.length).toBe(2048);
    expect(validateStrictRegionIdentity({
      variantId: atLimitId,
      chrom: "1",
      pos: 100,
      ref: maxRef,
      alt: "G",
    })).not.toBeNull();

    const overRef = `${maxRef}A`;
    expect(validateStrictRegionIdentity({
      variantId: `${prefix}${overRef}${suffix}`,
      chrom: "1",
      pos: 100,
      ref: overRef,
      alt: "G",
    })).toBeNull();

    const overAllele = "C".repeat(REGION_ALLELE_MAX_BYTES + 1);
    expect(validateStrictRegionIdentity({
      variantId: `1:1:${overAllele}:A`,
      chrom: "1",
      pos: 1,
      ref: overAllele,
      alt: "A",
    })).toBeNull();
  });
  it("accepts VCF IUPAC N bases and symbolic ALT alleles while rejecting symbolic REF alleles", () => {
    expect(validateStrictRegionIdentity({
      variantId: "19:55063061:A:AGGCGNCC",
      chrom: "19",
      pos: 55063061,
      ref: "A",
      alt: "AGGCGNCC",
    })).toEqual({
      variantId: "19:55063061:A:AGGCGNCC",
      chrom: "19",
      pos: 55063061,
      ref: "A",
      alt: "AGGCGNCC",
    });
    expect(validateStrictRegionIdentity({
      variantId: "6:32315459:T:<CN0>",
      chrom: "6",
      pos: 32315459,
      ref: "T",
      alt: "<CN0>",
    })).toEqual({
      variantId: "6:32315459:T:<CN0>",
      chrom: "6",
      pos: 32315459,
      ref: "T",
      alt: "<CN0>",
    });
    expect(validateStrictRegionIdentity({
      variantId: "6:32315459:<CN0>:T",
      chrom: "6",
      pos: 32315459,
      ref: "<CN0>",
      alt: "T",
    })).toBeNull();
  });
});

describe("parseRegionWindow numeric chromosome aliases", () => {
  it.each([
    ["23:1-1000", "X"],
    ["chr23:1-1000", "X"],
    ["23-1-1000", "X"],
    ["24:1-1000", "Y"],
    ["chr24:1-1000", "Y"],
    ["25:1-1000", "MT"],
    ["chr25:1-1000", "MT"],
  ])("normalizes %s to chromosome %s", (raw, expectedChrom) => {
    expect(parseRegionWindow(raw)).toEqual({
      status: "ready",
      window: { chrom: expectedChrom, start: 1, end: 1000 },
      canonical: `${expectedChrom}:1-1000`,
      span: 1000,
    });
  });

  it.each(["0:1-1000", "01:1-1000", "26:1-1000", "99:1-1000"])("rejects out-of-range numeric chrom %s", (raw) => {
    expect(parseRegionWindow(raw)).toEqual({ status: "invalid_region", code: "invalid_region" });
  });
});

describe("buildLegacyGeneRegionRedirect", () => {
  it("encodes valid gene path segments", () => {
    expect(buildLegacyGeneRegionRedirect("s", "APOE")).toBe("/gene/APOE");
    expect(buildLegacyGeneRegionRedirect("s", "HLA-DRB1")).toBe("/gene/HLA-DRB1");
  });

  it.each([".", "..", " . ", " .. ", "", "   ", "APOE\n", "APOE\u0000"])("rejects unsafe dot-segment or control input %j", (gene) => {
    expect(() => buildLegacyGeneRegionRedirect("s", gene)).toThrow(TypeError);
  });
});

describe("regionalPValueAtFloor", () => {
  it("flags zero and IEEE-754 subnormal p-values in (1e-323, 2.225e-308) while keeping normal doubles exact", () => {
    expect(regionalPValueAtFloor(0)).toBe(true);
    expect(regionalPValueAtFloor(1e-323)).toBe(true);
    expect(regionalPValueAtFloor(1e-315)).toBe(true);
    expect(regionalPValueAtFloor(1e-310)).toBe(true);
    expect(regionalPValueAtFloor(2.2e-308)).toBe(true);
    expect(regionalPValueAtFloor(2.3e-308)).toBe(false);
    expect(regionalPValueAtFloor(1e-300)).toBe(false);
    expect(regionalPValueAtFloor(5e-8)).toBe(false);
    expect(regionalPValueAtFloor(null)).toBe(false);
  });
});
