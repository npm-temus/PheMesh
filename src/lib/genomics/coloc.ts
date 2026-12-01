import { normalizeChrom } from "@/lib/constants";
import type { DatasetAncestryGroup } from "@/lib/datasets";
import {
  classifyAlleleAlignment,
  evaluatePalindromicEafConsistency,
} from "./allele-alignment";
import type { ColocTraitType } from "./coloc-eligibility";
import type { GenomeBuild } from "./genome-build";
import {
  logDiffExp,
  logSumExp,
  mlogpFromZ,
  zFromPvalOrMlogp,
} from "./normal-math";

export const DEFAULT_COLOC_PRIORS = {
  p1: 1e-4,
  p2: 1e-4,
  p12: 1e-5,
} as const;

/** Minimum −log10(p) where a float-only upstream p-value (e.g. PheWeb 1e-300 / 2.2e-308 / 5e-324) is recognized as floor-clamped when |beta/se| exceeds it. */
export const PVAL_CLAMP_FLOOR_MLOGP = 299;
/** Minimum −log10(p) for detecting a multi-SNP exact upstream p-value/mlogp ceiling plateau. */
export const PVAL_CLAMP_PLATEAU_MIN_MLOGP = 50;
/** Minimum Wald −log10(p) excess above reported −log10(p) required to classify an extreme ceiling value as upstream clamping. */
export const PVAL_CLAMP_WALD_EXCESS_MIN = 0.5;

export const WALLACE_P12_SWEEP: readonly number[] = [1e-6, 5e-6, 1e-5, 5e-5];
export const DEFAULT_CREDIBLE_SET_LEVEL = 0.95;
export const DEFAULT_MIN_CS_COVERAGE = 0.80;
export const DEFAULT_MIN_OVERLAP_SNPS = 50;
/** Minimum valid variants required to diagnose upstream p-value truncation in a regional window. */
export const PVAL_TRUNCATION_MIN_SNPS = 50;
/** Upper ceiling on max observed p-value across a window (50+ SNPs) indicating p<=0.05 (or stricter) upstream truncation. */
export const PVAL_TRUNCATION_MAX_P_CEILING = 0.055;
export const COLOC_CC_PRIOR_VAR = 0.2 * 0.2; // W = 0.04
export const COLOC_QUANT_PRIOR_SD_FRAC = 0.15; // W = (0.15 * sdY)^2
/** Fallback 1000 Genomes Phase 3 continental diploid panel size when ancestry-specific N_ref is unavailable. */
export const REFERENCE_LD_PANEL_N = 500;
/**
 * 1000 Genomes Phase 3 continental superpopulation diploid sample sizes N_ref used in the
 * approximate reference-LD-variance-adjusted conditional-Z triage screen.
 * LocusZoom LDServer computes phased haplotype correlation r over 2 * N_ref chromosomes;
 * using N_ref (rather than 2 * N_ref) provides a conservative 2x variance inflation buffer
 * against external-panel population LD mismatch (e.g., FinnGen vs 1000G EUR) and
 * discrete-haplotype kurtosis.
 */
export const REFERENCE_LD_PANEL_N_BY_ANCESTRY: Readonly<Partial<Record<DatasetAncestryGroup, number>>> = {
  European: 503,
  "East Asian": 504,
  "South Asian": 489,
  African: 661,
  "Admixed American": 347,
};
export function referenceLdPanelN(ancestryGroup?: DatasetAncestryGroup): number {
  return (ancestryGroup ? REFERENCE_LD_PANEL_N_BY_ANCESTRY[ancestryGroup] : undefined) ?? REFERENCE_LD_PANEL_N;
}
/** Two-sided p < 1e-5 critical Z for independent secondary signal detection. */
export const MULTI_SIGNAL_CONDITIONAL_Z_CRIT = 4.41717341346911;
/**
 * Total prior mass budget for the M-normalized null-flatness posterior used exclusively by the
 * H1/H2 null-cohort coverage-gate exemption: `p_flat = min(p_k, NULL_FLATNESS_PRIOR_MASS / max(1, M))`.
 * Identical to raw `activeSignalPosterior` for `M <= 1,000` (at `p_k = 1e-4`), and bounds pure-null
 * `E[flatnessPosterior | H0] < 0.1 / 1.1 ≈ 0.091 < 0.25` (by Jensen's inequality under exact lambda_GC = 1 null) across SNP densities.
 */
export const NULL_FLATNESS_PRIOR_MASS = 0.1;
/** M-normalized null-flatness posterior below which a flat/null cohort may be exempted from the 80% uniform-CS coverage gate (for non-H4/H3 unshared or ambiguous verdicts only). */
export const NULL_COHORT_MAX_ACTIVE_PP = 0.25;
/** Maximum permitted -log10(p) on any dropped/unmapped variant in a coverage-exempt null cohort (p > 1e-5). */
export const NULL_COHORT_MAX_DROPPED_MLOGP = 5.0;

const VERIFIED_SINGLE_ANCESTRY = new Set<DatasetAncestryGroup>([
  "European",
  "East Asian",
  "African",
  "South Asian",
  "Admixed American",
  "Middle Eastern",
]);

export interface ColocPriors {
  readonly p1: number;
  readonly p2: number;
  readonly p12: number;
}

export interface ColocSnpInput {
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  readonly beta: number | null;
  readonly se: number | null;
  readonly pval: number | null;
  readonly mlogp?: number | null;
  readonly af?: number | null;
  readonly maf?: number | null;
  readonly n?: number | null;
  readonly rsid?: string | null;
  /** Optional 1000G ancestry-matched r^2 against this cohort's lead SNP in the 500 kb window. */
  readonly r2ToLead?: number | null;
  /** Optional signed 1000G ancestry-matched Pearson r in [-1, 1] against this cohort's lead SNP (aligned to cohort REF/ALT). */
  readonly rToLead?: number | null;
  /**
   * True when this SNP failed reciprocal cross-build liftover (or mapped off-chromosome).
   * Retained in pre-intersection single-cohort 95% CS & sdY.est so the >=80% coverage gate
   * honestly penalizes lost CS posterior mass, while excluded from chrom:pos intersection.
   */
  readonly unmappedLiftover?: boolean;
}

export interface ColocDatasetInput {
  readonly datasetId: string;
  readonly shortName?: string;
  readonly phenocode?: string;
  readonly label?: string;
  readonly ancestryGroup: DatasetAncestryGroup;
  readonly genomeBuild: GenomeBuild;
  readonly colocType: ColocTraitType;
  /** Total sample size `N` (`cases + controls` for `cc`, total `N` for `quant`). */
  readonly n: number;
  /** Case proportion `s = cases / N` in `(0, 1)` for `cc` traits. */
  readonly s?: number;
  /** Optional known trait standard deviation for `quant`; estimated empirically via `sdY.est` if omitted. */
  readonly sdY?: number | null;
  readonly snps: readonly ColocSnpInput[];
}

export interface ColocRunOptions {
  readonly targetBuild: GenomeBuild;
  readonly windowChrom: string;
  readonly windowStart: number;
  readonly windowEnd: number;
  readonly priors?: ColocPriors;
  readonly p12Sweep?: readonly number[];
  readonly credibleSetLevel?: number;
  readonly minCsCoverage?: number;
  /** Minimum harmonized overlapping SNPs required to run `coloc.abf` (default: 50 per Online Methods). */
  readonly minOverlapSnps?: number;
  readonly allowHla?: boolean;
  /**
   * Policy for upstream p-value-truncated summary-statistic windows (`>= 50` valid variants with
   * `max(p) <= 0.055`, such as display-filtered regional endpoints or archived summary-statistic
   * subsets pre-filtered at `p < 0.05`). Defaults to `"quant"` (fails closed on quantitative
   * cohorts where `p`-truncation distorts `sdY.est` and Wakefield null calibration, while flagging
   * display-filtered case-control REST portals transparently). Pass `allowPvalTruncated: true` to
   * downgrade blocks to diagnostic flags.
   */
  readonly blockOnPvalTruncation?: "quant" | "all" | "none";
  readonly allowPvalTruncated?: boolean;
  /**
   * When true (default), exempts verifiably flat/null cohorts (M-normalized null-flatness posterior < 0.25
   * and no dropped/unmapped variant with p < 1e-5) from the >=80% uniform-CS coverage gate so genuine
   * H1/H2 ancestry-specific nulls resolve cleanly across SNP densities while active peaks still fail closed.
   */
  readonly signalAwareCoverageGate?: boolean;
}

export interface ColocPosteriorSummary {
  readonly ppH0: number;
  readonly ppH1: number;
  readonly ppH2: number;
  readonly ppH3: number;
  readonly ppH4: number;
}

export interface WallacePriorSensitivityPoint extends ColocPosteriorSummary {
  readonly p12: number;
}

export interface CredibleSetEntry {
  readonly variantId: string;
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  readonly rsid: string | null;
  readonly pip: number;
  readonly cumPip: number;
  readonly beta1?: number;
  readonly se1?: number;
  readonly pval1?: number | null;
  readonly mlogp1?: number | null;
  readonly beta2?: number;
  readonly se2?: number;
  readonly pval2?: number | null;
  readonly mlogp2?: number | null;
  readonly logAbf1?: number;
  readonly logAbf2?: number;
  /** Single-cohort pre-intersection PIPs and ancestry-matched LD r^2 to cohort lead (when available). */
  readonly pip1?: number;
  readonly pip2?: number;
  readonly r2_1?: number | null;
  readonly r2_2?: number | null;
}

