import type { ManhattanBandModel, ManhattanFrame, ManhattanPointModel } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { buildPointIndex, fullViewport, type PlotPointIndex, type PlotViewport } from "@/features/visualizations-next/plot-viewport";

/** Below this the plot is the compact (phone) layout: a narrower gutter and a shorter plot. */
export const COMPACT_BELOW = 640;
const MIN_WIDTH = 120;

/**
 * The plot's layout in CSS pixels. Everything in the plot is positioned from
 * these numbers, and the SVG's viewBox is exactly `width x height`, so what is
 * on screen and what the PNG export rasterises are the same drawing.
 */
export type PlotDims = Readonly<{
  width: number;
  height: number;
  compact: boolean;
  /** Left edge of the plot area (its border and clip), leaving room for the -log10(p) labels. */
  left: number;
  /** Right edge of the plot area (its border and clip). */
  right: number;
  /**
   * Horizontal data bounds inset inside `[left, right]` so variants near the
   * start of chromosome 1 or the end of the rightmost chromosome (e.g. chr 22
   * PNPLA3) keep their dots, 12px outer selection ring, and 17.6px ping fully
   * inside the border and clip.
   */
  dataLeft: number;
  dataRight: number;
  /** Top of the plot area (its border and clip), leaving room above it for the axis title. */
  top: number;
  /**
   * Where the strongest possible value sits: `headroom` below `top`. The axis
   * runs to the strongest association in the release, so without this gap that
   * association's dot is half outside the clip and its 12px outer selection ring
   * runs over the border or axis title.
   */
  dataTop: number;
  bottom: number;
  /** The chromosome strip under the plot. */
  stripTop: number;
  stripHeight: number;
}>;

export function plotDims(containerWidth: number): PlotDims {
  const width = Math.max(MIN_WIDTH, Math.round(containerWidth));
  const compact = width < COMPACT_BELOW;
  const left = compact ? 40 : 46;
  const right = width - 10;
  // Clears the 12px outer selection ring (r = 11, strokeWidth = 2) and 17.6px mp-ping peak on both ends.
  const sideInset = 18;
  const dataLeft = left + sideInset;
  const dataRight = right - sideInset;
  const top = 22;
  const headroom = compact ? 20 : 24;
  const plotHeight = compact ? 220 : 300;
  const stripHeight = 22;
  const dataTop = top + headroom;
  const bottom = dataTop + plotHeight;
  const stripTop = bottom + 6;
  return {
    width,
    height: stripTop + stripHeight + 6,
    compact,
    left,
    right,
    dataLeft,
    dataRight,
    top,
    dataTop,
    bottom,
    stripTop,
    stripHeight,
  };
}

/** The destination rectangle `projectViewport` maps the model's base pixels onto. */
export const plotFrame = (dims: PlotDims): ManhattanFrame => ({
  width: dims.width,
  height: dims.height,
  left: dims.dataLeft,
  right: dims.dataRight,
  top: dims.dataTop,
  bottom: dims.bottom,
});

/** The whole genome, or one chromosome with a small margin so its end bins are not flush against the axis. */
export function viewportFor(frame: ManhattanFrame, band: ManhattanBandModel | null): PlotViewport {
  const full = fullViewport(frame);
  if (!band) return full;
  const margin = (band.x1 - band.x0) * 0.04;
  return { x0: Math.max(frame.left, band.x0 - margin), x1: Math.min(frame.right, band.x1 + margin), y0: full.y0, y1: full.y1 };
}

export type LabelCandidate = Readonly<{
  x: number;
  y: number;
  text: string;
  /** Optional horizontal `[x0, x1]` span of the candidate's chromosome band in screen pixels. */
  chromBounds?: readonly [number, number];
}>;

export type LabelLeader = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;

export type PlacedLabel = Readonly<{
  x: number;
  y: number;
  text: string;
  anchor: "start" | "middle" | "end";
  leader?: LabelLeader;
}>;

