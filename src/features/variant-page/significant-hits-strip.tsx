"use client";

import type { FamilyView } from "@/features/variant-page/family";
import { formatCount, formatPShort } from "@/features/variant-page/format";
import { createAncestryLookup } from "@/lib/ancestry";
import { cn, focusRing } from "@/lib/utils";

/** Show all significant pills up to this count; past it show the top 6 plus a "+N more" jump. */
const INLINE_MAX = 8;
const TRUNCATED_VISIBLE = 6;

/**
 * Clickable summary strip of the variant's top significant phenotypes, ranked by
 * strongest p-value. Gives immediate visibility into every significant peak on
 * multi-lane landscapes where the results table sits below the fold.
 */
export function SignificantHitsStrip({
  view,
  selected,
  onSelect,
  onShowAllSignificant,
}: {
  view: FamilyView;
  selected: number | null;
  onSelect: (t: number, openDetails: boolean, opener?: HTMLElement | null) => void;
  onShowAllSignificant?: () => void;
}) {
  const total = view.sigByX.length;
  if (total === 0) return null;

  const ancestries = createAncestryLookup(view.ancestries);
  const limit = total <= INLINE_MAX ? total : TRUNCATED_VISIBLE;
  const shown: number[] = [];
  for (let i = 0; i < view.ranked.length && shown.length < limit; i += 1) {
    const t = view.ranked[i];
    if (view.sig[t] === 1) shown.push(t);
  }
  const remaining = total - shown.length;

  return (
    <div
      role="group"
      aria-label="Significant phenotypes"
      className="flex flex-wrap items-center gap-1.5 border-t border-[#e2e4e8] bg-[#faf9fd] px-5 py-2.5"
    >
      <span className="mr-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
        Significant hits
      </span>
      {shown.map((t) => {
        const isSelected = selected === t;
        const category = view.categories[view.categoryOf[t]];
        const bestPanel = view.bestPanel[t];
        const cols = view.cols[bestPanel];
        const pText = formatPShort(cols.p[t], cols.atFloor[t] === 1);
        const groupLabel = ancestries.label(view.panels[bestPanel].ancestry);
        const singleCohort = view.ancestries.length === 1;
        return (
          <button
            key={view.code[t]}
            type="button"
            aria-pressed={isSelected}
            title={singleCohort ? `${view.label[t]} (${pText})` : `${view.label[t]} · strongest in ${groupLabel} (${pText})`}
            onClick={(event) => onSelect(t, true, event.currentTarget)}
            className={cn(
              "inline-flex min-h-[28px] max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-tight transition-colors",
              isSelected
                ? "border-[#584199] bg-[#584199] text-white"
                : "border-[#e2e4e8] bg-white text-[#374151] hover:border-[#584199]/40 hover:bg-[#f9f8fc]",
              focusRing,
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-2 flex-none rounded-[2px] border",
                isSelected ? "border-white/60" : "border-black/15",
              )}
              style={{ backgroundColor: category.tint }}
            />
            <span className="max-w-[180px] truncate font-medium">{view.label[t]}</span>
            <span
              className={cn(
                "flex-none font-mono text-[11px] tabular-nums",
                isSelected ? "text-white/85" : "text-muted-foreground",
              )}
            >
              {pText}
            </span>
          </button>
        );
      })}
      {remaining > 0 && onShowAllSignificant ? (
        <button
          type="button"
          onClick={onShowAllSignificant}
          className={cn(
            "inline-flex min-h-[28px] items-center rounded-md border border-dashed border-[#c9c3d8] bg-white px-2 py-1 text-xs font-semibold text-[#584199] transition-colors hover:border-[#584199]/60 hover:bg-[#f9f8fc]",
            focusRing,
          )}
        >
          +{formatCount(remaining)} more in table
        </button>
      ) : null}
    </div>
  );
}
