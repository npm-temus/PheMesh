"use client";

import { useDeferredValue, useMemo, useState } from "react";
import Link from "@/components/DatasetLink";
import { useExportsEnabled } from "@/components/ExportsEnabledProvider";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CrosshairIcon,
  DownloadIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  ROW_AF,
  ROW_BETA,
  ROW_GENE,
  ROW_P,
  ROW_RSID,
  ROW_SE,
  keyOfRow,
  variantIdOf,
  type RegionRow,
} from "@/features/regional-page/contracts";
import { LD_REFERENCE_COLOR, ldColor } from "@/features/regional-page/ld";
import { geneRegionHref } from "@/features/regional-page/links";
import {
  PAGE_SIZES,
  buildRegionTableCsv,
  countSignificant,
  defaultSortDirection,
  filterAndSortRegionIndices,
  isUnderflowedSe,
  labelOfRow,
  orderedIndices,
  pageOf,
  type PageSize,
  type TableOrder,
  type TableSort,
  type TableSortColumn,
} from "@/features/regional-page/model";
import { variantHref } from "@/features/phenotype-page/links";
import { SELECTED_ROW } from "@/features/variant-page/controls";
import { formatBeta, formatCount, formatFreq, formatSe } from "@/features/variant-page/format";
import { PValueText } from "@/features/variant-page/p-value-text";
import { isGenomeWideSignificant, type Ancestry } from "@/lib/constants";
import { isPValueUnderflow } from "@/lib/pvalues";
import { cn, focusRing } from "@/lib/utils";

const select =
  "min-h-11 appearance-none rounded-[6px] border border-[#e2e4e8] bg-white pl-3 pr-8 text-[13px] font-semibold sm:min-h-[36px]";
const head = "px-3.5 py-2 text-xs font-semibold text-[#4b5563]";
const cell = "border-t border-[#eceef2] px-3.5 py-2 align-middle";

function safeFileSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
  return cleaned.slice(0, 64) || fallback;
}

