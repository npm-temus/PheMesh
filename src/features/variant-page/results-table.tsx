import type { CSSProperties } from "react";
import { SELECTED_ROW, SIG_ON_TINT } from "@/features/variant-page/controls";
import type { FamilyColumns, FamilyView } from "@/features/variant-page/family";
import {
  effectGlyph,
  formatBeta,
  formatCaseControl,
  formatCount,
  formatExponent,
  formatFreq,
  formatSe,
  hasPositiveSe,
  NO_VALUE,
} from "@/features/variant-page/format";
import { PValueText } from "@/features/variant-page/p-value-text";
import { sortAncestry, type SortKey, type TableFilter, type TablePage } from "@/features/variant-page/table-model";
import { createAncestryLookup, pooledTitle, type Ancestry, type AncestryInfo } from "@/lib/ancestry";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";

/** Rows above the data: the column headers, then Significant and AF. */
const HEADER_ROWS = 3;

/**
 * An ancestry with results gets a column of up to 148px (the design's width); one
 * without gets a narrow hatched one.
 *
 * For 1-4 strata the phenotype column starts at 160px and expands to fill leftover
 * space while data columns sit at 120-148px. Past 4 strata (such as 6-group
 * Ancestry × Sex tables), give the phenotype column 220px so multi-word trait names
 * stay on 1-2 lines instead of wrapping into narrow towers, while tightening data
 * columns slightly (110-132px still fits bold `9.75 × 10⁻²⁵³` cleanly).
 */
export function gridColumns(view: FamilyView): string {
  const many = view.ancestries.length > 4;
  const ancestry = view.ancestries.map((_a, slot) => {
    if (view.panelOf[slot] >= 0) return many ? "minmax(110px,132px)" : "minmax(120px,148px)";
    return many ? "104px" : "112px";
  });
  return `${many ? "minmax(220px,1.4fr)" : "minmax(160px,1fr)"} ${ancestry.join(" ")}`;
}

/** "No result supplied" for a hatched or dashed cell, so the cell is never silent to a screen reader. */
const NO_RESULT = (label: string) => `No result supplied for ${label}`;

const HATCH: CSSProperties = {
  backgroundColor: "#fafafc",
  backgroundImage: "repeating-linear-gradient(135deg, transparent 0 5px, #eceef2 5px 6px)",
};

