"use client";

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { GENOME_WIDE_P_VALUE } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type {
  QqFrame,
  QqModel,
  QqPlotPoint,
  QqProjection,
  QqSeriesModel,
} from "@/features/visualizations-next/phenotype/qq/contracts";
import {
  QqContextStrip,
  QqLandmarkNavigator,
  QqProjectionControl,
  QqReadout,
  QqReferenceLegend,
  QqSeriesControl,
} from "@/features/visualizations-next/phenotype/qq/qq-chrome";
import {
  MATERIAL_EXCESS_Q,
  bandExcess,
  displayExcess,
  excessPhrase,
  qqLandmarkAbsences,
  qqLandmarks,
  samplingGapAt,
} from "@/features/visualizations-next/phenotype/qq/qq-series";
import {
  bandFitAvailable,
  bandFitCeiling,
  describeQqViewport,
  expectedOfX,
  qqReadoutAt,
  qqScale,
  qqTicks,
  rankAxisStops,
  rankOfExpected,
  valueOfY,
  viewportForBandFit,
  viewportForFocusPoint,
  viewportForPoint,
  viewportForTopRanks,
  visibleEpsilonQ,
  xOfExpected,
  yOfValue,
} from "@/features/visualizations-next/phenotype/qq/qq-viewport";
import { cancelFrame, requestFrame } from "@/features/visualizations-next/animation-frame";
import { ClipRegion } from "@/features/visualizations-next/components/clip-region";
import { PlotControlButton } from "@/features/visualizations-next/components/plot-control-button";
import {
  buildPointIndex,
  clampViewport,
  fullViewport,
  isFullViewport,
  panViewport,
  partitionByViewport,
  pickPoint,
  projectViewport,
  zoomViewport,
  type PlotViewport,
} from "@/features/visualizations-next/plot-viewport";
import { GENOME_WIDE_Q } from "@/lib/constants";
import { cn, focusRing, preferredScrollBehavior } from "@/lib/utils";

/**
 * THE QQ PLOT.
 *
 * ONE SERIES PER PANEL, against its own null. The artifact does not supply four
 * stratum curves to be laid over the all-MAF one -- it supplies five
 * independent quantile plots, each with its own expected quantiles against its
 * own record count and its own Beta bounds (verified by recomputation; see
 * `qq-model.ts`). Drawing them together produced the state this replaces:
 * measured on a strong-locus trait, below expected ~3.5 all five fuse into a single
 * dark rope carrying ~80% of the marks, 89.7% of marks have a neighbour within
 * 2 rendered CSS px, and the layers occlude each other MUTUALLY at ~70% each
 * way -- so z-order chose which series lost and recovered nothing. It also
 * forced the chart to print a caveat saying the one drawn band did not apply to
 * four fifths of the marks under it.
 *
 * Three layers, and the split is not tidiness:
 *
 *   svg #1   background, λ line, rank axis, gridlines, band, marks, identity,
 *            threshold, edge markers, axes.
 *            THE EXPORT READS THIS ONE via `root.querySelector("svg")`, and
 *            `preflightSvgExport` asserts its viewBox equals the declared
 *            1200x680 render metadata. Zoom therefore transforms COORDINATES;
 *            it never touches the viewBox. `"qq"` is in
 *            `VECTOR_EXPORT_FAMILIES`, so the marks must stay real SVG children
 *            of it -- a canvas layer would make "Chart SVG" emit axes with no
 *            data, silently.
 *   svg #2   crosshair, hover ring, brush, selection halo, and the ONE
 *            transparent rect that receives every pointer event.
 *   html     readout card, controls, landmarks, legend.
 *
 * NO `lucide-react` ANYWHERE IN THIS FILE. Every icon renders an `<svg>`, and
 * one above the plot hands the exporter a 16x16 glyph instead of the chart.
 */

/** Generous on purpose: the drawn mark is 2.4 CSS px and a 2 px target is a miss. */
const PICK_RADIUS = 14;
/** A finger is not a cursor, and `pickPoint` already takes the radius. */
const TOUCH_PICK_RADIUS = 28;
const DRAG_THRESHOLD = 4;
const ZOOM_STEP = 1.6;
const WHEEL_ZOOM_SENSITIVITY = 0.0022;
/** How many off-window ranks to mark before collapsing to a count. */
const EDGE_MARKER_LIMIT = 24;
/** The preset window, expressed as a rank the artifact actually defines. */
const TOP_RANKS = 100;
const SVG_FONT_FAMILY = "Geist, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const LABEL_HALO = {
  paintOrder: "stroke" as const,
  stroke: "#ffffff",
  strokeWidth: 3.5,
  strokeLinejoin: "round" as const,
};

type Brush = { fromX: number; fromY: number; toX: number; toY: number; axes: "x" | "both" };

type Positioned = QqPlotPoint & { y: number };

type Hover = {
  point: Positioned | null;
  cursor: ReturnType<typeof qqReadoutAt>;
  screenX: number;
  screenY: number;
};

export type QqOffRange = { above: number; below: number; left: number; right: number };

type QqEdgeMarker = { id: string; x: number; significant: boolean };

type StaticQqChartSvgProps = Readonly<{
  frame: QqFrame;
  panel: { x: number; y: number; width: number; height: number };
  trait: string;
  ancestryLabel: string;
  series: QqSeriesModel;
  projection: QqProjection;
  confidence: number;
  lambdaLine: string;
  projectionSentence: string;
  rankStops: ReturnType<typeof rankAxisStops>;
  ticks: ReturnType<typeof qqTicks>;
  scale: ReturnType<typeof qqScale>;
  projected: ReturnType<typeof projectViewport>;
  envelopePoints: string;
  visiblePoints: readonly Positioned[];
  aboveCount: number;
  belowCount: number;
  aboveMarkers: readonly QqEdgeMarker[];
  belowMarkers: readonly QqEdgeMarker[];
  aboveHasSignificant: boolean;
  selectedId: string | null;
  identity: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    visible: boolean;
    labelAnchor: "start" | "end";
    labelX: number;
    labelY: number;
  };
  threshold: { x1: number; y1: number; x2: number; y2: number } | null;
  thresholdLabel: { x: number; y: number; anchor: "start" | "end" } | null;
}>;

/**
 * Static plot layer (svg #1 — the vector export surface).
 *
 * Isolated under `React.memo` so 60Hz pointer-move hover, brushing, and
 * table-row linked highlights only re-render the lightweight overlay (svg #2)
 * without reconciling 345+ SVG mark circles or recalculating geometry.
 */
