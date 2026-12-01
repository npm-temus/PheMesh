import { describe, expect, it } from "vitest";
import { binPheweb2Rows } from "@/lib/pheweb/pheweb2-binner";

const row = (pos: number, pval: number) => ({ chrom: "1", pos, ref: "A", alt: "G", pval });

describe("independent upstream Python heap parity", () => {
  it("preserves upstream equal-p-value output order after heap removal", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i + 1, .1));
    expect(binPheweb2Rows(rows).unbinned_variants.map(value => value.pos))
      .toEqual([1, 3, 7, 10, 9, 6, 8, 5, 2, 4]);
  });

  it("retains the same variant identities when stronger rows replace equal-p-value rows", () => {
    // Captured from the original Python Binner at upstream commit
    // 0e7dd3af9e09e78fcf644d029cdbe5a4c8079d59, using these exact JSON inputs.
    const original = Array.from({ length: 500 }, (_, i) => row(i + 1, .1));
    const stronger = Array.from({ length: 10 }, (_, i) => row(1000 + i, .01));
    const evicted = new Set([1, 3, 7, 15, 31, 63, 126, 127, 254, 255]);
    const expected = [...original.filter(value => !evicted.has(value.pos)), ...stronger]
      .map(value => value.pos).sort((a, b) => a - b);
    const result = binPheweb2Rows([...original, ...stronger]);
    expect(result.unbinned_variants.map(value => value.pos).sort((a, b) => a - b)).toEqual(expected);
  });
});

describe("independent upstream Python logarithmic-bin parity", () => {
  // Captured from the pinned Python Binner using these exact input doubles.
  // The middle p-value has q=0.2 in Python; V8 Math.log10 returns the adjacent
  // lower double. Neighbouring p-values ensure the fix does not snap both sides.
  it.each([
    { transition: null, expected: [0.225, 0.225, 0.175] },
    { transition: 1e-30, expected: [0.25, 0.25, 0.15] },
    { transition: 1e-60, expected: [0.3, 0.3, 0.1] },
  ])("preserves boundary sides when the final width changes ($transition)", ({ transition, expected }) => {
    const rows = Array.from({ length: 500 }, (_, i) => row(i + 1, 1e-5));
    rows.push(row(3_000_001, 0.6309573444801931));
    rows.push(row(6_000_001, 0.6309573444801932));
    rows.push(row(9_000_001, 0.6309573444801934));
    if (transition !== null) rows.push(row(12_000_001, transition));
    expect(binPheweb2Rows(rows).variant_bins).toEqual(expected.map((q, i) => ({
      chrom: "1", pos: 4_500_000 + i * 3_000_000, qvals: [q], qval_extents: [],
    })));
  });

  it.each([
    [1e-20, 0.225],
    [9.999999999999998e-21, 0.225],
    [9.999999999999903e-21, 0.25],
    [1e-40, 0.25],
    [9.999999999999997e-41, 0.25],
    [9.999999999999869e-41, 0.3],
  ])("uses strict Python q=20/40 width transitions for p=%s", (pval, expected) => {
    const rows = Array.from({ length: 500 }, (_, i) => row(i + 1, 1e-5));
    rows.push(row(3_000_001, 0.6309573444801932), row(6_000_001, pval));
    expect(binPheweb2Rows(rows).variant_bins).toEqual([
      { chrom: "1", pos: 4_500_000, qvals: [expected], qval_extents: [] },
    ]);
  });

  it.each([
    [Number.MIN_VALUE, 323.3],
    [1e-320, 320.1],
    [2.2250738585072014e-308, 307.7],
  ])("keeps finite subnormal and minimum-normal p-values in their Python bins (%s)", (pval, expected) => {
    const rows = Array.from({ length: 501 }, (_, i) => row(10_000_000 + i, 0));
    rows.push(row(3_000_001, pval));
    expect(binPheweb2Rows(rows).variant_bins).toEqual([
      { chrom: "1", pos: 4_500_000, qvals: [expected], qval_extents: [] },
    ]);
  });

  it("keeps bin width monotonic when a 20 < q <= 40 variant follows a q > 40 variant", () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(i + 1, 1e-5));
    rows.push(
      row(10_000_000, 1e-50),
      row(3_000_001, 10 ** -1.05),
      row(3_000_002, 10 ** -1.25),
      row(3_000_003, 10 ** -1.45),
      row(12_000_000, 1e-25),
      row(3_000_004, 10 ** -1.65),
    );
    expect(binPheweb2Rows(rows).variant_bins).toEqual([
      { chrom: "1", pos: 4_500_000, qvals: [], qval_extents: [[1.1, 1.7]] },
    ]);
  });

  it("widens bin width for pval === 0 and keeps overflowed pval === 0 pinned at 323", () => {
    const rows = Array.from({ length: 502 }, (_, i) => row(3_000_001 + i, 0));
    rows.push(row(6_000_001, 0.6309573444801932));
    expect(binPheweb2Rows(rows).variant_bins).toEqual([
      { chrom: "1", pos: 4_500_000, qvals: [323], qval_extents: [] },
      { chrom: "1", pos: 7_500_000, qvals: [0.3], qval_extents: [] },
    ]);
  });

  it("widens previously binned variants to 0.2 when a pval === 0 variant arrives later", () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(i + 1, 1e-5));
    rows.push(row(3_000_001, 0.6309573444801932), row(10_000_000, 0));
    expect(binPheweb2Rows(rows).variant_bins).toEqual([
      { chrom: "1", pos: 4_500_000, qvals: [0.3], qval_extents: [] },
    ]);
  });
});
