"use client";

import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { thresholdParts } from "@/features/phenotype-page/answer";
import {
  buildPlacedIndex,
  nearestPointInIndex,
  placeLabels,
  plotDims,
  plotFrame,
  viewportFor,
  type Hit,
  type LabelCandidate,
  type Placed,
  type PlacedLabel,
  type PlotDims,
} from "@/features/phenotype-page/plot-geometry";
import type { Locus } from "@/features/phenotype-page/locus";
import { PlotMarks } from "@/features/phenotype-page/plot-marks";
import { PlotTooltip } from "@/features/phenotype-page/plot-tooltip";
import {
  MANHATTAN_CHROMOSOME_ORDER,
  P_VALUE_FLOOR_Q,
  positionX,
  type ManhattanBandModel,
  type ManhattanModel,
  type ManhattanPointModel,
  type ManhattanScale,
} from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { buildDensityLayerFromPacked, paintDensityLayer } from "@/features/visualizations-next/phenotype/manhattan/manhattan-density-layer";
import { formatFloorTickLabel, thinTicks, ticksForWindow, yOfQ } from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";
import { xTicksForViewport } from "@/features/visualizations-next/phenotype/manhattan/manhattan-viewport";
import { projectViewport, type PlotProjection, type PlotViewport } from "@/features/visualizations-next/plot-viewport";
import { GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD } from "@/lib/constants";
import type { PublicBin } from "@/lib/pheweb/public-model";

const FONT = "var(--font-geist, Geist), system-ui, sans-serif";
/**
 * Chromosomes alternate between two PheWeb indigo/navy tones rebalanced so both
 * odd and even baseline layers meet WCAG 1.4.11 (>= 3:1) with matching visual weight.
 * Everything drawn for a chromosome takes its tone (tiles, summary bins, dots, leads).
 * Selection is decoupled into brand purple (`SELECTED_ACCENT`, in the second svg).
 */
export const CHROMOSOME_TONES = ["#54569e", "#1b2054"] as const;
/** Parity-balanced alphas for public summary bins on white (odd) vs. 4% tint (even), both >= 3.5:1. */
export const SUMMARY_BIN_ALPHA = [0.76, 0.56] as const;
/** Parity-balanced [minAlpha, span] for local density tiles so odd/even baseline floors match weight and pass >= 3:1. */
export const DENSITY_ALPHA_RANGE = [
  [0.7, 0.3],
  [0.5, 0.28],
] as const;
/** Precomputed 0-255 alpha LUT per parity so fused packed density decode needs zero float math per cell. */
const DENSITY_ALPHA_LUT: readonly [Uint8Array, Uint8Array] = [
  Uint8Array.from({ length: 256 }, (_, raw) =>
    Math.round((DENSITY_ALPHA_RANGE[0][0] + DENSITY_ALPHA_RANGE[0][1] * (raw / 255)) * 255),
  ),
  Uint8Array.from({ length: 256 }, (_, raw) =>
    Math.round((DENSITY_ALPHA_RANGE[1][0] + DENSITY_ALPHA_RANGE[1][1] * (raw / 255)) * 255),
  ),
];
export const THRESHOLD_STYLES = {
  genomeWide: {
    stroke: "#b93842",
    strokeWidth: 1.5,
    strokeDasharray: "6 4",
    badgeFill: "#a8323b",
    badgeFontWeight: 600,
  },
  candidate: {
    stroke: "#64748b",
    strokeWidth: 1.15,
    strokeDasharray: "2 3",
    badgeFill: "#475569",
    badgeFontWeight: 500,
  },
} as const;

const CHROM_RANK = new Map<string, number>(MANHATTAN_CHROMOSOME_ORDER.map((chrom, index) => [chrom, index]));
const bandParityOf = (chrom: string | undefined, fallbackIndex: number): 0 | 1 => {
  const rank = chrom !== undefined ? CHROM_RANK.get(chrom) : undefined;
  return (((rank ?? fallbackIndex) % 2) as 0 | 1);
};
const toneOf = (chrom: string | undefined, fallbackIndex: number): string => CHROMOSOME_TONES[bandParityOf(chrom, fallbackIndex)];

/* The candidate line's −log10(p), from the same contract value its badge prints
   (`thresholdParts(PEAK_PVAL_THRESHOLD)` below); exactly 6 for p = 1e-6. */
const CANDIDATE_Q = -Math.log10(PEAK_PVAL_THRESHOLD);
const LABEL_LIMIT = 6;
const COMPACT_LABEL_LIMIT = 3;
const THRESHOLD_PARTS = {
  candidate: thresholdParts(PEAK_PVAL_THRESHOLD),
  genomeWide: thresholdParts(GENOME_WIDE_SIG),
} as const;
const THRESHOLD_BADGE_WIDTH = {
  candidate: 32,
  genomeWide: 44,
} as const;

export type StepAction = "previous" | "next" | "first" | "last";

/**
 * Everything `buildDensityLayerFromPacked` reads from a model besides the packed cells, as
 * one string that is equal for the same artifact however many times it is
 * deserialised. A band's edges are rounded: they are derived from the frame and
 * the chromosome lengths, and a sub-pixel difference cannot change a tile.
 */
function densityLayerKey({ bands, scale, parameters }: Pick<ManhattanModel, "bands" | "scale" | "parameters">): string {
  return [
    bands.map((band) => `${band.color}:${band.chrom}:${band.length}:${Math.round(band.x0)}:${Math.round(band.x1)}`).join("|"),
    JSON.stringify(scale),
    JSON.stringify([parameters.positionBinBp, parameters.qBuckets]),
  ].join(";");
}

