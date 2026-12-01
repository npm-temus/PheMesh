"use client";

import { useId, useState, type RefObject } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { GENOME_WIDE_P_VALUE } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type { QqTableRow } from "@/features/visualizations-next/phenotype/qq/contracts";
import { formatQqPValue } from "@/features/visualizations-next/phenotype/qq/qq-chrome";
import { MATERIAL_EXCESS_Q, displayExcess, excessPhrase, formatSignedQ } from "@/features/visualizations-next/phenotype/qq/qq-series";
import {
  QQ_ROW_SORT_LABEL,
  type QqRowFilter,
  type QqRowSort,
} from "@/features/visualizations-next/phenotype/qq/qq-rows";
import { PAGER_ICON_BUTTON, SELECTED_ROW, TABLE_SELECT } from "@/features/variant-page/controls";
import { cn, focusRing } from "@/lib/utils";

/**
 * Sampled QQ ranks table card styled to match `LociTable` on the Manhattan tab:
 * flat `#e2e4e8` white card, connected `#584199` filter segmented control,
 * `#f6f7f9` column header row, purple left-bar selected row, and compact
 * chevron pagination.
 */

export function QqTable({
  rows,
  seriesLabel,
  totalRows,
  filter,
  onFilterChange,
  sort,
  onSortChange,
  selectedId,
  selectionHidden,
  onSelect,
  page: controlledPage,
  onPageChange,
  onPageSizeChange,
  onRowHover,
  sectionRef,
}: {
  rows: readonly QqTableRow[];
  seriesLabel: string;
  /** Rows in this series before the filter, for the header summary. */
  totalRows: number;
  filter: QqRowFilter;
  onFilterChange: (filter: QqRowFilter) => void;
  sort: QqRowSort;
  onSortChange: (sort: QqRowSort) => void;
  selectedId: string;
  selectionHidden: boolean;
  onSelect: (row: QqTableRow) => void;
  page?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: 25 | 50) => void;
  onRowHover?: (row: QqTableRow | null) => void;
  sectionRef?: RefObject<HTMLElement | null>;
}) {
  const headingId = useId();
  const summaryId = useId();
  const [uncontrolledPage, setUncontrolledPage] = useState(1);
  const [pageSize, setPageSize] = useState<25 | 50>(25);
  const page = Number.isSafeInteger(controlledPage) && controlledPage! > 0
    ? controlledPage!
    : uncontrolledPage;
  const setPage = (next: number) => {
    setUncontrolledPage(next);
    onPageChange?.(next);
  };

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const boundedPage = Math.min(page, totalPages);
  const start = (boundedPage - 1) * pageSize;
  const visibleRows = rows.slice(start, start + pageSize);
  const end = Math.min(rows.length, start + visibleRows.length);
  const summaryText = `Exact supplied ranks — ${seriesLabel} · ${rows.length.toLocaleString("en-US")} of ${totalRows.toLocaleString("en-US")} rows, ${QQ_ROW_SORT_LABEL[sort].toLowerCase()}`;

  return (
    <section
      id="qq-sampled-ranks"
      ref={sectionRef}
      aria-labelledby={headingId}
      className="min-w-0 scroll-mt-20 rounded-[6px] border border-[#e2e4e8] bg-white"
    >
      <div className="px-4 pb-3 pt-3.5">
        <h2 id={headingId} className="text-base font-bold leading-[1.3]">
          Sampled ranks
        </h2>
        <p id={summaryId} className="mt-[3px] text-xs text-muted-foreground">
          {summaryText}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3">
        <div role="group" aria-label="Filter rows" className="inline-flex rounded-[6px] border border-[#e2e4e8] bg-white">
          {([
            { id: "all" as const, label: "All ranks" },
            { id: "material" as const, label: `Outside its band by ≥${MATERIAL_EXCESS_Q.toFixed(2)}` },
          ]).map((option, index) => {
            const active = filter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => onFilterChange(option.id)}
                className={cn(
                  "inline-flex min-h-11 items-center px-3 text-xs font-semibold transition-colors focus-visible:relative focus-visible:z-10 sm:min-h-[38px]",
                  index === 0 ? "rounded-l-[5px]" : "rounded-r-[5px] border-l border-[#e2e4e8]",
                  active ? "bg-[#584199]/[.08] text-[#584199]" : "bg-white text-foreground hover:bg-muted",
                  focusRing,
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        <label className="inline-flex items-center gap-2 text-[13px] text-[#4b5563]">
          Sort rows
          <select
            aria-label="Sort rows"
            className={TABLE_SELECT}
            value={sort}
            onChange={(event) => onSortChange(event.target.value as QqRowSort)}
          >
            {(Object.keys(QQ_ROW_SORT_LABEL) as QqRowSort[]).map((key) => (
              <option key={key} value={key}>{QQ_ROW_SORT_LABEL[key]}</option>
            ))}
          </select>
        </label>

        {/* Mounted empty so screen readers observe content changes cleanly. */}
        <p
          role="status"
          className={cn(
            "m-0 basis-full text-xs font-medium text-[#92400e]",
            !selectionHidden && "h-0 overflow-hidden",
          )}
        >
          {selectionHidden ? "The selected rank is hidden by the current filter." : ""}
        </p>
      </div>

      <div
        role="region"
        aria-label={`${summaryText} scroll region`}
        tabIndex={0}
        className="relative w-full overflow-x-auto border-t border-[#e2e4e8] focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#584199]"
      >
        <table aria-labelledby={headingId} aria-describedby={summaryId} className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="bg-[#f6f7f9] text-xs font-semibold text-[#4b5563]">
              <th scope="col" className="whitespace-nowrap py-2.5 pl-4 pr-3 text-right font-semibold">Rank</th>
              <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">P-value</th>
              <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Expected</th>
              <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Observed</th>
              <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Deviation</th>
              <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">95% band</th>
              <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-left font-semibold">Against its own band</th>
              <th scope="col" className="whitespace-nowrap py-2.5 pl-3 pr-4 text-left font-semibold">Association record</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr className="border-t border-[#eceef2]">
                <td colSpan={8} className="px-4 py-10 text-center text-sm text-[#4b5563]">
                  {`No sampled rank in ${seriesLabel} sits more than ${MATERIAL_EXCESS_Q.toFixed(2)} outside its own 95% interval.`}
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => {
                const selected = row.id === selectedId;
                const genomeWide = row.pval <= GENOME_WIDE_P_VALUE;
                const excess = displayExcess(row.bandExcess);
                const material = Math.abs(row.bandExcess) >= MATERIAL_EXCESS_Q;
                return (
                  <tr
                    key={row.id}
                    data-state={selected ? "selected" : undefined}
                    onClick={(event) => {
                      if (event.target instanceof Element && event.target.closest("a, button, input, select, textarea, label, summary, [role='button'], [role='link']")) return;
                      onSelect(row);
                    }}
                    {...(onRowHover ? {
                      onPointerEnter: () => onRowHover(row),
                      onPointerLeave: () => onRowHover(null),
                      onFocus: () => onRowHover(row),
                      onBlur: (event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                          onRowHover(null);
                        }
                      },
                    } : {})}
                    className={cn(
                      "cursor-pointer border-t border-[#eceef2] transition-colors hover:bg-[#f9f8fc]",
                      "focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-[#584199]",
                      selected && SELECTED_ROW,
                    )}
                  >
                    <td className="whitespace-nowrap py-2.5 pl-4 pr-3 text-right font-mono text-[12.5px] font-medium tabular-nums">
                      <button
                        type="button"
                        className="sr-only"
                        aria-label={`Inspect rank ${row.rank.toLocaleString("en-US")}`}
                        aria-pressed={selected}
                        onClick={() => onSelect(row)}
                      >
                        Inspect exact evidence
                      </button>
                      {row.rank.toLocaleString("en-US")}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[12.5px] tabular-nums">
                      <span className={cn(genomeWide && "font-semibold text-sig")}>
                        {formatQqPValue(row, 3)}
                        {genomeWide ? (
                          <span className="block text-[10px] font-medium leading-3 text-[#b91c1c]">p ≤ 5×10⁻⁸</span>
                        ) : null}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[12.5px] tabular-nums">
                      {row.expectedQ.toFixed(4)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[12.5px] tabular-nums">
                      {row.observedQ.toFixed(4)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[12.5px] tabular-nums">
                      {formatSignedQ(row.observedQ - row.expectedQ, 4)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[12px] tabular-nums text-[#4b5563]">
                      {`${row.lowerQ.toFixed(4)}-${row.upperQ.toFixed(4)}`}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-left font-mono text-[12px] tabular-nums">
                      {excess === 0 ? (
                        <span className="text-muted-foreground">inside</span>
                      ) : material ? (
                        <span
                          className={cn(
                            "inline-flex items-center rounded px-1.5 py-0.5 text-[11.5px] font-semibold",
                            row.bandExcess > 0
                              ? "bg-[#584199]/[.08] text-[#3f2c75]"
                              : "bg-[#fef3c7] text-[#92400e]",
                          )}
                        >
                          <span aria-hidden="true" title={`At least ${MATERIAL_EXCESS_Q.toFixed(2)} outside`} className="mr-1 font-bold">!</span>
                          {excessPhrase(row.bandExcess)}
                        </span>
                      ) : (
                        <span className="text-[#4b5563]">
                          {excessPhrase(row.bandExcess)}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pl-3 pr-4 font-mono text-[12px] text-[#4b5563]">
                      {row.associationId ?? "—"}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <nav
        aria-label={`${summaryText} pagination`}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-[#e2e4e8] px-4 py-3 text-[13px]"
      >
        <p aria-live="polite" className="m-0 text-[#4b5563]">
          {rows.length === 0
            ? "0 rows"
            : `Rows ${start + 1}-${end} of ${rows.length.toLocaleString("en-US")} exact rows`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-[#4b5563]">
            Rows per page
            <select
              aria-label="Rows per page"
              disabled={rows.length === 0}
              value={pageSize}
              onChange={(event) => {
                const next = Number(event.target.value) as 25 | 50;
                setPageSize(next);
                onPageSizeChange?.(next);
                setPage(1);
              }}
              className={cn(TABLE_SELECT, "pr-7")}
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          </label>
          <button
            type="button"
            aria-label="Previous page"
            disabled={rows.length === 0 || boundedPage <= 1}
            onClick={() => setPage(Math.max(1, boundedPage - 1))}
            className={PAGER_ICON_BUTTON}
          >
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
          </button>
          <span className="min-w-20 text-center font-mono text-[12.5px] tabular-nums">
            {boundedPage} / {totalPages}
          </span>
          <button
            type="button"
            aria-label="Next page"
            disabled={rows.length === 0 || boundedPage >= totalPages}
            onClick={() => setPage(Math.min(totalPages, boundedPage + 1))}
            className={PAGER_ICON_BUTTON}
          >
            <ChevronRightIcon className="size-4" aria-hidden="true" />
          </button>
        </div>
      </nav>

      <p className="m-0 px-4 pb-3.5 text-xs leading-[1.55] text-muted-foreground">
        Each row is a log-sampled rank from this series. Expected and observed columns are in −log<sub>10</sub>(p); the CSV export holds the full artifact regardless of table filters.
      </p>
    </section>
  );
}