export type PlaceLabelsOptions = Readonly<{
  /** Horizontal line y-coordinates (e.g. significance thresholds, axis break) labels must stay clear of. */
  avoidY?: readonly number[];
  /** Plotted dot coordinates (leads and non-lead tower variants) labels must not cover, excluding their own anchor dot. */
  dots?: readonly Readonly<{ x: number; y: number }>[];
  /** Rectangular regions (e.g. inline threshold badges) labels must not overlap. */
  avoidBoxes?: readonly Readonly<{ x0: number; x1: number; y0: number; y1: number }>[];
  /** Selected dot centre whose 12px ring labels must stay clear of. */
  selectedDot?: Readonly<{ x: number; y: number }> | null;
}>;

/** Average advance of the 11.5px semibold uppercase label face; prevents overprinting on dense towers. */
const GLYPH_WIDTH = 8;
/** Minimum vertical clearance between a label centre and any avoided horizontal line. */
const LINE_CLEARANCE = 9;
/** Vertical half-band of a label for obstacle checks. */
const LABEL_HALF_HEIGHT = 7;
/** Horizontal and vertical clearances around a label when avoiding other dots. */
const DOT_CLEARANCE_X = 5;
const DOT_CLEARANCE_Y = 8;
/** Outer radius of the selected locus ring (`r = 11`, `strokeWidth = 2`). */
const SELECTED_RING_RADIUS = 12;
/** Default horizontal gap between a dot centre and a side label. */
const DEFAULT_SIDE_OFFSET = 10;
/** Horizontal gap between the selected dot centre and its side label so it clears the 12px ring. */
const SELECTED_SIDE_OFFSET = 16;
/** Tolerance around a chromosome band edge before a label is treated as crossing into a neighbour. */
const CHROM_BAND_TOLERANCE = 2;

type DotObstacleGrid = Readonly<{
  minX: number;
  minY: number;
  invCellX: number;
  invCellY: number;
  cols: number;
  rows: number;
  offsets: Uint32Array;
  xs: Float64Array;
  ys: Float64Array;
}>;

/**
 * Compact 2D CSR spatial grid over obstacle dots that fall inside the active
 * candidate vertical/horizontal envelope. Cuts dense MHC tower collision checks
 * from O(dots) per candidate slot to O(1) (~4-6 nearby grid cells).
 */
function buildDotObstacleGrid(
  dots: readonly Readonly<{ x: number; y: number }>[],
  bounds: Readonly<{ left: number; right: number; top: number }>,
  maxCandidateY: number,
): DotObstacleGrid | null {
  const minX = bounds.left + 3 - DOT_CLEARANCE_X;
  const maxX = bounds.right - 3 + DOT_CLEARANCE_X;
  const minY = bounds.top + 8 - DOT_CLEARANCE_Y;
  const maxY = maxCandidateY + DOT_CLEARANCE_Y;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!(spanX > 0) || !(spanY > 0)) return null;

  const cols = Math.max(1, Math.min(64, Math.ceil(spanX / 32)));
  const rows = Math.max(1, Math.min(32, Math.ceil(spanY / 16)));
  const invCellX = cols / spanX;
  const invCellY = rows / spanY;
  const cellCount = cols * rows;
  const counts = new Uint32Array(cellCount);

  let kept = 0;
  for (let i = 0; i < dots.length; i += 1) {
    const dot = dots[i];
    if (!(dot.x > minX && dot.x < maxX && dot.y > minY && dot.y < maxY)) continue;
    const col = Math.min(cols - 1, Math.max(0, Math.floor((dot.x - minX) * invCellX)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((dot.y - minY) * invCellY)));
    counts[row * cols + col] += 1;
    kept += 1;
  }

  const offsets = new Uint32Array(cellCount + 1);
  for (let c = 0; c < cellCount; c += 1) {
    offsets[c + 1] = offsets[c] + counts[c];
  }
  const xs = new Float64Array(kept);
  const ys = new Float64Array(kept);
  if (kept === 0) {
    return { minX, minY, invCellX, invCellY, cols, rows, offsets, xs, ys };
  }

  const cursors = offsets.slice(0, cellCount);
  for (let i = 0; i < dots.length; i += 1) {
    const dot = dots[i];
    if (!(dot.x > minX && dot.x < maxX && dot.y > minY && dot.y < maxY)) continue;
    const col = Math.min(cols - 1, Math.max(0, Math.floor((dot.x - minX) * invCellX)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((dot.y - minY) * invCellY)));
    const slot = cursors[row * cols + col]++;
    xs[slot] = dot.x;
    ys[slot] = dot.y;
  }

  return { minX, minY, invCellX, invCellY, cols, rows, offsets, xs, ys };
}

