/**
 * The one text-match rule for phenotype searches: every whitespace-separated word
 * of the query must occur somewhere in the text, in any order, ignoring case.
 *
 * Matching the whole query as ONE substring (what the home search and the phenotype
 * list did) fails as soon as a reader types two words that are not adjacent in the
 * text: `anthropometry height` is not a substring of
 * `Body Height fan8_height_value Anthropometry`, though both words are in it. The
 * variant page's finder applies the same rule over its own pre-lower-cased text and
 * shares `queryTokens` with this; the rule is a superset of the old one, so a query
 * that matched before still matches.
 *
 * No words is no constraint, so a caller with an optional filter needs no special
 * case for an empty box.
 */

/** The words of a query: trimmed, lower-cased, split on whitespace, empties dropped. */
export function queryTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** What a phenotype is matched on: its name, its id and its domain. */
export function traitHaystack(trait: { traitLabel: string; trait: string; category: string | null }): string {
  return `${trait.traitLabel} ${trait.trait} ${trait.category ?? ""}`;
}

/**
 * A test for "this item's text holds every word of `query`". The query is split once, here,
 * not once per item, and a query with no words gives a test that never calls `textOf`, so an
 * empty search box costs a list no string building at all.
 */
export function wordMatcher<T>(query: string, textOf: (item: T) => string): (item: T) => boolean {
  const words = queryTokens(query);
  if (words.length === 0) return () => true;
  return (item) => {
    const text = textOf(item).toLowerCase();
    return words.every((word) => text.includes(word));
  };
}
