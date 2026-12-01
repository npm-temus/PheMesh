import type { ReactNode } from "react";

/**
 * A clip, expressed as a NESTED <svg> rather than a <clipPath>.
 *
 * `sanitizeSvg` (export/svg-export.ts) removes any attribute whose value
 * contains `url(`, so `clip-path="url(#id)"` is deleted from the export clone
 * while the unused `<clipPath>` def survives as dead weight -- and the marks
 * then paint over the axis labels in the downloaded file. Measured on
 * a strong-locus trait zoomed to the tail: 21 circles serialised at x < frame.left,
 * on top of y-axis labels drawn at frame.left - 9.
 *
 * A nested svg establishes its own viewport and clips to it by default, is not
 * in the sanitiser's removal list, and needs no id reference to survive.
 *
 * WHY THIS IS A COMPONENT AND NOT FOUR INLINE ATTRIBUTES. The nested svg
 * establishes its own SCALE as well as its own viewport: if `width`/`height`
 * ever disagree with the viewBox extents, every child is silently rescaled and
 * offset relative to axes drawn in the OUTER svg -- on screen and in the
 * download alike, with nothing throwing and nothing in the test suite catching
 * it. Writing the same four numbers twice is exactly the shape a frame change
 * trips over, so they are written once, here, and derived.
 */
export function ClipRegion({
  rect,
  children,
  ...rest
}: {
  rect: { x: number; y: number; width: number; height: number };
  children: ReactNode;
} & Omit<React.SVGProps<SVGSVGElement>, "x" | "y" | "width" | "height" | "viewBox" | "children">) {
  return (
    <svg
      {...rest}
      x={rect.x}
      y={rect.y}
      width={rect.width}
      height={rect.height}
      viewBox={`${rect.x} ${rect.y} ${rect.width} ${rect.height}`}
      /* Explicit rather than inherited: the outer svg's value is not
         guaranteed to be this one, and a mismatch letterboxes the marks
         against axes that were not letterboxed. */
      preserveAspectRatio="xMidYMid meet"
    >
      {children}
    </svg>
  );
}
