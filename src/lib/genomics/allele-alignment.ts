import type { Dataset } from "@/lib/datasets";

/**
 * Target or source allele orientation for a biallelic variant.
 *
 * By PheWeb / VCF / GWAS convention across all 19 public biobanks (plus an
 * optional mounted local cohort; 20 total), `ref` is the reference (non-effect)
 * allele on the forward genome strand and `alt` is the effect allele (`beta` is
 * per copy of `alt`; `af` is the frequency of `alt`).
 */
export interface AlleleOrientation {
  readonly ref: string;
  readonly alt: string;
}

/**
 * Harmonization outcome comparing a cohort's `(sourceRef, sourceAlt)` against
 * a chosen target `(targetRef, targetAlt)` orientation.
 *
 * - `aligned`: exact REF/ALT match (`sign = +1`).
 * - `flipped`: exact REF↔ALT swap on a non-palindromic variant (`sign = -1`,
 *   `alignedBeta = -beta`, `alignedAf = 1 - af`).
 * - `strand_flipped`: non-palindromic SNV complement match on opposite strand
 *   (`sign = +1`).
 * - `strand_and_allele_flipped`: non-palindromic SNV complement + allele swap
 *   (`sign = -1`).
 * - `palindromic_ambiguous`: palindromic SNV (`A/T` or `C/G`) whose alleles
 *   are swapped (`A/T` vs `T/A` or `C/G` vs `G/C`). Fail-closed: `sign = null`
 *   so an ambiguous strand/allele orientation is never silently flipped.
 * - `palindromic_strand_flip_suspected`: palindromic SNV (`A/T` or `C/G`) with
 *   matching forward alleles whose EAF is complementary (`f_i + f_0 ≈ 1`) to a
 *   same-ancestry reference cohort outside the `[0.42, 0.58]` uninformative
 *   band (`STRAND_FLIP_SUSPECTED`). Fail-closed: `sign = null`.
 * - `incompatible`: mismatched or multiallelic alleles (e.g., `C/A` vs `C/T`).
 *   Fail-closed: `sign = null`.
 */
export type AlleleAlignmentStatus =
  | "aligned"
  | "flipped"
  | "strand_flipped"
  | "strand_and_allele_flipped"
  | "palindromic_ambiguous"
  | "palindromic_strand_flip_suspected"
  | "incompatible";

export interface AlleleAlignmentClassification {
  readonly status: AlleleAlignmentStatus;
  /** `+1` keeps raw β/AF, `-1` negates β and complements AF (`1 - af`), `null` fails closed. */
  readonly sign: 1 | -1 | null;
  /** True when the target or source alleles form a palindromic A/T or C/G SNV. */
  readonly palindromic: boolean;
  /** True when a palindromic SNV has EAF in `[0.42, 0.58]` where strand cannot be verified from EAF alone. */
  readonly palindromicNearHalf?: boolean;
  /** Machine-readable failure code set when same-ancestry palindromic strand inversion is suspected. */
  readonly strandFlipCode?: "STRAND_FLIP_SUSPECTED";
  /** Plain-English explanation shown in tooltips, banners, and exports. */
  readonly reason: string;
}

export interface PalindromicEafConsistencyOptions {
  /** Half-width around 0.5 treated as uninformative (`[0.5 - w, 0.5 + w]`, default `0.08` → `[0.42, 0.58]`). */
  readonly nearHalfHalfWidth?: number;
  /** Maximum tolerance for `|f_i + f_0 - 1|` to suspect a complementary strand flip (default `0.15`). */
  readonly complementTolerance?: number;
  /** Minimum direct divergence `|f_i - f_0|` required to trigger a strand-flip warning (default `0.20`). */
  readonly minDivergence?: number;
}

export interface PalindromicEafConsistencyResult {
  readonly outcome: "consistent" | "near_half" | "strand_flip_suspected" | "insufficient_data";
  readonly palindromicNearHalf: boolean;
  readonly strandFlipSuspected: boolean;
  readonly code?: "STRAND_FLIP_SUSPECTED";
  readonly reason: string;
}

/**
 * Confirmed or inferred statistical scale of an association's β estimate.
 *
 * `log_odds` is assigned ONLY when `dataset.binaryEffectScale === "log_odds"`
 * AND the phenotype has case/control counts, upholding the repository's rule
 * that OR = exp(β) is never fabricated from unconfirmed binary or linear scales.
 */
