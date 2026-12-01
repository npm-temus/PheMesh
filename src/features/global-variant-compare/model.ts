import { forestTickStep } from "@/features/variant-page/forest";
import { GENOME_WIDE_SIG } from "@/lib/constants";
import type { DatasetAncestryGroup } from "@/lib/datasets";
import {
  alignAssociationStats,
  applyPalindromicEafGuard,
  detectCohortOverlaps,
  evaluatePalindromicEafConsistency,
  isKogesBbjOverlapTrait,
  type AlignedAssociationStats,
  type AlleleOrientation,
  type CohortOverlapWarning,
  type EffectScaleKind,
} from "@/lib/genomics/allele-alignment";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import {
  computeHierarchicalHeterogeneity,
  type CohortOverlapPolicy,
  type HeterogeneityCohortInput,
  type HierarchicalHeterogeneityResult,
} from "@/lib/genomics/heterogeneity";
import type {
  CohortAssociationCandidate,
  CohortVariantResult,
} from "./contracts";

export type CompareSortKey = "ancestry" | "pval" | "beta" | "eaf" | "samples";
export type CompareScaleFilter = "all" | "binary" | "log_odds" | "quantitative";
export type ComparePlotMetric = "beta" | "or";
export type CompareAncestryFilter = "all" | DatasetAncestryGroup;
export type CompareBuildFilter = "all" | GenomeBuild;

export interface GlobalCompareFilters {
  readonly traitFilter: string;
  readonly ancestry: CompareAncestryFilter;
  readonly build: CompareBuildFilter;
  readonly scale: CompareScaleFilter;
  readonly metric: ComparePlotMetric;
  readonly sort: CompareSortKey;
  readonly expandStrata: boolean;
  /** Manual per-dataset override (`datasetId -> association.key`). */
  readonly overrides: Readonly<Record<string, string>>;
}

export const DEFAULT_COMPARE_FILTERS: GlobalCompareFilters = {
  traitFilter: "",
  ancestry: "all",
  build: "all",
  scale: "all",
  metric: "beta",
  sort: "ancestry",
  expandStrata: false,
  overrides: {},
};

export type PlottedBetaScale = "log_odds" | "quantitative";

/** One row in the aligned global forest plot and exact-statistics table. */
export interface AlignedForestRow {
  readonly rowId: string;
  readonly cohort: CohortVariantResult;
  readonly association: CohortAssociationCandidate;
  readonly aligned: AlignedAssociationStats;
  /** True when the row came from expanding a multi-stratum study (Local / CLSA / UKB Imaging). */
  readonly expandedStratum: boolean;
  /** How many phenotypes in this cohort matched the current trait filter. */
  readonly matchingAssociationCount: number;
  /** Ranked phenotypes matching the active trait filter (for prioritizing the per-row picker). */
  readonly matchingAssociations: readonly CohortAssociationCandidate[];
  /** True when a single-ancestry cohort row represents an embedded external-ancestry or cross-biobank meta-analysis trait. */
  readonly externalMetaTrait: boolean;
  readonly genomeWideSignificant: boolean;
  readonly nominalSignificant: boolean;
  /** Confirmed regression-scale axis partition when plotted (`log_odds` or `quantitative`); `null` when table-only/excluded. */
  readonly plotAxisScale: PlottedBetaScale | null;
  /** Plotted X-value and 95% CI in the active plot metric (`beta` or `or`). */
  readonly plotPoint: number | null;
  readonly plotCi: readonly [number, number] | null;
  /** Reason a ready row is excluded from plotting in the current metric/orientation. */
  readonly plotExclusionReason: string | null;
}

export interface ScaleAxisPartition {
  readonly scale: PlottedBetaScale;
  readonly label: string;
  readonly axisCaption: string;
  readonly rows: readonly AlignedForestRow[];
  readonly forestScale: GlobalForestScale;
  readonly positiveCount: number;
  readonly negativeCount: number;
}

export interface PartitionConcordanceSummary {
  readonly scale: PlottedBetaScale;
  readonly label: string;
  readonly plottedCount: number;
  readonly positiveCount: number;
  readonly negativeCount: number;
}

export interface UnmatchedTraitCohort {
  readonly cohort: CohortVariantResult;
  readonly totalAssociations: number;
}

export interface GlobalForestTick {
  readonly value: number;
  readonly label: string;
  /** Normalized position in [0, 1] along the forest track. */
  readonly fraction: number;
}

export interface GlobalForestScale {
  readonly metric: ComparePlotMetric;
  readonly nullValue: number;
  readonly nullFraction: number;
  readonly ticks: readonly GlobalForestTick[];
  /** Map a value (β or OR) into normalized [0, 1] track coordinates. */
  readonly fractionOf: (value: number) => number;
  /** Number of plotted points/CIs clipped to the axis bounds when winsorized for extreme outliers. */
  readonly clippedOutlierCount?: number;
}

export interface GlobalCompareSummary {
  readonly totalDatasets: number;
  readonly readyCount: number;
  readonly pendingCount: number;
  readonly notFoundCount: number;
  readonly buildMismatchCount: number;
  readonly errorCount: number;
  readonly visibleRowCount: number;
  readonly plottedRowCount: number;
  /** Unique ready cohorts with at least one plotted row in `rows` (distinct from `plottedRowCount` when strata are expanded). */
  readonly plottedCohortCount: number;
  readonly alignedCount: number;
  readonly flippedCount: number;
  readonly strandCount: number;
  readonly palindromicCount: number;
  readonly palindromicAmbiguousCount: number;
  readonly strandFlipSuspectedCount: number;
  readonly palindromicNearHalfCount: number;
  readonly incompatibleCount: number;
  readonly unplottedScaleCount: number;
  readonly genomeWideSigCount: number;
  readonly nominalSigCount: number;
  readonly positiveBetaCount: number;
  readonly negativeBetaCount: number;
  readonly partitionConcordance: readonly PartitionConcordanceSummary[];
  readonly ancestryGroups: readonly DatasetAncestryGroup[];
  readonly scalesPresent: readonly EffectScaleKind[];
  readonly mixedScales: boolean;
  readonly hasLogOddsRows: boolean;
  readonly hasBinaryUnconfirmedRows: boolean;
  readonly hasQuantitativeRows: boolean;
  readonly overlaps: readonly CohortOverlapWarning[];
  readonly eafRange: Readonly<{
    min: number;
    max: number;
    minCohort: string;
    maxCohort: string;
  }> | null;
  readonly resolvedCoordinates: Readonly<{
    grch38: string | null;
    grch37: string | null;
    rsids: readonly string[];
    genes: readonly string[];
    consequences: readonly string[];
  }>;
}

export interface SuggestedTraitChip {
  readonly label: string;
  readonly query: string;
  readonly cohortCount: number;
}

