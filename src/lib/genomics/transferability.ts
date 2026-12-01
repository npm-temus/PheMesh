import type { EffectScaleKind } from "./allele-alignment";
import {
  invNormalCdf,
  normalMillsRatio,
  normalPdf,
  normalSf,
} from "./normal-math";

export const DEFAULT_DISCOVERY_ALPHA = 5e-8;
export const DEFAULT_REPLICATION_ALPHA = 0.05;
export const DEFAULT_POWER_THRESHOLD = 0.80;

export interface ZhongPrenticeResult {
  readonly rawBeta: number;
  readonly se: number;
  readonly rawZ: number;
  readonly thresholdC: number;
  readonly ascertained: boolean;
  readonly shrunkBeta: number;
  readonly shrunkZ: number;
  readonly shrinkageFactor: number;
  /** Residual `|E[Z | mu_hat, |Z| > c] - |z_d||` verifying root convergence (`< 1e-10`). */
  readonly residual: number;
}

/**
 * Exact conditional expectation `E[Z | mu, |Z| > c]` for a two-sided truncated
 * normal `Z ~ N(mu, 1)` given `|Z| > c` (`c > 0`, `mu >= 0`).
 *
 * Uses the Mills ratio formulation when `c - mu > 3.5` to prevent tail underflow.
 */
export function truncatedNormalConditionalMean(mu: number, c: number): number {
  if (!(c > 0) || !Number.isFinite(c) || !Number.isFinite(mu)) return mu;
  if (mu < 0) return -truncatedNormalConditionalMean(-mu, c);
  if (mu === 0) return 0;

  const uMinus = c - mu;
  const uPlus = c + mu;

  // Tail-safe Mills ratio branch when both tails are deep (uMinus > 3.5).
  if (uMinus > 3.5) {
    const rMinus = normalMillsRatio(uMinus);
    const rPlus = normalMillsRatio(uPlus);
    const expRatio = Math.exp(-2 * c * mu);
    const bias = (1 - expRatio) / (rMinus + expRatio * rPlus);
    return mu + bias;
  }

  const num = normalPdf(uMinus) - normalPdf(uPlus);
  const den = normalSf(uMinus) + normalSf(uPlus);
  if (!(den > 0)) return mu;
  return mu + num / den;
}

/**
 * Zhong & Prentice (2008, Biostatistics 9:621-634) conditional maximum-likelihood
 * winner's-curse estimator for a discovery association `(beta, se)` ascertained at
 * two-sided significance threshold `alphaDiscovery` (default `5e-8`).
 *
 * Solves `E[Z | mu, |Z| > c] = |beta / se|` on `[0, |z|]` using bracketed
 * secant/bisection (guaranteed unique root because `d/dmu E[Z | mu, |Z|>c] = Var(Z | mu, |Z|>c) > 0`).
 */
export function zhongPrenticeShrinkage(
  beta: number,
  se: number,
  alphaDiscovery = DEFAULT_DISCOVERY_ALPHA,
): ZhongPrenticeResult {
  if (!Number.isFinite(beta) || !Number.isFinite(se) || !(se > 0)) {
    throw new RangeError("zhongPrenticeShrinkage requires finite beta and positive se.");
  }
  const c = Math.max(0, -invNormalCdf(alphaDiscovery / 2));
  const rawZ = beta / se;
  const absZ = Math.abs(rawZ);
  const sign = rawZ >= 0 ? 1 : -1;

  if (absZ <= c) {
    return {
      rawBeta: beta,
      se,
      rawZ,
      thresholdC: c,
      ascertained: false,
      shrunkBeta: beta,
      shrunkZ: rawZ,
      shrinkageFactor: 1,
      residual: 0,
    };
  }

  // Bracketed safeguarded secant/bisection on [0, absZ].
  let lo = 0;
  let hi = absZ;
  let fLo = truncatedNormalConditionalMean(lo, c) - absZ; // = -absZ < 0
  let fHi = truncatedNormalConditionalMean(hi, c) - absZ; // > 0
  let mu = 0.5 * (lo + hi);

  for (let iter = 0; iter < 120; iter += 1) {
    // Attempt secant step inside (lo, hi); fall back to bisection if outside or poorly conditioned.
    let candidate = 0.5 * (lo + hi);
    const denom = fHi - fLo;
    if (Math.abs(denom) > 1e-18) {
      const secant = hi - (fHi * (hi - lo)) / denom;
      const margin = 0.05 * (hi - lo);
      if (secant > lo + margin && secant < hi - margin) {
        candidate = secant;
      }
    }
    mu = candidate;
    const fMid = truncatedNormalConditionalMean(mu, c) - absZ;
    if (Math.abs(fMid) <= 1e-12 || hi - lo <= 1e-13 * Math.max(1, mu)) {
      break;
    }
    if (fMid < 0) {
      lo = mu;
      fLo = fMid;
    } else {
      hi = mu;
      fHi = fMid;
    }
  }

  const shrunkZ = sign * mu;
  const shrunkBeta = shrunkZ * se;
  const residual = Math.abs(truncatedNormalConditionalMean(mu, c) - absZ);
  const shrinkageFactor = absZ > 0 ? mu / absZ : 1;

  return {
    rawBeta: beta,
    se,
    rawZ,
    thresholdC: c,
    ascertained: true,
    shrunkBeta,
    shrunkZ,
    shrinkageFactor,
    residual,
  };
}

