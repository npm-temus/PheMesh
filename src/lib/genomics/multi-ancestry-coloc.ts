import { normalizeChrom } from "@/lib/constants";
import type { DatasetAncestryGroup } from "@/lib/datasets";
import {
  COHORT_OVERLAP_GROUPS,
  classifyAlleleAlignment,
  evaluatePalindromicEafConsistency,
} from "./allele-alignment";
import {
  COLOC_CC_PRIOR_VAR,
  COLOC_QUANT_PRIOR_SD_FRAC,
  DEFAULT_CREDIBLE_SET_LEVEL,
  DEFAULT_MIN_OVERLAP_SNPS,
  detectPvalTruncation,
  estimateSdY,
  isHlaRegion,
  screenCohortMultiSignal,
  wakefieldLogAbf,
  type ColocDatasetInput,
  type ColocFlagCode,
  type MultiSignalWarningDetail,
} from "./coloc";
import type { GenomeBuild } from "./genome-build";
import { cohortsHaveOverlap, type HeterogeneityCohortInput } from "./heterogeneity";
import { logSumExp, mlogpFromZ, zFromPvalOrMlogp } from "./normal-math";

export const MULTI_ANCESTRY_MODEL_ASSUMPTION = "single_shared_causal_variant_conditional" as const;
export const MULTI_ANCESTRY_POSTERIOR_CONDITIONING =
  "P(SNP | H_shared_single_causal across K cohorts)" as const;

const VERIFIED_SINGLE_ANCESTRY = new Set<DatasetAncestryGroup>([
  "European",
  "East Asian",
  "African",
  "South Asian",
  "Admixed American",
  "Middle Eastern",
]);

const UKB_SAMPLING_FRAME_EUR_OR_POOLED = new Set<string>([
  "estbb-ukb-nmr",
  "ukb-topmed",
  "ukb-saige",
  "ukb-imaging",
  "finngen-mvp-ukbb",
]);

const PAN_UKBB_NON_EUR_STRATA = new Set<string>([
  "pan-ukbb-afr",
  "pan-ukbb-csa",
  "pan-ukbb-amr",
]);

export interface MultiAncestryCohortInput extends ColocDatasetInput {
  readonly category?: string | null;
  readonly externalMetaTrait?: boolean;
  /** Defensive local-dataset metadata: explicitly true only when verified disjoint from public biobanks. */
  readonly declaredDisjointPublic?: boolean;
  /** Defensive local-dataset metadata: overlap group IDs (e.g. `"ukb"`, `"finngen"`) or dataset IDs overlapping this local cohort. */
  readonly overlapGroups?: readonly string[];
  /** Optional upstream diagnostic flags (e.g. `PRIOR_SENSITIVE_H4` from pairwise coloc checks) to aggregate. */
  readonly flags?: readonly ColocFlagCode[];
}

export interface MultiAncestryColocOptions {
  readonly credibleSetLevel?: number;
  readonly minOverlapSnps?: number;
  /** When true, overrides fail-closed overlap blocking for diagnostic inspection and stamps `OVERLAP_OVERRIDE_ACTIVE`. */
  readonly allowOverlap?: boolean;
  /** Optional genomic window for default HLA exclusion (`chr6:25-34 Mb` GRCh38 / `25-33.5 Mb` GRCh37). */
  readonly window?: Readonly<{ chrom: string; start: number; end: number; build: GenomeBuild }>;
  readonly allowHla?: boolean;
  /** When true, downgrades quantitative upstream p-value truncation blocks to diagnostic flags. */
  readonly allowPvalTruncated?: boolean;
  /** Optional upstream flags (e.g. pairwise `PRIOR_SENSITIVE_H4`) aggregated into the multi-ancestry result. */
  readonly upstreamFlags?: readonly ColocFlagCode[];
}

export interface MultiAncestryOverlapConflict {
  readonly cohortA: string;
  readonly cohortB: string;
  readonly kind: "documented" | "unknown_local";
  readonly reason: string;
}

export interface MultiAncestryCredibleSetEntry {
  readonly variantId: string;
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  readonly rsid: string | null;
  /** Conditional joint PIP `P(SNP | H_shared_single_causal across K cohorts)`. */
  readonly pip: number;
  readonly cumPip: number;
  readonly sumLogAbf: number;
}

