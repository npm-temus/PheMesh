import type { SearchParamRecord } from "@/features/visualizations-next/contracts";

export const VISUALIZATION_STABLE_SEARCH_PARAMS = [
  "trait",
  "ancestry",
  "chromosome",
  "start",
  "end",
  "afFilterPreset",
  "csq",
  "focus",
  /* Phenotype plot view (`manhattan` default, or `qq`). Allowlisted so URL
     rewrites and the `/pheno/:trait/:ancestry` redirect preserve it cleanly. */
  "plot",
  /* Selected QQ rank, as `<seriesId>:<rank>`. Kept separate from `focus`
     (which names a variant id) so a rank id is never read as a variant, and
     dropped on stratum switches via `ancestryHref`'s narrow allowlist. */
  "qqRank",
  "selected",
  "variant",
  "phenotype",
  "categories",
  "sort",
  "comparison",
] as const;

function firstValue(input: SearchParamRecord | URLSearchParams, key: string): string | undefined {
  if (input instanceof URLSearchParams) {
    return input.getAll(key)[0];
  }
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

/** Drops unknown fields and duplicate values and emits fields in allowlist order. */
export function canonicalizeVisualizationSearchParams(
  input: SearchParamRecord | URLSearchParams,
  allowlist: readonly string[] = VISUALIZATION_STABLE_SEARCH_PARAMS,
): URLSearchParams {
  const canonical = new URLSearchParams();
  for (const key of allowlist) {
    const trimmed = firstValue(input, key)?.trim();
    if (trimmed) {
      canonical.set(key, trimmed);
    }
  }
  return canonical;
}

export function buildVisualizationHref(
  pathname: string,
  input: SearchParamRecord | URLSearchParams,
  allowlist: readonly string[] = VISUALIZATION_STABLE_SEARCH_PARAMS,
): string {
  if (
    !pathname.startsWith("/") ||
    pathname.startsWith("//") ||
    pathname.includes("\\") ||
    pathname.includes("?") ||
    pathname.includes("#") ||
    /[\u0000-\u001f\u007f]/u.test(pathname)
  ) {
    throw new TypeError("pathname must be a same-origin path without a query or fragment");
  }
  const query = canonicalizeVisualizationSearchParams(input, allowlist).toString();
  return query ? `${pathname}?${query}` : pathname;
}
