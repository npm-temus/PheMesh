import { resolveEffectScale } from "./allele-alignment";

export type ColocTraitType = "cc" | "quant";

export type ColocIneligibilityCode =
  | "UNCONFIRMED_BINARY_SCALE"
  | "SURVIVAL_MODEL_EXCLUDED"
  | "FAMILY_HISTORY_MODEL_EXCLUDED"
  | "NON_ADDITIVE_MODEL_EXCLUDED"
  | "UNSPECIFIED_SCALE"
  | "MISSING_SAMPLE_SIZE"
  | "INVALID_CASE_CONTROL_PROPORTION";

export interface ColocEligibilityInput {
  readonly datasetId: string;
  readonly binaryEffectScale?: "log_odds" | null;
  readonly traitScalePolicy?: "mixed_per_trait" | null;
  readonly phenocode?: string | null;
  readonly label?: string | null;
  readonly category?: string | null;
  readonly cases?: number | null;
  readonly controls?: number | null;
  readonly samples?: number | null;
  readonly oddsRatio?: number | null;
}

export type ColocEligibilityDecision =
  | {
      readonly eligible: true;
      readonly colocType: ColocTraitType;
      /** Total sample size `N` (`cases + controls` for case-control; `samples` or cases-only count for quantitative). */
      readonly n: number;
      /** Case proportion `s = cases / (cases + controls)` in `(0, 1)` for `cc` traits only. */
      readonly s?: number;
      /** True for sparse panels (e.g. MGI BioVU ~800k variants) where coverage gates frequently reject windows. */
      readonly sparsePanelWarning?: boolean;
      readonly reason: string;
    }
  | {
      readonly eligible: false;
      readonly code: ColocIneligibilityCode;
      readonly reason: string;
    };

/**
 * 7 dataset-wide confirmed logistic log-odds portals (still routing `cases > 0, controls = 0`
 * biomarkers/labs strictly to `quant`, never `cc` with `s = 1`).
 */
export const CONFIRMED_LOG_ODDS_PORTALS: ReadonlySet<string> = new Set([
  "ukb-topmed",
  "ukb-saige",
  "finngen-r13",
  "estbb",
  "clsa",
  "finngen-mvp-ukbb",
  "tpmi",
  "pan-ukbb-afr",
  "pan-ukbb-csa",
  "pan-ukbb-amr",
]);

/** 5 quantitative-only public portals. */
export const QUANTITATIVE_ONLY_PORTALS: ReadonlySet<string> = new Set([
  "estbb-ukb-nmr",
  "ukb-imaging",
  "mgi-biovu",
  "qgp",
  "helios-sg",
]);

/** 3 mixed-scale public portals resolved strictly per trait. */
export const MIXED_SCALE_PORTALS: ReadonlySet<string> = new Set([
  "bbj",
  "koges",
  "ckb",
]);

/** Portals whose quantitative traits are eligible while binary logistic scales remain unconfirmed. */
export const QUANT_ONLY_PENDING_BINARY_PORTALS: ReadonlySet<string> = new Set([
  "cartagene",
]);

function positiveCount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Fail-closed 15-portal (+ local) eligibility classifier for Wakefield `coloc.abf`.
 *
 * Enforces every cohort-level and trait-level statistical contract:
 * - Never classifies `cases > 0 && (controls === 0 || controls === null)` as `cc` with `s = 1`
 *   (e.g. TPMI quantitative biomarkers encoded under `num_cases`).
 * - Rejects KoGES `SPACox_*` survival and `TAPE_*` family-history traits.
 * - Rejects BBJ `GxE`, `Shirai2022` multi-trait MTAG, and unconfirmed binary traits.
 * - Rejects CKB binary traits unless explicit `oddsRatio > 0` confirms logistic scale.
 * - Rejects CARTaGENE binary traits until logistic scale is confirmed upstream.
 * - Accepts `estbb-ukb-nmr`, `ukb-imaging`, `mgi-biovu` (flagged sparse), and `qgp` as `quant` only.
 */