export interface MultiAncestryCohortSummary {
  readonly datasetId: string;
  readonly shortName: string;
  readonly ancestryGroup: DatasetAncestryGroup;
  readonly validSnpCount: number;
  readonly sdY: number | null;
  readonly priorVarW: number | null;
  readonly singleCohortCsSize: number;
  readonly ldChecked: boolean;
  readonly flags: readonly ColocFlagCode[];
}

export interface MultiAncestryMultiSignalWarning extends Omit<MultiSignalWarningDetail, "cohort"> {
  readonly cohortIndex: number;
  readonly datasetId: string;
}

export interface MultiAncestryColocResult {
  readonly status: "ok" | "blocked_overlap" | "blocked";
  readonly blockCode: ColocFlagCode | null;
  readonly blockReason: string | null;
  readonly modelAssumption: typeof MULTI_ANCESTRY_MODEL_ASSUMPTION;
  readonly posteriorConditioning: typeof MULTI_ANCESTRY_POSTERIOR_CONDITIONING;
  readonly sharedSamplingFrameNotice: string | null;
  readonly cohortCount: number;
  readonly ancestryGroupCount: number;
  readonly overlapConflicts: readonly MultiAncestryOverlapConflict[];
  readonly flags: readonly ColocFlagCode[];
  readonly multiSignalWarnings: readonly MultiAncestryMultiSignalWarning[];
  readonly cohorts: readonly MultiAncestryCohortSummary[];
  readonly overlapSnps: number;
  readonly csSize: number;
  readonly topVariant: MultiAncestryCredibleSetEntry | null;
  readonly cs: readonly MultiAncestryCredibleSetEntry[];
  readonly csNarrowingVsMinSingle: number | null;
}

function toHeterogeneityCohortInput(cohort: MultiAncestryCohortInput): HeterogeneityCohortInput {
  return {
    datasetId: cohort.datasetId,
    shortName: cohort.shortName ?? cohort.datasetId,
    ancestryGroup: cohort.ancestryGroup,
    genomeBuild: cohort.genomeBuild,
    effectScale: cohort.colocType === "cc" ? "log_odds" : "quantitative",
    beta: 0,
    se: 1,
    eaf: null,
    phenocode: cohort.phenocode ?? null,
    label: cohort.label ?? null,
    category: cohort.category ?? null,
    externalMetaTrait: cohort.externalMetaTrait,
    declaredDisjointPublic: cohort.declaredDisjointPublic,
    overlapGroups: cohort.overlapGroups,
  };
}

function hasDeclaredLocalOverlapGroups(cohort: MultiAncestryCohortInput): boolean {
  return Array.isArray(cohort.overlapGroups) && cohort.overlapGroups.some((g) => g.trim().length > 0);
}

function localDeclaredConflictWith(
  localCohort: MultiAncestryCohortInput,
  otherDatasetId: string,
): string | null {
  const groups = localCohort.overlapGroups;
  if (!Array.isArray(groups) || groups.length === 0) return null;
  const peerLower = otherDatasetId.trim().toLowerCase();
  for (const rawGroup of groups) {
    const g = rawGroup.trim();
    if (!g) continue;
    const gLower = g.toLowerCase();
    if (gLower === peerLower) {
      return `Local dataset declares direct sample overlap with ${otherDatasetId}`;
    }
    const registered = COHORT_OVERLAP_GROUPS.find((entry) => entry.id.toLowerCase() === gLower);
    if (registered && registered.members.some((m) => m.toLowerCase() === peerLower)) {
      return `Local dataset declares overlap group "${g}" (${registered.label}), conflicting with ${otherDatasetId}`;
    }
  }
  return null;
}

/**
 * Exhaustively check all `K choose 2` cohort pairs for documented or unknown-local participant overlap.
 * Delegates public biobank overlap rules to `cohortsHaveOverlap` from `@/lib/genomics/heterogeneity`
 * and fails closed whenever a `"local"` cohort lacks both `declaredDisjointPublic: true` and
 * non-empty `overlapGroups`.
 */
