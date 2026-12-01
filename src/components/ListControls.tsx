"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { useCallback } from "react";
import SearchBar from "@/components/SearchBar";
import type { SuggestionKind } from "@/lib/search-kinds";
import { cn, focusRing } from "@/lib/utils";

export interface SortOption {
  key: string;
  label: string;
  defaultOrder: string;
}

interface ListControlsProps {
  q: string;
  sortBy: string;
  page: number;
  total: number;
  limit: number;
  /** Sort buttons to offer (differs between genes and phenotypes). */
  sortOptions: readonly SortOption[];
  /** Plural noun for the result count ("genes" / "phenotypes"). */
  entityNoun: string;
  /** Singular entity type used to scope autocomplete suggestions. */
  searchEntityType: SuggestionKind;
  searchPlaceholder?: string;
  searchSuggestions?: boolean;
}

/**
 * Shared search + sort + result-count bar for the gene and phenotype browse
 * lists. Both drive sorting/pagination through the URL; this rewrites the query
 * string while preserving sidebar facets seeded from the live params.
 */
export default function ListControls({
  q,
  sortBy,
  page,
  total,
  limit,
  sortOptions,
  entityNoun,
  searchEntityType,
  searchPlaceholder,
  searchSuggestions = true,
}: ListControlsProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const buildUrl = useCallback(
    (
      overrides: Partial<{
        q: string;
        sortBy: string;
        page: number;
      }>
    ) => {
      // Seed from the live query string so sidebar facets survive.
      const params = new URLSearchParams(searchParams.toString());
      const merged = { q, sortBy, page: String(page), ...overrides };
      const set = (k: string, v: string | number, dflt: string) => {
        const s = String(v ?? "");
        if (!s || s === dflt) params.delete(k);
        else params.set(k, s);
      };
      set("q", merged.q, "");
      set("sortBy", merged.sortBy, "best_pval");
      params.delete("sortOrder");
      set("page", merged.page, "1");
      const qs = params.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [q, sortBy, page, pathname, searchParams]
  );

  // Free-text search updates this browse page. Selecting a scoped suggestion
  // navigates straight to the matching detail page.
  const handleSearch = useCallback(
    (query: string) => {
      router.replace(buildUrl({ q: query, page: 1 }), { scroll: false });
    },
    [router, buildUrl]
  );

  // Each sort key has ONE direction, fixed server-side (queries.ts PHENO_SORT:
  // best_pval/trait ASC, num_peaks/num_samples DESC), and the page never reads
  // `sortOrder` back. Clicking the active key therefore used to flip a query
  // parameter that changed nothing while flipping the arrow glyph, so "Most
  // loci" advertised ascending over a descending list. Re-selecting the active
  // key is now a no-op and the arrow reports the direction actually in force.
  const handleSortClick = (key: string) => {
    if (key === sortBy) return;
    router.replace(buildUrl({ sortBy: key, page: 1 }), { scroll: false });
  };

  const start = total === 0 ? 0 : (page - 1) * limit + 1;
  const end = Math.min(page * limit, total);

  return (
    <div className="mb-3 flex flex-col gap-3">
      <SearchBar
        placeholder={searchPlaceholder ?? `Search ${entityNoun}…`}
        initialQuery={q}
        onSearch={handleSearch}
        suggestionScope={searchEntityType}
        suggestionsEnabled={searchSuggestions}
      />

      {/* Sort + result count */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-heading text-[11px] font-bold uppercase tracking-[0.06em] text-[#525866]">
            Sort:
          </span>
          <div className="inline-flex flex-wrap items-center gap-0.5 rounded-[6px] border border-[#e2e4e8] bg-[#f8f9fb] p-0.5">
            {sortOptions.map(({ key, label, defaultOrder }) => {
              const active = sortBy === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleSortClick(key)}
                  aria-pressed={active}
                  className={cn(
                    "cursor-pointer rounded-[4px] px-2.5 py-1 text-xs transition-colors",
                    active
                      ? "bg-[#584199] font-semibold text-white shadow-xs"
                      : "font-medium text-foreground/75 hover:bg-white hover:text-foreground",
                    focusRing,
                  )}
                >
                  {label}
                  {active && (
                    <span className="ml-1" aria-hidden="true">
                      {defaultOrder === "asc" ? "\u2191" : "\u2193"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <p role="status" className="text-[13px] tabular-nums text-muted-foreground">
          {total === 0 ? (
            "No results"
          ) : (
            <>
              Showing <span className="font-semibold text-foreground">{start}-{end}</span> of{" "}
              <span className="font-semibold text-foreground">{total.toLocaleString("en-US")}</span> {entityNoun}
            </>
          )}
        </p>
      </div>
    </div>
  );
}
