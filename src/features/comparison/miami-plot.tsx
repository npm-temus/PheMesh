"use client";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { unpackDensityCells } from "@/features/visualizations-next/phenotype/manhattan/density-codec";
import { positionX } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { GENOME_WIDE_Q } from "@/lib/constants";
import { P_UNDERFLOW } from "@/features/variant-page/format";
import { isPValueUnderflow } from "@/lib/pvalues";
import { isPAtNumericFloor, miamiY } from "./model";
import type { ComparisonResult, MiamiGeometry, MiamiPoint } from "./contracts";
export const MIAMI_MARK_LIMIT = 10_000;

const MOUSE_HIT_RADIUS = 14;
const TOUCH_HIT_RADIUS = 26;

/** Paint weakest points first and strongest peaks last so peaks are never occluded. */
function comparePaintOrder(a: MiamiPoint, b: MiamiPoint): number {
  return Number(a.isPeak) - Number(b.isPeak) || b.pval - a.pval || a.q - b.q || a.variantId.localeCompare(b.variantId);
}

function formatTitlePValue(pval: number): string {
  if (isPAtNumericFloor(pval)) return "p ≤ 1e−323 (numeric floor)";
  if (isPValueUnderflow(pval)) return `p ${P_UNDERFLOW}`;
  return `p=${pval}`;
}