/** Curated clinical trait synonym groups so e.g. searching "diabetes" matches E4_DM2 / E11 / 250.2 / T2D transparently. */
const TRAIT_SYNONYM_GROUPS: readonly {
  readonly label: string;
  readonly query: string;
  readonly triggers: readonly string[];
  readonly terms: readonly string[];
}[] = [
  {
    label: "Diabetes",
    query: "diabetes",
    triggers: ["diabetes", "t2d", "dm2", "type 2 diabetes", "e11", "250.2"],
    terms: ["type 2 diabetes", "diabetes", "t2d", "dm2", "e4_dm2", "e11", "250.2", "nidm"],
  },
  {
    label: "Glucose / HbA1c",
    query: "glucose",
    triggers: ["glucose", "hba1c", "glycated", "glycemic", "blood sugar"],
    terms: ["glucose", "hba1c", "hemoglobin a1c", "haemoglobin a1c", "glycated", "fasting glucose", "glc"],
  },
  {
    label: "LDL cholesterol",
    query: "LDL",
    triggers: ["ldl", "low-density lipoprotein", "low density lipoprotein", "apob"],
    terms: ["ldl", "low-density lipoprotein", "low density lipoprotein", "apob", "apolipoprotein b", "ldl-c", "ldl_c"],
  },
  {
    label: "HDL cholesterol",
    query: "HDL",
    triggers: ["hdl", "high-density lipoprotein", "high density lipoprotein", "apoa1"],
    terms: ["hdl", "high-density lipoprotein", "high density lipoprotein", "apoa1", "apolipoprotein a1", "hdl-c", "hdl_c"],
  },
  {
    label: "Triglycerides",
    query: "triglycerides",
    triggers: ["triglyceride", "triglycerides", "tg"],
    terms: ["triglyceride", "triglycerides", "serum_tg", "vldl_tg"],
  },
  {
    label: "BMI / Adiposity",
    query: "BMI",
    triggers: ["bmi", "body mass index", "obesity", "adiposity", "weight"],
    terms: ["body mass index", "bmi", "obesity", "adipose", "visceral fat", "waist", "overweight"],
  },
  {
    label: "Hypertension / BP",
    query: "hypertension",
    triggers: ["hypertension", "blood pressure", "sbp", "dbp", "i10", "401"],
    terms: ["hypertension", "blood pressure", "systolic", "diastolic", "sbp", "dbp", "i10", "i9_hyptens", "401"],
  },
  {
    label: "Coronary artery disease",
    query: "coronary",
    triggers: ["cad", "coronary", "ischemic heart", "ischaemic heart", "myocardial infarction", "chd"],
    terms: ["coronary", "ischemic heart", "ischaemic heart", "myocardial infarction", "angina", "i9_chd", "i25", "411"],
  },
  {
    label: "Liver / ALT / AST",
    query: "liver",
    triggers: ["liver", "alt", "ast", "ggt", "cirrhosis", "nafld", "steatosis", "hepat"],
    terms: ["liver", "cirrhosis", "hepat", "steatosis", "nafld", "alanine aminotransferase", "aspartate aminotransferase", "alt", "ast", "ggt", "k76", "571"],
  },
  {
    label: "Alcohol / Flushing",
    query: "alcohol",
    triggers: ["alcohol", "drinking", "ethanol", "aldh"],
    terms: ["alcohol", "drinking", "ethanol", "beverage", "f5_alcoh", "317"],
  },
  {
    label: "Alzheimer / Dementia",
    query: "alzheimer",
    triggers: ["alzheimer", "dementia", "cognitive"],
    terms: ["alzheimer", "dementia", "g6_alzheimer", "g30", "290.1"],
  },
];

export const ANCESTRY_COLOR: Readonly<Record<DatasetAncestryGroup, string>> = {
  European: "#0072B2",
  "East Asian": "#882255",
  African: "#117733",
  "South Asian": "#6A3D9A",
  "Admixed American": "#B45309",
  "Multi-ancestry": "#007A66",
  "Middle Eastern": "#C45100",
  Unverified: "#596170",
};

const ANCESTRY_ORDER: Readonly<Record<DatasetAncestryGroup, number>> = {
  Unverified: 0,
  "East Asian": 1,
  European: 2,
  African: 3,
  "South Asian": 4,
  "Admixed American": 5,
  "Multi-ancestry": 6,
  "Middle Eastern": 7,
};

/** How the forest table and its SVG export name a cohort's ancestry group: the local study (Unverified) reads "Local". */
export function cohortAncestryText(group: DatasetAncestryGroup): string {
  return group === "Unverified" ? "Local" : group;
}

/** Explicit multi-character clinical stems where a leading token boundary is sufficient (e.g. `hepat` -> `hepatitis`, `hepatic`). */
const PREFIX_TRAIT_STEMS = new Set<string>([
  "hepat",
  "i9_hyptens",
  "f5_alcoh",
  "alcohol",
  "aldh",
  "alzheimer",
  "g6_alzheimer",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compile a token-boundary regular expression for a clinical trait term or acronym.
 *
 * Uses ASCII alphanumeric boundaries (`(?:^|[^a-z0-9])...(?:$|[^a-z0-9])`) rather than
 * JS `\b` so underscores, hyphens, and dots in GWAS phenocodes (`KoGES_AST`, `E4_DM2`,
 * `I9_CHD`, `LDL-C`, `401.1`) behave as token separators while embedded substrings
 * (`"ast"` in `"asthma"`, `"breast"`, `"east"`, `"thromboplastin"`, `"fasting"`) never match.
 */
function compileTraitTermRegex(term: string, prefix = false): RegExp {
  const escaped = escapeRegExp(term.trim().toLowerCase());
  return new RegExp(
    prefix ? `(?:^|[^a-z0-9])${escaped}` : `(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`,
    "i",
  );
}

/**
 * Direct query-token regex:
 * - Short tokens/acronyms (<= 4 chars, e.g. `ast`, `alt`, `cad`, `chd`, `hdl`, `ldl`, `tg`,
 *   `af`, `ra`, `ad`, `t2d`, `ckd`, `bmi`, `bp`, `sbp`, `dbp`, `hr`, `ms`, `mi`, `hf`, `pe`,
 *   `vt`, `crc`, `brc`, `prc`) require BOTH leading and trailing token boundaries.
 * - Longer words/codes (>= 5 chars, e.g. `asthma`, `breast`, `cancer`, `diabetes`, `e4_dm2`)
 *   require a leading token boundary so prefix typing and inflections work without matching
 *   interior substrings.
 */
function compileDirectTokenRegex(token: string): RegExp {
  return compileTraitTermRegex(token, token.length >= 5);
}

interface CompiledTraitSynonymGroup {
  readonly label: string;
  readonly query: string;
  readonly triggers: readonly string[];
  readonly terms: readonly string[];
  readonly triggerPatterns: readonly RegExp[];
  readonly termPatterns: readonly RegExp[];
}

const COMPILED_TRAIT_SYNONYM_GROUPS: readonly CompiledTraitSynonymGroup[] =
  TRAIT_SYNONYM_GROUPS.map((group) => ({
    ...group,
    triggerPatterns: group.triggers.map((trigger) =>
      compileTraitTermRegex(trigger, PREFIX_TRAIT_STEMS.has(trigger.trim().toLowerCase())),
    ),
    termPatterns: group.terms.map((term) =>
      compileTraitTermRegex(term, PREFIX_TRAIT_STEMS.has(term.trim().toLowerCase())),
    ),
  }));

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.]+/)
    .filter(Boolean);
}