function gridHasCollidingDot(
  grid: DotObstacleGrid,
  x0: number,
  x1: number,
  y: number,
  candidateX: number,
  candidateY: number,
): boolean {
  const queryX0 = x0 - DOT_CLEARANCE_X;
  const queryX1 = x1 + DOT_CLEARANCE_X;
  const queryY0 = y - DOT_CLEARANCE_Y;
  const queryY1 = y + DOT_CLEARANCE_Y;
  const col0 = Math.min(grid.cols - 1, Math.max(0, Math.floor((queryX0 - grid.minX) * grid.invCellX)));
  const col1 = Math.min(grid.cols - 1, Math.max(0, Math.floor((queryX1 - grid.minX) * grid.invCellX)));
  const row0 = Math.min(grid.rows - 1, Math.max(0, Math.floor((queryY0 - grid.minY) * grid.invCellY)));
  const row1 = Math.min(grid.rows - 1, Math.max(0, Math.floor((queryY1 - grid.minY) * grid.invCellY)));
  const { cols, offsets, xs, ys } = grid;

  for (let row = row0; row <= row1; row += 1) {
    const rowOffset = row * cols;
    for (let col = col0; col <= col1; col += 1) {
      const cell = rowOffset + col;
      const end = offsets[cell + 1];
      for (let i = offsets[cell]; i < end; i += 1) {
        const dx = xs[i];
        const dy = ys[i];
        if (Math.abs(dx - candidateX) < 0.5 && Math.abs(dy - candidateY) < 0.5) continue;
        if (dx > queryX0 && dx < queryX1 && Math.abs(dy - y) < DOT_CLEARANCE_Y) return true;
      }
    }
  }
  return false;
}

/**
 * Gene labels beside the strongest leads, never overlapping one another,
 * threshold lines, the axis break, other plotted dots, the selected ring, or
 * the plot's edges.
 *
 * When a candidate supplies `chromBounds`, placements inside its own chromosome
 * band are preferred before allowing a cross-band fallback. Any label that
 * crosses its chromosome boundary or displaces vertically/far from its dot
 * carries a `leader` segment tethering it back to its peak.
 */
