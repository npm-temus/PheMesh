import { describe, expect, it } from "vitest";
import { formatFrequency } from "@/lib/variants";

/**
 * A RARE VARIANT MUST NOT RENDER AS A MONOMORPHIC ONE.
 *
 * Every allele frequency in the UI went through `toFixed(3)` or `toFixed(4)`,
 * which print a flat `0.000` / `0.0000` for anything below 5e-4 / 5e-5. That is
 * not a rounding artefact to a reader: it states the site is not polymorphic,
 * for variants observed at roughly one in ten thousand.
 *
 * The scale, measured against `data/release/top_hits.json`:
 * **782 of 1,356 rows (57.7%) had a MAF that `toFixed(3)` rendered as `0.000`**,
 * and 405 (29.9%) survived even four decimals. Thirteen of the 39 lead variants
 * named on a phenotype page were in that band.
 *
 * The `af` inputs below are verbatim from the drop.
 */

describe("formatFrequency", () => {
  /* Real af values from top_hits.json / pheno_gz that used to print as zero. */
  it.each([
    [0.0000737, 3, "7.4e-5"],
    [0.000147, 3, "1.5e-4"],
    [0.000101, 3, "1.0e-4"],
    [0.000344, 3, "3.4e-4"],
    [0.0000473, 4, "4.7e-5"],
    /* Non-zero at four decimals ("0.0001") but off by half, so it still takes
       the exponential branch -- this is the case that made "non-zero" the wrong
       switch. */
    [0.0000661, 4, "6.6e-5"],
  ])("keeps significant figures for %p at %i decimals", (value, decimals, expected) => {
    expect(formatFrequency(value, decimals)).toBe(expected);
  });

  /* Common variants are unchanged -- this must not reformat the 42% that were
     already right, or every table's column width shifts for no reason. */
  it.each([
    [0.0621, 3, "0.062"],
    [0.152, 3, "0.152"],
    [0.216, 3, "0.216"],
    [0.5, 3, "0.500"],
    [0.000102, 4, "0.0001"],
  ])("leaves %p at %i decimals as a plain decimal", (value, decimals, expected) => {
    expect(formatFrequency(value, decimals)).toBe(expected);
  });

  /* Absent and zero are different answers, and both differ from "rounded to
     zero". A caller renders null as an em-dash or "Not supplied". */
  it("distinguishes absent from a genuine zero", () => {
    expect(formatFrequency(null)).toBeNull();
    expect(formatFrequency(undefined)).toBeNull();
    expect(formatFrequency(Number.NaN)).toBeNull();
    expect(formatFrequency(0)).toBe("0");
  });

  /* The invariant, stated twice, because "non-zero" alone is too weak: at four
     decimals 6.61e-5 renders "0.0001", which is non-zero and still overstates
     the value by half. What must hold is that the rendering keeps a significant
     digit and stays within rounding distance of the input. */
  it("never renders a non-zero frequency as zero, at either precision", () => {
    const values = [1e-2, 1e-3, 1e-4, 1e-5, 1e-6, 5e-4, 4.9e-4, 5e-5, 4.9e-5, 6.61e-5];
    for (const decimals of [3, 4] as const) {
      for (const value of values) {
        const shown = formatFrequency(value, decimals);
        expect(shown).not.toBeNull();
        expect(Number(shown)).not.toBe(0);
      }
    }
  });

  /* Each branch guarantees something different, and conflating them hides a
     real limit. The fixed branch is ordinary rounding: correct to within half a
     unit in the last displayed place, which at four decimals still means
     3.44e-4 renders "0.0003" -- a 12.8% understatement that is visible AS
     rounding because the reader can see the precision on screen. The
     exponential branch is the one that has to be tight, because it is the one
     carrying values whose magnitude the reader cannot otherwise infer. */
  const VALUES = [
    0.5, 0.216, 0.152, 0.0621, 0.001, 5e-4, 4.9e-4, 0.000344, 0.000147,
    0.000102, 6.61e-5, 4.73e-5, 7.37e-5, 1e-6,
  ];

  it("rounds the fixed branch to within half a unit in the last place", () => {
    for (const decimals of [3, 4] as const) {
      for (const value of VALUES) {
        const shown = formatFrequency(value, decimals)!;
        if (shown.includes("e")) continue;
        expect(Math.abs(Number(shown) - value)).toBeLessThanOrEqual(
          0.5 * Math.pow(10, -decimals) + Number.EPSILON,
        );
      }
    }
  });

  it("keeps the exponential branch within 5% of the value", () => {
    for (const decimals of [3, 4] as const) {
      for (const value of VALUES) {
        const shown = formatFrequency(value, decimals)!;
        if (!shown.includes("e")) continue;
        expect(Math.abs(Number(shown) - value) / value).toBeLessThan(0.05);
      }
    }
  });
});
