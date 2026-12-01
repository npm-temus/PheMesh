"use client";

import type { KeyboardEvent, RefObject } from "react";
import Link from "@/components/DatasetLink";
import { useDataset } from "@/components/DatasetProvider";
import { ArrowRightIcon, XIcon } from "lucide-react";
import { linkButton } from "@/features/variant-page/controls";
import type { FamilyView, Selection } from "@/features/variant-page/family";
import { effectGlyph, formatBeta, formatCaseControl, formatCount, formatFreq, formatSe, hasPositiveSe, MINUS } from "@/features/variant-page/format";
import { FOREST_HEIGHT, FOREST_WIDTH, forestRows, forestScale, interval, type ForestRow } from "@/features/variant-page/forest";
import { PValueText } from "@/features/variant-page/p-value-text";
import { PhenotypeFinder } from "@/features/variant-page/phenotype-finder";
import { createAncestryLookup, type Ancestry, type AncestryLookup } from "@/lib/ancestry";
import { consequenceAnnotation } from "@/lib/consequences";
import { datasetGroupNoun } from "@/lib/datasets";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * While the sheet is up, Tab and Shift+Tab go round it instead of out of it: the page behind the scrim is
 * unreachable by pointer, so it must be unreachable by keyboard too (the explorer also makes it inert).
 */
