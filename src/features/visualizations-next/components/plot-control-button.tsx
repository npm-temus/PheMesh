"use client";

import { cn, focusRing } from "@/lib/utils";

/**
 * A zoom/reset control for an interactive plot.
 *
 * TEXT AND GLYPHS ONLY -- no icon component, here or in any control that can
 * sit above a chart. `canvasPngExportAction` and `vectorPngExportAction` both
 * locate the plot with `root.querySelector("svg")`, the FIRST svg inside the
 * export root, and every `lucide-react` icon renders an `<svg>`. One icon in a
 * control above the chart hands the exporter a 16×16 chevron, and
 * `preflightSvgExport` then rejects its viewBox against the declared render
 * metadata. Shared by the Manhattan and the QQ so the rule holds in one place.
 */
export function PlotControlButton({
  onClick,
  disabled,
  label,
  glyph,
  wide,
  title,
  grouped,
}: {
  onClick: () => void;
  disabled?: boolean;
  label: string;
  glyph?: string;
  wide?: boolean;
  /** Why a control is unavailable, when the label alone cannot say it. */
  title?: string;
  /** When inside a connected segmented bar, omit inner rounding and share dividers. */
  grouped?: "first" | "middle" | "last";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title ?? label}
      aria-label={label}
      className={cn(
        "inline-flex min-h-11 items-center justify-center bg-white px-2.5 text-xs font-semibold text-foreground transition-colors sm:min-h-[34px]",
        "hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white",
        grouped === "first" && "rounded-l-[5px]",
        grouped === "middle" && "border-l border-[#e2e4e8]",
        grouped === "last" && "rounded-r-[5px] border-l border-[#e2e4e8]",
        !grouped && "rounded-[6px] border border-[#e2e4e8]",
        "focus-visible:relative focus-visible:z-10",
        wide && "px-3",
        focusRing,
      )}
    >
      {glyph ? <span aria-hidden="true" className="text-sm leading-none">{glyph}</span> : null}
      {wide ? <span className={cn(glyph && "ml-1.5")}>{label}</span> : null}
    </button>
  );
}
