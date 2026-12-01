"use client";

import Link from "next/link";
import { ArrowRight, Info, RotateCcw, Search, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  datasetFilterCounts,
  type DatasetAncestryGroup,
} from "@/lib/datasets";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { buildBadgeClass } from "./badges";
import { DatasetIdentity, SourceLink } from "./dataset-identity";
import { isNumericFigure, type DirectoryItem } from "./format";
import styles from "./global-search.module.css";

type AncestryFilter = "all" | Exclude<DatasetAncestryGroup, "Unverified">;
type BuildFilter = "all" | GenomeBuild;

function CoverageCell({ value, label }: { value: string; label: string }) {
  const kindClass = isNumericFigure(value) ? styles.figureNumeric : styles.figureQualitative;
  return (
    <td className={`${styles.cell} ${styles.directoryFigure} ${kindClass}`} data-label={label}>
      {value}
    </td>
  );
}

function DirectoryRow({ item }: { item: DirectoryItem }) {
  return (
    <tr id={`dataset-${item.id}`} className={styles.directoryRow}>
      <th scope="row" className={styles.cell}>
        <DatasetIdentity dataset={item} href={item.href} />
      </th>
      <td className={`${styles.cell} ${styles.sourceCell}`} data-label="Source">
        <div className={styles.source}>
          {item.source === "public" && item.sourceUrl ? (
            <SourceLink url={item.sourceUrl} label={item.sourceLabel} />
          ) : (
            <span className={styles.sourceLocal}>{item.sourceLabel}</span>
          )}
          <div className={styles.sourceMeta}>{item.sourceFacts}</div>
        </div>
      </td>
      <td className={`${styles.cell} ${styles.buildCell}`} data-label="Build">
        <span className={buildBadgeClass(item.genomeBuild)}>{item.genomeBuild ?? "Not reported"}</span>
      </td>
      <CoverageCell value={item.coverage.phenotypes} label="Phenotypes" />
      <CoverageCell value={item.coverage.variants} label="Variants" />
      <CoverageCell value={item.coverage.participants} label="Participants" />
      <td className={`${styles.cell} ${styles.actionCell}`}>
        <Link
          href={item.href}
          prefetch={false}
          className={styles.actionLink}
          aria-label={`Explore ${item.name}`}
        >
          <span>Explore</span>
          <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
        </Link>
      </td>
    </tr>
  );
}

/**
 * Interactive dataset directory with ancestry, genome build, and instant text filters.
 * Uses only local React state (no next/navigation hooks) so SSR and tests render all datasets seamlessly.
 */
export function DirectorySection({ items }: { items: readonly DirectoryItem[] }) {
  const [ancestry, setAncestry] = useState<AncestryFilter>("all");
  const [build, setBuild] = useState<BuildFilter>("all");
  const [query, setQuery] = useState("");
  const filterInputId = useId();

  const { grch38Count, grch37Count, ancestryCounts: ancestryOptions } = useMemo(
    () => datasetFilterCounts(items),
    [items],
  );

  const normalizedQuery = query.trim().toLowerCase();
  const hasActivePillFilter = ancestry !== "all" || build !== "all";
  const hasAnyFilter = hasActivePillFilter || normalizedQuery.length > 0;

  const visibleItems = useMemo(() => {
    return items.filter((item) => {
      if (ancestry !== "all" && item.ancestryGroup !== ancestry) return false;
      if (build !== "all" && item.genomeBuild !== build) return false;
      if (normalizedQuery) {
        const haystack = [
          item.name,
          item.shortName,
          item.id,
          item.ancestryGroup,
          item.modality,
          item.apiLabel,
          item.genomeBuild ?? "",
          item.sourceLabel,
          item.description,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    });
  }, [items, ancestry, build, normalizedQuery]);

  const activeLabels = [
    ancestry !== "all" ? ancestry : null,
    build !== "all" ? build : null,
    normalizedQuery ? `“${query.trim()}”` : null,
  ].filter(Boolean);

  function resetAllFilters() {
    setAncestry("all");
    setBuild("all");
    setQuery("");
  }

  return (
    <>
      <div className={styles.resultsHeading}>
        <div className={styles.resultsTitle}>
          <h2 id="dataset-results-title">Dataset directory</h2>
        </div>
        <p className={styles.summary} role="status" aria-live="polite" aria-atomic="true">
          {!hasAnyFilter ? (
            <><strong>{items.length}</strong> datasets · Choose a study or search them all</>
          ) : (
            <>
              Showing <strong>{visibleItems.length}</strong> of <strong>{items.length}</strong> datasets
              {activeLabels.length > 0 ? ` · ${activeLabels.join(" · ")}` : null}
            </>
          )}
        </p>
      </div>

      <div className={styles.directoryToolbar}>
        <div className={styles.directoryControlsRow}>
          <div className={styles.filterBar} role="group" aria-label="Filter datasets">
            <button
              type="button"
              aria-pressed={!hasActivePillFilter}
              className={styles.filterPill}
              onClick={() => {
                setAncestry("all");
                setBuild("all");
              }}
            >
              <span>All</span>{" "}
              <span className={styles.filterCount}>{items.length}</span>
            </button>

            {ancestryOptions.map((option) => (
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
          </div>

          <div className={styles.directorySearchWrap}>
            <label htmlFor={filterInputId} className="sr-only">
              Filter datasets by name, ancestry, or modality
            </label>
            <Search size={14} strokeWidth={1.8} aria-hidden="true" className={styles.directorySearchIcon} />
            <input
              id={filterInputId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter cohorts…"
              autoComplete="off"
              spellCheck={false}
              className={styles.directorySearchInput}
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear directory filter"
                className={styles.directorySearchClear}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        <div className={styles.directoryMetaRow}>
          <div className={styles.context}>
            <Info size={14} aria-hidden="true" />
            <p>Explore each study’s ancestry, modality, coverage, and genome build across all configured datasets.</p>
          </div>
          {hasAnyFilter ? (
            <button type="button" onClick={resetAllFilters} className={styles.inlineResetBtn}>
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset filters</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className={styles.tableFrame} role="region" aria-label="Datasets">
        <table className={`${styles.table} ${styles.directoryTable}`}>
          <caption className="sr-only">The datasets PheMesh serves</caption>
          <colgroup>
            <col className={styles.directoryStudy} />
            <col className={styles.directorySource} />
            <col className={styles.directoryBuild} />
            <col className={styles.directoryFigureCol} />
            <col className={styles.directoryFigureCol} />
            <col className={styles.directoryFigureCol} />
            <col className={styles.directoryActionCol} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Dataset</th>
              <th scope="col">Source</th>
              <th scope="col">Build</th>
              <th scope="col" className={styles.figureHeader}>Phenotypes</th>
              <th scope="col" className={styles.figureHeader}>Variants</th>
              <th scope="col" className={styles.figureHeader}>Participants</th>
              <th scope="col" className={styles.directoryActionCol}><span className="sr-only">Action</span></th>
            </tr>
          </thead>
          <tbody>
            {visibleItems.length > 0 ? (
              visibleItems.map((item) => <DirectoryRow key={item.id} item={item} />)
            ) : (
              <tr>
                <td colSpan={7} className={styles.emptyFilter}>
                  <p>No datasets match the active filters.</p>
                  <button type="button" onClick={resetAllFilters} className={styles.resetFilterBtn}>
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>Reset filters</span>
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
