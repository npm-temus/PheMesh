import type { DatasetAncestryGroup } from "@/lib/datasets";
import {
  BBJ_EXTERNAL_META_PEERS,
  COHORT_OVERLAP_GROUPS,
  isKogesBbjOverlapTrait,
  type EffectScaleKind,
} from "./allele-alignment";
import type { GenomeBuild } from "./genome-build";
import { chiSqCdfUpper } from "./normal-math";

export type ConfirmedHeterogeneityScale = "log_odds" | "quantitative";
export type CohortOverlapPolicy = "known" | "unknown";

export const UNKNOWN_LOCAL_OVERLAP_REASON =
  "Unknown participant overlap with public biobanks (undeclared local cohort)";

export interface HeterogeneityCohortInput {
  readonly datasetId: string;
  readonly shortName: string;
  readonly ancestryGroup: DatasetAncestryGroup;
  readonly genomeBuild: GenomeBuild | null;
  readonly effectScale: EffectScaleKind;
  readonly beta: number;
  readonly se: number;
  readonly eaf: number | null;
  readonly effectiveN?: number | null;
  readonly phenocode?: string | null;
  readonly label?: string | null;
  readonly category?: string | null;
  readonly externalMetaTrait?: boolean;
  /** Optional custodian-declared sample-overlap group IDs (e.g. `["ukb"]`, `["finngen"]`). */
  readonly overlapGroups?: readonly string[];
  /** Explicit custodian attestation that a local cohort shares no participants with the 19 public biobanks. */
  readonly declaredDisjointPublic?: boolean;
  /**
   * Overlap knowledge policy. Defaults to `"known"` for the 19 registered public sources,
   * and `"unknown"` for `"local"` unless non-empty `overlapGroups` or `declaredDisjointPublic === true` is supplied.
   */
  readonly overlapPolicy?: CohortOverlapPolicy;
}

export interface MisExcludedCohort {
  readonly datasetId: string;
  readonly shortName: string;
  readonly conflictsWith: readonly string[];
  readonly reason: string;
}

export interface MisSelectionResult {
  readonly scale: ConfirmedHeterogeneityScale;
  readonly selected: readonly HeterogeneityCohortInput[];
  readonly excludedForOverlap: readonly MisExcludedCohort[];
  /** Number of unique ancestry groups represented in the zero-overlap MIS. */
  readonly ancestryGroupCount: number;
}

export interface AncestrySubgroupHeterogeneity {
  readonly ancestryGroup: DatasetAncestryGroup;
  readonly cohortCount: number;
  readonly datasetIds: readonly string[];
  readonly pooledBeta: number;
  readonly pooledSe: number;
  readonly qWithin: number;
  readonly dfWithin: number;
  readonly pWithin: number | null;
  readonly i2Within: number;
}

export interface EafVsBetaVarianceDecomposition {
  readonly cohortCount: number;
  readonly perCohort: readonly {
    readonly datasetId: string;
    readonly shortName: string;
    readonly ancestryGroup: DatasetAncestryGroup;
    readonly eaf: number;
    readonly beta: number;
    readonly heterozygosity: number;
    readonly h2Contribution: number;
  }[];
  /** Exact Shapley fraction of pairwise `h^2 = 2 f(1-f) beta^2` dispersion driven by EAF shifts. */
  readonly eafDispersionShare: number;
  /** Exact Shapley fraction of pairwise `h^2 = 2 f(1-f) beta^2` dispersion driven by β shifts. */
  readonly betaDispersionShare: number;
  readonly minH2: number;
  readonly maxH2: number;
  readonly h2FoldRatio: number | null;
}

export interface HierarchicalHeterogeneityResult {
  readonly scale: ConfirmedHeterogeneityScale;
  readonly mis: MisSelectionResult;
  readonly cohortCount: number;
  readonly ancestryGroupCount: number;
  readonly pooledBeta: number;
  readonly pooledSe: number;
  /** Exact Paule-Mandel between-study variance `tau^2` solving `Q(tau^2) = k - 1`. */
  readonly tau2PauleMandel: number;
  /** Paule-Mandel random-effects pooled effect size `beta_RE`. */
  readonly rePooledBeta: number;
  /** Paule-Mandel random-effects standard error `SE_RE`. */
  readonly rePooledSe: number;
  readonly qTotal: number;
  readonly dfTotal: number;
  readonly pTotal: number | null;
  readonly i2Total: number;
  readonly qWithin: number;
  readonly dfWithin: number;
  readonly pWithin: number | null;
  readonly i2Within: number;
  readonly qBetween: number;
  readonly dfBetween: number;
  readonly pBetween: number | null;
  readonly i2Between: number;
  readonly subgroups: readonly AncestrySubgroupHeterogeneity[];
  readonly eafVsBeta: EafVsBetaVarianceDecomposition | null;
}