function associationHaystack(row: CohortAssociationCandidate): string {
  return `${row.label} ${row.phenocode} ${row.category ?? ""}`.toLowerCase();
}

function matchesDirectTokens(haystack: string, tokenPatterns: readonly RegExp[]): boolean {
  if (tokenPatterns.length === 0) return true;
  return tokenPatterns.every((pattern) => pattern.test(haystack));
}

function expandSynonymPatterns(rawQuery: string): readonly RegExp[] {
  const lowered = rawQuery.trim().toLowerCase();
  if (!lowered) return [];
  const patternsByTerm = new Map<string, RegExp>();
  for (const group of COMPILED_TRAIT_SYNONYM_GROUPS) {
    if (group.triggerPatterns.some((pattern) => pattern.test(lowered))) {
      for (let i = 0; i < group.terms.length; i += 1) {
        const key = group.terms[i];
        if (!patternsByTerm.has(key)) {
          patternsByTerm.set(key, group.termPatterns[i]);
        }
      }
    }
  }
  return [...patternsByTerm.values()];
}

const META_QUERY_RE =
  /(?:^|[^a-z0-9])(?:meta|eur|european|multi|trans|suzuki|afr|african|amr|hispanic|sas|south\s+asian|global)(?:$|[^a-z0-9])/i;

const SECONDARY_MODIFIER_RE =
  /(?:^|[^a-z0-9])(?:gxe|interaction|conbination|combination|reimbursement|kela|medication|drug|insulin|insul|complication|complications|ketoacidosis|retinopathy|nephropathy|neuropathy|angiopathy|ophthalmic|renal|coma|hypoglyc\w*|gestational|pregnancy|o24|type\s*1|t1d|dm1|e4_dm1|e10|250\.1|iddm|family\s+history)(?:$|[^a-z0-9])/i;

const TYPE2_QUERY_RE = /(?:^|[^a-z0-9])(?:type\s*2|t2d|dm2|e4_dm2|e11|250\.2|nidm)(?:$|[^a-z0-9])/i;
const TYPE1_QUERY_RE = /(?:^|[^a-z0-9])(?:type\s*1|t1d|dm1|e4_dm1|e10|250\.1|iddm)(?:$|[^a-z0-9])/i;
const TYPE1_OR_GESTATIONAL_ROW_RE =
  /(?:^|[^a-z0-9])(?:type\s*1|t1d|dm1|e4_dm1|e10|250\.1|iddm|gestational|o24|pregnancy)(?:$|[^a-z0-9])/i;
const TYPE2_ROW_RE = /(?:^|[^a-z0-9])(?:type\s*2|t2d|dm2|e4_dm2|e11|250\.2|nidm)(?:$|[^a-z0-9])/i;

/**
 * Detect traits hosted inside a single-ancestry biobank portal (for example,
 * BioBank Japan's embedded Suzuki2024 European T2D meta-analysis or KoGES-BBJ
 * meta-analyses) that represent an external ancestry or cross-biobank
 * meta-analysis rather than the portal's native single-cohort GWAS.
 */
export function isExternalAncestryMetaTrait(
  cohort: Pick<CohortVariantResult, "datasetId" | "ancestryGroup">,
  row: Pick<CohortAssociationCandidate, "phenocode" | "label" | "category">,
): boolean {
  if (cohort.ancestryGroup === "Multi-ancestry" || cohort.datasetId === "estbb-ukb-nmr") {
    return false;
  }
  const labelAndCat = `${row.label} ${row.category ?? ""}`;
  const code = row.phenocode;

  if (/\bmeta[- ]?analysis\b/i.test(labelAndCat)) return true;
  if (/(?:^|_)(?:multi|trans|meta)(?:_|$)/i.test(code)) return true;
  if (/\b(?:trans[- ]?ancestry|multi[- ]?ancestry)\b/i.test(labelAndCat)) return true;

  if (cohort.ancestryGroup === "East Asian") {
    if (/\b(?:european|african|hispanic|south asian)\b/i.test(labelAndCat)) return true;
    if (/(?:^|_)(?:eur|afr|amr|sas)(?:_|$)/i.test(code)) return true;
  } else if (cohort.ancestryGroup === "European") {
    if (/\b(?:east asian|african|hispanic|south asian)\b/i.test(labelAndCat)) return true;
    if (/(?:^|_)(?:eas|afr|amr|sas)(?:_|$)/i.test(code)) return true;
  } else if (cohort.ancestryGroup === "Middle Eastern") {
    if (/\b(?:european|east asian|african|hispanic|south asian)\b/i.test(labelAndCat)) return true;
    if (/(?:^|_)(?:eur|eas|afr|amr|sas)(?:_|$)/i.test(code)) return true;
  }

  return false;
}

/**
 * The rows an explicit Type 2 or Type 1 diabetes query excludes as the contradictory subtype: Type 1 /
 * gestational rows for a Type 2 query, Type 2 rows for a Type 1 query, none for a query naming neither or
 * both. It depends on the query only, so it is decided once per filter rather than once per association.
 */
function contradictoryDiabetesRowPattern(queryLower: string): RegExp | null {
  const type2 = TYPE2_QUERY_RE.test(queryLower);
  const type1 = TYPE1_QUERY_RE.test(queryLower);
  if (type2 && !type1) return TYPE1_OR_GESTATIONAL_ROW_RE;
  if (type1 && !type2) return TYPE2_ROW_RE;
  return null;
}

/**
 * Filter and rank a cohort's associations against a free-text trait keyword.
 *
 * - For single-ancestry cohorts (e.g. BioBank Japan), native cohort traits rank
 *   ahead of embedded external-ancestry/cross-biobank meta-analyses unless the
 *   user explicitly queries for meta-analysis/external ancestry terms.
 * - Primary clinical endpoints rank ahead of reimbursement/complication/subtype/GxE
 *   variants unless the user explicitly queries for those modifiers.
 * - Explicit Type 2 / Type 1 diabetes queries exclude the contradictory subtype.
 * - Within each tier, original p-value ordering is preserved.
 */