export type EffectScaleKind =
  | "log_odds"
  | "binary_unconfirmed"
  | "quantitative"
  | "unspecified";

export interface RawAssociationStats {
  readonly pval: number | null;
  readonly beta: number | null;
  readonly se: number | null;
  readonly af: number | null;
  readonly caseAf?: number | null;
  readonly controlAf?: number | null;
  readonly maf?: number | null;
  readonly effectScale: EffectScaleKind;
}

export interface AlignedAssociationStats {
  readonly classification: AlleleAlignmentClassification;
  readonly targetRef: string;
  readonly targetAlt: string;
  readonly sourceRef: string;
  readonly sourceAlt: string;
  readonly effectScale: EffectScaleKind;
  readonly rawBeta: number | null;
  readonly rawSe: number | null;
  readonly rawAf: number | null;
  readonly alignedBeta: number | null;
  readonly alignedSe: number | null;
  readonly ci95: readonly [number, number] | null;
  /** Populated ONLY when `effectScale === "log_odds"` and `alignedBeta` is finite. */
  readonly alignedOr: number | null;
  /** Populated ONLY when `effectScale === "log_odds"` and `ci95` is finite. */
  readonly alignedOrCi95: readonly [number, number] | null;
  readonly alignedAf: number | null;
  readonly alignedCaseAf: number | null;
  readonly alignedControlAf: number | null;
}

export interface CohortOverlapWarning {
  readonly id: string;
  readonly label: string;
  readonly datasetIds: readonly string[];
  readonly explanation: string;
}

const Z95 = 1.96;
const BASE_COMPLEMENT: Readonly<Record<string, string>> = {
  A: "T",
  T: "A",
  C: "G",
  G: "C",
};

function cleanAllele(allele: string): string {
  return allele.trim().toUpperCase();
}

export function complementBase(base: string): string | null {
  const cleaned = cleanAllele(base);
  return cleaned.length === 1 ? (BASE_COMPLEMENT[cleaned] ?? null) : null;
}

/** True for single-base A/T or C/G SNVs whose reverse complement equals an allele swap. */
export function isPalindromicSnv(ref: string, alt: string): boolean {
  const r = cleanAllele(ref);
  const a = cleanAllele(alt);
  if (r.length !== 1 || a.length !== 1) return false;
  return (r === "A" && a === "T") || (r === "T" && a === "A") || (r === "C" && a === "G") || (r === "G" && a === "C");
}

function isSingleBaseSnv(ref: string, alt: string): boolean {
  const r = cleanAllele(ref);
  const a = cleanAllele(alt);
  return r.length === 1 && a.length === 1 && r in BASE_COMPLEMENT && a in BASE_COMPLEMENT && r !== a;
}

export function swapOrientation(orientation: AlleleOrientation): AlleleOrientation {
  return { ref: cleanAllele(orientation.alt), alt: cleanAllele(orientation.ref) };
}

/**
 * Classify how a source cohort's `(sourceRef, sourceAlt)` aligns to `(targetRef, targetAlt)`.
 *
 * Fail-closed on:
 * - mismatched / multiallelic alleles (`incompatible`)
 * - swapped palindromic A/T or C/G SNVs (`palindromic_ambiguous`)
 * - indels that do not match directly or via exact REF↔ALT swap (indels are never strand-complemented)
 */
