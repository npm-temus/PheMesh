import { chromRank, normalizeChrom } from "@/lib/constants";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { PhewebTopHit } from "@/lib/pheweb/catalog";
import { isPValueUnderflow, TYPOGRAPHIC_MINUS } from "@/lib/pvalues";
import { wordMatcher } from "@/lib/search-text";
import { formatCategoryLabel } from "@/lib/utils";
import { formatFreq, hasPositiveSe, NO_VALUE } from "@/features/variant-page/format";

export { NO_VALUE };

/** Extended MHC coordinates (chr6) by genome assembly. */
export const MHC_WINDOWS = {
  GRCh38: { chrom: "6", start: 25_000_000, end: 35_000_000 },
  GRCh37: { chrom: "6", start: 25_000_000, end: 34_000_000 },
} as const;

export type MhcWindow = Readonly<{
  chrom: "6";
  start: number;
  end: number;
}>;

export const TOP_HITS_SORT_KEYS = [
  "pval",
  "effect",
  "sig",
  "af",
  "position",
  "gene",
  "phenotype",
] as const;

export type TopHitsSortKey = (typeof TOP_HITS_SORT_KEYS)[number];

export const TOP_HITS_SORT_LABEL: Record<TopHitsSortKey, string> = {
  pval: "Strongest P-value",
  effect: "Largest |Effect|",
  sig: "Most sig. in locus",
  af: "Highest AF",
  position: "Genomic position",
  gene: "Nearest gene A-Z",
  phenotype: "Phenotype A-Z",
};

export const TOP_HITS_PAGE_SIZES = [25, 50, 100] as const;
export type TopHitsPageSize = (typeof TOP_HITS_PAGE_SIZES)[number];
export const DEFAULT_TOP_HITS_PAGE_SIZE: TopHitsPageSize = 25;

export type TopHitsFilter = Readonly<{
  query: string;
  ancestry: string;
  category: string;
  chrom: string;
  uniqueVariants: boolean;
  excludeMhc: boolean;
  sort: TopHitsSortKey;
}>;

export const DEFAULT_TOP_HITS_FILTER: TopHitsFilter = Object.freeze({
  query: "",
  ancestry: "",
  category: "",
  chrom: "",
  uniqueVariants: false,
  excludeMhc: false,
  sort: "pval",
});

export type SeUnavailableReason = "underflow" | "invalid" | null;
export type EffectDirection = "up" | "down" | "zero" | "missing";

export type SeUnavailableOptions = Readonly<{
  /**
   * True when the dataset supplies standard errors on other rows, so an
   * omitted (`null`/`undefined`) SE on an underflowed p-value (`p < 10^-300`)
   * with a supplied effect estimate is classified as `"underflow"`.
   */
  expectSe?: boolean;
  /** Optional effect estimate; when provided with `expectSe`, requires finite `beta` for omitted-SE underflow classification. */
  beta?: number | null;
}>;

export type TopHitEffectFormatOptions = Readonly<{
  /** True when the dataset supplies standard errors on other rows (`summary.hasValidSe`). */
  expectSe?: boolean;
}>;

export type FormattedTopHitEffect = Readonly<{
  betaText: string;
  seText: string | null;
  seUnavailableReason: SeUnavailableReason;
  direction: EffectDirection;
}>;

export interface TopHitRow extends PhewebTopHit {
  /** Number of additional rows sharing this `variantId` collapsed into this row (0 when uncollapsed). */
  readonly collapsedCount: number;
  /** Distinct additional trait labels collapsed into this row (excluding this row's `traitLabel`). */
  readonly collapsedTraits: readonly string[];
  /** Total filtered rows sharing this `variantId` (`1 + collapsedCount`). */
  readonly variantHitCount: number;
}

export type TopHitsPage = Readonly<{
  page: number;
  pages: number;
  start: number;
  rows: readonly TopHitRow[];
  total: number;
}>;

export type TopHitsFacetCount = Readonly<{
  name: string;
  count: number;
}>;

export type TopHitsAncestryCount = Readonly<{
  id: string;
  count: number;
}>;

