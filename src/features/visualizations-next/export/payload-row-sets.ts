import type { PhewasHypothesis } from "@/features/visualizations-next/phewas/contracts";
import type { DensityBin, ManhattanPoint, QqPoint, QqStratum } from "@/lib/plots/types";
import type { PublicBin } from "@/lib/pheweb/public-model";
import {
  collectFrozenExportRowSet,
  type FrozenExportRowSet,
} from "@/features/visualizations-next/export/row-set";

/* EXACTLY the keys `buildPhewasExportRowSet` emits, in its order.
   `encodeDelimitedRecord` resolves a column with no matching key to null and
   writes an empty cell, so a column listed here that the row set does not
   produce is invisible in code review and ships as a blank column forever.
   Eleven did: the ten source-record/provenance columns of the retired mart
   (`association_id`, `association_record_count`, `shadowed_record_count`,
   `source_rank`, `source_record_number`, `source_id`, `source_basename`,
   `raw_root_relative_path`, `source_content_sha256`, `has_repeated_records`)
   plus `population_af`, which this drop's `pheno_gz` does not carry.
   `num_samples`, `gene_name` and `consequence` STAY: the row set really does
   emit those keys, and their value being null on this data is the honest
   answer rather than an absent column. */
export const PHEWAS_EXPORT_COLUMNS = Object.freeze([
  "variant_id", "chrom", "pos", "ref", "alt",
  "trait", "trait_label", "category", "ancestry", "pval", "neg_log10_p",
  "at_or_below_p_value_floor", "beta", "se", "af", "maf", "num_samples",
  "num_cases", "num_controls", "gene_name", "consequence", "source_test",
] as const);

export type PhewasExportVariantIdentity = Readonly<{
  variantId: string;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
}>;

export function buildPhewasExportRowSet(
  hypotheses: readonly PhewasHypothesis[],
  releaseId: string,
  scope: "exact_eligible_rows" | "source_rows" = "exact_eligible_rows",
  variant?: PhewasExportVariantIdentity,
): FrozenExportRowSet {
  return collectFrozenExportRowSet(releaseId, scope, (add) => {
    for (const hypothesis of hypotheses) {
      add({
        variant_id: variant?.variantId ?? null,
        chrom: variant?.chrom ?? null,
        pos: variant?.pos ?? null,
        ref: variant?.ref ?? null,
        alt: variant?.alt ?? null,
        trait: hypothesis.trait,
        trait_label: hypothesis.traitLabel,
        category: hypothesis.category,
        ancestry: hypothesis.ancestry,
        pval: hypothesis.pval,
        neg_log10_p: hypothesis.q,
        at_or_below_p_value_floor: hypothesis.atPValueFloor,
        beta: hypothesis.beta,
        se: hypothesis.se,
        af: hypothesis.af,
        maf: hypothesis.maf,
        num_samples: hypothesis.numSamples,
        num_cases: hypothesis.numCases ?? null,
        num_controls: hypothesis.numControls ?? null,
        gene_name: hypothesis.geneName,
        consequence: hypothesis.consequence,
        source_test: hypothesis.sourceTest ?? null,
      });
    }
  });
}

/** Public summary ranges contain q samples/extents, never exact density counts. */
export function buildPublicSummaryRangeRowSet(bins: readonly PublicBin[], releaseId: string): FrozenExportRowSet {
  return collectFrozenExportRowSet(releaseId, "source_rows", (add) => {
    for (const bin of bins) {
      for (const q of bin.values) add({ chrom: bin.chrom, pos: bin.pos, representation: "reported_q", q, q_min: null, q_max: null, count: null });
      for (const [qMin, qMax] of bin.extents) add({ chrom: bin.chrom, pos: bin.pos, representation: "reported_extent", q: null, q_min: qMin, q_max: qMax, count: null });
    }
  });
}

/* EXACTLY the keys `buildManhattanPointExportRowSet` emits, in its order.
   Shared with `app/api/visualizations/phenotype/export/route.ts` so declared
   columns and emitted row keys cannot drift silently. Dead `association_id`
   (retired mart provenance, always null on PheWeb) is omitted, while core
   statistical and annotation columns match the public summary export. */
export const MANHATTAN_POINT_EXPORT_COLUMNS = Object.freeze([
  "variant_id", "chrom", "pos", "ref", "alt",
  "pval", "neg_log10_p", "pval_at_floor",
  "beta", "se", "af", "maf",
  "rsids", "gene_name", "nearest_genes", "consequence",
  "is_peak", "num_significant_in_peak",
] as const);

export type ManhattanPointExportInput = Omit<ManhattanPoint, "association_id"> & Readonly<{
  pval_at_floor: boolean;
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
  rsids: string;
  nearest_genes: string;
}>;

/** Artifact-shaped points plus effect estimates, frequencies, annotations, and floor flag. */
export function buildManhattanPointExportRowSet(
  points: Iterable<ManhattanPointExportInput>,
  releaseId: string,
  scope: "displayed_subset",
): FrozenExportRowSet {
  return collectFrozenExportRowSet(releaseId, scope, (add) => {
    for (const point of points) {
      add({
        variant_id: point.variant_id,
        chrom: point.chrom,
        pos: point.pos,
        ref: point.ref,
        alt: point.alt,
        pval: point.pval,
        neg_log10_p: point.neg_log10_p,
        pval_at_floor: point.pval_at_floor,
        beta: point.beta,
        se: point.se,
        af: point.af,
        maf: point.maf,
        rsids: point.rsids,
        gene_name: point.gene_name,
        nearest_genes: point.nearest_genes,
        consequence: point.consequence,
        is_peak: point.is_peak,
        num_significant_in_peak: point.num_significant_in_peak,
      });
    }
  });
}

export function buildDensityBinExportRowSet(
  bins: Iterable<DensityBin>,
  releaseId: string,
  scope: "aggregate_bins",
): FrozenExportRowSet {
  return collectFrozenExportRowSet(releaseId, scope, (add) => {
    for (const bin of bins) {
      add({
        chrom: bin.chrom,
        start: bin.start,
        end: bin.end,
        q_min: bin.q_min,
        q_max: bin.q_max,
        count: bin.count,
      });
    }
  });
}

export function buildQqExportRowSet(
  overall: readonly QqPoint[],
  strata: readonly QqStratum[],
  releaseId: string,
): FrozenExportRowSet {
  return collectFrozenExportRowSet(releaseId, "displayed_subset", (add) => {
    for (const point of overall) {
      add({
        stratum: "all",
        rank: point.rank,
        pval: point.pval,
        expected_q: point.expected_q,
        observed_q: point.observed_q,
        lower_q: point.lower_q,
        upper_q: point.upper_q,
      });
    }
    for (const stratum of strata) {
      const label = `[${stratum.min}, ${stratum.max}${stratum.include_max ? "]" : ")"}`;
      for (const point of stratum.points) {
        add({
          stratum: label,
          rank: point.rank,
          pval: point.pval,
          expected_q: point.expected_q,
          observed_q: point.observed_q,
          lower_q: point.lower_q,
          upper_q: point.upper_q,
        });
      }
    }
  });
}
