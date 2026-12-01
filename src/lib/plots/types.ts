/**
 * Shared row and point shapes for Manhattan and QQ plot data exports.
 */

/** One drawn association record. Shared by `peaks[]` and `unbinned[]`. */
export interface ManhattanPoint {
  /** One retained association record. Locus navigation still uses `variant_id`. */
  association_id: string | null;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  variant_id: string;
  pval: number;
  /** Precomputed -log10(p), floored at 323 for p = 0. Prefer this over recomputing. */
  neg_log10_p: number;
  gene_name: string | null;
  consequence: string | null;
  is_peak: boolean;
  /** Only meaningful on peak representatives; null elsewhere. */
  num_significant_in_peak: number | null;
}

/**
 * One (chromosome x 3 Mb window x q-bucket) cell of the density layer, with the
 * number of variants that fell in it.
 */
export interface DensityBin {
  chrom: string;
  start: number;
  end: number;
  q_min: number;
  q_max: number;
  count: number;
}

/**
 * One QQ point. `lower_q`/`upper_q` are the exact per-rank Beta 95% interval,
 * so the confidence band needs no client-side statistics.
 */
export interface QqPoint {
  association_id: string | null;
  rank: number;
  pval: number;
  expected_q: number;
  observed_q: number;
  lower_q: number;
  upper_q: number;
}

/** One MAF stratum. Fixed contract cutpoints — NOT observed quartiles. */
export interface QqStratum {
  min: number;
  max: number;
  include_max: boolean;
  /** Can be 0. A zero-count stratum has `points: []` and must not be drawn. */
  count: number;
  points: QqPoint[];
}
