import { describe, expect, it } from "vitest";
import {
  chiSqCdfUpper,
  erfcAccurate,
  invNormalCdf,
  logDiffExp,
  logGamma,
  logSumExp,
  mlogpFromZ,
  normalCdf,
  normalLogSf,
  normalPdf,
  normalSf,
  zFromMlogp,
  zFromPvalOrMlogp,
} from "./normal-math";

describe("normal-math primitives", () => {
  it("computes logSumExp and logDiffExp without overflow or cancellation", () => {
    expect(logSumExp([])).toBe(Number.NEGATIVE_INFINITY);
    expect(logSumExp([-1000, -1000])).toBeCloseTo(-1000 + Math.LN2, 12);
    expect(logSumExp([1000, 1000])).toBeCloseTo(1000 + Math.LN2, 12);
    expect(logDiffExp(10, 9)).toBeCloseTo(Math.log(Math.exp(10) - Math.exp(9)), 12);
    expect(logDiffExp(5, 5)).toBe(Number.NEGATIVE_INFINITY);
    expect(logDiffExp(5, 6)).toBe(Number.NEGATIVE_INFINITY);
  });

  it("matches exact analytical normal CDF, SF, erfc, and inverse CDF to < 1e-12", () => {
    expect(erfcAccurate(0)).toBe(1);
    expect(erfcAccurate(1)).toBeCloseTo(0.15729920705028513, 13);
    expect(erfcAccurate(3)).toBeCloseTo(0.00002209049699858544, 15);
    expect(erfcAccurate(-1)).toBeCloseTo(2 - 0.15729920705028513, 13);

    expect(normalPdf(0)).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 14);
    expect(normalCdf(0)).toBe(0.5);
    expect(normalCdf(1.959963984540054)).toBeCloseTo(0.975, 13);
    expect(normalSf(1.959963984540054)).toBeCloseTo(0.025, 13);
    expect(2 * normalSf(5.451310437845478)).toBeCloseTo(5e-8, 15);

    for (const p of [1e-12, 1e-8, 1e-4, 0.025, 0.25, 0.5, 0.75, 0.975, 1 - 1e-8]) {
      const z = invNormalCdf(p);
      expect(normalCdf(z)).toBeCloseTo(p, 12);
    }
  });

  it("handles extreme underflow tails (|z| > 40, mlogp = 450) with exact round-trip accuracy", () => {
    // At z = 50, p < 1e-500 (underflows standard double), yet log-space stays exact.
    const logSf50 = normalLogSf(50);
    // 4-term asymptotic check: -50^2/2 - 0.5*ln(2*pi) - ln(50) + ln(1 - 1/50^2 + 3/50^4 - 15/50^6)
    const approx =
      -1250 -
      0.5 * Math.log(2 * Math.PI) -
      Math.log(50) +
      Math.log(1 - 1 / 50 ** 2 + 3 / 50 ** 4 - 15 / 50 ** 6);
    expect(logSf50).toBeCloseTo(approx, 11);

    for (const mlogp of [1.30103, 7.30103, 25, 120, 350, 450, 2000]) {
      const z = zFromMlogp(mlogp);
      expect(mlogpFromZ(z)).toBeCloseTo(mlogp, 11);
    }

    // Genome-wide significance p = 5e-8 -> mlogp = 7.301029995663981 -> z = 5.451310437845478
    expect(zFromMlogp(-Math.log10(5e-8))).toBeCloseTo(5.451310437845478, 12);

    // Prefers raw mlogp when pval underflowed to 0.
    const recovered = zFromPvalOrMlogp(0, 450);
    expect(recovered).not.toBeNull();
    expect(recovered!.mlogp).toBe(450);
    expect(mlogpFromZ(recovered!.z)).toBeCloseTo(450, 11);
    expect(zFromPvalOrMlogp(0, null)).toBeNull();
  });

  it("matches exact chi-square upper-tail probabilities and logGamma values", () => {
    // Gamma(5) = 24 -> ln(24)
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 13);
    // Gamma(0.5) = sqrt(pi)
    expect(logGamma(0.5)).toBeCloseTo(0.5 * Math.log(Math.PI), 13);

    // df = 1: X^2 = 3.841458820694124 -> p = 0.05
    expect(chiSqCdfUpper(3.841458820694124, 1)).toBeCloseTo(0.05, 11);
    // df = 2: exact closed form P(X^2_2 >= x) = exp(-x/2)
    expect(chiSqCdfUpper(4.0, 2)).toBeCloseTo(Math.exp(-2), 13);
    expect(chiSqCdfUpper(12.0, 2)).toBeCloseTo(Math.exp(-6), 13);
    // df = 4: exact closed form (1 + x/2) * exp(-x/2)
    expect(chiSqCdfUpper(9.487729036781154, 4)).toBeCloseTo(0.05, 11);
    // df = 10: critical value 18.307038053275146 -> p = 0.05
    expect(chiSqCdfUpper(18.307038053275146, 10)).toBeCloseTo(0.05, 11);
  });
});