export function ResultsTable({
  view,
  selection,
  filter,
  page,
  onSelect,
  onSortAncestry,
  onSortChange,
}: {
  view: FamilyView;
  selection: number | null;
  filter: TableFilter;
  page: TablePage;
  /** `openDetails` is true: choosing a row opens the details sheet on narrow screens. `opener` is where focus goes back to. */
  onSelect: (t: number, openDetails: boolean, opener?: HTMLElement | null) => void;
  onSortAncestry: (ancestry: Ancestry) => void;
  onSortChange?: (sort: SortKey) => void;
}) {
  if (view.ancestries.length === 1) {
    return (
      <SingleCohortResultsTable
        view={view}
        selection={selection}
        filter={filter}
        page={page}
        onSelect={onSelect}
        onSortChange={onSortChange}
      />
    );
  }

  const columns: CSSProperties = { gridTemplateColumns: gridColumns(view) };
  const sortedBy = sortAncestry(filter.sort);
  const poolsTitle = pooledTitle(createAncestryLookup(view.ancestries));
  const rows = Array.from(page.rows);
  const scrollable = view.ancestries.length > 4;
  const minimumWidth = (scrollable ? 220 : 160) + view.panelOf.reduce((width, panel) => width + (panel >= 0 ? (scrollable ? 110 : 120) : (scrollable ? 104 : 112)), 0);
  const stickyFirst = scrollable && "sticky left-0 z-[2] border-r border-[#e8eaef]";
  const table = (
    <div
      role="table"
      aria-label="Association results"
      aria-rowcount={page.total + HEADER_ROWS}
      style={scrollable ? { minWidth: minimumWidth } : undefined}
      className="hidden border-t border-[#e2e4e8] min-[720px]:block"
    >
      {/* Sticky just below the site header for the usual one-to-four strata. A wider release
          scrolls horizontally instead: its overflow container would trap a sticky header,
          so that header stays in the table's normal flow. */}
      <div role="row" aria-rowindex={1} style={columns} className={cn("grid items-stretch border-b border-[#e2e4e8] bg-white", !scrollable && "sticky top-[65px] z-[6]")}>
        <div role="columnheader" className={cn("flex items-center border-t-[3px] border-transparent bg-white text-xs font-bold leading-normal text-[#4b5563]", scrollable ? "pl-5 pr-3" : "px-5", stickyFirst)}>
          Phenotype
        </div>
        {view.ancestries.map((ancestry, slot) => (
          <AncestryHeader
            key={ancestry.id}
            ancestry={ancestry}
            poolsTitle={poolsTitle}
            supplied={view.panelOf[slot] >= 0}
            sorted={sortedBy === ancestry.id}
            compactPadding={scrollable}
            onSort={() => onSortAncestry(ancestry.id)}
          />
        ))}
      </div>
      <SummaryRow rowIndex={2} columns={columns} label="Significant" sticky={scrollable} className="pb-1 pt-2.5">
        {view.summaries.map((summary) => (
          <SummaryCell key={summary.ancestry} compactPadding={scrollable}>
            {summary.tested > 0 ? (
              <>
                <span className="text-xl font-bold leading-none tabular-nums text-[#584199]">{formatCount(summary.significant)}</span>{" "}
                <span className="text-xs leading-normal text-muted-foreground">of {formatCount(summary.tested)}</span>
              </>
            ) : (
              <span className="text-xs leading-normal text-muted-foreground">No results</span>
            )}
          </SummaryCell>
        ))}
      </SummaryRow>
      <SummaryRow rowIndex={3} columns={columns} label="AF" sticky={scrollable} className="border-b border-[#e2e4e8] pb-2.5 pt-[3px]">
        {view.summaries.map((summary) => (
          <SummaryCell key={summary.ancestry} compactPadding={scrollable}>
            <span className="font-mono text-xs text-[#4b5563]">{summary.tested > 0 ? formatFreq(summary.af) : NO_VALUE}</span>
          </SummaryCell>
        ))}
      </SummaryRow>
      {rows.map((t, index) => (
        <TableRow
          key={view.code[t]}
          view={view}
          t={t}
          rowIndex={page.start + index + HEADER_ROWS + 1}
          columns={columns}
          selected={selection === t}
          scrollable={scrollable}
          onSelect={(opener) => onSelect(t, true, opener)}
        />
      ))}
    </div>
  );
  return scrollable ? (
    <div
      role="region"
      aria-label="Scrollable association results"
      tabIndex={0}
      className={cn("relative hidden overflow-x-auto min-[720px]:block", focusRing)}
    >
      {table}
    </div>
  ) : table;
}