export function MiamiPlot({ result, selected, onSelect, onOpen, rootId }: { result: ComparisonResult; selected: string | null; onSelect: (id: string) => void; onOpen: () => void; rootId: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const lastPointerTypeRef = useRef<string>("mouse");
  const [hoverState, setHoverState] = useState<{ result: ComparisonResult; side: 0 | 1; point: MiamiPoint } | null>(null);
  const activeHover = hoverState !== null && hoverState.result === result ? hoverState : null;
  const geometry = result.geometry!;
  const colors = useMemo(() => new Map(geometry.bands.map((band) => [band.chrom, band.color])), [geometry.bands]);
  const bandsByChrom = useMemo(() => new Map(geometry.bands.map((band) => [band.chrom, band])), [geometry.bands]);
  // Ranked once per result, not on every selection change: retain the strongest points, then order weakest-first for painting.
  const ranked = useMemo(() => result.panels.map((panel) => {
    if (panel.status === "unavailable" || !panel.miami) return [];
    const retained = panel.miami.points.length > MIAMI_MARK_LIMIT
      ? [...panel.miami.points].sort((a, b) => a.pval - b.pval || a.variantId.localeCompare(b.variantId)).slice(0, MIAMI_MARK_LIMIT)
      : [...panel.miami.points];
    return retained.sort(comparePaintOrder);
  }), [result.panels]);
  // Cull labels on narrow bands so adjacent chromosome names never collide.
  const visibleBandLabels = useMemo(() => {
    const labels: Array<MiamiGeometry["bands"][number]> = [];
    let lastRight = -Infinity;
    for (const band of geometry.bands) {
      const bandWidth = band.x1 - band.x0;
      if (bandWidth < 6) continue;
      const textWidth = Math.max(10, band.chrom.length * 7.5);
      const left = band.labelX - textWidth / 2;
      const right = band.labelX + textWidth / 2;
      if (left < lastRight + 4) continue;
      labels.push(band);
      lastRight = right;
    }
    return labels;
  }, [geometry.bands]);
  // Only the selected (and hovered) point(s) live in SVG so selection and hover updates are O(1)
  // rather than rebuilding tens of thousands of SVG circles.
  const overlayMarks = useMemo(() => result.panels.map((panel, side) => {
    if (panel.status === "unavailable" || !panel.miami) return [];
    const nodes: React.ReactElement[] = [];
    const hoverPoint = activeHover && activeHover.side === side && activeHover.point.variantId !== selected ? activeHover.point : null;
    if (hoverPoint) {
      nodes.push(
        <circle
          key={`hover-${hoverPoint.recordId}`}
          data-variant={hoverPoint.variantId}
          data-hover="true"
          cx={hoverPoint.x}
          cy={hoverPoint.y}
          r={hoverPoint.isPeak ? 4.5 : 3.5}
          fill={colors.get(hoverPoint.chrom) ?? "#234f86"}
          stroke="#1f2937"
          strokeWidth={1.5}
        >
          <title>{`${hoverPoint.variantId}; ${formatTitlePValue(hoverPoint.pval)}; ${panel.label}`}</title>
        </circle>,
      );
    }
    const selectedPoint = selected ? panel.miami.points.find((point) => point.variantId === selected) : undefined;
    if (selectedPoint) {
      nodes.push(
        <circle
          key={`selected-${selectedPoint.recordId}`}
          data-variant={selectedPoint.variantId}
          data-selected="true"
          cx={selectedPoint.x}
          cy={selectedPoint.y}
          r={5}
          fill="#c2414b"
          stroke="white"
          strokeWidth={1}
        >
          <title>{`${selectedPoint.variantId}; ${formatTitlePValue(selectedPoint.pval)}; ${panel.label}`}</title>
        </circle>,
      );
    }
    return nodes;
  }), [result.panels, selected, activeHover, colors]);
  const selectedRow = useMemo(() => (selected ? result.rows.find((candidate) => candidate.id === selected) : undefined), [selected, result.rows]);
  const selectionAnnouncement = useMemo(() => {
    if (!selectedRow) return "";
    const describe = (side: 0 | 1) => {
      const stat = selectedRow.stats[side];
      const label = result.panels[side].label;
      if (!stat) return `${label}: not supplied`;
      if (isPAtNumericFloor(stat.p)) return `${label}: p ≤ 1e−323`;
      if (isPValueUnderflow(stat.p)) return `${label}: p ${P_UNDERFLOW}`;
      return `${label}: p = ${stat.p.toExponential(2)}`;
    };
    return `Selected variant ${selectedRow.id}. ${describe(0)}; ${describe(1)}.`;
  }, [selectedRow, result.panels]);
  useEffect(() => {
    const canvasEl = canvas.current;
    if (!canvasEl) return;
    const dpr = Math.min(2, typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1);
    const pixelWidth = Math.round(geometry.width * dpr);
    const pixelHeight = Math.round(geometry.height * dpr);
    if (canvasEl.width !== pixelWidth) canvasEl.width = pixelWidth;
    if (canvasEl.height !== pixelHeight) canvasEl.height = pixelHeight;
    const context = canvasEl.getContext("2d");
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, geometry.width, geometry.height);
    const clipWidth = geometry.right - geometry.left;
    for (const [side, panel] of result.panels.entries()) {
      if (panel.status === "unavailable" || !panel.miami) continue;
      const clipTop = side === 0 ? geometry.topZero - geometry.halfHeight - 4 : geometry.bottomZero;
      const clipHeight = geometry.halfHeight + 4;
      context.save();
      context.beginPath();
      context.rect(geometry.left, clipTop, clipWidth, clipHeight);
      context.clip();
      for (const cell of unpackDensityCells(panel.miami.densityPacked, geometry.bands)) {
        const band = geometry.bands[cell.chromIndex];
        context.fillStyle = cell.color;
        context.globalAlpha = cell.opacity;
        const rawWidth = Math.max(1, (panel.miami.densityBinBp / band.length) * (band.x1 - band.x0));
        const x0 = Math.max(band.x0, cell.x - rawWidth / 2);
        const x1 = Math.min(band.x1, cell.x + rawWidth / 2);
        const barWidth = Math.max(Math.min(1, band.x1 - band.x0), x1 - x0);
        context.fillRect(x0, cell.y - 1.5, barWidth, 3);
      }
      context.globalAlpha = 0.3;
      for (const bin of panel.miami.summaryRanges) {
        const band = bandsByChrom.get(bin.chrom);
        if (!band) continue;
        const x = positionX(band, bin.pos);
        context.strokeStyle = band.color;
        context.lineWidth = 2;
        for (const [lo, hi] of bin.extents) {
          context.beginPath();
          context.moveTo(x, miamiY(geometry, side, lo));
          context.lineTo(x, miamiY(geometry, side, hi));
          context.stroke();
        }
        context.fillStyle = band.color;
        for (const q of bin.values) context.fillRect(x - 1, miamiY(geometry, side, q) - 1, 2, 2);
      }
      context.globalAlpha = 1;
      context.strokeStyle = "white";
      context.lineWidth = 0.5;
      for (const point of ranked[side]) {
        const radius = point.isPeak ? 3.2 : 2;
        context.fillStyle = colors.get(point.chrom) ?? "#234f86";
        context.beginPath();
        context.arc(point.x, point.y, radius, 0, Math.PI * 2);
        context.fill();
        context.stroke();
      }
      context.restore();
    }
    context.globalAlpha = 1;
  }, [result.panels, ranked, geometry, colors, bandsByChrom]);
  const toViewBox = (clientX: number, clientY: number): { vx: number; vy: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const box = svg.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) {
      return {
        vx: ((clientX - box.left) / box.width) * geometry.width,
        vy: ((clientY - box.top) / box.height) * geometry.height,
      };
    }
    return { vx: clientX - box.left, vy: clientY - box.top };
  };
  const nearestPoint = (vx: number, vy: number, radius: number): { side: 0 | 1; point: MiamiPoint } | null => {
    if (vx < geometry.left - radius || vx > geometry.right + radius) return null;
    const sides: Array<0 | 1> = [];
    if (vy >= geometry.topZero - geometry.halfHeight - radius && vy <= geometry.topZero + radius) sides.push(0);
    if (vy >= geometry.bottomZero - radius && vy <= geometry.bottomZero + geometry.halfHeight + radius) sides.push(1);
    if (sides.length === 0) return null;
    let best: { side: 0 | 1; point: MiamiPoint } | null = null;
    let bestDistSq = radius * radius;
    for (const side of sides) {
      const panel = result.panels[side];
      if (panel.status === "unavailable" || !panel.miami) continue;
      const consider = (point: MiamiPoint) => {
        const dx = point.x - vx;
        if (dx > radius || dx < -radius) return;
        const dy = point.y - vy;
        if (dy > radius || dy < -radius) return;
        const distSq = dx * dx + dy * dy;
        if (distSq > radius * radius) return;
        if (
          best === null ||
          distSq < bestDistSq - 1e-6 ||
          (Math.abs(distSq - bestDistSq) <= 1e-6 &&
            (Number(point.isPeak) > Number(best.point.isPeak) ||
              (point.isPeak === best.point.isPeak && point.pval < best.point.pval)))
        ) {
          best = { side, point };
          bestDistSq = distSq;
        }
      };
      for (const point of ranked[side]) consider(point);
      if (selected) {
        const selectedPt = panel.miami.points.find((point) => point.variantId === selected);
        if (selectedPt) consider(selectedPt);
      }
    }
    return best;
  };
  const handleClick = (event: ReactMouseEvent<SVGSVGElement>) => {
    const direct = (event.target as Element).closest("circle[data-variant]")?.getAttribute("data-variant");
    if (direct) {
      onSelect(direct);
      return;
    }
    const coords = toViewBox(event.clientX, event.clientY);
    if (!coords) return;
    const radius = lastPointerTypeRef.current === "touch" ? TOUCH_HIT_RADIUS : MOUSE_HIT_RADIUS;
    const hit = nearestPoint(coords.vx, coords.vy, radius);
    if (hit) onSelect(hit.point.variantId);
  };
  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    lastPointerTypeRef.current = event.pointerType;
    if (event.pointerType === "touch") return;
    const coords = toViewBox(event.clientX, event.clientY);
    if (!coords) return;
    const hit = nearestPoint(coords.vx, coords.vy, MOUSE_HIT_RADIUS);
    setHoverState((current) => {
      if (hit === null) return current === null ? null : null;
      if (current !== null && current.result === result && current.side === hit.side && current.point.recordId === hit.point.recordId) return current;
      return { result, side: hit.side, point: hit.point };
    });
  };
  const keyboard = (delta: number) => {
    if (result.rows.length === 0) return;
    const index = result.rows.findIndex((row) => row.id === selected);
    const next = result.rows[Math.min(result.rows.length - 1, Math.max(0, index + delta))];
    if (next) onSelect(next.id);
  };
  return <>
    <div role="status" aria-live="polite" className="sr-only">{selectionAnnouncement}</div>
    <div id={rootId} className="relative min-w-0 bg-white" style={{ aspectRatio: "1200 / 720" }}>
      <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-full w-full" />
      <svg
        ref={svgRef}
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        role="region"
        aria-roledescription="interactive Miami comparison plot"
        tabIndex={0}
        aria-label="Miami comparison. Both groups use the same chromosome positions and mirrored −log10 p magnitude. Arrow keys select variants; Enter opens the paired region."
        className="relative h-full w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#584199]"
        style={{ cursor: activeHover ? "pointer" : undefined }}
        onClick={handleClick}
        onPointerDown={(event) => { lastPointerTypeRef.current = event.pointerType; }}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHoverState(null)}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "Escape") {
            setHoverState(null);
            return;
          }
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            keyboard(event.key === "ArrowRight" ? 1 : -1);
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (selectedRow && selectedRow.chrom !== "MT") onOpen();
          }
        }}
      >
        <title>{`Miami plot for ${result.traitLabel}`}</title>
        <text x={geometry.left} y={24} fontSize={16} fontWeight={700}>{result.panels[0].label}</text>
        <text x={geometry.left} y={708} fontSize={16} fontWeight={700}>{result.panels[1].label}</text>
        {[0, 1].map((side) => <g key={side}>
          {[0, .25, .5, .75, 1].map((fraction) => { const q = geometry.qMax * fraction, y = miamiY(geometry, side, q); return <g key={fraction}><line x1={geometry.left} x2={geometry.right} y1={y} y2={y} stroke="#e8e5ec" /><text x={geometry.left - 8} y={y + 4} textAnchor="end" fontSize={11}>{q.toFixed(q < 10 ? 1 : 0)}</text></g>; })}
          <line x1={geometry.left} x2={geometry.right} y1={miamiY(geometry, side, GENOME_WIDE_Q)} y2={miamiY(geometry, side, GENOME_WIDE_Q)} stroke="#c46167" strokeDasharray="5 4" />
          {overlayMarks[side]}
        </g>)}
        {visibleBandLabels.map((band) => <text key={band.chrom} x={band.labelX} y={364} textAnchor="middle" fontSize={12}>{band.chrom}</text>)}
        <text x={16} y={180} transform="rotate(-90 16 180)" textAnchor="middle" fontSize={12}>−log₁₀(p)</text>
        <text x={16} y={540} transform="rotate(-90 16 540)" textAnchor="middle" fontSize={12}>−log₁₀(p)</text>
      </svg>
    </div>
    {result.panels.some((panel) => panel.status !== "unavailable" && (panel.miami?.retained ?? 0) > MIAMI_MARK_LIMIT) ? <p className="px-4 py-2 text-xs text-muted-foreground">Each panel displays at most the strongest {MIAMI_MARK_LIMIT.toLocaleString("en")} retained points, including the current selection. The table and data exports include all supplied retained points.</p> : null}
  </>;
}
