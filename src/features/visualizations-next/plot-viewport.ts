import type { ManhattanFrame } from "@/features/visualizations-next/phenotype/manhattan/contracts";

/**
 * Pan/zoom geometry shared by the genome-wide plots.
 *
 * Extracted when the QQ plot needed the same machinery the Manhattan had just
 * grown. Everything here is expressed in the plot's own BASE MODEL PIXELS and
 * knows nothing about chromosomes, p-values or quantiles -- which is exactly
 * why it transfers: a viewport is a rectangle, a projection is an affine map,
 * and a hit test is a distance in screen pixels. The chart-specific parts (what
 * a band is, what the cursor is over, how an axis is labelled) stay in the
 * chart's own module.
 *
 * `PlotFrame` is an alias of `ManhattanFrame`, which is structurally identical
 * to `QqFrame`. Aliased rather than redeclared so there is one definition of a
 * plot rectangle rather than three that can drift; the import direction is an
 * artefact of where the type happened to be written first, not a dependency of
 * this module on anything Manhattan-specific.
 */
export type PlotFrame = ManhattanFrame;

/**
 * The visible window, in the plot's own BASE MODEL PIXELS.
 *
 * Not in data units, deliberately, and the Manhattan is the case that forced
 * the choice: its aggregated layer arrives as 16-bit x/y pixels
 * (`density-codec.ts`) carrying no chromosome, no position and no p-value, so a
 * viewport expressed in data units could not project those ~59,000 cells
 * without first inverting two scales for every one of them, every frame. In
 * pixel space the projection is a single affine map that every layer shares,
 * and data units are recovered only where a human reads them -- axis labels and
 * the cursor readout, a few dozen values per frame.
 */
export type PlotViewport = {
  /** Left edge, in [frame.left, frame.right]. */
  x0: number;
  /** Right edge, in [frame.left, frame.right]. `x1 > x0`. */
  x1: number;
  /** TOP edge, in [frame.top, frame.bottom]. Smaller y is a stronger p-value. */
  y0: number;
  /** BOTTOM edge, in [frame.top, frame.bottom]. `y1 > y0`. */
  y1: number;
};

export type PlotProjection = {
  scaleX: number;
  scaleY: number;
  /** base → screen, both in model-pixel space. */
  x: (baseX: number) => number;
  y: (baseY: number) => number;
  /** screen → base. */
  inverseX: (screenX: number) => number;
  inverseY: (screenY: number) => number;
};

/** The smallest window the reader may zoom to, as a fraction of the full frame.
 *  Chart-agnostic on purpose, since more than one plot uses this: on the
 *  Manhattan 1/4096 of the axis is ~750 kbp, below a locus and above float
 *  noise; on the QQ it is a fraction of a quantile. Deep enough for both. */
const MINIMUM_SPAN_FRACTION = 1 / 4096;

export function fullViewport(frame: PlotFrame): PlotViewport {
  return { x0: frame.left, x1: frame.right, y0: frame.top, y1: frame.bottom };
}

export function isFullViewport(viewport: PlotViewport, frame: PlotFrame): boolean {
  return (
    viewport.x0 <= frame.left + 1e-6 &&
    viewport.x1 >= frame.right - 1e-6 &&
    viewport.y0 <= frame.top + 1e-6 &&
    viewport.y1 >= frame.bottom - 1e-6
  );
}

/**
 * Force a window back inside the frame, preserving its span where possible.
 *
 * Span first, then position: a pan that runs off the right edge should stop at
 * the edge at the SAME zoom, not shrink. Only a span wider than the frame is
 * itself clipped.
 */