const VERIFIED_SINGLE_ANCESTRY_GROUPS = new Set<DatasetAncestryGroup>([
  "European",
  "East Asian",
  "African",
  "South Asian",
  "Admixed American",
  "Middle Eastern",
]);

const STATIC_GROUP_LABEL_BY_ID = new Map<string, string>(
  COHORT_OVERLAP_GROUPS.map((group) => [group.id.toLowerCase(), group.label]),
);

const ZERO_MASK = BigInt(0);
const ONE_BIT = BigInt(1);

function normalizedOverlapGroups(cohort: HeterogeneityCohortInput): string[] {
  if (!cohort.overlapGroups || cohort.overlapGroups.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of cohort.overlapGroups) {
    const cleaned = raw.trim().toLowerCase();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * Resolve whether participant overlap with registered public biobanks is known.
 * Registered public sources default to `"known"`; `"local"` fails closed to `"unknown"`
 * unless explicit non-empty `overlapGroups` or `declaredDisjointPublic === true` is supplied
 * (and an explicit `overlapPolicy: "unknown"` always forces fail-closed exclusion).
 */
export function resolveCohortOverlapPolicy(
  cohort: HeterogeneityCohortInput,
): CohortOverlapPolicy {
  if (cohort.overlapPolicy === "unknown") return "unknown";
  if (cohort.overlapPolicy === "known") return "known";
  if (cohort.datasetId === "local") {
    if (cohort.declaredDisjointPublic === true) return "known";
    if (normalizedOverlapGroups(cohort).length > 0) return "known";
    return "unknown";
  }
  return "known";
}

function cohortStaticGroupIds(cohort: HeterogeneityCohortInput): Set<string> {
  const ids = new Set<string>();
  for (const group of COHORT_OVERLAP_GROUPS) {
    if (group.members.includes(cohort.datasetId)) {
      ids.add(group.id.toLowerCase());
    }
  }
  return ids;
}

/**
 * Determine whether two cohort rows have documented or unverified participant overlap.
 *
 * Respects fail-closed trait- and custodian-aware overlap rules:
 * - Unknown-overlap cohorts (e.g. an undeclared `local` cohort) fail closed against peers.
 * - UKB, FinnGen, EstBB, and UKB-Imaging/Pan-UKBB cliques always conflict among their members.
 * - KoGES conflicts with BBJ unless `isKogesBbjOverlapTrait` confirms a native `KoGES_*`
 *   non-meta trait (missing or unrecognized KoGES codes fail closed).
 * - Custom `overlapGroups` intersect against both static `COHORT_OVERLAP_GROUPS` IDs,
 *   peer `datasetId`s, and peer custom `overlapGroups`.
 * - BBJ conflicts with all `BBJ_EXTERNAL_META_PEERS` when the selected BBJ trait is an
 *   embedded cross-biobank meta-analysis (`externalMetaTrait === true`).
 */
export function cohortsHaveOverlap(
  a: HeterogeneityCohortInput,
  b: HeterogeneityCohortInput,
): string | null {
  if (a.datasetId === b.datasetId) return "Same dataset";
  if (resolveCohortOverlapPolicy(a) === "unknown" || resolveCohortOverlapPolicy(b) === "unknown") {
    return UNKNOWN_LOCAL_OVERLAP_REASON;
  }
  for (const group of COHORT_OVERLAP_GROUPS) {
    if (group.id === "bbj-koges") {
      const pairIsBbjKoges =
        (a.datasetId === "bbj" && b.datasetId === "koges") ||
        (a.datasetId === "koges" && b.datasetId === "bbj");
      if (pairIsBbjKoges) {
        const koges = a.datasetId === "koges" ? a : b;
        if (isKogesBbjOverlapTrait(koges.phenocode, koges.label, koges.category)) {
          return group.label;
        }
      }
      continue;
    }
    if (group.members.includes(a.datasetId) && group.members.includes(b.datasetId)) {
      return group.label;
    }
  }
  const aCustom = normalizedOverlapGroups(a);
  const bCustom = normalizedOverlapGroups(b);
  if (aCustom.length > 0 || bCustom.length > 0) {
    const aKnownIds = new Set<string>([
      ...aCustom,
      ...cohortStaticGroupIds(a),
      a.datasetId.toLowerCase(),
    ]);
    const bKnownIds = new Set<string>([
      ...bCustom,
      ...cohortStaticGroupIds(b),
      b.datasetId.toLowerCase(),
    ]);
    for (const groupId of aCustom) {
      if (bKnownIds.has(groupId)) {
        return STATIC_GROUP_LABEL_BY_ID.get(groupId) ?? `Declared sample overlap (${groupId})`;
      }
    }
    for (const groupId of bCustom) {
      if (aKnownIds.has(groupId)) {
        return STATIC_GROUP_LABEL_BY_ID.get(groupId) ?? `Declared sample overlap (${groupId})`;
      }
    }
  }
  if (
    (a.datasetId === "bbj" && a.externalMetaTrait && BBJ_EXTERNAL_META_PEERS.includes(b.datasetId)) ||
    (b.datasetId === "bbj" && b.externalMetaTrait && BBJ_EXTERNAL_META_PEERS.includes(a.datasetId))
  ) {
    return "BBJ cross-biobank meta-analysis overlap";
  }
  return null;
}

function isNativeSingleAncestry(cohort: HeterogeneityCohortInput): boolean {
  return !cohort.externalMetaTrait && VERIFIED_SINGLE_ANCESTRY_GROUPS.has(cohort.ancestryGroup);
}

function effectiveScore(cohort: HeterogeneityCohortInput): number {
  if (typeof cohort.effectiveN === "number" && Number.isFinite(cohort.effectiveN) && cohort.effectiveN > 0) {
    return cohort.effectiveN;
  }
  return 1 / (cohort.se * cohort.se);
}

/**
 * Exact Maximum Independent Set (MIS) selector over the biobank sample-overlap
 * conflict graph across the 19 public biobanks (plus an optional declared local cohort;
 * up to 13+ strictly zero-overlap cohorts across Europe, East Asia, Africa, South Asia,
 * Admixed American, Multi-ancestry non-UKB, and Middle East).
 *
 * Cohorts with `overlapPolicy === "unknown"` (e.g. an undeclared `local` cohort) are
 * excluded upfront into `excludedForOverlap` so unverified overlap never enters MIS.
 *
 * Tie-breaking within equal-cardinality independent sets:
 * 1. Prefer more native single-ancestry cohorts (e.g. `ukb-topmed + finngen-r13 + estbb`
 *    over `finngen-mvp-ukbb`).
 * 2. Prefer higher summed effective sample size / inverse-variance precision.
 * 3. Prefer GRCh38 over GRCh37, then deterministic lexical `datasetId`.
 */
export function selectMaximalIndependentSubset(
  inputs: readonly HeterogeneityCohortInput[],
  scale: ConfirmedHeterogeneityScale,
): MisSelectionResult {
  // Keep one deterministic best row per unique datasetId on the requested confirmed scale.
  const deduped = new Map<string, HeterogeneityCohortInput>();
  for (const row of inputs) {
    if (row.effectScale !== scale) continue;
    if (!Number.isFinite(row.beta) || !Number.isFinite(row.se) || !(row.se > 0)) continue;
    const prev = deduped.get(row.datasetId);
    if (!prev || effectiveScore(row) > effectiveScore(prev)) {
      deduped.set(row.datasetId, row);
    }
  }
  const allValid = [...deduped.values()].sort((a, b) => a.datasetId.localeCompare(b.datasetId));
  const unknownOverlapNodes: HeterogeneityCohortInput[] = [];
  const nodes: HeterogeneityCohortInput[] = [];
  for (const node of allValid) {
    if (resolveCohortOverlapPolicy(node) === "unknown") {
      unknownOverlapNodes.push(node);
    } else {
      nodes.push(node);
    }
  }
  const n = nodes.length;
  if (n === 0) {
    return {
      scale,
      selected: [],
      excludedForOverlap: unknownOverlapNodes.map((node) => ({
        datasetId: node.datasetId,
        shortName: node.shortName,
        conflictsWith: [],
        reason: UNKNOWN_LOCAL_OVERLAP_REASON,
      })),
      ancestryGroupCount: 0,
    };
  }

  // Build adjacency bitmasks with BigInt so MIS search scales safely beyond 31 cohorts.
  const adjMask = new Array<bigint>(n).fill(ZERO_MASK);
  const conflictReasons = new Map<string, string>();
  for (let i = 0; i < n; i += 1) {
    const bitI = ONE_BIT << BigInt(i);
    for (let j = i + 1; j < n; j += 1) {
      const reason = cohortsHaveOverlap(nodes[i], nodes[j]);
      if (reason !== null) {
        const bitJ = ONE_BIT << BigInt(j);
        adjMask[i] |= bitJ;
        adjMask[j] |= bitI;
        conflictReasons.set(`${i}:${j}`, reason);
        conflictReasons.set(`${j}:${i}`, reason);
      }
    }
  }

  // Separate degree-0 (always included!) from connected conflict components so search is instant.
  const alwaysIn: number[] = [];
  const conflictIdx: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (adjMask[i] === ZERO_MASK) alwaysIn.push(i);
    else conflictIdx.push(i);
  }

  // Exact branch-and-bound on conflict vertices across the 19-public (+ optional local) biobank registry.
  let bestIndices: number[] = [];
  let bestScore: [number, number, number, number, string] = [-1, -1, -1, -1, ""];

  const scoreSubset = (indices: readonly number[]): [number, number, number, number, string] => {
    let nativeCount = 0;
    let totalEff = 0;
    let grch38Count = 0;
    for (const idx of indices) {
      const c = nodes[idx];
      if (isNativeSingleAncestry(c)) nativeCount += 1;
      totalEff += effectiveScore(c);
      if (c.genomeBuild === "GRCh38") grch38Count += 1;
    }
    const lex = indices.map((i) => nodes[i].datasetId).sort().join(",");
    return [indices.length, nativeCount, totalEff, grch38Count, lex];
  };

  const isBetter = (
    a: [number, number, number, number, string],
    b: [number, number, number, number, string],
  ): boolean => {
    if (a[0] !== b[0]) return a[0] > b[0];
    if (a[1] !== b[1]) return a[1] > b[1];
    if (Math.abs(a[2] - b[2]) > 1e-9) return a[2] > b[2];
    if (a[3] !== b[3]) return a[3] > b[3];
    return a[4] < b[4];
  };

  const chosen: number[] = [];
  const search = (pos: number, blockedMask: bigint) => {
    // Upper bound pruning on cardinality.
    const remaining = conflictIdx.length - pos;
    if (chosen.length + remaining < bestScore[0]) return;

    if (pos === conflictIdx.length) {
      const sc = scoreSubset(chosen);
      if (isBetter(sc, bestScore)) {
        bestScore = sc;
        bestIndices = [...chosen];
      }
      return;
    }

    const v = conflictIdx[pos];
    // Branch 1: include v if not blocked.
    if ((blockedMask & (ONE_BIT << BigInt(v))) === ZERO_MASK) {
      chosen.push(v);
      search(pos + 1, blockedMask | adjMask[v]);
      chosen.pop();
    }
    // Branch 2: exclude v.
    search(pos + 1, blockedMask);
  };

  search(0, ZERO_MASK);

  const selectedSet = new Set<number>([...alwaysIn, ...bestIndices]);
  const selected = nodes.filter((_, idx) => selectedSet.has(idx));
  const selectedDatasetIds = selected.map((c) => c.datasetId);
  const excludedForOverlap: MisExcludedCohort[] = [];

  for (let i = 0; i < n; i += 1) {
    if (selectedSet.has(i)) continue;
    const conflictsWith: string[] = [];
    const reasonSet = new Set<string>();
    for (const selIdx of selectedSet) {
      if ((adjMask[i] & (ONE_BIT << BigInt(selIdx))) !== ZERO_MASK) {
        conflictsWith.push(nodes[selIdx].datasetId);
        const r = conflictReasons.get(`${i}:${selIdx}`);
        if (r) reasonSet.add(r);
      }
    }
    excludedForOverlap.push({
      datasetId: nodes[i].datasetId,
      shortName: nodes[i].shortName,
      conflictsWith,
      reason: [...reasonSet].join("; ") || "Excluded by Maximal Independent Subset overlap rule.",
    });
  }

  for (const unknownNode of unknownOverlapNodes) {
    excludedForOverlap.push({
      datasetId: unknownNode.datasetId,
      shortName: unknownNode.shortName,
      conflictsWith: selectedDatasetIds,
      reason: UNKNOWN_LOCAL_OVERLAP_REASON,
    });
  }
  excludedForOverlap.sort((a, b) => a.datasetId.localeCompare(b.datasetId));

  const ancestryGroups = new Set(
    selected.filter(isNativeSingleAncestry).map((c) => c.ancestryGroup),
  );
  return {
    scale,
    selected,
    excludedForOverlap,
    ancestryGroupCount: ancestryGroups.size,
  };
}

function computeI2(q: number, df: number): number {
  if (!(df > 0) || !(q > df)) return 0;
  return Math.min(1, (q - df) / q);
}

/**
 * Exact Shapley decomposition of cross-cohort genetic variance dispersion
 * `v_k * b_k = 2 f_k (1 - f_k) * max(0, beta_k^2 - se_k^2)` into allele-frequency
 * shift vs effect-size shift on the cohort's confirmed regression scale
 * (log-odds-scale genetic variance for `log_odds`; trait-variance units for `quantitative`).
 *
 * Subtracting `se_k^2` removes sampling-variance bias (`E[beta_hat^2] = beta^2 + se^2`)
 * so small noisy cohorts do not artificially inflate `betaDispersionShare`.
 *
 * For every pair `(i, j)`, `h_j^2 - h_i^2 = (v_j - v_i) * (b_i + b_j)/2 + (b_j - b_i) * (v_i + v_j)/2`
 * identically, where `v_k = 2 f_k (1 - f_k)` and `b_k = max(0, beta_k^2 - se_k^2)`.
 */
export function decomposeEafVsBetaVariance(
  cohorts: readonly HeterogeneityCohortInput[],
): EafVsBetaVarianceDecomposition | null {
  const valid = cohorts.filter(
    (c) =>
      c.eaf !== null &&
      Number.isFinite(c.eaf) &&
      c.eaf > 0 &&
      c.eaf < 1 &&
      Number.isFinite(c.beta),
  );
  if (valid.length < 2) return null;

  const perCohort = valid.map((c) => {
    const eaf = c.eaf!;
    const heterozygosity = 2 * eaf * (1 - eaf);
    const seSq = Number.isFinite(c.se) && c.se > 0 ? c.se * c.se : 0;
    const biasCorrectedBetaSq = Math.max(0, c.beta * c.beta - seSq);
    const h2Contribution = heterozygosity * biasCorrectedBetaSq;
    return {
      datasetId: c.datasetId,
      shortName: c.shortName,
      ancestryGroup: c.ancestryGroup,
      eaf,
      beta: c.beta,
      heterozygosity,
      h2Contribution,
      _bSq: biasCorrectedBetaSq,
    };
  });

  let eafAbsSum = 0;
  let betaAbsSum = 0;
  for (let i = 0; i < perCohort.length; i += 1) {
    for (let j = i + 1; j < perCohort.length; j += 1) {
      const vi = perCohort[i].heterozygosity;
      const vj = perCohort[j].heterozygosity;
      const bi = perCohort[i]._bSq;
      const bj = perCohort[j]._bSq;
      const deltaEaf = (vj - vi) * 0.5 * (bi + bj);
      const deltaBeta = (bj - bi) * 0.5 * (vi + vj);
      eafAbsSum += Math.abs(deltaEaf);
      betaAbsSum += Math.abs(deltaBeta);
    }
  }

  const totalDispersion = eafAbsSum + betaAbsSum;
  const eafDispersionShare = totalDispersion > 0 ? eafAbsSum / totalDispersion : 0.5;
  const betaDispersionShare = totalDispersion > 0 ? betaAbsSum / totalDispersion : 0.5;

  const h2Vals = perCohort.map((p) => p.h2Contribution);
  const minH2 = Math.min(...h2Vals);
  const maxH2 = Math.max(...h2Vals);
  const h2FoldRatio = minH2 > 1e-12 ? maxH2 / minH2 : null;

  return {
    cohortCount: perCohort.length,
    perCohort: perCohort.map((p) => ({
      datasetId: p.datasetId,
      shortName: p.shortName,
      ancestryGroup: p.ancestryGroup,
      eaf: p.eaf,
      beta: p.beta,
      heterozygosity: p.heterozygosity,
      h2Contribution: p.h2Contribution,
    })),
    eafDispersionShare,
    betaDispersionShare,
    minH2,
    maxH2,
    h2FoldRatio,
  };
}

/**
 * Exact Paule-Mandel between-study variance estimator (`tau^2`) and random-effects
 * pooled estimate (`beta_RE`, `se_RE`), solving `Q(tau^2) = k - 1` via monotone
 * bracketing + bisection (exact `tau^2 = 0` when `Q(0) <= k - 1`).
 */
export function estimatePauleMandelRandomEffects(
  cohorts: readonly Pick<HeterogeneityCohortInput, "beta" | "se">[],
): { readonly tau2: number; readonly pooledBeta: number; readonly pooledSe: number } {
  const k = cohorts.length;
  const df = k - 1;
  const evalAt = (tau2: number) => {
    let sumW = 0;
    let sumWB = 0;
    for (const c of cohorts) {
      const w = 1 / (c.se * c.se + tau2);
      sumW += w;
      sumWB += w * c.beta;
    }
    const mu = sumWB / sumW;
    let q = 0;
    for (const c of cohorts) {
      const w = 1 / (c.se * c.se + tau2);
      const d = c.beta - mu;
      q += w * d * d;
    }
    return { q, mu, se: Math.sqrt(1 / sumW) };
  };

  const atZero = evalAt(0);
  if (df <= 0 || atZero.q <= df) {
    return { tau2: 0, pooledBeta: atZero.mu, pooledSe: atZero.se };
  }

  let lo = 0;
  // Start upper bracket from sample variance of betas (or 1e-4) and double until Q(hi) <= df.
  const meanY = cohorts.reduce((acc, c) => acc + c.beta, 0) / k;
  const varY = cohorts.reduce((acc, c) => acc + (c.beta - meanY) ** 2, 0) / df;
  let hi = Math.max(varY, 1e-4);
  for (let expand = 0; expand < 80; expand += 1) {
    if (evalAt(hi).q <= df) break;
    lo = hi;
    hi *= 2;
  }

  for (let iter = 0; iter < 80; iter += 1) {
    const mid = 0.5 * (lo + hi);
    const res = evalAt(mid);
    if (Math.abs(res.q - df) < 1e-12 || hi - lo <= 1e-14 * (1 + mid)) {
      return { tau2: mid, pooledBeta: res.mu, pooledSe: res.se };
    }
    if (res.q > df) lo = mid;
    else hi = mid;
  }

  const finalTau2 = 0.5 * (lo + hi);
  const finalRes = evalAt(finalTau2);
  return { tau2: finalTau2, pooledBeta: finalRes.mu, pooledSe: finalRes.se };
}

/**
 * Exact hierarchical Cochran's Q and I^2 heterogeneity partitioning
 * (`Q_total = Q_within-ancestry + Q_between-ancestry`) strictly on a zero-overlap
 * Maximal Independent Subset (MIS) sharing ONE confirmed regression scale.
 *
 * Returns `null` when fewer than 2 strictly non-overlapping cohorts are present
 * on the requested scale (never pools overlapping biobanks or mixed scales).
 */
export function computeHierarchicalHeterogeneity(
  inputs: readonly HeterogeneityCohortInput[],
  scale: ConfirmedHeterogeneityScale,
): HierarchicalHeterogeneityResult | null {
  const mis = selectMaximalIndependentSubset(inputs, scale);
  const cohorts = mis.selected;
  if (cohorts.length < 2) return null;

  // Fixed-effect inverse-variance pooled estimate across all MIS cohorts.
  let sumW = 0;
  let sumWB = 0;
  for (const c of cohorts) {
    const w = 1 / (c.se * c.se);
    sumW += w;
    sumWB += w * c.beta;
  }
  const pooledBeta = sumWB / sumW;
  const pooledSe = Math.sqrt(1 / sumW);
  const pm = estimatePauleMandelRandomEffects(cohorts);

  let qTotal = 0;
  for (const c of cohorts) {
    const w = 1 / (c.se * c.se);
    const diff = c.beta - pooledBeta;
    qTotal += w * diff * diff;
  }
  const dfTotal = cohorts.length - 1;
  const pTotal = dfTotal > 0 ? chiSqCdfUpper(qTotal, dfTotal) : null;
  const i2Total = computeI2(qTotal, dfTotal);

  // Partition Q_within / Q_between strictly across verified native single-ancestry groups
  // (European, East Asian, African, South Asian, Admixed American, Middle Eastern).
  // Disjoint "Multi-ancestry" / "Unverified" / embedded external-meta cohorts remain in
  // overall pooled Q_total and Paule-Mandel random effects, but never form a pseudo-ancestry
  // stratum in Q_between so 90%-EUR multi-ancestry studies cannot inflate I^2_between.
  const singleAncestryCohorts = cohorts.filter(isNativeSingleAncestry);
  const byAncestry = new Map<DatasetAncestryGroup, HeterogeneityCohortInput[]>();
  let singleSumW = 0;
  let singleSumWB = 0;
  for (const c of singleAncestryCohorts) {
    const w = 1 / (c.se * c.se);
    singleSumW += w;
    singleSumWB += w * c.beta;
    const list = byAncestry.get(c.ancestryGroup);
    if (list) list.push(c);
    else byAncestry.set(c.ancestryGroup, [c]);
  }
  const singlePooledBeta = singleSumW > 0 ? singleSumWB / singleSumW : pooledBeta;

  const subgroups: AncestrySubgroupHeterogeneity[] = [];
  let qWithin = 0;
  let qBetween = 0;

  for (const [ancestryGroup, members] of byAncestry.entries()) {
    let wg = 0;
    let wbg = 0;
    for (const m of members) {
      const w = 1 / (m.se * m.se);
      wg += w;
      wbg += w * m.beta;
    }
    const groupBeta = wbg / wg;
    const groupSe = Math.sqrt(1 / wg);
    let qg = 0;
    for (const m of members) {
      const w = 1 / (m.se * m.se);
      const diff = m.beta - groupBeta;
      qg += w * diff * diff;
    }
    const dfg = members.length - 1;
    qWithin += qg;
    qBetween += wg * (groupBeta - singlePooledBeta) * (groupBeta - singlePooledBeta);

    subgroups.push({
      ancestryGroup,
      cohortCount: members.length,
      datasetIds: members.map((m) => m.datasetId),
      pooledBeta: groupBeta,
      pooledSe: groupSe,
      qWithin: qg,
      dfWithin: dfg,
      pWithin: dfg > 0 ? chiSqCdfUpper(qg, dfg) : null,
      i2Within: computeI2(qg, dfg),
    });
  }

  const gCount = subgroups.length;
  const dfWithin = singleAncestryCohorts.length - gCount;
  const dfBetween = Math.max(0, gCount - 1);

  return {
    scale,
    mis,
    cohortCount: cohorts.length,
    ancestryGroupCount: gCount,
    pooledBeta,
    pooledSe,
    tau2PauleMandel: pm.tau2,
    rePooledBeta: pm.pooledBeta,
    rePooledSe: pm.pooledSe,
    qTotal,
    dfTotal,
    pTotal,
    i2Total,
    qWithin,
    dfWithin,
    pWithin: dfWithin > 0 ? chiSqCdfUpper(qWithin, dfWithin) : null,
    i2Within: computeI2(qWithin, dfWithin),
    qBetween,
    dfBetween,
    pBetween: dfBetween > 0 ? chiSqCdfUpper(qBetween, dfBetween) : null,
    i2Between: computeI2(qBetween, dfBetween),
    subgroups,
    eafVsBeta: decomposeEafVsBetaVariance(cohorts),
  };
}