/**
 * Exact two-sided replication power at significance threshold `alphaReplication`
 * given a winner's-curse-shrunk discovery effect `trueBeta` and target-cohort
 * standard error `targetSe`.
 */
export function computeReplicationPower(
  trueBeta: number,
  targetSe: number,
  alphaReplication = DEFAULT_REPLICATION_ALPHA,
): {
  readonly twoSidedPower: number;
  readonly concordantOneSidedPower: number;
  readonly ncp: number;
} {
  if (!Number.isFinite(trueBeta) || !Number.isFinite(targetSe) || !(targetSe > 0)) {
    return { twoSidedPower: 0, concordantOneSidedPower: 0, ncp: 0 };
  }
  const zCrit = Math.max(0, -invNormalCdf(alphaReplication / 2));
  const ncp = Math.abs(trueBeta) / targetSe;
  const concordant = normalSf(zCrit - ncp);
  const opposite = normalSf(zCrit + ncp);
  return {
    twoSidedPower: Math.min(1, concordant + opposite),
    concordantOneSidedPower: concordant,
    ncp,
  };
}

/**
 * Five mutually exclusive cross-ancestry locus transferability states.
 */
export type TransferabilityState =
  | "direct_replication"
  | "ld_proxy_coloc_rescue"
  | "power_limited_null"
  | "ld_hitchhiking_distinct"
  | "powered_ancestry_heterogeneous";

/**
 * Structured explanation for `power_limited_null` outcomes, separating absent
 * target associations from confirmed cross-scale/unconfirmed-scale mismatches,
 * missing/invalid target standard errors, and underpowered target cohorts.
 */
export type TransferabilityNullReason =
  | "target_variant_or_trait_absent"
  | "scale_unconfirmed_or_mismatched"
  | "underpowered"
  | "missing_se";

export interface TransferabilityInput {
  readonly discoveryBeta: number;
  readonly discoverySe: number;
  readonly discoveryPval?: number | null;
  /** Optional confirmed regression scale for discovery cohort (gates cross-scale power calculation). */
  readonly discoveryScale?: EffectScaleKind | null;
  /** Optional empirical trait SD (`sdY.est`) for quantitative discovery cohort standardization. */
  readonly discoverySdY?: number | null;
  /** Target-cohort aligned lead-SNP summary stats (null if lead SNP absent from target cohort). */
  readonly targetBeta: number | null;
  readonly targetSe: number | null;
  readonly targetPval: number | null;
  /** Optional explicit flag when the target lead variant or target trait was absent/untested. */
  readonly targetAbsent?: boolean;
  /** Optional confirmed regression scale for target cohort (must match `discoveryScale` for power). */
  readonly targetScale?: EffectScaleKind | null;
  /** Optional empirical trait SD (`sdY.est`) for quantitative target cohort standardization. */
  readonly targetSdY?: number | null;
  /** Optional regional coloc posteriors linking the discovery and target 500 kb windows. */
  readonly colocPpH3?: number | null;
  readonly colocPpH4?: number | null;
  /** Optional strongest LD proxy in target cohort (`r^2` in discovery ancestry + target p-value). */
  readonly bestProxyR2?: number | null;
  readonly bestProxyPval?: number | null;
  readonly alphaDiscovery?: number;
  readonly alphaReplication?: number;
  readonly powerThreshold?: number;
}