export function clampViewport(
  viewport: PlotViewport,
  frame: PlotFrame,
): PlotViewport {
  if (
    !Number.isFinite(viewport.x0) ||
    !Number.isFinite(viewport.x1) ||
    !Number.isFinite(viewport.y0) ||
    !Number.isFinite(viewport.y1)
  ) {
    return fullViewport(frame);
  }
  const fullWidth = frame.right - frame.left;
  const fullHeight = frame.bottom - frame.top;
  const minimumWidth = fullWidth * MINIMUM_SPAN_FRACTION;
  const minimumHeight = fullHeight * MINIMUM_SPAN_FRACTION;

  const width = Math.min(fullWidth, Math.max(minimumWidth, viewport.x1 - viewport.x0));
  const height = Math.min(fullHeight, Math.max(minimumHeight, viewport.y1 - viewport.y0));

  const x0 = Math.min(Math.max(viewport.x0, frame.left), frame.right - width);
  const y0 = Math.min(Math.max(viewport.y0, frame.top), frame.bottom - height);
  return { x0, x1: x0 + width, y0, y1: y0 + height };
}

export function projectViewport(
  viewport: PlotViewport,
  frame: PlotFrame,
): PlotProjection {
  const scaleX = (frame.right - frame.left) / (viewport.x1 - viewport.x0);
  const scaleY = (frame.bottom - frame.top) / (viewport.y1 - viewport.y0);
  return {
    scaleX,
    scaleY,
    x: (baseX) => frame.left + (baseX - viewport.x0) * scaleX,
    y: (baseY) => frame.top + (baseY - viewport.y0) * scaleY,
    inverseX: (screenX) => viewport.x0 + (screenX - frame.left) / scaleX,
    inverseY: (screenY) => viewport.y0 + (screenY - frame.top) / scaleY,
  };
}

/** Zoom about a fixed base-space anchor, so the point under the cursor stays put. */
export function zoomViewport(
  viewport: PlotViewport,
  frame: PlotFrame,
  factor: number,
  anchor: { x: number; y: number },
  axes: "both" | "x" | "y" = "both",
): PlotViewport {
  if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y) || Number.isNaN(factor) || factor <= 0) {
    return clampViewport(viewport, frame);
  }
  if (!Number.isFinite(factor)) {
    // Extreme zoom-out (e.g. Math.exp(hugeDeltaY) === Infinity): reset zoomed axes cleanly instead of 0 * Infinity = NaN.
    return clampViewport(
      {
        x0: axes === "y" ? viewport.x0 : frame.left,
        x1: axes === "y" ? viewport.x1 : frame.right,
        y0: axes === "x" ? viewport.y0 : frame.top,
        y1: axes === "x" ? viewport.y1 : frame.bottom,
      },
      frame,
    );
  }
  const scaleX = axes === "y" ? 1 : factor;
  const scaleY = axes === "x" ? 1 : factor;
  return clampViewport(
    {
      x0: anchor.x - (anchor.x - viewport.x0) * scaleX,
      x1: anchor.x + (viewport.x1 - anchor.x) * scaleX,
      y0: anchor.y - (anchor.y - viewport.y0) * scaleY,
      y1: anchor.y + (viewport.y1 - anchor.y) * scaleY,
    },
    frame,
  );
}

export function panViewport(
  viewport: PlotViewport,
  frame: PlotFrame,
  deltaX: number,
  deltaY: number,
): PlotViewport {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
    return clampViewport(viewport, frame);
  }
  return clampViewport(
    {
      x0: viewport.x0 + deltaX,
      x1: viewport.x1 + deltaX,
      y0: viewport.y0 + deltaY,
      y1: viewport.y1 + deltaY,
    },
    frame,
  );
}

/**
 * Which points the window shows, and which way the rest went.
 *
 * Moved here from `manhattan-viewport.ts` when the QQ grew edge markers of its
 * own. Its old shape was `{visible, above, outside}` -- one direction named and
 * everything else summed -- which was enough for the Manhattan, where the only
 * crop a CONTROL performs is the y ceiling of "Fit to aggregated range". The QQ
 * has the same control on its observed axis and a reader-driven brush on its
 * expected axis, so it needs the count per side to say what a crop hid and what
 * the reader's own gesture merely scrolled past.
 *
 * `above` keeps its exact meaning -- inside the x window and above the y window
 * -- so the Manhattan's four call sites read the same array they always did.
 */
export type PlotPartition<TPoint extends PlotPoint> = {
  visible: TPoint[];
  above: TPoint[];
  below: TPoint[];
  /** Left/right are COUNTS: nothing marks them, they are only reported. */
  left: number;
  right: number;
};