export function placeLabels(
  candidates: readonly LabelCandidate[],
  bounds: Readonly<{ left: number; right: number; top: number }>,
  limit: number,
  options: PlaceLabelsOptions = {},
): PlacedLabel[] {
  if (candidates.length === 0 || limit <= 0) return [];
  const avoidY = options.avoidY ?? [];
  const dots = options.dots ?? [];
  const avoidBoxes = options.avoidBoxes ?? [];
  const selectedDot = options.selectedDot ?? null;
  const placed: PlacedLabel[] = [];
  const boxes: { x0: number; x1: number; y: number }[] = [];

  let dotGrid: DotObstacleGrid | null = null;
  if (dots.length > 16) {
    let maxCandidateY = -Infinity;
    for (let i = 0; i < candidates.length; i += 1) {
      if (candidates[i].y > maxCandidateY) maxCandidateY = candidates[i].y;
    }
    if (Number.isFinite(maxCandidateY)) {
      dotGrid = buildDotObstacleGrid(dots, bounds, maxCandidateY);
    }
  }

  for (const candidate of candidates) {
    if (placed.length >= limit) break;
    const width = candidate.text.length * GLYPH_WIDTH;
    const isSelected =
      selectedDot !== null &&
      Math.abs(candidate.x - selectedDot.x) < 0.5 &&
      Math.abs(candidate.y - selectedDot.y) < 0.5;
    const sideOffset = isSelected ? SELECTED_SIDE_OFFSET : DEFAULT_SIDE_OFFSET;
    const lift1 = isSelected ? 20 : 13;
    const lift2 = isSelected ? 24 : 16;
    const lift3 = isSelected ? 28 : 22;

    const placements: ReadonlyArray<readonly [number, number, PlacedLabel["anchor"]]> = [
      [candidate.x + sideOffset, candidate.y, "start"],
      [candidate.x - sideOffset, candidate.y, "end"],
      [candidate.x, candidate.y - lift1, "middle"],
      [candidate.x + sideOffset, candidate.y - lift1, "start"],
      [candidate.x - sideOffset, candidate.y - lift1, "end"],
      [candidate.x, candidate.y - lift2, "middle"],
      [candidate.x + sideOffset, candidate.y - lift2, "start"],
      [candidate.x - sideOffset, candidate.y - lift2, "end"],
      [candidate.x, candidate.y - lift3, "middle"],
      [candidate.x + sideOffset + 6, candidate.y - lift2, "start"],
      [candidate.x - sideOffset - 6, candidate.y - lift2, "end"],
    ];

    const fitsAt = (
      x: number,
      y: number,
      anchor: PlacedLabel["anchor"],
      x0: number,
      x1: number,
    ): { x: number; y: number; anchor: PlacedLabel["anchor"]; x0: number; x1: number } | null => {
      if (
        !isSelected &&
        selectedDot !== null &&
        selectedDot.x > x0 - (SELECTED_RING_RADIUS + 3) &&
        selectedDot.x < x1 + (SELECTED_RING_RADIUS + 3) &&
        Math.abs(selectedDot.y - y) < SELECTED_RING_RADIUS + LABEL_HALF_HEIGHT
      ) {
        return null;
      }
      for (let i = 0; i < avoidY.length; i += 1) {
        if (Math.abs(y - avoidY[i]) < LINE_CLEARANCE) return null;
      }
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i];
        if (x0 < box.x1 + 6 && x1 > box.x0 - 6 && Math.abs(y - box.y) < 14) return null;
      }
      for (let i = 0; i < avoidBoxes.length; i += 1) {
        const box = avoidBoxes[i];
        if (
          x0 < box.x1 + 4 &&
          x1 > box.x0 - 4 &&
          y - LABEL_HALF_HEIGHT < box.y1 + 2 &&
          y + LABEL_HALF_HEIGHT > box.y0 - 2
        ) {
          return null;
        }
      }
      if (dotGrid !== null) {
        if (gridHasCollidingDot(dotGrid, x0, x1, y, candidate.x, candidate.y)) return null;
      } else {
        for (let i = 0; i < dots.length; i += 1) {
          const dot = dots[i];
          if (Math.abs(dot.x - candidate.x) < 0.5 && Math.abs(dot.y - candidate.y) < 0.5) continue;
          if (dot.x > x0 - DOT_CLEARANCE_X && dot.x < x1 + DOT_CLEARANCE_X && Math.abs(dot.y - y) < DOT_CLEARANCE_Y) {
            return null;
          }
        }
      }
      return { x, y, anchor, x0, x1 };
    };

    let chosen: { x: number; y: number; anchor: PlacedLabel["anchor"]; x0: number; x1: number } | null = null;
    const chromBounds = candidate.chromBounds;
    if (chromBounds) {
      const chromMin = chromBounds[0] - CHROM_BAND_TOLERANCE;
      const chromMax = chromBounds[1] + CHROM_BAND_TOLERANCE;
      // Record cross-band slots that are still inside the plot so the fallback pass
      // never re-checks in-band placements that already failed collision checks.
      const crossBand: Array<{ x: number; y: number; anchor: PlacedLabel["anchor"]; x0: number; x1: number }> = [];
      for (let p = 0; p < placements.length; p += 1) {
        const [x, y, anchor] = placements[p];
        const x0 = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
        const x1 = x0 + width;
        if (x0 < bounds.left + 3 || x1 > bounds.right - 3 || y < bounds.top + 8) continue;
        if (x0 < chromMin || x1 > chromMax) {
          crossBand.push({ x, y, anchor, x0, x1 });
          continue;
        }
        chosen = fitsAt(x, y, anchor, x0, x1);
        if (chosen) break;
      }
      if (!chosen) {
        for (let p = 0; p < crossBand.length; p += 1) {
          const slot = crossBand[p];
          chosen = fitsAt(slot.x, slot.y, slot.anchor, slot.x0, slot.x1);
          if (chosen) break;
        }
      }
    } else {
      for (let p = 0; p < placements.length; p += 1) {
        const [x, y, anchor] = placements[p];
        const x0 = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
        const x1 = x0 + width;
        if (x0 < bounds.left + 3 || x1 > bounds.right - 3 || y < bounds.top + 8) continue;
        chosen = fitsAt(x, y, anchor, x0, x1);
        if (chosen) break;
      }
    }
    if (!chosen) continue;

    const { x, y, anchor, x0, x1 } = chosen;
    const crossesChrom =
      chromBounds != null &&
      (x0 < chromBounds[0] - CHROM_BAND_TOLERANCE || x1 > chromBounds[1] + CHROM_BAND_TOLERANCE);
    const horizontalGap = x0 > candidate.x ? x0 - candidate.x : x1 < candidate.x ? candidate.x - x1 : 0;
    const verticalDisplacement = Math.abs(y - candidate.y);
    const needsLeader = crossesChrom || verticalDisplacement >= 12 || horizontalGap > sideOffset + 2;

    let leader: LabelLeader | undefined;
    if (needsLeader) {
      const tx = x0 > candidate.x ? x0 - 1.5 : x1 < candidate.x ? x1 + 1.5 : candidate.x;
      const ty = x0 > candidate.x || x1 < candidate.x ? y : y + (y < candidate.y ? 6 : -6);
      const vx = tx - candidate.x;
      const vy = ty - candidate.y;
      const dist = Math.hypot(vx, vy);
      const startGap = isSelected ? SELECTED_RING_RADIUS + 0.5 : 3.5;
      if (dist > startGap + 0.5) {
        leader = {
          x1: candidate.x + (vx / dist) * startGap,
          y1: candidate.y + (vy / dist) * startGap,
          x2: tx,
          y2: ty,
        };
      }
    }

    boxes.push({ x0, x1, y });
    placed.push(leader ? { x, y, text: candidate.text, anchor, leader } : { x, y, text: candidate.text, anchor });
  }
  return placed;
}

