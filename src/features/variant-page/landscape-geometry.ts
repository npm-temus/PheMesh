import { yAxisForMaximum } from "@/features/visualizations-next/phewas/view-model";
import type { FamilyView } from "@/features/variant-page/family";

/**
 * Layout and hit-testing for the association landscape. Pure functions over the
 * family's typed columns: the canvas painter and the pointer handlers both
 * consume this, and jsdom never paints a canvas, so this is where the plot's
 * behaviour is actually tested.
 *
 * One lane per ancestry that supplied results, all on one -log10(p) scale, with
 * every phenotype along x in the family's own order. A phenotype's x slot IS its
 * position `t`: nothing is zoomed or filtered out of the plot.
 */

export type PlotDims = Readonly<{
  panelHeight: number;
  /** Top edge of each lane's plot area. */
  tops: readonly number[];
  stripTop: number;
  stripHeight: number;
  height: number;
}>;

/** Top inner padding inside each lane so pinned top hits and their selection ring stay cleanly inside the frame. */
export const TOP_PAD = 10;

export function plotDims(compact: boolean, laneCount: number): PlotDims {
  const lanes = Math.max(1, laneCount);
  const panelHeight = lanes === 1
    ? (compact ? 104 : 148)
    : lanes >= 5
      ? (compact ? 64 : 78)
      : (compact ? 76 : 100);
  const title = 22;
  const gap = 6;
  const tops: number[] = [];
  let y = 2;
  for (let lane = 0; lane < lanes; lane += 1) {
    y += title;
    tops.push(y);
    y += panelHeight + gap;
  }
  const stripTop = y + 2;
  return { panelHeight, tops, stripTop, stripHeight: 20, height: stripTop + 26 };
}

export type Axis = Readonly<{
  max: number;
  ticks: readonly number[];
  /** The -log10(p) at which the axis compresses, or null for a plain linear axis. */
  breakAt: number | null;
}>;

export type CategoryRun = Readonly<{ category: number; from: number; to: number }>;

export type Geometry = Readonly<{
  width: number;
  left: number;
  right: number;
  plotWidth: number;
  /** Phenotypes along x. */
  count: number;
  axis: Axis;
  dims: PlotDims;
  yOf: (q: number, top: number) => number;
  xOf: (t: number) => number;
  /** One entry per drawn mark: screen position, phenotype, lane, significance. */
  px: Float32Array;
  py: Float32Array;
  pointT: Int32Array;
  pointPanel: Uint8Array;
  pointSig: Uint8Array;
  /** Marks of lane j are `[panelStart[j], panelStart[j + 1])`. */
  panelStart: readonly number[];
  runs: readonly CategoryRun[];
}>;

