import type { CSSProperties } from "react";
import { SELECTED_ROW, SIG_ON_TINT } from "@/features/variant-page/controls";
import type { FamilyView } from "@/features/variant-page/family";
import {
  effectGlyph,
  formatBeta,
  formatCaseControl,
  formatCount,
  formatFreq,
  formatPShort,
  formatSe,
  hasPositiveSe,
  NO_VALUE,
} from "@/features/variant-page/format";
import type { TablePage } from "@/features/variant-page/table-model";
import { createAncestryLookup, pooledTitle } from "@/lib/ancestry";
import { isPValueUnderflow } from "@/lib/pvalues";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";

/**
 * Literal class names, so Tailwind sees them: a card gives each stratum enough room for its full
 * label (two across on narrow phones, up to three or four once the viewport widens) so multi-word
 * labels like CLSA strata never collapse to the same prefix.
 */
const CARD_COLUMNS = [
  "grid-cols-1",
  "grid-cols-1",
  "grid-cols-2",
  "grid-cols-2 min-[520px]:grid-cols-3",
  "grid-cols-2 min-[560px]:grid-cols-4",
] as const;

const HATCH: CSSProperties = {
  backgroundColor: "#fafafc",
  backgroundImage: "repeating-linear-gradient(135deg, transparent 0 5px, #eceef2 5px 6px)",
};

/**
 * The matrix for narrow screens (under 720px, where four 148px columns cannot fit):
 * a grid of ancestry summaries (two across), then one tappable card per phenotype with
 * the ancestries' p-values and effect sizes. The same facts as the table, stacked.
 */