export interface TransferabilityClassification {
  readonly state: TransferabilityState;
  readonly label: string;
  readonly reason: string;
  /** Structured explanation populated on `power_limited_null` and `null` otherwise. */
  readonly nullReason: TransferabilityNullReason | null;
  readonly shrinkage: ZhongPrenticeResult;
  readonly replicationPower: number | null;
  readonly scaleComparable: boolean;
  readonly standardizedBySdY: boolean;
  readonly concordantDirection: boolean | null;
  readonly directReplicated: boolean;
}

export type TransferabilityResult = TransferabilityClassification;

const STATE_LABELS: Readonly<Record<TransferabilityState, string>> = {
  direct_replication: "Direct replication",
  ld_proxy_coloc_rescue: "LD-proxy / coloc rescue (PP_H4 ≥ 0.8)",
  power_limited_null: "Power-limited null",
  ld_hitchhiking_distinct: "LD hitchhiking / distinct causal signal (PP_H3 ≥ 0.8)",
  powered_ancestry_heterogeneous: "Powered cohort-discordant candidate",
};

/**
 * Classify a discovery-to-target cross-ancestry locus into one of 5 mutually
 * exclusive transferability states combining Zhong–Prentice winner's-curse-shrunk
 * replication power, direct lead-SNP replication, LD proxy rescue, and 500 kb
 * `coloc.abf` (`PP_H3` / `PP_H4`).
 */