export function checkMultiAncestryCohortOverlaps(
  cohorts: readonly MultiAncestryCohortInput[],
): MultiAncestryOverlapConflict[] {
  const conflicts: MultiAncestryOverlapConflict[] = [];
  const hetInputs = cohorts.map(toHeterogeneityCohortInput);

  for (let i = 0; i < cohorts.length; i += 1) {
    for (let j = i + 1; j < cohorts.length; j += 1) {
      const a = cohorts[i];
      const b = cohorts[j];
      const documentedReason = cohortsHaveOverlap(hetInputs[i], hetInputs[j]);
      if (documentedReason !== null) {
        const involvesLocal = a.datasetId === "local" || b.datasetId === "local";
        const isUnknownLocal =
          involvesLocal &&
          a.datasetId !== b.datasetId &&
          /unknown|unverified/i.test(documentedReason);
        conflicts.push({
          cohortA: a.datasetId,
          cohortB: b.datasetId,
          kind: isUnknownLocal ? "unknown_local" : "documented",
          reason: documentedReason,
        });
        continue;
      }

      if (a.datasetId === "local" || b.datasetId === "local") {
        const localCohort = a.datasetId === "local" ? a : b;
        const other = a.datasetId === "local" ? b : a;
        const declaredConflict = localDeclaredConflictWith(localCohort, other.datasetId);
        if (declaredConflict !== null) {
          conflicts.push({
            cohortA: a.datasetId,
            cohortB: b.datasetId,
            kind: "documented",
            reason: declaredConflict,
          });
        } else if (
          localCohort.declaredDisjointPublic !== true &&
          !hasDeclaredLocalOverlapGroups(localCohort)
        ) {
          conflicts.push({
            cohortA: a.datasetId,
            cohortB: b.datasetId,
            kind: "unknown_local",
            reason: `Local dataset ("local") does not verify disjointness (declaredDisjointPublic !== true and overlapGroups empty) from ${other.datasetId}; participant overlap is unknown.`,
          });
        }
      }
    }
  }

  return conflicts;
}

/**
 * Emit an explicit shared-sampling-frame notice when combining UK Biobank Return 2442
 * non-overlapping ancestry strata (`estbb-ukb-nmr` / `ukb-topmed` / `ukb-saige` / `ukb-imaging`
 * + `pan-ukbb-{afr,csa,amr}`, or multiple `pan-ukbb-{afr,csa,amr}` strata).
 */
export function buildSharedSamplingFrameNotice(
  cohorts: readonly Pick<MultiAncestryCohortInput, "datasetId">[],
): string | null {
  const ids = [...new Set(cohorts.map((c) => c.datasetId))];
  const ukbEurOrPooled = ids.filter((id) => UKB_SAMPLING_FRAME_EUR_OR_POOLED.has(id));
  const panUkbStrata = ids.filter((id) => PAN_UKBB_NON_EUR_STRATA.has(id));
  if (panUkbStrata.length === 0) return null;
  if (ukbEurOrPooled.length === 0 && panUkbStrata.length < 2) return null;

  const participating = [...ukbEurOrPooled, ...panUkbStrata].join(", ");
  return (
    `Shared UK Biobank Return 2442 sampling-frame notice (${participating}): ` +
    "although Pan-UKBB ancestry strata are disjoint in participants from White British / EUR UK Biobank analyses " +
    "(zero individual overlap), they share the UK Biobank recruitment cohort, genotyping array, imputation pipeline, " +
    "and phenotype ascertainment environment."
  );
}

interface PreparedVariant {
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
  readonly seRecoveredFromMlogp: boolean;
  readonly logAbf: number;
}

interface PreparedCohort {
  readonly input: MultiAncestryCohortInput;
  readonly sdY: number | null;
  readonly priorVarW: number | null;
  readonly variants: readonly PreparedVariant[];
  readonly byPos: ReadonlyMap<string, readonly PreparedVariant[]>;
  readonly singleCohortCsSize: number;
  readonly ldChecked: boolean;
  readonly multiSignalWarning: MultiAncestryMultiSignalWarning | null;
  readonly flags: readonly ColocFlagCode[];
}