export function partitionByViewport<TPoint extends PlotPoint>(
  points: readonly TPoint[],
  viewport: PlotViewport,
): PlotPartition<TPoint> {
  const visible: TPoint[] = [];
  const above: TPoint[] = [];
  const below: TPoint[] = [];
  let left = 0;
  let right = 0;
  for (const point of points) {
    if (point.x < viewport.x0) { left += 1; continue; }
    if (point.x > viewport.x1) { right += 1; continue; }
    if (point.y < viewport.y0) { above.push(point); continue; }
    if (point.y > viewport.y1) { below.push(point); continue; }
    visible.push(point);
  }
  return { visible, above, below, left, right };
}

/**
 * A bucketed x index over a plot's points, so a pointermove is a scan of a few
 * dozen candidates rather than of every point (1,016 on the Manhattan, and one
 * per supplied rank on the QQ).
 *
 * Built in BASE space and therefore built ONCE per model, not once per zoom
 * level: the projection is affine and separable, so a screen-space pick radius
 * converts to a base-space one by division.
 */
/** The minimum a point must expose to be indexed and picked. */
export type PlotPoint = { x: number; y: number };

export type PlotPointIndex<TPoint extends PlotPoint = PlotPoint> = {
  buckets: readonly (readonly TPoint[])[];
  bucketWidth: number;
  left: number;
};

const INDEX_BUCKETS = 256;

export function buildPointIndex<TPoint extends PlotPoint>(
  points: readonly TPoint[],
  frame: PlotFrame,
): PlotPointIndex<TPoint> {
  const span = frame.right - frame.left;
  const bucketWidth = span > 0 ? span / INDEX_BUCKETS : 1;
  const buckets: TPoint[][] = Array.from({ length: INDEX_BUCKETS }, () => []);
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const index = Math.min(
      INDEX_BUCKETS - 1,
      Math.max(0, Math.floor((point.x - frame.left) / bucketWidth)),
    );
    buckets[index].push(point);
  }
  return { buckets, bucketWidth, left: frame.left };
}

/**
 * The nearest point to a screen position, or null if none is within `radius`.
 *
 * Distance is measured in SCREEN pixels on both axes. Measuring in base space
 * would make the pick radius anisotropic the moment the two zoom factors differ,
 * so a point 1px away on screen could be unreachable while one 30px away was
 * picked first.
 */
export function pickPoint<TPoint extends PlotPoint>(
  index: PlotPointIndex<TPoint>,
  projection: PlotProjection,
  screenX: number,
  screenY: number,
  radius: number,
): TPoint | null {
  if (
    !Number.isFinite(screenX) ||
    !Number.isFinite(screenY) ||
    !Number.isFinite(radius) ||
    radius < 0 ||
    !(index.bucketWidth > 0) ||
    !(projection.scaleX > 0)
  ) {
    return null;
  }
  const baseX = projection.inverseX(screenX);
  const baseRadiusX = radius / projection.scaleX;
  const first = Math.max(
    0,
    Math.floor((baseX - baseRadiusX - index.left) / index.bucketWidth),
  );
  const last = Math.min(
    index.buckets.length - 1,
    Math.floor((baseX + baseRadiusX - index.left) / index.bucketWidth),
  );

  let best: TPoint | null = null;
  let bestDistance = radius * radius;
  for (let bucket = first; bucket <= last; bucket += 1) {
    for (const point of index.buckets[bucket]) {
      const dx = projection.x(point.x) - screenX;
      const dy = projection.y(point.y) - screenY;
      const distance = dx * dx + dy * dy;
      /* `<=` so an exact tie resolves to the LAST candidate scanned, which is
         the last one the caller put in the array.
         DO NOT restate that as "the strongest": the Manhattan supplies points
         sorted by q ascending, so last IS strongest there, but the QQ supplies
         the all-MAF curve in rank order (observed descending) followed by each
         stratum, where last is simply the final stratum. Two consumers, two
         orderings; the tie-break belongs to the caller. */
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = point;
      }
    }
  }
  return best;
}

