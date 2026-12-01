import { expect, it } from "vitest";
import { binPheweb2Rows } from "@/lib/pheweb/pheweb2-binner";

/**
 * Golden output from the upstream Python Binner with its default configuration:
 * https://github.com/GaglianoTaliun-Lab/PheWeb2-API/blob/main/pheweb_api/models/utils.py
 * The Python oracle consumed the exact same JSON doubles, not separately
 * generated exponential values. No Python runtime is required to run this test.
 */
it("matches upstream strongest-association binning for a captured Python oracle", () => {
  const row = (pos: number, pval: number) => ({ chrom: "1", pos, ref: "A", alt: "G", pval });
  const points = Array.from({ length: 500 }, (_, i) => row(i + 1, 0.0001));
  const binned = [0.9, 0.6, 0.45, 0.3, 0.25, 0.125, 0.1].map((pval, i) => row(1000 + i, pval));

  const result = binPheweb2Rows([...points, ...binned]);

  expect(result.variant_bins).toEqual([{
    chrom: "1",
    pos: 1_500_000,
    qvals: [0.025, 0.225, 0.325, 0.525, 0.625],
    qval_extents: [[0.925, 0.975]],
  }]);
  expect(result.unbinned_variants.map((point) => point.pos).sort((a, b) => a - b))
    .toEqual(points.map((point) => point.pos));
  expect(result.unbinned_variants.every((point) => point.pval === 0.0001 && !point.peak)).toBe(true);
});