export function filterCohortAssociations(
  associations: readonly CohortAssociationCandidate[],
  traitFilter: string,
  cohort?: Pick<CohortVariantResult, "datasetId" | "ancestryGroup">,
): CohortAssociationCandidate[] {
  const trimmed = traitFilter.trim();
  const queryLower = trimmed.toLowerCase();
  const allowExternalFirst = META_QUERY_RE.test(queryLower);
  const queryMentionsSecondary = SECONDARY_MODIFIER_RE.test(queryLower);

  const rankTier = (row: CohortAssociationCandidate, haystack: string, isDirect: boolean): number => {
    const externalPenalty =
      cohort && !allowExternalFirst && isExternalAncestryMetaTrait(cohort, row) ? 1 : 0;
    const secondaryPenalty =
      !queryMentionsSecondary && SECONDARY_MODIFIER_RE.test(haystack) ? 1 : 0;
    // Direct matches and primary clinical synonyms share the non-secondary tier,
    // with direct matches preferred over synonyms when both are primary.
    const matchPenalty = isDirect ? 0 : 1;
    return externalPenalty * 4 + secondaryPenalty * 2 + matchPenalty;
  };

  if (!trimmed) {
    if (!cohort) return [...associations];
    return associations
      .map((row, idx) => {
        const hay = associationHaystack(row);
        const externalPenalty = isExternalAncestryMetaTrait(cohort, row) ? 1 : 0;
        const gxePenalty = /(?:^|[^a-z0-9])(?:gxe|interaction|conbination)(?:$|[^a-z0-9])/i.test(hay) ? 1 : 0;
        return { row, idx, tier: externalPenalty * 2 + gxePenalty };
      })
      .sort((a, b) => a.tier - b.tier || a.idx - b.idx)
      .map((entry) => entry.row);
  }

  const tokenPatterns = tokenize(trimmed).map(compileDirectTokenRegex);
  const synonymPatterns = expandSynonymPatterns(trimmed);
  const contradictoryRow = contradictoryDiabetesRowPattern(queryLower);

  const scored: { row: CohortAssociationCandidate; tier: number; idx: number }[] = [];

  for (let idx = 0; idx < associations.length; idx += 1) {
    const row = associations[idx];
    const haystack = associationHaystack(row);
    if (contradictoryRow !== null && contradictoryRow.test(haystack)) continue;

    if (matchesDirectTokens(haystack, tokenPatterns)) {
      scored.push({ row, tier: rankTier(row, haystack, true), idx });
      continue;
    }
    if (synonymPatterns.length > 0 && synonymPatterns.some((pattern) => pattern.test(haystack))) {
      scored.push({ row, tier: rankTier(row, haystack, false), idx });
    }
  }

  scored.sort((a, b) => a.tier - b.tier || a.idx - b.idx);
  return scored.map((entry) => entry.row);
}

/** Dynamically suggest clickable cross-biobank trait chips from loaded cohort top associations. */
export function suggestTraitChips(
  cohorts: readonly CohortVariantResult[],
): SuggestedTraitChip[] {
  const ready = cohorts.filter((c) => c.status === "ready" && c.associations.length > 0);
  if (ready.length === 0) return [];
  const chips: SuggestedTraitChip[] = [];
  for (const group of COMPILED_TRAIT_SYNONYM_GROUPS) {
    let cohortCount = 0;
    let strongCount = 0;
    for (const cohort of ready) {
      const topSlice = cohort.associations.slice(0, 60);
      const hit = topSlice.find((row) => {
        const hay = associationHaystack(row);
        return group.termPatterns.some((pattern) => pattern.test(hay));
      });
      if (hit) {
        cohortCount += 1;
        if (hit.pval <= 1e-4) strongCount += 1;
      }
    }
    if (cohortCount >= 2 && strongCount >= 1) {
      chips.push({ label: group.label, query: group.query, cohortCount });
    }
  }
  return chips
    .sort((a, b) => b.cohortCount - a.cohortCount || a.label.localeCompare(b.label))
    .slice(0, 6);
}

function matchesScaleFilter(scale: EffectScaleKind, filter: CompareScaleFilter): boolean {
  if (filter === "all") return true;
  if (filter === "log_odds") return scale === "log_odds";
  if (filter === "binary") return scale === "log_odds" || scale === "binary_unconfirmed";
  return scale === "quantitative";
}

function sampleSizeOf(row: CohortAssociationCandidate): number {
  if (row.samples !== null && Number.isFinite(row.samples)) return row.samples;
  if (row.cases !== null && row.controls !== null) return row.cases + row.controls;
  return -1;
}

/**
 * Each cohort's ranked trait matches, kept with the trait filter they were ranked for. The workspace
 * replaces a cohort result object whenever it changes (stream event, retry) and never mutates one, so a
 * cohort's matches stay valid until the filter text changes: a metric, sort, scale, strata, ancestry/build
 * or override change, or another cohort arriving, reuses them instead of re-ranking up to 6,000
 * associations per cohort. Keyed weakly, so a replaced cohort's entry goes with it.
 */
const rankedMatchesByCohort = new WeakMap<
  CohortVariantResult,
  Readonly<{ traitFilter: string; matching: readonly CohortAssociationCandidate[] }>
>();

function rankedCohortMatches(
  cohort: CohortVariantResult,
  traitFilter: string,
): readonly CohortAssociationCandidate[] {
  const cached = rankedMatchesByCohort.get(cohort);
  if (cached !== undefined && cached.traitFilter === traitFilter) return cached.matching;
  const matching = filterCohortAssociations(cohort.associations, traitFilter, cohort);
  rankedMatchesByCohort.set(cohort, { traitFilter, matching });
  return matching;
}

const VERIFIED_SINGLE_ANCESTRY_GROUPS = new Set<DatasetAncestryGroup>([
  "European",
  "East Asian",
  "African",
  "South Asian",
  "Admixed American",
  "Middle Eastern",
]);

const SCALE_DISPLAY_ORDER: readonly EffectScaleKind[] = [
  "log_odds",
  "quantitative",
  "binary_unconfirmed",
  "unspecified",
];

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface PendingAlignedEntry {
  readonly cohort: CohortVariantResult;
  readonly assoc: CohortAssociationCandidate;
  readonly expanded: boolean;
  readonly matching: readonly CohortAssociationCandidate[];
  readonly externalMetaTrait: boolean;
  aligned: AlignedAssociationStats;
}

/**
 * Evaluate palindromic SNV EAF consistency across cohorts within the SAME
 * verified single-ancestry group (`European`, `East Asian`, `Middle Eastern`).
 *
 * - Never compares cohorts across distinct ancestry groups (real biological
 *   EAF shifts across ancestries are expected).
 * - Excludes embedded external-ancestry meta-analyses (`externalMetaTrait`)
 *   from native single-ancestry reference EAF estimation.
 * - With >= 3 unique cohorts in an ancestry group, uses the cohort-level
 *   median EAF as consensus anchor; with 2 unique cohorts, uses deterministic
 *   reference priority (GRCh38 > larger N > datasetId) so complementary
 *   pairs (e.g., 0.20 vs 0.80) are caught instead of averaging to 0.50.
 * - Flags `palindromicNearHalf` whenever a palindromic EAF falls inside
 *   `[0.42, 0.58]`, even for a single cohort.
 */
