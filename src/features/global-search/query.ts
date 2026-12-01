import { ALL_DATASETS_PATH } from "@/lib/datasets";

const MIN_QUERY_LENGTH = 2;
export const MAX_QUERY_LENGTH = 128;

/** Shared validation for form submissions and direct URL visits. */
export function searchQuery(raw: string | undefined): { text: string } | { problem: "empty" | "short" | "long" } {
  const text = (raw ?? "").trim();
  if (text.length === 0) return { problem: "empty" };
  if (text.length < MIN_QUERY_LENGTH) return { problem: "short" };
  if (text.length > MAX_QUERY_LENGTH) return { problem: "long" };
  return { text };
}

/** What the search box and the page say about a query that is too short or too long. */
export function searchQueryError(problem: "short" | "long"): string {
  return problem === "short"
    ? `Type at least ${MIN_QUERY_LENGTH} characters.`
    : `A search can be at most ${MAX_QUERY_LENGTH} characters.`;
}

/** The all-datasets search page for a query. Client-safe, so the search box and the site nav build it too. */
export function globalSearchHref(text: string): string {
  return `${ALL_DATASETS_PATH}?${new URLSearchParams({ q: text })}`;
}