export function classifyColocEligibility(input: ColocEligibilityInput): ColocEligibilityDecision {
  const datasetId = input.datasetId.trim();
  const cases = positiveCount(input.cases);
  const controls = positiveCount(input.controls);
  const samples = positiveCount(input.samples);
  const controlsExplicitlyZero = input.controls === 0;
  const controlsExplicitlyZeroOrMissing =
    input.controls === 0 || input.controls === null || input.controls === undefined;
  const hasCaseControl = cases !== null && controls !== null;
  const phenocode = input.phenocode?.trim() ?? "";
  const label = input.label?.trim() ?? "";
  const category = input.category?.trim() ?? "";

  // 1. Quantitative-only portals (EstBB-UKBB NMR, UKB Imaging, MGI BioVU, QGP).
  if (QUANTITATIVE_ONLY_PORTALS.has(datasetId)) {
    const n = samples ?? (cases !== null && controlsExplicitlyZeroOrMissing ? cases : null);
    if (n === null) {
      return {
        eligible: false,
        code: "MISSING_SAMPLE_SIZE",
        reason: `${datasetId} quantitative coloc requires positive sample size N (for empirical sdY.est).`,
      };
    }
    return {
      eligible: true,
      colocType: "quant",
      n,
      ...(datasetId === "mgi-biovu" ? { sparsePanelWarning: true } : {}),
      reason:
        datasetId === "mgi-biovu"
          ? "MGI BioVU quantitative trait (sparse ~800k-variant panel; subject to >=80% credible-set coverage gate)."
          : `${datasetId} quantitative trait eligible for coloc.abf (sdY estimated empirically via sdY.est).`,
    };
  }

  // 2. CARTaGENE: quant-only until binary logistic scale is confirmed upstream.
  if (QUANT_ONLY_PENDING_BINARY_PORTALS.has(datasetId)) {
    if (hasCaseControl) {
      return {
        eligible: false,
        code: "UNCONFIRMED_BINARY_SCALE",
        reason:
          "CARTaGENE binary traits fail closed for coloc.abf until upstream logistic log-odds scale is confirmed.",
      };
    }
    const n = samples ?? (cases !== null && controlsExplicitlyZeroOrMissing ? cases : null);
    if (n === null) {
      return {
        eligible: false,
        code: "MISSING_SAMPLE_SIZE",
        reason: "CARTaGENE quantitative coloc requires positive sample size N.",
      };
    }
    return {
      eligible: true,
      colocType: "quant",
      n,
      reason: "CARTaGENE quantitative trait eligible for coloc.abf (sdY estimated empirically).",
    };
  }

  // 3. Per-trait mixed-scale portals (BBJ, KoGES, CKB).
  if (MIXED_SCALE_PORTALS.has(datasetId)) {
    if (datasetId === "koges") {
      if (/^SPACox_/i.test(phenocode) || /survival/i.test(category) || /\bSPACox\b/i.test(label)) {
        return {
          eligible: false,
          code: "SURVIVAL_MODEL_EXCLUDED",
          reason: "KoGES SPACox survival model is excluded from coloc.abf (not logistic log-odds or linear Gaussian).",
        };
      }
      if (/^TAPE_/i.test(phenocode) || /family\s+history/i.test(category) || /\bTAPE\b/i.test(label)) {
        return {
          eligible: false,
          code: "FAMILY_HISTORY_MODEL_EXCLUDED",
          reason: "KoGES TAPE family-history model is excluded from coloc.abf (not standard logistic log-odds).",
        };
      }
    }
    if (datasetId === "bbj") {
      if (category === "GxE" || /_GxE$/i.test(phenocode) || /\bGxE\b/i.test(label)) {
        return {
          eligible: false,
          code: "NON_ADDITIVE_MODEL_EXCLUDED",
          reason: "BBJ GxE interaction/combination trait is excluded from additive coloc.abf.",
        };
      }
      if (/Shirai2022/i.test(phenocode) || /multi-trait/i.test(label)) {
        return {
          eligible: false,
          code: "NON_ADDITIVE_MODEL_EXCLUDED",
          reason: "BBJ multi-trait MTAG/Shirai2022 analysis is excluded from single-trait coloc.abf.",
        };
      }
    }
  }

  // 4. Shared scale resolution (covers 7 confirmed log-odds portals, BBJ/KoGES/CKB valid traits, and local).
  const inferredBinaryScale =
    input.binaryEffectScale ?? (CONFIRMED_LOG_ODDS_PORTALS.has(datasetId) ? "log_odds" : undefined);
  const inferredPolicy =
    input.traitScalePolicy ?? (MIXED_SCALE_PORTALS.has(datasetId) ? "mixed_per_trait" : undefined);

  // Critical guard: never treat `cases > 0, controls === 0` (e.g. TPMI quantitative biomarkers)
  // as case-control with s = 1. When `controls === null` on a binary portal without an explicit
  // quantitative category (e.g., transient catalog failure), fail closed instead of guessing `quant`.
  const explicitCasesOnlyQuant =
    cases !== null &&
    (controlsExplicitlyZero ||
      (datasetId === "tpmi" && category.toLowerCase() === "quantitative trait" && controls === null));
  if (explicitCasesOnlyQuant) {
    const isRejectedMixed =
      datasetId === "bbj" &&
      (category === "GxE" || /_GxE$/i.test(phenocode) || /Shirai2022/i.test(phenocode));
    if (!isRejectedMixed) {
      const n = samples ?? cases;
      return {
        eligible: true,
        colocType: "quant",
        n,
        reason: `Cases-only sample count (${n}) with controls = 0 classified strictly as quantitative (never case-control s = 1).`,
      };
    }
  }

  const scaleRes = resolveEffectScale(
    {
      id: datasetId,
      binaryEffectScale: inferredBinaryScale,
      traitScalePolicy: inferredPolicy,
    },
    {
      cases: input.cases ?? null,
      controls: input.controls ?? null,
      samples: input.samples ?? null,
    },
    {
      phenocode: input.phenocode,
      label: input.label,
      category: input.category,
      oddsRatio: input.oddsRatio,
    },
  );

  if (scaleRes.scale === "log_odds") {
    if (cases === null || controls === null) {
      return {
        eligible: false,
        code: "INVALID_CASE_CONTROL_PROPORTION",
        reason: "Confirmed log-odds trait is missing valid positive case and control counts.",
      };
    }
    const n = cases + controls;
    const s = cases / n;
    if (!(s > 0 && s < 1)) {
      return {
        eligible: false,
        code: "INVALID_CASE_CONTROL_PROPORTION",
        reason: `Case proportion s = ${s} must lie strictly in (0, 1) for case-control coloc.abf.`,
      };
    }
    return {
      eligible: true,
      colocType: "cc",
      n,
      s,
      reason: scaleRes.reason,
    };
  }

  if (scaleRes.scale === "quantitative") {
    const n = samples ?? (cases !== null && controlsExplicitlyZeroOrMissing ? cases : null);
    if (n === null) {
      return {
        eligible: false,
        code: "MISSING_SAMPLE_SIZE",
        reason: "Quantitative trait is missing positive sample size N required for sdY.est.",
      };
    }
    return {
      eligible: true,
      colocType: "quant",
      n,
      reason: scaleRes.reason,
    };
  }

  if (scaleRes.scale === "binary_unconfirmed") {
    return {
      eligible: false,
      code: "UNCONFIRMED_BINARY_SCALE",
      reason: scaleRes.reason,
    };
  }

  return {
    eligible: false,
    code: "UNSPECIFIED_SCALE",
    reason: scaleRes.reason,
  };
}