export type TopHitsSummary = Readonly<{
  loaded: number;
  total: number;
  truncated: boolean;
  uniqueVariants: number;
  uniquePhenotypes: number;
  strongestPval: number | null;
  hasValidSe: boolean;
  hasUnderflowSe: boolean;
  mhcCount: number;
  categories: readonly TopHitsFacetCount[];
  chromosomes: readonly TopHitsFacetCount[];
  ancestriesPresent: readonly TopHitsAncestryCount[];
}>;

/**
 * Pinned English numeric collator so sorting is independent of the user's
 * browser locale and orders gene numbers naturally (e.g. ADCY2 before ADCY10).
 */
const TEXT_COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/**
 * Built once: `Number#toLocaleString("en-US")` constructs a formatter on every call, and
 * `topHitSearchText` runs once per hit on every keystroke in the search box. ECMA-402 defines
 * toLocaleString as exactly this formatter's `format`, so the text is unchanged.
 */
const POSITION_FORMAT = new Intl.NumberFormat("en-US");

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function isTopHitsSortKey(value: string): value is TopHitsSortKey {
  return (TOP_HITS_SORT_KEYS as readonly string[]).includes(value);
}

export function isTopHitsPageSize(value: number): value is TopHitsPageSize {
  return (TOP_HITS_PAGE_SIZES as readonly number[]).includes(value);
}

/** True when any filter constraint (excluding sort order) is active. */
export function hasActiveTopHitsFilters(filter: TopHitsFilter): boolean {
  return (
    filter.query.trim() !== "" ||
    filter.ancestry !== "" ||
    filter.category !== "" ||
    filter.chrom !== "" ||
    filter.uniqueVariants ||
    filter.excludeMhc
  );
}

/** True when a standard error is a finite strictly positive number: the variant page's rule. */
export const isValidSe = hasPositiveSe;

/**
 * True when an upstream model (e.g. SAIGE) emitted a non-positive standard error
 * (`se <= 0`) alongside an underflowed p-value (`p < 10^-300`).
 */
export function isUnderflowSe(
  se: number | null | undefined,
  pval: number | null | undefined,
): boolean {
  return (
    se !== null &&
    se !== undefined &&
    Number.isFinite(se) &&
    se <= 0 &&
    typeof pval === "number" &&
    isPValueUnderflow(pval)
  );
}

/** Explains why a standard error cannot be displayed or exported as a positive number. */
export function getSeUnavailableReason(
  se: number | null | undefined,
  pval: number | null | undefined,
  options?: SeUnavailableOptions,
): SeUnavailableReason {
  if (isValidSe(se)) return null;
  if (isUnderflowSe(se, pval)) return "underflow";
  if (se !== null && se !== undefined && !Number.isNaN(se)) return "invalid";
  if (
    options?.expectSe &&
    (se === null || se === undefined) &&
    typeof pval === "number" &&
    isPValueUnderflow(pval) &&
    (options.beta === undefined || (options.beta !== null && Number.isFinite(options.beta)))
  ) {
    return "underflow";
  }
  return null;
}

function formatMagnitude(abs: number): string {
  return abs < 1e-3
    ? abs.toExponential(1).replace("e-", `e${TYPOGRAPHIC_MINUS}`)
    : abs.toFixed(3);
}

/**
 * Structured effect-size and standard-error formatting for Top Hits tables.
 *
 * Uses a true typographic minus (`−`, U+2212), switches to scientific notation
 * below `1e-3` so tiny non-zero effects/SEs never round to `0.000`, and refuses
 * to render statistically impossible `se <= 0` values as `(0.000)`.
 *
 * Pass `{ expectSe: summary.hasValidSe }` when rendering a dataset that supplies
 * standard errors so rows where an upstream normalizer already stripped `se = 0`
 * to `null` on underflowed p-values (`p < 10^-300`) still report `"underflow"`.
 */
export function formatTopHitEffect(
  beta: number | null | undefined,
  se: number | null | undefined,
  pval?: number | null,
  options?: TopHitEffectFormatOptions,
): FormattedTopHitEffect {
  let betaText: string;
  let direction: EffectDirection;
  if (beta === null || beta === undefined || !Number.isFinite(beta)) {
    betaText = NO_VALUE;
    direction = "missing";
  } else if (beta === 0) {
    betaText = "0.000";
    direction = "zero";
  } else if (beta > 0) {
    betaText = `+${formatMagnitude(beta)}`;
    direction = "up";
  } else {
    betaText = `${TYPOGRAPHIC_MINUS}${formatMagnitude(Math.abs(beta))}`;
    direction = "down";
  }

  const seUnavailableReason = getSeUnavailableReason(se, pval, {
    expectSe: options?.expectSe,
    beta: beta ?? null,
  });
  const seText = isValidSe(se) ? formatMagnitude(se) : null;

  return { betaText, seText, seUnavailableReason, direction };
}

