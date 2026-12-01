import type { FamilyView } from "@/features/variant-page/family";
import { queryTokens } from "@/lib/search-text";

/** How many matches the finder lists; the count of the rest is reported, not rendered. */
export const FIND_LIMIT = 8;

export type FindResult = Readonly<{
  /** The best `FIND_LIMIT` matches, as phenotype positions. */
  hits: readonly number[];
  /** Every match, so the reader is told when the list is a sample. */
  total: number;
}>;

/**
 * Phenotypes whose label, code or category contain every word typed, significant
 * ones first and then strongest p: someone typing "blood" wants the blood result
 * that matters before the ones that do not. Ties keep plot order.
 */
export function findPhenotypes(view: FamilyView, query: string): FindResult {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return { hits: [], total: 0 };
  const matches: number[] = [];
  for (let t = 0; t < view.n; t += 1) {
    const haystack = view.haystack[t];
    if (tokens.every((token) => haystack.includes(token))) matches.push(t);
  }
  matches.sort((a, b) => (view.sig[b] - view.sig[a]) || (view.best[a] - view.best[b]) || a - b);
  return { hits: matches.slice(0, FIND_LIMIT), total: matches.length };
}
