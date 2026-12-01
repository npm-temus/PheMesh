"use client";

import { memo, useEffect, useMemo, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { cancelFrame, requestFrame } from "@/features/visualizations-next/animation-frame";
import { P_VALUE_FLOOR_Q } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type {
  QqFrame,
  QqPlotPoint,
  QqProjection,
  QqSeriesModel,
} from "@/features/visualizations-next/phenotype/qq/contracts";
import type { QqLandmark } from "@/features/visualizations-next/phenotype/qq/qq-series";
import { MATERIAL_EXCESS_Q, formatSignedQ } from "@/features/visualizations-next/phenotype/qq/qq-series";
import type { QqCursorReadout, QqScale } from "@/features/visualizations-next/phenotype/qq/qq-viewport";
import { envelopeStatus, xOfExpected } from "@/features/visualizations-next/phenotype/qq/qq-viewport";
import type { PlotViewport } from "@/features/visualizations-next/plot-viewport";
import {
  TYPOGRAPHIC_MINUS,
  formatPUnderflowText,
  isPValueUnderflow,
} from "@/lib/pvalues";
import { cn, focusRing } from "@/lib/utils";

/**
 * The QQ chart's furniture: readout, series selector, projection toggle,
 * landmark navigator, context strip and reference legend.
 *
 * NO ICON COMPONENTS HERE OR IN `qq-chart.tsx`. Both image exports locate the
 * plot with `root.querySelector("svg")` -- the FIRST svg inside the export root
 * -- and every `lucide-react` icon renders an `<svg>`. One icon in a control
 * above the plot hands the exporter a 16×16 glyph and `preflightSvgExport` then
 * rejects its viewBox against the declared render metadata. Glyphs and words.
 */

export function isQqPValueAtFloor(point: { pval: number; observedQ: number }): boolean {
  return point.pval === 0 || isPValueUnderflow(point.pval) || point.observedQ >= P_VALUE_FLOOR_Q;
}

export function formatQqPValue(point: { pval: number; observedQ: number }, digits: number): string {
  if (isQqPValueAtFloor(point)) {
    return formatPUnderflowText(TYPOGRAPHIC_MINUS);
  }
  return point.pval.toExponential(digits);
}

const ENVELOPE_WORD: Record<ReturnType<typeof envelopeStatus>, string> = {
  above: "over its own 95% band",
  below: "under its own 95% band",
  inside: "inside its own 95% band",
};

/**
 * The hover readout, in three branches.
 *
 * OVER A MARK it leads with the SIGNED EXCESS rather than with a verdict word.
 * The verdict alone fires on 82.5-89.9% of marks in this release and, of
 * a strong-locus trait's 1,118 "outside" marks, 453 miss by under 0.25 rendered CSS
 * px while the 472 "below" ones miss by a median of 0.089 px. A category that
 * is true of the whole body of a curve is not a finding; the magnitude is.
 *
 * IN EMPTY SPACE it reports the cursor's own quantiles AND the sampling gap it
 * landed in. The white space in a QQ is not absence and not aggregation -- it is
 * ranks that were not drawn, median gap 447 and maximum 486,880 on
 * a strong-locus trait. The old readout said "No supplied rank in reach." and stopped,
 * which is the same question the Manhattan answers with its tile readout.
 */
export function QqReadout({
  point,
  cursor,
  gap,
  excess,
  subPixel,
  genomeWide,
  style,
}: {
  point: QqPlotPoint | null;
  cursor: QqCursorReadout | null;
  gap: { low: number; high: number; missing: number } | null;
  excess: number;
  subPixel: boolean;
  genomeWide: boolean;
  style: CSSProperties;
}) {
  if (!point && !cursor) return null;
  return (
    <div
      aria-hidden="true"
      data-slot="qq-readout"
      style={{
        ...style,
        /* Inline for three core surface properties so the floating hover card
           never turns transparent over the plot if stylesheets lag. */
        background: "rgba(255, 255, 255, 0.96)",
        width: "15rem",
        fontSize: "0.75rem",
      }}
      className="pointer-events-none absolute z-20 rounded-[6px] border border-[#cfd3da] px-3 py-2.5 font-sans leading-5 text-foreground shadow-[0_8px_24px_rgba(20,16,40,.14)]"
    >
      {point ? (
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: point.color }}
              />
              <span className="truncate font-mono tabular-nums">
                rank {point.rank.toLocaleString("en-US")}
              </span>
            </span>
            {genomeWide ? (
              <span className="shrink-0 rounded bg-[#fee2e2] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[#b91c1c]">
                p ≤ 5×10⁻⁸
              </span>
            ) : null}
          </div>
          {/* The headline: how far outside its own band, signed, before any
              category word. */}
          <p data-slot="qq-readout-excess" className="m-0 text-[11.5px] font-semibold leading-snug text-foreground">
            {excess === 0
              ? ENVELOPE_WORD.inside
              : `${formatSignedQ(excess, 4)} ${ENVELOPE_WORD[envelopeStatus(point)]}`}
            {subPixel ? (
              <span className="block font-normal text-muted-foreground">
                under one rendered pixel here
              </span>
            ) : null}
          </p>
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 border-t border-[#eceef2] pt-1.5 text-[11px]">
            <dt className="text-muted-foreground">Expected</dt>
            <dd className="m-0 whitespace-nowrap text-right font-mono tabular-nums">
              {point.expectedQ.toFixed(2)}
            </dd>
            <dt className="text-muted-foreground">Observed</dt>
            <dd className="m-0 whitespace-nowrap text-right font-mono tabular-nums">
              {point.observedQ.toFixed(2)}
            </dd>
            <dt className="text-muted-foreground">Deviation</dt>
            <dd className="m-0 whitespace-nowrap text-right font-mono tabular-nums">
              {formatSignedQ(point.observedQ - point.expectedQ, 2)}
            </dd>
            <dt className="text-muted-foreground">P-value</dt>
            <dd className={cn("m-0 whitespace-nowrap text-right font-mono tabular-nums", genomeWide && "font-semibold text-[#b91c1c]")}>
              {formatQqPValue(point, 2)}
            </dd>
            <dt className="text-muted-foreground">95% band</dt>
            <dd className="m-0 whitespace-nowrap text-right font-mono tabular-nums">
              {point.lowerQ.toFixed(2)}-{point.upperQ.toFixed(2)}
            </dd>
          </dl>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[11px]">
            <dt className="text-muted-foreground">Expected</dt>
            <dd className="m-0 whitespace-nowrap text-right font-mono tabular-nums">
              {cursor!.expected.toFixed(2)}
            </dd>
            <dt className="text-muted-foreground">Observed</dt>
            <dd className="m-0 whitespace-nowrap text-right font-mono tabular-nums">
              {cursor!.observed.toFixed(2)}
            </dd>
            <dt className="text-muted-foreground">Deviation</dt>
            <dd className="m-0 whitespace-nowrap text-right font-mono tabular-nums">
              {formatSignedQ(cursor!.deviation, 2)}
            </dd>
          </dl>
          <span data-slot="qq-readout-gap" className="border-t border-[#eceef2] pt-1.5 text-[11px] leading-snug text-muted-foreground">
            {gap
              ? `Between sampled ranks ${gap.low.toLocaleString("en-US")} and ${gap.high.toLocaleString("en-US")} · ${gap.missing.toLocaleString("en-US")} ranks not drawn`
              : "Beyond the sampled ranks."}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The series selector — one series per panel, each against its own null.
 *
 * Styled to match the phenotype page's `#584199` pill vocabulary while keeping
 * each series' material departure count visible at a glance. The counts use
 * `MATERIAL_EXCESS_Q`, never a raw envelope tally; see `qq-series.ts`.
 */
export const QqSeriesControl = memo(function QqSeriesControl({
  series,
  selectedId,
  onSelect,
}: {
  series: readonly QqSeriesModel[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="text-xs font-medium text-muted-foreground">
          AF series
        </span>
        <span className="text-[11px] text-muted-foreground">
          One panel at a time · each ranked against its own null
        </span>
      </div>
      <ul aria-label="QQ series" className="m-0 grid list-none gap-1.5 p-0 text-xs sm:grid-cols-2 lg:grid-cols-3">
        {series.map((entry) => {
          const selected = entry.id === selectedId;
          const detail = !entry.supplied
            ? "0 of 0 ranks · source supplied none"
            : !entry.curve
              ? `${entry.stats.drawnRanks.toLocaleString("en-US")} of ${entry.count.toLocaleString("en-US")} ranks · too few for a quantile curve`
              : [
                  `${entry.stats.drawnRanks.toLocaleString("en-US")} of ${entry.count.toLocaleString("en-US")} ranks`,
                  entry.stats.aboveMaterial > 0
                    ? `${entry.stats.aboveMaterial.toLocaleString("en-US")} exceed by ≥${MATERIAL_EXCESS_Q.toFixed(2)}`
                    : `none exceed by ≥${MATERIAL_EXCESS_Q.toFixed(2)}`,
                  entry.stats.belowMaterial > 0
                    ? `${entry.stats.belowMaterial.toLocaleString("en-US")} fall short by ≥${MATERIAL_EXCESS_Q.toFixed(2)}`
                    : null,
                ].filter(Boolean).join(" · ");
          return (
            <li key={entry.id} className="min-w-0">
              <button
                type="button"
                disabled={!entry.supplied}
                aria-pressed={selected}
                onClick={() => onSelect(entry.id)}
                className={cn(
                  "group flex min-h-11 w-full items-start gap-2 rounded-[6px] border px-2.5 py-1.5 text-left transition-colors sm:min-h-[38px]",
                  selected
                    ? "border-[#584199] bg-[#584199]/[.08] text-[#584199]"
                    : entry.supplied
                      ? "border-[#e2e4e8] bg-white text-foreground hover:bg-muted"
                      : "cursor-not-allowed border-dashed border-[#cfd3da] bg-[#f6f7f9] text-muted-foreground opacity-75",
                  focusRing,
                )}
              >
                <span
                  aria-hidden="true"
                  className="mt-[4px] inline-flex size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: entry.color, opacity: entry.supplied ? 1 : 0.35 }}
                />
                <span className="grid min-w-0 gap-0.5">
                  <span className={cn("truncate leading-snug", selected ? "font-semibold" : "font-medium")}>
                    {entry.label}
                  </span>
                  <span
                    className={cn(
                      "text-[11px] leading-snug tabular-nums",
                      selected
                        ? "text-[#3f2c75]"
                        : entry.supplied
                          ? "text-muted-foreground group-hover:text-[#4b5563]"
                          : "text-muted-foreground",
                    )}
                  >
                    {detail}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
});

/**
 * Connected segmented projection toggle matching `PlotCard` and `PublicQqCard`.
 */
export const QqProjectionControl = memo(function QqProjectionControl({
  projection,
  onChange,
}: {
  projection: QqProjection;
  onChange: (next: QqProjection) => void;
}) {
  const options: { id: QqProjection; label: string; title: string }[] = [
    { id: "quantile", label: "Quantiles", title: "Observed −log₁₀(p) against expected" },
    { id: "deviation", label: "Deviation", title: "Observed minus expected, against expected" },
  ];
  return (
    <div role="group" aria-label="QQ projection" className="inline-flex rounded-[6px] border border-[#e2e4e8] bg-white">
      {options.map((option, index) => {
        const active = projection === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={active}
            title={option.title}
            onClick={() => onChange(option.id)}
            className={cn(
              "inline-flex min-h-11 items-center justify-center px-3 text-xs font-semibold transition-colors focus-visible:relative focus-visible:z-10 sm:min-h-[34px]",
              index === 0 ? "rounded-l-[5px]" : "rounded-r-[5px] border-l border-[#e2e4e8]",
              active ? "bg-[#584199]/[.08] text-[#584199]" : "bg-white text-foreground hover:bg-muted",
              focusRing,
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
});

/**
 * Compact landmark navigator — selects a notable rank and flies the plot there.
 * Absences are printed calmly inline as findings rather than disabled buttons.
 */
export const QqLandmarkNavigator = memo(function QqLandmarkNavigator({
  landmarks,
  absences,
  seriesLabel,
  selectedId,
  onSelect,
}: {
  landmarks: readonly QqLandmark[];
  absences: readonly string[];
  seriesLabel: string;
  selectedId: string | null;
  onSelect: (landmark: QqLandmark) => void;
}) {
  if (landmarks.length === 0 && absences.length === 0) return null;
  return (
    <div role="group" aria-label="QQ landmarks" className="grid gap-1.5 border-b border-[#eceef2] px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="shrink-0 text-xs font-medium text-muted-foreground">
          Landmarks ({seriesLabel})
        </span>
        {landmarks.length > 0 ? (
          <div className="-mx-1 flex min-w-0 flex-1 snap-x items-stretch gap-1.5 overflow-x-auto px-1 py-0.5 md:flex-wrap md:overflow-x-visible md:py-0">
            {landmarks.map((landmark) => {
              const selected = landmark.pointId === selectedId;
              return (
                <button
                  key={landmark.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelect(landmark)}
                  className={cn(
                    "group inline-flex min-h-11 shrink-0 snap-start items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-left text-xs transition-colors sm:min-h-[32px]",
                    selected
                      ? "border-[#584199] bg-[#584199]/[.08] text-[#584199]"
                      : "border-[#e2e4e8] bg-white text-foreground hover:bg-muted",
                    focusRing,
                  )}
                >
                  <span className={cn("whitespace-nowrap", selected ? "font-semibold" : "font-medium")}>
                    {landmark.label}
                  </span>
                  <span aria-hidden="true" className={selected ? "text-[#3f2c75]/70" : "text-[#9ca3af]"}>·</span>
                  <span
                    className={cn(
                      "whitespace-nowrap font-mono text-[11px] tabular-nums",
                      selected
                        ? "text-[#3f2c75]"
                        : "text-muted-foreground group-hover:text-[#4b5563]",
                    )}
                  >
                    {landmark.detail}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      {absences.length > 0 ? (
        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
          {absences.map((absence) => (
            <p key={absence} className="m-0">{absence}</p>
          ))}
        </div>
      ) : null}
    </div>
  );
});

/**
 * The expected-axis overview, drag-scrubbable.
 *
 * Rendered ONLY when zoomed, and ONLY AFTER the plot in DOM order: it is an
 * `<svg>`, and the exporter takes the first one inside the export root.
 */
export const QqContextStrip = memo(function QqContextStrip({
  frame,
  scale,
  viewport,
  significantX,
  onScrub,
  onScrubStart,
  onScrubEnd,
}: {
  frame: QqFrame;
  scale: QqScale;
  viewport: PlotViewport;
  significantX: readonly number[];
  onScrub: (baseX: number) => void;
  onScrubStart?: () => void;
  onScrubEnd?: () => void;
}) {
  const height = 28;
  const track = { top: 8, bottom: 20 };
  const boundsRef = useRef<DOMRect | null>(null);
  const draggingRef = useRef(false);
  const pendingBaseXRef = useRef<number | null>(null);
  const scrubFrameRef = useRef(0);
  const onScrubRef = useRef(onScrub);
  const onScrubStartRef = useRef(onScrubStart);
  const onScrubEndRef = useRef(onScrubEnd);
  useEffect(() => {
    onScrubRef.current = onScrub;
    onScrubStartRef.current = onScrubStart;
    onScrubEndRef.current = onScrubEnd;
  });
  useEffect(() => () => {
    cancelFrame(scrubFrameRef);
    pendingBaseXRef.current = null;
  }, []);

  const toBaseX = (event: ReactPointerEvent<SVGRectElement>, refreshBounds: boolean): number | null => {
    if (refreshBounds || boundsRef.current === null) {
      const measured = event.currentTarget.ownerSVGElement?.getBoundingClientRect() ?? null;
      if (!measured || measured.width <= 0) return null;
      boundsRef.current = measured;
    }
    const bounds = boundsRef.current;
    return frame.left + ((event.clientX - bounds.left) / bounds.width) * (frame.right - frame.left);
  };

  const flushScrub = () => {
    scrubFrameRef.current = 0;
    const next = pendingBaseXRef.current;
    pendingBaseXRef.current = null;
    if (next !== null) onScrubRef.current(next);
  };

  const scheduleScrub = (baseX: number) => {
    pendingBaseXRef.current = baseX;
    requestFrame(scrubFrameRef, flushScrub);
  };

  const onDown = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const baseX = toBaseX(event, true);
    if (baseX === null) return;
    cancelFrame(scrubFrameRef);
    pendingBaseXRef.current = null;
    onScrubRef.current(baseX);
  };
  const onMove = (event: ReactPointerEvent<SVGRectElement>) => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
    const baseX = toBaseX(event, false);
    if (baseX === null) return;
    if (!draggingRef.current) {
      draggingRef.current = true;
      onScrubStartRef.current?.();
    }
    scheduleScrub(baseX);
  };
  const finishScrub = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    cancelFrame(scrubFrameRef);
    if (pendingBaseXRef.current !== null) {
      const pending = pendingBaseXRef.current;
      pendingBaseXRef.current = null;
      onScrubRef.current(pending);
    }
    boundsRef.current = null;
    if (draggingRef.current) {
      draggingRef.current = false;
      onScrubEndRef.current?.();
    }
  };
  const quarters = useMemo(() => [0.25, 0.5, 0.75].map((fraction) => ({
    fraction,
    x: xOfExpected(scale, scale.domainX * fraction),
  })), [scale]);
  return (
    <svg
      aria-hidden="true"
      viewBox={`${frame.left} 0 ${frame.right - frame.left} ${height}`}
      preserveAspectRatio="none"
      className="h-[28px] w-full min-w-[900px] md:min-w-0"
    >
      <rect
        x={frame.left}
        y={track.top}
        width={frame.right - frame.left}
        height={track.bottom - track.top}
        rx={2}
        fill="#eceef2"
      />
      {quarters.map((quarter) => (
        <line
          key={quarter.fraction}
          x1={quarter.x}
          y1={track.top}
          x2={quarter.x}
          y2={track.bottom}
          stroke="#cbd5e1"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {significantX.map((x, index) => (
        <rect key={`${x}-${index}`} x={x - 0.75} y={track.top} width={1.5} height={track.bottom - track.top} fill="#b93842" />
      ))}
      <rect
        x={viewport.x0}
        y={track.top - 3}
        width={Math.max(2, viewport.x1 - viewport.x0)}
        height={track.bottom - track.top + 6}
        rx={2}
        fill="#584199"
        fillOpacity="0.16"
        stroke="#584199"
        strokeWidth="1.25"
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x={frame.left}
        y={0}
        width={frame.right - frame.left}
        height={height}
        fill="transparent"
        data-slot="qq-context-strip"
        className="cursor-grab"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={finishScrub}
        onPointerCancel={finishScrub}
      />
    </svg>
  );
});

/**
 * Sleek inline reference legend matching `PublicQqCard`.
 *
 * NOT toggles: neither is a series, and hiding the reference a QQ is read
 * against would be a control with no honest use.
 */
export const QqReferenceLegend = memo(function QqReferenceLegend({
  projection,
  confidence,
  seriesLabel,
  seriesCount,
  curve,
  perSeriesNullVerified,
  thresholdDrawn = false,
}: {
  projection: QqProjection;
  confidence: number;
  seriesLabel: string;
  seriesCount: number;
  curve: boolean;
  perSeriesNullVerified: boolean;
  thresholdDrawn?: boolean;
}) {
  if (!curve) {
    return (
      <p className="m-0 px-4 pt-2.5 text-xs text-muted-foreground">
        {`${seriesLabel} supplies too few sampled ranks for a quantile curve, so no reference line and no interval are drawn — only the marks the source supplied.`}
      </p>
    );
  }
  return (
    <ul
      aria-label="Reference layers"
      className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1.5 px-4 pt-2.5 text-xs text-[#4b5563]"
    >
      <li className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span aria-hidden="true" className="w-4 shrink-0 border-t-[1.5px] border-dashed border-[#374151]" />
        <span>
          {projection === "deviation"
            ? "Zero rule — expected = observed"
            : "Identity — expected = observed"}
        </span>
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-block h-2.5 w-3.5 shrink-0 rounded-[2px] border border-[#584199]/35 bg-[#584199]/15"
        />
        <span>
          {perSeriesNullVerified
            ? `Supplied ${(confidence * 100).toFixed(0)}% interval — computed for ${seriesLabel} against its own record count of ${seriesCount.toLocaleString("en-US")}`
            : `Supplied ${(confidence * 100).toFixed(0)}% interval — all AF only. This artifact's stratum bounds do not match its stratum record counts, so a stratum leaving this band is not a comparison the band supports.`}
        </span>
      </li>
      {thresholdDrawn ? (
        <li className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span aria-hidden="true" className="w-4 shrink-0 border-t-[1.5px] border-dashed border-[#b93842]" />
          <span>5×10<sup className="text-[10px]">−8</sup></span>
        </li>
      ) : null}
    </ul>
  );
});