function applySameAncestryPalindromicEafPass(entries: readonly PendingAlignedEntry[]): void {
  // Collect one representative EAF per unique native cohort within each verified single-ancestry group.
  const byAncestry = new Map<
    DatasetAncestryGroup,
    Map<string, { datasetId: string; buildRank: number; sampleSize: number; eaf: number }>
  >();

  for (const entry of entries) {
    if (!entry.aligned.classification.palindromic || entry.aligned.classification.sign === null) continue;
    const eaf = entry.aligned.alignedAf;
    if (eaf === null || !Number.isFinite(eaf)) continue;
    if (entry.externalMetaTrait || !VERIFIED_SINGLE_ANCESTRY_GROUPS.has(entry.cohort.ancestryGroup)) continue;

    let cohortMap = byAncestry.get(entry.cohort.ancestryGroup);
    if (!cohortMap) {
      cohortMap = new Map();
      byAncestry.set(entry.cohort.ancestryGroup, cohortMap);
    }
    const existing = cohortMap.get(entry.cohort.datasetId);
    const sampleSize = sampleSizeOf(entry.assoc);
    const buildRank = entry.cohort.genomeBuild === "GRCh38" ? 0 : 1;
    if (!existing || sampleSize > existing.sampleSize) {
      cohortMap.set(entry.cohort.datasetId, {
        datasetId: entry.cohort.datasetId,
        buildRank,
        sampleSize,
        eaf,
      });
    }
  }

  // Resolve consensus reference EAF per verified ancestry group.
  const anchorByAncestry = new Map<
    DatasetAncestryGroup,
    { anchorEaf: number; referenceDatasetId: string | null }
  >();
  for (const [ancestry, cohortMap] of byAncestry.entries()) {
    const cohorts = [...cohortMap.values()];
    if (cohorts.length >= 3) {
      const med = medianOf(cohorts.map((c) => c.eaf));
      if (med !== null) {
        anchorByAncestry.set(ancestry, { anchorEaf: med, referenceDatasetId: null });
      }
    } else if (cohorts.length === 2) {
      cohorts.sort(
        (a, b) =>
          a.buildRank - b.buildRank ||
          b.sampleSize - a.sampleSize ||
          a.datasetId.localeCompare(b.datasetId),
      );
      anchorByAncestry.set(ancestry, {
        anchorEaf: cohorts[0].eaf,
        referenceDatasetId: cohorts[0].datasetId,
      });
    }
  }

  for (const entry of entries) {
    if (!entry.aligned.classification.palindromic || entry.aligned.classification.sign === null) continue;
    const cohortEaf = entry.aligned.alignedAf;
    if (cohortEaf === null || !Number.isFinite(cohortEaf)) continue;

    if (entry.externalMetaTrait || !VERIFIED_SINGLE_ANCESTRY_GROUPS.has(entry.cohort.ancestryGroup)) {
      const solo = evaluatePalindromicEafConsistency(null, cohortEaf);
      entry.aligned = applyPalindromicEafGuard(entry.aligned, solo);
      continue;
    }

    const anchorInfo = anchorByAncestry.get(entry.cohort.ancestryGroup);
    if (!anchorInfo || anchorInfo.referenceDatasetId === entry.cohort.datasetId) {
      const solo = evaluatePalindromicEafConsistency(null, cohortEaf);
      entry.aligned = applyPalindromicEafGuard(entry.aligned, solo);
      continue;
    }

    const consistency = evaluatePalindromicEafConsistency(anchorInfo.anchorEaf, cohortEaf);
    entry.aligned = applyPalindromicEafGuard(entry.aligned, consistency);
  }
}

function buildScaleAxisPartitions(
  rows: readonly AlignedForestRow[],
  metric: ComparePlotMetric,
): ScaleAxisPartition[] {
  if (metric === "or") {
    const orRows = rows.filter((row) => row.plotPoint !== null && row.plotAxisScale === "log_odds");
    if (orRows.length === 0) return [];
    let positiveCount = 0;
    let negativeCount = 0;
    for (const row of orRows) {
      if (row.aligned.alignedBeta !== null) {
        if (row.aligned.alignedBeta > 0) positiveCount += 1;
        else if (row.aligned.alignedBeta < 0) negativeCount += 1;
      }
    }
    return [
      {
        scale: "log_odds",
        label: "Logistic log-odds (Odds Ratio)",
        axisCaption: "Odds Ratio (log scale, null = 1.0)",
        rows: orRows,
        forestScale: computeGlobalForestScale(orRows, "or"),
        positiveCount,
        negativeCount,
      },
    ];
  }

  const partitions: ScaleAxisPartition[] = [];
  for (const axisScale of ["log_odds", "quantitative"] as const) {
    const partRows = rows.filter((row) => row.plotPoint !== null && row.plotAxisScale === axisScale);
    if (partRows.length === 0) continue;
    const forestScale = computeGlobalForestScale(partRows, "beta");
    const clipped = (forestScale.clippedOutlierCount ?? 0) > 0;
    let positiveCount = 0;
    let negativeCount = 0;
    for (const row of partRows) {
      if (row.aligned.alignedBeta !== null) {
        if (row.aligned.alignedBeta > 0) positiveCount += 1;
        else if (row.aligned.alignedBeta < 0) negativeCount += 1;
      }
    }
    partitions.push({
      scale: axisScale,
      label: axisScale === "log_odds" ? "Logistic log-odds β" : "Quantitative / SD β",
      axisCaption:
        axisScale === "log_odds"
          ? clipped
            ? "Logistic log-odds β (null = 0; winsorized scale)"
            : "Logistic log-odds β (null = 0)"
          : clipped
            ? "Quantitative / SD β (null = 0; winsorized scale)"
            : "Quantitative / SD β (null = 0)",
      rows: partRows,
      forestScale,
      positiveCount,
      negativeCount,
    });
  }
  return partitions;
}

/** Optional custodian-authored overlap metadata attached to a local cohort result. */
export type CohortCompareInput = CohortVariantResult & {
  readonly identityStatus?: "confirmed" | "unverified";
  readonly overlapGroups?: readonly string[];
  readonly declaredDisjointPublic?: boolean;
};

/**
 * Pick the active association(s) for each cohort, align them to `targetOrientation`,
 * apply filters/sorting, partition β axes strictly by confirmed regression scale,
 * run the same-ancestry palindromic EAF-flip guard, and compute summary guardrails.
 */
