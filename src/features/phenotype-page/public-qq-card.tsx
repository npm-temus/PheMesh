"use client";

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useDataset } from "@/components/DatasetProvider";
import { ExportMenu, type ExportItem } from "@/features/variant-page/export-menu";
import { saveFile } from "@/features/phenotype-page/loci-export";
import {
  assertDelimitedColumns,
  encodeDelimitedRecord,
  type DelimitedCell,
} from "@/features/visualizations-next/export/delimited";
import { safeFilenameSegment } from "@/features/visualizations-next/export/filename";
import { niceStep } from "@/features/visualizations-next/plot-ticks";
import type {
  PublicQqCiPoint,
  PublicQqStatus,
  PublicQqStratum,
  PublicQqSummary,
} from "@/lib/pheweb/public-model";
import { GENOME_WIDE_Q } from "@/lib/constants";
import { cn, focusRing } from "@/lib/utils";

const FONT = "Geist, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const MONO_FONT = "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
const SVG_NS = "http://www.w3.org/2000/svg";
const POINT_INDEX_BUCKETS = 256;
const POLYLINE_COLUMN_PX = 0.75;
const POLYLINE_EPSILON_PX = 0.65;
const FONT_READY_TIMEOUT_MS = 3_000;
const MAX_CANVAS_EXPORT_PIXELS = 16_000_000;

/** CVD-safe, red-free, high-contrast (>= 4.1:1 on white) palette ordered rarest → commonest MAF quartile. */
export const PUBLIC_QQ_STRATUM_COLORS = [
  "#0f766e",
  "#0284c7",
  "#b45309",
  "#701a75",
  "#4b5563",
  "#1d4ed8",
] as const;

const OVERALL_COLOR = "#584199";
const LAMBDA_ORDER = ["0.5", "0.1", "0.01", "0.001"] as const;

const DELIMITED_COLUMNS = [
  "trait",
  "ancestry",
  "stratum",
  "maf_min",
  "maf_max",
  "stratum_count",
  "expected_neglog10p",
  "observed_neglog10p",
  "deviation",
  "approx_p",
  "ci_y_min",
  "ci_y_max",
  "max_exp_qval",
  "truncated",
  "cap_status",
] as const;

type QqViewMode = "standard" | "deviation";
type CapStatus = "at_cap" | "before_cap" | null;
type HoverSource = "pointer" | "tap" | "keyboard";

type ScreenPoint = Readonly<{
  expQ: number;
  obsQ: number;
  sx: number;
  sy: number;
  rawIndex: number;
}>;

type PlottedSeries = Readonly<{
  index: number;
  label: string;
  compactLabel: string;
  mafRange: readonly [number, number] | null;
  color: string;
  count: number | null;
  maxExpQval: number | null;
  effectiveMaxExpQ: number | null;
  points: ReadonlyArray<readonly [number, number]>;
  maxExpQ: number;
  maxObsQ: number;
  minDev: number;
  maxDev: number;
  truncated: boolean;
  capStatus: CapStatus;
}>;

type RenderedSeriesEntry = PlottedSeries &
  Readonly<{
    linePoints: readonly ScreenPoint[];
    polyline: string;
    dots: readonly ScreenPoint[];
    capPoint: ScreenPoint | null;
  }>;

type HoverPoint = Readonly<{
  stratumIndex: number;
  label: string;
  color: string;
  expQ: number;
  obsQ: number;
  sx: number;
  sy: number;
  capStatus: CapStatus;
}>;

type IndexedHoverPoint = HoverPoint & Readonly<{ order: number }>;

type HoverState = Readonly<{
  summary: PublicQqSummary | null;
  key: string;
  point: HoverPoint;
  source: HoverSource;
}>;

type PointSpatialIndex = Readonly<{
  left: number;
  invBucketW: number;
  buckets: ReadonlyArray<readonly IndexedHoverPoint[]>;
  size: number;
}>;

type CachedSvgRect = Readonly<{
  left: number;
  top: number;
  width: number;
  height: number;
}>;

type PlotFrame = Readonly<{
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  plotW: number;
  plotH: number;
}>;

type CiPaths = Readonly<{
  polygon: string;
  upper: string;
  lower: string;
}>;

type LineSegment = Readonly<{
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}>;

type AnnotationPos = Readonly<{
  x: number;
  y: number;
  anchor: "end" | "start";
}>;

export type PublicQqCardProps = Readonly<{
  trait: string;
  traitLabel: string;
  ancestry: string;
  ancestryLabel: string;
  summary: PublicQqSummary | null;
  qqStatus?: PublicQqStatus;
  releaseId?: string;
  genomeBuild?: string;
}>;

function buildTicks(minValue: number, maxValue: number, step: number): number[] {
  if (!(step > 0) || !Number.isFinite(step) || !Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
    return [0];
  }
  const ticks: number[] = [];
  const start = Math.ceil((minValue - step * 1e-6) / step) * step;
  for (let i = 0; i < 64; i += 1) {
    const v = start + i * step;
    const rounded = Math.abs(v) < 1e-9 ? 0 : Math.round(v * 1e6) / 1e6;
    if (rounded > maxValue + step * 1e-4) break;
    if (rounded >= minValue - step * 1e-4) ticks.push(rounded);
  }
  return ticks.length > 0 ? ticks : [0];
}

function formatMafBound(value: number): string {
  if (value === 0) return "0";
  if (value >= 0.01) return Number(value.toFixed(3)).toString();
  if (value >= 0.001) return Number(value.toFixed(4)).toString();
  return value.toExponential(1);
}

export function formatMafRangeLabel(stratum: PublicQqStratum): string {
  return `MAF ${formatMafBound(stratum.mafRange[0])}-${formatMafBound(stratum.mafRange[1])}`;
}

function formatMafRangeCompact(stratum: PublicQqStratum): string {
  return `${formatMafBound(stratum.mafRange[0])}-${formatMafBound(stratum.mafRange[1])}`;
}

function formatCompactCount(count: number): string {
  if (count >= 999_950) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString("en-US");
}

function formatQ(value: number): string {
  if (Math.abs(value) < 1e-9) return "0";
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  const formatted = Number.isInteger(abs) ? String(abs) : Number(abs.toFixed(2)).toString();
  return `${sign}${formatted}`;
}

function formatDeviation(obsQ: number, expQ: number): string {
  const diff = obsQ - expQ;
  if (Math.abs(diff) < 0.0005) return "0.000";
  return `${diff > 0 ? "+" : "−"}${Math.abs(diff).toFixed(3)}`;
}

/** Exact log10-space scientific notation, avoiding IEEE-754 subnormal precision loss and underflow above q = 308. */
export function approxPFromQ(q: number, ascii = false): string {
  if (!Number.isFinite(q) || q <= 0) return "1.0";
  if (q < 3) {
    return (10 ** -q).toPrecision(3);
  }
  let exp = Math.floor(-q);
  const mantissa = 10 ** (-q - exp);
  let formatted = mantissa.toFixed(2);
  if (formatted === "10.00") {
    formatted = "1.00";
    exp += 1;
  }
  const minus = ascii ? "-" : "−";
  return `${formatted}e${exp < 0 ? `${minus}${Math.abs(exp)}` : exp}`;
}

function ensureSortedPoints(
  points: ReadonlyArray<readonly [number, number]>,
): ReadonlyArray<readonly [number, number]> {
  if (points.length <= 1) return points;
  let sorted = true;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    if (curr[0] < prev[0] || (curr[0] === prev[0] && curr[1] < prev[1])) {
      sorted = false;
      break;
    }
  }
  if (sorted) return points;
  return [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function clipCiToMaxX(ci: readonly PublicQqCiPoint[], maxX: number): PublicQqCiPoint[] {
  if (ci.length < 2) return [];
  const out: PublicQqCiPoint[] = [];
  for (let i = 0; i < ci.length; i += 1) {
    const pt = ci[i];
    if (pt.x <= maxX) {
      out.push(pt);
    } else {
      const prev = out[out.length - 1];
      if (prev && prev.x < maxX && pt.x > prev.x) {
        const t = (maxX - prev.x) / (pt.x - prev.x);
        out.push({
          x: maxX,
          yMin: prev.yMin + t * (pt.yMin - prev.yMin),
          yMax: prev.yMax + t * (pt.yMax - prev.yMax),
        });
      }
      break;
    }
  }
  if (out.length < 2 || out[out.length - 1].x <= out[0].x) return [];
  return out;
}

function interpolateCiAt(
  ci: readonly PublicQqCiPoint[],
  expQ: number,
): { yMin: number; yMax: number } | null {
  if (ci.length < 2) return null;
  if (expQ < ci[0].x - 1e-6 || expQ > ci[ci.length - 1].x + 1e-6) return null;
  const clampedX = Math.max(ci[0].x, Math.min(ci[ci.length - 1].x, expQ));
  let lo = 0;
  let hi = ci.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ci[mid].x <= clampedX) lo = mid;
    else hi = mid;
  }
  const a = ci[lo];
  const b = ci[hi];
  if (b.x <= a.x) return { yMin: a.yMin, yMax: a.yMax };
  const t = (clampedX - a.x) / (b.x - a.x);
  return {
    yMin: a.yMin + t * (b.yMin - a.yMin),
    yMax: a.yMax + t * (b.yMax - a.yMax),
  };
}

function clipDiagonalLine(
  intercept: number,
  maxX: number,
  minY: number,
  maxY: number,
): { x1: number; y1: number; x2: number; y2: number } | null {
  const xStart = Math.max(0, intercept - maxY);
  const xEnd = Math.min(maxX, intercept - minY);
  if (xEnd <= xStart + 1e-6) return null;
  return {
    x1: xStart,
    y1: intercept - xStart,
    x2: xEnd,
    y2: intercept - xEnd,
  };
}

/** A deviation-mode reference line (obs = `intercept`) clipped to the plotted domain, in screen coordinates. */
function diagonalReferenceLine(
  intercept: number,
  maxX: number,
  minY: number,
  maxY: number,
  xOf: (value: number) => number,
  yOf: (value: number) => number,
): LineSegment | null {
  const seg = clipDiagonalLine(intercept, maxX, minY, maxY);
  if (!seg) return null;
  return { x1: xOf(seg.x1), y1: yOf(seg.y1), x2: xOf(seg.x2), y2: yOf(seg.y2) };
}

/** The hover state, if it belongs to this summary and view (`key`); otherwise none. */
function activeHover(state: HoverState | null, summary: PublicQqSummary | null, key: string): HoverState | null {
  return state && state.summary === summary && state.key === key ? state : null;
}

/** The hover state for `point`, reusing `prev` when nothing changed so React skips the re-render. */
function nextHoverState(
  prev: HoverState | null,
  summary: PublicQqSummary | null,
  key: string,
  point: HoverPoint,
  source: HoverSource,
): HoverState {
  return prev && prev.summary === summary && prev.key === key && prev.point === point && prev.source === source
    ? prev
    : { summary, key, point, source };
}