/** Allele frequency without rounding rare variants to `0.000`, with a typographic minus: the variant page's rule. */
export function formatTopHitAf(af: number | null | undefined): string {
  return formatFreq(af);
}

/** Extended MHC coordinate window for the supplied build (defaults to GRCh38 when unspecified). */
export function mhcWindowForBuild(genomeBuild?: GenomeBuild | null): MhcWindow {
  return genomeBuild === "GRCh37" ? MHC_WINDOWS.GRCh37 : MHC_WINDOWS.GRCh38;
}

/** True when a hit falls inside the extended MHC region on chromosome 6. */
export function isInMhc(
  hit: Pick<PhewebTopHit, "chrom" | "pos">,
  genomeBuild?: GenomeBuild | null,
): boolean {
  const window = mhcWindowForBuild(genomeBuild);
  return normalizeChrom(hit.chrom) === window.chrom && hit.pos >= window.start && hit.pos <= window.end;
}

/** Deterministic strength-first comparator: lowest p-value, then genomic order, trait, ancestry, variantId. */
export function compareTopHitsByStrength(a: PhewebTopHit, b: PhewebTopHit): number {
  const aP = Number.isFinite(a.pval) ? a.pval : Number.POSITIVE_INFINITY;
  const bP = Number.isFinite(b.pval) ? b.pval : Number.POSITIVE_INFINITY;
  return (
    aP - bP ||
    chromRank(normalizeChrom(a.chrom)) - chromRank(normalizeChrom(b.chrom)) ||
    a.pos - b.pos ||
    compareCodeUnits(a.trait, b.trait) ||
    compareCodeUnits(a.ancestry, b.ancestry) ||
    compareCodeUnits(a.variantId, b.variantId)
  );
}

/** Genomic-position comparator: chromosome order, then base position, then strength tie-break. */
export function compareTopHitsByPosition(a: PhewebTopHit, b: PhewebTopHit): number {
  return (
    chromRank(normalizeChrom(a.chrom)) - chromRank(normalizeChrom(b.chrom)) ||
    a.pos - b.pos ||
    compareTopHitsByStrength(a, b)
  );
}

/** Haystack string searched by `filterAndSortTopHits` across identifiers, genes, phenotypes, and categories. */
export function topHitSearchText(hit: PhewebTopHit): string {
  const posWithCommas = POSITION_FORMAT.format(hit.pos);
  const chrom = normalizeChrom(hit.chrom);
  const categoryFormatted = hit.category ? formatCategoryLabel(hit.category) : "";
  return [
    hit.variantId,
    `${chrom}:${hit.pos}`,
    `chr${chrom}:${hit.pos}`,
    `${chrom}:${posWithCommas}`,
    `chr${chrom}:${posWithCommas}`,
    `${chrom}-${hit.pos}-${hit.ref}-${hit.alt}`,
    `${hit.ref}/${hit.alt}`,
    hit.rsids.join(" "),
    hit.nearestGenes.join(" "),
    hit.traitLabel,
    hit.trait,
    hit.phenocode,
    hit.category ?? "",
    categoryFormatted,
  ].join(" ");
}

function compareDescNullable(a: number | null, b: number | null): number {
  const aValid = typeof a === "number" && Number.isFinite(a);
  const bValid = typeof b === "number" && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return b - a;
}

function collapseToUniqueVariants(hits: readonly PhewebTopHit[]): TopHitRow[] {
  const groups = new Map<string, PhewebTopHit[]>();
  for (const hit of hits) {
    const group = groups.get(hit.variantId);
    if (group) group.push(hit);
    else groups.set(hit.variantId, [hit]);
  }
  const collapsed: TopHitRow[] = [];
  for (const group of groups.values()) {
    const ordered = group.length > 1 ? [...group].sort(compareTopHitsByStrength) : group;
    const [winner, ...rest] = ordered;
    const seenTraits = new Set<string>([winner.traitLabel]);
    const collapsedTraits: string[] = [];
    for (const other of rest) {
      if (!seenTraits.has(other.traitLabel)) {
        seenTraits.add(other.traitLabel);
        collapsedTraits.push(other.traitLabel);
      }
    }
    collapsed.push({
      ...winner,
      collapsedCount: rest.length,
      collapsedTraits,
      variantHitCount: ordered.length,
    });
  }
  return collapsed;
}

