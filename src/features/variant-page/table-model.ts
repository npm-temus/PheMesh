import type { FamilyView } from "@/features/variant-page/family";
import type { Ancestry } from "@/lib/ancestry";
import { queryTokens } from "@/lib/search-text";

/**
 * "p" ranks by the strongest result in ANY ancestry, "anc:<ancestry>" by that
 * ancestry's own p-value (phenotypes it did not test go last), and the rest are
 * what they say. There is no "category" sort: the category order IS the plot's
 * x order, and the table's job is to answer "which results matter", not to repeat it.
 */
export type SortKey = "p" | "effect" | "name" | `anc:${Ancestry}`;

export const PAGE_SIZES = [25, 50, 100] as const;

export type TableFilter = Readonly<{
  query: string;
  /** A category NAME (not an index, which is only meaningful inside one family); "" is all of them. */
  category: string;
  significantOnly: boolean;
  sort: SortKey;
}>;

export const EMPTY_FILTER: TableFilter = Object.freeze({
  query: "",
  category: "",
  significantOnly: false,
  sort: "p",
});

const collator = new Intl.Collator("en", { numeric: true });

/** Narrows an arbitrary `<select>` value, so a stray string can never become the sort. */
export function isSortKey(value: string, view: Pick<FamilyView, "ancestries">): value is SortKey {
  if (value === "p" || value === "effect" || value === "name") return true;
  return value.startsWith("anc:") && view.ancestries.some((info) => info.id === value.slice(4));
}

/** The ancestry a sort is by, or null when it ranks across all of them. */
export function sortAncestry(sort: SortKey): Ancestry | null {
  return sort.startsWith("anc:") ? (sort.slice(4) as Ancestry) : null;
}

function effectMagnitude(view: FamilyView, t: number): number {
  let magnitude = -1;
  for (const columns of view.cols) {
    const beta = Math.abs(columns.beta[t]);
    if (beta === beta && beta > magnitude) magnitude = beta;
  }
  return magnitude;
}

/**
 * The table's rows as phenotype positions, filtered then ordered.
 *
 * "Strongest in any ancestry" is the default because the old table's
 * category-then-label order buried the headline result.
 */
export function filterAndSort(view: FamilyView, filter: TableFilter): Int32Array {
  const tokens = queryTokens(filter.query);
  const category = view.categories.find((candidate) => candidate.name === filter.category)?.index ?? -1;
  const ancestry = sortAncestry(filter.sort);
  const panel = ancestry === null
    ? -1
    : (view.panelOf[view.ancestries.findIndex((info) => info.id === ancestry)] ?? -1);
  const useRanked = filter.sort === "p" || (ancestry !== null && panel < 0);
  const base = useRanked
    ? view.ranked
    : Int32Array.from({ length: view.n }, (_, t) => t);
  const kept = base.filter((t) => (
    (category < 0 || view.categoryOf[t] === category) &&
    (!filter.significantOnly || view.sig[t] === 1) &&
    tokens.every((token) => view.haystack[t].includes(token))
  ));
  if (filter.sort === "effect") {
    const magnitudes = new Float64Array(view.n);
    for (let i = 0; i < kept.length; i += 1) {
      const t = kept[i];
      magnitudes[t] = effectMagnitude(view, t);
    }
    return kept.sort((a, b) => (magnitudes[b] - magnitudes[a]) || a - b);
  }
  if (filter.sort === "name") {
    return kept.sort((a, b) => collator.compare(view.label[a], view.label[b]) || a - b);
  }
  if (ancestry !== null && panel >= 0) {
    const p = view.cols[panel].p;
    // NaN (not tested in this ancestry) sorts last; `isNaN` as a number is 1 for those.
    return kept.sort((a, b) => (Number(Number.isNaN(p[a])) - Number(Number.isNaN(p[b]))) || (p[a] - p[b]) || a - b);
  }
  return kept;
}

export type TablePage = Readonly<{
  page: number;
  pages: number;
  start: number;
  rows: Int32Array;
  total: number;
}>;

export function paginate(ordered: Int32Array, requestedPage: number, pageSize: number): TablePage {
  const total = ordered.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, requestedPage), pages);
  const start = (page - 1) * pageSize;
  return { page, pages, start, rows: ordered.subarray(start, start + pageSize), total };
}

/** One-line description of the active filters, or null when none is active. */
export function describeFilters(filter: TableFilter): string | null {
  const bits: string[] = [];
  if (filter.category !== "") bits.push("1 category");
  const query = filter.query.trim();
  if (query) bits.push(`“${query}”`);
  if (filter.significantOnly) bits.push("significant only");
  return bits.length > 0 ? `Filtered by ${bits.join(" · ")}` : null;
}
