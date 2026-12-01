"use client";

import { Check, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { DatasetAncestryGroup } from "@/lib/datasets";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import styles from "./global-search.module.css";

type AncestryFilter = "all" | Exclude<DatasetAncestryGroup, "Unverified">;
type BuildFilter = "all" | GenomeBuild;

export interface AncestryFilterCount {
  ancestry: Exclude<DatasetAncestryGroup, "Unverified">;
  count: number;
}

export interface ResultsToolbarProps {
  totalCount: number;
  grch38Count: number;
  grch37Count: number;
  ancestryCounts: readonly AncestryFilterCount[];
  children: ReactNode;
}

interface LiveCounts {
  found: number;
  visible: number;
}

/**
 * Client-side filter wrapper around the streaming search results table.
 * Toggles CSS visibility via `data-filter-*` attributes on the wrapper so
 * React Server Component Suspense boundaries stream untouched with zero
 * hydration mismatches or blocking.
 */
export function ResultsToolbar({
  totalCount,
  grch38Count,
  grch37Count,
  ancestryCounts,
  children,
}: ResultsToolbarProps) {
  const [matchesOnly, setMatchesOnly] = useState(false);
  const [build, setBuild] = useState<BuildFilter>("all");
  const [ancestry, setAncestry] = useState<AncestryFilter>("all");
  const [liveCounts, setLiveCounts] = useState<LiveCounts | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const hasActiveFilter = matchesOnly || build !== "all" || ancestry !== "all";

  const recomputeCounts = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const rows = root.querySelectorAll<HTMLTableRowElement>("tbody tr[data-dataset-row]");
    let found = 0;
    let visible = 0;
    for (const row of rows) {
      const status = row.querySelector("[data-result-status]")?.getAttribute("data-result-status") ?? "pending";
      if (status === "found") found += 1;

      const ancestryMatch = ancestry === "all" || row.dataset.ancestry === ancestry;
      const buildMatch = build === "all" || row.dataset.build === build;
      const statusMatch = !matchesOnly || status === "found" || status === "pending";
      if (ancestryMatch && buildMatch && statusMatch) visible += 1;
    }
    setLiveCounts((prev) =>
      prev && prev.found === found && prev.visible === visible ? prev : { found, visible },
    );
  }, [ancestry, build, matchesOnly]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    recomputeCounts();
    const observer = new MutationObserver(() => recomputeCounts());
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-result-status"],
    });
    return () => observer.disconnect();
  }, [recomputeCounts]);

  function resetFilters() {
    setMatchesOnly(false);
    setBuild("all");
    setAncestry("all");
  }

  const showEmptyNotice = hasActiveFilter && liveCounts !== null && liveCounts.visible === 0;

  return (
    <div
      ref={rootRef}
      className={styles.resultsFilterRoot}
      data-filter-matches={matchesOnly ? "true" : "false"}
      data-filter-build={build}
      data-filter-ancestry={ancestry}
      data-empty-results={showEmptyNotice ? "true" : "false"}
    >
      <div className={styles.resultsFilterBar}>
        <div className={styles.filterBar} role="group" aria-label="Filter search results">
          <button
            type="button"
            aria-pressed={!hasActiveFilter}
            className={styles.filterPill}
            onClick={resetFilters}
          >
            <span>All</span>{" "}
            <span className={styles.filterCount}>{totalCount}</span>
          </button>

          <button
            type="button"
            aria-pressed={matchesOnly}
            className={styles.filterPill}
            onClick={() => setMatchesOnly((current) => !current)}
          >
            <Check size={12} strokeWidth={2.2} aria-hidden="true" />
            <span>Matches only</span>
            {liveCounts !== null ? (
              <>
                {" "}
                <span className={styles.filterCount}>{liveCounts.found}</span>
              </>
            ) : null}
          </button>

          {grch38Count > 0 || grch37Count > 0 ? (
            <span aria-hidden="true" className={styles.filterDivider} />
          ) : null}

          {grch38Count > 0 ? (
            <button
              type="button"
              aria-pressed={build === "GRCh38"}
              className={`${styles.filterPill} ${styles.filterPillMono}`}
              onClick={() => setBuild((current) => (current === "GRCh38" ? "all" : "GRCh38"))}
            >
              <span>GRCh38</span>{" "}
              <span className={styles.filterCount}>{grch38Count}</span>
            </button>
          ) : null}

          {grch37Count > 0 ? (
            <button
              type="button"
              aria-pressed={build === "GRCh37"}
              className={`${styles.filterPill} ${styles.filterPillMono}`}
              onClick={() => setBuild((current) => (current === "GRCh37" ? "all" : "GRCh37"))}
            >
              <span>GRCh37</span>{" "}
              <span className={styles.filterCount}>{grch37Count}</span>
            </button>
          ) : null}

          {ancestryCounts.length > 0 ? (
            <span aria-hidden="true" className={styles.filterDivider} />
          ) : null}

          {ancestryCounts.map((option) => (
            <button
              key={option.ancestry}
              type="button"
              aria-pressed={ancestry === option.ancestry}
              className={styles.filterPill}
              onClick={() =>
                setAncestry((current) => (current === option.ancestry ? "all" : option.ancestry))
              }
            >
              <span>{option.ancestry}</span>{" "}
              <span className={styles.filterCount}>{option.count}</span>
            </button>
          ))}
        </div>

        {hasActiveFilter ? (
          <div className={styles.resultsFilterMeta}>
            {liveCounts !== null ? (
              <span
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className={styles.resultsFilteredCount}
              >
                Showing <strong>{liveCounts.visible}</strong> of <strong>{totalCount}</strong>
              </span>
            ) : null}
            <button type="button" onClick={resetFilters} className={styles.inlineResetBtn}>
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset</span>
            </button>
          </div>
        ) : liveCounts !== null ? (
          <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            Showing all {totalCount} datasets
          </span>
        ) : null}
      </div>

      {children}

      {showEmptyNotice ? (
        <div className={styles.emptyResultsBanner}>
          <p>No datasets match the active result filters.</p>
          <button type="button" onClick={resetFilters} className={styles.resetFilterBtn}>
            <RotateCcw size={13} aria-hidden="true" />
            <span>Reset filters</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
