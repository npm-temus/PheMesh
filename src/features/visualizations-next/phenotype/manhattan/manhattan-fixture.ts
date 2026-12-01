import type {
  ManhattanSourceDto,
  ManhattanSourcePoint,
} from "@/features/visualizations-next/phenotype/manhattan/contracts";

/**
 * A synthetic but CONTRACT-VALID Manhattan source.
 *
 * Valid is the operative word: `buildManhattanModel` refuses a source whose
 * `counts` do not reconcile with its rows, so a fixture that fakes the counts
 * cannot be built at all. Everything here is derived from the rows.
 *
 * Test-only, but it lives beside the module rather than under a test directory
 * because `f14db8d` deleted `test/` wholesale and left the config pointing into
 * it; keeping the fixture next to its subject means the next such deletion
 * takes the fixture and its tests together instead of leaving a dangling path.
 */
export function manhattanFixtureSource(
  overrides: {
    peaks?: readonly Partial<ManhattanSourcePoint>[];
    /**
     * The individually-plotted records that are NOT peak representatives.
     * Every shipped artifact carries them -- `all:all` for a typical multi-ancestry trait has
     * `displayed_unbinned_association_records = 500` -- and the artifact only
     * reconciles as aggregated + unbinned + peaks == eligible, so a fixture
     * that hardcoded an empty set left that whole third of the wire form with
     * no coverage at all.
     */
    unbinned?: readonly Partial<ManhattanSourcePoint>[];
    densityBins?: readonly { chrom: string; start: number; end: number; qMin: number; qMax: number; count: number }[];
    /**
     * Two chromosomes is a READABLE default, not a representative one. Band
     * width is what sets a density tile's width, and a 3 Mbp bin is 6.68 px
     * across two bands but only 0.73 px across a whole genome -- so the two-band
     * geometry cannot reach the paint path's one-device-pixel clamp at all.
     * `buildBands` lays out the chromosomes that `densityBins` and `peaks` name
     * rather than everything declared here, so widening this only changes the
     * geometry when the bins are widened with it.
     */
    chromosomes?: readonly { name: string; length: number }[];
  } = {},
): ManhattanSourceDto {
  const point = (index: number, partial: Partial<ManhattanSourcePoint>): ManhattanSourcePoint => ({
    recordId: `record-${index}`,
    associationId: `assoc-${index}`,
    chrom: "1",
    pos: 1_000_000 * (index + 1),
    ref: "A",
    alt: "G",
    variantId: `1:${1_000_000 * (index + 1)}:A:G`,
    rsids: [],
    pval: 1e-3,
    q: 3,
    geneName: null,
    // As in the real source, `geneName` is the first of the nearest genes.
    nearestGenes: partial.geneName ? [partial.geneName] : [],
    consequence: null,
    isPeak: false,
    significantInPeak: null,
    beta: null,
    se: null,
    af: null,
    maf: null,
    ...partial,
  });

  const peaks = (
    overrides.peaks ?? [
      { pval: 2e-9, q: 8.7, isPeak: true, geneName: "ALPHA", significantInPeak: 4, chrom: "1", pos: 20_000_000, variantId: "1:20000000:A:G" },
      { pval: 4e-7, q: 6.4, isPeak: true, geneName: "BETA", chrom: "2", pos: 30_000_000, variantId: "2:30000000:A:G" },
      { pval: 5e-4, q: 3.3, chrom: "2", pos: 60_000_000, variantId: "2:60000000:A:G" },
    ]
  ).map((partial, index) => point(index, partial));

  /* Indexed AFTER the peaks: `point` derives `recordId` from the index and
     `mergePoints` dedups on it, so a restart at zero would silently drop every
     unbinned record and leave `validateCountReconciliation` throwing. */
  const unbinned = (overrides.unbinned ?? []).map((partial, index) =>
    point(peaks.length + index, partial),
  );

  const densityBins = overrides.densityBins ?? [
    { chrom: "1", start: 0, end: 3_000_000, qMin: 0, qMax: 0.05, count: 120 },
    { chrom: "1", start: 3_000_000, end: 6_000_000, qMin: 0.05, qMax: 0.1, count: 40 },
    { chrom: "2", start: 0, end: 3_000_000, qMin: 1, qMax: 1.05, count: 9 },
  ];

  const binned = densityBins.reduce((total, bin) => total + bin.count, 0);
  return {
    recordUnit: "association_records",
    releaseId: "release-test",
    genomeBuild: "GRCh38",
    trait: "RP_TEST",
    ancestry: "bangladesh",
    chromosomes: overrides.chromosomes ?? [
      { name: "1", length: 248_956_422 },
      { name: "2", length: 242_193_529 },
    ],
    parameters: {
      peakAlgorithmVersion: "test-1",
      positionBinBp: 3_000_000,
      qBuckets: [
        { min: 0, max: 20, width: 0.05, includeMax: false },
        { min: 20, max: 40, width: 0.1, includeMax: false },
        { min: 40, max: 323, width: 0.5, includeMax: true },
      ],
    },
    counts: {
      testedVariants: binned + peaks.length + unbinned.length,
      binnedVariants: binned,
      displayedPeaks: peaks.length,
      displayedUnbinned: unbinned.length,
      representatives: peaks.filter((entry) => entry.isPeak).length,
      secondaryRepresentatives: 0,
      genomeWideRepresentatives: peaks.filter((entry) => entry.pval <= 5e-8).length,
    },
    peaks,
    unbinned,
    densityBins,
  };
}