export interface SingleCohortCredibleSetSummary {
  readonly validSnpCount: number;
  readonly csSize: number;
  readonly csMass: number;
  readonly retainedSnpsInIntersection: number;
  readonly retainedMass: number;
  readonly retainedFraction: number;
  readonly leadVariantId: string | null;
  readonly leadPip: number | null;
  readonly leadMlogp: number | null;
  /** Single-cohort pre-intersection Wakefield active-signal posterior `p_k * sum(ABF) / (1 + p_k * sum(ABF))`. */
  readonly activeSignalPosterior?: number;
  /** M-normalized null-flatness posterior `p_flat * sum(ABF) / (1 + p_flat * sum(ABF))` used solely by the H1/H2 null coverage exemption gate. */
  readonly flatnessPosterior?: number;
  /** Maximum `-log10(p)` among valid SNPs dropped or unmapped from the harmonized intersection. */
  readonly maxDroppedMlogp?: number;
  /** True when this flat/null cohort was exempted from the >=80% uniform-CS gate under H1/H2-aware gating. */
  readonly nullCohortCoverageExempt?: boolean;
  readonly snps: readonly CredibleSetEntry[];
}

export interface SpaDiscordanceReport {
  readonly flagged: boolean;
  readonly maxAbsMlogpDiff: number;
  readonly worstRatio: number | null;
  readonly discordantSnps: readonly {
    readonly cohort: 1 | 2;
    readonly variantId: string;
    readonly zWald: number;
    readonly zReported: number;
    readonly mlogpWald: number;
    readonly mlogpReported: number;
    readonly absMlogpDiff: number;
    readonly zRatio: number | null;
  }[];
  readonly sensitivityPosteriors: ColocPosteriorSummary | null;
  readonly verdictChanged: boolean;
}

export interface MultiSignalWarningDetail {
  readonly cohort: 1 | 2;
  readonly leadVariantId: string;
  readonly secondaryVariantId: string;
  readonly secondaryPos: number;
  readonly secondaryPval: number | null;
  readonly secondaryMlogp: number;
  readonly r2ToLead: number;
  readonly rToLead?: number | null;
  readonly usedSignedLd?: boolean;
  readonly leadZ?: number;
  readonly conditionalZ?: number;
}

export interface HarmonizedIntersectionStats {
  readonly cohort1ValidSnps: number;
  readonly cohort2ValidSnps: number;
  readonly intersectionSnps: number;
  readonly alignedSnps: number;
  readonly flippedSnps: number;
  readonly strandFlippedSnps: number;
  readonly excludedPalindromicAmbiguous: number;
  readonly excludedStrandFlipSuspected: number;
  readonly excludedIncompatible: number;
  readonly excludedMultiallelicAmbiguous: number;
  readonly palindromicNearHalfCount: number;
}

export interface PvalTruncationCohortReport {
  readonly truncated: boolean;
  readonly validSnpCount: number;
  readonly maxPval: number | null;
  readonly minMlogp: number | null;
}

export type ColocFlagCode =
  | "HLA_EXCLUDED_BY_DEFAULT"
  | "OVERLAP_FORBIDDEN"
  | "OVERLAP_OVERRIDE_ACTIVE"
  | "LOCAL_OVERLAP_UNVERIFIED"
  | "PVAL_TRUNCATED_SUMMARY_STATS"
  | "COVERAGE_GATE_FAILED"
  | "H1_H2_NULL_COVERAGE_EXEMPT"
  | "SDY_UNESTIMABLE"
  | "INSUFFICIENT_OVERLAP_SNPS"
  | "SPA_DISCORDANCE"
  | "QUANT_PVAL_DISCORDANCE"
  | "MULTI_SIGNAL_WARNING"
  | "LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED"
  | "PRIOR_SENSITIVE_H4"
  | "PALINDROMIC_NEAR_HALF_PRESENT";

export type ColocVerdict =
  | "colocalized_h4"
  | "distinct_signals_h3"
  | "single_trait_only"
  | "null_or_underpowered"
  | "ambiguous"
  | "blocked_hla"
  | "blocked_overlap"
  | "blocked_pval_truncated"
  | "blocked_sdy_unestimable"
  | "blocked_insufficient_snps"
  | "inconclusive_coverage_gate";

export interface ColocResult {
  readonly status: "ok" | "coverage_gate_failed" | "blocked" | "blocked_overlap";
  readonly verdict: ColocVerdict;
  readonly blockCode: ColocFlagCode | null;
  readonly blockReason: string | null;
  readonly flags: readonly ColocFlagCode[];
  readonly priors: ColocPriors;
  readonly cohort1SdY: number | null;
  readonly cohort2SdY: number | null;
  readonly cohort1PriorVar: number | null;
  readonly cohort2PriorVar: number | null;
  readonly harmonization: HarmonizedIntersectionStats;
  readonly posteriors: ColocPosteriorSummary | null;
  readonly priorSensitivity: readonly WallacePriorSensitivityPoint[];
  readonly priorRobustH4: boolean;
  readonly cohort1Cs: SingleCohortCredibleSetSummary | null;
  readonly cohort2Cs: SingleCohortCredibleSetSummary | null;
  readonly jointCs: readonly CredibleSetEntry[];
  readonly jointCsSize: number;
  readonly csNarrowingFactor: {
    readonly vsMinSingleCs: number | null;
    readonly vsCohort1Cs: number | null;
    readonly vsCohort2Cs: number | null;
  };
  readonly spaDiscordance: SpaDiscordanceReport;
  readonly multiSignalWarnings: readonly MultiSignalWarningDetail[];
  /** Number of variants per cohort whose upstream clamped p-value ceiling was recovered via unclamped Wald |beta/se|. */
  readonly pvalClampedRecovered?: {
    readonly cohort1: number;
    readonly cohort2: number;
  };
  /** Upstream p-value truncation diagnostics (`>= 50` valid variants with `max(p) <= 0.055`). */
  readonly pvalTruncation?: {
    readonly cohort1: PvalTruncationCohortReport;
    readonly cohort2: PvalTruncationCohortReport;
  };
  /** Compact harmonized SNP series for mirrored regional plotting (sorted by pos). */
  readonly intersectionSeries: readonly {
    readonly variantId: string;
    readonly chrom: string;
    readonly pos: number;
    readonly ref: string;
    readonly alt: string;
    readonly rsid: string | null;
    readonly beta1: number;
    readonly se1: number;
    readonly pval1: number | null;
    readonly mlogp1: number | null;
    readonly af1: number | null;
    readonly r2_1: number | null;
    readonly beta2: number;
    readonly se2: number;
    readonly pval2: number | null;
    readonly mlogp2: number | null;
    readonly af2: number | null;
    readonly r2_2: number | null;
    readonly snpPpH4: number;
    readonly inJointCs: boolean;
    /** Single-cohort pre-intersection posterior inclusion probabilities & 95% CS membership. */
    readonly pip1?: number;
    readonly pip2?: number;
    readonly inCs1?: boolean;
    readonly inCs2?: boolean;
  }[];
}

/**
 * Returns true if the genomic window overlaps the extended MHC / HLA region
 * (`chr6:25-34 Mb` on GRCh38, `chr6:25-33.5 Mb` on GRCh37), which is excluded
 * from default single-causal-variant `coloc.abf` due to extreme long-range LD.
 */
export function isHlaRegion(
  chrom: string,
  start: number,
  end: number,
  build: GenomeBuild,
): boolean {
  if (normalizeChrom(chrom) !== "6") return false;
  const hlaStart = 25_000_000;
  const hlaEnd = build === "GRCh37" ? 33_500_000 : 34_000_000;
  return start <= hlaEnd && end >= hlaStart;
}

/**
 * Empirical trait standard deviation estimator matching R `coloc:::sdY.est(vbeta, maf, n)`,
 * with optional exact linear-regression signal-variance adjustment (`vbeta + beta^2 / n`).
 *
 * Fits no-intercept OLS of `nvx_i = 2 * n_i * maf_i * (1 - maf_i)` on `oneover_i = 1 / v_i`
 * so `sdY = sqrt(sum(oneover_i * nvx_i) / sum(oneover_i^2))`.
 *
 * Returns `null` (fail closed) whenever fewer than `minSnps` valid SNPs are available
 * or the estimated variance is non-positive/non-finite. Never silently defaults to `sdY = 1`.
 */
export function estimateSdY(
  snps: readonly {
    readonly vbeta: number;
    readonly maf: number | null;
    readonly n: number;
    readonly beta?: number | null;
  }[],
  options?: { readonly minSnps?: number; readonly adjustForBeta?: boolean },
): number | null {
  const minSnps = options?.minSnps ?? 3;
  const adjustForBeta = options?.adjustForBeta ?? false;
  let num = 0;
  let den = 0;
  let valid = 0;

  for (const snp of snps) {
    if (
      !Number.isFinite(snp.vbeta) ||
      !(snp.vbeta > 0) ||
      snp.maf === null ||
      !Number.isFinite(snp.maf) ||
      !(snp.maf > 0 && snp.maf <= 0.5) ||
      !Number.isFinite(snp.n) ||
      !(snp.n > 0)
    ) {
      continue;
    }
    const betaTerm =
      adjustForBeta && typeof snp.beta === "number" && Number.isFinite(snp.beta)
        ? (snp.beta * snp.beta) / snp.n
        : 0;
    const vTot = snp.vbeta + betaTerm;
    if (!(vTot > 0) || !Number.isFinite(vTot)) continue;
    const oneover = 1 / vTot;
    const nvx = 2 * snp.n * snp.maf * (1 - snp.maf);
    num += oneover * nvx;
    den += oneover * oneover;
    valid += 1;
  }

  if (valid < minSnps || !(den > 0) || !(num > 0)) return null;
  const cf = num / den;
  if (!Number.isFinite(cf) || !(cf > 0)) return null;
  return Math.sqrt(cf);
}

/**
 * Exact Wakefield log Approximate Bayes Factor (`log(ABF)`) matching R `coloc::approx.bf.estimates`:
 * `r = W / (W + V)`, `log(ABF) = 0.5 * (log(V / (W + V)) + r * (beta / se)^2)`.
 */
