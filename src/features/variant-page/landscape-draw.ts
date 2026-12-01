import type { FamilyView } from "@/features/variant-page/family";
import type { Geometry } from "@/features/variant-page/landscape-geometry";
import { PHEWAS_P_VALUE_FLOOR_Q } from "@/features/visualizations-next/phewas/contracts";
import { createAncestryLookup } from "@/lib/ancestry";
import { formatCategoryLabel } from "@/lib/utils";

/**
 * Canvas painting for the association landscape. Everything here takes a
 * context whose transform is already scaled to CSS pixels, so coordinates match
 * `Geometry` exactly. Two layers: `drawBase` (axes, bands, every mark) is
 * repainted only when the data or size changes; `drawOverlay` (hover and
 * selection) is cheap enough to repaint on every pointer move.
 */

export type PaintStyle = Readonly<{ fontFamily: string; compact: boolean }>;

const TAU = 6.2832;
const INK = "#34303c";
const MUTED = "#637086";

/** Marker shape carries the sign of the supplied estimate: ▲ positive, ▼ negative, ◆ zero, ● none. */
export function drawGlyph(
  ctx: CanvasRenderingContext2D,
  beta: number,
  x: number,
  y: number,
  color: string,
  scale = 1,
): void {
  const a = 7 * scale;
  const c = 6 * scale;
  ctx.beginPath();
  if (beta > 0) {
    ctx.moveTo(x, y - a); ctx.lineTo(x - a, y + c); ctx.lineTo(x + a, y + c); ctx.closePath();
  } else if (beta < 0) {
    ctx.moveTo(x, y + a); ctx.lineTo(x - a, y - c); ctx.lineTo(x + a, y - c); ctx.closePath();
  } else if (beta === 0) {
    ctx.moveTo(x, y - a); ctx.lineTo(x + a, y); ctx.lineTo(x, y + a); ctx.lineTo(x - a, y); ctx.closePath();
  } else {
    ctx.arc(x, y, 6 * scale, 0, TAU);
  }
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "#fff";
  ctx.stroke();
}

function hasFloorPoint(view: FamilyView): boolean {
  for (const columns of view.cols) {
    for (let t = 0; t < view.n; t += 1) {
      if (columns.atFloor[t] === 1) return true;
    }
  }
  return false;
}

/** True when every category run in the strip has room for its full numbered name. */
export function allCategoryNamesFit(
  geo: Geometry,
  view: FamilyView,
  measure: (text: string) => number,
): boolean {
  if (geo.runs.length === 0) return true;
  const slots = Math.max(1, geo.count);
  return geo.runs.every((run) => {
    const width = ((run.to - run.from + 1) / slots) * geo.plotWidth;
    const name = formatCategoryLabel(view.categories[run.category]?.name ?? "");
    const full = name ? `${run.category + 1} ${name}` : String(run.category + 1);
    return width > measure(full) + 12;
  });
}

function drawPanelFrame(
  ctx: CanvasRenderingContext2D,
  geo: Geometry,
  view: FamilyView,
  panel: number,
  style: PaintStyle,
  hasFloor: boolean,
): void {
  const { left, plotWidth, dims, axis, count } = geo;
  const top = dims.tops[panel];
  const threshold = view.panels[panel].threshold;
  const font = style.fontFamily;

  ctx.fillStyle = "#fff";
  ctx.fillRect(left, top, plotWidth, dims.panelHeight);
  geo.runs.forEach((run, index) => {
    if (index % 2 === 0) return;
    const x0 = left + (run.from / Math.max(1, count)) * plotWidth;
    const x1 = left + ((run.to + 1) / Math.max(1, count)) * plotWidth;
    ctx.fillStyle = "rgba(30,35,60,.04)";
    ctx.fillRect(x0, top, x1 - x0, dims.panelHeight);
  });

  ctx.font = `11px ${font}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const topY = geo.yOf(axis.max, top);
  let lastY = 1e9;
  for (const tick of axis.ticks) {
    const y = geo.yOf(tick, top);
    const crowdsBelow = Math.abs(lastY - y) < 16;
    const crowdsTop = axis.breakAt !== null && tick > axis.breakAt && Math.abs(y - topY) < 16;
    if (tick !== 0 && tick !== axis.max && (crowdsBelow || crowdsTop)) continue;
    lastY = y;
    ctx.strokeStyle = "#efedf2";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + plotWidth, y); ctx.stroke();
    ctx.fillStyle = MUTED;
    const label = hasFloor && tick === PHEWAS_P_VALUE_FLOOR_Q ? "≥300" : String(tick);
    ctx.fillText(label, left - 7, y);
  }

  if (threshold !== null) {
    const y = geo.yOf(-Math.log10(threshold), top);
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = "#c46167";
    ctx.lineWidth = 1.25;
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + plotWidth, y); ctx.stroke();
    ctx.setLineDash([]);
  }

  if (axis.breakAt !== null) {
    const yBreak = geo.yOf(axis.breakAt, top);
    ctx.strokeStyle = "#8b8494";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(left - 5, yBreak - 8); ctx.lineTo(left + 5, yBreak - 4);
    ctx.lineTo(left - 5, yBreak); ctx.lineTo(left + 5, yBreak + 4);
    ctx.stroke();
  }

  ctx.strokeStyle = "#e8e5ec";
  ctx.lineWidth = 1;
  ctx.strokeRect(left + 0.5, top + 0.5, plotWidth - 1, dims.panelHeight - 1);

  // Lane title: the ancestry's own colour and name. Its denominator is in the table's Significant row.
  const y = top - 11;
  const ancestries = createAncestryLookup(view.ancestries);
  const ancestry = view.panels[panel].ancestry;
  ctx.fillStyle = ancestries.color(ancestry);
  ctx.beginPath(); ctx.arc(left + 4, y, 4, 0, TAU); ctx.fill();
  ctx.fillStyle = INK;
  ctx.font = `600 12px ${font}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(ancestries.label(ancestry), left + 14, y);
}