export function buildAlignedCompareModel(
  cohorts: readonly CohortCompareInput[],
  targetOrientation: AlleleOrientation | null,
  filters: GlobalCompareFilters,
  options?: { readonly displayFlipped?: boolean },
): {
  readonly rows: readonly AlignedForestRow[];
  readonly scalePartitions: readonly ScaleAxisPartition[];
  readonly misHeterogeneity: readonly HierarchicalHeterogeneityResult[];
  readonly unmatchedTraitCohorts: readonly UnmatchedTraitCohort[];
  readonly scale: GlobalForestScale;
  readonly summary: GlobalCompareSummary;
} {
  const pendingEntries: PendingAlignedEntry[] = [];
  const unmatchedTraitCohorts: UnmatchedTraitCohort[] = [];

  for (const cohort of cohorts) {
    if (cohort.status !== "ready" || !cohort.variant || cohort.associations.length === 0) {
      continue;
    }
    if (filters.ancestry !== "all" && cohort.ancestryGroup !== filters.ancestry) continue;
    if (filters.build !== "all" && cohort.genomeBuild !== filters.build) continue;

    const matching = rankedCohortMatches(cohort, filters.traitFilter);
    const overrideKey = filters.overrides[cohort.datasetId];
    const overrideRow = overrideKey
      ? cohort.associations.find((entry) => entry.key === overrideKey)
      : undefined;

    if (!overrideRow && matching.length === 0) {
      unmatchedTraitCohorts.push({
        cohort,
        totalAssociations: cohort.totalAssociations,
      });
      continue;
    }

    const primary = overrideRow ?? matching[0];
    const selectedEntries: { assoc: CohortAssociationCandidate; expanded: boolean }[] = [];

    if (filters.expandStrata && cohort.strata.length > 1) {
      const samePheno = cohort.associations.filter((entry) => entry.phenocode === primary.phenocode);
      if (samePheno.length > 1) {
        const orderByStratum = new Map(cohort.strata.map((s, idx) => [s.id, idx]));
        samePheno
          .slice()
          .sort(
            (a, b) =>
              (orderByStratum.get(a.stratumId) ?? 999) - (orderByStratum.get(b.stratumId) ?? 999),
          )
          .forEach((assoc) => selectedEntries.push({ assoc, expanded: true }));
      } else {
        selectedEntries.push({ assoc: primary, expanded: false });
      }
    } else {
      selectedEntries.push({ assoc: primary, expanded: false });
    }

    const orientation: AlleleOrientation = targetOrientation ?? {
      ref: cohort.variant.ref,
      alt: cohort.variant.alt,
    };

    for (const { assoc, expanded } of selectedEntries) {
      if (!matchesScaleFilter(assoc.effectScale, filters.scale)) continue;

      const aligned = alignAssociationStats(
        orientation,
        { ref: cohort.variant.ref, alt: cohort.variant.alt },
        {
          pval: assoc.pval,
          beta: assoc.beta,
          se: assoc.se,
          af: assoc.af,
          caseAf: assoc.caseAf,
          controlAf: assoc.controlAf,
          maf: assoc.maf,
          effectScale: assoc.effectScale,
        },
        options,
      );

      pendingEntries.push({
        cohort,
        assoc,
        expanded,
        matching,
        externalMetaTrait: isExternalAncestryMetaTrait(cohort, assoc),
        aligned,
      });
    }
  }

  // Same-ancestry palindromic EAF-flip guard before plot point derivation.
  applySameAncestryPalindromicEafPass(pendingEntries);

  const rows: AlignedForestRow[] = pendingEntries.map((entry) => {
    const { cohort, assoc, expanded, matching, externalMetaTrait, aligned } = entry;
    let plotAxisScale: PlottedBetaScale | null = null;
    let plotPoint: number | null = null;
    let plotCi: readonly [number, number] | null = null;
    let plotExclusionReason: string | null = null;

    if (aligned.classification.sign === null) {
      plotExclusionReason = aligned.classification.reason;
    } else if (filters.metric === "or") {
      if (assoc.effectScale !== "log_odds") {
        plotExclusionReason =
          assoc.effectScaleReason ??
          "Excluded from OR axis: upstream source does not confirm a logistic log-odds β scale.";
      } else if (aligned.alignedOr === null) {
        plotExclusionReason = "Effect size β not supplied by source.";
      } else {
        plotAxisScale = "log_odds";
        plotPoint = aligned.alignedOr;
        plotCi = aligned.alignedOrCi95;
      }
    } else {
      if (assoc.effectScale !== "log_odds" && assoc.effectScale !== "quantitative") {
        plotExclusionReason =
          "Excluded from shared β magnitude axis: upstream regression scale is unconfirmed (aligned direction and p-value are retained in the table).";
      } else if (aligned.alignedBeta === null) {
        plotExclusionReason = "Effect size β not supplied by source.";
      } else {
        plotAxisScale = assoc.effectScale;
        plotPoint = aligned.alignedBeta;
        plotCi = aligned.ci95;
      }
    }

    return {
      rowId: expanded ? `${cohort.datasetId}::${assoc.key}` : cohort.datasetId,
      cohort,
      association: assoc,
      aligned,
      expandedStratum: expanded,
      matchingAssociationCount: matching.length,
      matchingAssociations: matching,
      externalMetaTrait,
      genomeWideSignificant: assoc.pval <= GENOME_WIDE_SIG,
      nominalSignificant: assoc.pval <= 0.05,
      plotAxisScale,
      plotPoint,
      plotCi,
      plotExclusionReason,
    };
  });

  // Sort visible rows cleanly.
  rows.sort((a, b) => {
    switch (filters.sort) {
      case "pval":
        return a.association.pval - b.association.pval || a.cohort.datasetName.localeCompare(b.cohort.datasetName);
      case "beta": {
        const av = a.aligned.alignedBeta ?? Number.NEGATIVE_INFINITY;
        const bv = b.aligned.alignedBeta ?? Number.NEGATIVE_INFINITY;
        return bv - av || a.association.pval - b.association.pval;
      }
      case "eaf": {
        const av = a.aligned.alignedAf ?? -1;
        const bv = b.aligned.alignedAf ?? -1;
        return bv - av || a.cohort.datasetName.localeCompare(b.cohort.datasetName);
      }
      case "samples":
        return sampleSizeOf(b.association) - sampleSizeOf(a.association) || a.association.pval - b.association.pval;
      case "ancestry":
      default: {
        const ga = ANCESTRY_ORDER[a.cohort.ancestryGroup] ?? 9;
        const gb = ANCESTRY_ORDER[b.cohort.ancestryGroup] ?? 9;
        if (ga !== gb) return ga - gb;
        if (a.cohort.datasetId !== b.cohort.datasetId) {
          return a.association.pval - b.association.pval || a.cohort.datasetName.localeCompare(b.cohort.datasetName);
        }
        return a.association.stratumLabel.localeCompare(b.association.stratumLabel);
      }
    }
  });

  const scalePartitions = buildScaleAxisPartitions(rows, filters.metric);
  const misInputs: HeterogeneityCohortInput[] = rows.flatMap((row): HeterogeneityCohortInput[] => {
    if (
      row.aligned.classification.sign === null ||
      row.aligned.alignedBeta === null ||
      row.aligned.alignedSe === null ||
      !(row.aligned.alignedSe > 0) ||
      (row.association.effectScale !== "log_odds" && row.association.effectScale !== "quantitative")
    ) {
      return [];
    }
    const n = sampleSizeOf(row.association);
    const effectiveN =
      row.association.cases !== null &&
      row.association.controls !== null &&
      row.association.cases > 0 &&
      row.association.controls > 0
        ? (4 * row.association.cases * row.association.controls) /
          (row.association.cases + row.association.controls)
        : n > 0
          ? n
          : null;
    const cohortMeta = row.cohort as CohortCompareInput;
    const isLocal = row.cohort.datasetId === "local";
    const declaredOverlapGroups =
      cohortMeta.overlapGroups && cohortMeta.overlapGroups.length > 0
        ? cohortMeta.overlapGroups
        : undefined;
    const hasConfirmedLocalOverlapDeclaration =
      cohortMeta.identityStatus === "confirmed" &&
      (declaredOverlapGroups !== undefined || cohortMeta.declaredDisjointPublic === true);
    const overlapPolicy: CohortOverlapPolicy = isLocal
      ? hasConfirmedLocalOverlapDeclaration
        ? "known"
        : "unknown"
      : "known";
    return [
      {
        datasetId: row.cohort.datasetId,
        shortName: row.cohort.shortName,
        ancestryGroup: row.cohort.ancestryGroup,
        genomeBuild: row.cohort.genomeBuild,
        effectScale: row.association.effectScale,
        beta: row.aligned.alignedBeta,
        se: row.aligned.alignedSe,
        eaf: row.aligned.alignedAf,
        effectiveN,
        phenocode: row.association.phenocode,
        label: row.association.label,
        category: row.association.category,
        externalMetaTrait: row.externalMetaTrait,
        ...(declaredOverlapGroups !== undefined ? { overlapGroups: declaredOverlapGroups } : {}),
        ...(cohortMeta.declaredDisjointPublic !== undefined
          ? { declaredDisjointPublic: cohortMeta.declaredDisjointPublic }
          : {}),
        overlapPolicy,
      },
    ];
  });

  const misHeterogeneity: HierarchicalHeterogeneityResult[] = [];
  for (const confirmedScale of ["log_odds", "quantitative"] as const) {
    const res = computeHierarchicalHeterogeneity(misInputs, confirmedScale);
    if (res !== null) misHeterogeneity.push(res);
  }

  const scale =
    scalePartitions.length > 0
      ? scalePartitions[0].forestScale
      : computeGlobalForestScale(rows, filters.metric);
  const summary = buildSummary(cohorts, rows, scalePartitions);

  return { rows, scalePartitions, misHeterogeneity, unmatchedTraitCohorts, scale, summary };
}

