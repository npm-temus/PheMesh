import { cn, focusRing } from "@/lib/utils";

/**
 * Shared control styling for the variant page and the tables built like its table (top loci, top hits,
 * QQ ranks, gene phenotypes). Below `sm` a control is 44px tall (a fingertip); from `sm` up it is the
 * design's 38px.
 */

/** A bordered button or select. */
export const control =
  "min-h-11 sm:min-h-[38px] rounded-[6px] border border-[#e2e4e8] bg-white text-[13px] font-semibold";

/** A text-button in the link colour: "Clear all filters", "Hide landscape". */
export const linkButton = "text-xs font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline";

/** A table pager's chevron button (Previous / Next page). */
export const PAGER_ICON_BUTTON = cn(
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-[6px] border border-[#e2e4e8] bg-white hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white sm:min-h-[38px] sm:min-w-[38px]",
  focusRing,
);

/** A table toolbar's sort or rows-per-page select. */
export const TABLE_SELECT = cn(
  "min-h-11 appearance-none rounded-[6px] border border-[#e2e4e8] bg-white pl-3 pr-8 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-[38px]",
  focusRing,
);

/*
 * Tints are kept this pale ON PURPOSE: the muted grey (#6b7280) and the significant red (#dc2626) are
 * 4.83:1 on white, so a background darker than about #f7f6fb takes small text under the 4.5:1 AA minimum
 * (the design's first selected-row tint, .07, measured 4.34:1). The selection is carried by the bar.
 */
export const SELECTED_ROW = "bg-[#584199]/[.035] shadow-[inset_3px_0_0_#584199]";

/*
 * A significant cell is tinted red (and, in the selected or hovered row, a purple tint lies beneath that), and the
 * p-value in it is red. --sig (#dc2626) is only 4.83:1 on white, so on the stacked tint it measures 4.28:1. This is
 * the same hue a shade darker, 4.76:1 on the worst of those backgrounds. Used only on a tint: everywhere else the
 * token is fine. `contrast.test.ts` holds the sums.
 */
export const SIG_ON_TINT = "text-[#d02020]";