/** Index of the point whose expQ is nearest `expQ`; the first of equals wins. `points` must not be empty. */
function nearestIndexByExpQ(points: readonly HoverPoint[], expQ: number): number {
  let bestIdx = 0;
  let bestDiff = Math.abs(points[0].expQ - expQ);
  for (let i = 1; i < points.length; i += 1) {
    const diff = Math.abs(points[i].expQ - expQ);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Strictly O(n) per-screen-column decimator for x-sorted QQ points.
 * Groups contiguous points into `colWidthPx` buckets along `sx` and emits
 * `(first, minY, maxY, last)` in chronological order per column, preserving
 * exact vertical range, sharp bends, endpoints, and silhouette without DP's O(n²) cliff.
 */
function decimateScreenColumns(points: readonly ScreenPoint[], colWidthPx: number): ScreenPoint[] {
  const n = points.length;
  if (n <= 2) return [...points];
  const invCol = 1 / Math.max(1e-3, colWidthPx);
  const out: ScreenPoint[] = [];

  let i = 0;
  while (i < n) {
    const firstIdx = i;
    const first = points[firstIdx];
    const col = Math.floor(first.sx * invCol);
    let minIdx = firstIdx;
    let maxIdx = firstIdx;
    let minY = first.sy;
    let maxY = first.sy;
    let lastIdx = firstIdx;

    i += 1;
    while (i < n && Math.floor(points[i].sx * invCol) === col) {
      const sy = points[i].sy;
      if (sy < minY) {
        minY = sy;
        minIdx = i;
      }
      if (sy > maxY) {
        maxY = sy;
        maxIdx = i;
      }
      lastIdx = i;
      i += 1;
    }

    out.push(first);
    if (lastIdx > firstIdx) {
      const last = points[lastIdx];
      const keepMin = minIdx > firstIdx && minIdx < lastIdx && minY !== first.sy && minY !== last.sy;
      const keepMax =
        maxIdx > firstIdx &&
        maxIdx < lastIdx &&
        maxIdx !== minIdx &&
        maxY !== first.sy &&
        maxY !== last.sy;
      if (minIdx <= maxIdx) {
        if (keepMin) out.push(points[minIdx]);
        if (keepMax) out.push(points[maxIdx]);
      } else {
        if (keepMax) out.push(points[maxIdx]);
        if (keepMin) out.push(points[minIdx]);
      }
      const isFlatNonTerminal =
        !keepMin && !keepMax && Math.abs(last.sy - first.sy) < 1e-6 && lastIdx < n - 1;
      if (!isFlatNonTerminal) {
        out.push(last);
      }
    }
  }
  return out;
}

/**
 * Strictly O(n) single-pass x-monotone sleeve simplifier that collapses
 * sub-pixel collinear runs and PheWeb pixel-grid staircase steps while keeping
 * every point within `epsilonPx` vertically of the emitted polyline.
 */
function simplifyMonotoneSleeve(points: readonly ScreenPoint[], epsilonPx: number): ScreenPoint[] {
  const m = points.length;
  if (m <= 2) return [...points];
  const out: ScreenPoint[] = [points[0]];
  let anchorIdx = 0;
  let lastValidIdx = 0;
  let loSlope = Number.NEGATIVE_INFINITY;
  let hiSlope = Number.POSITIVE_INFINITY;

  let i = 1;
  while (i < m) {
    const anchor = points[anchorIdx];
    const pt = points[i];
    const dx = pt.sx - anchor.sx;
    if (dx <= 1e-6) {
      if (Math.abs(pt.sy - anchor.sy) <= epsilonPx) {
        lastValidIdx = i;
        i += 1;
        continue;
      }
      if (lastValidIdx > anchorIdx) {
        out.push(points[lastValidIdx]);
        anchorIdx = lastValidIdx;
        loSlope = Number.NEGATIVE_INFINITY;
        hiSlope = Number.POSITIVE_INFINITY;
        continue;
      }
      out.push(pt);
      anchorIdx = i;
      lastValidIdx = i;
      loSlope = Number.NEGATIVE_INFINITY;
      hiSlope = Number.POSITIVE_INFINITY;
      i += 1;
      continue;
    }

    const dy = pt.sy - anchor.sy;
    const slope = dy / dx;
    const nextLo = Math.max(loSlope, (dy - epsilonPx) / dx);
    const nextHi = Math.min(hiSlope, (dy + epsilonPx) / dx);

    if (slope >= loSlope && slope <= hiSlope && nextLo <= nextHi) {
      loSlope = nextLo;
      hiSlope = nextHi;
      lastValidIdx = i;
      i += 1;
    } else if (lastValidIdx > anchorIdx) {
      out.push(points[lastValidIdx]);
      anchorIdx = lastValidIdx;
      loSlope = Number.NEGATIVE_INFINITY;
      hiSlope = Number.POSITIVE_INFINITY;
    } else {
      out.push(pt);
      anchorIdx = i;
      lastValidIdx = i;
      loSlope = Number.NEGATIVE_INFINITY;
      hiSlope = Number.POSITIVE_INFINITY;
      i += 1;
    }
  }

  if (anchorIdx < m - 1) {
    out.push(points[m - 1]);
  }
  return out;
}

/** Strictly O(n) screen-space polyline simplifier (column decimation + monotone sleeve). */
function simplifyScreenPolyline(
  points: readonly ScreenPoint[],
  colWidthPx = POLYLINE_COLUMN_PX,
  epsilonPx = POLYLINE_EPSILON_PX,
): ScreenPoint[] {
  if (points.length <= 2) return [...points];
  const columnDecimated = decimateScreenColumns(points, colWidthPx);
  return simplifyMonotoneSleeve(columnDecimated, epsilonPx);
}

function queryPointSpatialIndex(
  index: PointSpatialIndex,
  mx: number,
  my: number,
  radiusPx: number,
): HoverPoint | null {
  if (index.size === 0) return null;
  const maxBucket = index.buckets.length - 1;
  const rawMin = Math.floor((mx - radiusPx - index.left) * index.invBucketW);
  const rawMax = Math.floor((mx + radiusPx - index.left) * index.invBucketW);
  const bMin = rawMin < 0 ? 0 : rawMin > maxBucket ? maxBucket : rawMin;
  const bMax = rawMax < 0 ? 0 : rawMax > maxBucket ? maxBucket : rawMax;

  let best: IndexedHoverPoint | null = null;
  let bestDistSq = radiusPx * radiusPx;
  let bestOrder = -1;

  // Break exact-coordinate ties in favor of the top-painted stratum (highest paint order).
  for (let b = bMin; b <= bMax; b += 1) {
    const bucket = index.buckets[b];
    for (let i = 0; i < bucket.length; i += 1) {
      const pt = bucket[i];
      const dx = pt.sx - mx;
      const dx2 = dx * dx;
      if (dx2 > bestDistSq) continue;
      const dy = pt.sy - my;
      const d2 = dx2 + dy * dy;
      if (d2 < bestDistSq || (d2 === bestDistSq && (best === null || pt.order > bestOrder))) {
        bestDistSq = d2;
        bestOrder = pt.order;
        best = pt;
      }
    }
  }
  return best;
}

async function waitForFontsWithTimeout(timeoutMs = FONT_READY_TIMEOUT_MS): Promise<void> {
  const ready = typeof document !== "undefined" ? document.fonts?.ready : undefined;
  if (!ready) return;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      ready.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timerId = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }
}

function downloadBlob(blob: Blob, filename: string, revokeDelayMs = 2_000): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  let clicked = false;
  try {
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    clicked = true;
  } finally {
    anchor.remove();
    if (clicked) {
      setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
    } else {
      URL.revokeObjectURL(url);
    }
  }
  void import("@/features/visualizations-next/export/export-announcements")
    .then(({ announceVisualizationExport }) => {
      announceVisualizationExport(`Export complete: ${filename.trim() || "file"}.`, document);
    })
    .catch(() => {
      // Ignore dynamic import errors during export announcement.
    });
}

/**
 * Thin densely-quantized PheWeb 2D pixel-grid bins for dot rendering while keeping
 * endpoints and discrete upper-tail points un-thinned.
 */
function thinScreenDots(
  points: readonly ScreenPoint[],
  bodyStepPx: number,
  effectiveMaxExpQ: number | null,
): ScreenPoint[] {
  if (points.length <= 2) return [...points];
  const tailExpFloor = effectiveMaxExpQ !== null ? effectiveMaxExpQ - 1.5 : Number.POSITIVE_INFINITY;
  const isTail = (pt: ScreenPoint) => pt.obsQ >= GENOME_WIDE_Q || pt.expQ >= tailExpFloor;
  let tailCount = 0;
  for (const pt of points) {
    if (isTail(pt)) tailCount += 1;
  }
  // Keep discrete tail points completely un-thinned; if a dense 2D pixel grid supplies
  // hundreds of closely-spaced tail points, relax spacing rather than stacking blobs.
  const keepAllTail = tailCount <= 48;
  const bodyStepSq = bodyStepPx * bodyStepPx;
  const denseTailStepSq = 3.2 * 3.2;

  const out: ScreenPoint[] = [];
  let lastSx = Number.NEGATIVE_INFINITY;
  let lastSy = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    const isEnd = i === 0 || i === points.length - 1;
    const tail = isTail(pt);
    const dx = pt.sx - lastSx;
    const dy = pt.sy - lastSy;
    const d2 = dx * dx + dy * dy;
    const stepSq = tail ? (keepAllTail ? 0 : denseTailStepSq) : bodyStepSq;
    if (isEnd || (tail && keepAllTail) || d2 >= stepSq) {
      if (
        i === points.length - 1 &&
        out.length > 1 &&
        !keepAllTail &&
        d2 < bodyStepSq * 0.25
      ) {
        out[out.length - 1] = pt;
      } else {
        out.push(pt);
      }
      lastSx = pt.sx;
      lastSy = pt.sy;
    }
  }
  return out;
}