export function classifyAlleleAlignment(
  target: AlleleOrientation,
  source: AlleleOrientation,
): AlleleAlignmentClassification {
  const tRef = cleanAllele(target.ref);
  const tAlt = cleanAllele(target.alt);
  const sRef = cleanAllele(source.ref);
  const sAlt = cleanAllele(source.alt);
  const palindromic = isPalindromicSnv(tRef, tAlt) || isPalindromicSnv(sRef, sAlt);

  if ((!tRef && !tAlt) || (!sRef && !sAlt) || tRef === tAlt || sRef === sAlt) {
    return {
      status: "incompatible",
      sign: null,
      palindromic,
      reason: `Degenerate or missing alleles (${sRef || "∅"}/${sAlt || "∅"} vs ${tRef || "∅"}/${tAlt || "∅"}).`,
    };
  }

  // 1. Exact forward-strand match.
  if (sRef === tRef && sAlt === tAlt) {
    return {
      status: "aligned",
      sign: 1,
      palindromic,
      reason: palindromic
        ? `Matches ${tRef}→${tAlt} on forward reference strand (palindromic SNV: verify strand convention if comparing external cohorts).`
        : `Matches target orientation (${tRef}→${tAlt}); effect allele is ${tAlt}.`,
    };
  }

  // 2. Exact REF ↔ ALT swap.
  if (sRef === tAlt && sAlt === tRef) {
    if (palindromic) {
      return {
        status: "palindromic_ambiguous",
        sign: null,
        palindromic: true,
        reason: `Palindromic SNV (${sRef}/${sAlt} vs ${tRef}/${tAlt}): allele swap cannot be distinguished from opposite-strand reporting; excluded from aligned β/AF.`,
      };
    }
    return {
      status: "flipped",
      sign: -1,
      palindromic: false,
      reason: `Alleles swapped (${sRef}→${sAlt} vs ${tRef}→${tAlt}): β negated and effect-allele frequency set to 1 − AF.`,
    };
  }

  // 3. Opposite-strand complement check — strictly restricted to non-palindromic SNVs.
  if (!palindromic && isSingleBaseSnv(tRef, tAlt) && isSingleBaseSnv(sRef, sAlt)) {
    const cRef = complementBase(sRef);
    const cAlt = complementBase(sAlt);
    if (cRef === tRef && cAlt === tAlt) {
      return {
        status: "strand_flipped",
        sign: 1,
        palindromic: false,
        reason: `Complement-strand match (${sRef}→${sAlt} complements ${tRef}→${tAlt}): same effect allele (${tAlt}), β and AF preserved.`,
      };
    }
    if (cRef === tAlt && cAlt === tRef) {
      return {
        status: "strand_and_allele_flipped",
        sign: -1,
        palindromic: false,
        reason: `Complement-strand allele swap (${sRef}→${sAlt} vs ${tRef}→${tAlt}): β negated and effect-allele frequency set to 1 − AF.`,
      };
    }
  }

  return {
    status: "incompatible",
    sign: null,
    palindromic,
    reason: `Allele mismatch (${sRef}/${sAlt} is incompatible with ${tRef}/${tAlt}); excluded from aligned β/AF.`,
  };
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveFiniteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function flipFrequency(af: number | null, sign: 1 | -1 | null): number | null {
  if (af === null || sign === null) return null;
  if (af < 0 || af > 1) return null;
  if (sign === 1) return af;
  const flipped = 1 - af;
  if (flipped <= 0) return 0;
  if (flipped >= 1) return 1;
  // Clean IEEE-754 trailing dust such as 1 - 0.3 = 0.7000000000000001.
  return Number(flipped.toPrecision(12));
}

function alignBeta(beta: number | null, sign: 1 | -1 | null): number | null {
  if (beta === null || sign === null) return null;
  if (beta === 0) return 0;
  return sign === 1 ? beta : -beta;
}

function safeExp(value: number): number | null {
  const result = Math.exp(value);
  return Number.isFinite(result) && result > 0 ? result : null;
}

export interface TraitScaleContext {
  readonly phenocode?: string | null;
  readonly label?: string | null;
  readonly category?: string | null;
  readonly oddsRatio?: number | null;
}

export interface EffectScaleResolution {
  readonly scale: EffectScaleKind;
  readonly reason: string;
}

function positiveFiniteCount(value: number | null | undefined): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function resolveMixedCohortScale(
  datasetId: string,
  counts: { cases: number | null; controls: number | null; samples: number | null },
  hasCaseControl: boolean,
  hasSamples: boolean,
  trait?: TraitScaleContext,
): EffectScaleResolution | null {
  const phenocode = trait?.phenocode?.trim() ?? "";
  const label = trait?.label?.trim() ?? "";
  const category = trait?.category?.trim() ?? "";

  if (datasetId === "tpmi") {
    const isQuantCategory = category.toLowerCase() === "quantitative trait";
    const casesOnlyQuant =
      positiveFiniteCount(counts.cases) &&
      (counts.controls === 0 || counts.controls === null) &&
      !positiveFiniteCount(counts.samples);
    if (isQuantCategory || casesOnlyQuant) {
      return { scale: "quantitative", reason: "TPMI quantitative biomarker trait." };
    }
    if (hasCaseControl) {
      return { scale: "log_odds", reason: "Confirmed SAIGE logistic model (TPMI EHR phecode)." };
    }
    return null;
  }

  if (datasetId === "estbb") {
    if (hasCaseControl) {
      return { scale: "log_odds", reason: "Confirmed REGENIE logistic model (Estonian Biobank ICD-10)." };
    }
    return null;
  }

  if (datasetId === "koges") {
    if (/^SPACox_/i.test(phenocode) || /survival/i.test(category) || /\bSPACox\b/i.test(label)) {
      return {
        scale: "binary_unconfirmed",
        reason: "SPACox survival analysis (hazard/score scale, not logistic log-odds).",
      };
    }
    if (/^TAPE_/i.test(phenocode) || /family\s+history/i.test(category) || /\bTAPE\b/i.test(label)) {
      return {
        scale: "binary_unconfirmed",
        reason: "TAPE family-history association model (not standard logistic log-odds).",
      };
    }
    if (
      hasCaseControl &&
      (/^(?:KoGES|META)_/i.test(phenocode) ||
        category === "Disease" ||
        category === "Meta-analysis with BBJ")
    ) {
      return {
        scale: "log_odds",
        reason: "Confirmed SAIGE logistic model (KoGES / KoGES-BBJ meta-analysis).",
      };
    }
    if (!hasCaseControl && hasSamples) {
      return { scale: "quantitative", reason: "KoGES continuous/quantitative trait." };
    }
    if (hasCaseControl) {
      return { scale: "binary_unconfirmed", reason: "KoGES binary trait without confirmed logistic model metadata." };
    }
    return null;
  }

  if (datasetId === "bbj") {
    if (category === "GxE" || /_GxE$/i.test(phenocode) || /\bGxE\b/i.test(label)) {
      return {
        scale: hasCaseControl ? "binary_unconfirmed" : "unspecified",
        reason: "GxE interaction/combination test (not additive logistic log-odds).",
      };
    }
    if (/Shirai2022/i.test(phenocode) || /multi-trait/i.test(label)) {
      return {
        scale: "binary_unconfirmed",
        reason: "Multi-trait MTAG/combined analysis (not standard single-trait logistic log-odds).",
      };
    }
    if (category === "eQTL") {
      return { scale: "quantitative", reason: "BBJ cis-eQTL expression trait." };
    }
    if (hasCaseControl && (/^ICD10 [A-Z]$/i.test(category) || /^ATC [A-Z]$/i.test(category))) {
      return {
        scale: "log_odds",
        reason: "Confirmed SAIGE logistic model (BBJ ICD-10 / ATC binary GWAS).",
      };
    }
    if (!hasCaseControl && hasSamples) {
      return { scale: "quantitative", reason: "BBJ quantitative biomarker/trait." };
    }
    if (hasCaseControl) {
      return {
        scale: "binary_unconfirmed",
        reason: "BBJ binary trait outside confirmed single-trait ICD-10/ATC logistic models.",
      };
    }
    return null;
  }

  if (datasetId === "ckb") {
    if (!hasCaseControl && hasSamples) {
      return { scale: "quantitative", reason: "CKB quantitative biomarker/proteome trait." };
    }
    if (category && /proteom|protein|blood pressure|anthropometr|biomarker|quantitative/i.test(category)) {
      return { scale: "quantitative", reason: "CKB quantitative trait category." };
    }
    if (hasCaseControl && typeof trait?.oddsRatio === "number" && Number.isFinite(trait.oddsRatio) && trait.oddsRatio > 0) {
      return { scale: "log_odds", reason: "Confirmed logistic scale (explicit odds ratio supplied by CKB)." };
    }
    if (hasCaseControl) {
      return { scale: "binary_unconfirmed", reason: "CKB binary trait without confirmed logistic scale metadata." };
    }
    return null;
  }

  return null;
}

export function resolveEffectScale(
  dataset: Pick<Dataset, "binaryEffectScale"> & Partial<Pick<Dataset, "id" | "traitScalePolicy">>,
  counts: { cases: number | null; controls: number | null; samples: number | null },
  trait?: TraitScaleContext,
): EffectScaleResolution {
  const hasCaseControl = positiveFiniteCount(counts.cases) && positiveFiniteCount(counts.controls);
  const hasSamples = positiveFiniteCount(counts.samples);

  if (dataset.id) {
    const specific = resolveMixedCohortScale(dataset.id, counts, hasCaseControl, hasSamples, trait);
    if (specific) return specific;
  }

  if (hasCaseControl) {
    return dataset.binaryEffectScale === "log_odds"
      ? { scale: "log_odds", reason: "Confirmed logistic log-odds β model." }
      : { scale: "binary_unconfirmed", reason: "Upstream source does not confirm a logistic log-odds β scale." };
  }
  if (hasSamples) {
    return { scale: "quantitative", reason: "Quantitative / continuous trait scale." };
  }
  return { scale: "unspecified", reason: "Trait scale not specified by upstream source." };
}

export function inferEffectScale(
  dataset: Pick<Dataset, "binaryEffectScale"> & Partial<Pick<Dataset, "id" | "traitScalePolicy">>,
  counts: { cases: number | null; controls: number | null; samples: number | null },
  trait?: TraitScaleContext,
): EffectScaleKind {
  return resolveEffectScale(dataset, counts, trait).scale;
}

export function effectScaleLabel(scale: EffectScaleKind): string {
  switch (scale) {
    case "log_odds":
      return "Log-odds β";
    case "binary_unconfirmed":
      return "Binary β (source scale)";
    case "quantitative":
      return "Quantitative β";
    default:
      return "Source β";
  }
}

/**
 * Align raw cohort association statistics to the target `(ref, alt)` orientation.
 * Never alters `se` or `pval`; flips `beta` and `af` (plus case/control AF) only
 * when allele harmonization is unambiguous.
 *
 * When `options.displayFlipped` is true, `target` is treated as the canonical
 * forward-strand anchor orientation and the displayed orientation is inverted
 * (`target.alt -> target.ref`). Forward-strand palindromic matches (`A/T` vs
 * `A/T`) invert cleanly (`sign = -1`) without becoming `palindromic_ambiguous`,
 * while genuine cross-cohort palindromic swaps (`T/A` vs `A/T`) remain
 * fail-closed (`sign = null`).
 */
export function alignAssociationStats(
  target: AlleleOrientation,
  source: AlleleOrientation,
  stats: RawAssociationStats,
  options?: { readonly displayFlipped?: boolean },
): AlignedAssociationStats {
  const anchorRef = cleanAllele(target.ref);
  const anchorAlt = cleanAllele(target.alt);
  const sRef = cleanAllele(source.ref);
  const sAlt = cleanAllele(source.alt);
  const displayFlipped = options?.displayFlipped === true;
  const tRef = displayFlipped ? anchorAlt : anchorRef;
  const tAlt = displayFlipped ? anchorRef : anchorAlt;

  let classification: AlleleAlignmentClassification;
  if (displayFlipped && isPalindromicSnv(anchorRef, anchorAlt)) {
    const anchorClassification = classifyAlleleAlignment(
      { ref: anchorRef, alt: anchorAlt },
      { ref: sRef, alt: sAlt },
    );
    if (anchorClassification.status === "aligned") {
      classification = {
        status: "flipped",
        sign: -1,
        palindromic: true,
        reason: `Display orientation swapped (${anchorRef}→${anchorAlt} inverted to ${tRef}→${tAlt}) on forward-strand palindromic match: β negated and effect-allele frequency set to 1 − AF.`,
      };
    } else {
      classification = anchorClassification;
    }
  } else {
    classification = classifyAlleleAlignment({ ref: tRef, alt: tAlt }, { ref: sRef, alt: sAlt });
  }

  const rawBeta = finiteOrNull(stats.beta);
  const rawSe = positiveFiniteOrNull(stats.se);
  const rawAf = finiteOrNull(stats.af);
  const rawCaseAf = finiteOrNull(stats.caseAf);
  const rawControlAf = finiteOrNull(stats.controlAf);

  const alignedBeta = alignBeta(rawBeta, classification.sign);
  const alignedSe = classification.sign !== null ? rawSe : null;

  let ci95: readonly [number, number] | null = null;
  if (alignedBeta !== null && alignedSe !== null) {
    const low = alignedBeta - Z95 * alignedSe;
    const high = alignedBeta + Z95 * alignedSe;
    if (Number.isFinite(low) && Number.isFinite(high)) {
      ci95 = [low, high];
    }
  }

  let alignedOr: number | null = null;
  let alignedOrCi95: readonly [number, number] | null = null;
  if (stats.effectScale === "log_odds" && alignedBeta !== null) {
    alignedOr = safeExp(alignedBeta);
    if (ci95 !== null) {
      const lowOr = safeExp(ci95[0]);
      const highOr = safeExp(ci95[1]);
      if (lowOr !== null && highOr !== null) {
        alignedOrCi95 = [lowOr, highOr];
      }
    }
  }

  return {
    classification,
    targetRef: tRef,
    targetAlt: tAlt,
    sourceRef: sRef,
    sourceAlt: sAlt,
    effectScale: stats.effectScale,
    rawBeta,
    rawSe,
    rawAf,
    alignedBeta,
    alignedSe,
    ci95,
    alignedOr,
    alignedOrCi95,
    alignedAf: flipFrequency(rawAf, classification.sign),
    alignedCaseAf: flipFrequency(rawCaseAf, classification.sign),
    alignedControlAf: flipFrequency(rawControlAf, classification.sign),
  };
}

export const PALINDROMIC_NEAR_HALF_WIDTH = 0.08;
export const PALINDROMIC_COMPLEMENT_TOLERANCE = 0.15;
export const PALINDROMIC_MIN_DIVERGENCE = 0.20;

function validFrequency(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * True when an allele frequency lies in the `[0.42, 0.58]` band around 0.5
 * where palindromic SNV strand orientation cannot be verified from EAF alone.
 */
export function isPalindromicNearHalf(
  af: number | null | undefined,
  halfWidth = PALINDROMIC_NEAR_HALF_WIDTH,
): boolean {
  if (!validFrequency(af)) return false;
  const lo = 0.5 - halfWidth;
  const hi = 0.5 + halfWidth;
  return af >= lo - 1e-12 && af <= hi + 1e-12;
}

/**
 * Evaluate whether a same-ancestry cohort's EAF on an exact-match palindromic
 * SNV (`A/T` or `C/G`) is consistent with a same-ancestry reference EAF or
 * exhibits a complementary strand flip (`f_i + f_0 ≈ 1`).
 *
 * Callers MUST restrict peer comparisons to cohorts within the same verified
 * single-ancestry group (`European`, `East Asian`, `Middle Eastern`), never
 * across distinct ancestry groups where large biological EAF shifts are common.
 */
export function evaluatePalindromicEafConsistency(
  anchorEaf: number | null | undefined,
  cohortEaf: number | null | undefined,
  options?: PalindromicEafConsistencyOptions,
): PalindromicEafConsistencyResult {
  const halfWidth = options?.nearHalfHalfWidth ?? PALINDROMIC_NEAR_HALF_WIDTH;
  const complementTolerance = options?.complementTolerance ?? PALINDROMIC_COMPLEMENT_TOLERANCE;
  const minDivergence = options?.minDivergence ?? PALINDROMIC_MIN_DIVERGENCE;

  if (!validFrequency(cohortEaf)) {
    return {
      outcome: "insufficient_data",
      palindromicNearHalf: false,
      strandFlipSuspected: false,
      reason: "Cohort EAF unavailable; palindromic strand consistency could not be verified.",
    };
  }

  if (isPalindromicNearHalf(cohortEaf, halfWidth)) {
    return {
      outcome: "near_half",
      palindromicNearHalf: true,
      strandFlipSuspected: false,
      reason: `Palindromic EAF (${cohortEaf.toFixed(3)}) is near 0.50 ([${(0.5 - halfWidth).toFixed(2)}, ${(0.5 + halfWidth).toFixed(2)}]): strand orientation cannot be confirmed or rejected from EAF alone.`,
    };
  }

  if (!validFrequency(anchorEaf)) {
    return {
      outcome: "insufficient_data",
      palindromicNearHalf: false,
      strandFlipSuspected: false,
      reason: "No same-ancestry peer EAF available for palindromic strand verification.",
    };
  }

  if (isPalindromicNearHalf(anchorEaf, halfWidth)) {
    return {
      outcome: "near_half",
      palindromicNearHalf: true,
      strandFlipSuspected: false,
      reason: `Same-ancestry reference EAF (${anchorEaf.toFixed(3)}) is near 0.50 ([${(0.5 - halfWidth).toFixed(2)}, ${(0.5 + halfWidth).toFixed(2)}]): strand orientation cannot be confirmed or rejected from EAF alone.`,
    };
  }

  const directDiff = Math.abs(cohortEaf - anchorEaf);
  const complementDiff = Math.abs(cohortEaf + anchorEaf - 1);

  if (
    complementDiff <= complementTolerance + 1e-12 &&
    directDiff >= minDivergence - 1e-12 &&
    complementDiff < directDiff
  ) {
    return {
      outcome: "strand_flip_suspected",
      palindromicNearHalf: false,
      strandFlipSuspected: true,
      code: "STRAND_FLIP_SUSPECTED",
      reason: `STRAND_FLIP_SUSPECTED: palindromic SNV EAF (${cohortEaf.toFixed(3)}) is complementary to same-ancestry reference EAF (${anchorEaf.toFixed(3)}; f_i + f_0 = ${(cohortEaf + anchorEaf).toFixed(3)}). Excluded fail-closed from aligned β, OR, and EAF.`,
    };
  }

  return {
    outcome: "consistent",
    palindromicNearHalf: false,
    strandFlipSuspected: false,
    reason: `Palindromic EAF (${cohortEaf.toFixed(3)}) is consistent with same-ancestry reference (${anchorEaf.toFixed(3)}).`,
  };
}

/**
 * Apply the result of `evaluatePalindromicEafConsistency()` to an already-aligned
 * association row. When a strand flip is suspected, the row fails closed
 * (`status = "palindromic_strand_flip_suspected"`, `sign = null`, aligned β/OR/AF cleared).
 */
export function applyPalindromicEafGuard(
  aligned: AlignedAssociationStats,
  consistency: PalindromicEafConsistencyResult,
): AlignedAssociationStats {
  if (!aligned.classification.palindromic || aligned.classification.sign === null) {
    return aligned;
  }
  if (consistency.strandFlipSuspected) {
    return {
      ...aligned,
      classification: {
        status: "palindromic_strand_flip_suspected",
        sign: null,
        palindromic: true,
        palindromicNearHalf: false,
        strandFlipCode: "STRAND_FLIP_SUSPECTED",
        reason: consistency.reason,
      },
      alignedBeta: null,
      alignedSe: null,
      ci95: null,
      alignedOr: null,
      alignedOrCi95: null,
      alignedAf: null,
      alignedCaseAf: null,
      alignedControlAf: null,
    };
  }
  if (consistency.palindromicNearHalf) {
    return {
      ...aligned,
      classification: {
        ...aligned.classification,
        palindromicNearHalf: true,
        reason: `${aligned.classification.reason} ${consistency.reason}`,
      },
    };
  }
  return aligned;
}

/**
 * Documented sample-overlap groups across the 19 public biobanks (plus an
 * optional mounted local cohort; 20 total).
 * Used to warn researchers honestly, construct zero-overlap Maximal Independent
 * Subsets (MIS), and explain why no pooled meta-analysis diamond is computed
 * automatically across overlapping cohorts.
 */
export const COHORT_OVERLAP_GROUPS: readonly {
  readonly id: string;
  readonly label: string;
  readonly members: readonly string[];
  readonly explanation: string;
}[] = [
  {
    id: "ukb",
    label: "UK Biobank sample overlap",
    members: ["ukb-topmed", "ukb-saige", "ukb-imaging", "estbb-ukb-nmr", "finngen-mvp-ukbb"],
    explanation:
      "UK Biobank participants appear across UKB TOPMed, UKB HRC/SAIGE, UKB Imaging, EstBB-UKBB NMR, and the FinnGen-MVP-UKBB meta-analysis.",
  },
  {
    id: "finngen",
    label: "FinnGen sample overlap",
    members: ["finngen-r13", "finngen-mvp-ukbb"],
    explanation:
      "FinnGen R13 is a constituent cohort inside the FinnGen-MVP-UKBB meta-analysis.",
  },
  {
    id: "estbb",
    label: "Estonian Biobank sample overlap",
    members: ["estbb", "estbb-ukb-nmr"],
    explanation:
      "Estonian Biobank participants contribute to both Estonian Biobank PheWeb and the EstBB-UKBB NMR meta-analysis.",
  },
  {
    id: "bbj-koges",
    label: "Potential BBJ-KoGES meta-analysis overlap",
    members: ["bbj", "koges"],
    explanation:
      "KoGES PheWeb includes 32 KoGES-BioBank Japan meta-analysis traits alongside single-cohort Korean traits.",
  },
  {
    id: "ukb-afr-imaging",
    label: "UK Biobank African stratum overlap",
    members: ["ukb-imaging", "pan-ukbb-afr"],
    explanation:
      "UKB Imaging includes an African UK Biobank stratum overlapping Pan-UKBB AFR participants.",
  },
  {
    id: "ukb-csa-imaging",
    label: "UK Biobank South Asian stratum overlap",
    members: ["ukb-imaging", "pan-ukbb-csa"],
    explanation:
      "UKB Imaging includes a Central/South Asian UK Biobank stratum overlapping Pan-UKBB CSA participants.",
  },
  {
    id: "ukb-amr-imaging",
    label: "UK Biobank Admixed American / pooled stratum overlap",
    members: ["ukb-imaging", "pan-ukbb-amr"],
    explanation:
      "UKB Imaging pooled all.both strata include non-EUR/CSA/AFR/EAS UK Biobank participants overlapping Pan-UKBB AMR.",
  },
];

const KOGES_META_MENTION_RE =
  /(?:^|[^a-z0-9])meta(?:$|[^a-z0-9])|\bmeta[- ]?analysis\b|\bmetaanalysis\b/i;

/**
 * Canonical fail-closed rule for whether a KoGES PheWeb trait overlaps BioBank Japan (BBJ).
 *
 * - Confirmed overlap (`true`): `phenocode` matches `/^META_/i`, or `label`/`category`
 *   matches `/meta-analysis with bbj/i`.
 * - Confirmed disjoint (`false`): `phenocode` explicitly matches `/^KoGES_/i` and none
 *   of `phenocode`, `label`, or `category` mention `meta`.
 * - Missing or unrecognized KoGES trait code (`true`): fail closed so potential
 *   BBJ-KoGES participant overlap is never silently ignored.
 */
export function isKogesBbjOverlapTrait(
  phenocode?: string | null,
  label?: string | null,
  category?: string | null,
): boolean {
  const code = phenocode?.trim() ?? "";
  const lbl = label?.trim() ?? "";
  const cat = category?.trim() ?? "";
  const combinedDesc = `${lbl} ${cat}`.trim();

  if (/^META_/i.test(code) || /meta-analysis with bbj/i.test(combinedDesc)) {
    return true;
  }
  if (
    /^KoGES_/i.test(code) &&
    !KOGES_META_MENTION_RE.test(code) &&
    !KOGES_META_MENTION_RE.test(lbl) &&
    !KOGES_META_MENTION_RE.test(cat)
  ) {
    return false;
  }
  return true;
}

export const BBJ_EXTERNAL_META_PEERS: readonly string[] = [
  "ukb-topmed",
  "ukb-saige",
  "ukb-imaging",
  "estbb",
  "estbb-ukb-nmr",
  "finngen-r13",
  "finngen-mvp-ukbb",
  "mgi-biovu",
  "ckb",
  "koges",
  "tpmi",
  "pan-ukbb-afr",
  "pan-ukbb-csa",
  "pan-ukbb-amr",
];

/**
 * Identify documented participant overlaps among a set of plotted dataset IDs.
 * Returns only groups where 2 or more members are simultaneously present.
 */
export function detectCohortOverlaps(
  datasetIds: Iterable<string>,
  options?: {
    readonly bbjExternalMeta?: boolean;
    /** When explicitly `false`, suppresses the BBJ-KoGES meta-analysis overlap warning (e.g., native `KoGES_*` trait). */
    readonly kogesBbjMeta?: boolean;
  },
): CohortOverlapWarning[] {
  const present = new Set(datasetIds);
  const warnings: CohortOverlapWarning[] = [];
  for (const group of COHORT_OVERLAP_GROUPS) {
    if (group.id === "bbj-koges" && options?.kogesBbjMeta === false) {
      continue;
    }
    const active = group.members.filter((id) => present.has(id));
    if (active.length >= 2) {
      warnings.push({
        id: group.id,
        label: group.label,
        datasetIds: active,
        explanation: group.explanation,
      });
    }
  }
  if (options?.bbjExternalMeta && present.has("bbj")) {
    const peers = BBJ_EXTERNAL_META_PEERS.filter((id) => present.has(id));
    if (peers.length > 0) {
      warnings.push({
        id: "bbj-external-meta",
        label: "Potential BBJ cross-biobank meta-analysis overlap",
        datasetIds: ["bbj", ...peers],
        explanation:
          "The selected BioBank Japan portal trait is a cross-biobank or external-ancestry meta-analysis that may include participants from other plotted biobanks (e.g., UK Biobank, FinnGen, EstBB, MGI/BioVU, CKB, KoGES, or TPMI).",
      });
    }
  }
  return warnings;
}