const MIN_BETA_EXTENT = 0.1;

function formatAxisNumber(value: number): string {
  if (Math.abs(value) < 1e-12) return "0";
  const abs = Math.abs(value);
  const formatted = abs >= 10 ? abs.toFixed(0) : abs >= 1 ? Number(abs.toFixed(2)).toString() : Number(abs.toFixed(3)).toString();
  return value > 0 ? `+${formatted}` : `−${formatted}`;
}

/**
 * Shared horizontal scale for the global forest plot.
 * - `beta`: symmetric around 0 with clean outer ticks `−step, −step/2, 0, +step/2, +step`.
 * - `or`: symmetric log-odds scale centered on `OR = 1.0` with clean multiplicative ticks.
 */
export function computeGlobalForestScale(
  rows: readonly Pick<AlignedForestRow, "plotPoint" | "plotCi">[],
  metric: ComparePlotMetric,
): GlobalForestScale {
  if (metric === "or") {
    let maxLogAbs = Math.log(1.25);
    for (const row of rows) {
      if (row.plotPoint === null || !(row.plotPoint > 0)) continue;
      const bounds = row.plotCi && row.plotCi[0] > 0 && row.plotCi[1] > 0
        ? [Math.abs(Math.log(row.plotCi[0])), Math.abs(Math.log(row.plotCi[1]))]
        : [Math.abs(Math.log(row.plotPoint))];
      for (const b of bounds) {
        if (Number.isFinite(b)) maxLogAbs = Math.max(maxLogAbs, b);
      }
    }
    const presets: readonly (readonly number[])[] = [
      [0.8, 0.9, 1, 1.1, 1.25],
      [0.67, 0.8, 1, 1.25, 1.5],
      [0.5, 0.75, 1, 1.5, 2],
      [0.33, 0.5, 1, 2, 3],
      [0.25, 0.5, 1, 2, 4],
      [0.125, 0.25, 0.5, 1, 2, 4, 8],
    ];
    const picked =
      presets.find((ticks) => Math.log(ticks[ticks.length - 1]) >= maxLogAbs) ??
      [
        Math.exp(-Math.ceil(maxLogAbs)),
        Math.exp(-Math.ceil(maxLogAbs) / 2),
        1,
        Math.exp(Math.ceil(maxLogAbs) / 2),
        Math.exp(Math.ceil(maxLogAbs)),
      ];
    const outerLog = Math.max(maxLogAbs, Math.log(picked[picked.length - 1]));
    const extentLog = outerLog * 1.12;
    const fractionOf = (value: number) => {
      if (!Number.isFinite(value) || !(value > 0)) return 0.5;
      const normalized = (Math.log(value) / extentLog) * 0.5 + 0.5;
      return Math.max(0, Math.min(1, normalized));
    };
    return {
      metric: "or",
      nullValue: 1,
      nullFraction: 0.5,
      ticks: picked.map((v) => ({
        value: v,
        label: v === 1 ? "1.0" : v < 1 ? Number(v.toFixed(2)).toString() : Number(v.toFixed(2)).toString(),
        fraction: fractionOf(v),
      })),
      fractionOf,
    };
  }

  const bounds: number[] = [];
  for (const row of rows) {
    if (row.plotPoint === null || !Number.isFinite(row.plotPoint)) continue;
    const bound = row.plotCi
      ? Math.max(Math.abs(row.plotCi[0]), Math.abs(row.plotCi[1]))
      : Math.abs(row.plotPoint);
    if (Number.isFinite(bound)) bounds.push(bound);
  }
  bounds.sort((a, b) => a - b);
  let maxBound = bounds.length > 0 ? Math.max(MIN_BETA_EXTENT, bounds[bounds.length - 1]) : MIN_BETA_EXTENT;
  let clippedOutlierCount = 0;
  if (bounds.length >= 4) {
    const p80 = bounds[Math.floor((bounds.length - 1) * 0.8)];
    const median = bounds[Math.floor(bounds.length / 2)];
    const winsorCap = Math.max(MIN_BETA_EXTENT, p80 * 1.5, median * 5);
    if (maxBound > Math.max(p80 * 6, median * 8)) {
      maxBound = winsorCap;
    }
  }
  const step = forestTickStep(maxBound);
  const extent = step * 1.12;
  for (const b of bounds) {
    if (b > extent) clippedOutlierCount += 1;
  }
  const fractionOf = (value: number) => {
    if (!Number.isFinite(value)) return 0.5;
    const normalized = (value / extent) * 0.5 + 0.5;
    return Math.max(0, Math.min(1, normalized));
  };
  const tickValues = [-step, -step / 2, 0, step / 2, step];
  return {
    metric: "beta",
    nullValue: 0,
    nullFraction: 0.5,
    ticks: tickValues.map((value) => ({
      value,
      label: formatAxisNumber(value),
      fraction: fractionOf(value),
    })),
    fractionOf,
    ...(clippedOutlierCount > 0 ? { clippedOutlierCount } : {}),
  };
}