const StaticQqChartSvg = memo(function StaticQqChartSvg({
  frame,
  panel,
  trait,
  ancestryLabel,
  series,
  projection,
  confidence,
  lambdaLine,
  projectionSentence,
  rankStops,
  ticks,
  scale,
  projected,
  envelopePoints,
  visiblePoints,
  aboveCount,
  belowCount,
  aboveMarkers,
  belowMarkers,
  aboveHasSignificant,
  selectedId,
  identity,
  threshold,
  thresholdLabel,
}: StaticQqChartSvgProps) {
  return (
    <svg
      role="img"
      aria-label={`QQ plot for ${trait}, ${ancestryLabel}, ${series.label}`}
      viewBox={`0 0 ${frame.width} ${frame.height}`}
      className="pointer-events-none absolute inset-0 h-full w-full"
      preserveAspectRatio="xMidYMid meet"
    >
      {/* A DIRECT child: `svg-export.ts` reads `:scope > title` and
          paints it as the exported image's headline. */}
      <title>
        {`QQ plot for ${trait}, ${ancestryLabel} — ${series.label}, ${projection === "quantile" ? "observed quantiles" : "deviation from expected"}`}
      </title>
      <desc>
        {`${series.label} ranked against its own record count of ${series.count.toLocaleString("en-US")}. ${
          series.curve
            ? `${projectionSentence} The shaded band is the supplied ${(confidence * 100).toFixed(0)}% pointwise interval for this series.`
            : "Too few sampled ranks for a quantile curve, so no reference line and no interval are drawn."
        } ${series.stats.drawnRanks.toLocaleString("en-US")} of ${series.count.toLocaleString("en-US")} ranks are drawn, log-sampled.`}
      </desc>

      {/* THE WHOLE FRAME, not just the panel. The panel rect alone left
          the axis gutters transparent in the downloaded SVG, so every
          tick label, both axis titles and the λ line -- all painted in
          a near-black `currentColor` -- vanished on any ground that was
          not white. The PNG path fills white itself; the SVG had
          nothing. */}
      <rect x={0} y={0} width={frame.width} height={frame.height} fill="#ffffff" />
      <rect x={panel.x} y={panel.y} width={panel.width} height={panel.height} fill="white" />

      <g data-layer="genomic-control" data-slot="qq-lambda">
        <text x={frame.right} y={20} textAnchor="end" fontFamily={SVG_FONT_FAMILY} fontSize="10.5" fontWeight="500" fill="#4b5563">
          {lambdaLine}
        </text>
      </g>

      {/* THE RANK AXIS. `expected_q = log10(N) − log10(rank − 0.5)`
          holds to 8.9e-16 across this release, so the expected axis IS
          a log-rank axis and these stops are exact. It makes the
          log-sampling a visible property of the geometry rather than a
          prose claim under the plot. */}
      {series.curve ? (
        <g data-layer="qq-rank-axis">
          {/* On the λ row, LEFT-anchored. At y=34 it sat 8 units from a
              decade label centred on `frame.left` -- and the leftmost
              decade is at `frame.left` whenever the window reaches the
              series' own count, which is the default view. */}
          <text x={frame.left} y={20} textAnchor="start" fontFamily={SVG_FONT_FAMILY} fontSize="10.5" fontWeight="500" fill="#4b5563">
            {series.kind === "all-maf" ? "Rank" : "Rank in band"}
          </text>
          {rankStops.map((stop) => {
            const x = projected.x(stop.x);
            if (x < frame.left || x > frame.right) return null;
            return (
              <g key={stop.rank}>
                <line x1={x} y1={44} x2={x} y2={frame.top} stroke="#cbd5e1" strokeWidth="1" />
                <text x={x} y={35} textAnchor="middle" fontFamily={SVG_FONT_FAMILY} fontSize="10.5" fill="#4b5563">
                  {stop.label}
                </text>
              </g>
            );
          })}
        </g>
      ) : (
        <text data-slot="qq-sub-threshold" x={frame.left} y={34} textAnchor="start" fontFamily={SVG_FONT_FAMILY} fontSize="10.5" fontWeight="500" fill="#b45309">
          {`${series.stats.drawnRanks} sampled ranks — too few for a quantile curve; marks are shown as supplied`}
        </text>
      )}

      {/* Subtle gridlines matching PublicQqCard and LocusPlot. */}
      <g data-layer="qq-gridlines">
        {ticks.expected.map((tick) => {
          const x = projected.x(xOfExpected(scale, tick.value));
          if (x < frame.left || x > frame.right) return null;
          return (
            <line key={`gx-${tick.value}`} x1={x} y1={frame.top} x2={x} y2={frame.bottom}
              stroke="#eceef2" strokeWidth="1" />
          );
        })}
        {ticks.value.map((tick) => {
          const y = projected.y(yOfValue(scale, tick.value));
          if (y < frame.top || y > frame.bottom) return null;
          return (
            <line key={`gy-${tick.value}`} x1={frame.left} y1={y} x2={frame.right} y2={y}
              stroke="#eceef2" strokeWidth="1" />
          );
        })}
      </g>

      <ClipRegion rect={panel}>
        {series.curve ? (
          <polygon
            data-layer="series-confidence-envelope"
            points={envelopePoints}
            fill="#584199"
            opacity="0.12"
          />
        ) : null}

        <g data-layer="qq-marks">
          {visiblePoints.map((point) => {
            const selected = point.id === selectedId;
            return (
              <circle
                key={point.id}
                cx={projected.x(point.x)}
                cy={projected.y(point.y)}
                r={selected ? 5.5 : 3}
                fill={point.color}
                opacity={selected ? 1 : 0.92}
                stroke={selected ? "#2d1f5e" : undefined}
                strokeWidth={selected ? 1.6 : undefined}
              />
            );
          })}
        </g>

        {/* THE REFERENCE GOES AFTER THE MARKS, and now actually does.
            The identity line used to be emitted before the all-MAF
            layer, so 345 marks painted over the one thing the reader
            measures against while the comment claimed the opposite. */}
        {series.curve ? (
          <>
            <line
              data-layer="identity"
              x1={identity.x1}
              y1={identity.y1}
              x2={identity.x2}
              y2={identity.y2}
              stroke="#374151"
              strokeWidth="1.4"
              strokeDasharray="6 4"
            />
            {identity.visible ? (
              <text
                x={identity.labelX}
                y={identity.labelY}
                textAnchor={identity.labelAnchor}
                fontFamily={SVG_FONT_FAMILY}
                fontSize="10.5"
                fontWeight="500"
                fill="#374151"
                {...LABEL_HALO}
              >
                expected = observed
              </text>
            ) : null}
          </>
        ) : null}

        {threshold ? (
          <line
            data-layer="genome-wide-threshold"
            x1={threshold.x1}
            y1={threshold.y1}
            x2={threshold.x2}
            y2={threshold.y2}
            stroke="#b93842"
            strokeWidth="1.35"
            strokeDasharray="5 4"
            strokeOpacity="0.9"
          />
        ) : null}
      </ClipRegion>

      {/* ANCHORED TO THE LINE, not to the frame. */}
      {thresholdLabel ? (
        <text
          x={thresholdLabel.x}
          y={thresholdLabel.y}
          textAnchor={thresholdLabel.anchor}
          fontFamily={SVG_FONT_FAMILY}
          fontSize="10.5"
          fontWeight="600"
          fill="#b42318"
          {...LABEL_HALO}
        >
          p ≤ 5×10⁻⁸
        </text>
      ) : null}

      {/* OUTSIDE the clip: on the boundary itself these are cut in half
          by it. Ranks a y crop hides are MARKED, not silently dropped --
          "Fit to band" is only defensible if the reader can see that it
          moved the strongest results off the top. */}
      {aboveCount > 0 || belowCount > 0 ? (
        <g data-layer="off-range-markers">
          {aboveMarkers.map((marker) => (
            <path
              key={`above-${marker.id}`}
              d={`M${marker.x},${frame.top + 1} l4.5,7 l-9,0 Z`}
              fill={marker.significant ? "#b42318" : "#4b5563"}
            />
          ))}
          {belowMarkers.map((marker) => (
            <path
              key={`below-${marker.id}`}
              d={`M${marker.x},${frame.bottom - 1} l4.5,-7 l-9,0 Z`}
              fill={marker.significant ? "#b42318" : "#4b5563"}
            />
          ))}
          {aboveCount > 0 ? (
            <text
              x={frame.right - 4}
              y={frame.top + 20}
              textAnchor="end"
              fontFamily={SVG_FONT_FAMILY}
              fontSize="10.5"
              fontWeight="600"
              fill={aboveHasSignificant ? "#b42318" : "#475569"}
              {...LABEL_HALO}
            >
              {`▲ ${aboveCount.toLocaleString("en-US")} above this range`}
            </text>
          ) : null}
          {belowCount > 0 ? (
            <text
              x={frame.right - 4}
              y={frame.bottom - 8}
              textAnchor="end"
              fontFamily={SVG_FONT_FAMILY}
              fontSize="10.5"
              fontWeight="600"
              fill="#475569"
              {...LABEL_HALO}
            >
              {`▼ ${belowCount.toLocaleString("en-US")} below this range`}
            </text>
          ) : null}
        </g>
      ) : null}

      <rect
        x={panel.x}
        y={panel.y}
        width={panel.width}
        height={panel.height}
        fill="none"
        stroke="#d6dae2"
        strokeWidth="1"
      />

      <g data-layer="qq-axes">
        {ticks.expected.map((tick) => {
          const x = projected.x(xOfExpected(scale, tick.value));
          if (x < frame.left - 0.5 || x > frame.right + 0.5) return null;
          return (
            <g key={`tx-${tick.value}`}>
              <line x1={x} y1={frame.bottom} x2={x} y2={frame.bottom + 5} stroke="#9ca3af" strokeWidth="1" />
              <text x={x} y={frame.bottom + 19} textAnchor="middle" fontFamily={SVG_FONT_FAMILY} fontSize="11" fill="#4b5563">
                {tick.label}
              </text>
            </g>
          );
        })}
        {ticks.value.map((tick) => {
          const y = projected.y(yOfValue(scale, tick.value));
          if (y < frame.top - 0.5 || y > frame.bottom + 0.5) return null;
          if (projection === "quantile" && tick.value === 0) return null;
          return (
            <g key={`ty-${tick.value}`}>
              <line x1={frame.left - 5} y1={y} x2={frame.left} y2={y} stroke="#9ca3af" strokeWidth="1" />
              <text x={frame.left - 9} y={y + 3.5} textAnchor="end" fontFamily={SVG_FONT_FAMILY} fontSize="11" fill="#4b5563">
                {tick.label}
              </text>
            </g>
          );
        })}
      </g>

      <text
        x={(frame.left + frame.right) / 2}
        y={frame.height - 16}
        textAnchor="middle"
        fontFamily={SVG_FONT_FAMILY}
        fontSize="12"
        fontWeight="600"
        fill="#374151"
      >
        Expected −log₁₀(p)
      </text>
      <text
        transform={`translate(18 ${(frame.top + frame.bottom) / 2}) rotate(-90)`}
        textAnchor="middle"
        fontFamily={SVG_FONT_FAMILY}
        fontSize="12"
        fontWeight="600"
        fill="#374151"
      >
        {projection === "deviation" ? "Observed − expected −log₁₀(p)" : "Observed −log₁₀(p)"}
      </text>
    </svg>
  );
});