/**
 * Paint source-reported public summary bins onto the backing canvas in a single
 * bucketing pass instead of creating tens of thousands of SVG DOM nodes.
 * Clamps each bin position to `[0, band.length]`, snaps vertical 1px strokes to
 * half-pixels at `dpr = 1`, and applies parity-balanced WCAG-compliant alphas.
 */
function paintSummaryBins(
  context: CanvasRenderingContext2D,
  bins: readonly PublicBin[],
  bands: readonly ManhattanBandModel[],
  bandIndex: ReadonlyMap<string, number>,
  scale: ManhattanScale,
  projection: PlotProjection,
  viewport: PlotViewport,
  clip: Readonly<{ left: number; right: number; top: number; bottom: number }>,
  dpr: number,
): void {
  type ProjectedBin = { x: number; lineX: number; bin: PublicBin };
  const byParity: [ProjectedBin[], ProjectedBin[]] = [[], []];
  for (const bin of bins) {
    const bandAt = bandIndex.get(bin.chrom);
    if (bandAt === undefined) continue;
    const band = bands[bandAt];
    if (!(band.length > 0)) continue;
    const baseX = positionX(band, bin.pos);
    if (baseX < viewport.x0 || baseX > viewport.x1) continue;
    const x = projection.x(baseX);
    const lineX = dpr === 1 ? Math.min(clip.right - 0.5, Math.max(clip.left + 0.5, Math.floor(x) + 0.5)) : x;
    byParity[bandParityOf(band.chrom, bandAt)].push({ x, lineX, bin });
  }

  context.save();
  context.beginPath();
  context.rect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
  context.clip();
  context.lineWidth = 1.2;

  for (let parity = 0; parity < 2; parity += 1) {
    const bucket = byParity[parity];
    if (bucket.length === 0) continue;
    const tone = CHROMOSOME_TONES[parity];
    context.globalAlpha = SUMMARY_BIN_ALPHA[parity];
    context.strokeStyle = tone;
    context.fillStyle = tone;

    let hasLines = false;
    context.beginPath();
    for (const { lineX, bin } of bucket) {
      for (const [rawLo, rawHi] of bin.extents) {
        if (!Number.isFinite(rawLo) || !Number.isFinite(rawHi)) continue;
        const lo = Math.min(rawLo, rawHi);
        const hi = Math.max(rawLo, rawHi);
        if (scale.active && lo < scale.breakQ && hi > scale.breakQ) {
          const yLow = projection.y(yOfQ(scale, lo));
          const yBreakLower = projection.y(scale.breakY + scale.gap);
          context.moveTo(lineX, yLow - yBreakLower < 1 ? yBreakLower + 1 : yLow);
          context.lineTo(lineX, yBreakLower);

          const yBreakUpper = projection.y(scale.breakY - scale.gap);
          const yHigh = projection.y(yOfQ(scale, hi));
          context.moveTo(lineX, yBreakUpper);
          context.lineTo(lineX, yBreakUpper - yHigh < 1 ? yBreakUpper - 1 : yHigh);
          hasLines = true;
        } else if (scale.active && lo === scale.breakQ && hi > scale.breakQ) {
          const yBreakUpper = projection.y(scale.breakY - scale.gap);
          const yHigh = projection.y(yOfQ(scale, hi));
          context.moveTo(lineX, yBreakUpper);
          context.lineTo(lineX, yBreakUpper - yHigh < 1 ? yBreakUpper - 1 : yHigh);
          hasLines = true;
        } else {
          const yLow = projection.y(yOfQ(scale, lo));
          const yHigh = projection.y(yOfQ(scale, hi));
          if (Math.abs(yLow - yHigh) < 1) {
            const mid = (yLow + yHigh) / 2;
            context.moveTo(lineX, mid + 0.5);
            context.lineTo(lineX, mid - 0.5);
          } else {
            context.moveTo(lineX, yLow);
            context.lineTo(lineX, yHigh);
          }
          hasLines = true;
        }
      }
    }
    if (hasLines) context.stroke();

    let hasDots = false;
    context.beginPath();
    for (const { x, bin } of bucket) {
      for (const q of bin.values) {
        const y = projection.y(yOfQ(scale, q));
        context.moveTo(x + 1, y);
        context.arc(x, y, 1, 0, Math.PI * 2);
        hasDots = true;
      }
    }
    if (hasDots) context.fill();
  }

  context.restore();
}

type ThresholdLine = Readonly<{
  key: "candidate" | "genome-wide";
  y: number;
  style: (typeof THRESHOLD_STYLES)["candidate"] | (typeof THRESHOLD_STYLES)["genomeWide"];
  parts: (typeof THRESHOLD_PARTS)["candidate"] | (typeof THRESHOLD_PARTS)["genomeWide"];
  badgeWidth: number;
  below: boolean;
}>;

type ChromosomeStripEntry = Readonly<{
  chrom: string;
  parity: 0 | 1;
  x0: number;
  wide: number;
  labelX: number;
  fontSize: number;
  left: number;
  right: number;
  showLabel: boolean;
}>;

/** Round rendered SVG coordinates consistently so Node SSR and browser hydration never drift by 1 ULP. */
const svgCoord = (value: number): number => Math.round(value * 100) / 100 || 0;

/**
 * Primary exportable Manhattan `<svg>` isolated from pointer `hovered` state.
 * Memoizing this subtree keeps hover transitions reconciling only the ~6-node
 * overlay SVG + tooltip instead of ~2,100 static circles, ticks, and labels.
 */