export function classifyCrossAncestryTransferability(
  input: TransferabilityInput,
): TransferabilityClassification {
  const alphaDiscovery = input.alphaDiscovery ?? DEFAULT_DISCOVERY_ALPHA;
  const alphaReplication = input.alphaReplication ?? DEFAULT_REPLICATION_ALPHA;
  const powerThreshold = input.powerThreshold ?? DEFAULT_POWER_THRESHOLD;

  const shrinkage = zhongPrenticeShrinkage(
    input.discoveryBeta,
    input.discoverySe,
    alphaDiscovery,
  );

  const hasTargetBeta = input.targetBeta !== null && Number.isFinite(input.targetBeta);
  const hasTargetSe = input.targetSe !== null && Number.isFinite(input.targetSe);
  const hasValidTargetSe = hasTargetSe && input.targetSe! > 0;
  const hasTargetPval = input.targetPval !== null && Number.isFinite(input.targetPval);
  const targetAbsent =
    input.targetAbsent === true ||
    (!hasTargetBeta && !hasTargetSe && !hasTargetPval);

  // Enforce strict scale comparability before computing replication power NCP = |beta_shrunk| / SE_target.
  // Never divide a logistic log-odds beta by a quantitative linear SE (or unconfirmed scale SE).
  // When the target lead variant or trait association is absent/untested, scale comparability cannot be
  // confirmed, and `nullReason` separates absence from genuine cross-scale / unconfirmed-scale mismatch.
  const hasScaleInfo = input.discoveryScale != null || input.targetScale != null;
  const scaleComparable = targetAbsent
    ? false
    : !hasScaleInfo
      ? true
      : (input.discoveryScale === "log_odds" && input.targetScale === "log_odds") ||
        (input.discoveryScale === "quantitative" && input.targetScale === "quantitative");

  const canStandardizeQuant =
    !targetAbsent &&
    scaleComparable &&
    input.discoveryScale === "quantitative" &&
    input.targetScale === "quantitative" &&
    typeof input.discoverySdY === "number" &&
    Number.isFinite(input.discoverySdY) &&
    input.discoverySdY > 0 &&
    typeof input.targetSdY === "number" &&
    Number.isFinite(input.targetSdY) &&
    input.targetSdY > 0;

  const missingQuantSdY =
    !targetAbsent &&
    scaleComparable &&
    input.discoveryScale === "quantitative" &&
    input.targetScale === "quantitative" &&
    !canStandardizeQuant;

  let powerInfo: ReturnType<typeof computeReplicationPower> | null = null;
  if (!targetAbsent && scaleComparable && !missingQuantSdY && hasValidTargetSe) {
    const effBeta = canStandardizeQuant ? shrinkage.shrunkBeta / input.discoverySdY! : shrinkage.shrunkBeta;
    const effSe = canStandardizeQuant ? input.targetSe! / input.targetSdY! : input.targetSe!;
    powerInfo = computeReplicationPower(effBeta, effSe, alphaReplication);
  }
  const replicationPower = powerInfo ? powerInfo.twoSidedPower : null;
  const standardizedBySdY = canStandardizeQuant && powerInfo !== null;

  const concordantDirection =
    !targetAbsent && hasTargetBeta && input.discoveryBeta !== 0
      ? Math.sign(input.targetBeta!) === Math.sign(input.discoveryBeta)
      : null;

  const directReplicated =
    !targetAbsent &&
    hasTargetPval &&
    input.targetPval! <= alphaReplication &&
    concordantDirection === true;

  const ppH3 =
    typeof input.colocPpH3 === "number" && Number.isFinite(input.colocPpH3)
      ? input.colocPpH3
      : null;
  const ppH4 =
    typeof input.colocPpH4 === "number" && Number.isFinite(input.colocPpH4)
      ? input.colocPpH4
      : null;

  // 1. Distinct causal signals (PP_H3 >= 0.8) take precedence to expose LD-hitchhiking traps!
  if (ppH3 !== null && ppH3 >= 0.8) {
    return {
      state: "ld_hitchhiking_distinct",
      label: STATE_LABELS.ld_hitchhiking_distinct,
      reason: directReplicated
        ? `Regional coloc.abf indicates distinct causal signals (PP_H3 = ${ppH3.toFixed(3)} ≥ 0.80) despite nominal lead-SNP significance (LD hitchhiking).`
        : `Regional coloc.abf indicates distinct causal signals in the 500 kb window (PP_H3 = ${ppH3.toFixed(3)} ≥ 0.80).`,
      nullReason: null,
      shrinkage,
      replicationPower,
      scaleComparable,
      standardizedBySdY,
      concordantDirection,
      directReplicated,
    };
  }

  // 2. Direct lead-SNP replication (concordant sign, p <= alpha_r, not contradicted by H3).
  if (directReplicated) {
    return {
      state: "direct_replication",
      label: STATE_LABELS.direct_replication,
      reason: `Lead SNP replicates directly with concordant direction (p = ${input.targetPval!.toExponential(2)} ≤ ${alphaReplication}).`,
      nullReason: null,
      shrinkage,
      replicationPower,
      scaleComparable,
      standardizedBySdY,
      concordantDirection,
      directReplicated: true,
    };
  }

  // 3. LD-proxy / colocalization rescue (lead SNP failed or absent, but PP_H4 >= 0.8 or proxy + coloc support).
  const proxySupported =
    typeof input.bestProxyR2 === "number" &&
    input.bestProxyR2 >= 0.6 &&
    typeof input.bestProxyPval === "number" &&
    input.bestProxyPval <= alphaReplication &&
    ppH4 !== null &&
    ppH4 >= 0.5;
  if ((ppH4 !== null && ppH4 >= 0.8) || proxySupported) {
    return {
      state: "ld_proxy_coloc_rescue",
      label: STATE_LABELS.ld_proxy_coloc_rescue,
      reason:
        ppH4 !== null && ppH4 >= 0.8
          ? `Lead SNP failed direct replication, but 500 kb coloc.abf rescues a shared causal locus (PP_H4 = ${ppH4.toFixed(3)} ≥ 0.80).`
          : `Lead SNP failed direct replication, but LD proxy (r² = ${input.bestProxyR2!.toFixed(2)}, p = ${input.bestProxyPval!.toExponential(2)}) and coloc (PP_H4 = ${ppH4!.toFixed(3)}) support locus transferability.`,
      nullReason: null,
      shrinkage,
      replicationPower,
      scaleComparable,
      standardizedBySdY,
      concordantDirection,
      directReplicated: false,
    };
  }

  // 4. Powered cohort-discordant candidate (power >= 0.80, no direct replication, PP_H4 < 0.5, PP_H3 < 0.8).
  // Internal enum value remains "powered_ancestry_heterogeneous" for backward compatibility across JSON/UI/scripts.
  const noColocSupport = ppH4 === null || ppH4 < 0.5;
  if (replicationPower !== null && replicationPower >= powerThreshold && noColocSupport) {
    return {
      state: "powered_ancestry_heterogeneous",
      label: STATE_LABELS.powered_ancestry_heterogeneous,
      reason: `Well-powered target cohort (winner's-curse-adjusted power = ${(replicationPower * 100).toFixed(1)}% ≥ ${(powerThreshold * 100).toFixed(0)}%) did not replicate the discovery signal and showed no colocalization support; powered discordance can reflect cross-ancestry LD decay, phenotype ascertainment differences, or ancestry-specific effects.`,
      nullReason: null,
      shrinkage,
      replicationPower,
      scaleComparable,
      standardizedBySdY,
      concordantDirection,
      directReplicated: false,
    };
  }

  // 5. Power-limited null (absent target, incomparable/unconfirmed regression scales, missing SE, or underpowered).
  let nullReason: TransferabilityNullReason;
  let reason: string;
  if (targetAbsent) {
    nullReason = "target_variant_or_trait_absent";
    reason =
      "Target lead variant or trait association was absent/untested in the target portal; replication power could not be evaluated.";
  } else if (!scaleComparable) {
    nullReason = "scale_unconfirmed_or_mismatched";
    reason = `Discovery (${input.discoveryScale ?? "unknown"}) and target (${input.targetScale ?? "unknown"}) do not share a confirmed comparable regression scale; cross-scale replication power is withheld.`;
  } else if (missingQuantSdY) {
    nullReason = "scale_unconfirmed_or_mismatched";
    reason =
      "Both cohorts are quantitative, but empirical sdY.est was unavailable for one or both cohorts; unstandardised quantitative replication power is withheld.";
  } else if (replicationPower === null) {
    nullReason = "missing_se";
    reason =
      "Target cohort lacks a valid positive standard error for replication power estimation and did not directly replicate or colocalize.";
  } else if (replicationPower < powerThreshold) {
    nullReason = "underpowered";
    reason = `Target cohort is underpowered after Zhong-Prentice winner's-curse shrinkage (power = ${(replicationPower * 100).toFixed(1)}% < ${(powerThreshold * 100).toFixed(0)}%); null result is power-limited rather than cohort-discordant.`;
  } else {
    nullReason = "underpowered";
    reason = `Target cohort had nominal power (${(replicationPower * 100).toFixed(1)}% ≥ ${(powerThreshold * 100).toFixed(0)}%) with suggestive but sub-threshold colocalization (PP_H4 = ${ppH4!.toFixed(3)}); locus remains unresolved rather than cohort-discordant.`;
  }

  return {
    state: "power_limited_null",
    label: STATE_LABELS.power_limited_null,
    reason,
    nullReason,
    shrinkage,
    replicationPower,
    scaleComparable,
    standardizedBySdY,
    concordantDirection,
    directReplicated: false,
  };
}

