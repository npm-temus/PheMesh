import { ROW_P, ROW_POS, keyOfRow, type RegionRow } from "@/features/regional-page/contracts";
import { logP } from "@/features/regional-page/geometry";
import { LD_BINS, LD_NO_DATA_COLOR, LD_REFERENCE_COLOR } from "@/features/regional-page/ld";
import { isPValueUnderflow } from "@/lib/pvalues";

/**
 * Colour buckets, drawn in this order so the variants that carry the most
 * information end up on top: no r² data first (the grey haze), then the five LD
 * bins from weakest to strongest, then the reference variant. LocusZoom draws in
 * position order, so a grey variant can sit on a red one; here it cannot.
 */
export const BUCKET_NONE = 0;
export const BUCKET_REFERENCE = LD_BINS.length + 1;
/** Colour per bucket: 0 = no data, 1..5 = bins weakest-first, 6 = reference. */
export const BUCKET_COLORS: readonly string[] = [
  LD_NO_DATA_COLOR,
  ...[...LD_BINS].reverse().map((bin) => bin.color),
  LD_REFERENCE_COLOR,
];

export function bucketOfR2(r2: number | null | undefined): number {
  if (r2 === null || r2 === undefined || !Number.isFinite(r2)) return BUCKET_NONE;
  for (let index = 0; index < LD_BINS.length; index += 1) {
    if (r2 >= LD_BINS[index].min) return LD_BINS.length - index; // strongest bin is bucket 5
  }
  return BUCKET_NONE;
}

/**
 * Precomputed per-window scatter index: single-pass LD bucketing, cached −log10(p),
 * bucket-grouped row indices (so `paintScatter` touches each row once instead of 7×),
 * and ascending-position check for O(log N) x-culling and hover hit-testing.
 */
export type ScatterIndex = Readonly<{
  rows: readonly RegionRow[];
  buckets: Uint8Array;
  qValues: Float64Array;
  bucketIndices: readonly Int32Array[];
  maxQ: number;
  hasUnderflow: boolean;
  posSorted: boolean;
}>;

export function buildScatterIndex(
  rows: readonly RegionRow[],
  ld: ReadonlyMap<string, number> | null,
  referenceKey: string | null,
): ScatterIndex {
  const count = rows.length;
  const buckets = new Uint8Array(count);
  const qValues = new Float64Array(count);
  const bucketCounts = new Int32Array(BUCKET_COLORS.length);
  let maxQ = 0;
  let hasUnderflow = false;
  let posSorted = true;
  let prevPos = -Infinity;

  for (let i = 0; i < count; i += 1) {
    const row = rows[i];
    const pos = row[ROW_POS];
    if (pos < prevPos) posSorted = false;
    prevPos = pos;

    const p = row[ROW_P];
    if (isPValueUnderflow(p)) hasUnderflow = true;
    const q = logP(p);
    if (q === null) {
      qValues[i] = Number.NaN;
    } else {
      qValues[i] = q;
      if (q > maxQ) maxQ = q;
    }

    let bucket = BUCKET_NONE;
    if (referenceKey !== null || ld !== null) {
      const key = keyOfRow(row);
      if (referenceKey !== null && key === referenceKey) bucket = BUCKET_REFERENCE;
      else if (ld !== null) bucket = bucketOfR2(ld.get(key));
    }
    buckets[i] = bucket;
    if (q !== null) bucketCounts[bucket] += 1;
  }

  const bucketIndices: Int32Array[] = Array.from(bucketCounts, (length) => new Int32Array(length));
  const cursors = new Int32Array(BUCKET_COLORS.length);
  for (let i = 0; i < count; i += 1) {
    if (Number.isNaN(qValues[i])) continue;
    const b = buckets[i];
    bucketIndices[b][cursors[b]++] = i;
  }

  return { rows, buckets, qValues, bucketIndices, maxQ, hasUnderflow, posSorted };
}

