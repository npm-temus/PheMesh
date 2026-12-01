import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { control, linkButton } from "@/features/variant-page/controls";
import { formatCount } from "@/features/variant-page/format";
import { PAGE_SIZES, type TablePage } from "@/features/variant-page/table-model";
import { cn, focusRing } from "@/lib/utils";
import { useDataset } from "@/components/DatasetProvider";
import { datasetGroupNoun } from "@/lib/datasets";

/** Shown instead of the table body when the filters leave nothing. */
export function EmptyRows({ onClear, filtered }: { onClear: () => void; filtered: boolean }) {
  return (
    <div className="border-t border-[#eceef2] px-4 py-10 text-center text-sm leading-normal text-[#4b5563]">
      <p>No phenotypes match these filters.</p>
      {filtered ? (
        <button type="button" onClick={onClear} className={cn(control, "mt-3 px-4 hover:bg-muted", focusRing)}>
          Clear all filters
        </button>
      ) : null}
    </div>
  );
}

/** Row range, page size and First / Previous / Next / Last. Only worth showing past one page. */
export function ResultsPager({
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: {
  page: TablePage;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}) {
  const first = page.page <= 1;
  const last = page.page >= page.pages;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-[#e2e4e8] px-5 py-3 text-[13px]">
      <p aria-live="polite" className="text-[#4b5563]">
        {`Rows ${formatCount(page.start + 1)}-${formatCount(page.start + page.rows.length)} of ${formatCount(page.total)}`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 text-[#4b5563]">
          Rows
          <span className="relative inline-block">
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(event) => onPageSizeChange(Number(event.target.value))}
              className={cn(control, "pl-2.5 text-foreground", focusRing)}
            >
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </span>
        </label>
        <PagerButton disabled={first} onClick={() => onPageChange(1)}>First</PagerButton>
        <PagerButton label="Previous page" disabled={first} onClick={() => onPageChange(page.page - 1)}>
          <ChevronLeftIcon className="size-4" aria-hidden="true" />
        </PagerButton>
        <span className="min-w-20 text-center font-mono text-[12.5px] tabular-nums">
          {page.page} / {formatCount(page.pages)}
        </span>
        <PagerButton label="Next page" disabled={last} onClick={() => onPageChange(page.page + 1)}>
          <ChevronRightIcon className="size-4" aria-hidden="true" />
        </PagerButton>
        <PagerButton disabled={last} onClick={() => onPageChange(page.pages)}>Last</PagerButton>
      </div>
    </div>
  );
}

/** A button with a visible word, or, when `label` is given, an icon that the label names. */
function PagerButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label?: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        control,
        label ? "inline-flex min-w-11 items-center justify-center sm:min-w-[38px]" : "px-3",
        "hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white",
        focusRing,
      )}
    >
      {children}
    </button>
  );
}

/**
 * How to read a cell, and the switch that hides the plot. The legend says what the
 * table's empty-looking cells mean, which is the one thing a reader cannot see.
 */
export function ResultsLegend({
  landscapeOpen,
  onToggleLandscape,
  singleCohort = false,
}: {
  landscapeOpen: boolean;
  onToggleLandscape: () => void;
  singleCohort?: boolean;
}) {
  const group = datasetGroupNoun(useDataset());
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 border-t border-[#e2e4e8] px-5 py-3 text-xs leading-[1.5] text-muted-foreground">
      <p className="max-w-[860px]">
        {singleCohort ? (
          "β is shown in the source orientation on each phenotype’s own scale. — : value not supplied by the source."
        ) : (
          <>
            Each cell shows the p-value, then β in the source orientation. β is on each phenotype’s own scale, so compare it
            across a row, not down a column. Hatched: no results for that {group}. — : no result for that phenotype, which is
            missing evidence, not a negative finding.
          </>
        )}
      </p>
      <button
        type="button"
        onClick={onToggleLandscape}
        className={cn("min-h-11 sm:min-h-[30px]", linkButton, focusRing)}
      >
        {landscapeOpen ? "Hide landscape" : "Show landscape plot"}
      </button>
    </div>
  );
}