export interface LdProxyMatch {
  readonly variantId: string;
  readonly r2: number;
  readonly targetPval: number;
}

/**
 * Scan a harmonized 500 kb `coloc.abf` intersection series to identify the
 * strongest target-cohort LD proxy (`r2_1 >= minR2`, excluding the discovery
 * lead SNP itself when provided) for 5-state transferability classification.
 */
export function findBestLdProxyFromColoc(
  intersectionSeries: readonly {
    readonly variantId: string;
    readonly r2_1: number | null;
    readonly pval2: number | null;
  }[],
  options?: { readonly excludeVariantId?: string | null; readonly minR2?: number },
): LdProxyMatch | null {
  const minR2 = options?.minR2 ?? 0.6;
  const excludeId = options?.excludeVariantId ?? null;
  let best: LdProxyMatch | null = null;
  for (const pt of intersectionSeries) {
    if (excludeId && pt.variantId === excludeId) continue;
    if (
      pt.r2_1 === null ||
      !Number.isFinite(pt.r2_1) ||
      pt.r2_1 < minR2 ||
      pt.pval2 === null ||
      !Number.isFinite(pt.pval2)
    ) {
      continue;
    }
    if (
      !best ||
      pt.pval2 < best.targetPval ||
      (pt.pval2 === best.targetPval && pt.r2_1 > best.r2)
    ) {
      best = { variantId: pt.variantId, r2: pt.r2_1, targetPval: pt.pval2 };
    }
  }
  return best;
}
