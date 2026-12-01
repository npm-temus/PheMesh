import { describe, expect, it } from "vitest";
import { sourceAf, sourceMaf } from "./frequency";
import { normalizeAfFilterPreset, variantMatchesAfFilterPreset } from "./presets";
import { readAfFilterState } from "@/features/visualizations-next/phenotype/filtered/filter-state";
describe("source AF normalization", () => {
  it.each([null, undefined, "", " ", "NA", "na", "."])("preserves missing AF %j", value => expect(sourceAf(value)).toBeNull());
  it.each([0, .2, .5, .8, 1, "8e-1"])("preserves source AF %j without folding", value => expect(sourceAf(value)).toBe(Number(value)));
  it.each([-1, 1.01, NaN, Infinity, "bad", "0x1", true])("rejects invalid AF %j", value => expect(() => sourceAf(value)).toThrow(expect.objectContaining({ code: "SOURCE_INVALID" })));
  it("matches raw AF despite a conflicting source MAF and never uses MAF as a substitute", () => {
    const row = { ref: "A", alt: "G", af: .8, maf: .15 };
    expect(variantMatchesAfFilterPreset(row, "all:custom:0.79:0.81")).toBe(true);
    expect(variantMatchesAfFilterPreset(row, "all:custom:0.14:0.16")).toBe(false);
    expect(variantMatchesAfFilterPreset({ ...row, af: null }, "all:custom:0.14:0.16")).toBe(false);
  });
  it("canonicalizes full AF to All, preserving missing values and both endpoints", () => {
    const id = normalizeAfFilterPreset("all:custom:0:1");
    expect(id).toBe("all:all");
    for (const af of [null, 0, 1]) expect(variantMatchesAfFilterPreset({ ref: "A", alt: "G", af }, id)).toBe(true);
    expect(variantMatchesAfFilterPreset({ ref: "A", alt: "G", af: 1 }, "all:custom:0.8:1")).toBe(true);
    expect(variantMatchesAfFilterPreset({ ref: "A", alt: "G", af: .5 }, "all:custom:0.2:0.5")).toBe(false);
  });
  it("resets legacy folded links and invalid new links without legacy fallback", () => {
    expect(readAfFilterState({ filterPreset: "snv:custom:0.1:0.2" })).toEqual({ preset: "snv:all", frequencyNotice: "legacy_reset" });
    expect(readAfFilterState({ filterPreset: "snv:custom:0.1:0.2", afFilterPreset: "invalid" })).toEqual({ preset: "all:all", frequencyNotice: "invalid_reset" });
    expect(readAfFilterState({ filterPreset: "snv:all", afFilterPreset: "all:custom:0.8:1" })).toEqual({ preset: "all:custom:0.8:1", frequencyNotice: null });
  });

  it("validates decimal format and [0, 0.5] bounds in sourceMaf", () => {
    for (const [input, expected] of [
      [null, null], [undefined, null], ["", null], ["NA", null], ["na", null], [".", null],
      [0, 0], ["0", 0], [0.25, 0.25], ["0.5", 0.5], ["5e-2", 0.05],
      [-0.01, null], [0.51, null], [0.9, null], ["0.8", null], ["0x1", null], ["bad", null], [Number.NaN, null], [Number.POSITIVE_INFINITY, null], [true, null],
    ] as const) {
      expect(sourceMaf(input), String(input)).toBe(expected);
    }
    expect(Object.is(sourceMaf(-0), 0)).toBe(true);
  });
});