function keepTabInside(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/** The page's one detail view: below 1100px a bottom sheet, from 1100px a sticky rail. */
export function Inspector({
  view,
  selection,
  open,
  closeRef,
  onClose,
  onFind,
  visibleAncestries,
  onShowAllGroups,
}: {
  view: FamilyView;
  selection: Selection | null;
  open: boolean;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onFind: (t: number) => void;
  visibleAncestries?: ReadonlySet<Ancestry>;
  onShowAllGroups?: () => void;
}) {
  return (
    <aside
      aria-label="Selected phenotype"
      data-open={open}
      onKeyDown={open ? keepTabInside : undefined}
      className={cn(
        "fixed inset-x-0 bottom-0 z-[60] max-h-[86vh] overflow-y-auto overflow-x-hidden rounded-t-md bg-white shadow-[0_-12px_40px_rgba(20,16,40,.28)]",
        /* Visible at once on open, hidden only after the slide-out ends. A `visibility` that fades in is still hidden at
           t=0, which is exactly when the focus effect runs, so focus() silently fails and never reaches the sheet.
           The slide is the `transform` property, as in the design: Tailwind's translate-* utilities set `translate`,
           which a `transition: transform` does not animate. */
        "invisible [transform:translateY(104%)] [transition:transform_200ms_ease-out,visibility_0s_linear_200ms] motion-reduce:transition-none",
        "data-[open=true]:visible data-[open=true]:[transform:translateY(0)] data-[open=true]:[transition:transform_200ms_ease-out,visibility_0s] motion-reduce:data-[open=true]:transition-none",
        "min-[1100px]:visible min-[1100px]:sticky min-[1100px]:inset-x-auto min-[1100px]:bottom-auto min-[1100px]:top-20 min-[1100px]:z-auto",
        "min-[1100px]:max-h-[calc(100vh-96px)] min-[1100px]:[transform:none] min-[1100px]:self-start min-[1100px]:rounded-[6px] min-[1100px]:border min-[1100px]:border-[#e2e4e8] min-[1100px]:shadow-none",
      )}
    >
      <div
        role={open ? "dialog" : undefined}
        aria-modal={open ? "true" : undefined}
        aria-label={open ? "Selected phenotype" : undefined}
      >
        <div className="flex justify-center pt-2 min-[1100px]:hidden">
          <span aria-hidden="true" className="h-1 w-10 rounded-[2px] bg-[#d4d7de]" />
        </div>
        {selection === null ? (
          <div className="px-4 py-6 text-sm text-[#4b5563]">No phenotype selected.</div>
        ) : (
          <InspectorBody
            view={view}
            selection={selection}
            closeRef={closeRef}
            onClose={onClose}
            onFind={onFind}
            visibleAncestries={visibleAncestries}
            onShowAllGroups={onShowAllGroups}
          />
        )}
      </div>
    </aside>
  );
}

function InspectorBody({
  view,
  selection,
  closeRef,
  onClose,
  onFind,
  visibleAncestries,
  onShowAllGroups,
}: {
  view: FamilyView;
  selection: Selection;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onFind: (t: number) => void;
  visibleAncestries?: ReadonlySet<Ancestry>;
  onShowAllGroups?: () => void;
}) {
  const { t } = selection;
  const group = datasetGroupNoun(useDataset());
  const category = view.categories[view.categoryOf[t]];
  const allRows = forestRows(view, t);
  const filteredRows = visibleAncestries ? allRows.filter((row) => visibleAncestries.has(row.ancestry)) : allRows;
  const rows = filteredRows.length > 0 ? filteredRows : allRows;
  const isFiltered = rows.length < allRows.length;
  const compactEntries = rows.length >= 5;
  const scale = forestScale(rows);
  const ancestries = createAncestryLookup(view.ancestries);
  const consequence = consequenceAnnotation(view.consequence[t]);
  // The phenotype page is per ancestry; open it where this phenotype is strongest.
  const strongest = view.panels[view.bestPanel[t]].ancestry;

  return (
    <>
      <div className="border-b border-[#e2e4e8] bg-[#faf9fd] p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#74628f]">Selected phenotype</p>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            onClick={onClose}
            className={cn("-my-3 -mr-3 inline-flex min-h-11 min-w-11 items-center justify-center text-[#4b5563] min-[1100px]:hidden", focusRing)}
          >
            <XIcon className="size-[18px]" aria-hidden="true" />
          </button>
        </div>
        {selection.missingFocus !== null ? (
          <p role="status" className="mt-3 rounded border border-[#e9d9a6] bg-caution-soft px-2.5 py-2 text-xs leading-[1.45] text-[#7a4a06]">
            No result was supplied for &ldquo;{selection.missingFocus}&rdquo; for this variant, so the strongest result is shown instead.
          </p>
        ) : null}
        <PhenotypeFinder view={view} onPick={onFind} />
        <h3 className="mt-3 break-words text-xl font-bold leading-[1.25] tracking-[-0.01em]">{view.label[t]}</h3>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs leading-normal text-muted-foreground">
          <span className="inline-flex min-h-[22px] items-center rounded px-2 font-semibold text-[#374151]" style={{ background: category.tint }}>
            {formatCategoryLabel(category.name)}
          </span>
          <span className="break-words font-mono">{view.code[t]}</span>
        </div>
        {consequence ? (
          <dl className="mt-3 text-xs leading-normal">
            <dt className="font-semibold text-muted-foreground">Consequence</dt>
            <dd className="mt-0.5 break-words">{consequence}</dd>
          </dl>
        ) : null}
      </div>

      <div className="px-4 pb-3 pt-1.5">
        {rows.length === 1 ? (
          <SingleCohortEntry row={rows[0]} scale={scale} ancestries={ancestries} />
        ) : (
          rows.map((row) => (
            <ForestEntry key={row.ancestry} row={row} scale={scale} ancestries={ancestries} compact={compactEntries} />
          ))
        )}
        <div aria-hidden="true" className="relative h-[22px] border-t border-[#cbc6d2]">
          {[-scale.step, 0, scale.step].map((tick) => (
            <span
              key={tick}
              className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-[10px] font-mono tabular-nums text-muted-foreground before:mx-auto before:mb-[2px] before:block before:h-[4px] before:w-px before:bg-[#b5afc0] before:content-['']"
              style={{ left: `${(scale.x(tick) / FOREST_WIDTH) * 100}%` }}
            >
              {tick === 0 ? "0" : `${tick > 0 ? "+" : MINUS}${Math.abs(tick)}`}
            </span>
          ))}
        </div>
        <p className="mt-0.5 text-center text-[10px] leading-[1.4] text-muted-foreground">
          {forestCaption(rows)}
        </p>
        {rows.length > 1 ? (
          <p className="mt-1 text-center text-[10px] leading-[1.4] text-muted-foreground">
            <span className="font-bold text-sig">Bold red</span> p-values pass that {group}’s Bonferroni threshold.
          </p>
        ) : null}
        {isFiltered && onShowAllGroups ? (
          <p className="mt-1.5 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
            <span>Showing {rows.length} of {allRows.length} groups</span>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={onShowAllGroups} className={cn("inline-flex min-h-6 items-center px-1 text-[11px]", linkButton, focusRing)}>
              Show all
            </button>
          </p>
        ) : null}
      </div>
      {/* The way on, pinned at the foot of the panel so it stays reachable when many groups stack. */}
      <div className="sticky bottom-0 border-t border-[#eceef2] bg-white px-4 py-3">
        <Link
          href={`/pheno/${encodeURIComponent(view.code[t])}?ancestry=${strongest}`}
          className={cn(
            "flex min-h-11 items-center justify-between gap-2 rounded-[6px] border border-[#584199] bg-white px-3 text-[13px] font-semibold text-[#584199] hover:bg-[#f9f8fc] hover:no-underline sm:min-h-[38px]",
            focusRing,
          )}
        >
          Open phenotype page
          <ArrowRightIcon className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
    </>
  );
}

function forestCaption(rows: readonly ForestRow[]): string {
  const anyCi = rows.some((row) => interval(row) !== null);
  const missingSe = rows.some((row) => row.beta !== null && interval(row) === null);
  if (rows.length === 1) {
    return `Effect size (β)${anyCi ? " with 95% CI" : ""} · phenotype’s own scale`;
  }
  if (!anyCi) return "Effect size (β) on a shared scale · phenotype’s own scale";
  return missingSe
    ? "Effect size (β) on a shared scale, with 95% CI where SE supplied · phenotype’s own scale"
    : "Effect size (β) with 95% CI on a shared scale · phenotype’s own scale";
}

function ForestTrack({
  row,
  scale,
  color,
  dim,
  compact = false,
}: {
  row: ForestRow;
  scale: ReturnType<typeof forestScale>;
  color: string;
  dim?: string | false;
  compact?: boolean;
}) {
  const ci = interval(row);
  const estimate = row.beta !== null;
  return (
    <svg viewBox={`0 0 ${FOREST_WIDTH} ${FOREST_HEIGHT}`} aria-hidden="true" className={cn(compact ? "mt-1" : "mt-2", "block h-auto w-full", dim)}>
      <path
        d={`M ${scale.x(-scale.step)} 13 H ${scale.x(scale.step)}`}
        stroke="#e8e5ec"
        strokeWidth={1.5}
        strokeLinecap="round"
      />
      <line x1={scale.x(0)} x2={scale.x(0)} y1={0} y2={FOREST_HEIGHT} stroke="#bcb5c9" strokeDasharray="3 3" />
      {estimate ? (
        <g stroke={color} strokeWidth={2}>
          {ci ? (
            <>
              <line x1={scale.x(ci[0])} x2={scale.x(ci[1])} y1={13} y2={13} />
              <line x1={scale.x(ci[0])} x2={scale.x(ci[0])} y1={8} y2={18} />
              <line x1={scale.x(ci[1])} x2={scale.x(ci[1])} y1={8} y2={18} />
            </>
          ) : null}
          <circle cx={scale.x(row.beta!)} cy={13} r={4.5} fill={color} stroke="#fff" strokeWidth={1.5} />
        </g>
      ) : null}
    </svg>
  );
}

/** Single-cohort detail block: structured metric grid resting directly above the forest track and axis. */
function SingleCohortEntry({ row, scale, ancestries }: { row: ForestRow; scale: ReturnType<typeof forestScale>; ancestries: AncestryLookup }) {
  const color = ancestries.color(row.ancestry);
  const estimate = row.beta !== null;
  const positiveSe = hasPositiveSe(row.se);
  const caseControl = formatCaseControl(row.numCases, row.numControls);
  const sampleLabel = caseControl !== null ? "Cases / Controls" : row.numSamples !== null ? "Samples" : null;
  const sampleValue = caseControl ?? (row.numSamples !== null ? formatCount(row.numSamples) : null);
  const hasAf = row.af !== null;
  const hasSampleTile = sampleLabel !== null && sampleValue !== null;
  const tileCount = 1 + Number(hasAf) + Number(hasSampleTile);
  const dim = !row.supplied && "opacity-70";

  return (
    <div className="border-b border-[#eceef2] pt-3 pb-1.5 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden="true" className={cn("size-2 flex-none rounded-full", dim)} style={{ background: color }} />
        <span className={cn("text-[13px] font-bold", dim)}>{ancestries.label(row.ancestry)}</span>
        {row.significant ? (
          <span className="inline-flex items-center rounded-md border border-[#f5c2c7] bg-[#fef2f2] px-2 py-0.5 text-[11px] font-semibold leading-none text-[#b91c1c]">
            Significant
          </span>
        ) : null}
        {row.p !== null ? (
          <PValueText
            p={row.p}
            atFloor={row.atFloor}
            significant={row.significant}
            typographic
            className={cn("ml-auto text-sm leading-none", !row.significant && "text-[#4b5563]")}
          />
        ) : null}
      </div>

      <dl className="mt-2.5 grid grid-cols-2 gap-2">
        <div className={cn("rounded-[5px] border border-[#eceef2] bg-[#faf9fd] px-2.5 py-2", tileCount === 1 && "col-span-2")}>
          <dt className="text-[11px] font-medium text-muted-foreground">Effect (β)</dt>
          <dd className="mt-0.5">
            {estimate ? (
              <>
                <span className="inline-flex items-baseline gap-1 font-mono text-[13px] font-semibold tabular-nums text-foreground">
                  <span aria-hidden="true" className="font-sans text-[10px] font-normal leading-none text-[#4b5563]">
                    {effectGlyph(row.beta)}
                  </span>
                  <span>{formatBeta(row.beta)}</span>
                </span>
                {positiveSe ? (
                  <span className="mt-0.5 block font-mono text-[11px] tabular-nums text-muted-foreground">
                    SE {formatSe(row.se)}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="block text-xs text-muted-foreground">
                {row.supplied ? "Estimate not supplied" : "No result supplied"}
              </span>
            )}
          </dd>
        </div>

        {hasAf ? (
          <div className="rounded-[5px] border border-[#eceef2] bg-[#faf9fd] px-2.5 py-2">
            <dt className="text-[11px] font-medium text-muted-foreground">Alt AF</dt>
            <dd className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums text-foreground">
              {formatFreq(row.af)}
            </dd>
          </div>
        ) : null}

        {hasSampleTile ? (
          <div className={cn("rounded-[5px] border border-[#eceef2] bg-[#faf9fd] px-2.5 py-2", tileCount === 3 && "col-span-2")}>
            <dt className="text-[11px] font-medium text-muted-foreground">{sampleLabel}</dt>
            <dd className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums text-foreground">
              {sampleValue}
            </dd>
          </div>
        ) : null}
      </dl>

      <ForestTrack row={row} scale={scale} color={color} dim={dim} />
    </div>
  );
}

/** One ancestry: its name, its p-value (bold and red when it passes), its stats, and a forest track of beta with its 95% interval. */
function ForestEntry({
  row,
  scale,
  ancestries,
  compact = false,
}: {
  row: ForestRow;
  scale: ReturnType<typeof forestScale>;
  ancestries: AncestryLookup;
  compact?: boolean;
}) {
  const color = ancestries.color(row.ancestry);
  const estimate = row.beta !== null;
  const line = estimate
    ? `${effectGlyph(row.beta)} β ${formatBeta(row.beta)}${hasPositiveSe(row.se) ? ` (SE ${formatSe(row.se)})` : ""}`
    : row.supplied ? "Estimate not supplied" : "No result supplied";
  const caseControl = formatCaseControl(row.numCases, row.numControls);
  // The design dims a whole row with no result to 70%. That would put its text line at 3.6:1, so only the name, dot
  // and axis are dimmed (the name is still 5.3:1) and the line is the muted token at full strength.
  const dim = !row.supplied && "opacity-70";
  return (
    <div className={cn("border-b border-[#eceef2] last:border-b-0 last:pb-0", compact ? "pb-1 pt-2" : "pb-1.5 pt-3")}>
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className={cn("size-2 flex-none rounded-full", dim)} style={{ background: color }} />
        <span className={cn("text-[13px] font-bold", dim)}>{ancestries.label(row.ancestry)}</span>
        {row.p !== null ? (
          <PValueText
            p={row.p}
            atFloor={row.atFloor}
            significant={row.significant}
            typographic
            className={cn("ml-auto text-sm leading-none", !row.significant && "text-[#4b5563]")}
          />
        ) : null}
        {/* Bold and red for the eye; this is the same fact for a screen reader, as in the matrix, the cards and the finder. */}
        {row.significant ? <span className="sr-only"> significant</span> : null}
      </div>
      <div className={cn(compact ? "mt-0.5" : "mt-1", "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs leading-normal", row.supplied ? "text-[#4b5563]" : "text-muted-foreground")}>
        <span className="font-mono tabular-nums">{line}</span>
        {row.af !== null ? (
          <span className="font-mono text-[11px] text-muted-foreground">
            Alt AF {formatFreq(row.af)}
          </span>
        ) : null}
      </div>
      {caseControl !== null ? (
        <p className="mt-0.5 text-xs text-muted-foreground">Cases / Controls <span className="font-mono tabular-nums">{caseControl}</span></p>
      ) : row.numSamples !== null ? (
        <p className="mt-0.5 text-xs text-muted-foreground">Samples <span className="font-mono tabular-nums">{formatCount(row.numSamples)}</span></p>
      ) : null}
      <ForestTrack row={row} scale={scale} color={color} dim={dim} compact={compact} />
    </div>
  );
}