function buildSummary(
  cohorts: readonly CohortVariantResult[],
  rows: readonly AlignedForestRow[],
  scalePartitions: readonly ScaleAxisPartition[],
): GlobalCompareSummary {
  let readyCount = 0;
  let pendingCount = 0;
  let notFoundCount = 0;
  let buildMismatchCount = 0;
  let errorCount = 0;

  let grch38: string | null = null;
  let grch37: string | null = null;
  const rsidSet = new Set<string>();
  const geneSet = new Set<string>();
  const consequenceSet = new Set<string>();
  const ancestrySet = new Set<DatasetAncestryGroup>();

  for (const cohort of cohorts) {
    if (cohort.status === "ready") {
      readyCount += 1;
      ancestrySet.add(cohort.ancestryGroup);
      if (cohort.variant) {
        if (cohort.genomeBuild === "GRCh38" && !grch38) grch38 = cohort.variant.variantId;
        if (cohort.genomeBuild === "GRCh37" && !grch37) grch37 = cohort.variant.variantId;
        for (const r of cohort.variant.rsids) rsidSet.add(r);
        if (cohort.variant.geneName) geneSet.add(cohort.variant.geneName);
        if (cohort.variant.consequence) consequenceSet.add(cohort.variant.consequence);
      }
    } else if (cohort.status === "pending") {
      pendingCount += 1;
    } else if (cohort.status === "not_found") {
      notFoundCount += 1;
    } else if (cohort.status === "build_mismatch") {
      buildMismatchCount += 1;
    } else {
      errorCount += 1;
    }
  }

  let plottedRowCount = 0;
  let alignedCount = 0;
  let flippedCount = 0;
  let strandCount = 0;
  let palindromicCount = 0;
  let palindromicAmbiguousCount = 0;
  let strandFlipSuspectedCount = 0;
  let palindromicNearHalfCount = 0;
  let incompatibleCount = 0;
  let unplottedScaleCount = 0;
  let genomeWideSigCount = 0;
  let nominalSigCount = 0;
  let positiveBetaCount = 0;
  let negativeBetaCount = 0;
  const scaleSet = new Set<EffectScaleKind>();
  const plottedDatasetIds = new Set<string>();

  let minEaf = Infinity;
  let maxEaf = -Infinity;
  let minCohort = "";
  let maxCohort = "";

  for (const row of rows) {
    const status = row.aligned.classification.status;
    if (status === "aligned") alignedCount += 1;
    else if (status === "flipped") flippedCount += 1;
    else if (status === "strand_flipped" || status === "strand_and_allele_flipped") strandCount += 1;
    else if (status === "palindromic_ambiguous") palindromicAmbiguousCount += 1;
    else if (status === "palindromic_strand_flip_suspected") strandFlipSuspectedCount += 1;
    else if (status === "incompatible") incompatibleCount += 1;

    if (row.aligned.classification.palindromic) palindromicCount += 1;
    if (row.aligned.classification.palindromicNearHalf) palindromicNearHalfCount += 1;
    if (row.genomeWideSignificant) genomeWideSigCount += 1;
    if (row.nominalSignificant) nominalSigCount += 1;

    if (row.aligned.classification.sign !== null) {
      scaleSet.add(row.association.effectScale);
    }

    if (row.plotPoint !== null) {
      plottedRowCount += 1;
      plottedDatasetIds.add(row.cohort.datasetId);
      if (row.aligned.alignedBeta !== null) {
        if (row.aligned.alignedBeta > 0) positiveBetaCount += 1;
        else if (row.aligned.alignedBeta < 0) negativeBetaCount += 1;
      }
    } else if (
      row.aligned.classification.sign !== null &&
      (row.association.effectScale === "binary_unconfirmed" ||
        row.association.effectScale === "unspecified")
    ) {
      unplottedScaleCount += 1;
    }

    if (row.aligned.alignedAf !== null) {
      if (row.aligned.alignedAf < minEaf) {
        minEaf = row.aligned.alignedAf;
        minCohort = row.cohort.shortName;
      }
      if (row.aligned.alignedAf > maxEaf) {
        maxEaf = row.aligned.alignedAf;
        maxCohort = row.cohort.shortName;
      }
    }
  }

  const scalesPresent = SCALE_DISPLAY_ORDER.filter((s) => scaleSet.has(s));
  const hasLogOddsRows = rows.some(
    (row) => row.association.effectScale === "log_odds" && row.aligned.alignedOr !== null,
  );
  const hasBinaryUnconfirmedRows = rows.some(
    (row) => row.association.effectScale === "binary_unconfirmed",
  );
  const hasQuantitativeRows = rows.some(
    (row) => row.association.effectScale === "quantitative",
  );

  const bbjExternalMeta = rows.some(
    (row) => row.plotPoint !== null && row.cohort.datasetId === "bbj" && row.externalMetaTrait,
  );
  const plottedKogesRows = rows.filter(
    (row) => row.plotPoint !== null && row.cohort.datasetId === "koges",
  );
  const kogesBbjMeta =
    plottedKogesRows.length > 0
      ? plottedKogesRows.some((row) =>
          isKogesBbjOverlapTrait(
            row.association.phenocode,
            row.association.label,
            row.association.category,
          ),
        )
      : undefined;

  const partitionConcordance: PartitionConcordanceSummary[] = scalePartitions.map((part) => ({
    scale: part.scale,
    label: part.label,
    plottedCount: part.rows.length,
    positiveCount: part.positiveCount,
    negativeCount: part.negativeCount,
  }));

  return {
    totalDatasets: cohorts.length,
    readyCount,
    pendingCount,
    notFoundCount,
    buildMismatchCount,
    errorCount,
    visibleRowCount: rows.length,
    plottedRowCount,
    plottedCohortCount: plottedDatasetIds.size,
    alignedCount,
    flippedCount,
    strandCount,
    palindromicCount,
    palindromicAmbiguousCount,
    strandFlipSuspectedCount,
    palindromicNearHalfCount,
    incompatibleCount,
    unplottedScaleCount,
    genomeWideSigCount,
    nominalSigCount,
    positiveBetaCount,
    negativeBetaCount,
    partitionConcordance,
    ancestryGroups: [...ancestrySet].sort((a, b) => (ANCESTRY_ORDER[a] ?? 9) - (ANCESTRY_ORDER[b] ?? 9)),
    scalesPresent,
    mixedScales: scalesPresent.length > 1,
    hasLogOddsRows,
    hasBinaryUnconfirmedRows,
    hasQuantitativeRows,
    overlaps: detectCohortOverlaps(plottedDatasetIds, { bbjExternalMeta, kogesBbjMeta }),
    eafRange:
      Number.isFinite(minEaf) && Number.isFinite(maxEaf)
        ? { min: minEaf, max: maxEaf, minCohort, maxCohort }
        : null,
    resolvedCoordinates: {
      grch38,
      grch37,
      rsids: [...rsidSet].slice(0, 6),
      genes: [...geneSet].slice(0, 4),
      consequences: [...consequenceSet].slice(0, 3),
    },
  };
}
