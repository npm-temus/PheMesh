import type {
  QqSourceDto,
  QqSourcePoint,
} from "@/features/visualizations-next/phenotype/qq/contracts";

/**
 * A synthetic but contract-valid QQ source, shaped like the real artifact.
 *
 * The real thing is not five curves over one null: every series carries
 * `expected_q = -log10((rank - 0.5) / ITS OWN count)` and its own Beta bounds,
 * verified against a reference multi-ancestry GWAS release to 8.9e-16. A fixture that
 * shared one null would let `perSeriesNullVerified` pass on data the production
 * artifact does not resemble, so the generator below derives each series from
 * its own count -- and `breakStratumNull` deliberately violates that, because
 * the false branch needs a fixture too.
 *
 * Log-spaced ranks, also like the artifact: they are what make the sampling
 * gaps real (median 447, maximum 486,880 on a strong-locus stratum), and the readout
 * and the rank axis are both built on that spacing.
 *
 * The series here are deliberately different shapes, one per case the chart has
 * to handle: a strong tail, a null, one below its own band, one with too few
 * ranks to be a curve, and one the source supplied nothing for.
 */

/** Ranks a log-sampler would pick: unique, ascending, 1 to `count`. */
function logSpacedRanks(count: number, target: number): number[] {
  const ranks = new Set<number>();
  const top = Math.log10(count);
  for (let index = 0; index < target; index += 1) {
    const rank = Math.round(10 ** ((index / Math.max(1, target - 1)) * top));
    ranks.add(Math.min(count, Math.max(1, rank)));
  }
  return [...ranks].sort((left, right) => left - right);
}

type Shape = {
  /** Added to `expectedQ` to get `observedQ`, per rank index (0 = strongest). */
  lift?: (index: number, rank: number) => number;
  /** Half-width of the pointwise interval. */
  halfWidth?: number;
};

function curve(
  count: number,
  target: number,
  shape: Shape = {},
  options: { nullCount?: number } = {},
): QqSourcePoint[] {
  const halfWidth = shape.halfWidth ?? 0.4;
  /* `nullCount` is the count the QUANTILES are computed against. It is the
     series' own count in every honest case; `breakStratumNull` passes a
     different one so the verifier has something to catch. */
  const nullCount = options.nullCount ?? count;
  return logSpacedRanks(count, target).map((rank, index) => {
    const expectedQ = Math.log10(nullCount) - Math.log10(rank - 0.5);
    const observedQ = Math.max(0, expectedQ + (shape.lift?.(index, rank) ?? 0));
    return {
      associationId: `assoc-${nullCount}-${rank}`,
      rank,
      pval: 10 ** -observedQ,
      expectedQ,
      observedQ,
      lowerQ: Math.max(0, expectedQ - halfWidth),
      upperQ: expectedQ + halfWidth,
    };
  });
}

export function qqFixtureSource(
  overrides: {
    lambda?: QqSourceDto["lambda"];
    ancestry?: string;
    /** Rank the strata against the ALL-MAF count, which is what a future
     *  artifact generation would have to do wrong for the caveat to be true. */
    breakStratumNull?: boolean;
  } = {},
): QqSourceDto {
  const overallCount = 100_000;
  /* Strong tail: the top five ranks sit well above their own band, and above
     p = 5e-8, so the landmark chips, the edge markers and the material counts
     all have something real to point at. */
  const overall = curve(overallCount, 170, {
    /* Five ranks well outside their own band, then a long run of ranks
       marginally outside it -- which is the real shape: 82.5% of the strong-locus trait's
       marks fall outside their own bounds and 453 of them miss by under a
       quarter of a rendered pixel. A fixture without that run cannot tell a
       raw envelope tally apart from a material one. */
    lift: (index) => (index < 5 ? 5 + (5 - index) * 0.4 : index < 60 ? 0.45 : 0),
  });

  const strata = [
    /* Too few sampled ranks to be a quantile curve: the band, the identity
       line and the rank axis are all suppressed for it. */
    { min: 0, max: 0.005, includeMax: false, count: 3, points: curve(3, 3) },
    /* Supplied nothing. Stays listed and stays disabled -- "the source supplied
       zero results" is a finding, not an absence to be hidden. */
    { min: 0.005, max: 0.01, includeMax: false, count: 0, points: [] as QqSourcePoint[] },
    /* Null-shaped: nothing material either way. */
    {
      min: 0.01,
      max: 0.05,
      includeMax: false,
      count: 40_000,
      points: curve(40_000, 165, { lift: () => 0 }, {
        nullCount: overrides.breakStratumNull ? overallCount : undefined,
      }),
    },
    /* Conservative: a run of mid ranks falls below its own lower bound by more
       than the material threshold. */
    {
      min: 0.05,
      max: 0.5,
      includeMax: true,
      count: 60_000,
      points: curve(60_000, 165, {
        lift: (index) => (index > 60 && index < 85 ? -1.2 : 0),
      }),
    },
  ];

  return {
    recordUnit: "association_records",
    releaseId: "release-test",
    genomeBuild: "GRCh38",
    trait: "RP_TEST",
    ancestry: overrides.ancestry ?? "bangladesh",
    confidence: 0.95,
    algorithmVersion: "qq-test-1",
    counts: { testedVariants: overallCount, autosomalVariants: overallCount - 500 },
    lambda: overrides.lambda ?? { computed: 1.042, reported: null, medianAutosomalPValue: 0.4812 },
    overall: { count: overallCount, points: overall },
    strata,
  };
}

/** A source with no departure anywhere -- the shape `defaultPlotFor` routes to
 *  this plot, and the one where every count must read zero. */
export function qqNullFixtureSource(): QqSourceDto {
  const count = 100_000;
  return {
    ...qqFixtureSource(),
    overall: { count, points: curve(count, 170, { lift: () => 0 }) },
    strata: [
      { min: 0, max: 0.005, includeMax: false, count: 0, points: [] },
      { min: 0.005, max: 0.01, includeMax: false, count: 0, points: [] },
      { min: 0.01, max: 0.05, includeMax: false, count: 40_000, points: curve(40_000, 165, { lift: () => 0 }) },
      { min: 0.05, max: 0.5, includeMax: true, count: 60_000, points: curve(60_000, 165, { lift: () => 0 }) },
    ],
  };
}