function prepareCohortForMultiAncestry(
  cohort: MultiAncestryCohortInput,
  cohortIndex: number,
  csLevel: number,
): PreparedCohort {
  const byId = new Map<string, Omit<PreparedVariant, "logAbf">>();
  for (const s of cohort.snps) {
    if (s.unmappedLiftover === true) continue;
    if (!Number.isSafeInteger(s.pos) || s.pos < 1 || typeof s.beta !== "number" || !Number.isFinite(s.beta)) {
      continue;
    }
    const pval =
      typeof s.pval === "number" && Number.isFinite(s.pval) && s.pval >= 0 && s.pval <= 1 ? s.pval : null;
    const zInfo = zFromPvalOrMlogp(pval, s.mlogp);

    let se: number;
    let seRecoveredFromMlogp = false;
    if (typeof s.se === "number" && Number.isFinite(s.se) && s.se > 0) {
      se = s.se;
    } else if (s.beta !== 0 && zInfo && zInfo.z > 0) {
      const recovered = Math.abs(s.beta) / zInfo.z;
      if (!Number.isFinite(recovered) || !(recovered > 0)) continue;
      se = recovered;
      seRecoveredFromMlogp = true;
    } else {
      continue;
    }

    const chrom = normalizeChrom(s.chrom);
    const ref = s.ref.trim().toUpperCase();
    const alt = s.alt.trim().toUpperCase();
    if (!chrom || !ref || !alt || ref === alt) continue;
    const variantId = `${chrom}:${s.pos}:${ref}:${alt}`;
    if (byId.has(variantId)) continue;

    const af =
      typeof s.af === "number" && Number.isFinite(s.af) && s.af >= 0 && s.af <= 1 ? s.af : null;
    const maf =
      typeof s.maf === "number" && Number.isFinite(s.maf) && s.maf > 0 && s.maf <= 0.5
        ? s.maf
        : af !== null && af > 0 && af < 1
          ? Math.min(af, 1 - af)
          : null;
    const n = typeof s.n === "number" && Number.isFinite(s.n) && s.n > 0 ? s.n : cohort.n;

    byId.set(variantId, {
      variantId,
      chrom,
      pos: s.pos,
      ref,
      alt,
      beta: s.beta,
      se,
      pval,
      mlogp: zInfo ? zInfo.mlogp : null,
      af,
      maf,
      n,
      rsid: s.rsid ?? null,
      seRecoveredFromMlogp,
    });
  }

  const rawValid = [...byId.values()];
  let sdY: number | null = null;
  let priorVarW: number | null = COLOC_CC_PRIOR_VAR;
  if (cohort.colocType === "quant") {
    const explicitSdY =
      typeof cohort.sdY === "number" && Number.isFinite(cohort.sdY) && cohort.sdY > 0 ? cohort.sdY : null;
    sdY =
      explicitSdY ??
      estimateSdY(
        rawValid.map((s) => ({ vbeta: s.se * s.se, maf: s.maf, n: s.n, beta: s.beta })),
        { minSnps: 3, adjustForBeta: true },
      );
    priorVarW = sdY !== null ? (COLOC_QUANT_PRIOR_SD_FRAC * sdY) ** 2 : null;
  }

  const ldScreen = screenCohortMultiSignal(cohort, 1);
  const multiSignalWarning: MultiAncestryMultiSignalWarning | null = ldScreen.warning
    ? {
        cohortIndex,
        datasetId: cohort.datasetId,
        leadVariantId: ldScreen.warning.leadVariantId,
        secondaryVariantId: ldScreen.warning.secondaryVariantId,
        secondaryPos: ldScreen.warning.secondaryPos,
        secondaryPval: ldScreen.warning.secondaryPval,
        secondaryMlogp: ldScreen.warning.secondaryMlogp,
        r2ToLead: ldScreen.warning.r2ToLead,
        rToLead: ldScreen.warning.rToLead,
        usedSignedLd: ldScreen.warning.usedSignedLd,
        leadZ: ldScreen.warning.leadZ,
        conditionalZ: ldScreen.warning.conditionalZ,
      }
    : null;

  const cohortFlags = new Set<ColocFlagCode>(cohort.flags ?? []);
  if (multiSignalWarning !== null) cohortFlags.add("MULTI_SIGNAL_WARNING");
  if (!ldScreen.ldChecked) cohortFlags.add("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED");

  if (priorVarW === null) {
    cohortFlags.add("SDY_UNESTIMABLE");
    return {
      input: cohort,
      sdY,
      priorVarW: null,
      variants: [],
      byPos: new Map(),
      singleCohortCsSize: 0,
      ldChecked: ldScreen.ldChecked,
      multiSignalWarning,
      flags: [...cohortFlags],
    };
  }

  const variants: PreparedVariant[] = rawValid.map((s) => ({
    ...s,
    logAbf: wakefieldLogAbf(s.beta, s.se, priorVarW!),
  }));

  const byPos = new Map<string, PreparedVariant[]>();
  for (const v of variants) {
    const posKey = `${v.chrom}:${v.pos}`;
    const list = byPos.get(posKey);
    if (list) list.push(v);
    else byPos.set(posKey, [v]);
  }

  // Single-cohort 95% CS and Wald-vs-reported pval/mlogp discordance check (matching coloc.ts).
  let singleCohortCsSize = 0;
  if (variants.length > 0) {
    const denom = logSumExp(variants.map((v) => v.logAbf));
    const ranked = variants
      .map((v) => ({ v, pip: Math.exp(v.logAbf - denom) }))
      .sort((a, b) => b.pip - a.pip || a.v.pos - b.v.pos);

    let cum = 0;
    for (const item of ranked) {
      cum += item.pip;
      singleCohortCsSize += 1;
      if (cum >= csLevel) break;
    }

    const inspected = ranked.slice(0, 20);
    let hasDiscordance = false;
    for (let i = 0; i < inspected.length; i += 1) {
      if (i > 0 && inspected[i].pip < 0.1) break;
      const snp = inspected[i].v;
      const zInfo = zFromPvalOrMlogp(snp.pval, snp.mlogp);
      if (!zInfo) continue;
      const zWald = Math.abs(snp.beta / snp.se);
      const absDiff = Math.abs(mlogpFromZ(zWald) - zInfo.mlogp);
      const zRatio = zInfo.z > 1 ? zWald / zInfo.z : null;
      const ratioFlag = zRatio !== null && (zRatio < 0.8 || zRatio > 1.25);
      if (snp.seRecoveredFromMlogp || absDiff > 1.0 || ratioFlag) {
        hasDiscordance = true;
        break;
      }
    }
    if (hasDiscordance) {
      cohortFlags.add(cohort.colocType === "quant" ? "QUANT_PVAL_DISCORDANCE" : "SPA_DISCORDANCE");
    }
  }

  return {
    input: cohort,
    sdY,
    priorVarW,
    variants,
    byPos,
    singleCohortCsSize,
    ldChecked: ldScreen.ldChecked,
    multiSignalWarning,
    flags: [...cohortFlags],
  };
}