/** A retained variant and where it is drawn, in the plot's own pixels. */
export type Placed = Readonly<{ point: ManhattanPointModel; x: number; y: number }>;

export type Hit = Placed;

export type PlacedPointIndex = PlotPointIndex<Placed>;

/** Bucket screen-space points along x so pointermove hit-testing scans only nearby buckets. */
export function buildPlacedIndex(points: readonly Placed[], frame: ManhattanFrame): PlacedPointIndex {
  return buildPointIndex(points, frame);
}

/**
 * The retained point nearest `(x, y)` within `radius` screen pixels using a
 * bucketed spatial index. Enforces `distance <= radius^2` strictly before
 * applying the lead tie-break preference so peaks never inflate the hit radius.
 */
export function nearestPointInIndex(
  index: PlacedPointIndex,
  x: number,
  y: number,
  radius: number,
): Hit | null {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(radius) ||
    radius < 0 ||
    !(index.bucketWidth > 0)
  ) {
    return null;
  }
  const first = Math.max(0, Math.floor((x - radius - index.left) / index.bucketWidth));
  const last = Math.min(index.buckets.length - 1, Math.floor((x + radius - index.left) / index.bucketWidth));
  const limit = radius * radius;
  let best: Hit | null = null;
  let bestScore = Infinity;
  for (let bucket = first; bucket <= last; bucket += 1) {
    for (const candidate of index.buckets[bucket]) {
      const dx = candidate.x - x;
      const dy = candidate.y - y;
      const distance = dx * dx + dy * dy;
      if (distance > limit) continue;
      const score = candidate.point.isPeak ? distance * 0.6 : distance;
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
  }
  return best;
}
