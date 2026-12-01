/**
 * What a search suggestion can be, in one place.
 *
 * The server (`pheweb/autocomplete.ts`), the route that validates `?scope=` and the
 * search box all need this list, and it used to be spelled out in each of them: a
 * kind added to one and not the others is a `?scope=` that answers 400, or a row
 * the box routes to `/pheno/` because nothing named it. This is a leaf module, with
 * no `server-only` and no data access, so the client can import it and a test can
 * mock `autocomplete.ts` without losing it.
 */
export const SUGGESTION_KINDS = ["trait", "gene", "variant", "domain", "locus"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export function isSuggestionKind(value: string): value is SuggestionKind {
  return (SUGGESTION_KINDS as readonly string[]).includes(value);
}

/** One row of the dropdown, before the route renames its fields for the wire. */
export interface Suggestion {
  kind: SuggestionKind;
  /** What the destination is keyed on: a trait id, gene symbol, variant id, domain name, or `<trait>|<window>` for a locus. */
  value: string;
  label: string;
  extra: string | null;
  /**
   * Where the row goes, when the server decides it (`domain`, `locus`). The other
   * kinds carry none: the box routes them from `kind` and `value`.
   */
  href?: string;
}

/**
 * A `Suggestion` as the route sends it and the search box reads it: `kind` is `type`
 * and `extra` is `sublabel`. Both ends use this one type, so a field added to the wire
 * cannot be added on one side and forgotten on the other.
 */
export interface WireSuggestion {
  type: SuggestionKind;
  value: string;
  label: string;
  sublabel: string | null;
  href?: string;
}