export const QqChart = memo(function QqChart({
  model,
  trait,
  ancestryLabel,
  seriesId,
  projection,
  selectedId = null,
  highlightedId = null,
  onSelect,
  onSeriesChange,
  onProjectionChange,
  onViewportChange,
  onOffRangeChange,
  onThresholdDrawnChange,
  focusSelectedRef,
}: {
  model: QqModel;
  trait: string;
  ancestryLabel: string;
  seriesId: string;
  projection: QqProjection;
  selectedId?: string | null;
  /** A rank the reader is pointing at SOMEWHERE ELSE -- currently a table row.
   *  Rung on the interaction layer, never on the exported svg. */
  highlightedId?: string | null;
  onSelect?: (point: QqPlotPoint, options?: { defer?: boolean }) => void;
  onSeriesChange: (id: string) => void;
  onProjectionChange: (projection: QqProjection) => void;
  /** Reports the visible window so an export taken while zoomed can state it. */
  onViewportChange?: (description: string) => void;
  /** Reports what the window excludes, for the same reason. */
  onOffRangeChange?: (counts: QqOffRange) => void;
  /** Reports whether the genome-wide threshold line is drawn in the active viewport. */
  onThresholdDrawnChange?: (drawn: boolean) => void;
  /** Imperative hook letting the workspace inspector centre the plot on the selected rank. */
  focusSelectedRef?: RefObject<(() => void) | null>;
}) {
  const frame = model.frame;
  const describeId = useId();
  const surfaceRef = useRef<SVGSVGElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const series: QqSeriesModel =
    model.series.find((candidate) => candidate.id === seriesId) ?? model.series[0];
  const scale = useMemo(() => qqScale(frame, series, projection), [frame, series, projection]);

  /**
   * y IS COMPUTED HERE, NOT BAKED IN THE MODEL.
   *
   * There are two vertical projections, so a model-side y would be a third
   * source of truth that the deviation view silently disagrees with. Everything
   * downstream -- `buildPointIndex`, `pickPoint`, `partitionByViewport`,
   * `projectViewport` -- is projection-agnostic and takes these as-is, so there
   * is ONE affine map and the hit test is never forked.
   */
  const positioned = useMemo<Positioned[]>(
    () =>
      series.points.map((point) => ({
        ...point,
        y: yOfValue(
          scale,
          projection === "deviation" ? point.observedQ - point.expectedQ : point.observedQ,
        ),
      })),
    [series.points, scale, projection],
  );

  /*
   * THE WINDOW, KEYED TO WHAT IT IS A WINDOW ONTO.
   *
   * A viewport is base-model pixels against one series' domains in one
   * projection. The domains are per series AND per artifact -- measured, y is
   * 34 / 2 / 8 / 8.5 / 34 across a strong-locus trait's five series and 34 / 12.5 /
   * 9.5 / 9.5 across the four traits -- so carrying a rectangle across a series,
   * projection, trait or ancestry change would leave the reader zoomed to a
   * quantile window that silently became a different one, with the status line
   * still naming the old one. Derived during render rather than in an effect, so
   * the stale window is never painted for a frame.
   */
  const viewKey = `${series.id}|${projection}|${series.domain.x}|${series.domain.y}|${trait}|${model.ancestry}`;
  const [view, setView] = useState(() => ({
    key: viewKey,
    viewport: fullViewport(frame),
    flown: selectedId,
  }));
  const viewport = view.key === viewKey ? view.viewport : fullViewport(frame);
  const projected = useMemo(() => projectViewport(viewport, frame), [viewport, frame]);
  const zoomed = !isFullViewport(viewport, frame);

  const [hover, setHover] = useState<Hover | null>(null);
  const [brush, setBrush] = useState<Brush | null>(null);
  const [isGesturing, setIsGesturing] = useState(false);
  const activeHover = view.key === viewKey ? hover : null;
  const activeBrush = view.key === viewKey ? brush : null;

  const insideViewport = useCallback(
    (point: { x: number; y: number }) =>
      point.x >= viewport.x0 && point.x <= viewport.x1 &&
      point.y >= viewport.y0 && point.y <= viewport.y1,
    [viewport],
  );

  /* A SELECTION MADE ELSEWHERE FLIES THE PLOT.
     The table, the evidence rail and the landmark chips all select by id, and a
     rank is a few pixels on a 1,104-unit axis -- selecting one that is off
     screen while zoomed used to leave the reader looking at an unchanged view.
     Reconciled during render beside the key, never in an effect. */
  if (view.key !== viewKey) {
    setView({ key: viewKey, viewport: fullViewport(frame), flown: selectedId });
    if (hover !== null) setHover(null);
    if (brush !== null) setBrush(null);
    if (isGesturing) setIsGesturing(false);
  } else if (view.flown !== selectedId) {
    const target = positioned.find((point) => point.id === selectedId);
    const fly = target && zoomed && !insideViewport(target);
    setView({
      key: viewKey,
      viewport: fly ? viewportForPoint(frame, viewport, target) : viewport,
      flown: selectedId,
    });
  }

  /* rAF-throttled: a pointermove can outpace a frame, and each one runs a hit
     test plus a React state write. */
  const pendingMove = useRef<{ x: number; y: number; touch: boolean } | null>(null);
  const moveFrame = useRef(0);
  const pendingBrush = useRef<Brush | null>(null);
  const brushFrame = useRef(0);
  const pendingPan = useRef<{ dx: number; dy: number } | null>(null);
  const panFrame = useRef(0);

  const cancelBrushFrame = useCallback(() => {
    pendingBrush.current = null;
    cancelFrame(brushFrame);
  }, []);

  const cancelPanFrame = useCallback(() => {
    pendingPan.current = null;
    cancelFrame(panFrame);
  }, []);

  /* Cancelling the QUEUED frame as well as clearing the state. `setHover(null)`
     alone left `pendingMove.current` holding the last in-frame position with a
     scheduled `flushMove` still to run, which re-opened the readout after the
     pointer had already left. */
  const closeHover = useCallback(() => {
    pendingMove.current = null;
    cancelFrame(moveFrame);
    setHover(null);
  }, []);

  const applyViewport = useCallback(
    (next: PlotViewport) => {
      setView((current) => ({ ...current, key: viewKey, viewport: clampViewport(next, frame) }));
      closeHover();
    },
    [closeHover, frame, viewKey],
  );
  const setViewport = useCallback(
    (update: (current: PlotViewport) => PlotViewport) => {
      setView((current) => ({
        ...current,
        key: viewKey,
        viewport: update(current.key === viewKey ? current.viewport : fullViewport(frame)),
      }));
    },
    [frame, viewKey],
  );

  const flushBrush = useCallback(() => {
    brushFrame.current = 0;
    const next = pendingBrush.current;
    pendingBrush.current = null;
    if (next) setBrush(next);
  }, []);

  const scheduleBrush = useCallback((next: Brush) => {
    pendingBrush.current = next;
    requestFrame(brushFrame, flushBrush);
  }, [flushBrush]);

  const flushPan = useCallback(() => {
    panFrame.current = 0;
    const delta = pendingPan.current;
    pendingPan.current = null;
    if (!delta) return;
    setViewport((current) => panViewport(current, frame, delta.dx, delta.dy));
  }, [frame, setViewport]);

  const schedulePan = useCallback((dx: number, dy: number) => {
    const prev = pendingPan.current;
    pendingPan.current = prev ? { dx: prev.dx + dx, dy: prev.dy + dy } : { dx, dy };
    requestFrame(panFrame, flushPan);
  }, [flushPan]);

  const pointIndex = useMemo(() => buildPointIndex(positioned, frame), [positioned, frame]);
  const partition = useMemo(() => partitionByViewport(positioned, viewport), [positioned, viewport]);
  const ticks = useMemo(() => qqTicks(scale, viewport), [scale, viewport]);
  const rankStops = useMemo(
    () => (series.curve ? rankAxisStops(scale, viewport, series.count) : []),
    [series.curve, series.count, scale, viewport],
  );

  const viewportLabel = useMemo(
    () => describeQqViewport(frame, scale, viewport, projection),
    [frame, scale, viewport, projection],
  );
  useEffect(() => {
    if (isGesturing) return;
    onViewportChange?.(viewportLabel);
  }, [isGesturing, viewportLabel, onViewportChange]);

  const above = partition.above.length;
  const below = partition.below.length;
  const { left: offLeft, right: offRight } = partition;
  /* Depends on the four NUMBERS, not on the object: a fresh object identity
     every render would re-report an unchanged window on every pointermove, and
     the workspace writes this straight into export metadata. Deferred during
     active pan/scrub gestures so the workspace doesn't rebuild exports at 120Hz. */
  useEffect(() => {
    if (isGesturing) return;
    onOffRangeChange?.({ above, below, left: offLeft, right: offRight });
  }, [isGesturing, above, below, offLeft, offRight, onOffRangeChange]);

  const flushMove = useCallback(() => {
    moveFrame.current = 0;
    const position = pendingMove.current;
    pendingMove.current = null;
    if (!position) return;
    const inside =
      position.x >= frame.left && position.x <= frame.right &&
      position.y >= frame.top && position.y <= frame.bottom;
    if (!inside) {
      setHover(null);
      return;
    }
    /* The index covers every rank in the series, so a pick can land on one the
       window has cropped away -- and svg #2 is NOT clipped, so its hover ring
       then paints outside the panel, on top of the axis, for a mark that is not
       on screen. Rejected here rather than by rebuilding the index per zoom:
       the index is base-space and built once. */
    const picked = pickPoint(
      pointIndex,
      projected,
      position.x,
      position.y,
      position.touch ? TOUCH_PICK_RADIUS : PICK_RADIUS,
    );
    setHover({
      point: picked && insideViewport(picked) ? picked : null,
      cursor: qqReadoutAt(
        scale,
        projection,
        series.count,
        projected.inverseX(position.x),
        projected.inverseY(position.y),
      ),
      screenX: position.x,
      screenY: position.y,
    });
  }, [frame, pointIndex, projected, scale, projection, series.count, insideViewport]);

  const scheduleMove = useCallback((x: number, y: number, touch: boolean) => {
    pendingMove.current = { x, y, touch };
    requestFrame(moveFrame, flushMove);
  }, [flushMove]);

  useEffect(() => () => {
    cancelFrame(moveFrame);
    cancelFrame(brushFrame);
    cancelFrame(panFrame);
  }, []);

  useEffect(() => {
    if (!hover) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeHover();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [hover, closeHover]);

  /* Cache the surface bounding box on pointerenter/pointerdown and invalidate
     on resize/scroll so 120Hz pointermove never triggers synchronous layout reads. */
  const surfaceRectRef = useRef<DOMRect | null>(null);
  const readSurfaceBounds = useCallback((refresh = false): DOMRect | null => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    if (refresh || surfaceRectRef.current === null) {
      const bounds = surface.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return null;
      surfaceRectRef.current = bounds;
    }
    return surfaceRectRef.current;
  }, []);

  useEffect(() => {
    const invalidate = () => {
      surfaceRectRef.current = null;
    };
    const surface = surfaceRef.current;
    let observer: ResizeObserver | null = null;
    if (surface && typeof ResizeObserver === "function") {
      observer = new ResizeObserver(invalidate);
      observer.observe(surface);
    }
    window.addEventListener("resize", invalidate, { passive: true });
    window.addEventListener("scroll", invalidate, { passive: true, capture: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", invalidate);
      window.removeEventListener("scroll", invalidate, true);
    };
  }, []);

  const toSurface = useCallback((clientX: number, clientY: number, refresh = false) => {
    const bounds = readSurfaceBounds(refresh);
    if (!bounds) return null;
    return {
      x: ((clientX - bounds.left) / bounds.width) * frame.width,
      y: ((clientY - bounds.top) / bounds.height) * frame.height,
    };
  }, [readSurfaceBounds, frame.width, frame.height]);

  const insidePanel = useCallback(
    (position: { x: number; y: number }) =>
      position.x >= frame.left && position.x <= frame.right &&
      position.y >= frame.top && position.y <= frame.bottom,
    [frame.left, frame.right, frame.top, frame.bottom],
  );

  const clampToPanel = useCallback(
    (position: { x: number; y: number }) => ({
      x: Math.min(frame.right, Math.max(frame.left, position.x)),
      y: Math.min(frame.bottom, Math.max(frame.top, position.y)),
    }),
    [frame.left, frame.right, frame.top, frame.bottom],
  );

  const gesture = useRef<
    | { kind: "idle" }
    | { kind: "press"; startX: number; startY: number; pointerId: number; shift: boolean; draggable: boolean }
    | { kind: "brush"; pointerId: number; bounds: Brush }
    | { kind: "pan"; lastX: number; lastY: number; pointerId: number }
  >({ kind: "idle" });

  useEffect(() => {
    pendingMove.current = null;
    cancelFrame(moveFrame);
    cancelBrushFrame();
    cancelPanFrame();
    gesture.current = { kind: "idle" };
  }, [viewKey, cancelBrushFrame, cancelPanFrame]);

  const onPointerEnter = () => {
    readSurfaceBounds(true);
  };

  const onPointerDown = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button !== 0) return;
    const position = toSurface(event.clientX, event.clientY, true);
    if (!position || !insidePanel(position)) return;
    /* Touch records the press so a TAP still selects, but never captures the
       pointer and never escalates to a drag: capturing would steal the gesture
       from the page's vertical scroll and from the horizontal scroll container
       this plot sits in below `md`. */
    if (event.pointerType !== "touch") event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = {
      kind: "press",
      startX: position.x,
      startY: position.y,
      pointerId: event.pointerId,
      shift: event.shiftKey,
      draggable: event.pointerType !== "touch",
    };
  };

  const onPointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    const position = toSurface(event.clientX, event.clientY);
    if (!position) return;
    const state = gesture.current;

    if (state.kind === "press") {
      if (Math.hypot(position.x - state.startX, position.y - state.startY) < DRAG_THRESHOLD) return;
      if (!state.draggable) {
        gesture.current = { kind: "idle" };
        return;
      }
      if (state.shift && zoomed) {
        gesture.current = { kind: "pan", lastX: position.x, lastY: position.y, pointerId: state.pointerId };
        closeHover();
        setIsGesturing(true);
      } else {
        const clamped = clampToPanel(position);
        const nextBrush: Brush = {
          fromX: state.startX,
          fromY: state.startY,
          toX: clamped.x,
          toY: clamped.y,
          axes: state.shift ? "both" : "x",
        };
        gesture.current = { kind: "brush", pointerId: state.pointerId, bounds: nextBrush };
        closeHover();
        scheduleBrush(nextBrush);
      }
      return;
    }
    if (state.kind === "brush") {
      const clamped = clampToPanel(position);
      const nextBrush: Brush = { ...state.bounds, toX: clamped.x, toY: clamped.y };
      gesture.current = { ...state, bounds: nextBrush };
      scheduleBrush(nextBrush);
      return;
    }
    if (state.kind === "pan") {
      const deltaX = (state.lastX - position.x) / projected.scaleX;
      const deltaY = (state.lastY - position.y) / projected.scaleY;
      gesture.current = { ...state, lastX: position.x, lastY: position.y };
      schedulePan(deltaX, deltaY);
      return;
    }
    scheduleMove(position.x, position.y, event.pointerType === "touch");
  };

  const endGesture = (event: ReactPointerEvent<SVGRectElement>) => {
    const state = gesture.current;
    gesture.current = { kind: "idle" };
    if (state.kind !== "idle" && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (state.kind === "pan") {
      cancelFrame(panFrame);
      flushPan();
      setIsGesturing(false);
      return;
    }
    if (state.kind === "brush") {
      const current = state.bounds;
      cancelBrushFrame();
      setBrush(null);
      /* X ONLY, unless the reader asked for a box.
         The `|dy| < DRAG_THRESHOLD` guard this replaces made a purely
         horizontal drag -- the most natural gesture on a QQ, whose interesting
         axis is expected -- a silent no-op. */
      if (Math.abs(current.toX - current.fromX) < DRAG_THRESHOLD) return;
      if (current.axes === "both" && Math.abs(current.toY - current.fromY) < DRAG_THRESHOLD) return;
      applyViewport({
        x0: projected.inverseX(Math.min(current.fromX, current.toX)),
        x1: projected.inverseX(Math.max(current.fromX, current.toX)),
        y0: current.axes === "both" ? projected.inverseY(Math.min(current.fromY, current.toY)) : viewport.y0,
        y1: current.axes === "both" ? projected.inverseY(Math.max(current.fromY, current.toY)) : viewport.y1,
      });
      return;
    }
    if (state.kind !== "press") return;
    const position = toSurface(event.clientX, event.clientY);
    if (!position || !insidePanel(position)) return;
    const touch = event.pointerType === "touch";
    const point = pickPoint(
      pointIndex,
      projected,
      position.x,
      position.y,
      touch ? TOUCH_PICK_RADIUS : PICK_RADIUS,
    );
    if (point && insideViewport(point)) onSelect?.(point);
    /* Touch produces no pointermove hover, so the tap has to open the readout
       itself or every number in it is mouse-only. */
    if (touch) scheduleMove(position.x, position.y, true);
  };

  const cancelGesture = (event: ReactPointerEvent<SVGRectElement>) => {
    const state = gesture.current;
    gesture.current = { kind: "idle" };
    if (state.kind !== "idle" && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (state.kind === "pan") {
      cancelPanFrame();
      setIsGesturing(false);
    }
    if (state.kind === "brush") {
      cancelBrushFrame();
      setBrush(null);
    }
  };

  /* A NATIVE wheel listener, not `onWheel`: React registers `wheel` passively,
     so `preventDefault` inside an `onWheel` prop is ignored and the page would
     scroll while the plot zoomed. */
  const wheelState = useRef({ viewport, projected, toSurface, applyViewport });
  useEffect(() => {
    wheelState.current = { viewport, projected, toSurface, applyViewport };
  });
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const handler = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const state = wheelState.current;
      const position = state.toSurface(event.clientX, event.clientY);
      if (!position) return;
      event.preventDefault();
      state.applyViewport(
        zoomViewport(state.viewport, frame, Math.exp(event.deltaY * WHEEL_ZOOM_SENSITIVITY), {
          x: state.projected.inverseX(position.x),
          y: state.projected.inverseY(position.y),
        }, event.shiftKey ? "both" : "x"),
      );
    };
    surface.addEventListener("wheel", handler, { passive: false });
    return () => surface.removeEventListener("wheel", handler);
  }, [frame]);

  /* Visually left-to-right along expected −log₁₀(p) so ArrowRight moves right
     and ArrowLeft moves left, matching Shift+Arrow panning and PublicQqCard. */
  const ordered = useMemo(
    () => [...positioned].sort((left, right) => left.expectedQ - right.expectedQ || right.rank - left.rank),
    [positioned],
  );
  const scrollToPoint = useCallback((point: Positioned, targetViewport: PlotViewport) => {
    const screenX = projectViewport(targetViewport, frame).x(point.x);
    scrollRef.current?.scrollTo?.({
      left: Math.max(0, (screenX / frame.width) * (scrollRef.current.scrollWidth ?? 0) - 200),
      behavior: preferredScrollBehavior(),
    });
  }, [frame]);

  const flyTo = useCallback((point: Positioned) => {
    const next = zoomed && !insideViewport(point) ? viewportForPoint(frame, viewport, point) : viewport;
    if (next !== viewport) applyViewport(next);
    scrollToPoint(point, next);
  }, [applyViewport, frame, insideViewport, scrollToPoint, viewport, zoomed]);

  /* Explicit zoom/re-centre for landmark chips and "Centre the view on this rank":
     always centres the view on the rank (zooming in from full range when needed,
     or re-centring an already-zoomed window even if the rank is near an edge). */
  const focusPoint = useCallback((point: Positioned) => {
    const next = viewportForFocusPoint(frame, viewport, point);
    setView((current) => ({ ...current, key: viewKey, viewport: next, flown: point.id }));
    closeHover();
    scrollToPoint(point, next);
  }, [closeHover, frame, scrollToPoint, viewKey, viewport]);

  const step = (direction: 1 | -1) => {
    if (ordered.length === 0) return;
    const current = ordered.findIndex((point) => point.id === selectedId);
    const next = current < 0
      ? (direction === 1 ? 0 : ordered.length - 1)
      : (current + direction + ordered.length) % ordered.length;
    const point = ordered[next];
    /* DEFERRED: `onSelect` reaches the URL, and a held arrow key at a ~30 Hz
       repeat would otherwise queue one RSC round trip per keypress. The mark
       moves now; the URL is written once the reader stops. */
    onSelect?.(point, { defer: true });
    flyTo(point);
  };

  const anchor = { x: (viewport.x0 + viewport.x1) / 2, y: (viewport.y0 + viewport.y1) / 2 };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const spanX = (viewport.x1 - viewport.x0) * 0.2;
    const spanY = (viewport.y1 - viewport.y0) * 0.2;
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        if (event.shiftKey) applyViewport(panViewport(viewport, frame, spanX, 0));
        else step(1);
        return;
      case "ArrowLeft":
        event.preventDefault();
        if (event.shiftKey) applyViewport(panViewport(viewport, frame, -spanX, 0));
        else step(-1);
        return;
      case "ArrowUp":
        if (!event.shiftKey) return;
        event.preventDefault();
        applyViewport(panViewport(viewport, frame, 0, -spanY));
        return;
      case "ArrowDown":
        if (!event.shiftKey) return;
        event.preventDefault();
        applyViewport(panViewport(viewport, frame, 0, spanY));
        return;
      case "+":
      case "=":
        event.preventDefault();
        applyViewport(zoomViewport(viewport, frame, 1 / ZOOM_STEP, anchor, event.shiftKey ? "both" : "x"));
        return;
      case "-":
      case "_":
        event.preventDefault();
        applyViewport(zoomViewport(viewport, frame, ZOOM_STEP, anchor, event.shiftKey ? "both" : "x"));
        return;
      case "0":
      case "Escape":
        event.preventDefault();
        applyViewport(fullViewport(frame));
        return;
      default:
    }
  };

  const selectedPoint = useMemo(
    () => positioned.find((point) => point.id === selectedId) ?? null,
    [positioned, selectedId],
  );
  useEffect(() => {
    if (!focusSelectedRef) return;
    focusSelectedRef.current = () => {
      if (selectedPoint) focusPoint(selectedPoint);
    };
    return () => {
      focusSelectedRef.current = null;
    };
  }, [focusSelectedRef, focusPoint, selectedPoint]);
  /* Suppressed while the pointer is over a mark: the two would draw the same
     ring twice, and the pointer's own is the one the reader is driving. */
  const highlightedPoint = useMemo(
    () => (activeHover?.point || !highlightedId
      ? null
      : positioned.find((point) => point.id === highlightedId) ?? null),
    [positioned, highlightedId, activeHover?.point],
  );

  const landmarks = useMemo(() => qqLandmarks(series), [series]);
  const absences = useMemo(() => qqLandmarkAbsences(series), [series]);

  const epsilon = visibleEpsilonQ(scale, viewport);
  const hoverExcess = activeHover?.point ? displayExcess(bandExcess(activeHover.point)) : 0;
  const hoverGap = activeHover && !activeHover.point && series.curve
    ? samplingGapAt(series.sortedRanks, activeHover.cursor.rank)
    : null;

  const readoutStyle: CSSProperties | null = activeHover
    ? {
        left: `${((activeHover.screenX + (activeHover.screenX > frame.width * 0.55 ? -16 : 16)) / frame.width) * 100}%`,
        top: `${(Math.max(frame.top, activeHover.screenY - 12) / frame.height) * 100}%`,
        transform: `translate(${activeHover.screenX > frame.width * 0.55 ? "-100%" : "0"}, ${
          activeHover.screenY > frame.height * 0.55 ? "-100%" : "0"
        })`,
      }
    : null;

  /* THE λ AND SAMPLING LINE, INSIDE svg #1 so it travels with the download.
     Moved out of the bottom-right corner it used to occupy: the claim that "the
     bottom-right of a QQ frame is empty by construction" is FALSE in the
     deviation projection, where a null trait's rank 1 sits at a strongly
     negative deviation at maximum expected -- exactly there.
     Kept concise so it never collides with "Rank" at frame.left, while still
     carrying a pooled caveat cue into the exported SVG/PNG. */
  const lambdaLine = useMemo(() => {
    const isPooledLambda = model.lambda.summary.includes("already corrected for genomic inflation");
    return [
      series.kind === "all-maf"
        ? model.lambda.value === null
          ? `Autosomal λGC not supplied${isPooledLambda ? " (pooled)" : ""}`
          : `λGC ${model.lambda.value.toFixed(3)}${
              isPooledLambda ? " (pooled — may reflect upstream GC)" : ""
            }${
              model.parameters.lambda.medianAutosomalPValue === null
                ? ""
                : ` · median autosomal p ${model.parameters.lambda.medianAutosomalPValue.toFixed(4)}`
            }`
        : "λGC is computed on all autosomal records and is not defined per AF band",
      `${series.stats.drawnRanks.toLocaleString("en-US")} of ${series.count.toLocaleString("en-US")} ranks drawn (log-sampled)`,
    ].join(" · ");
  }, [
    model.lambda.summary,
    model.lambda.value,
    model.parameters.lambda.medianAutosomalPValue,
    series.kind,
    series.stats.drawnRanks,
    series.count,
  ]);

  const fitAvailable = useMemo(
    () => bandFitAvailable(scale, projection, series, GENOME_WIDE_Q),
    [scale, projection, series],
  );
  const fitCeiling = useMemo(
    () => bandFitCeiling(projection, series, GENOME_WIDE_Q),
    [projection, series],
  );
  /* How many ranks the fit would push off the top, stated BEFORE the reader
     commits to it -- the control is only defensible if what it hides is known
     in advance as well as marked afterwards. */
  const fitHides = useMemo(
    () =>
      series.points.filter(
        (point) => (projection === "deviation" ? point.observedQ - point.expectedQ : point.observedQ) > fitCeiling,
      ).length,
    [series.points, projection, fitCeiling],
  );
  /*
   * WHY THE CONTROL IS OFF, SAID ACCURATELY.
   */
  const fitTitle = useMemo(
    () =>
      !series.curve
        ? "This series has too few sampled ranks for a fitted window"
        : fitAvailable
          ? `Show up to ${fitCeiling.toFixed(1)}, where this series' interval and the genome-wide threshold both end${fitHides > 0 ? `; ${fitHides.toLocaleString("en-US")} ranks move above the frame` : ""}`
          : `This series' interval and the genome-wide threshold already reach ${fitCeiling.toFixed(1)} of a ${scale.domainYHigh.toFixed(1)} axis, so there is less than a fifth of it to trim`,
    [series.curve, fitAvailable, fitCeiling, fitHides, scale.domainYHigh],
  );

  const statusLine = useMemo(() => {
    const materialInView = series.curve
      ? partition.visible.filter((point) => bandExcess(point) >= MATERIAL_EXCESS_Q).length
      : 0;
    return [
      `Showing ${viewportLabel}`,
      above > 0 ? `▲ ${above.toLocaleString("en-US")} above this range` : null,
      below > 0 ? `▼ ${below.toLocaleString("en-US")} below this range` : null,
      offLeft + offRight > 0
        ? `${(offLeft + offRight).toLocaleString("en-US")} ranks outside the expected window`
        : null,
      /* The count uses `MATERIAL_EXCESS_Q`. A raw envelope tally here would read
         "302 of 345" on a trait with no genome-wide locus at all. */
      series.curve
        ? `${materialInView.toLocaleString("en-US")} of ${partition.visible.length.toLocaleString("en-US")} ranks in view exceed this band by ≥${MATERIAL_EXCESS_Q.toFixed(2)}`
        : null,
      series.label,
    ].filter(Boolean).join(" · ");
  }, [viewportLabel, above, below, offLeft, offRight, series.curve, series.label, partition.visible]);

  const panel = useMemo(
    () => ({ x: frame.left, y: frame.top, width: frame.right - frame.left, height: frame.bottom - frame.top }),
    [frame],
  );
  /* The band, projected at RENDER and joined once per viewport/series/projection change. */
  const envelopePoints = useMemo(() => {
    if (!series.curve) return "";
    const len = series.envelope.length;
    if (len === 0) return "";
    const coords = new Array<string>(len * 2);
    for (let i = 0; i < len; i += 1) {
      const entry = series.envelope[i];
      const x = projected.x(xOfExpected(scale, entry.expectedQ));
      const lowerY = projected.y(
        yOfValue(scale, projection === "deviation" ? entry.lowerQ - entry.expectedQ : entry.lowerQ),
      );
      const upperY = projected.y(
        yOfValue(scale, projection === "deviation" ? entry.upperQ - entry.expectedQ : entry.upperQ),
      );
      coords[i] = `${x},${lowerY}`;
      coords[len * 2 - 1 - i] = `${x},${upperY}`;
    }
    return coords.join(" ");
  }, [series.curve, series.envelope, projected, scale, projection]);

  const aboveMarkers = useMemo(
    () => edgeMarkers(partition.above, projected, frame),
    [partition.above, projected, frame],
  );
  const belowMarkers = useMemo(
    () => edgeMarkers(partition.below, projected, frame),
    [partition.below, projected, frame],
  );
  const aboveHasSignificant = useMemo(
    () => partition.above.some((point) => point.pval <= GENOME_WIDE_P_VALUE),
    [partition.above],
  );
  const significantX = useMemo(
    () => positioned.filter((point) => point.pval <= GENOME_WIDE_P_VALUE).map((point) => point.x),
    [positioned],
  );

  /* THE THRESHOLD, DRAWN WHERE IT ACTUALLY APPLIES.
     In quantile space it is a horizontal line at observed = 7.301. In deviation
     space the same condition is `deviation = 7.301 − expected`, a sloping
     segment -- so it is solved for the expected range where that value is
     inside the domain, and the endpoints are exact rather than clamped. */
  const threshold = useMemo(() => {
    if (!series.curve) return null;
    if (projection === "quantile") {
      if (scale.domainYHigh < GENOME_WIDE_Q) return null;
      const y = projected.y(yOfValue(scale, GENOME_WIDE_Q));
      if (y < frame.top || y > frame.bottom) return null;
      return { x1: frame.left, y1: y, x2: frame.right, y2: y };
    }
    const visibleLowX = expectedOfX(scale, viewport.x0);
    const visibleHighX = expectedOfX(scale, viewport.x1);
    const visibleLowY = valueOfY(scale, viewport.y1);
    const visibleHighY = valueOfY(scale, viewport.y0);
    const low = Math.max(visibleLowX, GENOME_WIDE_Q - visibleHighY);
    const high = Math.min(visibleHighX, GENOME_WIDE_Q - visibleLowY);
    if (!(high > low)) return null;
    return {
      x1: projected.x(xOfExpected(scale, low)),
      y1: projected.y(yOfValue(scale, GENOME_WIDE_Q - low)),
      x2: projected.x(xOfExpected(scale, high)),
      y2: projected.y(yOfValue(scale, GENOME_WIDE_Q - high)),
    };
  }, [series.curve, projection, scale, projected, frame, viewport]);
  const thresholdLabel = useMemo(
    () => (threshold ? thresholdLabelAnchor(threshold, frame) : null),
    [threshold, frame],
  );
  const thresholdVisible = threshold !== null;
  useEffect(() => {
    if (isGesturing) return;
    onThresholdDrawnChange?.(thresholdVisible);
  }, [isGesturing, thresholdVisible, onThresholdDrawnChange]);

  const identity = useMemo(() => {
    if (projection === "deviation") {
      const y = projected.y(yOfValue(scale, 0));
      const visible = y >= frame.top && y <= frame.bottom;
      return {
        x1: frame.left,
        y1: y,
        x2: frame.right,
        y2: y,
        visible,
        labelAnchor: "start" as const,
        labelX: frame.left + 6,
        labelY: Math.min(Math.max(y - 5, frame.top + 12), frame.bottom - 4),
      };
    }
    const q1 = series.identity.q1;
    const visX0 = expectedOfX(scale, viewport.x0);
    const visX1 = expectedOfX(scale, viewport.x1);
    const visY0 = valueOfY(scale, viewport.y1);
    const visY1 = valueOfY(scale, viewport.y0);
    const segLow = Math.max(0, visX0, visY0);
    const segHigh = Math.min(q1, visX1, visY1);
    const visible = segHigh > segLow;
    const x2 = projected.x(xOfExpected(scale, q1));
    const y2 = projected.y(yOfValue(scale, q1));
    const visEndX = visible ? projected.x(xOfExpected(scale, segHigh)) : x2;
    const visEndY = visible ? projected.y(yOfValue(scale, segHigh)) : y2;
    return {
      x1: projected.x(xOfExpected(scale, 0)),
      y1: projected.y(yOfValue(scale, 0)),
      x2,
      y2,
      visible,
      labelAnchor: "end" as const,
      /* Anchored to the visible segment's upper-right end and clamped inside the
         panel so the label never clips and never ghosts when zoomed away from y=x. */
      labelX: Math.min(Math.max(visEndX - 4, frame.left + 110), frame.right - 6),
      labelY: Math.min(Math.max(visEndY - 6, frame.top + 12), frame.bottom - 4),
    };
  }, [projection, projected, scale, frame, series.identity.q1, viewport]);

  const brushText = useMemo(
    () => (activeBrush ? brushLabel(activeBrush, projected, scale, series, positioned) : ""),
    [activeBrush, projected, scale, series, positioned],
  );

  const handleLandmarkSelect = useCallback(
    (landmark: { pointId: string }) => {
      const point = positioned.find((candidate) => candidate.id === landmark.pointId);
      if (!point) return;
      onSelect?.(point);
      focusPoint(point);
    },
    [positioned, onSelect, focusPoint],
  );

  const handleScrub = useCallback(
    (baseX: number) => {
      setViewport((current) => {
        const half = (current.x1 - current.x0) / 2;
        return clampViewport({ ...current, x0: baseX - half, x1: baseX + half }, frame);
      });
      closeHover();
    },
    [setViewport, frame, closeHover],
  );
  const handleScrubStart = useCallback(() => setIsGesturing(true), []);
  const handleScrubEnd = useCallback(() => setIsGesturing(false), []);

  const projectionSentence = projection === "deviation"
    ? "Observed minus expected against expected −log₁₀(p); the reference is the horizontal zero rule."
    : "Observed against expected −log₁₀(p); the dashed line is expected = observed.";

  return (
    <div className="min-w-0" data-render-engine="visualizations-next-qq">
      {/* Every control above the plot is HTML and text-only: no `<svg>` may precede the plot
          inside the export root, or the exporter takes it instead. */}
      <div className="grid gap-3 border-b border-[#eceef2] bg-[#f8fafc] px-4 py-3">
        <QqSeriesControl series={model.series} selectedId={series.id} onSelect={onSeriesChange} />

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-[#eceef2] pt-2.5">
          <QqProjectionControl projection={projection} onChange={onProjectionChange} />
          <div role="group" aria-label="QQ zoom" className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-[6px] border border-[#e2e4e8] bg-white">
              <PlotControlButton
                label="Zoom in"
                glyph="＋"
                grouped="first"
                onClick={() => applyViewport(zoomViewport(viewport, frame, 1 / ZOOM_STEP, anchor, "x"))}
              />
              <PlotControlButton
                label="Zoom out"
                glyph="−"
                grouped="middle"
                disabled={!zoomed}
                onClick={() => applyViewport(zoomViewport(viewport, frame, ZOOM_STEP, anchor, "x"))}
              />
              <PlotControlButton
                label="Full range"
                wide
                grouped="last"
                disabled={!zoomed}
                onClick={() => applyViewport(fullViewport(frame))}
              />
            </div>
            <PlotControlButton
              label="Top 100 ranks"
              wide
              disabled={!series.curve || series.stats.drawnRanks < TOP_RANKS}
              title={
                series.curve && series.stats.drawnRanks >= TOP_RANKS
                  ? `Show the ${TOP_RANKS} strongest of ${series.count.toLocaleString("en-US")} ranked results in this series`
                  : "This series supplies fewer than 100 sampled ranks"
              }
              onClick={() => applyViewport(viewportForTopRanks(frame, scale, projection, series, TOP_RANKS))}
            />
            {/* OFFERED, NEVER APPLIED. On a strong-locus trait the axis reaches 34
                because one locus does, while this series' whole interval ends at
                8.68 -- but rescaling that automatically would quietly hide the
                strongest result in the study, so the ranks it moves off the top
                are edge-marked and counted instead. */}
            <PlotControlButton
              label="Fit to band"
              wide
              disabled={!fitAvailable}
              title={fitTitle}
              onClick={() =>
                applyViewport(viewportForBandFit(frame, scale, viewport, projection, series, GENOME_WIDE_Q))
              }
            />
          </div>
          {/* `role="status"`: zoom, a projection switch and a series switch are
              all purely visual changes, so a keyboard user would otherwise get no
              feedback that anything happened. */}
          <p
            role="status"
            className="m-0 text-[11.5px] leading-5 tabular-nums text-[#4b5563] xl:ml-auto"
            data-slot="qq-viewport-label"
          >
            {statusLine}
          </p>
        </div>
      </div>

      <QqLandmarkNavigator
        landmarks={landmarks}
        absences={absences}
        seriesLabel={series.label}
        selectedId={selectedId}
        onSelect={handleLandmarkSelect}
      />

      <QqReferenceLegend
        projection={projection}
        confidence={model.confidence}
        seriesLabel={series.label}
        seriesCount={series.count}
        curve={series.curve}
        perSeriesNullVerified={model.perSeriesNullVerified}
        thresholdDrawn={thresholdVisible}
      />

      {/* svg #1 is `role="img"`, so its inner text is hidden from assistive
          technology; the sampling statement it carries is repeated here. */}
      <p className="sr-only" id={describeId}>{lambdaLine}</p>

      <div className="px-2 pb-1.5 pt-1.5">
        <div
          ref={scrollRef}
          role="region"
          tabIndex={0}
          aria-label={`QQ plot for ${trait}, ${ancestryLabel}, ${series.label}. Arrow keys move between sampled ranks; shift and arrow keys pan; plus and minus zoom the expected axis; zero resets.`}
          aria-describedby={describeId}
          onKeyDown={onKeyDown}
          className="overflow-x-auto rounded-[4px] focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#584199] md:overflow-x-visible"
        >
          {/* TWO boxes: the inner one clips so nothing paints outside the frame,
              and the readout lives in the outer one so a card opened near the top
              edge does not lose its first line. */}
          <div
            className="relative min-w-[900px] md:min-w-0"
            style={{ aspectRatio: `${frame.width}/${frame.height}` }}
          >
            <div className="absolute inset-0 overflow-hidden rounded-[4px] bg-white">
              <StaticQqChartSvg
                frame={frame}
                panel={panel}
                trait={trait}
                ancestryLabel={ancestryLabel}
                series={series}
                projection={projection}
                confidence={model.confidence}
                lambdaLine={lambdaLine}
                projectionSentence={projectionSentence}
                rankStops={rankStops}
                ticks={ticks}
                scale={scale}
                projected={projected}
                envelopePoints={envelopePoints}
                visiblePoints={partition.visible}
                aboveCount={above}
                belowCount={below}
                aboveMarkers={aboveMarkers}
                belowMarkers={belowMarkers}
                aboveHasSignificant={aboveHasSignificant}
                selectedId={selectedId}
                identity={identity}
                threshold={threshold}
                thresholdLabel={thresholdLabel}
              />

              {/* Interaction layer. SECOND svg on purpose: both exports take the
                  FIRST, and `sanitizeSvg` removes `[data-export-exclude]`
                  subtrees. The attribute is an unconditional literal string --
                  `data-export-exclude={false}` would render "false" and still
                  match a presence selector, which is invisible in review. */}
              <svg
                ref={surfaceRef}
                aria-hidden="true"
                data-export-exclude="true"
                viewBox={`0 0 ${frame.width} ${frame.height}`}
                className="absolute inset-0 h-full w-full"
                preserveAspectRatio="xMidYMid meet"
              >
                <rect
                  data-slot="qq-surface"
                  x={0}
                  y={0}
                  width={frame.width}
                  height={frame.height}
                  fill="transparent"
                  className={cn(activeHover?.point ? "cursor-pointer" : "cursor-crosshair")}
                  onPointerEnter={onPointerEnter}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={endGesture}
                  onPointerCancel={cancelGesture}
                  /* NOT on touch. A touch pointer is destroyed after
                     `pointerup`, so the browser fires `pointerout`/`pointerleave`
                     immediately afterwards -- which cancelled the very frame the
                     tap had just queued, and the tap readout never opened on a
                     phone at all. */
                  onPointerLeave={(event) => {
                    surfaceRectRef.current = null;
                    if (event.pointerType !== "touch") closeHover();
                  }}
                  onDoubleClick={() => applyViewport(fullViewport(frame))}
                />

                {activeHover && !activeBrush ? (
                  <g data-layer="crosshair" pointerEvents="none">
                    <line x1={frame.left} y1={activeHover.screenY} x2={frame.right} y2={activeHover.screenY}
                      stroke="#6b7280" strokeOpacity="0.35" strokeDasharray="3 3" />
                    <line x1={activeHover.screenX} y1={frame.top} x2={activeHover.screenX} y2={frame.bottom}
                      stroke="#6b7280" strokeOpacity="0.35" strokeDasharray="3 3" />
                    {activeHover.point ? (
                      <>
                        <circle
                          cx={projected.x(activeHover.point.x)}
                          cy={projected.y(activeHover.point.y)}
                          r={8.5}
                          fill="none"
                          stroke={activeHover.point.color}
                          strokeWidth="2"
                        />
                        <circle
                          cx={projected.x(activeHover.point.x)}
                          cy={projected.y(activeHover.point.y)}
                          r={3.5}
                          fill="#ffffff"
                          stroke={activeHover.point.color}
                          strokeWidth="1.5"
                        />
                      </>
                    ) : null}
                  </g>
                ) : null}

                {activeBrush ? (
                  <g data-layer="brush" pointerEvents="none">
                    <rect
                      x={Math.min(activeBrush.fromX, activeBrush.toX)}
                      y={activeBrush.axes === "both" ? Math.min(activeBrush.fromY, activeBrush.toY) : frame.top}
                      width={Math.abs(activeBrush.toX - activeBrush.fromX)}
                      height={activeBrush.axes === "both" ? Math.abs(activeBrush.toY - activeBrush.fromY) : frame.bottom - frame.top}
                      fill="#584199"
                      fillOpacity="0.11"
                      stroke="#584199"
                      strokeOpacity="0.55"
                    />
                    {/* The window, in the two units a reader can act on. The rank
                        half is exact: the expected axis inverts to a rank. */}
                    <text
                      data-slot="qq-brush-label"
                      x={(activeBrush.fromX + activeBrush.toX) / 2}
                      y={frame.top + 14}
                      textAnchor="middle"
                      fontFamily={SVG_FONT_FAMILY}
                      fontSize="10.5"
                      fontWeight="600"
                      fill="#3f2c75"
                      {...LABEL_HALO}
                    >
                      {brushText}
                    </text>
                  </g>
                ) : null}

                {/* THE LINKED HIGHLIGHT, from a table row.
                    Same ring the pointer draws, because it means the same thing:
                    "this is the mark you are pointing at". Guarded by the window
                    like the selection halo -- svg #2 is not clipped, and a ring
                    drawn for an off-screen mark would sit on the axis labels
                    claiming to be a point. Activating the row still flies to it. */}
                {highlightedPoint && insideViewport(highlightedPoint) ? (
                  <circle
                    data-layer="linked-highlight"
                    pointerEvents="none"
                    cx={projected.x(highlightedPoint.x)}
                    cy={projected.y(highlightedPoint.y)}
                    r={9}
                    fill="none"
                    stroke={highlightedPoint.color}
                    strokeWidth="2"
                  />
                ) : null}

                {/* GUARDED by the window. Unguarded, a selection scrolled out of
                    view painted a dashed circle on top of the y-axis labels. */}
                {selectedPoint && insideViewport(selectedPoint) ? (
                  <circle
                    data-layer="selection-halo"
                    pointerEvents="none"
                    cx={projected.x(selectedPoint.x)}
                    cy={projected.y(selectedPoint.y)}
                    r={11.5}
                    fill="#584199"
                    fillOpacity="0.08"
                    stroke="#584199"
                    strokeOpacity="0.85"
                    strokeWidth="2"
                  />
                ) : null}
              </svg>
            </div>

            {activeHover && readoutStyle ? (
              <QqReadout
                point={activeHover.point}
                cursor={activeHover.cursor}
                gap={hoverGap}
                excess={hoverExcess}
                subPixel={hoverExcess !== 0 && Math.abs(hoverExcess) < epsilon}
                genomeWide={(activeHover.point?.pval ?? 1) <= GENOME_WIDE_P_VALUE}
                style={readoutStyle}
              />
            ) : null}
          </div>

          {/* AFTER the plot in DOM order, permanently: it is an `<svg>`, and the
              exporter takes the FIRST one inside the export root.
              INSIDE the plot's own scroll box, and that is load-bearing below
              `md`: the strip is 900 units wide like the plot, so a scroller of
              its own let the two disagree about which window was on screen, and
              no scroller at all overflowed the page on a 375px viewport. One
              container, one scroll position, both describing the same x. */}
          {zoomed ? (
            <div className="mt-1.5 min-w-[900px] md:min-w-0">
              <QqContextStrip
                frame={frame}
                scale={scale}
                viewport={viewport}
                significantX={significantX}
                onScrub={handleScrub}
                onScrubStart={handleScrubStart}
                onScrubEnd={handleScrubEnd}
              />
            </div>
          ) : null}
        </div>
      </div>

      {selectedPoint ? (
        <div
          role="region"
          aria-label="Selected rank"
          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-[#eceef2] bg-[#faf9fd] px-4 py-2 text-xs"
        >
          <span className="inline-flex items-center gap-1.5 font-mono font-semibold tabular-nums text-foreground">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: series.color }}
            />
            {series.label} rank {selectedPoint.rank.toLocaleString("en-US")}
          </span>
          <span className="font-mono tabular-nums text-[#4b5563]">
            {displayExcess(bandExcess(selectedPoint)) === 0
              ? "inside its own 95% band"
              : `${excessPhrase(bandExcess(selectedPoint))} its own 95% band`}
          </span>
          {/* Copyable, and NOT a link: `buildAssociationVariantPhewasHref`
              throws on an association id, and no route in this release resolves
              one to a variant. Inventing a link would be worse than omitting it. */}
          {selectedPoint.associationId ? (
            <span className="select-text font-mono text-[11.5px] text-muted-foreground">{selectedPoint.associationId}</span>
          ) : null}
          <button
            type="button"
            className={cn(
              "ml-auto inline-flex min-h-11 items-center rounded-[6px] border border-[#584199]/30 bg-white px-2.5 text-xs font-semibold text-[#584199] transition-colors hover:bg-[#584199]/[.08] sm:min-h-[30px]",
              focusRing,
            )}
            onClick={() => focusPoint(selectedPoint)}
          >
            Center the view on this rank
          </button>
        </div>
      ) : null}

      <p className="m-0 border-t border-[#e2e4e8] px-4 py-2.5 text-xs leading-[1.55] text-muted-foreground">
        Drag to zoom the expected axis · shift-drag for a box (or to pan while zoomed) · Escape resets.
      </p>
    </div>
  );
});

