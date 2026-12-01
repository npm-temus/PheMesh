import type { AncestryInfo } from "@/lib/ancestry";
import type { PhewasStat, PhewasTraitRow } from "@/lib/pheweb/phewas";

/**
 * The variant page's wire format: every (trait x ancestry) result for ONE
 * variant, in columns.
 *
 * The page filters, sorts, searches and hovers on the client, so the whole
 * variant has to cross the server/client boundary -- 10,000 traits at the
 * scale this site is built for. Raw `PhewasTraitRow`s wrap every stratum's
 * stats per trait in objects; a column per field carries the same
 * information in roughly a third of the bytes before compression.
 *
 * Numbers are shipped EXACTLY as supplied, never rounded: a p-value of
 * 9.75e-253 must survive the trip, and the server validated it before it was
 * allowed onto the wire (see `encodeVariantPayload`).
 *
 * The payload names its own strata (`ancestries`) instead of leaning on a list
 * both ends happen to share. The columns are positional, so a reader that
 * disagreed with the server about the order would put every p-value under the
 * wrong ancestry's name and nothing would look broken. v2 removed v1's fixed
 * list of four; v3 also preserves supplied sample sizes and annotations.
 */

export const VARIANT_PAYLOAD_VERSION = 3;

export type NullableColumn = readonly (number | null)[];

export type VariantDatasetPayload = Readonly<{
  version: typeof VARIANT_PAYLOAD_VERSION;
  /** Distinct category names, in first-seen order. */
  categories: readonly string[];
  /** One entry per trait; every column below is the same length. */
  traits: readonly string[];
  /** `null` when the supplied label is absent, i.e. the trait code IS the label. */
  labels: readonly (string | null)[];
  /** Index into `categories`, or -1 when the source supplied no category. */
  category: readonly number[];
  /** Optional columns are omitted only when every value is missing. */
  genes?: readonly (string | null)[];
  consequences?: readonly (string | null)[];
  /**
   * The release's strata in registry order, with how to present each. Slot `s` of
   * `p`, `beta`, `se`, `af` and `maf` below is `ancestries[s]`.
   */
  ancestries: readonly AncestryInfo[];
  /** One column per ancestry slot, in `ancestries` order. */
  p: readonly NullableColumn[];
  beta: readonly NullableColumn[];
  se: readonly NullableColumn[];
  af: readonly NullableColumn[];
  maf: readonly NullableColumn[];
  numSamples?: readonly NullableColumn[];
  numCases?: readonly NullableColumn[];
  numControls?: readonly NullableColumn[];
  /** Distinct non-empty source test labels across supplied results, in first-seen order. */
  sourceTests?: readonly string[];
  /** Index into `sourceTests` per ancestry slot and trait, or -1 when absent. */
  sourceTest?: readonly (readonly number[])[];
}>;

const STAT_FIELDS = ["pval", "beta", "se", "af", "maf", "num_samples", "num_cases", "num_controls"] as const satisfies readonly (keyof PhewasStat)[];

function checkedFinite(value: number | null, field: string): number | null {
  if (value !== null && !Number.isFinite(value)) {
    throw new TypeError(`${field} must be null or finite`);
  }
  return value;
}

