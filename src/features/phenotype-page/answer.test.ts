import { describe, expect, it } from "vitest";
import { formatThreshold, thresholdParts } from "@/features/phenotype-page/answer";

describe("threshold text", () => {
  it("writes the project's thresholds the way the page prints them", () => {
    expect(formatThreshold(5e-8)).toBe("5×10⁻⁸");
    expect(formatThreshold(1e-6)).toBe("10⁻⁶");
  });

  it("splits a threshold for a real superscript", () => {
    expect(thresholdParts(5e-8)).toEqual({ lead: "5×10", exponent: "−8" });
    expect(thresholdParts(1e-6)).toEqual({ lead: "10", exponent: "−6" });
  });
});