/**
 * Where the threshold label goes, and at what height.
 *
 * A horizontal segment is labelled at the left edge (right-anchored it runs
 * into the λ row). A SLOPING one is labelled at whichever end is inside the
 * panel, at the line's own height there -- interpolated, because the segment's
 * endpoints can be far outside the panel once the window is zoomed, and reading
 * `min(y1, y2)` then reports a height the line does not have anywhere on
 * screen.
 */
function thresholdLabelAnchor(
  threshold: { x1: number; y1: number; x2: number; y2: number },
  frame: QqFrame,
): { x: number; y: number; anchor: "start" | "end" } {
  const horizontal = threshold.y1 === threshold.y2;
  const clampX = (x: number) => Math.min(Math.max(x, frame.left + 6), frame.right - 60);
  const span = threshold.x2 - threshold.x1;
  const yAtX = (x: number) => span === 0
    ? threshold.y1
    : threshold.y1 + ((x - threshold.x1) / span) * (threshold.y2 - threshold.y1);

  if (horizontal) {
    return { x: frame.left + 6, y: Math.min(Math.max(threshold.y1 - 5, frame.top + 12), frame.bottom - 4), anchor: "start" };
  }
  const lowY = frame.top + 17;
  const highY = frame.bottom - 4;
  const slope = (threshold.y2 - threshold.y1) / (span === 0 ? 1 : span);
  const segMinX = Math.min(threshold.x1, threshold.x2);
  const segMaxX = Math.max(threshold.x1, threshold.x2);
  if (segMinX > frame.right - 64) {
    let x = Math.min(Math.max(segMaxX - 4, segMinX), frame.right - 6);
    const y = yAtX(x);
    if (slope !== 0 && (y < lowY || y > highY)) {
      x = Math.min(Math.max(threshold.x1 + ((y < lowY ? lowY : highY) - threshold.y1) / slope, segMinX), segMaxX);
    }
    return { x, y: Math.min(Math.max(yAtX(x) - 5, frame.top + 12), frame.bottom - 4), anchor: "end" };
  }
  /* SLIDE ALONG THE LINE rather than detaching from it. Anchoring at the
     segment's in-panel end and then CLAMPING the y left the label floating
     wherever the clamp put it -- which is the same defect as reading the height
     off an off-panel endpoint, just smaller. If the natural spot is too close
     to an edge, the x is re-solved for the height that does fit, so the label
     stays on its own line at every zoom. */
  const naturalX = clampX(Math.max(frame.left + 6, segMinX + 4));
  let x = naturalX;
  const y = yAtX(x);
  if (slope !== 0 && (y < lowY || y > highY)) {
    x = clampX(threshold.x1 + ((y < lowY ? lowY : highY) - threshold.y1) / slope);
  }
  return {
    x,
    y: Math.min(Math.max(yAtX(x) - 5, frame.top + 12), frame.bottom - 4),
    anchor: "start",
  };
}

