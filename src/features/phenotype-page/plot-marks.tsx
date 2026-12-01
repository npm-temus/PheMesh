import type { CSSProperties } from "react";
import type { Placed } from "@/features/phenotype-page/plot-geometry";

/**
 * Brand purple selection accent: decouples selection from significance red
 * while keeping all non-selected dots in their chromosome's tone.
 */
export const SELECTED_ACCENT = "#584199";

/** Sets the dials `globals.css` reads (`--mp-dur`, `--mp-delay`, `--mp-ease`) for one element. */
export const dial = (values: Partial<Record<"--mp-dur" | "--mp-delay" | "--mp-ease", string>>): CSSProperties => values as CSSProperties;

export type HoverMark = Readonly<{
  /** The variant the card is about: it gets the ring. */
  hit: Placed;
  hitTone: string;
}>;

/**
 * What follows the pointer and the selection, in the SECOND svg: the first is the
 * drawing the PNG captures, and a mark that comes and goes must not be in it.
 *
 * Every mark is keyed by the variant it is about and animates in only: a new hover
 * or selection mounts a fresh group, which plays its arrival, and one that ends
 * simply goes. So "no hover" is still "no mark in the DOM", and nothing here holds
 * state. The motion itself is plain CSS in `globals.css` (`mp-*`), which also
 * switches it off under `prefers-reduced-motion`.
 *
 * The hovered variant gets an enlarged dot and a ring in its chromosome's tone.
 * The selected dot is highlighted in brand purple, with a ring that pings out.
 */
/** Round overlay circle centers to 6 decimal places to prevent 1-ULP SSR/client hydration drift while preserving sub-pixel accuracy. */
const svgMarkCoord = (value: number): number => Math.round(value * 1e6) / 1e6 || 0;

export function PlotMarks({
  hover,
  selected,
}: {
  hover: HoverMark | null;
  selected: Placed | null;
}) {
  const hoverX = hover ? svgMarkCoord(hover.hit.x) : 0;
  const hoverY = hover ? svgMarkCoord(hover.hit.y) : 0;
  const selectedX = selected ? svgMarkCoord(selected.x) : 0;
  const selectedY = selected ? svgMarkCoord(selected.y) : 0;
  return (
    <>
      {hover ? (
        <g data-mark="hover">
          <g key={`ring-${hover.hit.point.variantId}`}>
            <circle className="mp-arrive" style={dial({ "--mp-dur": "260ms" })} cx={hoverX} cy={hoverY} r={hover.hit.point.isPeak ? 5.5 : 4} fill={hover.hitTone} stroke="#fff" strokeWidth={1.4} />
            <circle className="mp-arrive" style={dial({ "--mp-dur": "260ms" })} cx={hoverX} cy={hoverY} r={9.5} fill={hover.hitTone} fillOpacity={0.14} />
            <circle className="mp-arrive" style={dial({ "--mp-dur": "260ms" })} cx={hoverX} cy={hoverY} r={9} fill="none" stroke={hover.hitTone} strokeWidth={1.5} />
          </g>
        </g>
      ) : null}
      {selected ? (
        <g data-mark="selected" key={selected.point.variantId}>
          <circle className="mp-arrive" style={dial({ "--mp-delay": "240ms" })} cx={selectedX} cy={selectedY} r={selected.point.isPeak ? 6.5 : 5} fill={SELECTED_ACCENT} stroke="#fff" strokeWidth={1.6} />
          <circle className="mp-arrive" style={dial({ "--mp-delay": "280ms" })} cx={selectedX} cy={selectedY} r={11} fill="none" stroke={SELECTED_ACCENT} strokeWidth={2} />
          <circle className="mp-ping" style={dial({ "--mp-delay": "280ms" })} cx={selectedX} cy={selectedY} r={7} fill="none" stroke={SELECTED_ACCENT} strokeWidth={2} />
        </g>
      ) : null}
    </>
  );
}