/** Strongest −log10(p) and subnormal underflow presence restricted to `[start, end]`. */
export function visibleScatterStats(
  index: ScatterIndex,
  start: number,
  end: number,
): Readonly<{ maxQ: number; hasUnderflow: boolean }> {
  const { rows, qValues, posSorted } = index;
  const from = posSorted ? lowerBoundRows(rows, start) : 0;
  let maxQ = 0;
  let hasUnderflow = false;
  for (let i = from; i < rows.length; i += 1) {
    const pos = rows[i][ROW_POS];
    if (pos > end) {
      if (posSorted) break;
      continue;
    }
    if (pos < start) continue;
    const p = rows[i][ROW_P];
    if (isPValueUnderflow(p)) hasUnderflow = true;
    const q = qValues[i];
    if (!Number.isNaN(q) && q > maxQ) maxQ = q;
  }
  return { maxQ, hasUnderflow };
}

function lowerBoundRows(rows: readonly RegionRow[], targetPos: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid][ROW_POS] < targetPos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lowerBoundBucket(rows: readonly RegionRow[], indices: Int32Array, targetPos: number): number {
  let lo = 0;
  let hi = indices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[indices[mid]][ROW_POS] < targetPos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export type ScatterSpec = Readonly<{
  rows: readonly RegionRow[];
  buckets: Uint8Array;
  /** Optional precomputed index from `buildScatterIndex` for single-pass painting and cached −log10(p). */
  index?: ScatterIndex;
  /** Optional visible base-pair bounds `[minBp, maxBp]` for O(log N) horizontal culling when `index.posSorted` is true. */
  xRange?: Readonly<{ minBp: number; maxBp: number }>;
  x: (bp: number) => number;
  y: (q: number) => number;
  /** Where the panel is: points outside it are not drawn. */
  box: Readonly<{ left: number; right: number; top: number; bottom: number }>;
  width: number;
  height: number;
  devicePixelRatio: number;
  radius: number;
  /**
   * Drawn after the clear and inside the panel's clip, before any dot: the
   * recombination area fill, which layers behind the scatter. It has to be
   * on this canvas: the SVG sits above it, so a shape drawn there would cross the dots.
   */
  underlay?: (context: ScatterContext) => void;
  /**
   * Drawn inside the panel's clip right after non-reference LD buckets (0..5)
   * and right before the reference variant diamond: the recombination curve
   * stroke and white halo, so it stays crisp over dense LD clouds while the
   * reference diamond stays on top.
   */
  beforeReference?: (context: ScatterContext) => void;
}>;

/** The slice of the 2D context the painter uses, so a test can hand it a recorder. */
export type ScatterContext = Pick<
  CanvasRenderingContext2D,
  "setTransform" | "clearRect" | "save" | "restore" | "beginPath" | "rect" | "clip" | "arc" | "moveTo" | "lineTo" | "closePath" | "fill" | "stroke" | "fillStyle" | "strokeStyle" | "lineWidth" | "globalAlpha"
>;

/**
 * Paints every row as a dot, in bucket order, clipped to the panel. Returns how
 * many it drew, which is what a test and the "no points in view" notice read.
 *
 * Canvas, not SVG: a window can hold thousands of rows and a drag repaints them
 * every frame. The axes, threshold, labels and selection stay SVG, laid over it,
 * which is also what the image export composites.
 */
export function paintScatter(context: ScatterContext, spec: ScatterSpec): number {
  const { rows, buckets, index, xRange, x, y, box, radius } = spec;
  const dpr = Number.isFinite(spec.devicePixelRatio) && spec.devicePixelRatio > 0 ? spec.devicePixelRatio : 1;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, spec.width, spec.height);
  context.save();
  context.beginPath();
  context.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
  context.clip();
  spec.underlay?.(context);
  let drawn = 0;
  const margin = radius + 1;
  const minX = box.left - margin;
  const maxX = box.right + margin;
  const minY = box.top - margin;
  const maxY = box.bottom + margin;
  const useIndex = index !== undefined && index.rows === rows;
  const qValues = useIndex ? index.qValues : null;
  const canCullBp = useIndex && index.posSorted && xRange !== undefined;
  const minBp = xRange?.minBp ?? -Infinity;
  const maxBp = xRange?.maxBp ?? Infinity;

  for (let bucket = 0; bucket < BUCKET_COLORS.length; bucket += 1) {
    const isReference = bucket === BUCKET_REFERENCE;
    if (isReference) spec.beforeReference?.(context);
    context.fillStyle = BUCKET_COLORS[bucket];
    context.strokeStyle = isReference ? "rgba(255,255,255,.92)" : "rgba(15,23,42,.32)";
    context.lineWidth = isReference ? 1 : 0.75;
    context.globalAlpha = isReference ? 1 : 0.88;
    context.beginPath();
    if (useIndex && qValues !== null) {
      const indices = index.bucketIndices[bucket];
      const len = indices.length;
      const start = canCullBp && len > 64 ? lowerBoundBucket(rows, indices, minBp) : 0;
      for (let k = start; k < len; k += 1) {
        const i = indices[k];
        const pos = rows[i][ROW_POS];
        if (canCullBp && pos > maxBp) break;
        const px = x(pos);
        if (px < minX || px > maxX) continue;
        const py = y(qValues[i]);
        if (py < minY || py > maxY) continue;
        if (isReference) {
          const r = radius * 1.7;
          context.moveTo(px, py - r);
          context.lineTo(px + r, py);
          context.lineTo(px, py + r);
          context.lineTo(px - r, py);
          context.closePath();
        } else {
          context.moveTo(px + radius, py);
          context.arc(px, py, radius, 0, Math.PI * 2);
        }
        drawn += 1;
      }
    } else {
      for (let i = 0; i < rows.length; i += 1) {
        if (buckets[i] !== bucket) continue;
        const q = logP(rows[i][ROW_P]);
        if (q === null) continue;
        const px = x(rows[i][ROW_POS]);
        const py = y(q);
        if (px < minX || px > maxX || py < minY || py > maxY) continue;
        if (isReference) {
          const r = radius * 1.7;
          context.moveTo(px, py - r);
          context.lineTo(px + r, py);
          context.lineTo(px, py + r);
          context.lineTo(px - r, py);
          context.closePath();
        } else {
          context.moveTo(px + radius, py);
          context.arc(px, py, radius, 0, Math.PI * 2);
        }
        drawn += 1;
      }
    }
    context.fill();
    context.stroke();
  }
  context.restore();
  return drawn;
}