export function wakefieldLogAbf(beta: number, se: number, priorVarW: number): number {
  const v = se * se;
  const wPlusV = priorVarW + v;
  const r = priorVarW / wPlusV;
  const z = beta / se;
  // log(v / (W + v)) === log(1 - r) without catastrophic precision loss when r -> 1.
  return 0.5 * (Math.log(v / wPlusV) + r * z * z);
}

/**
 * Compute `log(sum_{i != j} exp(l1[i] + l2[j]))` in O(M) time without catastrophic
 * cancellation even when a single dominant SNP carries `l1[m] = 500, l2[m] = 500`.
 */
function logSumOffDiagonal(l1: readonly number[], l2: readonly number[]): number {
  const n = l1.length;
  if (n < 2) return Number.NEGATIVE_INFINITY;

  // Pivot out the SNP maximizing l1[k] + l2[k] so the largest diagonal product is removed analytically.
  let pivot = 0;
  let maxDiag = l1[0] + l2[0];
  for (let i = 1; i < n; i += 1) {
    const d = l1[i] + l2[i];
    if (d > maxDiag) {
      maxDiag = d;
      pivot = i;
    }
  }

  const l1Rest: number[] = [];
  const l2Rest: number[] = [];
  const diagRest: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (i === pivot) continue;
    l1Rest.push(l1[i]);
    l2Rest.push(l2[i]);
    diagRest.push(l1[i] + l2[i]);
  }

  const s1Rest = logSumExp(l1Rest);
  const s2Rest = logSumExp(l2Rest);
  const diagRestSum = logSumExp(diagRest);
  const term1 = l1[pivot] + s2Rest;
  const term2 = s1Rest + l2[pivot];
  const term3 = logDiffExp(s1Rest + s2Rest, diagRestSum);
  return logSumExp([term1, term2, term3]);
}

/**
 * Exact posterior hypothesis probabilities `(PP_H0 .. PP_H4)` matching R `coloc::combine.abf`.
 */
export function combineAbfPosteriors(
  logAbf1: readonly number[],
  logAbf2: readonly number[],
  priors: ColocPriors = DEFAULT_COLOC_PRIORS,
): ColocPosteriorSummary {
  if (logAbf1.length !== logAbf2.length || logAbf1.length === 0) {
    return { ppH0: 1, ppH1: 0, ppH2: 0, ppH3: 0, ppH4: 0 };
  }
  const lsum1 = logSumExp(logAbf1);
  const lsum2 = logSumExp(logAbf2);
  const diag = logAbf1.map((v, idx) => v + logAbf2[idx]);
  const lsum12 = logSumExp(diag);
  const lsumOffDiag = logSumOffDiagonal(logAbf1, logAbf2);

  const logH0 = 0;
  const logH1 = Math.log(priors.p1) + lsum1;
  const logH2 = Math.log(priors.p2) + lsum2;
  const logH3 =
    Number.isFinite(lsumOffDiag)
      ? Math.log(priors.p1) + Math.log(priors.p2) + lsumOffDiag
      : Number.NEGATIVE_INFINITY;
  const logH4 = Math.log(priors.p12) + lsum12;

  const total = logSumExp([logH0, logH1, logH2, logH3, logH4]);
  return {
    ppH0: Math.exp(logH0 - total),
    ppH1: Math.exp(logH1 - total),
    ppH2: Math.exp(logH2 - total),
    ppH3: Number.isFinite(logH3) ? Math.exp(logH3 - total) : 0,
    ppH4: Math.exp(logH4 - total),
  };
}

function deriveMaf(snp: ColocSnpInput): number | null {
  if (typeof snp.maf === "number" && Number.isFinite(snp.maf) && snp.maf > 0 && snp.maf <= 0.5) {
    return snp.maf;
  }
  if (typeof snp.af === "number" && Number.isFinite(snp.af) && snp.af > 0 && snp.af < 1) {
    return Math.min(snp.af, 1 - snp.af);
  }
  return null;
}

function variantKeyOf(chrom: string, pos: number, ref: string, alt: string): string {
  return `${normalizeChrom(chrom)}:${pos}:${ref.trim().toUpperCase()}:${alt.trim().toUpperCase()}`;
}

interface ValidatedSnp {
  readonly variantId: string;
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  readonly beta: number;
  readonly se: number;
  readonly pval: number | null;
  readonly mlogp: number | null;
  readonly af: number | null;
  readonly maf: number | null;
  readonly n: number;
  readonly rsid: string | null;
  readonly r2ToLead: number | null;
  readonly rToLead: number | null;
  readonly unmappedLiftover: boolean;
  /** True when SAIGE underflow reported `sebeta = 0` (`se = null`) and effective SE was recovered as `|beta| / zFromMlogp(mlogp)`. */
  readonly seRecoveredFromMlogp: boolean;
  /** True when upstream clamped `pval`/`mlogp` at a ceiling below unclamped Wald `|beta / se|`. */
  readonly pvalClamped: boolean;
  readonly logAbf: number;
}

/**
 * Detect whether a cohort window exhibits a flat upstream p-value / `mlogp` ceiling
 * plateau (e.g., PheWeb clamping extreme associations at `1e-300`, `5e-324`, `1e-200`,
 * or `mlogp = 300`) where >= 2 distinct variants hit the exact same maximum reported
 * `mlogp >= 50` while having strictly larger, varying Wald `-log10(p)` from `|beta / se|`.
 */
export function detectClampedPvalCeiling(
  snps: readonly Pick<ColocSnpInput, "beta" | "se" | "pval" | "mlogp">[],
): number | null {
  let maxReported = -1;
  const entries: { readonly reportedMlogp: number; readonly waldMlogp: number }[] = [];

  for (const s of snps) {
    if (
      typeof s.beta !== "number" ||
      !Number.isFinite(s.beta) ||
      typeof s.se !== "number" ||
      !Number.isFinite(s.se) ||
      !(s.se > 0)
    ) {
      continue;
    }
    const pval =
      typeof s.pval === "number" && Number.isFinite(s.pval) && s.pval >= 0 && s.pval <= 1
        ? s.pval
        : null;
    const zInfo = zFromPvalOrMlogp(pval, s.mlogp);
    if (!zInfo) continue;
    const waldMlogp = mlogpFromZ(Math.abs(s.beta / s.se));
    if (!Number.isFinite(waldMlogp)) continue;
    if (zInfo.mlogp > maxReported) maxReported = zInfo.mlogp;
    entries.push({ reportedMlogp: zInfo.mlogp, waldMlogp });
  }

  if (maxReported < PVAL_CLAMP_PLATEAU_MIN_MLOGP) return null;

  let plateauExcessCount = 0;
  let minExcessWald = Number.POSITIVE_INFINITY;
  let maxExcessWald = Number.NEGATIVE_INFINITY;
  for (const e of entries) {
    if (Math.abs(e.reportedMlogp - maxReported) > 1e-6) continue;
    if (e.waldMlogp > maxReported + PVAL_CLAMP_WALD_EXCESS_MIN) {
      plateauExcessCount += 1;
      if (e.waldMlogp < minExcessWald) minExcessWald = e.waldMlogp;
      if (e.waldMlogp > maxExcessWald) maxExcessWald = e.waldMlogp;
    }
  }

  return plateauExcessCount >= 2 && maxExcessWald - minExcessWald > 1e-3 ? maxReported : null;
}

function isSnpPvalClamped(
  rawMlogp: number | null | undefined,
  reportedMlogp: number | null,
  waldMlogp: number,
  plateauCeiling: number | null,
): boolean {
  if (reportedMlogp === null || !Number.isFinite(waldMlogp)) return false;
  const hasExplicitMlogp =
    typeof rawMlogp === "number" && Number.isFinite(rawMlogp) && rawMlogp >= 0;
  if (
    !hasExplicitMlogp &&
    reportedMlogp >= PVAL_CLAMP_FLOOR_MLOGP &&
    waldMlogp > reportedMlogp + PVAL_CLAMP_WALD_EXCESS_MIN
  ) {
    return true;
  }
  if (
    plateauCeiling !== null &&
    Math.abs(reportedMlogp - plateauCeiling) <= 1e-6 &&
    waldMlogp > reportedMlogp + 1e-6
  ) {
    return true;
  }
  return false;
}

/**
 * Select the strongest variant in a cohort window for 1000G LD anchoring, immune to
 * upstream p-value clamping (e.g., dozens of variants tied at `pval = 1e-300`):
 * recovers unclamped Wald `-log10(p)` from `|beta / se|` on clamped variants and
 * always breaks remaining ties by Wald `-log10(p)` descending rather than genomic position.
 */
export function selectCohortLeadSnp<T extends ColocSnpInput>(snps: readonly T[]): T | null {
  const plateauCeiling = detectClampedPvalCeiling(snps);
  let best: T | null = null;
  let bestScore = -1;
  let bestWaldScore = -1;

  for (const s of snps) {
    if (s.beta === null || !Number.isFinite(s.beta)) continue;
    const pval =
      typeof s.pval === "number" && Number.isFinite(s.pval) && s.pval >= 0 && s.pval <= 1
        ? s.pval
        : null;
    const zInfo = zFromPvalOrMlogp(pval, s.mlogp);
    const hasPositiveSe = s.se !== null && Number.isFinite(s.se) && s.se > 0;
    // Allow SAIGE sebeta = 0 underflow rows when finite non-zero beta + valid pval/mlogp exist.
    if (!hasPositiveSe && (!zInfo || s.beta === 0)) continue;
    const waldScore = hasPositiveSe ? mlogpFromZ(Math.abs(s.beta / s.se!)) : zInfo!.mlogp;
    const clamped =
      hasPositiveSe &&
      isSnpPvalClamped(s.mlogp, zInfo ? zInfo.mlogp : null, waldScore, plateauCeiling);
    const score = clamped || !zInfo ? waldScore : zInfo.mlogp;
    if (!Number.isFinite(score)) continue;
    if (
      score > bestScore + 1e-9 ||
      (Math.abs(score - bestScore) <= 1e-9 &&
        Number.isFinite(waldScore) &&
        waldScore > bestWaldScore + 1e-9)
    ) {
      bestScore = score;
      bestWaldScore = Number.isFinite(waldScore) ? waldScore : score;
      best = s;
    }
  }
  return best;
}