/**
 * Multi-ancestry LD-matrix-free joint 95% credible set across `K >= 2` strictly non-overlapping
 * cohorts: `P(SNP_j | H_shared_single_causal across K cohorts) ∝ prod_{k=1}^K ABF_{k,j}` over
 * allele-harmonized overlapping SNPs.
 *
 * Governance guarantees:
 * - Enforces zero pairwise participant overlap across all `K choose 2` cohort pairs via
 *   `cohortsHaveOverlap` plus unknown-local fail-closed checks (`status: "blocked_overlap"`,
 *   `blockCode: "OVERLAP_FORBIDDEN"` unless `allowOverlap: true`).
 * - Explicitly declares single-shared-causal-variant conditional PIP semantics.
 * - Emits `sharedSamplingFrameNotice` when combining UK Biobank Return 2442 ancestry strata.
 * - Aggregates per-cohort and upstream diagnostic flags (`MULTI_SIGNAL_WARNING`,
 *   `QUANT_PVAL_DISCORDANCE`, `PRIOR_SENSITIVE_H4`, `LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED`).
 */
export function computeMultiAncestryJointCs(
  cohorts: readonly MultiAncestryCohortInput[],
  options: MultiAncestryColocOptions = {},
): MultiAncestryColocResult {
  const csLevel = options.credibleSetLevel ?? DEFAULT_CREDIBLE_SET_LEVEL;
  const minOverlapSnps = Math.max(2, options.minOverlapSnps ?? DEFAULT_MIN_OVERLAP_SNPS);
  const allowOverlap = options.allowOverlap === true;
  const ancestryGroupCount = new Set(cohorts.map((c) => c.ancestryGroup)).size;
  const sharedSamplingFrameNotice = buildSharedSamplingFrameNotice(cohorts);

  const baseUpstreamFlags = new Set<ColocFlagCode>(options.upstreamFlags ?? []);
  for (const c of cohorts) {
    for (const f of c.flags ?? []) baseUpstreamFlags.add(f);
  }

  if (cohorts.length < 2) {
    return {
      status: "blocked",
      blockCode: "INSUFFICIENT_OVERLAP_SNPS",
      blockReason: "Multi-ancestry joint credible-set computation requires at least 2 cohorts.",
      modelAssumption: MULTI_ANCESTRY_MODEL_ASSUMPTION,
      posteriorConditioning: MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
      sharedSamplingFrameNotice,
      cohortCount: cohorts.length,
      ancestryGroupCount,
      overlapConflicts: [],
      flags: ["INSUFFICIENT_OVERLAP_SNPS", ...baseUpstreamFlags],
      multiSignalWarnings: [],
      cohorts: [],
      overlapSnps: 0,
      csSize: 0,
      topVariant: null,
      cs: [],
      csNarrowingVsMinSingle: null,
    };
  }

  // 1. Optional HLA fail-closed gate when window is provided.
  if (
    options.window &&
    !options.allowHla &&
    isHlaRegion(options.window.chrom, options.window.start, options.window.end, options.window.build)
  ) {
    return {
      status: "blocked",
      blockCode: "HLA_EXCLUDED_BY_DEFAULT",
      blockReason:
        "Window overlaps the extended MHC/HLA locus (chr6:25-34 Mb GRCh38 / 25-33.5 Mb GRCh37), where single-causal-variant multi-ancestry joint credible sets are unreliable due to extreme long-range LD.",
      modelAssumption: MULTI_ANCESTRY_MODEL_ASSUMPTION,
      posteriorConditioning: MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
      sharedSamplingFrameNotice,
      cohortCount: cohorts.length,
      ancestryGroupCount,
      overlapConflicts: [],
      flags: ["HLA_EXCLUDED_BY_DEFAULT", ...baseUpstreamFlags],
      multiSignalWarnings: [],
      cohorts: [],
      overlapSnps: 0,
      csSize: 0,
      topVariant: null,
      cs: [],
      csNarrowingVsMinSingle: null,
    };
  }

  // 2. Exhaustive pairwise overlap enforcement across all K choose 2 pairs.
  const overlapConflicts = checkMultiAncestryCohortOverlaps(cohorts);
  if (overlapConflicts.length > 0 && !allowOverlap) {
    const detail = overlapConflicts
      .map((c) => `${c.cohortA} ↔ ${c.cohortB} (${c.reason})`)
      .join("; ");
    return {
      status: "blocked_overlap",
      blockCode: "OVERLAP_FORBIDDEN",
      blockReason: `Multi-ancestry joint credible set blocked due to documented or unverified sample overlap: ${detail}. Pass allowOverlap=true only for diagnostic inspection.`,
      modelAssumption: MULTI_ANCESTRY_MODEL_ASSUMPTION,
      posteriorConditioning: MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
      sharedSamplingFrameNotice,
      cohortCount: cohorts.length,
      ancestryGroupCount,
      overlapConflicts,
      flags: [...new Set<ColocFlagCode>(["OVERLAP_FORBIDDEN", ...baseUpstreamFlags])],
      multiSignalWarnings: [],
      cohorts: [],
      overlapSnps: 0,
      csSize: 0,
      topVariant: null,
      cs: [],
      csNarrowingVsMinSingle: null,
    };
  }

  // 2b. Upstream p-value truncation check (fail-closed for quantitative cohorts unless allowPvalTruncated).
  const truncationChecks = cohorts.map((c) => ({
    cohort: c,
    report: detectPvalTruncation(c.snps),
  }));
  const truncatedQuant = truncationChecks.filter(
    (entry) => entry.report.truncated && entry.cohort.colocType === "quant",
  );
  if (truncatedQuant.length > 0 && !options.allowPvalTruncated) {
    const detail = truncatedQuant
      .map(
        (e) =>
          `${e.cohort.datasetId} (${e.report.validSnpCount} SNPs, max p = ${e.report.maxPval?.toFixed(4) ?? "n/a"})`,
      )
      .join(", ");
    return {
      status: "blocked",
      blockCode: "PVAL_TRUNCATED_SUMMARY_STATS",
      blockReason: `Quantitative upstream summary statistics appear p-value truncated in ${detail}, corrupting empirical sdY.est and Wakefield null calibration. Pass allowPvalTruncated=true only for exploratory diagnostics.`,
      modelAssumption: MULTI_ANCESTRY_MODEL_ASSUMPTION,
      posteriorConditioning: MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
      sharedSamplingFrameNotice,
      cohortCount: cohorts.length,
      ancestryGroupCount,
      overlapConflicts,
      flags: [...new Set<ColocFlagCode>(["PVAL_TRUNCATED_SUMMARY_STATS", ...baseUpstreamFlags])],
      multiSignalWarnings: [],
      cohorts: [],
      overlapSnps: 0,
      csSize: 0,
      topVariant: null,
      cs: [],
      csNarrowingVsMinSingle: null,
    };
  }

  // 3. Prepare per-cohort Wakefield log-ABFs, sdY, LD screening, and p-value discordance flags.
  const prepared = cohorts.map((c, idx) => prepareCohortForMultiAncestry(c, idx, csLevel));
  const cohortSummaries: MultiAncestryCohortSummary[] = prepared.map((p) => ({
    datasetId: p.input.datasetId,
    shortName: p.input.shortName ?? p.input.datasetId,
    ancestryGroup: p.input.ancestryGroup,
    validSnpCount: p.variants.length,
    sdY: p.sdY,
    priorVarW: p.priorVarW,
    singleCohortCsSize: p.singleCohortCsSize,
    ldChecked: p.ldChecked,
    flags: p.flags,
  }));

  const multiSignalWarnings = prepared
    .map((p) => p.multiSignalWarning)
    .filter((w): w is MultiAncestryMultiSignalWarning => w !== null);

  const aggregatedFlags = new Set<ColocFlagCode>(baseUpstreamFlags);
  if (truncationChecks.some((entry) => entry.report.truncated)) {
    aggregatedFlags.add("PVAL_TRUNCATED_SUMMARY_STATS");
  }
  if (overlapConflicts.length > 0 && allowOverlap) {
    aggregatedFlags.add("OVERLAP_OVERRIDE_ACTIVE");
  }
  for (const p of prepared) {
    for (const f of p.flags) aggregatedFlags.add(f);
  }

  const missingSdY = prepared.filter((p) => p.priorVarW === null);
  if (missingSdY.length > 0) {
    aggregatedFlags.add("SDY_UNESTIMABLE");
    return {
      status: "blocked",
      blockCode: "SDY_UNESTIMABLE",
      blockReason: `Quantitative trait standard deviation sdY could not be estimated via sdY.est for ${missingSdY.map((p) => p.input.datasetId).join(", ")}.`,
      modelAssumption: MULTI_ANCESTRY_MODEL_ASSUMPTION,
      posteriorConditioning: MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
      sharedSamplingFrameNotice,
      cohortCount: cohorts.length,
      ancestryGroupCount,
      overlapConflicts,
      flags: [...aggregatedFlags],
      multiSignalWarnings,
      cohorts: cohortSummaries,
      overlapSnps: 0,
      csSize: 0,
      topVariant: null,
      cs: [],
      csNarrowingVsMinSingle: null,
    };
  }

  // 4. Harmonize K-way overlapping SNPs anchored on cohorts[0] with fail-closed allele & palindromic guards.
  const anchor = prepared[0];
  const extras = prepared.slice(1);
  const harmonized: {
    readonly variantId: string;
    readonly chrom: string;
    readonly pos: number;
    readonly ref: string;
    readonly alt: string;
    readonly rsid: string | null;
    readonly sumLogAbf: number;
  }[] = [];

  for (const [posKey, anchorList] of anchor.byPos.entries()) {
    if (anchorList.length !== 1) continue;
    const base = anchorList[0];
    let sumLogAbf = base.logAbf;
    let rsid = base.rsid;
    let matchedAll = true;
    let sawPalindromicNearHalf = false;

    for (const extra of extras) {
      const cands = extra.byPos.get(posKey);
      if (!cands || cands.length === 0) {
        matchedAll = false;
        break;
      }
      const compatible = cands
        .map((c) => ({
          snp: c,
          cls: classifyAlleleAlignment({ ref: base.ref, alt: base.alt }, { ref: c.ref, alt: c.alt }),
        }))
        .filter((item) => item.cls.sign !== null);
      if (compatible.length !== 1) {
        matchedAll = false;
        break;
      }

      const { snp: matchedSnp, cls } = compatible[0];
      if (cls.palindromic) {
        const sameVerifiedAncestry =
          anchor.input.ancestryGroup === extra.input.ancestryGroup &&
          VERIFIED_SINGLE_ANCESTRY.has(anchor.input.ancestryGroup);
        const alignedExtraAf =
          matchedSnp.af === null
            ? null
            : cls.sign === 1
              ? matchedSnp.af
              : Number((1 - matchedSnp.af).toPrecision(12));
        if (sameVerifiedAncestry && base.af !== null && alignedExtraAf !== null) {
          const consistency = evaluatePalindromicEafConsistency(base.af, alignedExtraAf);
          if (consistency.strandFlipSuspected) {
            matchedAll = false;
            break;
          }
          if (consistency.palindromicNearHalf) sawPalindromicNearHalf = true;
        } else if (
          (base.af !== null && evaluatePalindromicEafConsistency(null, base.af).palindromicNearHalf) ||
          (alignedExtraAf !== null && evaluatePalindromicEafConsistency(null, alignedExtraAf).palindromicNearHalf)
        ) {
          sawPalindromicNearHalf = true;
        }
      }

      sumLogAbf += matchedSnp.logAbf;
      if (rsid === null && matchedSnp.rsid !== null) rsid = matchedSnp.rsid;
    }

    if (matchedAll) {
      if (sawPalindromicNearHalf) aggregatedFlags.add("PALINDROMIC_NEAR_HALF_PRESENT");
      harmonized.push({
        variantId: base.variantId,
        chrom: base.chrom,
        pos: base.pos,
        ref: base.ref,
        alt: base.alt,
        rsid,
        sumLogAbf,
      });
    }
  }

  if (harmonized.length < minOverlapSnps) {
    aggregatedFlags.add("INSUFFICIENT_OVERLAP_SNPS");
    return {
      status: "blocked",
      blockCode: "INSUFFICIENT_OVERLAP_SNPS",
      blockReason: `Only ${harmonized.length} harmonized overlapping SNP(s) survived across all ${cohorts.length} cohorts (minimum ${minOverlapSnps} required).`,
      modelAssumption: MULTI_ANCESTRY_MODEL_ASSUMPTION,
      posteriorConditioning: MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
      sharedSamplingFrameNotice,
      cohortCount: cohorts.length,
      ancestryGroupCount,
      overlapConflicts,
      flags: [...aggregatedFlags],
      multiSignalWarnings,
      cohorts: cohortSummaries,
      overlapSnps: harmonized.length,
      csSize: 0,
      topVariant: null,
      cs: [],
      csNarrowingVsMinSingle: null,
    };
  }

  // 5. Compute conditional joint PIPs and K-ancestry 95% credible set.
  const denom = logSumExp(harmonized.map((v) => v.sumLogAbf));
  const ranked = harmonized
    .map((v) => ({ ...v, pip: Math.exp(v.sumLogAbf - denom) }))
    .sort((a, b) => b.pip - a.pip || a.pos - b.pos || a.variantId.localeCompare(b.variantId));

  const cs: MultiAncestryCredibleSetEntry[] = [];
  let cumPip = 0;
  for (const item of ranked) {
    cumPip += item.pip;
    cs.push({
      variantId: item.variantId,
      chrom: item.chrom,
      pos: item.pos,
      ref: item.ref,
      alt: item.alt,
      rsid: item.rsid,
      pip: item.pip,
      cumPip,
      sumLogAbf: item.sumLogAbf,
    });
    if (cumPip >= csLevel) break;
  }

  const positiveSingleCs = cohortSummaries.map((c) => c.singleCohortCsSize).filter((n) => n > 0);
  const minSingleCs = positiveSingleCs.length > 0 ? Math.min(...positiveSingleCs) : null;
  const csNarrowingVsMinSingle =
    minSingleCs !== null && cs.length > 0 ? Number((minSingleCs / cs.length).toFixed(3)) : null;

  return {
    status: "ok",
    blockCode: null,
    blockReason: null,
    modelAssumption: MULTI_ANCESTRY_MODEL_ASSUMPTION,
    posteriorConditioning: MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
    sharedSamplingFrameNotice,
    cohortCount: cohorts.length,
    ancestryGroupCount,
    overlapConflicts,
    flags: [...aggregatedFlags],
    multiSignalWarnings,
    cohorts: cohortSummaries,
    overlapSnps: harmonized.length,
    csSize: cs.length,
    topVariant: cs[0] ?? null,
    cs,
    csNarrowingVsMinSingle,
  };
}