/** Off-window ranks to MARK: at most one per 12 base units, so 24 glyphs 9
 *  units wide cannot fuse into an unbroken bar at the dense end of the axis. */
function edgeMarkers(
  points: readonly Positioned[],
  projected: ReturnType<typeof projectViewport>,
  frame: QqFrame,
): { id: string; x: number; significant: boolean }[] {
  const markers: { id: string; x: number; significant: boolean }[] = [];
  let lastX = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    if (markers.length >= EDGE_MARKER_LIMIT) break;
    const x = projected.x(point.x);
    if (x < frame.left || x > frame.right) continue;
    if (Math.abs(x - lastX) < 12) continue;
    lastX = x;
    markers.push({ id: point.id, x, significant: point.pval <= GENOME_WIDE_P_VALUE });
  }
  return markers;
}

/** The brush window, in expected quantiles AND in ranks -- "the top 1,204 of
 *  12,153,630" is the form a GWAS reader can act on. */
function brushLabel(
  brush: Brush,
  projected: ReturnType<typeof projectViewport>,
  scale: ReturnType<typeof qqScale>,
  series: QqSeriesModel,
  points: readonly Positioned[],
): string {
  const lowX = Math.min(brush.fromX, brush.toX);
  const highX = Math.max(brush.fromX, brush.toX);
  const lowQ = expectedOfX(scale, projected.inverseX(lowX));
  const highQ = expectedOfX(scale, projected.inverseX(highX));
  const inWindow = points.filter((point) => {
    const x = projected.x(point.x);
    if (x < lowX || x > highX) return false;
    if (brush.axes === "x") return true;
    const y = projected.y(point.y);
    return y >= Math.min(brush.fromY, brush.toY) && y <= Math.max(brush.fromY, brush.toY);
  }).length;
  const ranks = series.curve
    ? ` · ranks ${Math.max(1, Math.round(rankOfExpected(series.count, highQ))).toLocaleString("en-US")}-${Math.min(series.count, Math.round(rankOfExpected(series.count, lowQ))).toLocaleString("en-US")}`
    : "";
  return `expected ${lowQ.toFixed(2)}-${highQ.toFixed(2)}${ranks} · ${inWindow.toLocaleString("en-US")} marks`;
}