const ManhattanStaticSvg = memo(function ManhattanStaticSvg({
  clipId,
  title,
  dims,
  zoomBand,
  bands,
  bandIndex,
  bandTones,
  projection,
  gridTicks,
  thresholdLines,
  axisBreak,
  breakTopY,
  breakBottomY,
  breakMidY,
  interaction,
  others,
  leads,
  labels,
  ticks,
  chromosomeStrip,
}: {
  clipId: string;
  title: string;
  dims: PlotDims;
  zoomBand: ManhattanBandModel | null;
  bands: readonly ManhattanBandModel[];
  bandIndex: ReadonlyMap<string, number>;
  bandTones: readonly string[];
  projection: PlotProjection;
  gridTicks: readonly ManhattanModel["yTicks"][number][];
  thresholdLines: readonly ThresholdLine[];
  axisBreak: ManhattanModel["axisBreak"];
  breakTopY: number | null;
  breakBottomY: number | null;
  breakMidY: number | null;
  interaction: boolean;
  others: readonly Placed[];
  leads: readonly Placed[];
  labels: readonly PlacedLabel[];
  ticks: ReturnType<typeof xTicksForViewport>;
  chromosomeStrip: readonly ChromosomeStripEntry[];
}) {
  const hasLeaders = labels.some((label) => label.leader !== undefined);
  const colorForChrom = (chrom: string): string => {
    const idx = bandIndex.get(chrom);
    return idx !== undefined ? (bandTones[idx] ?? toneOf(chrom, idx)) : toneOf(chrom, 0);
  };
  const breakTop = breakTopY !== null ? svgCoord(breakTopY) : null;
  const breakBottom = breakBottomY !== null ? svgCoord(breakBottomY) : null;
  const breakMid = breakMidY !== null ? svgCoord(breakMidY) : null;

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${dims.width} ${dims.height}`}
      className="absolute left-0 top-0 h-full w-full"
    >
      <title>{title}</title>
      <defs>
        <clipPath id={clipId}>
          <rect x={dims.left} y={dims.top} width={dims.right - dims.left} height={dims.bottom - dims.top} />
        </clipPath>
      </defs>
      {zoomBand === null
        ? bands.map((band, index) => {
            if (bandParityOf(band.chrom, index) !== 1) return null;
            const bx0 = svgCoord(projection.x(band.x0));
            const bx1 = svgCoord(projection.x(band.x1));
            return (
              <rect
                key={band.chrom}
                x={bx0}
                y={dims.top}
                width={svgCoord(bx1 - bx0)}
                height={dims.bottom - dims.top}
                fill="rgb(30,35,60)"
                fillOpacity={0.04}
              />
            );
          })
        : null}
      {gridTicks.map((tick) => {
        const y = svgCoord(projection.y(tick.y));
        return (
          <g key={tick.q}>
            <line x1={dims.left} x2={dims.right} y1={y} y2={y} stroke="#efedf2" strokeWidth={1} />
            <text x={dims.left - 8} y={y} textAnchor="end" dominantBaseline="middle" fontSize={11} fontFamily={FONT} fill="#637086">
              {formatFloorTickLabel(tick, P_VALUE_FLOOR_Q)}
            </text>
          </g>
        );
      })}
      {thresholdLines.map((line) => {
        const lineY = svgCoord(line.y);
        return (
          <line
            key={line.key}
            data-layer="threshold"
            x1={dims.left}
            x2={dims.right}
            y1={lineY}
            y2={lineY}
            stroke={line.style.stroke}
            strokeWidth={line.style.strokeWidth}
            strokeDasharray={line.style.strokeDasharray}
          />
        );
      })}
      {axisBreak.active && breakTop !== null && breakBottom !== null && breakMid !== null ? (
        <g data-layer="axis-break">
          <rect
            x={dims.left}
            y={Math.min(breakTop, breakBottom)}
            width={dims.right - dims.left}
            height={svgCoord(Math.max(0, Math.abs(breakBottom - breakTop)))}
            fill="#ffffff"
            stroke="none"
          />
          <line
            x1={dims.left}
            x2={dims.right}
            y1={breakTop}
            y2={breakTop}
            stroke="#d5d0df"
            strokeWidth={1}
            strokeDasharray="3 4"
          />
          <line
            x1={dims.left}
            x2={dims.right}
            y1={breakBottom}
            y2={breakBottom}
            stroke="#d5d0df"
            strokeWidth={1}
            strokeDasharray="3 4"
          />
          <text
            x={dims.right - 6}
            y={breakMid}
            textAnchor="end"
            dominantBaseline="middle"
            fontSize={9.5}
            fontWeight={500}
            fontFamily={FONT}
            fill="#637086"
            stroke="none"
          >
            Compressed &gt; {axisBreak.lowerQ}
          </text>
        </g>
      ) : null}
      <rect x={dims.left + 0.5} y={dims.top + 0.5} width={dims.right - dims.left - 1} height={dims.bottom - dims.top - 1} fill="none" stroke="#e8e5ec" />
      {axisBreak.active && breakMid !== null ? (
        <g data-layer="axis-break">
          <rect x={dims.left - 1.5} y={svgCoord(breakMid - 5)} width={4} height={10} fill="#ffffff" stroke="none" />
          <polyline
            points={`${svgCoord(dims.left - 2.5)},${svgCoord(breakMid - 4.5)} ${svgCoord(dims.left + 4.5)},${svgCoord(breakMid - 1.5)} ${svgCoord(dims.left - 2.5)},${svgCoord(breakMid + 1.5)} ${svgCoord(dims.left + 4.5)},${svgCoord(breakMid + 4.5)}`}
            fill="none"
            stroke="#8b8494"
            strokeWidth={1.25}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      ) : null}
      <text x={dims.left} y={dims.top - 6} fontSize={11} fontFamily={FONT} fill="#637086">{interaction ? "−log₁₀(interaction p)" : "−log₁₀(p)"}</text>
      <g clipPath={`url(#${clipId})`}>
        {others.map(({ point, x, y }) => (
          <circle
            key={point.variantId}
            cx={svgCoord(x)}
            cy={svgCoord(y)}
            r={1.8}
            fill={colorForChrom(point.chrom)}
            fillOpacity={0.78}
          />
        ))}
        {leads.map(({ point, x, y }) => {
          const isGw = point.isGenomeWideSignificant;
          return (
            <circle
              key={point.variantId}
              data-lead={point.variantId}
              cx={svgCoord(x)}
              cy={svgCoord(y)}
              r={isGw ? 2.8 : 2.3}
              fill={colorForChrom(point.chrom)}
              fillOpacity={1}
              stroke={isGw ? "#fff" : undefined}
              strokeWidth={isGw ? 0.75 : undefined}
            />
          );
        })}
      </g>
      {thresholdLines.map((line) => {
        if (dims.compact && line.below) return null;
        const lineY = svgCoord(line.y);
        const labelY = svgCoord(line.below ? lineY + 12.5 : lineY - 4);
        return (
          <g key={`${line.key}-label`}>
            <rect
              x={dims.right - 3 - line.badgeWidth}
              y={svgCoord(labelY - 11)}
              width={line.badgeWidth}
              height={14}
              rx={2.5}
              fill="rgba(255,255,255,0.94)"
            />
            <text
              x={dims.right - 7}
              y={labelY}
              textAnchor="end"
              fontSize={10.5}
              fontWeight={line.style.badgeFontWeight}
              fontFamily={FONT}
              fill={line.style.badgeFill}
            >
              {line.parts.lead}
              <tspan dy="-3" fontSize={8}>{line.parts.exponent}</tspan>
            </text>
          </g>
        );
      })}
      {hasLeaders ? (
        <g data-layer="label-leaders">
          {labels.map((label) =>
            label.leader ? (
              <line
                key={`leader-${label.text}-${svgCoord(label.x)}-${svgCoord(label.y)}`}
                data-label-leader={label.text}
                x1={svgCoord(label.leader.x1)}
                y1={svgCoord(label.leader.y1)}
                x2={svgCoord(label.leader.x2)}
                y2={svgCoord(label.leader.y2)}
                stroke="#9ca3af"
                strokeWidth={1}
                strokeLinecap="round"
              />
            ) : null,
          )}
        </g>
      ) : null}
      {labels.map((label) => {
        const lx = svgCoord(label.x);
        const ly = svgCoord(label.y);
        return (
          <text
            key={`${label.text}-${lx}-${ly}`}
            x={lx}
            y={ly}
            textAnchor={label.anchor}
            dominantBaseline="middle"
            fontSize={11.5}
            fontWeight={600}
            fontFamily={FONT}
            fill="#34303c"
            stroke="rgba(255,255,255,.95)"
            strokeWidth={3.5}
            strokeLinejoin="round"
            paintOrder="stroke"
          >
            {label.text}
          </text>
        );
      })}
      {ticks.mode === "chromosome" ? (
        <g>
          <rect
            x={dims.left + 0.5}
            y={dims.stripTop + 0.5}
            width={dims.right - dims.left - 1}
            height={dims.stripHeight - 1}
            rx={2}
            fill="#fafbfc"
          />
          {chromosomeStrip.map((band) => (
            <rect
              key={band.chrom}
              x={svgCoord(band.x0 + 0.5)}
              y={dims.stripTop + 1}
              width={svgCoord(Math.max(1, band.wide - 1))}
              height={dims.stripHeight - 2}
              rx={1.5}
              fill={band.parity ? "#e9ebf0" : "#f4f5f8"}
            />
          ))}
          <rect
            x={dims.left + 0.5}
            y={dims.stripTop + 0.5}
            width={dims.right - dims.left - 1}
            height={dims.stripHeight - 1}
            rx={2}
            fill="none"
            stroke="#e2e4e8"
            strokeWidth={1}
          />
          {chromosomeStrip.map((band) =>
            band.showLabel ? (
              <text
                key={`${band.chrom}-label`}
                x={svgCoord(band.labelX)}
                y={svgCoord(dims.stripTop + 11.5)}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={band.fontSize}
                fontWeight={600}
                letterSpacing={band.fontSize < 10 ? "-0.02em" : undefined}
                fontFamily={FONT}
                fill="#374151"
              >
                {band.chrom}
              </text>
            ) : null,
          )}
        </g>
      ) : (
        <g>
          <rect
            x={dims.left + 0.5}
            y={dims.stripTop + 0.5}
            width={dims.right - dims.left - 1}
            height={dims.stripHeight - 1}
            rx={2}
            fill="#f4f5f8"
            stroke="#e2e4e8"
            strokeWidth={1}
          />
          {ticks.ticks
            .filter((tick) => tick.x > dims.left + 40 && tick.x < dims.right - 20)
            .map((tick) => (
              <text key={tick.label} x={svgCoord(tick.x)} y={svgCoord(dims.stripTop + 11.5)} textAnchor="middle" dominantBaseline="middle" fontSize={11} fontWeight={600} fontFamily={FONT} fill="#374151">
                {tick.label}
              </text>
            ))}
          <text x={dims.left + 6} y={svgCoord(dims.stripTop + 11.5)} dominantBaseline="middle" fontSize={11} fontWeight={600} fontFamily={FONT} fill="#374151">
            chr{ticks.chrom}
          </text>
        </g>
      )}
    </svg>
  );
});