function SingleCohortResultsTable({
  view,
  selection,
  filter,
  page,
  onSelect,
  onSortChange,
}: {
  view: FamilyView;
  selection: number | null;
  filter: TableFilter;
  page: TablePage;
  onSelect: (t: number, openDetails: boolean, opener?: HTMLElement | null) => void;
  onSortChange?: (sort: SortKey) => void;
}) {
  const ancestry = view.ancestries[0];
  const summary = view.summaries[0];
  const panel = view.panelOf[0];
  const cols: FamilyColumns | null = panel >= 0 ? view.cols[panel] : null;

  let hasCaseControl = false;
  let hasSamples = false;
  let hasAf = false;
  if (cols) {
    for (let t = 0; t < view.n; t += 1) {
      if (!hasCaseControl && formatCaseControl(cols.numCases[t], cols.numControls[t]) !== null) hasCaseControl = true;
      if (!hasSamples && Number.isFinite(cols.numSamples[t])) hasSamples = true;
      if (!hasAf && Number.isFinite(cols.af[t])) hasAf = true;
      if (hasCaseControl && hasSamples && hasAf) break;
    }
  }
  const showCounts = hasCaseControl || hasSamples;
  const countsLabel = hasCaseControl ? "Cases / Controls" : "Samples";

  const columns: CSSProperties = {
    gridTemplateColumns: [
      "minmax(180px,1fr)",
      "minmax(110px,132px)",
      "minmax(108px,136px)",
      ...(showCounts ? [hasCaseControl ? "minmax(144px,168px)" : "minmax(96px,120px)"] : []),
      ...(hasAf ? ["minmax(68px,84px)"] : []),
    ].join(" "),
  };

  const rows = Array.from(page.rows);
  const pad = (isLast: boolean) => (isLast ? "pl-2.5 pr-5" : "px-2.5");

  return (
    <div className="hidden min-[720px]:block">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 border-t border-[#e2e4e8] bg-[#faf9fd] px-5 py-2.5 text-xs">
        <span className="inline-flex items-center gap-1.5 font-bold text-foreground">
          <span aria-hidden="true" className="size-2 flex-none rounded-full" style={{ background: ancestry.color }} />
          <span>{ancestry.label}</span>
        </span>
        <span className="inline-flex items-baseline gap-1.5 text-[#4b5563]">
          <span className="font-semibold text-muted-foreground">Significant</span>
          {summary.tested > 0 ? (
            <span>
              <b className="font-bold text-[#584199] tabular-nums">{formatCount(summary.significant)}</b> of {formatCount(summary.tested)}
            </span>
          ) : (
            <span className="text-muted-foreground">No results</span>
          )}
        </span>
        {summary.af !== null ? (
          <span className="inline-flex items-baseline gap-1.5">
            <span className="font-semibold text-muted-foreground">Alt AF</span>
            <span className="font-mono text-[#4b5563] tabular-nums">{formatFreq(summary.af)}</span>
          </span>
        ) : null}
        {summary.threshold !== null ? (
          <span className="inline-flex items-baseline gap-1.5">
            <span className="font-semibold text-muted-foreground">Threshold</span>
            <span className="font-mono text-[#4b5563] tabular-nums">p &lt; {formatExponent(summary.threshold)}</span>
          </span>
        ) : null}
      </div>

      <div
        role="table"
        aria-label="Association results"
        aria-rowcount={page.total + 1}
        className="border-t border-[#e2e4e8]"
      >
        <div
          role="row"
          aria-rowindex={1}
          style={columns}
          className="sticky top-[65px] z-[6] grid items-stretch border-b border-[#e2e4e8] bg-white"
        >
          <div role="columnheader" className="flex items-center px-5 py-[11px] text-xs font-bold leading-normal text-[#4b5563]">
            Phenotype
          </div>
          <SortableHeader
            label="P-value"
            title="Sort by strongest p-value"
            sortDirection={filter.sort === "p" ? "ascending" : undefined}
            onSort={onSortChange ? () => onSortChange("p") : undefined}
            className="px-2.5"
          />
          <SortableHeader
            label="Effect (β)"
            title="Sort by largest effect"
            sortDirection={filter.sort === "effect" ? "descending" : undefined}
            onSort={onSortChange ? () => onSortChange("effect") : undefined}
            className={pad(!showCounts && !hasAf)}
          />
          {showCounts ? (
            <div role="columnheader" className={cn("flex min-w-0 items-center justify-end whitespace-nowrap py-[11px] text-right text-xs font-bold leading-normal text-[#4b5563]", pad(!hasAf))}>
              {countsLabel}
            </div>
          ) : null}
          {hasAf ? (
            <div role="columnheader" className="flex min-w-0 items-center justify-end whitespace-nowrap py-[11px] pl-2.5 pr-5 text-right text-xs font-bold leading-normal text-[#4b5563]">
              Alt AF
            </div>
          ) : null}
        </div>
        {rows.map((t, index) => (
          <SingleCohortRow
            key={view.code[t]}
            view={view}
            cols={cols}
            ancestryLabel={ancestry.label}
            t={t}
            rowIndex={page.start + index + 2}
            columns={columns}
            showCounts={showCounts}
            hasAf={hasAf}
            selected={selection === t}
            onSelect={(opener) => onSelect(t, true, opener)}
          />
        ))}
      </div>
    </div>
  );
}

function SortableHeader({
  label,
  title,
  sortDirection,
  onSort,
  className,
}: {
  label: string;
  title: string;
  sortDirection?: "ascending" | "descending";
  onSort?: () => void;
  className: string;
}) {
  const sorted = sortDirection !== undefined;
  const inner = (
    <>
      {sorted ? (
        <span aria-hidden="true" className="text-[#584199]">
          {sortDirection === "ascending" ? "↑" : "↓"}
        </span>
      ) : null}
      <span className={cn("truncate text-xs font-bold leading-normal", sorted ? "text-[#584199]" : "text-[#4b5563]")}>
        {label}
      </span>
    </>
  );
  return (
    <div
      role="columnheader"
      aria-sort={sortDirection}
      className={cn("min-w-0", sorted && "bg-[#f9f8fc]")}
    >
      {onSort ? (
        <button
          type="button"
          title={title}
          onClick={onSort}
          className={cn("flex h-full w-full min-w-0 items-center justify-end gap-1.5 py-[11px] hover:bg-[#f9f8fc]", className, focusRing)}
        >
          {inner}
        </button>
      ) : (
        <div className={cn("flex h-full w-full min-w-0 items-center justify-end gap-1.5 py-[11px]", className)}>
          {inner}
        </div>
      )}
    </div>
  );
}

function SingleCohortRow({
  view,
  cols,
  ancestryLabel,
  t,
  rowIndex,
  columns,
  showCounts,
  hasAf,
  selected,
  onSelect,
}: {
  view: FamilyView;
  cols: FamilyColumns | null;
  ancestryLabel: string;
  t: number;
  rowIndex: number;
  columns: CSSProperties;
  showCounts: boolean;
  hasAf: boolean;
  selected: boolean;
  onSelect: (opener: HTMLElement | null) => void;
}) {
  const category = view.categories[view.categoryOf[t]];
  const p = cols ? cols.p[t] : Number.NaN;
  const hasP = !Number.isNaN(p);
  const significant = hasP && cols !== null && cols.sig[t] === 1;
  const atFloor = hasP && cols !== null && cols.atFloor[t] === 1;
  const beta = cols ? cols.beta[t] : Number.NaN;
  const hasBeta = Number.isFinite(beta);
  const se = cols ? cols.se[t] : Number.NaN;
  const showSe = hasPositiveSe(se);
  const cc = cols ? formatCaseControl(cols.numCases[t], cols.numControls[t]) : null;
  const samples = cols && Number.isFinite(cols.numSamples[t]) ? formatCount(cols.numSamples[t]) : null;
  const countDisplay = cc ?? samples;
  const af = cols ? cols.af[t] : Number.NaN;
  const pad = (isLast: boolean) => (isLast ? "pl-2.5 pr-5" : "px-2.5");

  return (
    <div
      role="row"
      aria-rowindex={rowIndex}
      onClick={(event) => onSelect(event.currentTarget.querySelector("button"))}
      style={columns}
      className={cn("grid cursor-pointer items-stretch border-t border-[#eceef2] hover:bg-[#f9f8fc]", selected && SELECTED_ROW)}
    >
      <div role="cell" className="min-w-0 self-center px-5 py-[11px]">
        <button
          type="button"
          aria-pressed={selected}
          title={view.code[t]}
          className={cn("block max-w-full scroll-mt-[120px] break-words p-0 text-left text-sm font-semibold leading-[1.35] hover:text-[#584199]", focusRing)}
        >
          {view.label[t]}
        </button>
        <div className="mt-0.5 flex flex-wrap items-start gap-x-2 gap-y-0.5 text-xs leading-normal text-muted-foreground">
          <span className="inline-flex items-start gap-1.5">
            <span aria-hidden="true" className="mt-[5px] size-2 flex-none rounded-[2px] border border-foreground/10" style={{ background: category.tint }} />
            <span>{formatCategoryLabel(category.name)}</span>
          </span>
          {view.code[t] !== view.label[t] ? (
            <span className="font-mono text-[11px] text-muted-foreground">{view.code[t]}</span>
          ) : null}
        </div>
      </div>

      <div role="cell" className={cn("flex min-w-0 flex-col justify-center overflow-hidden px-2.5 py-2 text-right", significant && "bg-sig/[.045]")}>
        {hasP ? (
          <div className="flex items-baseline justify-end whitespace-nowrap">
            <PValueText
              p={p}
              atFloor={atFloor}
              typographic
              className={cn("text-[13px]", significant ? `font-bold ${SIG_ON_TINT}` : "text-[#4b5563]")}
            />
            {significant ? <span className="sr-only"> significant</span> : null}
          </div>
        ) : (
          <>
            <span aria-hidden="true" title={NO_RESULT(ancestryLabel)} className="text-muted-foreground">{NO_VALUE}</span>
            <span className="sr-only">{NO_RESULT(ancestryLabel)}</span>
          </>
        )}
      </div>

      <div role="cell" className={cn("flex min-w-0 flex-col justify-center overflow-hidden py-2 text-right", pad(!showCounts && !hasAf))}>
        {hasBeta ? (
          <>
            <div className="flex items-baseline justify-end gap-1 whitespace-nowrap font-mono text-[13px] leading-tight text-foreground">
              <span aria-hidden="true" className="font-sans text-[10px] text-[#4b5563]">{effectGlyph(beta)}</span>
              <span className="tabular-nums">{formatBeta(beta)}</span>
            </div>
            {showSe ? (
              <div className="mt-0.5 whitespace-nowrap font-mono text-[11px] leading-tight text-muted-foreground tabular-nums">
                SE {formatSe(se)}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <span aria-hidden="true" title="Effect size not supplied" className="text-muted-foreground">{NO_VALUE}</span>
            <span className="sr-only">Effect size not supplied</span>
          </>
        )}
      </div>

      {showCounts ? (
        <div role="cell" className={cn("flex min-w-0 items-center justify-end overflow-hidden py-2 text-right", pad(!hasAf))}>
          {countDisplay !== null ? (
            <span
              className="min-w-0 truncate font-mono text-xs text-[#4b5563] tabular-nums"
              title={cc !== null && cols ? `${formatCount(cols.numCases[t])} cases, ${formatCount(cols.numControls[t])} controls` : `${countDisplay} samples`}
            >
              {countDisplay}
            </span>
          ) : (
            <>
              <span aria-hidden="true" title="Sample count not supplied" className="text-muted-foreground">{NO_VALUE}</span>
              <span className="sr-only">Sample count not supplied</span>
            </>
          )}
        </div>
      ) : null}

      {hasAf ? (
        <div role="cell" className="flex min-w-0 items-center justify-end overflow-hidden py-2 pl-2.5 pr-5 text-right">
          {Number.isFinite(af) ? (
            <span className="min-w-0 truncate font-mono text-xs text-[#4b5563] tabular-nums">{formatFreq(af)}</span>
          ) : (
            <>
              <span aria-hidden="true" title="Allele frequency not supplied" className="text-muted-foreground">{NO_VALUE}</span>
              <span className="sr-only">Allele frequency not supplied</span>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A column header. The ancestry's colour caps it, and, when it has results, the
 * whole header is the button that sorts by it (a second press puts the strongest-anywhere
 * order back). The button sits INSIDE the columnheader, which is what carries `aria-sort`.
 */
function AncestryHeader({
  ancestry,
  poolsTitle,
  supplied,
  sorted,
  compactPadding = false,
  onSort,
}: {
  ancestry: AncestryInfo;
  /** What a pooled column's badge says it pools. */
  poolsTitle: string;
  supplied: boolean;
  sorted: boolean;
  compactPadding?: boolean;
  onSort: () => void;
}) {
  const color = ancestry.color;
  const compoundParts = ancestry.label.split(" · ").map((part) => part.trim());
  const isCompound = compoundParts.length === 2 && compoundParts[0].length > 0 && compoundParts[1].length > 0;
  const padX = compactPadding ? "px-2" : "px-2.5";

  const inner = isCompound ? (
    <>
      {sorted ? <span aria-hidden="true" className="mr-auto self-center text-[#584199]">↑</span> : null}
      <span className="flex min-w-0 flex-col items-end text-right leading-tight" title={ancestry.label}>
        <span className="flex max-w-full items-center gap-1 text-[10.5px] font-medium text-muted-foreground">
          <span aria-hidden="true" className="size-1.5 flex-none rounded-full" style={{ background: color }} />
          <span className="min-w-0 truncate">{compoundParts[0]}</span>
        </span>
        <span className="sr-only"> · </span>
        <span className="mt-0.5 flex max-w-full items-center gap-1">
          <span className="min-w-0 truncate text-xs font-bold text-foreground">{compoundParts[1]}</span>
          {ancestry.pooled ? (
            <span title={poolsTitle} className="flex-none rounded-[3px] bg-[#f1edf8] px-[5px] text-[10px] font-semibold text-[#584199]">pooled</span>
          ) : null}
        </span>
      </span>
    </>
  ) : (
    <>
      {sorted ? <span aria-hidden="true" className="mr-auto text-[#584199]">↑</span> : null}
      <span aria-hidden="true" className="size-2 flex-none rounded-full" style={{ background: color }} />
      <span className="min-w-0 truncate text-xs font-bold leading-normal" title={ancestry.label}>{ancestry.label}</span>
      {ancestry.pooled ? (
        <span title={poolsTitle} className="rounded-[3px] bg-[#f1edf8] px-[5px] text-[10px] font-semibold text-[#584199]">pooled</span>
      ) : null}
    </>
  );
  return (
    <div
      role="columnheader"
      aria-sort={sorted ? "ascending" : undefined}
      className={cn("min-w-0 border-l border-[#f0f1f5] border-t-[3px]", sorted && "bg-[#f9f8fc]")}
      style={{ borderTopColor: color }}
    >
      {supplied ? (
        <button
          type="button"
          title={`Sort by ${ancestry.label}`}
          onClick={onSort}
          className={cn(
            "flex h-full w-full min-w-0 items-center justify-end gap-1.5 hover:bg-[#f9f8fc]",
            padX,
            isCompound ? "py-2" : "py-[11px]",
            focusRing,
          )}
        >
          {inner}
        </button>
      ) : (
        <div className={cn("flex h-full w-full min-w-0 items-center justify-end gap-1.5", padX, isCompound ? "py-2" : "py-[11px]")}>
          {inner}
        </div>
      )}
    </div>
  );
}

function SummaryRow({
  rowIndex,
  columns,
  label,
  sticky = false,
  className,
  children,
}: {
  rowIndex: number;
  columns: CSSProperties;
  label: string;
  sticky?: boolean;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <div role="row" aria-rowindex={rowIndex} style={columns} className={cn("grid items-baseline bg-white", className)}>
      <div
        role="rowheader"
        className={cn(
          "bg-white text-[11px] font-semibold text-muted-foreground",
          sticky ? "sticky left-0 z-[2] border-r border-[#e8eaef] pl-5 pr-3" : "px-5",
        )}
      >
        {label}
      </div>
      {children}
    </div>
  );
}

function SummaryCell({ compactPadding = false, children }: { compactPadding?: boolean; children: React.ReactNode }) {
  return (
    <div role="cell" className={cn("min-w-0 whitespace-nowrap border-l border-[#f0f1f5] text-right", compactPadding ? "px-2" : "px-2.5")}>
      {children}
    </div>
  );
}

/** One data row. The label is the keyboard stop; a click anywhere on the row selects. */
function TableRow({
  view,
  t,
  rowIndex,
  columns,
  selected,
  scrollable = false,
  onSelect,
}: {
  view: FamilyView;
  t: number;
  rowIndex: number;
  columns: CSSProperties;
  selected: boolean;
  scrollable?: boolean;
  /** `opener` is the row's own button, whichever part of the row was clicked: it is the keyboard stop focus returns to. */
  onSelect: (opener: HTMLElement | null) => void;
}) {
  const category = view.categories[view.categoryOf[t]];
  return (
    <div
      role="row"
      aria-rowindex={rowIndex}
      onClick={(event) => onSelect(event.currentTarget.querySelector("button"))}
      style={columns}
      className={cn("group grid cursor-pointer items-stretch border-t border-[#eceef2] hover:bg-[#f9f8fc]", selected && SELECTED_ROW)}
    >
      <div
        role="cell"
        className={cn(
          "min-w-0 py-[11px]",
          scrollable
            ? cn(
                "sticky left-0 z-[2] flex flex-col justify-center border-r border-[#e8eaef] pl-5 pr-3",
                selected ? "bg-[#faf9fd] shadow-[inset_3px_0_0_#584199]" : "bg-white group-hover:bg-[#f9f8fc]",
              )
            : "self-center px-5",
        )}
      >
        <button
          type="button"
          aria-pressed={selected}
          title={view.code[t]}
          // scroll-mt clears the site header (65px) and the sticky column header (44px), so a row focused by
          // keyboard is never scrolled in underneath them (WCAG 2.2 "Focus Not Obscured").
          className={cn("block max-w-full scroll-mt-[120px] break-words p-0 text-left text-sm font-semibold leading-[1.35] hover:text-[#584199]", focusRing)}
        >
          {view.label[t]}
        </button>
        <div className="mt-0.5 flex items-start gap-1.5 text-xs leading-normal text-muted-foreground">
          <span aria-hidden="true" className="mt-[5px] size-2 flex-none rounded-[2px] border border-foreground/10" style={{ background: category.tint }} />
          <span>{formatCategoryLabel(category.name)}</span>
        </div>
      </div>
      {view.ancestries.map((ancestry, slot) => (
        <Cell key={ancestry.id} view={view} t={t} label={ancestry.label} panel={view.panelOf[slot]} compactPadding={scrollable} />
      ))}
    </div>
  );
}

/**
 * One (phenotype, ancestry) cell: the p-value, then beta beneath it. Three states, all
 * distinguishable without colour: a result; a dash (that ancestry was tested but
 * this phenotype has no result in it); and a hatched cell (the ancestry supplied
 * nothing at all for this variant).
 */
function Cell({
  view,
  t,
  label,
  panel,
  compactPadding = false,
}: {
  view: FamilyView;
  t: number;
  label: string;
  panel: number;
  compactPadding?: boolean;
}) {
  const base = cn("flex min-w-0 flex-col justify-center border-l border-[#f0f1f5] py-2", compactPadding ? "px-2" : "px-2.5");
  if (panel < 0) {
    return (
      <div role="cell" className={base} style={HATCH}>
        <span className="sr-only">{NO_RESULT(label)}</span>
      </div>
    );
  }
  const columns = view.cols[panel];
  const p = columns.p[t];
  if (Number.isNaN(p)) {
    return (
      <div role="cell" className={base}>
        <span aria-hidden="true" title={NO_RESULT(label)} className="text-right text-muted-foreground">{NO_VALUE}</span>
        <span className="sr-only">{NO_RESULT(label)}</span>
      </div>
    );
  }
  const significant = columns.sig[t] === 1;
  const atFloor = columns.atFloor[t] === 1;
  return (
    <div role="cell" className={cn(base, significant && "bg-sig/[.045]")}>
      <div className="flex items-baseline justify-end whitespace-nowrap">
        {/* `significant` is deliberately not passed: it paints --sig, which fails on this cell's own tint (see SIG_ON_TINT). */}
        <PValueText
          p={p}
          atFloor={atFloor}
          typographic
          className={cn("text-[13px]", significant ? `font-bold ${SIG_ON_TINT}` : "text-[#4b5563]")}
        />
        {/* Bold, red and tinted for the eye; this is the same fact for a screen reader. */}
        {significant ? <span className="sr-only"> significant</span> : null}
      </div>
      <div className={cn("mt-1 flex items-baseline justify-end gap-[5px] whitespace-nowrap text-[11.5px] leading-none", significant ? "text-[#4b5563]" : "text-muted-foreground")}>
        <span className="font-sans font-semibold">β</span>
        <span className="font-mono">{formatBeta(columns.beta[t])}</span>
      </div>
    </div>
  );
}
