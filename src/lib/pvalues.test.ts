import { describe, expect, it } from "vitest";
import {
  formatPUnderflowText,
  formatPValueAriaLabel,
  getPValueDisplayParts,
  isAtPValueFloor,
  isPValueUnderflow,
  P_VALUE_UNDERFLOW_EXPONENT,
  SMALLEST_NORMAL,
  SMALLEST_NORMAL_Q,
} from "@/lib/pvalues";

describe("isPValueUnderflow", () => {
  it.each([0, Number.MIN_VALUE, 1e-320, 1e-308])(
    "returns true for zero and subnormal p-value %s",
    (pval) => {
      expect(isPValueUnderflow(pval)).toBe(true);
    },
  );

  it.each([SMALLEST_NORMAL, 1e-305, 1e-300, 5e-8, 1, -0.05, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "returns false for normal, non-finite, or negative value %s",
    (pval) => {
      expect(isPValueUnderflow(pval)).toBe(false);
    },
  );
});

describe("getPValueDisplayParts", () => {
  it.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.05, 1.5])(
    "returns empty for missing, non-finite, or out-of-range p-value %s",
    (pval) => {
      expect(getPValueDisplayParts(pval)).toEqual({ kind: "empty" });
      expect(formatPValueAriaLabel(getPValueDisplayParts(pval))).toBe("No p-value");
    },
  );

  it.each([0, Number.MIN_VALUE, 1e-320])(
    "returns underflow bound for zero and subnormal p-value %s",
    (pval) => {
      expect(getPValueDisplayParts(pval)).toEqual({
        kind: "underflow",
        exponent: P_VALUE_UNDERFLOW_EXPONENT,
      });
    },
  );

  it.each([
    [1e-305, { kind: "scientific", mantissa: "1.00", exponent: -305 }],
    [5e-8, { kind: "scientific", mantissa: "5.00", exponent: -8 }],
    [9.999e-9, { kind: "scientific", mantissa: "1.00", exponent: -8 }],
    [1, { kind: "scientific", mantissa: "1.00", exponent: 0 }],
  ] as const)("formats normal in-range p-value %s accurately", (pval, expected) => {
    expect(getPValueDisplayParts(pval)).toEqual(expected);
  });
});

describe("isAtPValueFloor", () => {
  it("flags zero, subnormals, and q >= floorQ while keeping normal doubles in (SMALLEST_NORMAL, 1e-300) exact", () => {
    expect(SMALLEST_NORMAL_Q).toBeCloseTo(307.6526555685888, 6);
    expect(isAtPValueFloor(0, 323)).toBe(true);
    expect(isAtPValueFloor(1e-320, 320)).toBe(true);
    expect(isAtPValueFloor(1e-10, 323)).toBe(true);
    expect(isAtPValueFloor(4.3e-306, -Math.log10(4.3e-306))).toBe(false);
    expect(isAtPValueFloor(SMALLEST_NORMAL, SMALLEST_NORMAL_Q)).toBe(false);
    expect(P_VALUE_UNDERFLOW_EXPONENT).toBe(-308);
    expect(formatPUnderflowText().replace(/\s/g, " ")).toBe("< 1e-308");
  });
});