function checkedCount(value: number | null | undefined, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${field} must be null or a nonnegative safe integer`);
  }
  return value;
}

function hasAnyValue(columns: readonly NullableColumn[]): boolean {
  return columns.some((column) => column.some((value) => value !== null));
}

/**
 * Validates every cell of every ancestry -- not only the active family's, which
 * is all `buildPhewasExactFamily` ever checks -- because the client will
 * switch between all of them without a second round trip to the server.
 */
export function encodeVariantPayload(
  rows: readonly PhewasTraitRow[],
  ancestries: readonly AncestryInfo[],
): VariantDatasetPayload {
  const seen = new Set<string>();
  const categories: string[] = [];
  const categoryIndex = new Map<string, number>();
  const traits: string[] = [];
  const labels: (string | null)[] = [];
  const category: number[] = [];
  const genes: (string | null)[] = [];
  const consequences: (string | null)[] = [];
  const sourceTests: string[] = [];
  const sourceTestIndex = new Map<string, number>();
  const sourceTestCols: number[][] = ancestries.map(() => []);
  const columns = Object.fromEntries(
    STAT_FIELDS.map((field) => [field, ancestries.map(() => [] as (number | null)[])]),
  ) as Record<(typeof STAT_FIELDS)[number], (number | null)[][]>;

  for (const row of rows) {
    if (seen.has(row.trait)) throw new TypeError(`PheWAS source contains duplicate trait ${row.trait}`);
    seen.add(row.trait);
    traits.push(row.trait);
    genes.push(row.gene_name);
    consequences.push(row.consequence);
    const label = row.trait_label?.trim();
    labels.push(label && label !== row.trait ? label : null);
    const name = row.category?.trim();
    if (name) {
      let index = categoryIndex.get(name);
      if (index === undefined) {
        index = categories.length;
        categories.push(name);
        categoryIndex.set(name, index);
      }
      category.push(index);
    } else {
      category.push(-1);
    }
    ancestries.forEach(({ id: ancestry }, slot) => {
      const stat = row.stats[ancestry];
      if (stat === undefined) throw new TypeError(`${row.trait} has no stats for ${ancestry}`);
      const p = checkedFinite(stat.pval, `${row.trait}/${ancestry} p-value`);
      if (p !== null && (p < 0 || p > 1)) {
        throw new TypeError(`${row.trait}/${ancestry} p-value must be between zero and one; received ${p}`);
      }
      const se = checkedFinite(stat.se, `${row.trait}/${ancestry} se`);
      if (se !== null && se < 0) {
        throw new TypeError(`${row.trait}/${ancestry} se must be non-negative; received ${se}`);
      }
      const numSamples = checkedCount(stat.num_samples, `${row.trait}/${ancestry} num_samples`);
      const numCases = checkedCount(stat.num_cases, `${row.trait}/${ancestry} num_cases`);
      const numControls = checkedCount(stat.num_controls, `${row.trait}/${ancestry} num_controls`);
      columns.pval[slot].push(p);
      columns.beta[slot].push(checkedFinite(stat.beta, `${row.trait}/${ancestry} beta`));
      columns.se[slot].push(se);
      columns.af[slot].push(checkedFinite(stat.af, `${row.trait}/${ancestry} af`));
      columns.maf[slot].push(checkedFinite(stat.maf, `${row.trait}/${ancestry} maf`));
      columns.num_samples[slot].push(numSamples);
      columns.num_cases[slot].push(numCases);
      columns.num_controls[slot].push(numControls);
      const rawTest = stat.sourceTest?.trim() || "";
      if (rawTest) {
        let testIdx = sourceTestIndex.get(rawTest);
        if (testIdx === undefined) {
          testIdx = sourceTests.length;
          sourceTests.push(rawTest);
          sourceTestIndex.set(rawTest, testIdx);
        }
        sourceTestCols[slot].push(testIdx);
      } else {
        sourceTestCols[slot].push(-1);
      }
    });
  }

  return {
    version: VARIANT_PAYLOAD_VERSION,
    categories,
    traits,
    labels,
    category,
    ...(genes.some((value) => value !== null) ? { genes } : {}),
    ...(consequences.some((value) => value !== null) ? { consequences } : {}),
    ancestries,
    p: columns.pval,
    beta: columns.beta,
    se: columns.se,
    af: columns.af,
    maf: columns.maf,
    ...(hasAnyValue(columns.num_samples) ? { numSamples: columns.num_samples } : {}),
    ...(hasAnyValue(columns.num_cases) ? { numCases: columns.num_cases } : {}),
    ...(hasAnyValue(columns.num_controls) ? { numControls: columns.num_controls } : {}),
    ...(sourceTests.length > 0 ? { sourceTests, sourceTest: sourceTestCols } : {}),
  };
}

/**
 * Back to the row shape `buildPhewasExactFamily` consumes, so the family,
 * threshold and ordering rules stay defined in exactly one place
 * (`phewas/view-model.ts`) instead of being re-derived from the columns. The
 * strata come back beside the rows because the rows' `stats` are keyed by them.
 */
export function decodeVariantPayload(
  payload: VariantDatasetPayload,
): Readonly<{ rows: PhewasTraitRow[]; ancestries: readonly AncestryInfo[] }> {
  if (payload.version !== VARIANT_PAYLOAD_VERSION) {
    throw new TypeError(`Unsupported variant payload version ${String(payload.version)}`);
  }
  const { ancestries } = payload;
  const rows = payload.traits.map((trait, index) => {
    const stats = Object.fromEntries(ancestries.map(({ id: ancestry }, slot) => {
      const testIdx = payload.sourceTest?.[slot]?.[index] ?? -1;
      const sourceTest = testIdx >= 0 ? payload.sourceTests?.[testIdx] : undefined;
      const stat: PhewasStat = {
        pval: payload.p[slot]?.[index] ?? null,
        beta: payload.beta[slot]?.[index] ?? null,
        se: payload.se[slot]?.[index] ?? null,
        af: payload.af[slot]?.[index] ?? null,
        maf: payload.maf[slot]?.[index] ?? null,
        num_samples: payload.numSamples?.[slot]?.[index] ?? null,
        ...(payload.numCases ? { num_cases: payload.numCases[slot]?.[index] ?? null } : {}),
        ...(payload.numControls ? { num_controls: payload.numControls[slot]?.[index] ?? null } : {}),
        ...(sourceTest !== undefined ? { sourceTest } : {}),
      };
      return [ancestry, stat];
    })) as PhewasTraitRow["stats"];
    const categoryIndex = payload.category[index] ?? -1;
    return {
      trait,
      trait_label: payload.labels[index] ?? null,
      category: categoryIndex >= 0 ? payload.categories[categoryIndex] ?? null : null,
      gene_name: payload.genes?.[index] ?? null,
      consequence: payload.consequences?.[index] ?? null,
      num_ancestries_tested: ancestries.reduce(
        (count, _ancestry, slot) => count + Number((payload.p[slot]?.[index] ?? null) !== null),
        0,
      ),
      stats,
    };
  });
  return { rows, ancestries };
}