/**
 * The Manhattan plot: each peak's lead as a dot, gene names beside the
 * strongest, both threshold lines named, and a chromosome strip
 * underneath. The selected locus is highlighted in brand purple.
 *
 * What it draws it from is the real artifact, not sampled points. The ~3.8
 * million variants arrive pre-aggregated into position x significance TILES and
 * are painted as tiles on a canvas (dots at tile centres draw a visible grid
 * that is an artefact of the binning, not structure in the data). Everything
 * else -- leads, labels, thresholds, axes, the strip -- is an SVG laid
 * over the canvas, which is also what the PNG export rasterises, so the picture
 * on screen and the downloaded image are the same drawing. The selection and the
 * hover are a second SVG on top, which the export does not read.
 */
export const LocusPlot = memo(function LocusPlot({
  model,
  title,
  selectedId,
  zoom = null,
  lookup,
  exportRootId,
  ariaLabel,
  onSelect,
  onStep,
  onActivate,
  onLayout,
  interaction = false,
}: {
  model: ManhattanModel;
  title: string;
  selectedId: string | null;
  /** A chromosome name, or null (the default) for the whole genome. The page offers no control for it. */
  zoom?: string | null;
  /** The table's locus for a plotted variant. The hover card reads it in preference to the dot, so it agrees with the inspector. */
  lookup: (variantId: string) => Locus | undefined;
  exportRootId: string;
  ariaLabel: string;
  onSelect: (point: ManhattanPointModel, opener?: HTMLElement) => void;
  onStep: (action: StepAction) => void;
  onActivate: (opener?: HTMLElement) => void;
  /** The drawing's size, which the PNG export states as its render size. */
  onLayout: (layout: { width: number; height: number }) => void;
  /** An interaction analysis: its p-values and coefficients are labelled as interaction terms. */
  interaction?: boolean;
}) {
  const clipId = useId();
  const overlayClipId = `${clipId}-overlay`;
  const rootRef = useRef<HTMLDivElement>(null);
  const densityRef = useRef<HTMLCanvasElement>(null);
  const touchRef = useRef(false);
  const rectRef = useRef<{ left: number; top: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [hovered, setHovered] = useState<{ hit: Hit; view: readonly Hit[] } | null>(null);

  /* Measure the ROOT, never the padded wrapper around it: `clientWidth` counts
     padding, so the wrapper reads 16px wider than the box the drawing fills and
     the pointer events are measured in. The viewBox, the canvas size and the
     hit-test all rely on `dims.width` being that box's own width; measured one
     level up, the drawing was scaled down and shifted, the canvas sat off the
     axes, and a hover drifted up to 16px at the right edge.
     Before the first client paint, so a phone does not flash the wide plot's
     height and then shrink it. */
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const invalidateRect = () => {
      rectRef.current = null;
    };
    const measure = () => {
      rectRef.current = null;
      setWidth(Math.floor(root.clientWidth));
    };
    measure();
    window.addEventListener("scroll", invalidateRect, { passive: true, capture: true });
    window.addEventListener("resize", invalidateRect, { passive: true });

    let observer: ResizeObserver | null = null;
    let rafId: number | null = null;
    let pending = false;
    if (typeof ResizeObserver !== "undefined") {
      // Leading + trailing rAF throttle: single resize events apply immediately
      // while continuous drag-resizes repaint at most once per animation frame.
      observer = new ResizeObserver(() => {
        rectRef.current = null;
        if (rafId === null) {
          setWidth(Math.floor(root.clientWidth));
          if (typeof window.requestAnimationFrame === "function") {
            rafId = window.requestAnimationFrame(() => {
              rafId = null;
              if (pending) {
                pending = false;
                setWidth(Math.floor(root.clientWidth));
              }
            });
          }
        } else {
          pending = true;
        }
      });
      observer.observe(root);
    }
    return () => {
      if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      observer?.disconnect();
      window.removeEventListener("scroll", invalidateRect, true);
      window.removeEventListener("resize", invalidateRect);
    };
  }, []);

  // WCAG 1.4.13: hover tooltip must be dismissible via Escape without moving the pointer.
  const hasHover = hovered !== null;
  useEffect(() => {
    if (!hasHover) return;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setHovered(null);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [hasHover]);

  const dims = useMemo(() => plotDims(width || 1200), [width]);
  const frame = useMemo(() => plotFrame(dims), [dims]);
  const zoomBand = useMemo(() => model.bands.find((band) => band.chrom === zoom) ?? null, [model.bands, zoom]);
  const viewport = useMemo(() => viewportFor(model.frame, zoomBand), [model.frame, zoomBand]);
  const projection = useMemo(() => projectViewport(viewport, frame), [viewport, frame]);
  const ticks = useMemo(() => xTicksForViewport(viewport, model.bands, projection), [viewport, model.bands, projection]);

  useEffect(() => {
    if (width > 0) onLayout({ width: dims.width, height: dims.height });
  }, [width, dims.width, dims.height, onLayout]);

  /* Decoded once per artifact. `model` is a fresh object on every server
     response, and so are its `bands`, `scale` and `parameters`: keyed on those
     identities the ~25 ms layer was rebuilt on every response, even one that
     only changed `focus`. So the memo is keyed on the packed string and on the
     VALUES the build reads, which are the same for the same artifact. */
  const layerKey = useMemo(
    () => densityLayerKey({ bands: model.bands, scale: model.scale, parameters: model.parameters }),
    [model.bands, model.scale, model.parameters],
  );
  const layer = useMemo(
    () => {
      // Parity-balanced alpha remap inline during packed decode so sparse odd/even bins
      // both meet WCAG 1.4.11 and match visual weight with zero extra array copy.
      const parities = model.bands.map((band, index) => bandParityOf(band.chrom, index));
      const density = buildDensityLayerFromPacked(
        model.densityPacked,
        model.bands,
        model.scale,
        model.parameters,
        (bandIdx, rawAlpha) => DENSITY_ALPHA_LUT[parities[bandIdx] ?? (bandIdx & 1)][rawAlpha],
      );
      return {
        ...density,
        colors: parities.map((parity) => CHROMOSOME_TONES[parity]),
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `layerKey` stands for `model.bands`, `model.scale` and `model.parameters` (new objects on every response)
    [model.densityPacked, layerKey],
  );

  const bandIndex = useMemo(() => new Map(model.bands.map((band, index) => [band.chrom, index])), [model.bands]);
  const bandTones = useMemo(() => model.bands.map((band, index) => toneOf(band.chrom, index)), [model.bands]);
  const bandsRef = useRef(model.bands);
  bandsRef.current = model.bands;

  useEffect(() => {
    const canvas = densityRef.current;
    if (!canvas || width === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const backingWidth = Math.round(dims.width * dpr);
    const backingHeight = Math.round(dims.height * dpr);
    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    const context = canvas.getContext("2d");
    if (!context) return;
    const clip = { left: dims.left, right: dims.right, top: dims.top, bottom: dims.bottom };
    paintDensityLayer(
      context,
      layer,
      {
        width: dims.width,
        height: dims.height,
        devicePixelRatio: dpr,
        projection,
        cull: viewport,
        clip,
      },
    );
    if (model.summaryBins && model.summaryBins.length > 0) {
      paintSummaryBins(context, model.summaryBins, bandsRef.current, bandIndex, model.scale, projection, viewport, clip, dpr);
    }
  }, [layer, dims, width, projection, viewport, model.summaryBins, model.scale, bandIndex]);

  const screen = useMemo(
    () =>
      model.points
        .filter((point) => point.x >= viewport.x0 && point.x <= viewport.x1)
        .map((point) => ({ point, x: projection.x(point.x), y: projection.y(point.y) })),
    [model.points, viewport, projection],
  );
  const pointIndex = useMemo(() => buildPlacedIndex(screen, frame), [screen, frame]);
  const leads = useMemo(() => screen.filter((entry) => entry.point.isPeak), [screen]);
  const others = useMemo(() => screen.filter((entry) => !entry.point.isPeak), [screen]);
  const selected = useMemo(
    () => (selectedId === null ? null : screen.find((entry) => entry.point.variantId === selectedId) ?? null),
    [selectedId, screen],
  );

  const candidateY = projection.y(yOfQ(model.scale, CANDIDATE_Q));
  const significanceY = projection.y(yOfQ(model.scale, model.threshold.q));
  const breakMidY = model.axisBreak.active ? projection.y(model.axisBreak.y) : null;
  const breakTopY = model.axisBreak.active ? projection.y(model.scale.breakY - model.scale.gap) : null;
  const breakBottomY = model.axisBreak.active ? projection.y(model.scale.breakY + model.scale.gap) : null;

  const selectedX = selected?.x ?? null;
  const selectedY = selected?.y ?? null;

  const rankedLabels = useMemo(() => {
    const poolSize = LABEL_LIMIT * 4;
    const sortedLeads = [...leads]
      .filter((entry) => entry.y >= dims.top)
      .sort((a, b) => Number(b.point.isGenomeWideSignificant) - Number(a.point.isGenomeWideSignificant) || a.y - b.y);

    const seenGenes = new Set<string>();
    const ranked: LabelCandidate[] = [];
    for (const entry of sortedLeads) {
      if (ranked.length >= poolSize) break;
      const gene = entry.point.geneName?.split(",")[0]?.trim() || lookup(entry.point.variantId)?.genes[0]?.trim();
      if (!gene) continue;
      const geneKey = gene.toUpperCase();
      if (seenGenes.has(geneKey)) continue;
      seenGenes.add(geneKey);
      const idx = bandIndex.get(entry.point.chrom);
      const band = idx !== undefined ? model.bands[idx] : undefined;
      const chromBounds: readonly [number, number] | undefined = band
        ? [Math.max(dims.left, projection.x(band.x0)), Math.min(dims.right, projection.x(band.x1))]
        : undefined;
      ranked.push(chromBounds ? { x: entry.x, y: entry.y, text: gene, chromBounds } : { x: entry.x, y: entry.y, text: gene });
    }
    return ranked;
  }, [leads, dims.top, dims.left, dims.right, lookup, bandIndex, model.bands, projection]);

  // Avoid both leads and non-lead stacked LD tower variants above CANDIDATE_Q.
  // Memoized independently of selection so arrow-key navigation never reallocates it.
  const obstacleDots = useMemo(
    () =>
      screen
        .filter((entry) => entry.point.isPeak || entry.point.q >= CANDIDATE_Q)
        .map(({ x, y }) => ({ x, y })),
    [screen],
  );

  const labelAvoidY = useMemo(
    () => (breakMidY !== null ? [significanceY, candidateY, breakMidY] : [significanceY, candidateY]),
    [significanceY, candidateY, breakMidY],
  );

  const labelAvoidBoxes = useMemo(
    () => [
      {
        x0: dims.right - 3 - THRESHOLD_BADGE_WIDTH.genomeWide,
        x1: dims.right - 3,
        y0: significanceY - 15,
        y1: significanceY - 1,
      },
      {
        x0: dims.right - 3 - THRESHOLD_BADGE_WIDTH.candidate,
        x1: dims.right - 3,
        y0: candidateY + 1.5,
        y1: candidateY + 15.5,
      },
      ...(breakTopY !== null && breakBottomY !== null
        ? [
            {
              x0: dims.right - 92,
              x1: dims.right - 4,
              y0: Math.min(breakTopY, breakBottomY) - 2,
              y1: Math.max(breakTopY, breakBottomY) + 2,
            },
          ]
        : []),
    ],
    [dims.right, significanceY, candidateY, breakTopY, breakBottomY],
  );

  const labels = useMemo(() => {
    const limit = dims.compact ? COMPACT_LABEL_LIMIT : LABEL_LIMIT;
    return placeLabels(rankedLabels, { left: dims.left, right: dims.right, top: dims.top }, limit, {
      avoidY: labelAvoidY,
      dots: obstacleDots,
      avoidBoxes: labelAvoidBoxes,
      selectedDot: selectedX !== null && selectedY !== null ? { x: selectedX, y: selectedY } : null,
    });
  }, [
    rankedLabels,
    obstacleDots,
    labelAvoidY,
    labelAvoidBoxes,
    dims.left,
    dims.right,
    dims.top,
    dims.compact,
    selectedX,
    selectedY,
  ]);

  /* A hit carries the x/y it was found at. `screen` is rebuilt whenever the zoom,
     the plot's size or the model's points change, so a hit taken against an older
     one points at where its dot USED to be (or at a dot no longer drawn): it is
     ignored here, and the next pointer move replaces it. */
  const hover = hovered !== null && hovered.view === screen ? hovered : null;
  const hoverLocus = hover ? lookup(hover.hit.point.variantId) : undefined;

  const readRootRect = (target: Element, preferCache: boolean): { left: number; top: number } => {
    if (preferCache && rectRef.current !== null) return rectRef.current;
    const box = target.getBoundingClientRect();
    const next = { left: box.left, top: box.top };
    rectRef.current = next;
    return next;
  };

  const aim = (event: { clientX: number; clientY: number; currentTarget: Element }, preferCache: boolean): Hit | null => {
    /* The pointer is in the root's own box and the points are in viewBox units;
       they are the same units only because the viewBox is exactly the size that
       was measured off this element (see the layout effect). */
    const box = readRootRect(event.currentTarget, preferCache);
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const touch = touchRef.current;
    return nearestPointInIndex(pointIndex, x, y, touch ? 26 : 14);
  };

  const onPointerEnter = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    rectRef.current = { left: box.left, top: box.top };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    touchRef.current = false;
    const aimed = aim(event, true);
    // The same target keeps its entry only within the same view: after a zoom or a
    // resize the entry is stale, and moving back onto that lead must replace it.
    setHovered((current) =>
      aimed === null ? null
        : current?.view === screen &&
            current.hit.point.variantId === aimed.point.variantId
          ? current
          : { hit: aimed, view: screen },
    );
  };
  const onPointerLeave = () => {
    rectRef.current = null;
    setHovered(null);
  };
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const aimed = aim(event, false);
    if (aimed) onSelect(aimed.point, event.currentTarget);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape" && hovered !== null) {
      event.preventDefault();
      setHovered(null);
      return;
    }
    const action: StepAction | null =
      event.key === "ArrowRight" ? "next" : event.key === "ArrowLeft" ? "previous" : event.key === "Home" ? "first" : event.key === "End" ? "last" : null;
    if (action) {
      event.preventDefault();
      onStep(action);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onActivate(event.currentTarget);
    }
  };

  /* The model's own stops when the axis is broken (they tick each segment); on a
     plain axis, a finer set (0, 5, 10, ...) than the model's four-stop default. */
  const gridTicks = useMemo(() => {
    const yTicks = model.scale.active ? model.yTicks : ticksForWindow(model.scale, 0, model.scale.maxQ, 5);
    return thinTicks(
      yTicks,
      model.scale,
      16,
      (tick) => projection.y(tick.y),
      (y) => !(y < dims.top - 1 || y > dims.bottom + 1),
    );
  }, [model.scale, model.yTicks, projection, dims.top, dims.bottom]);

  const thresholdLines = useMemo<readonly ThresholdLine[]>(
    () => [
      {
        key: "candidate",
        y: candidateY,
        style: THRESHOLD_STYLES.candidate,
        parts: THRESHOLD_PARTS.candidate,
        badgeWidth: THRESHOLD_BADGE_WIDTH.candidate,
        below: true,
      },
      {
        key: "genome-wide",
        y: significanceY,
        style: THRESHOLD_STYLES.genomeWide,
        parts: THRESHOLD_PARTS.genomeWide,
        badgeWidth: THRESHOLD_BADGE_WIDTH.genomeWide,
        below: false,
      },
    ],
    [candidateY, significanceY],
  );

  /* Collision-based label placement so narrow chromosomes (19-22, X) keep crisp
     numbers whenever neighbouring labels leave room, clamping labels inside
     [dims.left, dims.right] and anchoring the terminal chromosome (e.g. "22")
     so autosome-only desktop viewports never lose their right-edge tick. */
  const chromosomeStrip = useMemo(() => {
    if (ticks.mode !== "chromosome") return [];
    const entries = model.bands.flatMap((band, index) => {
      const x0 = Math.max(dims.left, projection.x(band.x0));
      const x1 = Math.min(dims.right, projection.x(band.x1));
      if (x1 <= x0) return [];
      const wide = x1 - x0;
      const cx = x0 + wide / 2;
      const fontSize = wide < 14 ? 9 : wide < 18 ? 9.5 : wide < 24 ? 10.5 : 11;
      const labelWidth = band.chrom.length * (fontSize * 0.56) + 1.5;
      const labelX = Math.max(dims.left + labelWidth / 2, Math.min(dims.right - labelWidth / 2, cx));
      const left = labelX - labelWidth / 2;
      const right = labelX + labelWidth / 2;
      return [{
        chrom: band.chrom,
        parity: bandParityOf(band.chrom, index),
        x0,
        wide,
        labelX,
        fontSize,
        left,
        right,
        showLabel: false,
      }];
    });
    let lastShownIndex = -1;
    let lastLabelRight = -Infinity;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const isLast = i === entries.length - 1;
      if (entry.wide >= 6 && entry.left >= lastLabelRight + 1.5) {
        entry.showLabel = true;
        lastLabelRight = entry.right;
        lastShownIndex = i;
      } else if (isLast && entry.wide >= 6) {
        if (lastShownIndex >= 0 && entry.left < lastLabelRight + 1.5) {
          entries[lastShownIndex].showLabel = false;
        }
        entry.showLabel = true;
      }
    }
    return entries;
  }, [ticks.mode, model.bands, dims.left, dims.right, projection]);

  return (
    /* Padding only. It is deliberately OUTSIDE the measured box. */
    <div className="px-2 pt-1.5">
      <div
        ref={rootRef}
        id={exportRootId}
        data-plot-root=""
        role={interaction ? "img" : "region"}
        aria-roledescription={interaction ? "interactive interaction Manhattan plot" : "interactive Manhattan plot"}
        tabIndex={0}
        aria-label={ariaLabel}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => { touchRef.current = event.pointerType === "touch"; }}
        onPointerEnter={onPointerEnter}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onClick={onClick}
        className={`relative h-[296px] sm:h-[380px] ${hover ? "cursor-pointer" : "cursor-default"} rounded-[4px] bg-white focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199] focus-visible:ring-offset-2`}
        // Responsive CSS classes hold 296px (<640px) / 380px (>=640px) on SSR for 0px mobile CLS;
        // once measured, inline height keeps narrow desktop containers pixel-locked to `dims.height`.
        // `pinch-zoom` stays allowed: `pan-y` alone stops a reader zooming the plot in (WCAG 1.4.4).
        style={width > 0 ? { height: dims.height, touchAction: "pan-y pinch-zoom" } : { touchAction: "pan-y pinch-zoom" }}
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {/* The canvas must be the FIRST canvas and the main svg the FIRST svg in
              this root: `canvasPngExportAction` takes `querySelector` of each. */}
          <canvas ref={densityRef} aria-hidden="true" className="absolute left-0 top-0 h-full w-full" />
          <ManhattanStaticSvg
            clipId={clipId}
            title={title}
            dims={dims}
            zoomBand={zoomBand}
            bands={model.bands}
            bandIndex={bandIndex}
            bandTones={bandTones}
            projection={projection}
            gridTicks={gridTicks}
            thresholdLines={thresholdLines}
            axisBreak={model.axisBreak}
            breakTopY={breakTopY}
            breakBottomY={breakBottomY}
            breakMidY={breakMidY}
            interaction={interaction}
            others={others}
            leads={leads}
            labels={labels}
            ticks={ticks}
            chromosomeStrip={chromosomeStrip}
          />
        {/* Interaction layer: the selection and the hover. A SECOND svg, after the
            export one, so neither ever repaints the drawing the PNG captures. */}
        <svg aria-hidden="true" viewBox={`0 0 ${dims.width} ${dims.height}`} className="pointer-events-none absolute left-0 top-0 h-full w-full">
          <defs>
            <clipPath id={overlayClipId}>
              <rect x={dims.left} y={dims.top} width={dims.right - dims.left} height={dims.bottom - dims.top} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${overlayClipId})`}>
            <PlotMarks
              hover={
                hover
                  ? {
                      hit: hover.hit,
                      hitTone: toneOf(hover.hit.point.chrom, bandIndex.get(hover.hit.point.chrom) ?? 0),
                    }
                  : null
              }
              selected={selected}
            />
          </g>
        </svg>
        </div>
        {/* A selection the plot does not draw (filtered out, not retained, or off
            the zoomed chromosome) would otherwise leave the plot looking as though
            nothing were selected. Outside both svgs, so it is not in the PNG; in
            the strip above the plot's frame, so it covers no data while still
            letting hover expose its explanation tooltip. */}
        {selectedId !== null && selected === null ? (
          <div
            title={zoomBand ? "It is hidden by the plot's filters or is outside the zoomed chromosome." : "It is hidden by the plot's filters."}
            className="absolute right-2.5 top-0.5 max-w-[calc(100%-96px)] rounded-[6px] border border-[#e2e4e8] bg-white/90 px-2 py-px text-xs leading-4 text-[#4b5563]"
          >
            Selected locus is not drawn here
          </div>
        ) : null}
      {hover ? <PlotTooltip hit={hover.hit} locus={hoverLocus} width={dims.width} height={dims.height} interaction={interaction} /> : null}
      </div>
    </div>
  );
});