export function buildGeometry(view: FamilyView, width: number, compact: boolean): Geometry {
  const dims = plotDims(compact, view.panels.length);
  const left = compact ? 44 : 46;
  const right = compact ? 8 : 14;
  const plotWidth = Math.max(1, width - left - right);
  const count = view.n;
  const slots = Math.max(1, count);

  let raw = 2;
  for (const panel of view.panels) {
    if (panel.threshold !== null) raw = Math.max(raw, -Math.log10(panel.threshold));
  }
  for (const columns of view.cols) {
    for (let t = 0; t < count; t += 1) {
      const q = columns.q[t];
      if (q === q && q > raw) raw = q;
    }
  }
  const model = yAxisForMaximum(raw);
  const axis: Axis = { max: model.maximumQ, ticks: model.ticks, breakAt: model.breakQ };

  const yOf = (q: number, top: number): number => {
    const bottom = top + dims.panelHeight;
    const innerTop = top + TOP_PAD;
    const innerHeight = dims.panelHeight - TOP_PAD;
    const clamped = Math.min(q, axis.max);
    if (axis.breakAt === null) return bottom - (clamped / axis.max) * innerHeight;
    const lowHeight = innerHeight * 0.78;
    const yBreak = bottom - lowHeight;
    if (q <= axis.breakAt) return bottom - (q / axis.breakAt) * lowHeight;
    return yBreak - 6 - ((clamped - axis.breakAt) / (axis.max - axis.breakAt)) * (yBreak - 6 - innerTop);
  };
  const xOf = (t: number): number => left + ((t + 0.5) / slots) * plotWidth;

  const total = count * view.panels.length;
  const px = new Float32Array(total);
  const py = new Float32Array(total);
  const pointT = new Int32Array(total);
  const pointPanel = new Uint8Array(total);
  const pointSig = new Uint8Array(total);
  const panelStart = [0];
  let marks = 0;
  view.panels.forEach((_panel, j) => {
    const columns = view.cols[j];
    const top = dims.tops[j];
    for (let t = 0; t < count; t += 1) {
      if (Number.isNaN(columns.p[t])) continue;
      px[marks] = xOf(t);
      py[marks] = yOf(columns.q[t], top);
      pointT[marks] = t;
      pointPanel[marks] = j;
      pointSig[marks] = columns.sig[t];
      marks += 1;
    }
    panelStart.push(marks);
  });

  const runs: CategoryRun[] = [];
  for (let t = 0; t < count; t += 1) {
    const category = view.categoryOf[t];
    const last = runs[runs.length - 1];
    if (last && last.category === category) runs[runs.length - 1] = { ...last, to: t };
    else runs.push({ category, from: t, to: t });
  }

  return {
    width, left, right, plotWidth, count, axis, dims, yOf, xOf,
    px, py, pointT, pointPanel, pointSig, panelStart, runs,
  };
}

export type Hit = Readonly<{
  /** Phenotype position. */
  t: number;
  /** Lane the pointer is in (or nearest to). */
  panel: number;
  /** Where the tooltip should anchor. */
  x: number;
  y: number;
}>;

/** Pointer radius: a fingertip is larger than a cursor. */
export const HIT_RADIUS = Object.freeze({ mouse: 14, touch: 24 });

/** Up to this many phenotypes the plot hits by column; beyond it columns are sub-pixel and marks are hit instead. */
export const COLUMN_HIT_MAX = 120;

/**
 * What is under (x, y).
 *
 * With few phenotypes the lanes are short and the columns wide, so it hits by
 * COLUMN -- the phenotype under the pointer, in the lane nearest vertically --
 * and the tooltip then lists every ancestry. With many, a column is a fraction
 * of a pixel and column-hitting would pick an arbitrary phenotype, so it hits
 * the NEAREST MARK within a radius instead, counting a significant mark as twice
 * as close so a crowd of grey dots cannot shadow the result that matters.
 */
export function hitTest(geometry: Geometry, x: number, y: number, touch = false): Hit | null {
  const { left, plotWidth, dims, count } = geometry;
  if (count === 0 || x < left - 2 || x > left + plotWidth + 2) return null;

  if (count <= COLUMN_HIT_MAX) {
    if (y < dims.tops[0] - 20 || y > dims.stripTop) return null;
    const t = Math.max(0, Math.min(count - 1, Math.floor(((x - left) / plotWidth) * count)));
    let panel = 0;
    let nearest = Number.POSITIVE_INFINITY;
    dims.tops.forEach((top, j) => {
      const distance = Math.abs(y - (top + dims.panelHeight / 2));
      if (distance < nearest) {
        nearest = distance;
        panel = j;
      }
    });
    return { t, panel, x: geometry.xOf(t), y };
  }

  const radius = touch ? HIT_RADIUS.touch : HIT_RADIUS.mouse;
  const maxDistanceSq = radius * radius;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  const marks = geometry.panelStart[geometry.panelStart.length - 1];
  for (let mark = 0; mark < marks; mark += 1) {
    const dx = geometry.px[mark] - x;
    const dy = geometry.py[mark] - y;
    const rawDistance = dx * dx + dy * dy;
    if (rawDistance > maxDistanceSq) continue;
    const distance = geometry.pointSig[mark] ? rawDistance * 0.25 : rawDistance;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = mark;
    }
  }
  if (best < 0) return null;
  return {
    t: geometry.pointT[best],
    panel: geometry.pointPanel[best],
    x: geometry.px[best],
    y: geometry.py[best],
  };
}