function filterValidSnps(dataset: ColocDatasetInput): Omit<ValidatedSnp, "logAbf">[] {
  const plateauCeiling = detectClampedPvalCeiling(dataset.snps);
  const byId = new Map<string, Omit<ValidatedSnp, "logAbf">>();
  for (const raw of dataset.snps) {
    if (
      !Number.isSafeInteger(raw.pos) ||
      raw.pos < 1 ||
      typeof raw.beta !== "number" ||
      !Number.isFinite(raw.beta)
    ) {
      continue;
    }
    const pval =
      typeof raw.pval === "number" && Number.isFinite(raw.pval) && raw.pval >= 0 && raw.pval <= 1
        ? raw.pval
        : null;
    const zInfo = zFromPvalOrMlogp(pval, raw.mlogp);

    let se: number;
    let seRecoveredFromMlogp = false;
    if (typeof raw.se === "number" && Number.isFinite(raw.se) && raw.se > 0) {
      se = raw.se;
    } else if (raw.beta !== 0 && zInfo && zInfo.z > 0) {
      const recovered = Math.abs(raw.beta) / zInfo.z;
      if (!Number.isFinite(recovered) || !(recovered > 0)) continue;
      se = recovered;
      seRecoveredFromMlogp = true;
    } else {
      continue;
    }

    const waldMlogp = mlogpFromZ(Math.abs(raw.beta / se));
    const pvalClamped =
      !seRecoveredFromMlogp &&
      isSnpPvalClamped(raw.mlogp, zInfo ? zInfo.mlogp : null, waldMlogp, plateauCeiling);

    const chrom = normalizeChrom(raw.chrom);
    const ref = raw.ref.trim().toUpperCase();
    const alt = raw.alt.trim().toUpperCase();
    if (!chrom || !ref || !alt || ref === alt) continue;
    const unmappedLiftover = raw.unmappedLiftover === true;
    const variantId = unmappedLiftover
      ? `unmapped:${chrom}:${raw.pos}:${ref}:${alt}`
      : `${chrom}:${raw.pos}:${ref}:${alt}`;
    if (byId.has(variantId)) continue;
    const af =
      typeof raw.af === "number" && Number.isFinite(raw.af) && raw.af >= 0 && raw.af <= 1
        ? raw.af
        : null;
    const n =
      typeof raw.n === "number" && Number.isFinite(raw.n) && raw.n > 0 ? raw.n : dataset.n;
    const rToLead =
      typeof raw.rToLead === "number" && Number.isFinite(raw.rToLead) && raw.rToLead >= -1 && raw.rToLead <= 1
        ? raw.rToLead
        : null;
    const r2ToLead =
      typeof raw.r2ToLead === "number" && Number.isFinite(raw.r2ToLead) && raw.r2ToLead >= 0 && raw.r2ToLead <= 1
        ? raw.r2ToLead
        : rToLead !== null
          ? Math.min(1, rToLead * rToLead)
          : null;
    byId.set(variantId, {
      variantId,
      chrom,
      pos: raw.pos,
      ref,
      alt,
      beta: raw.beta,
      se,
      pval,
      mlogp: pvalClamped ? waldMlogp : zInfo ? zInfo.mlogp : null,
      af,
      maf: deriveMaf(raw),
      n,
      rsid: raw.rsid ?? null,
      r2ToLead,
      rToLead,
      unmappedLiftover,
      seRecoveredFromMlogp,
      pvalClamped,
    });
  }
  return [...byId.values()];
}

function buildSingleCohortCs(
  snps: readonly ValidatedSnp[],
  intersectionIds: ReadonlySet<string>,
  level: number,
  priorP: number,
  minCsCoverage: number,
  signalAwareCoverageGate: boolean,
): SingleCohortCredibleSetSummary {
  if (snps.length === 0) {
    return {
      validSnpCount: 0,
      csSize: 0,
      csMass: 0,
      retainedSnpsInIntersection: 0,
      retainedMass: 0,
      retainedFraction: 0,
      leadVariantId: null,
      leadPip: null,
      leadMlogp: null,
      activeSignalPosterior: 0,
      flatnessPosterior: 0,
      maxDroppedMlogp: 0,
      nullCohortCoverageExempt: false,
      snps: [],
    };
  }
  const denom = logSumExp(snps.map((s) => s.logAbf));
  const logActiveOdds = Math.log(priorP) + denom;
  const activeSignalPosterior =
    logActiveOdds > 35
      ? 1
      : logActiveOdds < -35
        ? 0
        : Math.exp(logActiveOdds) / (1 + Math.exp(logActiveOdds));

  // M-normalized null-flatness posterior for the H1/H2 coverage exemption gate ONLY.
  // Identical to activeSignalPosterior when snps.length <= 1000 (for priorP = 1e-4), and
  // bounds E[flatnessPosterior | H0] < 0.1 / 1.1 ≈ 0.091 < 0.25 under exact lambda_GC = 1 null.
  const pFlat = Math.min(priorP, NULL_FLATNESS_PRIOR_MASS / Math.max(1, snps.length));
  const logFlatOdds = Math.log(pFlat) + denom;
  const flatnessPosterior =
    logFlatOdds > 35
      ? 1
      : logFlatOdds < -35
        ? 0
        : Math.exp(logFlatOdds) / (1 + Math.exp(logFlatOdds));

  let maxDroppedMlogp = 0;
  for (const snp of snps) {
    if (!intersectionIds.has(snp.variantId)) {
      const m = snp.mlogp ?? mlogpFromZ(Math.abs(snp.beta / snp.se));
      if (m > maxDroppedMlogp) maxDroppedMlogp = m;
    }
  }

  const ranked = snps
    .map((snp) => ({ snp, pip: Math.exp(snp.logAbf - denom) }))
    .sort((a, b) => b.pip - a.pip || a.snp.pos - b.snp.pos);

  const csEntries: CredibleSetEntry[] = [];
  let cumPip = 0;
  let retainedMass = 0;
  let retainedSnps = 0;
  for (const item of ranked) {
    cumPip += item.pip;
    csEntries.push({
      variantId: item.snp.variantId,
      chrom: item.snp.chrom,
      pos: item.snp.pos,
      ref: item.snp.ref,
      alt: item.snp.alt,
      rsid: item.snp.rsid,
      pip: item.pip,
      cumPip,
      beta1: item.snp.beta,
      se1: item.snp.se,
      pval1: item.snp.pval,
      mlogp1: item.snp.mlogp,
      logAbf1: item.snp.logAbf,
    });
    if (intersectionIds.has(item.snp.variantId)) {
      retainedMass += item.pip;
      retainedSnps += 1;
    }
    if (cumPip >= level) break;
  }

  const csMass = cumPip;
  const retainedFraction = csMass > 0 ? Math.min(1, retainedMass / csMass) : 0;

  const lead = ranked[0].snp;
  const leadMlogp = lead.mlogp ?? mlogpFromZ(Math.abs(lead.beta / lead.se));
  const belowMinCoverage = retainedFraction < minCsCoverage - 1e-12;
  const nullCohortCoverageExempt =
    signalAwareCoverageGate &&
    belowMinCoverage &&
    flatnessPosterior < NULL_COHORT_MAX_ACTIVE_PP &&
    maxDroppedMlogp < NULL_COHORT_MAX_DROPPED_MLOGP;

  return {
    validSnpCount: snps.length,
    csSize: csEntries.length,
    csMass,
    retainedSnpsInIntersection: retainedSnps,
    retainedMass,
    retainedFraction,
    leadVariantId: lead.variantId,
    leadPip: ranked[0].pip,
    leadMlogp,
    activeSignalPosterior,
    flatnessPosterior,
    maxDroppedMlogp,
    nullCohortCoverageExempt,
    snps: csEntries,
  };
}

function signedZOf(
  snp: Pick<ValidatedSnp, "beta" | "se" | "pval" | "mlogp" | "pvalClamped">,
): {
  readonly absZ: number;
  readonly signedZ: number | null;
  readonly mlogp: number;
  readonly waldAbsZ: number;
} | null {
  const waldAbsZ = Math.abs(snp.beta / snp.se);
  if (snp.pvalClamped) {
    if (!Number.isFinite(waldAbsZ)) return null;
    const signedZ =
      waldAbsZ === 0 ? 0 : snp.beta > 0 ? waldAbsZ : snp.beta < 0 ? -waldAbsZ : null;
    return {
      absZ: waldAbsZ,
      signedZ,
      mlogp: mlogpFromZ(waldAbsZ),
      waldAbsZ,
    };
  }
  const zInfo = zFromPvalOrMlogp(snp.pval, snp.mlogp);
  const absZ = zInfo ? zInfo.z : waldAbsZ;
  if (!Number.isFinite(absZ)) return null;
  const signedZ =
    absZ === 0 ? 0 : snp.beta > 0 ? absZ : snp.beta < 0 ? -absZ : null;
  return {
    absZ,
    signedZ,
    mlogp: zInfo ? zInfo.mlogp : mlogpFromZ(absZ),
    waldAbsZ,
  };
}