/** The row nearest a pointer within `radius` pixels, the reference winning a near tie; its index, or -1. */
export function nearestRow(
  rows: readonly RegionRow[],
  buckets: Uint8Array,
  x: (bp: number) => number,
  y: (q: number) => number,
  px: number,
  py: number,
  radius: number,
  index?: ScatterIndex,
  bpRange?: Readonly<{ minBp: number; maxBp: number }>,
  xBounds?: Readonly<{ minX: number; maxX: number }>,
): number {
  let best = -1;
  const maxDistanceSq = radius * radius;
  let bestScore = Infinity;
  const useIndex = index !== undefined && index.rows === rows;
  const qValues = useIndex ? index.qValues : null;
  const useBinarySearch = useIndex && index.posSorted && bpRange !== undefined;
  const start = useBinarySearch ? lowerBoundRows(rows, bpRange.minBp) : 0;
  const maxBp = bpRange?.maxBp ?? Infinity;
  const minX = xBounds?.minX ?? -Infinity;
  const maxX = xBounds?.maxX ?? Infinity;

  for (let i = start; i < rows.length; i += 1) {
    const pos = rows[i][ROW_POS];
    if (useBinarySearch && pos > maxBp) break;
    // The cheap horizontal cull first: most rows are nowhere near the pointer, and `logP` is a logarithm.
    const rowX = x(pos);
    if (rowX < minX || rowX > maxX) continue;
    const dx = rowX - px;
    if (dx > radius || dx < -radius) continue;
    const q = qValues !== null ? qValues[i] : logP(rows[i][ROW_P]);
    if (q === null || Number.isNaN(q)) continue;
    const dy = y(q) - py;
    const distance = dx * dx + dy * dy;
    if (distance > maxDistanceSq) continue;
    const score = buckets[i] === BUCKET_REFERENCE ? distance * 0.5 : distance;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}