function wrapHit(hit: PhewebTopHit): TopHitRow {
  return {
    ...hit,
    collapsedCount: 0,
    collapsedTraits: [],
    variantHitCount: 1,
  };
}

/**
 * Filter, optionally deduplicate by `variantId`, and stably sort top hits.
 *
 * Missing sort values (beta, sig-in-locus, AF, nearest genes) always sort last,
 * while genuine zeros remain ahead of missing values.
 */
export function filterAndSortTopHits(
  hits: readonly PhewebTopHit[],
  filter: TopHitsFilter,
  genomeBuild?: GenomeBuild | null,
): TopHitRow[] {
  const matchesQuery = wordMatcher(filter.query, topHitSearchText);
  const targetChrom = filter.chrom !== "" ? normalizeChrom(filter.chrom) : "";

  const filtered = hits.filter((hit) => {
    if (filter.ancestry !== "" && hit.ancestry !== filter.ancestry) return false;
    if (filter.category !== "" && hit.category !== filter.category) return false;
    if (targetChrom !== "" && normalizeChrom(hit.chrom) !== targetChrom) return false;
    if (filter.excludeMhc && isInMhc(hit, genomeBuild)) return false;
    return matchesQuery(hit);
  });

  const rows: TopHitRow[] = filter.uniqueVariants
    ? collapseToUniqueVariants(filtered)
    : filtered.map(wrapHit);

  switch (filter.sort) {
    case "effect":
      rows.sort(
        (a, b) =>
          compareDescNullable(
            a.beta !== null && Number.isFinite(a.beta) ? Math.abs(a.beta) : null,
            b.beta !== null && Number.isFinite(b.beta) ? Math.abs(b.beta) : null,
          ) || compareTopHitsByStrength(a, b),
      );
      break;
    case "sig":
      rows.sort(
        (a, b) =>
          compareDescNullable(a.numSignificantInPeak, b.numSignificantInPeak) ||
          compareTopHitsByStrength(a, b),
      );
      break;
    case "af":
      rows.sort((a, b) => compareDescNullable(a.af, b.af) || compareTopHitsByStrength(a, b));
      break;
    case "position":
      rows.sort(compareTopHitsByPosition);
      break;
    case "gene":
      rows.sort((a, b) => {
        const aGene = a.nearestGenes.join(",");
        const bGene = b.nearestGenes.join(",");
        if (aGene === "" && bGene === "") return compareTopHitsByStrength(a, b);
        if (aGene === "") return 1;
        if (bGene === "") return -1;
        return TEXT_COLLATOR.compare(aGene, bGene) || compareTopHitsByStrength(a, b);
      });
      break;
    case "phenotype":
      rows.sort(
        (a, b) =>
          TEXT_COLLATOR.compare(a.traitLabel, b.traitLabel) ||
          compareTopHitsByStrength(a, b),
      );
      break;
    case "pval":
    default:
      rows.sort(compareTopHitsByStrength);
      break;
  }

  return rows;
}

/** Slice sorted top-hit rows into a 1-indexed page, clamping out-of-range page numbers. */
export function paginateTopHits(
  rows: readonly TopHitRow[],
  requestedPage: number,
  pageSize: number = DEFAULT_TOP_HITS_PAGE_SIZE,
): TopHitsPage {
  const safeSize =
    Number.isFinite(pageSize) && pageSize > 0 ? Math.trunc(pageSize) : DEFAULT_TOP_HITS_PAGE_SIZE;
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 1;
  const page = Math.min(Math.max(1, safePage), pages);
  const start = (page - 1) * safeSize;
  return {
    page,
    pages,
    start,
    rows: rows.slice(start, start + safeSize),
    total,
  };
}

/**
 * Aggregate headline metrics and facet counts over the loaded top hits for KPI
 * cards, dropdown filters, and methodological disclosures.
 */