/**
 * Approximate reference-LD-variance-adjusted conditional-Z triage screen for independent
 * secondary signals within a cohort window.
 *
 * When allele-aligned signed Pearson `rToLead` and signed `z_0`, `z_j` are available (with
 * `r^2 < 0.1`), uses the signed conditional residual numerator `|z_j - r * z_0|`, resolving
 * opposite-sign masking and folded-normal null bias. When signed `rToLead` is unavailable,
 * falls back to the conservative unsigned lower bound `max(0, |z_j| - sqrt(r^2) * |z_0|)`.
 *
 * Variance denominator `(1 - r^2) + ((1 - r^2)^2 * z_0^2) / N_ref`: LocusZoom computes
 * phased haplotype `r` over `2 * N_ref` chromosomes across 1000 Genomes Phase 3 continental
 * panels (EUR 503, EAS 504, SAS 489, AFR 661, AMR 347; fallback 500). Using diploid `N_ref`
 * rather than `2 * N_ref` provides a conservative 2x variance inflation buffer against
 * external-panel population LD mismatch (e.g., FinnGen vs 1000G EUR) and discrete-haplotype
 * kurtosis. Flagging `r^2 < 0.1` and `Z_cond >= 4.417` (two-sided `p_cond < 1e-5`) suppresses
 * single-CS LD-leakage false positives at extreme peaks while preserving triage sensitivity
 * to independent secondary signals.
 */
function detectMultiSignalWarning(
  cohortIndex: 1 | 2,
  snps: readonly Pick<
    ValidatedSnp,
    "variantId" | "pos" | "beta" | "se" | "pval" | "mlogp" | "pvalClamped" | "r2ToLead" | "rToLead"
  >[],
  ancestryGroup?: DatasetAncestryGroup,
): MultiSignalWarningDetail | null {
  if (snps.length < 2) return null;
  let lead = snps[0];
  let leadStats = signedZOf(lead);
  let leadZ = leadStats?.absZ ?? 0;
  for (const s of snps) {
    const stats = signedZOf(s);
    if (
      stats &&
      (stats.absZ > leadZ + 1e-9 ||
        (Math.abs(stats.absZ - leadZ) <= 1e-9 && stats.waldAbsZ > (leadStats?.waldAbsZ ?? -1) + 1e-9))
    ) {
      leadZ = stats.absZ;
      leadStats = stats;
      lead = s;
    }
  }
  if (!leadStats || !Number.isFinite(leadZ) || !(leadZ > 0)) return null;

  let bestSecondary: (typeof snps)[number] | null = null;
  let bestSecondaryMlogp = 0;
  let bestConditionalZ = MULTI_SIGNAL_CONDITIONAL_Z_CRIT;
  let bestUsedSignedLd = false;
  const nRef = referenceLdPanelN(ancestryGroup);
  const leadZ2 = leadZ * leadZ;
  const signedLeadZ = leadStats.signedZ;

  for (const s of snps) {
    if (s.variantId === lead.variantId) continue;
    if (s.r2ToLead === null || !(s.r2ToLead < 0.1)) continue;
    const stats = signedZOf(s);
    if (!stats) continue;
    const useSigned =
      s.rToLead !== null &&
      Number.isFinite(s.rToLead) &&
      signedLeadZ !== null &&
      stats.signedZ !== null;
    const num = useSigned
      ? Math.abs(stats.signedZ - s.rToLead! * signedLeadZ)
      : Math.max(0, stats.absZ - Math.sqrt(s.r2ToLead) * leadZ);
    if (!(num > 0)) continue;
    const oneMinusR2 = 1 - s.r2ToLead;
    const condVar = oneMinusR2 + (oneMinusR2 * oneMinusR2 * leadZ2) / nRef;
    const condZ = num / Math.sqrt(condVar);
    if (Number.isFinite(condZ) && condZ >= bestConditionalZ) {
      bestConditionalZ = condZ;
      bestSecondaryMlogp = stats.mlogp;
      bestSecondary = s;
      bestUsedSignedLd = useSigned;
    }
  }
  if (!bestSecondary || bestSecondary.r2ToLead === null) return null;
  return {
    cohort: cohortIndex,
    leadVariantId: lead.variantId,
    secondaryVariantId: bestSecondary.variantId,
    secondaryPos: bestSecondary.pos,
    secondaryPval: bestSecondary.pval,
    secondaryMlogp: bestSecondaryMlogp,
    r2ToLead: bestSecondary.r2ToLead,
    rToLead: bestSecondary.rToLead,
    usedSignedLd: bestUsedSignedLd,
    leadZ,
    conditionalZ: bestConditionalZ,
  };
}

/**
 * Run the approximate reference-LD-variance-adjusted conditional-Z triage screen on a single
 * cohort dataset (exported for multi-ancestry diagnostic aggregation).
 */
export function screenCohortMultiSignal(
  dataset: Pick<ColocDatasetInput, "ancestryGroup" | "n" | "snps">,
  cohortIndex: 1 | 2 = 1,
): { readonly warning: MultiSignalWarningDetail | null; readonly ldChecked: boolean } {
  const valid = filterValidSnps(dataset as ColocDatasetInput);
  const ldChecked = valid.some((s) => s.r2ToLead !== null);
  const warning = detectMultiSignalWarning(cohortIndex, valid, dataset.ancestryGroup);
  return { warning, ldChecked };
}

function classifyColocVerdict(posteriors: ColocPosteriorSummary): ColocVerdict {
  if (posteriors.ppH4 >= 0.8) return "colocalized_h4";
  if (posteriors.ppH3 >= 0.8) return "distinct_signals_h3";
  if (posteriors.ppH1 >= 0.8 || posteriors.ppH2 >= 0.8) return "single_trait_only";
  if (posteriors.ppH0 >= 0.5) return "null_or_underpowered";
  return "ambiguous";
}

function emptyHarmonization(c1 = 0, c2 = 0): HarmonizedIntersectionStats {
  return {
    cohort1ValidSnps: c1,
    cohort2ValidSnps: c2,
    intersectionSnps: 0,
    alignedSnps: 0,
    flippedSnps: 0,
    strandFlippedSnps: 0,
    excludedPalindromicAmbiguous: 0,
    excludedStrandFlipSuspected: 0,
    excludedIncompatible: 0,
    excludedMultiallelicAmbiguous: 0,
    palindromicNearHalfCount: 0,
  };
}

function emptySpaReport(): SpaDiscordanceReport {
  return {
    flagged: false,
    maxAbsMlogpDiff: 0,
    worstRatio: null,
    discordantSnps: [],
    sensitivityPosteriors: null,
    verdictChanged: false,
  };
}

/**
 * Detect upstream p-value-truncated summary statistics in a regional window (`>= 50` valid variants
 * with every observed p-value `<= 0.055`, e.g. display-filtered plotting endpoints or archived
 * summary-statistic subsets pre-filtered at `p < 0.05`).
 */
export function detectPvalTruncation(
  snps: readonly Pick<ColocSnpInput, "beta" | "se" | "pval" | "mlogp">[],
): PvalTruncationCohortReport {
  let validSnpCount = 0;
  let maxPval = -1;
  let minMlogp = Number.POSITIVE_INFINITY;
  for (const snp of snps) {
    const zInfo = zFromPvalOrMlogp(snp.pval, snp.mlogp);
    let p: number | null = null;
    let mlp: number | null = null;
    if (zInfo) {
      mlp = zInfo.mlogp;
      p = mlp >= 323 ? 0 : Math.pow(10, -mlp);
    } else if (
      typeof snp.beta === "number" &&
      Number.isFinite(snp.beta) &&
      typeof snp.se === "number" &&
      Number.isFinite(snp.se) &&
      snp.se > 0
    ) {
      mlp = mlogpFromZ(Math.abs(snp.beta / snp.se));
      p = mlp >= 323 ? 0 : Math.pow(10, -mlp);
    }
    if (p === null || mlp === null || !Number.isFinite(p) || !Number.isFinite(mlp)) continue;
    validSnpCount += 1;
    if (p > maxPval) maxPval = p;
    if (mlp < minMlogp) minMlogp = mlp;
  }
  if (validSnpCount === 0) {
    return { truncated: false, validSnpCount: 0, maxPval: null, minMlogp: null };
  }
  const truncated =
    validSnpCount >= PVAL_TRUNCATION_MIN_SNPS &&
    maxPval <= PVAL_TRUNCATION_MAX_P_CEILING;
  return {
    truncated,
    validSnpCount,
    maxPval,
    minMlogp,
  };
}

/**
 * Live 500 kb cross-build, cross-ancestry Wakefield `coloc.abf` + joint credible-set
 * narrowing engine with full statistical governance:
 * - Default HLA exclusion (`HLA_EXCLUDED_BY_DEFAULT`) unless `allowHla: true`.
 * - Upstream p-value truncation detection (`PVAL_TRUNCATED_SUMMARY_STATS`, fail-closed for `quant`).
 * - Empirical `sdY.est` for quantitative traits (fail-closed; never assumes SD(Y) = 1).
 * - Fail-closed allele harmonization including same-ancestry palindromic EAF-flip guard.
 * - Pre-intersection single-cohort 95% credible sets & >=80% intersection coverage gate.
 * - Wald-vs-SPA concordance via un-underflowed `mlogp` + effective-variance sensitivity.
 * - Wallace (2020) prior sensitivity sweep across `p12 ∈ {1e-6, 5e-6, 1e-5, 5e-5}`.
 * - Joint `SNP.PP_H4 ∝ ABF_1 · ABF_2` 95% credible-set narrowing without mismatched LD matrices.
 * - Ancestry-matched 1000G `MULTI_SIGNAL_WARNING` detection (`r² < 0.1` and `p < 1e-5`).
 */
