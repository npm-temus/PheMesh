import { describe, expect, it } from "vitest";
import { buildSeriesKeys, deriveAncestryPrefixes } from "@/lib/pheweb/phenocode";

describe("trait identities across ancestry-specific phenocodes", () => {
  it("groups traits whose names share more than the ancestry prefix", () => {
    const entries = [
      { phenocode: "fan31_bmi", ancestry: "pooled" },
      { phenocode: "fan32_height", ancestry: "pooled" },
      { phenocode: "B_fan31_bmi", ancestry: "bangladesh" },
      { phenocode: "B_fan32_height", ancestry: "bangladesh" },
    ];
    expect(deriveAncestryPrefixes(entries).get("bangladesh")).toBe("B_");
    expect(buildSeriesKeys(entries)).toEqual([
      { ...entries[0], trait: "fan31_bmi" },
      { ...entries[1], trait: "fan32_height" },
      { ...entries[2], trait: "fan31_bmi" },
      { ...entries[3], trait: "fan32_height" },
    ]);
  });

  it("recognizes a stratum represented by only one trait", () => {
    const entries = [
      { phenocode: "fan31_bmi", ancestry: "pooled" },
      { phenocode: "fan32_height", ancestry: "pooled" },
      { phenocode: "B_fan31_bmi", ancestry: "bangladesh" },
    ];
    expect(buildSeriesKeys(entries).map((entry) => entry.trait)).toEqual([
      "fan31_bmi", "fan32_height", "fan31_bmi",
    ]);
    expect([...buildSeriesKeys([...entries].reverse())].reverse()).toEqual(buildSeriesKeys(entries));
  });

  it("matches sparse strata even when every stratum uses a prefix", () => {
    expect(buildSeriesKeys([
      { phenocode: "B_bmi", ancestry: "bangladesh" },
      { phenocode: "P_bmi", ancestry: "pakistan" },
    ]).map((entry) => entry.trait)).toEqual(["bmi", "bmi"]);
  });

  it("applies an evidenced prefix to other traits of the same stratum", () => {
    expect(buildSeriesKeys([
      { phenocode: "bmi", ancestry: "pooled" },
      { phenocode: "B_bmi", ancestry: "bangladesh" },
      { phenocode: "B_height", ancestry: "bangladesh" },
    ]).map((entry) => entry.trait)).toEqual(["bmi", "bmi", "height"]);
  });

  it("preserves a trait's own single-letter initial token", () => {
    const entries = [
      { phenocode: "B_bmi", ancestry: "pooled" },
      { phenocode: "B_height", ancestry: "pooled" },
      { phenocode: "P_B_bmi", ancestry: "pakistan" },
      { phenocode: "P_B_height", ancestry: "pakistan" },
    ];
    expect([...deriveAncestryPrefixes(entries)]).toEqual([["pooled", ""], ["pakistan", "P_"]]);
    expect(buildSeriesKeys(entries).map((entry) => entry.trait)).toEqual([
      "B_bmi", "B_height", "B_bmi", "B_height",
    ]);
  });

  it("keeps standalone codes when no other stratum supports stripping them", () => {
    const entries = [
      { phenocode: "B_bmi", ancestry: "only-stratum" },
      { phenocode: "B_height", ancestry: "only-stratum" },
    ];
    expect(deriveAncestryPrefixes(entries).get("only-stratum")).toBe("");
    expect(buildSeriesKeys(entries).map((entry) => entry.trait)).toEqual(["B_bmi", "B_height"]);
  });

  it("still refuses duplicate series identities", () => {
    expect(() => buildSeriesKeys([
      { phenocode: "B_bmi", ancestry: "bangladesh" },
      { phenocode: "B_bmi", ancestry: "bangladesh" },
    ])).toThrow(/resolves from two phenocodes/);
  });
});