function pointRadius(count: number): number {
  if (count < 80) return 3.6;
  if (count < 400) return 2.8;
  if (count < 2500) return 2.2;
  return 1.7;
}

export function drawBase(
  ctx: CanvasRenderingContext2D,
  geo: Geometry,
  view: FamilyView,
  style: PaintStyle,
): void {
  ctx.clearRect(0, 0, geo.width, geo.dims.height);
  const ancestries = createAncestryLookup(view.ancestries);
  const hasFloor = hasFloorPoint(view);
  view.panels.forEach((_panel, panel) => drawPanelFrame(ctx, geo, view, panel, style, hasFloor));

  // Non-significant results as quiet dots, drawn first so significant glyphs sit on top.
  const radius = pointRadius(geo.count);
  view.panels.forEach((panel, j) => {
    ctx.globalAlpha = geo.count > 2000 ? 0.5 : 0.62;
    ctx.fillStyle = ancestries.color(panel.ancestry);
    ctx.beginPath();
    for (let mark = geo.panelStart[j]; mark < geo.panelStart[j + 1]; mark += 1) {
      if (geo.pointSig[mark]) continue;
      const x = geo.px[mark];
      const y = geo.py[mark];
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, TAU);
    }
    ctx.fill();
    ctx.globalAlpha = 1;
  });
  view.panels.forEach((panel, j) => {
    for (let mark = geo.panelStart[j]; mark < geo.panelStart[j + 1]; mark += 1) {
      if (!geo.pointSig[mark]) continue;
      drawGlyph(ctx, view.cols[j].beta[geo.pointT[mark]], geo.px[mark], geo.py[mark], ancestries.color(panel.ancestry), style.compact ? 0.8 : 1);
    }
  });

  // Category strip: numbered runs, tinted to match the table's category swatches.
  // Draw full names only when every run fits so no lone label disrupts the strip.
  const stripY = geo.dims.stripTop;
  const stripH = geo.dims.stripHeight;
  ctx.font = `600 11px ${style.fontFamily}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  const showFullNames = allCategoryNamesFit(geo, view, (text) => ctx.measureText(text).width);
  for (const run of geo.runs) {
    const x0 = geo.left + (run.from / Math.max(1, geo.count)) * geo.plotWidth;
    const width = geo.left + ((run.to + 1) / Math.max(1, geo.count)) * geo.plotWidth - x0;
    const category = view.categories[run.category];
    ctx.fillStyle = category?.tint ?? "#eee";
    ctx.fillRect(x0 + 0.5, stripY, Math.max(1, width - 1), stripH);
    if (width >= 14) {
      const name = formatCategoryLabel(category?.name ?? "");
      const label = showFullNames && name ? `${run.category + 1} ${name}` : String(run.category + 1);
      ctx.fillStyle = "#374151";
      ctx.fillText(label, x0 + width / 2, stripY + stripH / 2 + 0.5);
    }
  }
}

export type OverlayMark = Readonly<{
  /** Phenotype position. */
  t: number;
  hover: boolean;
}>;

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  geo: Geometry,
  view: FamilyView,
  marks: readonly OverlayMark[],
): void {
  ctx.clearRect(0, 0, geo.width, geo.dims.height);
  const ancestries = createAncestryLookup(view.ancestries);
  for (const mark of marks) {
    if (mark.t < 0 || mark.t >= geo.count) continue;
    const x = geo.xOf(mark.t);
    const bandWidth = Math.max(3, geo.plotWidth / Math.max(1, geo.count));
    view.panels.forEach((panel, j) => {
      const top = geo.dims.tops[j];
      ctx.fillStyle = mark.hover ? "rgba(45,45,45,.07)" : "rgba(88,65,153,.13)";
      ctx.fillRect(x - bandWidth / 2, top, bandWidth, geo.dims.panelHeight);
      ctx.strokeStyle = mark.hover ? "rgba(45,45,45,.35)" : "rgba(88,65,153,.7)";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + geo.dims.panelHeight); ctx.stroke();
      const columns = view.cols[j];
      if (Number.isNaN(columns.p[mark.t])) return;
      const y = geo.yOf(columns.q[mark.t], top);
      const color = ancestries.color(panel.ancestry);
      ctx.beginPath();
      ctx.arc(x, y, mark.hover ? 7.5 : 8.5, 0, TAU);
      ctx.fillStyle = "rgba(255,255,255,0.88)";
      ctx.fill();
      ctx.lineWidth = mark.hover ? 1.5 : 2;
      ctx.strokeStyle = color;
      ctx.stroke();
      drawGlyph(ctx, columns.beta[mark.t], x, y, color, 0.8);
    });
    if (!mark.hover) {
      const categoryIndex = view.categoryOf[mark.t];
      const run = geo.runs.find((candidate) => candidate.category === categoryIndex);
      if (run) {
        const runX0 = geo.left + (run.from / Math.max(1, geo.count)) * geo.plotWidth;
        const runWidth = geo.left + ((run.to + 1) / Math.max(1, geo.count)) * geo.plotWidth - runX0;
        ctx.fillStyle = "#584199";
        ctx.fillRect(runX0 + 0.5, geo.dims.stripTop + geo.dims.stripHeight, Math.max(2, runWidth - 1), 2.5);
      }
    }
  }
}