export function runColocAbf(
  cohort1: ColocDatasetInput,
  cohort2: ColocDatasetInput,
  options: ColocRunOptions,
): ColocResult {
  const priors = options.priors ?? DEFAULT_COLOC_PRIORS;
  const p12Sweep = options.p12Sweep ?? WALLACE_P12_SWEEP;
  const csLevel = options.credibleSetLevel ?? DEFAULT_CREDIBLE_SET_LEVEL;
  const minCsCoverage = options.minCsCoverage ?? DEFAULT_MIN_CS_COVERAGE;
  const signalAwareCoverageGate = options.signalAwareCoverageGate ?? true;

  // 1. Default HLA exclusion gate.
  if (
    !options.allowHla &&
    isHlaRegion(options.windowChrom, options.windowStart, options.windowEnd, options.targetBuild)
  ) {
    return {
      status: "blocked",
      verdict: "blocked_hla",
      blockCode: "HLA_EXCLUDED_BY_DEFAULT",
      blockReason:
        "Window overlaps the extended MHC/HLA locus (chr6:25-34 Mb GRCh38 / 25-33.5 Mb GRCh37), where single-causal-variant coloc.abf is unreliable due to extreme long-range LD. Pass allowHla=true only for exploratory sensitivity checks.",
      flags: ["HLA_EXCLUDED_BY_DEFAULT"],
      priors,
      cohort1SdY: null,
      cohort2SdY: null,
      cohort1PriorVar: null,
      cohort2PriorVar: null,
      harmonization: emptyHarmonization(),
      posteriors: null,
      priorSensitivity: [],
      priorRobustH4: false,
      cohort1Cs: null,
      cohort2Cs: null,
      jointCs: [],
      jointCsSize: 0,
      csNarrowingFactor: { vsMinSingleCs: null, vsCohort1Cs: null, vsCohort2Cs: null },
      spaDiscordance: emptySpaReport(),
      multiSignalWarnings: [],
      intersectionSeries: [],
    };
  }

  const rawValid1 = filterValidSnps(cohort1);
  const rawValid2 = filterValidSnps(cohort2);

  // 1b. Upstream p-value truncation guard (catches p<=0.05-filtered summary-stat releases).
  const trunc1 = detectPvalTruncation(rawValid1);
  const trunc2 = detectPvalTruncation(rawValid2);
  const pvalTruncation = { cohort1: trunc1, cohort2: trunc2 };
  const truncationPolicy = options.allowPvalTruncated
    ? "none"
    : (options.blockOnPvalTruncation ?? "quant");
  const blockTrunc1 =
    trunc1.truncated &&
    (truncationPolicy === "all" || (truncationPolicy === "quant" && cohort1.colocType === "quant"));
  const blockTrunc2 =
    trunc2.truncated &&
    (truncationPolicy === "all" || (truncationPolicy === "quant" && cohort2.colocType === "quant"));

  if (blockTrunc1 || blockTrunc2) {
    const blockedParts: string[] = [];
    if (blockTrunc1) {
      blockedParts.push(
        `${cohort1.datasetId} (${trunc1.validSnpCount} SNPs, max p = ${trunc1.maxPval?.toFixed(4) ?? "n/a"})`,
      );
    }
    if (blockTrunc2) {
      blockedParts.push(
        `${cohort2.datasetId} (${trunc2.validSnpCount} SNPs, max p = ${trunc2.maxPval?.toFixed(4) ?? "n/a"})`,
      );
    }
    return {
      status: "blocked",
      verdict: "blocked_pval_truncated",
      blockCode: "PVAL_TRUNCATED_SUMMARY_STATS",
      blockReason: `Upstream summary statistics appear p-value truncated (max p <= ${PVAL_TRUNCATION_MAX_P_CEILING} across >= ${PVAL_TRUNCATION_MIN_SNPS} variants) in ${blockedParts.join(" and ")}, stripping background null variants required for pre-intersection credible-set denominators and Wakefield null calibration (E[ABF | H0] = 1). Pass allowPvalTruncated=true only for exploratory diagnostics.`,
      flags: ["PVAL_TRUNCATED_SUMMARY_STATS"],
      priors,
      cohort1SdY: null,
      cohort2SdY: null,
      cohort1PriorVar: null,
      cohort2PriorVar: null,
      harmonization: emptyHarmonization(rawValid1.length, rawValid2.length),
      posteriors: null,
      priorSensitivity: [],
      priorRobustH4: false,
      cohort1Cs: null,
      cohort2Cs: null,
      jointCs: [],
      jointCsSize: 0,
      csNarrowingFactor: { vsMinSingleCs: null, vsCohort1Cs: null, vsCohort2Cs: null },
      spaDiscordance: emptySpaReport(),
      multiSignalWarnings: [],
      pvalTruncation,
      intersectionSeries: [],
    };
  }

  // 2. Resolve trait sdY and prior variance W for each cohort (never assume sdY = 1).
  const resolvePrior = (
    dataset: ColocDatasetInput,
    validSnps: readonly Omit<ValidatedSnp, "logAbf">[],
  ): { sdY: number | null; priorVarW: number | null } => {
    if (dataset.colocType === "cc") {
      return { sdY: null, priorVarW: COLOC_CC_PRIOR_VAR };
    }
    const explicitSdY =
      typeof dataset.sdY === "number" && Number.isFinite(dataset.sdY) && dataset.sdY > 0
        ? dataset.sdY
        : null;
    const sdY =
      explicitSdY ??
      estimateSdY(
        validSnps.map((s) => ({ vbeta: s.se * s.se, maf: s.maf, n: s.n, beta: s.beta })),
        { minSnps: 3, adjustForBeta: true },
      );
    if (sdY === null) return { sdY: null, priorVarW: null };
    const w = (COLOC_QUANT_PRIOR_SD_FRAC * sdY) ** 2;
    return { sdY, priorVarW: w };
  };

  const prior1 = resolvePrior(cohort1, rawValid1);
  const prior2 = resolvePrior(cohort2, rawValid2);

  if (prior1.priorVarW === null || prior2.priorVarW === null) {
    const missingWhich =
      prior1.priorVarW === null && prior2.priorVarW === null
        ? `${cohort1.datasetId} and ${cohort2.datasetId}`
        : prior1.priorVarW === null
          ? cohort1.datasetId
          : cohort2.datasetId;
    return {
      status: "blocked",
      verdict: "blocked_sdy_unestimable",
      blockCode: "SDY_UNESTIMABLE",
      blockReason: `Quantitative trait standard deviation sdY could not be estimated via sdY.est for ${missingWhich} (requires >=3 variants with valid MAF/AF, SE, and N). Refusing to assume SD(Y) = 1.`,
      flags: ["SDY_UNESTIMABLE"],
      priors,
      cohort1SdY: prior1.sdY,
      cohort2SdY: prior2.sdY,
      cohort1PriorVar: prior1.priorVarW,
      cohort2PriorVar: prior2.priorVarW,
      harmonization: emptyHarmonization(rawValid1.length, rawValid2.length),
      posteriors: null,
      priorSensitivity: [],
      priorRobustH4: false,
      cohort1Cs: null,
      cohort2Cs: null,
      jointCs: [],
      jointCsSize: 0,
      csNarrowingFactor: { vsMinSingleCs: null, vsCohort1Cs: null, vsCohort2Cs: null },
      spaDiscordance: emptySpaReport(),
      multiSignalWarnings: [],
      intersectionSeries: [],
    };
  }

  // 3. Compute Wakefield log-ABF for ALL valid SNPs in each cohort BEFORE intersection.
  const snps1: ValidatedSnp[] = rawValid1.map((s) => ({
    ...s,
    logAbf: wakefieldLogAbf(s.beta, s.se, prior1.priorVarW!),
  }));
  const snps2: ValidatedSnp[] = rawValid2.map((s) => ({
    ...s,
    logAbf: wakefieldLogAbf(s.beta, s.se, prior2.priorVarW!),
  }));

  // 4. Harmonize intersection SNPs by chrom:pos with fail-closed allele & palindromic guards.
  const sameVerifiedAncestry =
    cohort1.ancestryGroup === cohort2.ancestryGroup &&
    VERIFIED_SINGLE_ANCESTRY.has(cohort1.ancestryGroup);

  const cohort2ByPos = new Map<string, ValidatedSnp[]>();
  for (const s2 of snps2) {
    if (s2.unmappedLiftover) continue;
    const posKey = `${s2.chrom}:${s2.pos}`;
    const list = cohort2ByPos.get(posKey);
    if (list) list.push(s2);
    else cohort2ByPos.set(posKey, [s2]);
  }

  interface MatchedPair {
    readonly variantId: string;
    readonly snp1: ValidatedSnp;
    readonly snp2: ValidatedSnp;
    readonly alignedBeta2: number;
    readonly alignedAf2: number | null;
  }

  const matched: MatchedPair[] = [];
  const usedCohort2Ids = new Set<string>();
  const intersectionIds1 = new Set<string>();
  const intersectionIds2 = new Set<string>();

  let alignedSnps = 0;
  let flippedSnps = 0;
  let strandFlippedSnps = 0;
  let excludedPalindromicAmbiguous = 0;
  let excludedStrandFlipSuspected = 0;
  let excludedIncompatible = 0;
  let excludedMultiallelicAmbiguous = 0;
  let palindromicNearHalfCount = 0;

  for (const s1 of snps1) {
    if (s1.unmappedLiftover) continue;
    const candidates = cohort2ByPos.get(`${s1.chrom}:${s1.pos}`);
    if (!candidates || candidates.length === 0) continue;

    const compatible: {
      snp2: ValidatedSnp;
      classification: ReturnType<typeof classifyAlleleAlignment>;
    }[] = [];
    let sawPalindromicAmb = false;
    let sawIncompatible = false;

    for (const cand of candidates) {
      if (usedCohort2Ids.has(cand.variantId)) continue;
      const cls = classifyAlleleAlignment(
        { ref: s1.ref, alt: s1.alt },
        { ref: cand.ref, alt: cand.alt },
      );
      if (cls.sign !== null) {
        compatible.push({ snp2: cand, classification: cls });
      } else if (cls.status === "palindromic_ambiguous") {
        sawPalindromicAmb = true;
      } else {
        sawIncompatible = true;
      }
    }

    if (compatible.length === 0) {
      if (sawPalindromicAmb) excludedPalindromicAmbiguous += 1;
      else if (sawIncompatible) excludedIncompatible += 1;
      continue;
    }
    if (compatible.length > 1) {
      // Fail closed on ambiguous multiallelic site matches.
      excludedMultiallelicAmbiguous += 1;
      continue;
    }

    const { snp2: s2, classification: cls } = compatible[0];
    const sign = cls.sign!;
    const alignedBeta2 = sign === 1 ? s2.beta : s2.beta === 0 ? 0 : -s2.beta;
    const alignedAf2 =
      s2.af === null ? null : sign === 1 ? s2.af : Number((1 - s2.af).toPrecision(12));

    if (cls.palindromic) {
      if (sameVerifiedAncestry && s1.af !== null && alignedAf2 !== null) {
        const consistency = evaluatePalindromicEafConsistency(s1.af, alignedAf2);
        if (consistency.strandFlipSuspected) {
          excludedStrandFlipSuspected += 1;
          continue;
        }
        if (consistency.palindromicNearHalf) {
          palindromicNearHalfCount += 1;
        }
      } else if (
        (s1.af !== null && evaluatePalindromicEafConsistency(null, s1.af).palindromicNearHalf) ||
        (alignedAf2 !== null && evaluatePalindromicEafConsistency(null, alignedAf2).palindromicNearHalf)
      ) {
        palindromicNearHalfCount += 1;
      }
    }

    if (cls.status === "aligned") alignedSnps += 1;
    else if (cls.status === "flipped") flippedSnps += 1;
    else strandFlippedSnps += 1;

    usedCohort2Ids.add(s2.variantId);
    intersectionIds1.add(s1.variantId);
    intersectionIds2.add(s2.variantId);
    matched.push({
      variantId: variantKeyOf(s1.chrom, s1.pos, s1.ref, s1.alt),
      snp1: s1,
      snp2: s2,
      alignedBeta2,
      alignedAf2,
    });
  }

  matched.sort((a, b) => a.snp1.pos - b.snp1.pos || a.variantId.localeCompare(b.variantId));

  const harmonization: HarmonizedIntersectionStats = {
    cohort1ValidSnps: snps1.length,
    cohort2ValidSnps: snps2.length,
    intersectionSnps: matched.length,
    alignedSnps,
    flippedSnps,
    strandFlippedSnps,
    excludedPalindromicAmbiguous,
    excludedStrandFlipSuspected,
    excludedIncompatible,
    excludedMultiallelicAmbiguous,
    palindromicNearHalfCount,
  };

  // Single-cohort 95% credible sets & intersection coverage gate (always computed before intersection check).
  const cohort1Cs = buildSingleCohortCs(
    snps1,
    intersectionIds1,
    csLevel,
    priors.p1,
    minCsCoverage,
    signalAwareCoverageGate,
  );
  const cohort2Cs = buildSingleCohortCs(
    snps2,
    intersectionIds2,
    csLevel,
    priors.p2,
    minCsCoverage,
    signalAwareCoverageGate,
  );

  // Multi-signal warnings on full cohort windows (using ancestry-matched 1000G LD & N_ref).
  const multiSignalWarnings: MultiSignalWarningDetail[] = [];
  const warn1 = detectMultiSignalWarning(1, snps1, cohort1.ancestryGroup);
  if (warn1) multiSignalWarnings.push(warn1);
  const warn2 = detectMultiSignalWarning(2, snps2, cohort2.ancestryGroup);
  if (warn2) multiSignalWarnings.push(warn2);

  const minOverlapSnps = Math.max(2, options.minOverlapSnps ?? DEFAULT_MIN_OVERLAP_SNPS);
  if (matched.length < minOverlapSnps) {
    return {
      status: "blocked",
      verdict: "blocked_insufficient_snps",
      blockCode: "INSUFFICIENT_OVERLAP_SNPS",
      blockReason: `Only ${matched.length} harmonized overlapping SNP(s) survived allele/build alignment across the 500 kb window (minimum ${minOverlapSnps} required).`,
      flags: [
        "INSUFFICIENT_OVERLAP_SNPS",
        ...(multiSignalWarnings.length > 0 ? (["MULTI_SIGNAL_WARNING"] as const) : []),
      ],
      priors,
      cohort1SdY: prior1.sdY,
      cohort2SdY: prior2.sdY,
      cohort1PriorVar: prior1.priorVarW,
      cohort2PriorVar: prior2.priorVarW,
      harmonization,
      posteriors: null,
      priorSensitivity: [],
      priorRobustH4: false,
      cohort1Cs,
      cohort2Cs,
      jointCs: [],
      jointCsSize: 0,
      csNarrowingFactor: { vsMinSingleCs: null, vsCohort1Cs: null, vsCohort2Cs: null },
      spaDiscordance: emptySpaReport(),
      multiSignalWarnings,
      intersectionSeries: [],
    };
  }

  // 5. Compute default posteriors & Wallace (2020) prior sensitivity sweep.
  const logAbf1 = matched.map((m) => m.snp1.logAbf);
  const logAbf2 = matched.map((m) => m.snp2.logAbf);
  const posteriors = combineAbfPosteriors(logAbf1, logAbf2, priors);

  const priorSensitivity: WallacePriorSensitivityPoint[] = p12Sweep.map((p12) => ({
    p12,
    ...combineAbfPosteriors(logAbf1, logAbf2, { p1: priors.p1, p2: priors.p2, p12 }),
  }));
  const priorRobustH4 =
    priorSensitivity.length > 0 && priorSensitivity.every((pt) => pt.ppH4 >= 0.8);

  // 6. Joint SNP.PP_H4 (conditional PIP P(SNP | H4)) & 95% credible-set narrowing without external LD matrices.
  const denom1Full = logSumExp(snps1.map((s) => s.logAbf));
  const denom2Full = logSumExp(snps2.map((s) => s.logAbf));
  const inCs1Set = new Set(cohort1Cs.snps.map((s) => s.variantId));
  const inCs2Set = new Set(cohort2Cs.snps.map((s) => s.variantId));

  const diagLogAbf = matched.map((_, i) => logAbf1[i] + logAbf2[i]);
  const jointDenom = logSumExp(diagLogAbf);
  const jointPips = diagLogAbf.map((v) => Math.exp(v - jointDenom));
  const rankedJoint = matched
    .map((m, idx) => ({ m, pip: jointPips[idx], idx }))
    .sort((a, b) => b.pip - a.pip || a.m.snp1.pos - b.m.snp1.pos);

  const jointCs: CredibleSetEntry[] = [];
  const inJointCsSet = new Set<string>();
  let jointCum = 0;
  for (const item of rankedJoint) {
    jointCum += item.pip;
    inJointCsSet.add(item.m.variantId);
    jointCs.push({
      variantId: item.m.variantId,
      chrom: item.m.snp1.chrom,
      pos: item.m.snp1.pos,
      ref: item.m.snp1.ref,
      alt: item.m.snp1.alt,
      rsid: item.m.snp1.rsid ?? item.m.snp2.rsid,
      pip: item.pip,
      cumPip: jointCum,
      beta1: item.m.snp1.beta,
      se1: item.m.snp1.se,
      pval1: item.m.snp1.pval,
      mlogp1: item.m.snp1.mlogp,
      beta2: item.m.alignedBeta2,
      se2: item.m.snp2.se,
      pval2: item.m.snp2.pval,
      mlogp2: item.m.snp2.mlogp,
      logAbf1: item.m.snp1.logAbf,
      logAbf2: item.m.snp2.logAbf,
      pip1: Math.exp(item.m.snp1.logAbf - denom1Full),
      pip2: Math.exp(item.m.snp2.logAbf - denom2Full),
      r2_1: item.m.snp1.r2ToLead,
      r2_2: item.m.snp2.r2ToLead,
    });
    if (jointCum >= csLevel) break;
  }

  const jointCsSize = jointCs.length;
  const minSingleCs = Math.min(cohort1Cs.csSize, cohort2Cs.csSize);
  const csNarrowingFactor = {
    vsMinSingleCs: jointCsSize > 0 && minSingleCs > 0 ? Number((minSingleCs / jointCsSize).toFixed(3)) : null,
    vsCohort1Cs: jointCsSize > 0 && cohort1Cs.csSize > 0 ? Number((cohort1Cs.csSize / jointCsSize).toFixed(3)) : null,
    vsCohort2Cs: jointCsSize > 0 && cohort2Cs.csSize > 0 ? Number((cohort2Cs.csSize / jointCsSize).toFixed(3)) : null,
  };

  // 7. Wald-vs-SPA concordance check across lead + top 95% CS SNPs (using un-underflowed mlogp).
  const discordantSnps: SpaDiscordanceReport["discordantSnps"][number][] = [];
  let maxAbsMlogpDiff = 0;
  let worstRatio: number | null = null;
  let worstRatioDist = 0;

  const checkSpaCohort = (cohortIdx: 1 | 2, cs: SingleCohortCredibleSetSummary, snpMap: Map<string, ValidatedSnp>) => {
    const inspected = cs.snps.slice(0, 20);
    for (let i = 0; i < inspected.length; i += 1) {
      const entry = inspected[i];
      if (i > 0 && entry.pip < 0.1) break;
      const snp = snpMap.get(entry.variantId);
      if (!snp || snp.pvalClamped) continue;
      const zInfo = zFromPvalOrMlogp(snp.pval, snp.mlogp);
      if (!zInfo) continue;
      const zWald = Math.abs(snp.beta / snp.se);
      const mlogpWald = mlogpFromZ(zWald);
      const absDiff = Math.abs(mlogpWald - zInfo.mlogp);
      const zRatio = zInfo.z > 1 ? zWald / zInfo.z : null;
      if (absDiff > maxAbsMlogpDiff) maxAbsMlogpDiff = absDiff;
      if (zRatio !== null) {
        const dist = Math.abs(Math.log(Math.max(1e-9, zRatio)));
        if (dist > worstRatioDist) {
          worstRatioDist = dist;
          worstRatio = zRatio;
        }
      }
      const ratioFlag = zRatio !== null && (zRatio < 0.8 || zRatio > 1.25);
      if (snp.seRecoveredFromMlogp || absDiff > 1.0 || ratioFlag) {
        discordantSnps.push({
          cohort: cohortIdx,
          variantId: snp.variantId,
          zWald,
          zReported: zInfo.z,
          mlogpWald,
          mlogpReported: zInfo.mlogp,
          absMlogpDiff: absDiff,
          zRatio,
        });
      }
    }
  };

  const snp1ById = new Map(snps1.map((s) => [s.variantId, s]));
  const snp2ById = new Map(snps2.map((s) => [s.variantId, s]));
  checkSpaCohort(1, cohort1Cs, snp1ById);
  checkSpaCohort(2, cohort2Cs, snp2ById);

  let sensitivityPosteriors: ColocPosteriorSummary | null = null;
  let verdictChanged = false;
  if (discordantSnps.length > 0) {
    const effAbf1 = matched.map((m) => {
      if (m.snp1.pvalClamped) return m.snp1.logAbf;
      const zInfo = zFromPvalOrMlogp(m.snp1.pval, m.snp1.mlogp);
      if (zInfo && zInfo.z > 0 && m.snp1.beta !== 0) {
        const seEff = Math.abs(m.snp1.beta) / zInfo.z;
        if (Number.isFinite(seEff) && seEff > 0) {
          return wakefieldLogAbf(m.snp1.beta, seEff, prior1.priorVarW!);
        }
      }
      return m.snp1.logAbf;
    });
    const effAbf2 = matched.map((m) => {
      if (m.snp2.pvalClamped) return m.snp2.logAbf;
      const zInfo = zFromPvalOrMlogp(m.snp2.pval, m.snp2.mlogp);
      if (zInfo && zInfo.z > 0 && m.snp2.beta !== 0) {
        const seEff = Math.abs(m.snp2.beta) / zInfo.z;
        if (Number.isFinite(seEff) && seEff > 0) {
          return wakefieldLogAbf(m.snp2.beta, seEff, prior2.priorVarW!);
        }
      }
      return m.snp2.logAbf;
    });
    sensitivityPosteriors = combineAbfPosteriors(effAbf1, effAbf2, priors);
    verdictChanged = classifyColocVerdict(sensitivityPosteriors) !== classifyColocVerdict(posteriors);
  }

  const spaDiscordance: SpaDiscordanceReport = {
    flagged: discordantSnps.length > 0,
    maxAbsMlogpDiff,
    worstRatio,
    discordantSnps,
    sensitivityPosteriors,
    verdictChanged,
  };

  // 8. Check >=80% single-cohort 95% credible-set intersection coverage gate (with H1/H2-aware null exemption).
  // A cohort exempted because it appeared flat/null (M-normalized flatnessPosterior < 0.25, no dropped suggestive peak)
  // cannot simultaneously claim a shared (PP_H4 >= 0.80) or distinct (PP_H3 >= 0.80) causal signal.
  const jointClaimsSharedOrDistinct = posteriors.ppH4 >= 0.8 || posteriors.ppH3 >= 0.8;
  const cohort1ExemptApplied =
    cohort1Cs.nullCohortCoverageExempt === true && !jointClaimsSharedOrDistinct;
  const cohort2ExemptApplied =
    cohort2Cs.nullCohortCoverageExempt === true && !jointClaimsSharedOrDistinct;
  const effectiveCohort1Cs: SingleCohortCredibleSetSummary =
    cohort1Cs.nullCohortCoverageExempt === cohort1ExemptApplied
      ? cohort1Cs
      : { ...cohort1Cs, nullCohortCoverageExempt: cohort1ExemptApplied };
  const effectiveCohort2Cs: SingleCohortCredibleSetSummary =
    cohort2Cs.nullCohortCoverageExempt === cohort2ExemptApplied
      ? cohort2Cs
      : { ...cohort2Cs, nullCohortCoverageExempt: cohort2ExemptApplied };

  const cohort1CoverageFailed =
    effectiveCohort1Cs.retainedFraction < minCsCoverage - 1e-12 && !cohort1ExemptApplied;
  const cohort2CoverageFailed =
    effectiveCohort2Cs.retainedFraction < minCsCoverage - 1e-12 && !cohort2ExemptApplied;
  const coverageFailed = cohort1CoverageFailed || cohort2CoverageFailed;
  const nullCoverageExempted =
    !coverageFailed && (cohort1ExemptApplied || cohort2ExemptApplied);

  const ldCheckedCohort1 = snps1.some((s) => s.r2ToLead !== null);
  const ldCheckedCohort2 = snps2.some((s) => s.r2ToLead !== null);
  const hasCcSpaDiscordance = discordantSnps.some(
    (d) => (d.cohort === 1 ? cohort1.colocType : cohort2.colocType) === "cc",
  );
  const hasQuantPvalDiscordance = discordantSnps.some(
    (d) => (d.cohort === 1 ? cohort1.colocType : cohort2.colocType) === "quant",
  );

  const flags: ColocFlagCode[] = [];
  if (trunc1.truncated || trunc2.truncated) flags.push("PVAL_TRUNCATED_SUMMARY_STATS");
  if (coverageFailed) flags.push("COVERAGE_GATE_FAILED");
  if (nullCoverageExempted) flags.push("H1_H2_NULL_COVERAGE_EXEMPT");
  if (hasCcSpaDiscordance) flags.push("SPA_DISCORDANCE");
  if (hasQuantPvalDiscordance) flags.push("QUANT_PVAL_DISCORDANCE");
  if (multiSignalWarnings.length > 0) flags.push("MULTI_SIGNAL_WARNING");
  if (!ldCheckedCohort1 || !ldCheckedCohort2) {
    flags.push("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED");
  }
  if (!coverageFailed && posteriors.ppH4 >= 0.8 && !priorRobustH4) {
    flags.push("PRIOR_SENSITIVE_H4");
  }
  if (palindromicNearHalfCount > 0) flags.push("PALINDROMIC_NEAR_HALF_PRESENT");

  const intersectionSeries = matched.map((m, idx) => ({
    variantId: m.variantId,
    chrom: m.snp1.chrom,
    pos: m.snp1.pos,
    ref: m.snp1.ref,
    alt: m.snp1.alt,
    rsid: m.snp1.rsid ?? m.snp2.rsid,
    beta1: m.snp1.beta,
    se1: m.snp1.se,
    pval1: m.snp1.pval,
    mlogp1: m.snp1.mlogp ?? mlogpFromZ(Math.abs(m.snp1.beta / m.snp1.se)),
    af1: m.snp1.af,
    r2_1: m.snp1.r2ToLead,
    beta2: m.alignedBeta2,
    se2: m.snp2.se,
    pval2: m.snp2.pval,
    mlogp2: m.snp2.mlogp ?? mlogpFromZ(Math.abs(m.snp2.beta / m.snp2.se)),
    af2: m.alignedAf2,
    r2_2: m.snp2.r2ToLead,
    snpPpH4: jointPips[idx],
    inJointCs: inJointCsSet.has(m.variantId),
    pip1: Math.exp(m.snp1.logAbf - denom1Full),
    pip2: Math.exp(m.snp2.logAbf - denom2Full),
    inCs1: inCs1Set.has(m.snp1.variantId),
    inCs2: inCs2Set.has(m.snp2.variantId),
  }));

  const pvalClampedRecovered = {
    cohort1: snps1.reduce((acc, s) => acc + (s.pvalClamped ? 1 : 0), 0),
    cohort2: snps2.reduce((acc, s) => acc + (s.pvalClamped ? 1 : 0), 0),
  };

  if (coverageFailed) {
    return {
      status: "coverage_gate_failed",
      verdict: "inconclusive_coverage_gate",
      blockCode: "COVERAGE_GATE_FAILED",
      blockReason: `Single-cohort 95% credible-set posterior mass retained in the harmonized intersection is below ${(minCsCoverage * 100).toFixed(0)}% (${cohort1.datasetId}: ${(cohort1Cs.retainedFraction * 100).toFixed(1)}%, ${cohort2.datasetId}: ${(cohort2Cs.retainedFraction * 100).toFixed(1)}%). Failing closed to prevent false H3/null verdicts from panel sparsity or unmapped liftover sites.`,
      flags,
      priors,
      cohort1SdY: prior1.sdY,
      cohort2SdY: prior2.sdY,
      cohort1PriorVar: prior1.priorVarW,
      cohort2PriorVar: prior2.priorVarW,
      harmonization,
      posteriors,
      priorSensitivity,
      priorRobustH4: false,
      cohort1Cs: effectiveCohort1Cs,
      cohort2Cs: effectiveCohort2Cs,
      jointCs,
      jointCsSize,
      csNarrowingFactor,
      spaDiscordance,
      multiSignalWarnings,
      pvalClampedRecovered,
      pvalTruncation,
      intersectionSeries,
    };
  }

  return {
    status: "ok",
    verdict: classifyColocVerdict(posteriors),
    blockCode: null,
    blockReason: null,
    flags,
    priors,
    cohort1SdY: prior1.sdY,
    cohort2SdY: prior2.sdY,
    cohort1PriorVar: prior1.priorVarW,
    cohort2PriorVar: prior2.priorVarW,
    harmonization,
    posteriors,
    priorSensitivity,
    priorRobustH4,
    cohort1Cs: effectiveCohort1Cs,
    cohort2Cs: effectiveCohort2Cs,
    jointCs,
    jointCsSize,
    csNarrowingFactor,
    spaDiscordance,
    multiSignalWarnings,
    pvalClampedRecovered,
    pvalTruncation,
    intersectionSeries,
  };
}
