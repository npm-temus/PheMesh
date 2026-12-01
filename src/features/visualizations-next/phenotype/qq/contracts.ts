export type { QqSourcePoint, QqSourceDto } from "@/lib/plots/source-contracts";
import type { QqSourcePoint, QqSourceDto } from "@/lib/plots/source-contracts";

export type QqFrame = {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
};

/** Which vertical quantity the chart is drawing. */
export type QqProjection = "quantile" | "deviation";

/**
 * A plotted rank.
 *
 * `x` IS baked (it is the expected quantile against this series' own domain,
 * and no control changes it) while `y` IS NOT: the chart offers two vertical
 * projections and a baked y would be a third source of truth that the deviation
 * view silently disagrees with. The chart computes y per projection and hands
 * the result to the shared hit test.
 */
export type QqPlotPoint = QqSourcePoint & {
  id: string;
  seriesId: string;
  seriesLabel: string;
  x: number;
  color: string;
};

export type QqTableRow = {
  id: string;
  seriesId: string;
  seriesLabel: string;
  associationId: string | null;
  rank: number;
  pval: number;
  expectedQ: number;
  observedQ: number;
  lowerQ: number;
  upperQ: number;
  /** Signed distance outside this row's OWN interval; 0 inside it. */
  bandExcess: number;
};

export type QqSeriesStats = {
  drawnRanks: number;
  /** Ranks above their own upper bound by at least `MATERIAL_EXCESS_Q`. */
  aboveMaterial: number;
  /** Ranks below their own lower bound by at least `MATERIAL_EXCESS_Q`. */
  belowMaterial: number;
  maxExcess: number;
  minExcess: number;
  maxObservedQ: number;
  maxUpperQ: number;
  genomeWideRanks: number;
};

/**
 * ONE SERIES, WITH ITS OWN NULL.
 *
 * The artifact does not supply four stratum curves to be laid over the all-MAF
 * one -- it supplies five INDEPENDENT quantile plots. Verified by recomputation
 * against a reference multi-ancestry GWAS release: every stratum's `expected_q` equals
 * `-log10((rank - 0.5) / stratum.count)` to 8.9e-16, and every stratum ships its
 * own Beta bounds against its own count (a strong-locus trait, rank 1: the 0.05-0.5
 * band is 6.359-8.522 against all-MAF's 6.518-8.681). A series therefore carries
 * its own domain, its own identity line, its own envelope and its own rank axis,
 * and exactly one is drawn at a time.
 */
export type QqSeriesModel = {
  id: string;
  kind: "all-maf" | "stratum";
  label: string;
  /** Association records in this series -- the N its own null is built on. */
  count: number;
  color: string;
  /** The source supplied points for it. */
  supplied: boolean;
  /** Enough sampled ranks for a quantile curve to mean anything. */
  curve: boolean;
  /** Why the series cannot be selected, when it cannot. */
  disabledReason: string | null;
  /** Expected domain from this series' expectedQ; observed from its own
   *  observedQ, lowerQ and upperQ. NEVER shared with another series. */
  domain: { x: number; y: number };
  /** Observed - expected, over this series' points AND its band. */
  deviationDomain: { low: number; high: number };
  /** y = x, in QUANTILES. The chart projects it; the model does not bake px. */
  identity: { q0: 0; q1: number };
  /** The pointwise interval, in DATA UNITS, ordered by expectedQ ascending. */
  envelope: readonly { rank: number; expectedQ: number; lowerQ: number; upperQ: number }[];
  points: readonly QqPlotPoint[];
  /** Ascending, for the sampling-gap readout and the rank axis inverse. */
  sortedRanks: readonly number[];
  stats: QqSeriesStats;
};

export type QqModel = {
  trait: string;
  ancestry: string;
  /* UNCHANGED SHAPE, deliberately: `app/api/visualizations/phenotype/export/
     route.ts` reads exactly `parameters.{confidence, algorithmVersion,
     overallCount, strata, lambda}` off this model and nothing else. */
  parameters: {
    confidence: number;
    algorithmVersion: string;
    overallCount: number;
    strata: readonly { min: number; max: number; includeMax: boolean; count: number }[];
    lambda: QqSourceDto["lambda"];
  };
  frame: QqFrame;
  confidence: number;
  /** Index 0 is always all-MAF; the rest follow the artifact's stratum order. */
  series: readonly QqSeriesModel[];
  /** How many all-MAF ranks are drawn, against `parameters.overallCount`. */
  displayedRankCount: number;
  /**
   * Whether every supplied stratum's expected quantiles actually match its own
   * record count.
   *
   * A BOOLEAN rather than a throw: this decides one sentence of on-screen copy,
   * and a copy question must not be able to take the workspace down. It is true
   * for every artifact in this release; if a future generation ranks the strata
   * against the all-MAF null instead, the chart says so rather than drawing five
   * panels that quietly disagree with their own bands.
   */
  perSeriesNullVerified: boolean;
  tableRows: readonly QqTableRow[];
  lambda: { value: number | null; summary: string; qualification: string };
};

export type QqWorkspaceData = {
  model: QqModel;
};
