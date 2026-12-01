import { describe, expect, it } from "vitest";
import { negLog10 } from "./constants";

describe("negLog10", () => {
  it.each([null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.01, -1, 1.0001, 2])(
    "returns null for invalid or out-of-range p-value %s",
    (value) => {
      expect(negLog10(value)).toBeNull();
    },
  );

  it("clamps zero and subnormals at 323 and normalizes -0 to 0", () => {
    expect(negLog10(0)).toBe(323);
    expect(negLog10(5e-324)).toBe(323);
    expect(Object.is(negLog10(1), 0)).toBe(true);
    expect(negLog10(1e-8)).toBeCloseTo(8, 12);
  });
});