export function ResultsCards({
  view,
  selection,
  page,
  onSelect,
}: {
  view: FamilyView;
  selection: number | null;
  page: TablePage;
  onSelect: (t: number, openDetails: boolean, opener?: HTMLElement | null) => void;
}) {
  const rows = Array.from(page.rows);
  const singleCohort = view.ancestries.length === 1;
  const poolsTitle = pooledTitle(createAncestryLookup(view.ancestries));
  return (
    <div className="border-t border-[#e2e4e8] min-[720px]:hidden">
      <div className={`grid ${singleCohort ? "grid-cols-1" : "grid-cols-2"} gap-px bg-[#e2e4e8]`}>
        {view.summaries.map((summary, slot) => {
          const ancestry = view.ancestries[slot];
          if (singleCohort) {
            return (
              <div key={summary.ancestry} className="min-w-0 border-t-[3px] bg-white px-4 py-2.5" style={{ borderTopColor: ancestry.color }}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="flex min-w-0 items-center gap-1.5 text-xs font-bold leading-normal">
                    <span className="min-w-0 truncate" title={ancestry.label}>{ancestry.label}</span>
                  </span>
                  {summary.af !== null ? (
                    <span className="font-mono text-xs text-[#4b5563]">
                      Alt AF {formatFreq(summary.af)}
                    </span>
                  ) : null}
                </div>
                <span className="mt-1 block text-xs leading-normal text-muted-foreground">
                  {summary.tested > 0 ? (
                    <>
                      <b className="text-[18px] text-[#584199] tabular-nums">{formatCount(summary.significant)}</b> of {formatCount(summary.tested)} significant
                    </>
                  ) : "No results"}
                </span>
              </div>
            );
          }
          return (
            <div key={summary.ancestry} className="min-w-0 border-t-[3px] bg-white px-3 py-2.5" style={{ borderTopColor: ancestry.color }}>
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-bold leading-normal">
                <span className="min-w-0 truncate" title={ancestry.label}>{ancestry.label}</span>
                {ancestry.pooled ? (
                  <span title={poolsTitle} className="flex-none rounded-[3px] bg-[#f1edf8] px-[5px] text-[10px] font-semibold text-[#584199]">
                    pooled
                  </span>
                ) : null}
              </span>
              <span className="mt-1 block text-xs leading-normal text-muted-foreground">
                {summary.tested > 0 ? (
                  <>
                    <b className="text-[18px] text-[#584199]">{formatCount(summary.significant)}</b> significant
                  </>
                ) : "No results"}
              </span>
            </div>
          );
        })}
      </div>
      <ul aria-label="Association results">
        {rows.map((t) => (
          <li key={view.code[t]} className="border-t border-[#eceef2]">
            {singleCohort ? (
              <SingleCohortCard view={view} t={t} selected={selection === t} onSelect={(card) => onSelect(t, true, card)} />
            ) : (
              <ResultCard view={view} t={t} poolsTitle={poolsTitle} selected={selection === t} onSelect={(card) => onSelect(t, true, card)} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SingleCohortCard({
  view,
  t,
  selected,
  onSelect,
}: {
  view: FamilyView;
  t: number;
  selected: boolean;
  onSelect: (card: HTMLElement) => void;
}) {
  const category = view.categories[view.categoryOf[t]];
  const ancestry = view.ancestries[0];
  const panel = view.panelOf[0];
  const cols = panel >= 0 ? view.cols[panel] : null;
  const p = cols ? cols.p[t] : Number.NaN;
  const supplied = !Number.isNaN(p);
  const significant = supplied && cols !== null && cols.sig[t] === 1;
  const atFloor = supplied && cols !== null && cols.atFloor[t] === 1;
  const beta = cols ? cols.beta[t] : Number.NaN;
  const se = cols ? cols.se[t] : Number.NaN;
  const af = cols ? cols.af[t] : Number.NaN;
  const cc = cols ? formatCaseControl(cols.numCases[t], cols.numControls[t]) : null;
  const samples = cols && Number.isFinite(cols.numSamples[t]) ? formatCount(cols.numSamples[t]) : null;
  const secondaryTone = significant ? "text-[#4b5563]" : "text-muted-foreground";

  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={(event) => onSelect(event.currentTarget)}
      className={cn("block min-h-14 w-full px-4 py-3 text-left", selected && SELECTED_ROW, focusRing)}
    >
      <span className="block break-words text-[15px] font-semibold leading-[1.3]">{view.label[t]}</span>
      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-normal text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-[2px] border border-foreground/10" style={{ background: category.tint }} />
          <span>{formatCategoryLabel(category.name)}</span>
        </span>
        {view.code[t] !== view.label[t] ? (
          <span className="font-mono text-[11px] text-muted-foreground">{view.code[t]}</span>
        ) : null}
      </span>
      <span
        className={cn(
          "mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-[4px] px-2.5 py-1.5",
          significant ? "bg-sig/[.045]" : "bg-[#f8f9fb]",
        )}
      >
        {supplied ? (
          <>
            <span
              className={cn(
                "whitespace-nowrap font-mono text-xs",
                significant ? `font-semibold ${SIG_ON_TINT}` : "font-medium text-[#4b5563]",
              )}
            >
              p{atFloor || isPValueUnderflow(p) ? " " : " = "}{formatPShort(p, atFloor)}
              {significant ? <span className="sr-only"> (significant)</span> : null}
            </span>
            {Number.isFinite(beta) ? (
              <span className="whitespace-nowrap font-mono text-[11.5px] text-[#4b5563]">
                <span aria-hidden="true" className="font-sans">{effectGlyph(beta)} </span>
                <span className="font-sans font-semibold">β</span>{" "}
                {formatBeta(beta)}
                {hasPositiveSe(se) ? ` (SE ${formatSe(se)})` : ""}
              </span>
            ) : null}
            {Number.isFinite(af) ? (
              <span className={cn("whitespace-nowrap font-mono text-[11.5px]", secondaryTone)}>
                Alt AF {formatFreq(af)}
              </span>
            ) : null}
            {cc !== null ? (
              <span className={cn("whitespace-nowrap font-mono text-[11.5px]", secondaryTone)}>
                {cc}
              </span>
            ) : samples !== null ? (
              <span className={cn("whitespace-nowrap font-mono text-[11.5px]", secondaryTone)}>
                Samples {samples}
              </span>
            ) : null}
          </>
        ) : (
          <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">
            <span aria-hidden="true" title={`No result supplied for ${ancestry.label}`}>{NO_VALUE}</span>
            <span className="sr-only"> (no result supplied)</span>
          </span>
        )}
      </span>
    </button>
  );
}

function ResultCard({
  view,
  t,
  poolsTitle,
  selected,
  onSelect,
}: {
  view: FamilyView;
  t: number;
  poolsTitle: string;
  selected: boolean;
  onSelect: (card: HTMLElement) => void;
}) {
  const category = view.categories[view.categoryOf[t]];
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={(event) => onSelect(event.currentTarget)}
      className={cn("block min-h-14 w-full px-4 py-3 text-left", selected && SELECTED_ROW, focusRing)}
    >
      <span className="block break-words text-[15px] font-semibold leading-[1.3]">{view.label[t]}</span>
      <span className="mt-0.5 flex items-start gap-1.5 text-xs leading-normal text-muted-foreground">
        <span aria-hidden="true" className="mt-[5px] size-2 flex-none rounded-[2px] border border-foreground/10" style={{ background: category.tint }} />
        <span>{formatCategoryLabel(category.name)}</span>
      </span>
      <span className={`mt-2 grid ${CARD_COLUMNS[Math.min(view.ancestries.length, 4)]} gap-1.5`}>
        {view.ancestries.map((ancestry, slot) => {
          const panel = view.panelOf[slot];
          const untested = panel < 0;
          const p = untested ? Number.NaN : view.cols[panel].p[t];
          const supplied = !Number.isNaN(p);
          const significant = supplied && view.cols[panel].sig[t] === 1;
          return (
            <span
              key={ancestry.id}
              style={untested ? HATCH : undefined}
              title={untested ? `No results for ${ancestry.label}` : undefined}
              className={cn(
                "flex min-w-0 flex-col gap-0.5 rounded-[4px] px-2 py-1.5",
                !untested && (significant ? "bg-sig/[.045]" : "bg-[#f8f9fb]"),
              )}
            >
              <span className="flex min-w-0 items-center gap-1 text-[10px] font-semibold text-[#4b5563]">
                <span aria-hidden="true" className="size-1.5 flex-none rounded-full" style={{ background: ancestry.color }} />
                <span className="min-w-0 truncate" title={ancestry.label}>{ancestry.label}</span>
                {ancestry.pooled ? (
                  <span title={poolsTitle} className="flex-none rounded-[3px] bg-[#f1edf8] px-1 text-[9px] font-semibold text-[#584199]">
                    pooled
                  </span>
                ) : null}
              </span>
              {untested ? (
                <span className="min-h-[16px] text-[11.5px] text-muted-foreground">
                  <span className="sr-only"> (no result supplied)</span>
                </span>
              ) : supplied ? (
                <>
                  <span
                    className={cn(
                      "whitespace-nowrap font-mono text-[11.5px]",
                      significant ? `font-semibold ${SIG_ON_TINT}` : "font-medium text-[#4b5563]",
                    )}
                  >
                    {formatPShort(p, view.cols[panel].atFloor[t] === 1)}
                    {significant ? <span className="sr-only"> (significant)</span> : null}
                  </span>
                  <span className={cn("flex items-baseline gap-1 whitespace-nowrap font-mono text-[10.5px] leading-tight", significant ? "text-[#4b5563]" : "text-muted-foreground")}>
                    <span className="font-sans font-semibold">β</span>
                    <span>{formatBeta(view.cols[panel].beta[t])}</span>
                  </span>
                </>
              ) : (
                <span className="whitespace-nowrap font-mono text-[11.5px] text-muted-foreground">
                  <span aria-hidden="true" title={`No result supplied for ${ancestry.label}`}>{NO_VALUE}</span>
                  <span className="sr-only"> (no result supplied)</span>
                </span>
              )}
            </span>
          );
        })}
      </span>
    </button>
  );
}