function downloadCsvFile(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function sortOverrideLabel(sort: TableSort): string {
  switch (sort.column) {
    case "p":
      return sort.direction === "desc" ? "Weakest first" : "Strongest first";
    case "position":
      return sort.direction === "desc" ? "Position (desc)" : "Position";
    case "beta":
      return sort.direction === "desc" ? "Effect |β| (high-low)" : "Effect |β| (low-high)";
    case "af":
      return sort.direction === "desc" ? "AF (high-low)" : "AF (low-high)";
    case "r2":
      return sort.direction === "desc" ? "LD r² (high-low)" : "LD r² (low-high)";
  }
}

function SortableHeader({
  column,
  label,
  align = "left",
  title,
  activeSort,
  onSort,
}: {
  column: TableSortColumn;
  label: string;
  align?: "left" | "right";
  title?: string;
  activeSort: TableSort;
  onSort: (column: TableSortColumn) => void;
}) {
  const isActive = activeSort.column === column;
  return (
    <th
      scope="col"
      aria-sort={isActive ? (activeSort.direction === "asc" ? "ascending" : "descending") : "none"}
      className={cn(head, align === "right" && "text-right")}
    >
      <button
        type="button"
        title={title}
        onClick={() => onSort(column)}
        className={cn(
          "inline-flex items-center gap-1 rounded-[4px] py-0.5 text-xs font-semibold transition-colors hover:text-foreground",
          isActive ? "text-[#584199]" : "text-[#4b5563]",
          align === "right" && "ml-auto flex-row-reverse",
          focusRing,
        )}
      >
        <span>{label}</span>
        {isActive ? (
          activeSort.direction === "asc" ? (
            <ArrowUpIcon className="size-3.5 shrink-0 text-[#584199]" aria-hidden="true" />
          ) : (
            <ArrowDownIcon className="size-3.5 shrink-0 text-[#584199]" aria-hidden="true" />
          )
        ) : (
          <ArrowUpDownIcon className="size-3 shrink-0 text-[#9ca3af] opacity-75" aria-hidden="true" />
        )}
      </button>
    </th>
  );
}

/**
 * Every variant of the window as a table, strongest first or along the
 * chromosome. The plot is the picture; this is the data behind it, reachable
 * from a keyboard and a screen reader, which a canvas of dots is not.
 */
export function RegionTable({
  rows,
  windowText,
  chrom,
  trait,
  ancestry,
  ld,
  ldActive,
  failed,
  referenceKey,
  selectedKey,
  order,
  page,
  pageSize,
  indices,
  total,
  pages,
  start,
  onOrderChange,
  onPageChange,
  onPageSizeChange,
  onSelect,
}: {
  rows: readonly RegionRow[];
  /** The window the rows were loaded for, which can be wider than the view the plot is zoomed to. */
  windowText: string;
  chrom: string;
  trait: string;
  ancestry: Ancestry;
  ld: ReadonlyMap<string, number> | null;
  /** LD colouring is on: an r² column makes sense. */
  ldActive: boolean;
  /** The rows could not be loaded, which is not the same as there being none: the table must not say "0 in all" or "no variants were tested". */
  failed: boolean;
  referenceKey: string | null;
  selectedKey: string | null;
  order: TableOrder;
  /** 1-based page and the row indices (into `rows`) it shows. */
  page: number;
  pageSize: PageSize;
  indices: readonly number[];
  total: number;
  pages: number;
  start: number;
  onOrderChange: (order: TableOrder) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: PageSize) => void;
  onSelect: (index: number) => void;
}) {
  const exportsEnabled = useExportsEnabled();
  const [query, setQuery] = useState("");
  const [sigOnly, setSigOnly] = useState(false);
  const [sortOverride, setSortOverride] = useState<TableSort | null>(null);
  const [localPage, setLocalPage] = useState(1);
  const [prevRows, setPrevRows] = useState(rows);

  if (prevRows !== rows) {
    setPrevRows(rows);
    setLocalPage(1);
  }

  const effectiveOverride = sortOverride !== null && (sortOverride.column !== "r2" || ldActive) ? sortOverride : null;
  const sortColumn = effectiveOverride ? effectiveOverride.column : order;
  const sortDirection = effectiveOverride ? effectiveOverride.direction : "asc";
  const activeSort = useMemo<TableSort>(
    () => ({ column: sortColumn, direction: sortDirection }),
    [sortColumn, sortDirection],
  );
  const deferredQuery = useDeferredValue(query);
  const hasQuery = deferredQuery.trim() !== "";
  const isFiltered = hasQuery || sigOnly;
  const useLocalData = isFiltered || effectiveOverride !== null;

  const sigCount = useMemo(() => countSignificant(rows), [rows]);

  const localSortedIndices = useMemo(
    () =>
      useLocalData
        ? filterAndSortRegionIndices(rows, chrom, { query: deferredQuery, sigOnly }, activeSort, ldActive ? ld : null, referenceKey)
        : null,
    [useLocalData, rows, chrom, deferredQuery, sigOnly, activeSort, ldActive, ld, referenceKey],
  );

  const localPaged = useMemo(
    () => (localSortedIndices !== null ? pageOf(localSortedIndices, localPage, pageSize) : null),
    [localSortedIndices, localPage, pageSize],
  );

  const displayIndices = localPaged ? localPaged.rows : indices;
  const displayPage = localPaged ? localPaged.page : page;
  const displayPages = localPaged ? localPaged.pages : pages;
  const displayStart = localPaged ? localPaged.start : start;
  const displayTotal = localSortedIndices !== null ? localSortedIndices.length : total;

  const first = displayTotal === 0 ? 0 : displayStart + 1;
  const last = displayStart + displayIndices.length;

  const hasUnderflowedSe = displayIndices.some((index) => isUnderflowedSe(rows[index]));

  const handleHeaderSort = (column: TableSortColumn) => {
    setLocalPage(1);
    if (column === "p" || column === "position") {
      if (activeSort.column !== column) {
        setSortOverride(null);
        onOrderChange(column);
        return;
      }
      if (activeSort.direction === "asc") {
        setSortOverride({ column, direction: "desc" });
      } else {
        setSortOverride(null);
        if (order !== column) onOrderChange(column);
      }
      return;
    }

    if (activeSort.column === column) {
      setSortOverride({ column, direction: activeSort.direction === "asc" ? "desc" : "asc" });
    } else {
      setSortOverride({ column, direction: defaultSortDirection(column) });
    }
  };

  const clearFilters = () => {
    setQuery("");
    setSigOnly(false);
    setLocalPage(1);
  };

  const handleExportCsv = () => {
    if (displayTotal === 0) return;
    const exportIndices = localSortedIndices ?? orderedIndices(rows, order);
    const csv = buildRegionTableCsv(rows, exportIndices, {
      chrom,
      ld: ldActive ? ld : null,
      ldActive,
      referenceKey,
    });
    const filename = `${safeFileSegment(trait, "trait")}-${safeFileSegment(ancestry, "ancestry")}-${safeFileSegment(windowText, `chr${chrom}`)}-variants.csv`;
    downloadCsvFile(filename, csv);
  };

  const handlePageChange = (next: number) => {
    if (useLocalData) setLocalPage(next);
    else onPageChange(next);
  };

  const summaryBadgeText =
    displayTotal === 0
      ? isFiltered
        ? "0 matching"
        : "0 results"
      : isFiltered
        ? `${formatCount(first)}-${formatCount(last)} of ${formatCount(displayTotal)} matching`
        : `Rows ${formatCount(first)}-${formatCount(last)} of ${formatCount(displayTotal)}`;

  return (
    <section aria-labelledby="region-table-heading" className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5 px-4 pb-3 pt-3.5">
        <div className="min-w-0">
          <h2 id="region-table-heading" className="text-base font-bold leading-[1.3]">Variants</h2>
          <p className="mt-[3px] text-xs text-muted-foreground">
            {failed ? (
              "The variants of this window could not be loaded."
            ) : (
              <>
                Every variant this series tested in <span className="font-mono">{windowText}</span>, {formatCount(total)} in all. Select a row to mark it on the plot.
              </>
            )}
          </p>
        </div>
        {!failed && total > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-md border border-[#e2e4e8] bg-[#f6f7f9] px-2.5 py-1 font-mono text-[11.5px] font-medium tabular-nums text-[#4b5563]">
              {summaryBadgeText}
            </span>
            {exportsEnabled ? (
              <button
                type="button"
                aria-disabled={displayTotal === 0 ? true : undefined}
                onClick={displayTotal === 0 ? undefined : handleExportCsv}
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 rounded-[6px] border border-[#e2e4e8] bg-white px-2.5 text-xs font-semibold text-[#374151] transition-colors hover:border-[#c8cdd6] hover:bg-[#f6f7f9] aria-disabled:cursor-not-allowed aria-disabled:opacity-45 aria-disabled:hover:border-[#e2e4e8] aria-disabled:hover:bg-white",
                  focusRing,
                )}
              >
                <DownloadIcon className="size-3.5" aria-hidden="true" />
                Export CSV
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-[#eceef2] bg-[#fafbfc] px-4 py-2.5">
        <div className="relative min-w-[200px] flex-[1_1_240px]">
          <SearchIcon
            className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label="Filter variants"
            maxLength={200}
            placeholder="Filter by rsID, position, or gene…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLocalPage(1);
            }}
            className={cn(
              "min-h-11 w-full rounded-[6px] border border-[#e2e4e8] bg-white pl-8 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:border-[#584199] sm:min-h-[36px]",
              query !== "" ? "pr-8" : "pr-3",
              focusRing,
            )}
          />
          {query !== "" ? (
            <button
              type="button"
              aria-label="Clear filter"
              onClick={() => {
                setQuery("");
                setLocalPage(1);
              }}
              className={cn(
                "absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-[#4b5563] hover:bg-[#f1f3f5] hover:text-foreground",
                focusRing,
              )}
            >
              <XIcon className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {!failed && total > 0 ? (
          <button
            type="button"
            aria-pressed={sigOnly}
            onClick={() => {
              setSigOnly((current) => !current);
              setLocalPage(1);
            }}
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-[6px] border px-3 text-[12.5px] font-semibold transition-colors sm:min-h-[36px]",
              sigOnly
                ? "border-[#584199] bg-[#584199] text-white"
                : "border-[#e2e4e8] bg-white text-[#374151] hover:border-[#c8cdd6] hover:bg-[#f6f7f9]",
              focusRing,
            )}
          >
            <span>p ≤ 5×10⁻⁸</span>
            <span
              className={cn(
                "font-mono text-[11.5px] tabular-nums",
                sigOnly ? "text-white/90" : "text-muted-foreground",
              )}
            >
              ({formatCount(sigCount)})
            </span>
          </button>
        ) : null}

        <label className="inline-flex items-center gap-2 text-[13px] text-[#4b5563]">
          Sort
          <select
            aria-label="Sort variants"
            value={effectiveOverride ? "custom" : order}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "custom") return;
              setSortOverride(null);
              setLocalPage(1);
              onOrderChange(value === "position" ? "position" : "p");
            }}
            className={cn(select, focusRing)}
          >
            <option value="p">Strongest first</option>
            <option value="position">Position</option>
            {effectiveOverride ? (
              <option value="custom" disabled>
                {sortOverrideLabel(effectiveOverride)}
              </option>
            ) : null}
          </select>
        </label>
      </div>

      <div
        role="region"
        aria-label={`Variants in ${windowText} scroll region`}
        tabIndex={0}
        className="overflow-x-auto border-t border-[#e2e4e8] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#584199]"
      >
        <table aria-label={`Variants in ${windowText}`} className="w-full border-collapse text-left" style={{ minWidth: 700 }}>
          <thead className="bg-[#f6f7f9]">
            <tr>
              <SortableHeader column="position" label="Variant" activeSort={activeSort} onSort={handleHeaderSort} />
              <th scope="col" className={head}>Nearest gene</th>
              <SortableHeader column="p" label="P-value" align="right" activeSort={activeSort} onSort={handleHeaderSort} />
              <SortableHeader
                column="beta"
                label="Effect (SE)"
                align="right"
                title="Effect size (β) and standard error per alt allele"
                activeSort={activeSort}
                onSort={handleHeaderSort}
              />
              <SortableHeader
                column="af"
                label="AF"
                align="right"
                title="Effect / alternate allele frequency"
                activeSort={activeSort}
                onSort={handleHeaderSort}
              />
              {ldActive ? (
                <SortableHeader
                  column="r2"
                  label="r²"
                  align="right"
                  title="Linkage disequilibrium (r²) with reference variant"
                  activeSort={activeSort}
                  onSort={handleHeaderSort}
                />
              ) : null}
              <th scope="col" className={cn(head, "w-11 px-2 text-center")}>Plot</th>
            </tr>
          </thead>
          <tbody>
            {displayIndices.map((index) => {
              const row = rows[index];
              const key = keyOfRow(row);
              const selected = key === selectedKey;
              const isReference = key === referenceKey;
              const p = row[ROW_P];
              const atFloor = isPValueUnderflow(p);
              const underflowedSe = isUnderflowedSe(row);
              const r2 = isReference ? 1 : ld?.get(key);
              const label = labelOfRow(chrom, row);
              return (
                <tr
                  key={key}
                  data-selected={selected ? "true" : undefined}
                  onClick={() => onSelect(index)}
                  className={cn(
                    "cursor-pointer hover:bg-[#f9f8fc]",
                    selected && SELECTED_ROW,
                  )}
                >
                  <td className={cell}>
                    <Link
                      href={variantHref(variantIdOf(chrom, row), trait)}
                      prefetch={false}
                      onClick={(event) => event.stopPropagation()}
                      className="block break-words font-mono text-[12.5px] font-medium leading-[1.3] text-[#2d5da1] hover:text-[#584199]"
                    >
                      {label}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11.5px] leading-[1.3] text-muted-foreground">
                      <span>{row[ROW_RSID] ?? "—"}</span>
                      {isReference ? (
                        <span className="inline-flex items-center rounded-[3px] bg-[#f1edf8] px-1.5 py-[1px] font-sans text-[10px] font-semibold leading-[1.3] text-[#584199]">
                          LD ref
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className={cn(cell, "font-mono text-[12.5px]")}>
                    {row[ROW_GENE] ? (
                      <Link
                        href={geneRegionHref(row[ROW_GENE], { trait, ancestry, focus: variantIdOf(chrom, row) })}
                        prefetch={false}
                        onClick={(event) => event.stopPropagation()}
                        className="text-foreground hover:underline"
                      >
                        {row[ROW_GENE]}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={cn(cell, "text-right tabular-nums")}>
                    <PValueText p={p} atFloor={atFloor} significant={isGenomeWideSignificant(p)} className="text-[13px]" />
                  </td>
                  <td className={cn(cell, "whitespace-nowrap text-right font-mono text-[12.5px] tabular-nums")}>
                    {formatBeta(row[ROW_BETA])}{" "}
                    {underflowedSe ? (
                      <span
                        className="cursor-help text-muted-foreground underline decoration-dotted underline-offset-2"
                        title="SE is omitted (—) because the source reports 0 when the p-value underflows (< 10⁻³⁰⁰)"
                      >
                        (—*)
                      </span>
                    ) : (
                      <span className="text-muted-foreground">({formatSe(row[ROW_SE])})</span>
                    )}
                  </td>
                  <td className={cn(cell, "text-right font-mono text-[12.5px] tabular-nums")}>{formatFreq(row[ROW_AF])}</td>
                  {ldActive ? (
                    <td className={cn(cell, "whitespace-nowrap text-right font-mono text-[12.5px] tabular-nums")}>
                      {r2 === undefined ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            style={
                              isReference
                                ? { display: "inline-block", width: 9, height: 9, borderRadius: 1, background: LD_REFERENCE_COLOR, transform: "rotate(45deg) scale(1.1)" }
                                : { display: "inline-block", width: 10, height: 10, borderRadius: 999, background: ldColor(r2) }
                            }
                          />
                          {r2.toFixed(3)}
                        </span>
                      )}
                    </td>
                  ) : null}
                  <td className={cn(cell, "w-11 px-2 text-center")}>
                    <button
                      type="button"
                      aria-pressed={selected}
                      aria-label={`Mark on plot: ${label}`}
                      title={selected ? "Marked on plot" : "Mark on plot"}
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelect(index);
                      }}
                      className={cn(
                        "inline-flex size-7 items-center justify-center rounded-[5px] border transition-colors",
                        selected
                          ? "border-[#584199] bg-[#584199] text-white"
                          : "border-transparent text-[#4b5563] hover:border-[#d5d8df] hover:bg-white hover:text-[#584199]",
                        focusRing,
                      )}
                    >
                      <CrosshairIcon className="size-3.5" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {total === 0 ? (
          <div className="border-t border-[#eceef2] px-4 py-10 text-center text-sm text-[#4b5563]">
            {failed ? "The variants of this window could not be loaded." : "No variants were tested in this window."}
          </div>
        ) : displayTotal === 0 ? (
          <div className="flex flex-col items-center gap-2.5 border-t border-[#eceef2] px-4 py-10 text-center text-sm text-[#4b5563]">
            <p className="m-0">No variants match your filter.</p>
            <button
              type="button"
              onClick={clearFilters}
              className={cn(
                "inline-flex min-h-8 items-center rounded-[6px] border border-[#e2e4e8] bg-white px-3 text-xs font-semibold text-[#2d5da1] hover:border-[#c8cdd6] hover:text-[#584199]",
                focusRing,
              )}
            >
              Clear filters
            </button>
          </div>
        ) : null}
      </div>

      {hasUnderflowedSe ? (
        <p className="m-0 border-t border-[#eceef2] bg-[#fafbfc] px-4 py-2 text-[11.5px] leading-[1.45] text-muted-foreground">
          * SE is omitted (—) because the source reports 0 when the p-value underflows floating-point precision (&lt; 10⁻³⁰⁰).
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-[#e2e4e8] px-4 py-3 text-[13px]">
        <p aria-live="polite" className="m-0 text-[#4b5563]">
          {total === 0
            ? failed
              ? "Not loaded"
              : "0 results"
            : displayTotal === 0
              ? "0 matching variants"
              : isFiltered
                ? `Rows ${formatCount(first)}-${formatCount(last)} of ${formatCount(displayTotal)} matching (${formatCount(total)} total)`
                : `Rows ${formatCount(first)}-${formatCount(last)} of ${formatCount(displayTotal)}`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-[#4b5563]">
            Rows
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(event) => {
                const next = Number(event.target.value);
                const size = PAGE_SIZES.find((candidate) => candidate === next);
                if (size) {
                  setLocalPage(1);
                  onPageSizeChange(size);
                }
              }}
              className={cn(select, "pr-7", focusRing)}
            >
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <button
            type="button"
            aria-label="Previous page"
            aria-disabled={displayPage <= 1 ? true : undefined}
            onClick={displayPage <= 1 ? undefined : () => handlePageChange(displayPage - 1)}
            className={cn("inline-flex min-h-11 min-w-11 items-center justify-center rounded-[6px] border border-[#e2e4e8] bg-white hover:bg-muted aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-white sm:min-h-[36px] sm:min-w-[36px]", focusRing)}
          >
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
          </button>
          <span className="min-w-20 text-center font-mono text-[12.5px] tabular-nums">{displayPage} / {displayPages}</span>
          <button
            type="button"
            aria-label="Next page"
            aria-disabled={displayPage >= displayPages ? true : undefined}
            onClick={displayPage >= displayPages ? undefined : () => handlePageChange(displayPage + 1)}
            className={cn("inline-flex min-h-11 min-w-11 items-center justify-center rounded-[6px] border border-[#e2e4e8] bg-white hover:bg-muted aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-white sm:min-h-[36px] sm:min-w-[36px]", focusRing)}
          >
            <ChevronRightIcon className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
