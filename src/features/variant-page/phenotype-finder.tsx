"use client";

import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { SearchIcon } from "lucide-react";
import type { FamilyView } from "@/features/variant-page/family";
import { formatCount, formatPShort } from "@/features/variant-page/format";
import { findPhenotypes, FIND_LIMIT } from "@/features/variant-page/phenotype-search";
import { createAncestryLookup } from "@/lib/ancestry";
import { cn, formatCategoryLabel } from "@/lib/utils";

/**
 * Jump the inspector to any phenotype by name, without scrolling the table to it.
 *
 * A combobox in the ARIA sense: the input owns a listbox of options and tells
 * assistive technology which one the arrow keys are on. Escape is handled here
 * first (it dismisses the list, then clears the text) and only reaches the
 * page-level handler that closes the details sheet when there is nothing left to dismiss.
 */
export function PhenotypeFinder({ view, onPick }: { view: FamilyView; onPick: (t: number) => void }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const ancestries = createAncestryLookup(view.ancestries);
  const { hits, total } = useMemo(() => findPhenotypes(view, query), [view, query]);

  const searching = query.trim().length > 0;
  const expanded = open && hits.length > 0;
  const current = Math.min(active, Math.max(0, hits.length - 1));
  const optionId = (index: number) => `${listId}-option-${index}`;

  // The list can be taller than what is left of the sheet or rail it sits in, and aria-activedescendant moves no
  // scroll position: bring the active option into view as the arrow keys reach it.
  useEffect(() => {
    if (expanded) document.getElementById(optionId(current))?.scrollIntoView?.({ block: "nearest" });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- optionId is derived from listId, which never changes
  }, [expanded, current]);

  const pick = (t: number) => {
    setQuery("");
    setOpen(false);
    setActive(0);
    onPick(t);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && hits.length > 0) {
      event.preventDefault();
      if (expanded) setActive((current + 1) % hits.length);
      else setOpen(true);
    } else if (event.key === "ArrowUp" && hits.length > 0) {
      event.preventDefault();
      if (expanded) setActive((current - 1 + hits.length) % hits.length);
      else setOpen(true);
    } else if (event.key === "Enter" && expanded) {
      event.preventDefault();
      pick(hits[current]);
    } else if (event.key === "Escape" && searching) {
      // Dismiss the list, then the text; with neither on screen Escape is not ours, and closes the sheet.
      // Stop native immediate propagation too: in App Router production React delegates on `document`,
      // the same target as the sheet's Escape listener, so synthetic stopPropagation alone lets it close the sheet.
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      if (open) setOpen(false);
      else setQuery("");
    }
  };

  return (
    <div className="relative mt-3">
      <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        type="search"
        role="combobox"
        aria-label="Find a phenotype"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded ? optionId(current) : undefined}
        placeholder="Jump to another phenotype…"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className="min-h-11 w-full rounded-[6px] border border-[#e2e4e8] bg-white pl-9 pr-3 text-sm placeholder:text-muted-foreground focus-visible:border-[#584199] focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199]/30 sm:min-h-[38px]"
      />
      {open && searching ? (
        // No max-height and no overflow: at most FIND_LIMIT options, so the list never needs its own scrollbar, and a
        // scrollable region with no focusable content is one the keyboard cannot reach (axe: scrollable-region-focusable).
        // Focus stays on the input, so the popup cannot take a tabindex either: Tab would move into it and blur closes it.
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-20 rounded-md border border-[#e2e4e8] bg-white p-1 shadow-[0_12px_32px_rgba(45,45,45,.14)]">
          {hits.length > 0 ? (
            <div role="listbox" id={listId} aria-label="Matching phenotypes">
              {hits.map((t, index) => {
                const j = view.bestPanel[t];
                const ancestry = view.panels[j].ancestry;
                const category = view.categories[view.categoryOf[t]];
                const significant = view.sig[t] === 1;
                return (
                  <div
                    key={view.code[t]}
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === current}
                    title={`Strongest result: ${ancestries.label(ancestry)}`}
                    // Prevent default on mousedown so the input keeps focus (and its blur does not close the list),
                    // while deferring selection to click so pointer users can cancel by moving off before releasing (WCAG 2.5.2).
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(t)}
                    className={cn(
                      "flex cursor-pointer items-center gap-2.5 rounded-[4px] px-2.5 py-2 hover:bg-[#f9f8fc]",
                      index === current && "bg-[#f9f8fc] shadow-[inset_3px_0_0_#584199]",
                    )}
                  >
                    <span aria-hidden="true" className="size-2 flex-none rounded-full" style={{ background: ancestries.color(ancestry) }} />
                    <span className="min-w-0 flex-1">
                      <span className="block overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-semibold">{view.label[t]}</span>
                      <span className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11px] text-muted-foreground">
                        <span aria-hidden="true" className="size-2 flex-none rounded-[2px] border border-foreground/10" style={{ background: category.tint }} />
                        {formatCategoryLabel(category.name)}
                        <span className="overflow-hidden text-ellipsis font-mono">{view.code[t]}</span>
                      </span>
                    </span>
                    <span className={cn("flex-none font-mono text-xs leading-normal", significant ? "font-bold text-sig" : "font-medium text-[#4b5563]")}>
                      {formatPShort(view.cols[j].p[t], view.cols[j].atFloor[t] === 1)}
                      {significant ? <span className="sr-only"> significant</span> : null}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <p role="status" className="p-3 text-[13px] text-muted-foreground">No phenotype matches.</p>
          )}
          {total > FIND_LIMIT ? (
            <p className="px-2.5 pb-2 pt-1.5 text-[11px] text-muted-foreground">
              Showing {FIND_LIMIT} of {formatCount(total)} matches. Keep typing to narrow.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