export function summarizeTopHits(
  hits: readonly PhewebTopHit[],
  total: number = hits.length,
  genomeBuild?: GenomeBuild | null,
  ancestryOrder?: readonly string[],
): TopHitsSummary {
  const variantIds = new Set<string>();
  const traits = new Set<string>();
  const categoryCounts = new Map<string, number>();
  const chromCounts = new Map<string, number>();
  const ancestryCounts = new Map<string, number>();

  let strongestPval: number | null = null;
  let hasValidSe = false;
  let hasExplicitUnderflowSe = false;
  let hasOmittedUnderflowSe = false;
  let mhcCount = 0;

  for (const hit of hits) {
    variantIds.add(hit.variantId);
    traits.add(hit.trait);

    if (Number.isFinite(hit.pval) && (strongestPval === null || hit.pval < strongestPval)) {
      strongestPval = hit.pval;
    }
    if (!hasValidSe && isValidSe(hit.se)) {
      hasValidSe = true;
    }
    if (!hasExplicitUnderflowSe && isUnderflowSe(hit.se, hit.pval)) {
      hasExplicitUnderflowSe = true;
    }
    if (
      !hasOmittedUnderflowSe &&
      (hit.se === null || hit.se === undefined) &&
      hit.beta !== null &&
      Number.isFinite(hit.beta) &&
      isPValueUnderflow(hit.pval)
    ) {
      hasOmittedUnderflowSe = true;
    }
    if (isInMhc(hit, genomeBuild)) {
      mhcCount += 1;
    }
    if (hit.category !== null && hit.category.trim() !== "") {
      categoryCounts.set(hit.category, (categoryCounts.get(hit.category) ?? 0) + 1);
    }
    const chrom = normalizeChrom(hit.chrom);
    chromCounts.set(chrom, (chromCounts.get(chrom) ?? 0) + 1);
    ancestryCounts.set(hit.ancestry, (ancestryCounts.get(hit.ancestry) ?? 0) + 1);
  }

  const hasUnderflowSe = hasExplicitUnderflowSe || (hasValidSe && hasOmittedUnderflowSe);

  const categories: TopHitsFacetCount[] = [...categoryCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort(
      (a, b) =>
        TEXT_COLLATOR.compare(formatCategoryLabel(a.name), formatCategoryLabel(b.name)) ||
        compareCodeUnits(a.name, b.name),
    );

  const chromosomes: TopHitsFacetCount[] = [...chromCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort(
      (a, b) => chromRank(a.name) - chromRank(b.name) || compareCodeUnits(a.name, b.name),
    );

  const orderIndex = ancestryOrder
    ? new Map(ancestryOrder.map((id, index) => [id, index]))
    : null;
  const ancestriesPresent: TopHitsAncestryCount[] = [...ancestryCounts.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => {
      if (!orderIndex) return 0;
      const aRank = orderIndex.get(a.id) ?? orderIndex.size;
      const bRank = orderIndex.get(b.id) ?? orderIndex.size;
      return aRank - bRank || compareCodeUnits(a.id, b.id);
    });

  const effectiveTotal = Number.isFinite(total) ? Math.max(total, hits.length) : hits.length;

  return {
    loaded: hits.length,
    total: effectiveTotal,
    truncated: effectiveTotal > hits.length,
    uniqueVariants: variantIds.size,
    uniquePhenotypes: traits.size,
    strongestPval,
    hasValidSe,
    hasUnderflowSe,
    mhcCount,
    categories,
    chromosomes,
    ancestriesPresent,
  };
}

/** One-line description of the active filters for the filter strip, or null when none is active. */
export function describeTopHitsFilters(
  filter: TopHitsFilter,
  ancestryLabelFn: (id: string) => string = (id) => id,
): string | null {
  const bits: string[] = [];
  const query = filter.query.trim();
  if (query) bits.push(`“${query}”`);
  if (filter.category !== "") bits.push(formatCategoryLabel(filter.category));
  if (filter.ancestry !== "") bits.push(ancestryLabelFn(filter.ancestry));
  if (filter.chrom !== "") bits.push(`chr${normalizeChrom(filter.chrom)}`);
  if (filter.uniqueVariants) bits.push("unique variants");
  if (filter.excludeMhc) bits.push("excluding MHC");
  return bits.length > 0 ? `Filtered by ${bits.join(" · ")}` : null;
}