function svgEl(doc: Document, tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

const MemoExportMenu = memo(ExportMenu);

const StaticPlotFrame = memo(function StaticPlotFrame({
  titleText,
  descId,
  descText,
  clipId,
  frame,
  xTicks,
  yTicks,
  xOf,
  yOf,
  ciPaths,
  thresholdGeom,
  capGeom,
  inferredCapY,
  capPos,
}: {
  titleText: string;
  descId: string;
  descText: string;
  clipId: string;
  frame: PlotFrame;
  xTicks: readonly number[];
  yTicks: readonly number[];
  xOf: (expQ: number) => number;
  yOf: (yVal: number) => number;
  ciPaths: CiPaths | null;
  thresholdGeom: LineSegment | null;
  capGeom: LineSegment | null;
  inferredCapY: number | null;
  capPos: AnnotationPos | null;
}) {
  return (
    <>
      <title>{titleText}</title>
      <desc id={descId}>{descText}</desc>
      <defs>
        <clipPath id={clipId}>
          <rect x={frame.left} y={frame.top} width={frame.plotW} height={frame.plotH} />
        </clipPath>
      </defs>
      <rect x={0} y={0} width={frame.width} height={frame.height} fill="#ffffff" />

      {/* Gridlines */}
      {xTicks.map((tick) => {
        const px = xOf(tick);
        return (
          <g key={`x-${tick}`}>
            <line x1={px} x2={px} y1={frame.top} y2={frame.bottom} stroke="#eceef2" strokeWidth={1} />
            <text
              x={px}
              y={frame.bottom + 18}
              textAnchor="middle"
              fontSize={11}
              fontFamily={FONT}
              fill="#4b5563"
            >
              {formatQ(tick)}
            </text>
          </g>
        );
      })}
      {yTicks.map((tick) => {
        const py = yOf(tick);
        return (
          <g key={`y-${tick}`}>
            <line x1={frame.left} x2={frame.right} y1={py} y2={py} stroke="#eceef2" strokeWidth={1} />
            <text
              x={frame.left - 8}
              y={py + 4}
              textAnchor="end"
              fontSize={11}
              fontFamily={FONT}
              fill="#4b5563"
            >
              {formatQ(tick)}
            </text>
          </g>
        );
      })}

      {/* Plot border */}
      <rect
        x={frame.left}
        y={frame.top}
        width={frame.plotW}
        height={frame.plotH}
        fill="none"
        stroke="#d6dae2"
        strokeWidth={1}
      />

      {/* 95% null expectation band: fill without vertical closing stroke + upper/lower strokes */}
      {ciPaths ? (
        <g data-testid="public-qq-ci" clipPath={`url(#${clipId})`}>
          <polygon points={ciPaths.polygon} fill="rgba(88, 65, 153, 0.12)" stroke="none" />
          <polyline
            points={ciPaths.upper}
            fill="none"
            stroke="rgba(88, 65, 153, 0.34)"
            strokeWidth={0.9}
          />
          <polyline
            points={ciPaths.lower}
            fill="none"
            stroke="rgba(88, 65, 153, 0.34)"
            strokeWidth={0.9}
          />
        </g>
      ) : null}

      {/* Genome-wide significance rule */}
      {thresholdGeom ? (
        <line
          clipPath={`url(#${clipId})`}
          x1={thresholdGeom.x1}
          y1={thresholdGeom.y1}
          x2={thresholdGeom.x2}
          y2={thresholdGeom.y2}
          stroke="#c46167"
          strokeWidth={1.25}
          strokeDasharray="6 5"
        />
      ) : null}

      {/* Upstream display cap rule when any visible stratum is truncated */}
      {capGeom && inferredCapY !== null ? (
        <g data-testid="public-qq-cap-rule">
          <line
            clipPath={`url(#${clipId})`}
            x1={capGeom.x1}
            y1={capGeom.y1}
            x2={capGeom.x2}
            y2={capGeom.y2}
            stroke="#6b7280"
            strokeWidth={1.1}
            strokeDasharray="3 3"
          />
          {capPos ? (
            <text
              x={capPos.x}
              y={capPos.y}
              textAnchor={capPos.anchor}
              fontSize={10}
              fontWeight={600}
              fontFamily={FONT}
              fill="#4b5563"
              stroke="#ffffff"
              strokeWidth={4}
              strokeLinejoin="round"
              paintOrder="stroke"
            >
              {`Upstream cap (${formatQ(inferredCapY)})`}
            </text>
          ) : null}
        </g>
      ) : null}
    </>
  );
});

const StratumSeriesMarks = memo(function StratumSeriesMarks({
  entry,
}: {
  entry: RenderedSeriesEntry;
}) {
  const { index, color, linePoints, polyline, dots, capPoint } = entry;
  return (
    <>
      {linePoints.length >= 2 ? (
        <polyline
          points={polyline}
          fill="none"
          stroke={color}
          strokeWidth={1.7}
          strokeOpacity={0.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {dots.map((pt, ptIndex) => (
        <circle
          key={ptIndex}
          cx={pt.sx}
          cy={pt.sy}
          r={1.9}
          fill={color}
          fillOpacity={0.94}
        />
      ))}
      {capPoint ? (
        <polygon
          data-testid={`public-qq-cap-marker-${index}`}
          points={`${capPoint.sx},${capPoint.sy - 6.5} ${capPoint.sx - 4.4},${capPoint.sy + 1.5} ${capPoint.sx + 4.4},${capPoint.sy + 1.5}`}
          fill={color}
          stroke="#ffffff"
          strokeWidth={1.1}
        />
      ) : null}
    </>
  );
});

const StratumSeriesLayer = memo(function StratumSeriesLayer({
  entry,
  dimmed,
}: {
  entry: RenderedSeriesEntry;
  dimmed: boolean;
}) {
  return (
    <g
      data-testid={`public-qq-stratum-${entry.index}`}
      opacity={dimmed ? 0.25 : 1}
    >
      <StratumSeriesMarks entry={entry} />
    </g>
  );
});

const StaticPlotForeground = memo(function StaticPlotForeground({
  frame,
  viewMode,
  identityLine,
  thresholdGeom,
  thresholdPos,
}: {
  frame: PlotFrame;
  viewMode: QqViewMode;
  identityLine: LineSegment;
  thresholdGeom: LineSegment | null;
  thresholdPos: AnnotationPos | null;
}) {
  return (
    <>
      {/* Null identity reference drawn above curves */}
      <line
        data-testid="public-qq-identity"
        x1={identityLine.x1}
        y1={identityLine.y1}
        x2={identityLine.x2}
        y2={identityLine.y2}
        stroke="#374151"
        strokeWidth={1.35}
        strokeDasharray="6 4"
        strokeOpacity={0.85}
      />

      {/* Genome-wide significance badge painted above curves with white halo */}
      {thresholdGeom && thresholdPos ? (
        <text
          x={thresholdPos.x}
          y={thresholdPos.y}
          textAnchor={thresholdPos.anchor}
          fontSize={10.5}
          fontWeight={600}
          fontFamily={FONT}
          fill="#a8434a"
          stroke="#ffffff"
          strokeWidth={4}
          strokeLinejoin="round"
          paintOrder="stroke"
        >
          5×10
          <tspan dy="-3" fontSize={8}>−8</tspan>
        </text>
      ) : null}

      {/* Axis titles using portable <tspan> subscripts */}
      <text
        x={frame.left + frame.plotW / 2}
        y={frame.height - 12}
        textAnchor="middle"
        fontSize={12}
        fontWeight={600}
        fontFamily={FONT}
        fill="#374151"
      >
        Expected −log
        <tspan dy="2.5" fontSize={9}>10</tspan>
        <tspan dy="-2.5">(p)</tspan>
      </text>
      <text
        x={16}
        y={frame.top + frame.plotH / 2}
        textAnchor="middle"
        fontSize={12}
        fontWeight={600}
        fontFamily={FONT}
        fill="#374151"
        transform={`rotate(-90 16 ${frame.top + frame.plotH / 2})`}
      >
        {viewMode === "deviation" ? (
          <>
            Observed − Expected (−log
            <tspan dy="2.5" fontSize={9}>10</tspan>
            <tspan dy="-2.5">p)</tspan>
          </>
        ) : (
          <>
            Observed −log
            <tspan dy="2.5" fontSize={9}>10</tspan>
            <tspan dy="-2.5">(p)</tspan>
          </>
        )}
      </text>
    </>
  );
});

/**
 * Interactive QQ plot card for public PheWeb 1 / PheWeb 2 summary endpoints
 * (`/api/qq/pheno/<phenocode>.json` and `/api/v1/phenotypes/<phenocode>/.<strat>/qq`).
 */
function PublicQqCardImpl({
  trait,
  traitLabel,
  ancestry,
  ancestryLabel,
  summary,
  qqStatus,
  releaseId,
  genomeBuild,
}: PublicQqCardProps) {
  const dataset = useDataset();
  const resolvedGenomeBuild = genomeBuild ?? dataset.genomeBuild ?? null;
  const headingId = useId();
  const descId = useId();
  const strataLabelId = useId();
  const clipId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const svgRectRef = useRef<CachedSvgRect | null>(null);
  const pendingPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const pointerRafRef = useRef<number | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [viewMode, setViewMode] = useState<QqViewMode>("standard");
  const [stratumSelection, setStratumSelection] = useState<{
    summary: PublicQqSummary | null;
    value: number | "all";
  }>({ summary, value: "all" });
  const [hoverState, setHoverState] = useState<HoverState | null>(null);

  const resolvedStatus: PublicQqStatus = qqStatus ?? (summary ? "ready" : "not_found");

  const validByMaf = useMemo(
    () => (summary?.byMaf ?? []).filter((stratum) => stratum.points.length > 0),
    [summary],
  );
  const isStratified = validByMaf.length > 0;

  const { seriesList, inferredCapY } = useMemo<{
    seriesList: PlottedSeries[];
    inferredCapY: number | null;
  }>(() => {
    const rawSeries: Omit<PlottedSeries, "capStatus">[] = [];

    const buildEntry = (
      index: number,
      label: string,
      compactLabel: string,
      mafRange: readonly [number, number] | null,
      color: string,
      count: number | null,
      maxExpQval: number | null,
      rawPoints: ReadonlyArray<readonly [number, number]>,
    ) => {
      const points = ensureSortedPoints(rawPoints);
      const effectiveMaxExpQ =
        maxExpQval ?? (count !== null && count > 0 ? -Math.log10(0.5 / count) : null);
      const last = points[points.length - 1];
      const maxExpQ = last ? last[0] : 0;
      let maxObsQ = 0;
      let minDev = 0;
      let maxDev = 0;
      for (let i = 0; i < points.length; i += 1) {
        const [expQ, obsQ] = points[i];
        if (obsQ > maxObsQ) maxObsQ = obsQ;
        const dev = obsQ - expQ;
        if (dev < minDev) minDev = dev;
        if (dev > maxDev) maxDev = dev;
      }
      const truncated = effectiveMaxExpQ !== null && last[0] < effectiveMaxExpQ - 0.4;
      return {
        index,
        label,
        compactLabel,
        mafRange,
        color,
        count,
        maxExpQval,
        effectiveMaxExpQ,
        points,
        maxExpQ,
        maxObsQ,
        minDev,
        maxDev,
        truncated,
      };
    };

    if (validByMaf.length > 0) {
      for (let index = 0; index < validByMaf.length; index += 1) {
        const stratum = validByMaf[index];
        rawSeries.push(
          buildEntry(
            index,
            formatMafRangeLabel(stratum),
            formatMafRangeCompact(stratum),
            stratum.mafRange,
            PUBLIC_QQ_STRATUM_COLORS[index % PUBLIC_QQ_STRATUM_COLORS.length],
            stratum.count,
            stratum.maxExpQval,
            stratum.points,
          ),
        );
      }
    } else if (summary?.overall && summary.overall.points.length > 0) {
      rawSeries.push(
        buildEntry(
          0,
          "All variants",
          "All variants",
          null,
          OVERALL_COLOR,
          summary.count,
          summary.overall.maxExpQval,
          summary.overall.points,
        ),
      );
    }

    let highestTruncatedObs: number | null = null;
    let maxObsAcrossAll = 0;
    for (const entry of rawSeries) {
      if (entry.maxObsQ > maxObsAcrossAll) maxObsAcrossAll = entry.maxObsQ;
      if (entry.truncated && entry.points.length > 0) {
        const lastObs = entry.points[entry.points.length - 1][1];
        if (highestTruncatedObs === null || lastObs > highestTruncatedObs) {
          highestTruncatedObs = lastObs;
        }
      }
    }

    // Only infer a cohort display cap when the highest truncated terminal obsQ isn't
    // contradicted by another stratum extending meaningfully above it.
    const capCeiling =
      highestTruncatedObs !== null &&
      highestTruncatedObs > 0 &&
      highestTruncatedObs >= maxObsAcrossAll - 0.15
        ? highestTruncatedObs
        : null;

    const capTol = capCeiling !== null ? Math.max(0.15, capCeiling * 0.015) : 0;
    const finalized: PlottedSeries[] = rawSeries.map((entry) => {
      if (!entry.truncated) {
        return { ...entry, capStatus: null };
      }
      const lastObs = entry.points[entry.points.length - 1][1];
      const capStatus: CapStatus =
        capCeiling !== null && lastObs >= capCeiling - capTol ? "at_cap" : "before_cap";
      return { ...entry, capStatus };
    });

    return { seriesList: finalized, inferredCapY: capCeiling };
  }, [summary, validByMaf]);

  const rawCi = useMemo(() => summary?.ci ?? [], [summary]);

  const selectedStratum = stratumSelection.summary === summary ? stratumSelection.value : "all";
  const activeStratum =
    isStratified && seriesList.length > 1 && selectedStratum !== "all" && selectedStratum < seriesList.length
      ? selectedStratum
      : "all";

  const visibleSeries = useMemo(
    () => seriesList.filter((entry) => activeStratum === "all" || entry.index === activeStratum),
    [seriesList, activeStratum],
  );

  const anyVisibleTruncated = useMemo(
    () => visibleSeries.some((entry) => entry.truncated),
    [visibleSeries],
  );

  const hoverContextKey = `${trait}|${ancestry}|${activeStratum}|${viewMode}`;
  const activeHoverState = activeHover(hoverState, summary, hoverContextKey);
  const hover = activeHoverState?.point ?? null;
  const hoverSource = activeHoverState?.source ?? null;

  const setHover = useCallback(
    (point: HoverPoint | null, source: HoverSource = "pointer") => {
      setHoverState((prev) => {
        if (point === null) {
          return prev === null ? prev : null;
        }
        return nextHoverState(prev, summary, hoverContextKey, point, source);
      });
    },
    [summary, hoverContextKey],
  );

  const hasChart = seriesList.length > 0;

  useLayoutEffect(() => {
    if (!hasChart) return;
    const stage = stageRef.current;
    if (!stage) return;
    const initialWidth = Math.floor(stage.clientWidth);
    setMeasuredWidth((prev) => (prev === initialWidth ? prev : initialWidth));
    if (typeof ResizeObserver === "undefined") return;
    let rafId: number | null = null;
    let pendingWidth: number | null = null;
    const flush = () => {
      rafId = null;
      const nextWidth = pendingWidth;
      pendingWidth = null;
      if (nextWidth === null) return;
      setMeasuredWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    const observer = new ResizeObserver((entries) => {
      svgRectRef.current = null;
      const width = entries[0]?.contentRect.width;
      if (typeof width !== "number" || !Number.isFinite(width)) return;
      pendingWidth = Math.floor(width);
      if (rafId !== null) return;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(flush);
      } else {
        flush();
      }
    });
    observer.observe(stage);
    return () => {
      observer.disconnect();
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
    };
  }, [hasChart]);

  useEffect(() => {
    if (!hasChart) return;
    const invalidate = () => {
      svgRectRef.current = null;
    };
    window.addEventListener("scroll", invalidate, { capture: true, passive: true });
    window.addEventListener("resize", invalidate, { passive: true });
    return () => {
      window.removeEventListener("scroll", invalidate, { capture: true });
      window.removeEventListener("resize", invalidate);
    };
  }, [hasChart]);

  const stageWidth = measuredWidth > 0 ? Math.max(300, measuredWidth) : 760;
  const compact = stageWidth < 480;

  const { domains, clippedCi, dataSupportMaxX } = useMemo(() => {
    let visiblePointsMaxX = 0;
    let visibleExpectedMaxX = 0;
    for (const entry of visibleSeries) {
      if (entry.effectiveMaxExpQ !== null && entry.effectiveMaxExpQ > visibleExpectedMaxX) {
        visibleExpectedMaxX = entry.effectiveMaxExpQ;
      }
      if (entry.maxExpQ > visiblePointsMaxX) visiblePointsMaxX = entry.maxExpQ;
    }
    const activeTargetMaxX = Math.max(1, visiblePointsMaxX, visibleExpectedMaxX);
    const ciMaxX = rawCi.length >= 2 ? rawCi[rawCi.length - 1].x : 0;
    // Don't let a cohort-wide CI band stretch X far past an isolated smaller stratum's support.
    const rawMaxX =
      ciMaxX > activeTargetMaxX && ciMaxX <= activeTargetMaxX + 0.25
        ? ciMaxX
        : activeTargetMaxX;
    const xCeilStep = rawMaxX <= 6.5 ? 0.5 : niceStep(rawMaxX, 8);
    const maxX = Math.max(1, Math.ceil((rawMaxX * 1.01) / xCeilStep) * xCeilStep);
    const xStep = rawMaxX <= 6.5 ? (compact ? 1 : 0.5) : niceStep(maxX, compact ? 5 : 8);

    const activeCi = clipCiToMaxX(rawCi, maxX);
    const activeCiMaxX = activeCi.length >= 2 ? activeCi[activeCi.length - 1].x : 0;
    const supportMaxX = Math.min(maxX, Math.max(activeTargetMaxX, activeCiMaxX));

    if (viewMode === "deviation") {
      let rawMinY = 0;
      let rawMaxY = 0.5;
      for (const entry of visibleSeries) {
        if (entry.minDev < rawMinY) rawMinY = entry.minDev;
        if (entry.maxDev > rawMaxY) rawMaxY = entry.maxDev;
      }
      for (const pt of activeCi) {
        const lo = pt.yMin - pt.x;
        const hi = pt.yMax - pt.x;
        if (lo < rawMinY) rawMinY = lo;
        if (hi > rawMaxY) rawMaxY = hi;
      }
      const span = Math.max(0.5, rawMaxY - rawMinY);
      const yStep = niceStep(span, compact ? 5 : 7);
      const minY = Math.min(0, Math.floor((rawMinY - span * 0.05) / yStep) * yStep);
      const maxY = Math.max(yStep, Math.ceil((rawMaxY + span * 0.06) / yStep) * yStep);
      return {
        domains: { maxX, minY, maxY, xStep, yStep },
        clippedCi: activeCi,
        dataSupportMaxX: supportMaxX,
      };
    }

    let rawMaxY = 1;
    for (const entry of visibleSeries) {
      if (entry.maxObsQ > rawMaxY) rawMaxY = entry.maxObsQ;
    }
    for (const pt of activeCi) {
      if (pt.yMax > rawMaxY) rawMaxY = pt.yMax;
    }
    if (anyVisibleTruncated && inferredCapY !== null && inferredCapY > rawMaxY) {
      rawMaxY = inferredCapY;
    }
    const yStep = niceStep(rawMaxY, compact ? 6 : 8);
    const maxY = Math.max(yStep, Math.ceil((rawMaxY * 1.03) / yStep) * yStep);
    return {
      domains: { maxX, minY: 0, maxY, xStep, yStep },
      clippedCi: activeCi,
      dataSupportMaxX: supportMaxX,
    };
  }, [visibleSeries, rawCi, compact, viewMode, anyVisibleTruncated, inferredCapY]);

  const xTicks = useMemo(() => buildTicks(0, domains.maxX, domains.xStep), [domains.maxX, domains.xStep]);
  const yTicks = useMemo(
    () => buildTicks(domains.minY, domains.maxY, domains.yStep),
    [domains.minY, domains.maxY, domains.yStep],
  );

  const frame = useMemo<PlotFrame>(() => {
    const yMaxChars = Math.max(2, ...yTicks.map((t) => formatQ(t).length));
    const left = Math.round(Math.max(compact ? 48 : 56, 34 + yMaxChars * 7.5));
    const right = stageWidth - (compact ? 14 : 22);
    const top = 20;
    const bottomMargin = compact ? 44 : 48;
    const plotW = Math.max(160, right - left);
    // Match responsive CSS stage heights (`h-[304px] @min-[480px]:h-[508px]`) to eliminate SSR → mount CLS.
    const plotH = compact ? 240 : 440;
    const bottom = top + plotH;
    const height = bottom + bottomMargin;
    return { width: stageWidth, height, left, right, top, bottom, plotW, plotH };
  }, [stageWidth, compact, yTicks]);

  useEffect(() => {
    svgRectRef.current = null;
  }, [frame.width, frame.height, hasChart]);

  const xOf = useCallback(
    (expQ: number) => frame.left + (expQ / domains.maxX) * frame.plotW,
    [frame.left, frame.plotW, domains.maxX],
  );
  const yOf = useCallback(
    (yVal: number) =>
      frame.bottom - ((yVal - domains.minY) / (domains.maxY - domains.minY)) * frame.plotH,
    [frame.bottom, frame.plotH, domains.minY, domains.maxY],
  );
  const yValueOf = useCallback(
    (expQ: number, obsQ: number) => (viewMode === "deviation" ? obsQ - expQ : obsQ),
    [viewMode],
  );

  const ciPaths = useMemo<CiPaths | null>(() => {
    if (clippedCi.length < 2) return null;
    const upperCoords = clippedCi.map((pt) => {
      const yVal = viewMode === "deviation" ? pt.yMax - pt.x : pt.yMax;
      const clampedY = Math.max(domains.minY, Math.min(domains.maxY, yVal));
      return `${xOf(pt.x).toFixed(1)},${yOf(clampedY).toFixed(1)}`;
    });
    const lowerCoords = clippedCi.map((pt) => {
      const yVal = viewMode === "deviation" ? pt.yMin - pt.x : pt.yMin;
      const clampedY = Math.max(domains.minY, Math.min(domains.maxY, yVal));
      return `${xOf(pt.x).toFixed(1)},${yOf(clampedY).toFixed(1)}`;
    });
    return {
      polygon: [...upperCoords, ...[...lowerCoords].reverse()].join(" "),
      upper: upperCoords.join(" "),
      lower: lowerCoords.join(" "),
    };
  }, [clippedCi, viewMode, domains.minY, domains.maxY, xOf, yOf]);

  const identityLine = useMemo<LineSegment>(() => {
    if (viewMode === "deviation") {
      return { x1: xOf(0), y1: yOf(0), x2: xOf(dataSupportMaxX), y2: yOf(0) };
    }
    const end = Math.min(dataSupportMaxX, domains.maxY);
    return { x1: xOf(0), y1: yOf(0), x2: xOf(end), y2: yOf(end) };
  }, [viewMode, dataSupportMaxX, domains.maxY, xOf, yOf]);

  const thresholdGeom = useMemo<LineSegment | null>(() => {
    if (viewMode === "deviation") {
      return diagonalReferenceLine(GENOME_WIDE_Q, domains.maxX, domains.minY, domains.maxY, xOf, yOf);
    }
    if (domains.maxY < GENOME_WIDE_Q) return null;
    const y = yOf(GENOME_WIDE_Q);
    return { x1: frame.left, y1: y, x2: frame.right, y2: y };
  }, [viewMode, domains.maxX, domains.minY, domains.maxY, frame.left, frame.right, xOf, yOf]);

  const capGeom = useMemo<LineSegment | null>(() => {
    if (!anyVisibleTruncated || inferredCapY === null) return null;
    if (viewMode === "deviation") {
      return diagonalReferenceLine(inferredCapY, domains.maxX, domains.minY, domains.maxY, xOf, yOf);
    }
    if (inferredCapY > domains.maxY + 1e-6 || inferredCapY < domains.minY) return null;
    const y = yOf(inferredCapY);
    return { x1: frame.left, y1: y, x2: frame.right, y2: y };
  }, [anyVisibleTruncated, inferredCapY, viewMode, domains.maxX, domains.minY, domains.maxY, frame.left, frame.right, xOf, yOf]);

  // Collision-free placement for threshold & cap annotations.
  const annotationLabels = useMemo(() => {
    const minLabelY = frame.top + 13;
    const maxLabelY = frame.bottom - 5;
    const clampY = (y: number) => Math.max(minLabelY, Math.min(maxLabelY, y));

    const placeForLine = (
      geom: LineSegment,
      minLeftOffset: number,
    ): AnnotationPos => {
      const endX = Math.min(frame.right - 7, Math.max(frame.left + minLeftOffset, geom.x2 - 4));
      const isDownwardDiagonal = geom.y2 > geom.y1 + 1;
      if (isDownwardDiagonal) {
        // Right-anchored text extends left where a downward-sloping diagonal rises above y2,
        // so placing the label below y2 keeps the text completely clear of the dashed line.
        if (geom.y2 + 12 <= maxLabelY) {
          return {
            x: endX,
            y: clampY(geom.y2 + 12),
            anchor: "end",
          };
        }
        // Diagonal exits at the bottom edge: place right of the exit point above y2.
        if (geom.x2 + minLeftOffset <= frame.right - 4) {
          return {
            x: geom.x2 + 6,
            y: clampY(geom.y2 - 5),
            anchor: "start",
          };
        }
        return {
          x: endX,
          y: clampY(geom.y2 - 5),
          anchor: "end",
        };
      }
      const baseY = geom.y2;
      const preferredY = baseY - 5 < minLabelY ? baseY + 13 : baseY - 5;
      return {
        x: endX,
        y: clampY(preferredY),
        anchor: "end",
      };
    };

    let thresholdPos = thresholdGeom ? placeForLine(thresholdGeom, 48) : null;
    let capPos = capGeom ? placeForLine(capGeom, 110) : null;

    if (
      thresholdPos &&
      capPos &&
      Math.abs(thresholdPos.y - capPos.y) < 16 &&
      Math.abs(thresholdPos.x - capPos.x) < 130
    ) {
      const capIsDiagonal = capGeom!.y2 > capGeom!.y1 + 1;
      const capStartPos = (): AnnotationPos => ({
        x: capIsDiagonal ? Math.min(frame.right - 110, capGeom!.x1 + 8) : frame.left + 8,
        y: clampY(capGeom!.y1 - 5 < minLabelY ? capGeom!.y1 + 13 : capGeom!.y1 - 5),
        anchor: "start",
      });
      if (capGeom!.y2 <= thresholdGeom!.y2) {
        const movedThresholdY = thresholdGeom!.y2 + 13;
        if (movedThresholdY <= maxLabelY && Math.abs(movedThresholdY - capPos.y) >= 15) {
          thresholdPos = { ...thresholdPos, y: movedThresholdY };
        } else {
          capPos = capStartPos();
        }
      } else {
        const movedCapY = capGeom!.y2 + 13;
        if (movedCapY <= maxLabelY && Math.abs(movedCapY - thresholdPos.y) >= 15) {
          capPos = { ...capPos, y: movedCapY };
        } else {
          capPos = capStartPos();
        }
      }
    }

    return { thresholdPos, capPos };
  }, [thresholdGeom, capGeom, frame.top, frame.bottom, frame.left, frame.right]);

  const pointCapStatus = useCallback((entry: PlottedSeries, rawIndex: number, obsQ: number): CapStatus => {
    if (!entry.truncated || entry.points.length === 0) return null;
    const lastIndex = entry.points.length - 1;
    const lastObs = entry.points[lastIndex][1];
    if (entry.capStatus === "at_cap") {
      return rawIndex === lastIndex || obsQ >= lastObs - 0.05 ? "at_cap" : null;
    }
    return rawIndex === lastIndex ? "before_cap" : null;
  }, []);

  // Single geometry pass: project once, populate 256-bucket x-index, decimate polyline, thin dots.
  const { renderedSeries, pointIndex } = useMemo<{
    renderedSeries: RenderedSeriesEntry[];
    pointIndex: PointSpatialIndex;
  }>(() => {
    const invBucketW = POINT_INDEX_BUCKETS / Math.max(1, frame.plotW);
    const buckets: IndexedHoverPoint[][] = Array.from({ length: POINT_INDEX_BUCKETS }, () => []);
    let order = 0;

    const rendered: RenderedSeriesEntry[] = new Array(visibleSeries.length);
    for (let s = 0; s < visibleSeries.length; s += 1) {
      const entry = visibleSeries[s];
      const len = entry.points.length;
      const projected: ScreenPoint[] = new Array(len);
      for (let rawIndex = 0; rawIndex < len; rawIndex += 1) {
        const [expQ, obsQ] = entry.points[rawIndex];
        const sx = xOf(expQ);
        const sy = yOf(yValueOf(expQ, obsQ));
        projected[rawIndex] = { expQ, obsQ, sx, sy, rawIndex };

        const rawBucket = Math.floor((sx - frame.left) * invBucketW);
        const bucketIdx =
          rawBucket < 0 ? 0 : rawBucket >= POINT_INDEX_BUCKETS ? POINT_INDEX_BUCKETS - 1 : rawBucket;
        buckets[bucketIdx].push({
          stratumIndex: entry.index,
          label: entry.label,
          color: entry.color,
          expQ,
          obsQ,
          sx,
          sy,
          capStatus: pointCapStatus(entry, rawIndex, obsQ),
          order,
        });
        order += 1;
      }

      const linePoints = simplifyScreenPolyline(projected);
      const dotPoints = thinScreenDots(projected, 4.0, entry.effectiveMaxExpQ);
      const last = projected[projected.length - 1];
      const capPoint = entry.truncated && last ? last : null;
      rendered[s] = {
        ...entry,
        linePoints,
        polyline: linePoints.map((pt) => `${pt.sx.toFixed(1)},${pt.sy.toFixed(1)}`).join(" "),
        dots: dotPoints,
        capPoint,
      };
    }

    return {
      renderedSeries: rendered,
      pointIndex: {
        left: frame.left,
        invBucketW,
        buckets,
        size: order,
      },
    };
  }, [visibleSeries, xOf, yOf, yValueOf, frame.left, frame.plotW, pointCapStatus]);

  const keyboardTracks = useMemo<Array<{ stratumIndex: number; points: HoverPoint[] }>>(
    () =>
      renderedSeries.map((entry) => ({
        stratumIndex: entry.index,
        points: entry.dots.map((pt) => ({
          stratumIndex: entry.index,
          label: entry.label,
          color: entry.color,
          expQ: pt.expQ,
          obsQ: pt.obsQ,
          sx: pt.sx,
          sy: pt.sy,
          capStatus: pointCapStatus(entry, pt.rawIndex, pt.obsQ),
        })),
      })),
    [renderedSeries, pointCapStatus],
  );

  const refreshSvgRect = useCallback((): CachedSvgRect | null => {
    const svg = svgRef.current;
    if (!svg) {
      svgRectRef.current = null;
      return null;
    }
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      svgRectRef.current = null;
      return null;
    }
    const cached: CachedSvgRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    svgRectRef.current = cached;
    return cached;
  }, []);

  const cancelPendingPointerMove = useCallback(() => {
    pendingPointerRef.current = null;
    if (pointerRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(pointerRafRef.current);
    }
    pointerRafRef.current = null;
  }, []);

  const findNearestPoint = useCallback(
    (clientX: number, clientY: number, radiusPx: number): HoverPoint | null => {
      if (pointIndex.size === 0) return null;
      const rect = svgRectRef.current ?? refreshSvgRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return null;
      const mx = ((clientX - rect.left) / rect.width) * frame.width;
      const my = ((clientY - rect.top) / rect.height) * frame.height;
      if (
        mx < frame.left - 10 ||
        mx > frame.right + 10 ||
        my < frame.top - 10 ||
        my > frame.bottom + 10
      ) {
        return null;
      }
      return queryPointSpatialIndex(pointIndex, mx, my, radiusPx);
    },
    [pointIndex, refreshSvgRect, frame.width, frame.height, frame.left, frame.right, frame.top, frame.bottom],
  );

  useEffect(() => cancelPendingPointerMove, [cancelPendingPointerMove, findNearestPoint, hoverContextKey]);

  useEffect(() => {
    if (!hover) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cancelPendingPointerMove();
        setHover(null, "pointer");
      }
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [hover, cancelPendingPointerMove, setHover]);

  const onPointerEnter = useCallback(() => {
    refreshSvgRect();
  }, [refreshSvgRect]);

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (event.pointerType === "touch") return;
      pendingPointerRef.current = { clientX: event.clientX, clientY: event.clientY };
      if (pointerRafRef.current !== null) return;
      if (typeof requestAnimationFrame !== "function") {
        const pending = pendingPointerRef.current;
        pendingPointerRef.current = null;
        if (pending) {
          setHover(findNearestPoint(pending.clientX, pending.clientY, 18), "pointer");
        }
        return;
      }
      pointerRafRef.current = requestAnimationFrame(() => {
        pointerRafRef.current = null;
        const pending = pendingPointerRef.current;
        pendingPointerRef.current = null;
        if (!pending) return;
        setHover(findNearestPoint(pending.clientX, pending.clientY, 18), "pointer");
      });
    },
    [findNearestPoint, setHover],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      cancelPendingPointerMove();
      const radius = event.pointerType === "touch" ? 26 : 18;
      setHover(findNearestPoint(event.clientX, event.clientY, radius), "tap");
    },
    [cancelPendingPointerMove, findNearestPoint, setHover],
  );

  const onPointerLeave = useCallback(() => {
    cancelPendingPointerMove();
    setHover(null, "pointer");
  }, [cancelPendingPointerMove, setHover]);

  const onStageBlur = useCallback(() => {
    cancelPendingPointerMove();
    setHover(null, "keyboard");
  }, [cancelPendingPointerMove, setHover]);

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (keyboardTracks.length === 0) return;
      if (event.key === "Escape") {
        cancelPendingPointerMove();
        setHover(null, "keyboard");
        return;
      }
      if (
        event.key !== "ArrowRight" &&
        event.key !== "ArrowLeft" &&
        event.key !== "ArrowUp" &&
        event.key !== "ArrowDown" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }
      event.preventDefault();
      cancelPendingPointerMove();
      setHoverState((state) => {
        const current = activeHover(state, summary, hoverContextKey)?.point ?? null;
        const currentTrackIdx = current
          ? keyboardTracks.findIndex((t) => t.stratumIndex === current.stratumIndex)
          : -1;
        const commitPoint = (point: HoverPoint) =>
          nextHoverState(state, summary, hoverContextKey, point, "keyboard");

        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          if (keyboardTracks.length === 1) {
            const pts = keyboardTracks[0].points;
            if (pts.length === 0) return state;
            return commitPoint(current ?? pts[pts.length - 1]);
          }
          const nextTrackIdx =
            currentTrackIdx < 0
              ? event.key === "ArrowUp"
                ? keyboardTracks.length - 1
                : 0
              : (currentTrackIdx + (event.key === "ArrowUp" ? -1 : 1) + keyboardTracks.length) %
                keyboardTracks.length;
          const nextPts = keyboardTracks[nextTrackIdx].points;
          if (nextPts.length === 0) return state;
          if (!current) {
            return commitPoint(nextPts[nextPts.length - 1]);
          }
          // Snap to nearest expQ on the newly selected stratum.
          return commitPoint(nextPts[nearestIndexByExpQ(nextPts, current.expQ)]);
        }

        const track =
          currentTrackIdx >= 0
            ? keyboardTracks[currentTrackIdx]
            : keyboardTracks[keyboardTracks.length - 1];
        const pts = track.points;
        if (pts.length === 0) return state;

        if (event.key === "Home") {
          return commitPoint(pts[0]);
        }
        if (event.key === "End") {
          return commitPoint(pts[pts.length - 1]);
        }

        if (!current) {
          return commitPoint(pts[pts.length - 1]);
        }

        let idx = pts.findIndex(
          (pt) => pt.expQ === current.expQ && pt.obsQ === current.obsQ,
        );
        if (idx < 0) {
          // Smooth transition from pointer hover on an unthinned point to nearest keyboard step.
          idx = nearestIndexByExpQ(pts, current.expQ);
        }
        const nextIdx =
          event.key === "ArrowRight"
            ? Math.min(pts.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        return commitPoint(pts[nextIdx]);
      });
    },
    [keyboardTracks, summary, hoverContextKey, cancelPendingPointerMove, setHover],
  );

  const lambdaBadges = useMemo(() => {
    if (!summary) return [];
    const rawMap =
      summary.gcLambda && Object.keys(summary.gcLambda).length > 0
        ? summary.gcLambda
        : summary.lambda !== null
          ? { "0.5": summary.lambda }
          : {};
    const ordered: { quantile: string; value: number }[] = [];
    for (const key of LAMBDA_ORDER) {
      if (typeof rawMap[key] === "number" && Number.isFinite(rawMap[key])) {
        ordered.push({ quantile: key, value: rawMap[key] });
      }
    }
    const extras = Object.entries(rawMap)
      .filter(
        ([key, value]) =>
          !LAMBDA_ORDER.includes(key as (typeof LAMBDA_ORDER)[number]) &&
          typeof value === "number" &&
          Number.isFinite(value),
      )
      .sort(([a], [b]) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
        return a.localeCompare(b, "en", { numeric: true });
      });
    for (const [quantile, value] of extras) {
      ordered.push({ quantile, value });
    }
    return ordered;
  }, [summary]);

  const ciCountCaveat = useMemo(() => {
    if (!isStratified || rawCi.length < 2) return null;
    const counts = seriesList.map((s) => s.count).filter((c): c is number => c !== null && c > 0);
    const ciMaxX = rawCi[rawCi.length - 1].x;
    const refCount = ciMaxX <= 12 ? Math.round(0.5 * 10 ** ciMaxX) : null;
    const refText = refCount !== null && refCount > 0 ? ` (N ≈ ${formatCompactCount(refCount)})` : "";
    if (counts.length >= 2) {
      const minC = Math.min(...counts);
      const maxC = Math.max(...counts);
      if (maxC / minC > 1.25) {
        return `The shared 95% null band reflects a single reference count${refText} across strata of unequal size (${formatCompactCount(minC)}-${formatCompactCount(maxC)} variants).`;
      }
    }
    if (activeStratum !== "all") {
      const active = visibleSeries[0];
      if (active?.effectiveMaxExpQ != null && Math.abs(active.effectiveMaxExpQ - ciMaxX) > 0.25) {
        return `The shared 95% null band reflects a cohort reference count${refText} rather than this isolated stratum alone.`;
      }
    }
    return null;
  }, [isStratified, rawCi, seriesList, activeStratum, visibleSeries]);

  const exportProvenance = useMemo(
    () =>
      [
        `Dataset: ${dataset.name}`,
        releaseId ? `Release ${releaseId}` : null,
        resolvedGenomeBuild ? `Genome build ${resolvedGenomeBuild}` : null,
        trait !== traitLabel ? `Trait ${trait}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    [dataset.name, releaseId, resolvedGenomeBuild, trait, traitLabel],
  );

  const summaryCount = summary?.count ?? null;
  const exportStem = `${safeFilenameSegment(trait, "trait", 64)}-${safeFilenameSegment(ancestry, "stratum", 40)}-qq`;

  const serializeSvgElement = useCallback(
    (svg: SVGSVGElement | null) => {
      if (!svg) throw new Error("QQ chart is not ready to export");
      const doc = svg.ownerDocument;
      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.querySelectorAll("[data-export-exclude]").forEach((node) => node.remove());
      clone.querySelectorAll("[data-testid^='public-qq-stratum-']").forEach((node) => {
        node.removeAttribute("opacity");
      });

      const wrapText = (text: string, maxChars: number): string[] => {
        const limit = Math.max(12, Math.floor(maxChars));
        if (text.length <= limit) return [text];
        const pushWords = (segment: string, out: string[]) => {
          const words = segment.trim().split(/\s+/u).filter(Boolean);
          let current = "";
          for (const word of words) {
            if (word.length > limit) {
              if (current) {
                out.push(current);
                current = "";
              }
              for (let offset = 0; offset < word.length; offset += limit) {
                const slice = word.slice(offset, offset + limit);
                if (slice.length === limit && offset + limit < word.length) out.push(slice);
                else current = slice;
              }
              continue;
            }
            if (!current) current = word;
            else if (current.length + 1 + word.length <= limit) current = `${current} ${word}`;
            else {
              out.push(current);
              current = word;
            }
          }
          if (current) out.push(current);
        };
        const out: string[] = [];
        if (text.includes(" · ")) {
          let current = "";
          for (const part of text.split(" · ")) {
            const candidate = current ? `${current} · ${part}` : part;
            if (candidate.length <= limit) {
              current = candidate;
            } else {
              if (current) {
                out.push(current);
                current = "";
              }
              if (part.length <= limit) current = part;
              else pushWords(part, out);
            }
          }
          if (current) out.push(current);
          return out.length > 0 ? out : [text];
        }
        pushWords(text, out);
        return out.length > 0 ? out : [text];
      };

      const appendWrappedText = (
        parent: SVGElement,
        lines: readonly string[],
        attrs: Record<string, string | number>,
        lineHeight: number,
        x: number,
      ) => {
        if (lines.length === 1) {
          parent.appendChild(svgEl(doc, "text", attrs, lines[0]));
          return;
        }
        const textEl = svgEl(doc, "text", attrs);
        lines.forEach((line, idx) => {
          textEl.appendChild(svgEl(doc, "tspan", { x, dy: idx === 0 ? 0 : lineHeight }, line));
        });
        parent.appendChild(textEl);
      };

      // Figure header layout: separate rows for title, subtitle, and λGC so they never collide.
      const titleLines = wrapText(`QQ plot — ${traitLabel}`, Math.max(20, Math.floor(frame.plotW / 8.2)));
      const subParts = [
        ancestryLabel,
        summaryCount != null ? `${summaryCount.toLocaleString("en-US")} variants tested` : null,
        viewMode === "deviation" ? "Deviation (Obs − Exp)" : null,
        activeStratum !== "all" && visibleSeries[0] ? `Filtered: ${visibleSeries[0].label}` : null,
      ].filter(Boolean);
      const subtitleLines =
        subParts.length > 0 ? wrapText(subParts.join(" · "), Math.max(24, Math.floor(frame.plotW / 6.2))) : [];

      const lambdaRows: Array<{ prefix: boolean; badges: Array<{ quantile: string; value: number }> }> = [];
      if (lambdaBadges.length > 0) {
        const prefixW = isStratified ? 54 : 0;
        let rowBadges: Array<{ quantile: string; value: number }> = [];
        let rowW = prefixW;
        let firstRow = true;
        for (const badge of lambdaBadges) {
          const badgeW = (1 + badge.quantile.length + 1 + badge.value.toFixed(3).length) * 6.5 + 14;
          if (rowBadges.length > 0 && rowW + badgeW > frame.plotW) {
            lambdaRows.push({ prefix: firstRow && isStratified, badges: rowBadges });
            firstRow = false;
            rowBadges = [badge];
            rowW = badgeW;
          } else {
            rowBadges.push(badge);
            rowW += badgeW;
          }
        }
        if (rowBadges.length > 0) {
          lambdaRows.push({ prefix: firstRow && isStratified, badges: rowBadges });
        }
      }

      const titleStartY = 20;
      const titleLineH = 18;
      let headerCursorY = titleStartY + (titleLines.length - 1) * titleLineH;
      const subtitleLineH = 15;
      const subtitleStartY = headerCursorY + 17;
      if (subtitleLines.length > 0) {
        headerCursorY = subtitleStartY + (subtitleLines.length - 1) * subtitleLineH;
      }
      const lambdaLineH = 15;
      const lambdaStartY = headerCursorY + 16;
      if (lambdaRows.length > 0) {
        headerCursorY = lambdaStartY + (lambdaRows.length - 1) * lambdaLineH;
      }
      const headerH = headerCursorY + 12;

      // Footer layout: series rows, wrapped reference key items, wrapped caveat, wrapped provenance.
      const legendTop = headerH + frame.height + 4;
      const seriesPerRow = frame.width >= 600 ? 2 : 1;
      const seriesRows = Math.ceil(visibleSeries.length / seriesPerRow);

      type RefKeyItem =
        | { kind: "null"; label: string; width: number }
        | { kind: "ci"; label: string; width: number }
        | { kind: "threshold"; width: number }
        | { kind: "cap"; label: string; width: number };
      const nullLabel = viewMode === "deviation" ? "Null (Obs = Exp)" : "Expected = observed (null)";
      const refItems: RefKeyItem[] = [
        { kind: "null", label: nullLabel, width: 19 + Math.ceil(nullLabel.length * 5.8) + 14 },
      ];
      if (ciPaths) {
        const ciLabel = isStratified ? "Shared 95% null band" : "95% null expectation band";
        refItems.push({ kind: "ci", label: ciLabel, width: 17 + Math.ceil(ciLabel.length * 5.8) + 14 });
      }
      if (thresholdGeom) {
        refItems.push({ kind: "threshold", width: 19 + 40 + 14 });
      }
      if (anyVisibleTruncated) {
        const capKeyLabel =
          inferredCapY !== null ? `Truncated / cap (${formatQ(inferredCapY)})` : "Truncated before cap";
        refItems.push({ kind: "cap", label: capKeyLabel, width: 14 + Math.ceil(capKeyLabel.length * 5.8) + 14 });
      }

      const placedRefItems: Array<{ item: RefKeyItem; x: number; y: number }> = [];
      let refCursorX = frame.left;
      let refCursorY = legendTop + 16 + seriesRows * 18 + 4;
      for (const item of refItems) {
        if (refCursorX > frame.left && refCursorX + item.width > frame.right) {
          refCursorX = frame.left;
          refCursorY += 16;
        }
        placedRefItems.push({ item, x: refCursorX, y: refCursorY });
        refCursorX += item.width;
      }

      let footerCursorY = refCursorY;
      const caveatLines = ciCountCaveat
        ? wrapText(ciCountCaveat, Math.max(24, Math.floor(frame.plotW / 5.6)))
        : [];
      const caveatStartY = footerCursorY + 15;
      if (caveatLines.length > 0) {
        footerCursorY = caveatStartY + (caveatLines.length - 1) * 13;
      }

      const provenanceLines = exportProvenance
        ? wrapText(exportProvenance, Math.max(20, Math.floor(frame.plotW / 5.9)))
        : [];
      const provenanceStartY = footerCursorY + 16;
      if (provenanceLines.length > 0) {
        footerCursorY = provenanceStartY + (provenanceLines.length - 1) * 13;
      }

      const exportW = frame.width;
      const exportH = Math.ceil(footerCursorY + 12);

      const wrapper = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
      wrapper.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns", SVG_NS);
      wrapper.setAttribute("width", String(exportW));
      wrapper.setAttribute("height", String(exportH));
      wrapper.setAttribute("viewBox", `0 0 ${exportW} ${exportH}`);

      // Preserve title/desc metadata on the root export SVG
      const titleEl = clone.querySelector("title");
      const descEl = clone.querySelector("desc");
      if (titleEl) wrapper.appendChild(titleEl);
      if (descEl) wrapper.appendChild(descEl);

      wrapper.appendChild(
        svgEl(doc, "rect", { x: 0, y: 0, width: exportW, height: exportH, fill: "#ffffff" }),
      );

      // Figure header
      const headerGroup = svgEl(doc, "g", { "data-export-header": "true" });
      appendWrappedText(
        headerGroup,
        titleLines,
        { x: frame.left, y: titleStartY, "font-size": 14, "font-weight": 700, "font-family": FONT, fill: "#1f2937" },
        titleLineH,
        frame.left,
      );
      if (subtitleLines.length > 0) {
        appendWrappedText(
          headerGroup,
          subtitleLines,
          { x: frame.left, y: subtitleStartY, "font-size": 11, "font-family": FONT, fill: "#4b5563" },
          subtitleLineH,
          frame.left,
        );
      }
      lambdaRows.forEach((row, rowIdx) => {
        const lambdaText = svgEl(doc, "text", {
          "data-export-lambda": "true",
          x: frame.left,
          y: lambdaStartY + rowIdx * lambdaLineH,
          "font-size": 10.5,
          "font-weight": 600,
          "font-family": MONO_FONT,
          fill: "#3f2c75",
        });
        if (row.prefix) {
          lambdaText.appendChild(doc.createTextNode("Overall "));
        }
        row.badges.forEach(({ quantile, value }, idx) => {
          if (idx > 0) lambdaText.appendChild(doc.createTextNode("  "));
          lambdaText.appendChild(doc.createTextNode("λ"));
          lambdaText.appendChild(svgEl(doc, "tspan", { dy: 2.5, "font-size": 8 }, quantile));
          lambdaText.appendChild(svgEl(doc, "tspan", { dy: -2.5 }, `=${value.toFixed(3)}`));
        });
        headerGroup.appendChild(lambdaText);
      });
      headerGroup.appendChild(
        svgEl(doc, "line", {
          x1: frame.left,
          x2: frame.right,
          y1: headerH - 4,
          y2: headerH - 4,
          stroke: "#e2e4e8",
          "stroke-width": 1,
        }),
      );
      wrapper.appendChild(headerGroup);

      // Chart body
      const chartGroup = svgEl(doc, "g", { transform: `translate(0, ${headerH})` });
      while (clone.firstChild) {
        chartGroup.appendChild(clone.firstChild);
      }
      wrapper.appendChild(chartGroup);

      // Self-describing bottom legend
      const legendGroup = svgEl(doc, "g", { "data-export-legend": "true" });
      legendGroup.appendChild(
        svgEl(doc, "line", {
          x1: frame.left,
          x2: frame.right,
          y1: legendTop,
          y2: legendTop,
          stroke: "#eceef2",
          "stroke-width": 1,
        }),
      );

      const colW = Math.floor(frame.plotW / seriesPerRow);
      visibleSeries.forEach((entry, idx) => {
        const row = Math.floor(idx / seriesPerRow);
        const col = idx % seriesPerRow;
        const gx = frame.left + col * colW;
        const gy = legendTop + 16 + row * 18;
        legendGroup.appendChild(svgEl(doc, "circle", { cx: gx + 4, cy: gy - 3.5, r: 3.5, fill: entry.color }));
        const labelText =
          entry.count !== null ? `${entry.label} (${formatCompactCount(entry.count)})` : entry.label;
        legendGroup.appendChild(
          svgEl(
            doc,
            "text",
            { x: gx + 14, y: gy, "font-size": 10.5, "font-family": FONT, fill: "#374151" },
            labelText,
          ),
        );
      });

      // Reference key rows (wrapped inside frame.plotW)
      for (const { item, x: refX, y: refY } of placedRefItems) {
        if (item.kind === "null") {
          legendGroup.appendChild(
            svgEl(doc, "line", {
              x1: refX,
              x2: refX + 14,
              y1: refY - 3.5,
              y2: refY - 3.5,
              stroke: "#374151",
              "stroke-width": 1.35,
              "stroke-dasharray": "4 3",
            }),
          );
          legendGroup.appendChild(
            svgEl(doc, "text", { x: refX + 19, y: refY, "font-size": 10, "font-family": FONT, fill: "#4b5563" }, item.label),
          );
        } else if (item.kind === "ci") {
          legendGroup.appendChild(
            svgEl(doc, "rect", {
              x: refX,
              y: refY - 8,
              width: 12,
              height: 8,
              rx: 1.5,
              fill: "rgba(88, 65, 153, 0.16)",
              stroke: "rgba(88, 65, 153, 0.42)",
              "stroke-width": 0.75,
            }),
          );
          legendGroup.appendChild(
            svgEl(doc, "text", { x: refX + 17, y: refY, "font-size": 10, "font-family": FONT, fill: "#4b5563" }, item.label),
          );
        } else if (item.kind === "threshold") {
          legendGroup.appendChild(
            svgEl(doc, "line", {
              x1: refX,
              x2: refX + 14,
              y1: refY - 3.5,
              y2: refY - 3.5,
              stroke: "#c46167",
              "stroke-width": 1.25,
              "stroke-dasharray": "5 4",
            }),
          );
          const sigText = svgEl(doc, "text", {
            x: refX + 19,
            y: refY,
            "font-size": 10,
            "font-family": FONT,
            fill: "#a8434a",
          });
          sigText.appendChild(doc.createTextNode("5×10"));
          sigText.appendChild(svgEl(doc, "tspan", { dy: -3, "font-size": 7.5 }, "−8"));
          legendGroup.appendChild(sigText);
        } else if (item.kind === "cap") {
          legendGroup.appendChild(
            svgEl(doc, "polygon", {
              points: `${refX + 5},${refY - 8} ${refX + 1},${refY - 1} ${refX + 9},${refY - 1}`,
              fill: "#4b5563",
            }),
          );
          legendGroup.appendChild(
            svgEl(doc, "text", { x: refX + 14, y: refY, "font-size": 10, "font-family": FONT, fill: "#4b5563" }, item.label),
          );
        }
      }

      if (caveatLines.length > 0) {
        appendWrappedText(
          legendGroup,
          caveatLines,
          { x: frame.left, y: caveatStartY, "font-size": 9.5, "font-family": FONT, fill: "#6b7280" },
          13,
          frame.left,
        );
      }

      if (provenanceLines.length > 0) {
        appendWrappedText(
          legendGroup,
          provenanceLines,
          {
            "data-export-provenance": "true",
            x: frame.left,
            y: provenanceStartY,
            "font-size": 9.5,
            "font-family": MONO_FONT,
            fill: "#4b5563",
          },
          13,
          frame.left,
        );
      }

      wrapper.appendChild(legendGroup);
      return { svgText: new XMLSerializer().serializeToString(wrapper), width: exportW, height: exportH };
    },
    [
      frame.width,
      frame.height,
      frame.left,
      frame.right,
      frame.plotW,
      visibleSeries,
      traitLabel,
      ancestryLabel,
      summaryCount,
      viewMode,
      activeStratum,
      lambdaBadges,
      isStratified,
      ciPaths,
      thresholdGeom,
      anyVisibleTruncated,
      inferredCapY,
      ciCountCaveat,
      exportProvenance,
    ],
  );

  const exportSvg = useCallback(() => {
    const filename = `${exportStem}.svg`;
    const { svgText } = serializeSvgElement(svgRef.current);
    // saveFile handles blob download and fires the single export announcement.
    saveFile({ filename, mime: "image/svg+xml", text: svgText });
  }, [exportStem, serializeSvgElement]);

  const exportPng = useCallback(async () => {
    const filename = `${exportStem}-2x.png`;
    await waitForFontsWithTimeout(FONT_READY_TIMEOUT_MS);
    const { svgText, width, height } = serializeSvgElement(svgRef.current);
    const pixelWidth = Math.round(width * 2);
    const pixelHeight = Math.round(height * 2);
    const pixelCount = pixelWidth * pixelHeight;
    if (
      !Number.isSafeInteger(pixelWidth) ||
      pixelWidth <= 0 ||
      !Number.isSafeInteger(pixelHeight) ||
      pixelHeight <= 0 ||
      !Number.isSafeInteger(pixelCount) ||
      pixelCount > MAX_CANVAS_EXPORT_PIXELS
    ) {
      throw new RangeError(
        `PNG export exceeds the ${MAX_CANVAS_EXPORT_PIXELS.toLocaleString("en-US")} pixel budget`,
      );
    }
    const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    let img: HTMLImageElement;
    try {
      img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("Unable to rasterize QQ chart"));
        image.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }

    const canvas = document.createElement("canvas");
    try {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Canvas export is unavailable");
      }
      ctx.scale(2, 2);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const png = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((encoded) => {
          if (encoded) resolve(encoded);
          else reject(new Error("Unable to encode PNG"));
        }, "image/png");
      });
      downloadBlob(png, filename, 1_000);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, [exportStem, serializeSvgElement]);

  const exportDelimited = useCallback(
    (format: "csv" | "tsv") => {
      const delimiter = format === "csv" ? "," : "\t";
      const filename = `${exportStem}-points.${format}`;
      const mime = format === "csv" ? "text/csv" : "text/tab-separated-values";
      assertDelimitedColumns(DELIMITED_COLUMNS);
      const chunks: Uint8Array[] = [encodeDelimitedRecord(DELIMITED_COLUMNS, null, delimiter)];
      for (const entry of visibleSeries) {
        for (let i = 0; i < entry.points.length; i += 1) {
          const [expQ, obsQ] = entry.points[i];
          const ciAt = interpolateCiAt(rawCi, expQ);
          const row: Record<(typeof DELIMITED_COLUMNS)[number], DelimitedCell> = {
            trait,
            ancestry,
            stratum: entry.label,
            maf_min: entry.mafRange ? entry.mafRange[0] : null,
            maf_max: entry.mafRange ? entry.mafRange[1] : null,
            stratum_count: entry.count,
            expected_neglog10p: expQ,
            observed_neglog10p: obsQ,
            deviation: Number((obsQ - expQ).toFixed(6)),
            approx_p: approxPFromQ(obsQ, true),
            ci_y_min: ciAt ? Number(ciAt.yMin.toFixed(6)) : null,
            ci_y_max: ciAt ? Number(ciAt.yMax.toFixed(6)) : null,
            max_exp_qval: entry.effectiveMaxExpQ,
            truncated: entry.truncated,
            cap_status: pointCapStatus(entry, i, obsQ) ?? "",
          };
          chunks.push(encodeDelimitedRecord(DELIMITED_COLUMNS, row, delimiter));
        }
      }
      const blob = new Blob(chunks as BlobPart[], { type: `${mime};charset=utf-8` });
      downloadBlob(blob, filename, 2_000);
    },
    [exportStem, visibleSeries, rawCi, trait, ancestry, pointCapStatus],
  );

  const exportCsv = useCallback(() => exportDelimited("csv"), [exportDelimited]);
  const exportTsv = useCallback(() => exportDelimited("tsv"), [exportDelimited]);

  const exportJson = useCallback(() => {
    const filename = `${exportStem}-summary.json`;
    const payload = {
      schema_version: "public-qq-summary-export-v1",
      dataset_id: dataset.id,
      dataset_name: dataset.name,
      ...(releaseId ? { release_id: releaseId } : {}),
      ...(resolvedGenomeBuild ? { genome_build: resolvedGenomeBuild } : {}),
      trait,
      trait_label: traitLabel,
      ancestry,
      ancestry_label: ancestryLabel,
      view_mode: viewMode,
      active_stratum: activeStratum === "all" ? "all" : visibleSeries[0]?.label ?? "all",
      total_variants: summaryCount,
      gc_lambda: Object.fromEntries(lambdaBadges.map(({ quantile, value }) => [quantile, value])),
      inferred_upstream_cap_neglog10p: inferredCapY,
      strata: visibleSeries.map((entry) => ({
        label: entry.label,
        maf_range: entry.mafRange,
        count: entry.count,
        max_exp_qval: entry.maxExpQval,
        effective_max_exp_qval: entry.effectiveMaxExpQ,
        truncated: entry.truncated,
        cap_status: entry.capStatus,
        points: entry.points,
      })),
      ci: clippedCi.map((pt) => ({ x: pt.x, y_min: pt.yMin, y_max: pt.yMax })),
    };
    // saveFile handles blob download and fires the single export announcement.
    saveFile({
      filename,
      mime: "application/json",
      text: JSON.stringify(payload),
    });
  }, [
    exportStem,
    dataset.id,
    dataset.name,
    releaseId,
    resolvedGenomeBuild,
    trait,
    traitLabel,
    ancestry,
    ancestryLabel,
    viewMode,
    activeStratum,
    visibleSeries,
    summaryCount,
    lambdaBadges,
    inferredCapY,
    clippedCi,
  ]);

  // Read only inside the `hasChart` branch below, so it needs no empty form.
  const exportItems = useMemo<ExportItem[]>(
    () => [
      { label: "Plot · SVG", onSelect: exportSvg },
      { label: "Plot · PNG (2×)", onSelect: exportPng },
      { label: "Points · CSV", onSelect: exportCsv },
      { label: "Points · TSV", onSelect: exportTsv },
      { label: "Summary · JSON", onSelect: exportJson },
    ],
    [exportSvg, exportPng, exportCsv, exportTsv, exportJson],
  );

  const maxObsQ = useMemo(() => {
    let top = 0;
    for (const entry of visibleSeries) {
      if (entry.maxObsQ > top) top = entry.maxObsQ;
    }
    return top;
  }, [visibleSeries]);

  const hoverCi = useMemo(
    () => (hover ? interpolateCiAt(rawCi, hover.expQ) : null),
    [hover, rawCi],
  );

  // Position and clamp tooltip purely from cached stage/frame dimensions (zero forced layout reads).
  const tooltipCardWidth = Math.min(240, Math.max(180, stageWidth - 16));
  const tooltipPosition = useMemo(() => {
    if (!hover) return null;
    const widthPx = measuredWidth > 0 ? measuredWidth : frame.width;
    const scaleX = widthPx / frame.width;
    const heightPx = frame.height;
    const px = hover.sx * scaleX;
    const py = hover.sy;
    const preferRight = px + 14 + tooltipCardWidth <= widthPx - 8;
    const left = Math.max(
      8,
      Math.min(widthPx - tooltipCardWidth - 8, preferRight ? px + 14 : px - tooltipCardWidth - 14),
    );
    const estimatedHeight = Math.min(
      Math.max(80, heightPx - 16),
      126 + (hoverCi ? 18 : 0) + (hover.capStatus !== null ? 44 : 0),
    );
    const preferredTop = py > frame.bottom - estimatedHeight ? py - estimatedHeight - 12 : py - 12;
    const top = Math.max(8, Math.min(Math.max(8, heightPx - estimatedHeight - 8), preferredTop));
    return { left: Math.round(left), top: Math.round(top) };
  }, [hover, hoverCi, measuredWidth, frame.width, frame.height, frame.bottom, tooltipCardWidth]);

  const liveAnnouncement = useMemo(() => {
    if (!hover || hoverSource === "pointer") return "";
    const capText =
      hover.capStatus === "at_cap"
        ? ", at upstream display cap"
        : hover.capStatus === "before_cap"
          ? ", truncated before upstream display cap"
          : "";
    return `${hover.label}: expected −log10(p) ${hover.expQ.toFixed(2)}, observed ${hover.obsQ.toFixed(2)}, deviation ${formatDeviation(hover.obsQ, hover.expQ)}, approximate p ${approxPFromQ(hover.obsQ)}${capText}.`;
  }, [hover, hoverSource]);

  const hasMixedCapStatuses =
    anyVisibleTruncated && visibleSeries.some((s) => s.capStatus === "before_cap");

  const fallbackMessage = useMemo(() => {
    if (resolvedStatus === "unavailable") {
      return "QQ summary data is temporarily unavailable from this public source (the upstream request timed out or failed). Reload the page to try again.";
    }
    if (resolvedStatus === "invalid") {
      return "QQ summary data returned by this public source was malformed or unsupported and could not be plotted.";
    }
    if (lambdaBadges.length > 0 || (summary && summary.count !== null)) {
      return "This public source supplied genomic-control summary metrics above, but did not return binned QQ coordinates for plotting.";
    }
    return "QQ summary data was not supplied by this public source for this phenotype and analysis group.";
  }, [resolvedStatus, lambdaBadges.length, summary]);

  const showMafFilterBar = isStratified && seriesList.length > 1;
  const svgTitleText = `QQ plot for ${traitLabel} (${ancestryLabel})`;
  const svgDescText = `QQ plot for ${traitLabel} in ${ancestryLabel}${summary?.lambda != null ? `, genomic control lambda ${summary.lambda.toFixed(3)}` : ""}, showing ${visibleSeries.length} ${isStratified ? `MAF ${visibleSeries.length === 1 ? "stratum" : "strata"}` : "overall quantile curve"} up to observed −log10(p) ${maxObsQ.toFixed(1)}.`;

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-t-[5px] border-b border-[#e2e4e8] px-4 py-3.5">
        <div className="min-w-0">
          <h2 id={headingId} className="text-base font-bold leading-[1.3]">QQ plot</h2>
          <p className="mt-[3px] text-xs text-muted-foreground">
            {ancestryLabel}
            {summary?.count != null ? ` · ${summary.count.toLocaleString("en-US")} variants tested` : ""}
            {isStratified ? ` · ${seriesList.length} MAF ${seriesList.length === 1 ? "stratum" : "strata"}` : ""}
          </p>
        </div>

        {lambdaBadges.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {isStratified ? (
              <span
                className={cn(
                  "text-[11px] font-medium",
                  activeStratum !== "all" ? "text-[#3f2c75]" : "text-muted-foreground",
                )}
              >
                {activeStratum !== "all" ? "Overall cohort" : "Overall"}
              </span>
            ) : null}
            <dl className="m-0 flex flex-wrap items-center gap-1.5 text-xs sm:inline-flex sm:flex-nowrap sm:gap-0 sm:divide-x sm:divide-[#e2e4e8] sm:rounded-[6px] sm:border sm:border-[#e2e4e8] sm:bg-[#f8fafc]">
              {lambdaBadges.map(({ quantile, value }, idx) => (
                <div
                  key={quantile}
                  className={cn(
                    "inline-flex items-baseline gap-1 rounded-[5px] border px-2 py-1 font-mono tabular-nums sm:rounded-none sm:border-0",
                    idx === 0 && "sm:rounded-l-[5px]",
                    idx === lambdaBadges.length - 1 && "sm:rounded-r-[5px]",
                    quantile === "0.5"
                      ? "border-[#584199]/30 bg-[#584199]/[.08] text-[#3f2c75]"
                      : "border-[#e2e4e8] bg-[#f8fafc] text-[#4b5563] sm:bg-transparent",
                  )}
                >
                  <dt className="text-[11px] font-medium">λ<sub>{quantile}</sub></dt>
                  <dd className={cn("m-0", quantile === "0.5" ? "font-semibold" : "font-medium")}>
                    {value.toFixed(3)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
      </div>

      {hasChart ? (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[#eceef2] bg-[#f8fafc] px-4 py-2.5">
            {showMafFilterBar ? (
              <div
                role="group"
                aria-labelledby={strataLabelId}
                className="flex flex-wrap items-center gap-1.5"
              >
                <span id={strataLabelId} className="mr-0.5 text-xs font-medium text-muted-foreground">
                  MAF strata
                </span>
                <button
                  type="button"
                  aria-pressed={activeStratum === "all"}
                  onClick={() => {
                    cancelPendingPointerMove();
                    setStratumSelection({ summary, value: "all" });
                    setHover(null);
                  }}
                  className={cn(
                    "inline-flex min-h-11 items-center rounded-[6px] border px-2.5 text-xs font-semibold sm:min-h-[34px]",
                    activeStratum === "all"
                      ? "border-[#584199] bg-[#584199]/[.08] text-[#584199]"
                      : "border-[#e2e4e8] bg-white text-foreground hover:bg-muted",
                    focusRing,
                  )}
                >
                  All strata
                </button>
                {seriesList.map((entry) => {
                  const selected = activeStratum === entry.index;
                  const dimmed = activeStratum !== "all" && !selected;
                  return (
                    <button
                      key={`${entry.label}-${entry.index}`}
                      type="button"
                      aria-pressed={selected}
                      aria-label={
                        entry.count !== null
                          ? `${entry.label} (${formatCompactCount(entry.count)} variants)`
                          : entry.label
                      }
                      onClick={() => {
                        cancelPendingPointerMove();
                        setStratumSelection({ summary, value: selected ? "all" : entry.index });
                        setHover(null);
                      }}
                      className={cn(
                        "inline-flex min-h-11 items-center gap-1.5 rounded-[6px] border px-2 text-xs font-medium sm:min-h-[34px]",
                        selected
                          ? "border-[#584199] bg-[#584199]/[.08] font-semibold text-[#584199]"
                          : "border-[#e2e4e8] bg-white text-foreground hover:bg-muted",
                        focusRing,
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2.5 shrink-0 rounded-full transition-opacity",
                          dimmed && "opacity-45",
                        )}
                        style={{ backgroundColor: entry.color }}
                      />
                      <span className="whitespace-nowrap">{entry.compactLabel}</span>
                      {entry.count !== null ? (
                        <span
                          className={cn(
                            "font-mono text-[11px]",
                            selected ? "text-[#3f2c75]" : "text-muted-foreground",
                          )}
                        >
                          ({formatCompactCount(entry.count)})
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div
              role="group"
              aria-label="QQ plot view"
              className="inline-flex rounded-[6px] border border-[#e2e4e8] bg-white"
            >
              {(
                [
                  ["standard", "Standard"],
                  ["deviation", "Deviation (Obs − Exp)"],
                ] as const
              ).map(([mode, label], idx) => {
                const active = viewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      cancelPendingPointerMove();
                      setViewMode(mode);
                      setHover(null);
                    }}
                    className={cn(
                      "inline-flex min-h-11 items-center px-2.5 text-xs font-semibold sm:min-h-[34px]",
                      idx === 0 ? "rounded-l-[5px]" : "rounded-r-[5px] border-l border-[#e2e4e8]",
                      active
                        ? "bg-[#584199]/[.08] text-[#584199]"
                        : "bg-white text-foreground hover:bg-muted",
                      "focus-visible:relative focus-visible:z-10",
                      focusRing,
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <MemoExportMenu
              className="ml-auto"
              label="Export QQ"
              items={exportItems}
              note="Downloads the currently displayed QQ curves or underlying summary table."
            />
          </div>

          {/* Sleek inline reference legend (replaces duplicated floating SVG box on screen) */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 pt-2.5 text-xs text-[#4b5563]">
            {!showMafFilterBar && visibleSeries[0] ? (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-foreground">
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: visibleSeries[0].color }}
                />
                {visibleSeries[0].label}
                {visibleSeries[0].count !== null ? (
                  <span className="font-mono text-[11px] font-normal text-muted-foreground">
                    ({formatCompactCount(visibleSeries[0].count)})
                  </span>
                ) : null}
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className="w-4 border-t-[1.5px] border-dashed border-[#374151]" />
              {viewMode === "deviation" ? "Null (Obs = Exp)" : "Expected = observed (null)"}
            </span>
            {ciPaths ? (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-3.5 rounded-[2px] border border-[#584199]/40 bg-[#584199]/15"
                />
                {isStratified ? "Shared 95% null band" : "95% null expectation band"}
              </span>
            ) : null}
            {thresholdGeom ? (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span aria-hidden="true" className="w-4 border-t-[1.5px] border-dashed border-[#c46167]" />
                <span>5×10<sup className="text-[10px]">−8</sup></span>
              </span>
            ) : null}
            {anyVisibleTruncated ? (
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span aria-hidden="true" className="text-[10px] leading-none text-[#4b5563]">▲</span>
                {inferredCapY !== null
                  ? `Truncated / cap (${formatQ(inferredCapY)})`
                  : "Truncated before cap"}
              </span>
            ) : null}
          </div>

          <div className="@container px-2 pb-1 pt-1.5">
            <div
              ref={stageRef}
              role="region"
              aria-roledescription="interactive QQ plot"
              tabIndex={0}
              aria-label={`Interactive QQ plot for ${traitLabel} in ${ancestryLabel}. Use Left and Right arrow keys to inspect quantiles, Home and End to jump to extremes${visibleSeries.length > 1 ? ", Up and Down arrow keys to switch MAF strata" : ""}, and Escape to clear.`}
              onKeyDown={onKeyDown}
              onBlur={onStageBlur}
              className="relative h-[304px] rounded-[4px] bg-white focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#584199] @min-[480px]:h-[508px]"
              style={{ touchAction: "pan-y pinch-zoom" }}
            >
              <svg
                ref={svgRef}
                role="img"
                aria-labelledby={headingId}
                aria-describedby={descId}
                viewBox={`0 0 ${frame.width} ${frame.height}`}
                className="block h-full w-full select-none"
                onPointerEnter={onPointerEnter}
                onPointerMove={onPointerMove}
                onPointerDown={onPointerDown}
                onPointerLeave={onPointerLeave}
              >
                <StaticPlotFrame
                  titleText={svgTitleText}
                  descId={descId}
                  descText={svgDescText}
                  clipId={clipId}
                  frame={frame}
                  xTicks={xTicks}
                  yTicks={yTicks}
                  xOf={xOf}
                  yOf={yOf}
                  ciPaths={ciPaths}
                  thresholdGeom={thresholdGeom}
                  capGeom={capGeom}
                  inferredCapY={inferredCapY}
                  capPos={annotationLabels.capPos}
                />

                {/* Quantile curves and thinned crisp dots */}
                {renderedSeries.map((entry) => (
                  <StratumSeriesLayer
                    key={entry.index}
                    entry={entry}
                    dimmed={hover !== null && visibleSeries.length > 1 && hover.stratumIndex !== entry.index}
                  />
                ))}

                <StaticPlotForeground
                  frame={frame}
                  viewMode={viewMode}
                  identityLine={identityLine}
                  thresholdGeom={thresholdGeom}
                  thresholdPos={annotationLabels.thresholdPos}
                />

                {/* Hover highlight (excluded from exported SVG/PNG) */}
                {hover ? (
                  <g data-export-exclude="true" pointerEvents="none">
                    <line
                      x1={frame.left}
                      x2={frame.right}
                      y1={hover.sy}
                      y2={hover.sy}
                      stroke="#6b7280"
                      strokeOpacity={0.45}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    <line
                      x1={hover.sx}
                      x2={hover.sx}
                      y1={frame.top}
                      y2={frame.bottom}
                      stroke="#6b7280"
                      strokeOpacity={0.45}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    <circle
                      cx={hover.sx}
                      cy={hover.sy}
                      r={6}
                      fill="none"
                      stroke={hover.color}
                      strokeWidth={2}
                    />
                    <circle cx={hover.sx} cy={hover.sy} r={3} fill="#ffffff" stroke={hover.color} strokeWidth={1.5} />
                  </g>
                ) : null}
              </svg>

              {hover && tooltipPosition ? (
                <div
                  aria-hidden="true"
                  data-testid="public-qq-tooltip"
                  style={{
                    left: 0,
                    top: 0,
                    width: `${tooltipCardWidth}px`,
                    transform: `translate3d(${tooltipPosition.left}px, ${tooltipPosition.top}px, 0)`,
                    willChange: "transform",
                  }}
                  className="pointer-events-none absolute z-20 rounded-[6px] border border-[#cfd3da] bg-white/95 px-3 py-2.5 text-xs shadow-[0_8px_24px_rgba(20,16,40,.14)]"
                >
                  <p className="m-0 flex items-center gap-1.5 font-semibold text-foreground">
                    <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: hover.color }} />
                    {hover.label}
                  </p>
                  <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px]">
                    <dt className="text-muted-foreground">Expected</dt>
                    <dd className="m-0 text-right font-mono tabular-nums">{hover.expQ.toFixed(3)}</dd>
                    <dt className="text-muted-foreground">Observed</dt>
                    <dd className="m-0 text-right font-mono tabular-nums">{hover.obsQ.toFixed(3)}</dd>
                    <dt className="text-muted-foreground">Deviation</dt>
                    <dd className="m-0 text-right font-mono tabular-nums">
                      {formatDeviation(hover.obsQ, hover.expQ)}
                    </dd>
                    <dt className="text-muted-foreground">Approx. p</dt>
                    <dd className="m-0 text-right font-mono tabular-nums">{approxPFromQ(hover.obsQ)}</dd>
                    {hoverCi ? (
                      <>
                        <dt className="text-muted-foreground">95% null CI</dt>
                        <dd className="m-0 text-right font-mono tabular-nums">
                          {viewMode === "deviation"
                            ? `${formatDeviation(hoverCi.yMin, hover.expQ)} to ${formatDeviation(hoverCi.yMax, hover.expQ)}`
                            : `${hoverCi.yMin.toFixed(2)}-${hoverCi.yMax.toFixed(2)}`}
                        </dd>
                      </>
                    ) : null}
                  </dl>
                  {hover.capStatus === "at_cap" ? (
                    <p className="mt-1.5 border-t border-[#eceef2] pt-1 text-[10.5px] leading-snug text-muted-foreground">
                      At upstream cap — capped by upstream summary; exact peak p-values appear in the loci table below.
                    </p>
                  ) : hover.capStatus === "before_cap" ? (
                    <p className="mt-1.5 border-t border-[#eceef2] pt-1 text-[10.5px] leading-snug text-muted-foreground">
                      Truncated before upstream cap — subsequent variants exceed the upstream display ceiling; exact peak p-values appear in the loci table below.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            data-testid="public-qq-live-region"
            className="sr-only"
          >
            {liveAnnouncement}
          </div>

          <p className="m-0 rounded-b-[5px] border-t border-[#e2e4e8] px-4 pb-3.5 pt-3 text-xs leading-[1.55] text-muted-foreground">
            {isStratified
              ? `This source supplies precomputed MAF-stratified QQ quantile bins${ciPaths ? " and a shared 95% null expectation band" : ""}.`
              : `This source supplies precomputed overall QQ quantile bins${ciPaths ? " and a 95% null expectation band" : ""}.`}
            {" "}
            {viewMode === "deviation"
              ? "The dashed horizontal line at 0 marks expected = observed under the null."
              : "The dashed diagonal marks expected = observed under the null."}
            {anyVisibleTruncated && inferredCapY !== null ? (
              hasMixedCapStatuses ? (
                <>
                  {" "}Triangles mark strata truncated at or before the upstream display cap (−log<sub>10</sub>p = {formatQ(inferredCapY)}); exact candidate peak p-values remain in the loci table below.
                </>
              ) : (
                <>
                  {" "}Triangles mark strata truncated at the upstream display cap (−log<sub>10</sub>p = {formatQ(inferredCapY)}); exact candidate peak p-values remain in the loci table below.
                </>
              )
            ) : anyVisibleTruncated ? (
              " Triangles mark strata truncated before the upstream display cap; exact candidate peak p-values remain in the loci table below."
            ) : (
              " Exact candidate peak p-values remain in the loci table below."
            )}
            {ciCountCaveat ? ` ${ciCountCaveat}` : ""}
          </p>
        </>
      ) : (
        <div
          role={resolvedStatus === "unavailable" || resolvedStatus === "invalid" ? "status" : undefined}
          className="rounded-b-[5px] p-6 text-sm text-muted-foreground"
        >
          <p className="m-0">{fallbackMessage}</p>
        </div>
      )}
    </section>
  );
}

export const PublicQqCard = memo(PublicQqCardImpl);
PublicQqCard.displayName = "PublicQqCard";
