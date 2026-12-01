import type { RegionGene } from "@/features/regional-page/contracts";
import { isCodingGene, packGenes, type PlacedGene } from "@/features/regional-page/gene-layout";
import { regionXTicks, type XTick } from "@/features/regional-page/geometry";
import { LD_BINS, LD_NO_DATA_COLOR, LD_REFERENCE_COLOR, ldColor } from "@/features/regional-page/ld";
import { AXIS_BREAK_Q, AXIS_BREAK_TRIGGER_Q } from "@/features/visualizations-next/axis-break";
import { formatQ, niceStep } from "@/features/visualizations-next/plot-ticks";
import { GENOME_WIDE_Q } from "@/lib/constants";
import type { ColocApiResponse } from "./contracts";

export { LD_BINS, LD_NO_DATA_COLOR, LD_REFERENCE_COLOR, ldColor };

export const JOINT_CS_COLOR = "#584199";
export const COHORT1_ACCENT = "#0072B2";
export const COHORT2_ACCENT = "#882255";
export const SECONDARY_WARN_COLOR = "#d97706";
export const GENE_TRACK_COLOR = "#2c4c7e";
export const GENE_TRACK_MUTED = "#6b7280";
export const MIRROR_GENE_ROW_HEIGHT = 22;
export const MIRROR_MAX_GENE_ROWS = 5;

export type MirrorTrackMode = "mlogp" | "pip";
export type LocusCompareMode = "signed_z" | "mlogp";
export type EffectDirectionStatus = "concordant" | "opposite" | "mixed" | "unknown";

export type ColocIntersectionPoint = NonNullable<ColocApiResponse["coloc"]>["intersectionSeries"][number];

export interface MirrorYTick {
  readonly q: number;
  readonly y: number;
  readonly label: string;
}

export interface MirrorYScale {
  readonly active: boolean;
  readonly direction: -1 | 1;
  readonly baselineY: number;
  readonly outerY: number;
  readonly breakMidY: number;
  readonly breakGap: number;
  readonly breakQ: number;
  readonly maxQ: number;
  readonly strongest: number;
  readonly yOf: (q: number) => number;
  readonly ticks: readonly MirrorYTick[];
}

export interface MirrorRenderedPoint {
  readonly point: ColocIntersectionPoint;
  readonly x: number;
  readonly y: number;
  /** In PIP mode, optional Y coordinate of Joint P(SNP | H4) on this half-panel for narrowing lollipop overlay. */
  readonly jointPipY: number | null;
  readonly value: number;
  readonly mlogp: number;
  readonly pip: number | null;
  readonly r2: number | null;
  readonly color: string;
  readonly radius: number;
  readonly opacity: number;
  readonly isLead: boolean;
  readonly inSingleCs: boolean;
  readonly inJointCs: boolean;
  readonly isSecondarySignal: boolean;
  readonly zRank: number;
}

export interface MirrorCalloutAnnotation {
  readonly variantId: string;
  readonly label: string;
  readonly sublabel: string | null;
  readonly x: number;
  readonly y: number;
  readonly labelX: number;
  readonly labelY: number;
  readonly anchor: "start" | "middle" | "end";
  readonly tone: "cs" | "lead" | "secondary";
}

export interface MirrorGeneTrackLayout {
  readonly top: number;
  readonly bottom: number;
  readonly rows: number;
  readonly placed: readonly PlacedGene[];
  readonly hiddenGeneCount: number;
  readonly totalGenes: number;
}

export interface MirrorPlotModel {
  readonly trackMode: MirrorTrackMode;
  readonly width: number;
  readonly height: number;
  readonly padL: number;
  readonly padR: number;
  readonly plotLeft: number;
  readonly plotRight: number;
  readonly topOuterY: number;
  readonly topBaselineY: number;
  readonly midY: number;
  readonly bottomBaselineY: number;
  readonly bottomOuterY: number;
  readonly xAxisY: number;
  readonly xTickLabelY: number;
  readonly xAxisTitleY: number;
  readonly start: number;
  readonly end: number;
  readonly mapX: (pos: number) => number;
  readonly topScale: MirrorYScale;
  readonly bottomScale: MirrorYScale;
  readonly gwsY1: number | null;
  readonly gwsY2: number | null;
  readonly xTicks: readonly XTick[];
  readonly topPoints: readonly MirrorRenderedPoint[];
  readonly bottomPoints: readonly MirrorRenderedPoint[];
  readonly topAnnotations: readonly MirrorCalloutAnnotation[];
  readonly bottomAnnotations: readonly MirrorCalloutAnnotation[];
  readonly pointById: ReadonlyMap<string, ColocIntersectionPoint>;
  readonly topLeadId: string | null;
  readonly bottomLeadId: string | null;
  readonly topSecondaryId: string | null;
  readonly bottomSecondaryId: string | null;
  readonly hasSingleCohortPips: boolean;
  readonly geneTrack: MirrorGeneTrackLayout | null;
}

export interface LocusCompareAxisTick {
  readonly value: number;
  readonly pos: number;
  readonly label: string;
}

export interface LocusComparePoint {
  readonly point: ColocIntersectionPoint;
  readonly x: number;
  readonly y: number;
  readonly val1: number;
  readonly val2: number;
  readonly z1: number | null;
  readonly z2: number | null;
  readonly color: string;
  readonly radius: number;
  readonly opacity: number;
  readonly isLead1: boolean;
  readonly isLead2: boolean;
  readonly inJointCs: boolean;
  readonly zRank: number;
}

export interface LocusCompareModel {
  readonly mode: LocusCompareMode;
  readonly width: number;
  readonly height: number;
  readonly plotLeft: number;
  readonly plotRight: number;
  readonly plotTop: number;
  readonly plotBottom: number;
  readonly zeroX: number | null;
  readonly zeroY: number | null;
  readonly gwsX: number | null;
  readonly gwsY: number | null;
  readonly xBreakActive: boolean;
  readonly yBreakActive: boolean;
  readonly xBreakMid: number;
  readonly yBreakMid: number;
  readonly breakGap: number;
  readonly xTicks: readonly LocusCompareAxisTick[];
  readonly yTicks: readonly LocusCompareAxisTick[];
  readonly points: readonly LocusComparePoint[];
  readonly pointById: ReadonlyMap<string, LocusComparePoint>;
  /** Pearson r of aligned signed Wald Z1 vs Z2 across active variants (|Z1|>=2 or |Z2|>=2), falling back to all SNPs. */
  readonly pearsonRZ: number | null;
  readonly pearsonSampleCount: number;
  readonly topJointCallout: {
    readonly variantId: string;
    readonly label: string;
    readonly x: number;
    readonly y: number;
  } | null;
}

export interface ResearcherColocSummary {
  /** Conditional colocalization ratio PP_H4 / (PP_H3 + PP_H4) when PP_H3 + PP_H4 >= 0.05. */
  readonly conditionalH4GivenBoth: number | null;
  readonly directionStatus: EffectDirectionStatus;
  readonly topJointVariantId: string | null;
  readonly topJointLabel: string | null;
  readonly topJointPip: number | null;
  readonly topJointR2_1: number | null;
  readonly topJointR2_2: number | null;
  readonly leadDistanceBp: number | null;
  readonly sameCohortLead: boolean | null;
  /** Suggested narrower window (kb) when a multi-signal warning lies far from window center. */
  readonly focalWindowSuggestionKb: number | null;
  readonly focalWindowReason: string | null;
}

const clamp = (value: number, low: number, high: number): number =>
  value < low ? low : value > high ? high : value;

function buildHalfMlogpScale(
  baselineY: number,
  outerY: number,
  strongestRaw: number,
): MirrorYScale {
  const strongest = Number.isFinite(strongestRaw) && strongestRaw > 0 ? strongestRaw : 0;
  const direction: -1 | 1 = outerY < baselineY ? -1 : 1;
  const span = Math.abs(outerY - baselineY);
  const active = strongest > AXIS_BREAK_TRIGGER_Q;
  const breakGap = 5;
  const breakQ = AXIS_BREAK_Q;
  const innerFraction = 0.54;
  const breakMidY = baselineY + direction * (span * innerFraction);
  const maxQ = active
    ? Math.max(AXIS_BREAK_TRIGGER_Q + 10, strongest * 1.06)
    : Math.min(AXIS_BREAK_TRIGGER_Q, Math.max(10, strongest * 1.1));

  const yOf = (q: number): number => {
    const bounded = clamp(Number.isFinite(q) ? q : 0, 0, maxQ);
    if (!active) {
      return baselineY + direction * (bounded / maxQ) * span;
    }
    const innerSpan = Math.max(1, span * innerFraction - breakGap);
    if (bounded <= breakQ) {
      return baselineY + direction * (bounded / breakQ) * innerSpan;
    }
    const outerSpan = Math.max(1, span * (1 - innerFraction) - breakGap);
    const upperFraction = (bounded - breakQ) / Math.max(1e-9, maxQ - breakQ);
    return baselineY + direction * (span * innerFraction + breakGap + upperFraction * outerSpan);
  };

  const rawStops: { readonly q: number; readonly step: number }[] = [];
  if (!active) {
    const step = niceStep(maxQ, 3);
    const count = Math.floor(maxQ / step + 1e-9);
    for (let k = 1; k <= count; k += 1) {
      rawStops.push({ q: k * step, step });
    }
  } else {
    rawStops.push({ q: 10, step: 10 }, { q: breakQ, step: 10 });
    const upperStep = niceStep(maxQ - breakQ, 2);
    const firstUpper = (Math.floor(breakQ / upperStep + 1e-9) + 1) * upperStep;
    for (let stop = firstUpper; stop < maxQ - 1e-9; stop += upperStep) {
      if (stop - breakQ < upperStep * 0.4) continue;
      if (maxQ - stop < upperStep * 0.45) continue;
      rawStops.push({ q: stop, step: upperStep });
    }
    rawStops.push({ q: maxQ, step: Math.max(1, upperStep) });
  }

  const ticks: MirrorYTick[] = [];
  for (const { q, step } of rawStops) {
    const y = yOf(q);
    if (Math.abs(y - baselineY) < 10) continue;
    const prev = ticks[ticks.length - 1];
    if (prev && Math.abs(y - prev.y) < 12) {
      if (active && q === maxQ) {
        ticks[ticks.length - 1] = { q, y, label: formatQ(Math.round(q), 1) };
      }
      continue;
    }
    const displayQ = active && q === maxQ ? Math.round(q) : q;
    const displayStep = active && q === maxQ ? 1 : step;
    ticks.push({ q, y, label: formatQ(displayQ, displayStep) });
  }

  return {
    active,
    direction,
    baselineY,
    outerY,
    breakMidY,
    breakGap,
    breakQ,
    maxQ,
    strongest,
    yOf,
    ticks,
  };
}

function buildHalfPipScale(
  baselineY: number,
  outerY: number,
  strongestPip: number,
): MirrorYScale {
  const direction: -1 | 1 = outerY < baselineY ? -1 : 1;
  const span = Math.abs(outerY - baselineY);
  const yOf = (pip: number): number => {
    const bounded = clamp(Number.isFinite(pip) ? pip : 0, 0, 1);
    return baselineY + direction * bounded * span;
  };
  const stops = [0.25, 0.5, 0.75, 1.0];
  const ticks: MirrorYTick[] = stops.map((q) => ({
    q,
    y: yOf(q),
    label: q === 1 ? "1.0" : q.toFixed(2).replace(/0$/, ""),
  }));
  return {
    active: false,
    direction,
    baselineY,
    outerY,
    breakMidY: baselineY,
    breakGap: 0,
    breakQ: 1,
    maxQ: 1,
    strongest: clamp(strongestPip, 0, 1),
    yOf,
    ticks,
  };
}

function parseVariantPos(variantId: string | null | undefined): number | null {
  if (!variantId) return null;
  const parts = variantId.split(":");
  if (parts.length < 2) return null;
  const pos = Number(parts[1]);
  return Number.isSafeInteger(pos) && pos > 0 ? pos : null;
}

function resolvePanelLeadVariantId(
  series: readonly ColocIntersectionPoint[],
  ldRefVariantId: string | null | undefined,
  csLeadVariantId: string | null | undefined,
  which: 1 | 2,
): string | null {
  if (series.length === 0) return null;
  const getR2 = (pt: ColocIntersectionPoint) => (which === 1 ? pt.r2_1 : pt.r2_2);
  const getMlogp = (pt: ColocIntersectionPoint) => (which === 1 ? pt.mlogp1 : pt.mlogp2);

  if (ldRefVariantId) {
    const exact = series.find((pt) => pt.variantId === ldRefVariantId);
    if (exact) return exact.variantId;
    const refPos = parseVariantPos(ldRefVariantId);
    if (refPos !== null) {
      const byPosAndR2 = series.find((pt) => pt.pos === refPos && getR2(pt) === 1);
      if (byPosAndR2) return byPosAndR2.variantId;
      const byPos = series.find((pt) => pt.pos === refPos);
      if (byPos) return byPos.variantId;
    }
  }

  if (csLeadVariantId) {
    const exactCs = series.find((pt) => pt.variantId === csLeadVariantId);
    if (exactCs) return exactCs.variantId;
    const csPos = parseVariantPos(csLeadVariantId);
    if (csPos !== null) {
      const byPos = series.find((pt) => pt.pos === csPos);
      if (byPos) return byPos.variantId;
    }
  }

  let best: ColocIntersectionPoint | null = null;
  let bestMlogp = -1;
  for (const pt of series) {
    const m = getMlogp(pt);
    if (m === null || !Number.isFinite(m)) continue;
    const r2 = getR2(pt);
    if (r2 === 1 && m > bestMlogp) {
      best = pt;
      bestMlogp = m;
    }
  }
  if (best) return best.variantId;

  for (const pt of series) {
    const m = getMlogp(pt);
    if (m !== null && Number.isFinite(m) && m > bestMlogp) {
      best = pt;
      bestMlogp = m;
    }
  }
  return best?.variantId ?? null;
}

function resolveSecondarySignalVariantId(
  response: ColocApiResponse,
  series: readonly ColocIntersectionPoint[],
  which: 1 | 2,
): string | null {
  const warn = response.coloc?.multiSignalWarnings.find((w) => w.cohort === which);
  if (!warn) return null;
  const exact = series.find((pt) => pt.variantId === warn.secondaryVariantId);
  if (exact) return exact.variantId;
  const byPos = series.find((pt) => pt.pos === warn.secondaryPos);
  return byPos?.variantId ?? null;
}

function ldPointStyle(
  r2: number | null,
  isLead: boolean,
  inSingleCs: boolean,
  inJointCs: boolean,
  isSecondarySignal: boolean,
): {
  readonly color: string;
  readonly radius: number;
  readonly opacity: number;
  readonly zRank: number;
} {
  if (inJointCs && isLead) {
    return { color: JOINT_CS_COLOR, radius: 5.8, opacity: 1, zRank: 105 };
  }
  if (inJointCs) {
    return { color: JOINT_CS_COLOR, radius: 4.5, opacity: 1, zRank: 100 };
  }
  if (isLead) {
    return { color: LD_REFERENCE_COLOR, radius: 5.4, opacity: 1, zRank: 90 };
  }
  if (isSecondarySignal) {
    return { color: SECONDARY_WARN_COLOR, radius: 5.2, opacity: 1, zRank: 85 };
  }
  const color = ldColor(r2);
  if (inSingleCs) {
    return { color, radius: 3.6, opacity: 0.96, zRank: 70 };
  }
  if (r2 === null || !Number.isFinite(r2)) {
    return { color, radius: 2.1, opacity: 0.5, zRank: 0 };
  }
  if (r2 >= 0.8) return { color, radius: 3.2, opacity: 0.95, zRank: 50 };
  if (r2 >= 0.6) return { color, radius: 3.0, opacity: 0.92, zRank: 40 };
  if (r2 >= 0.4) return { color, radius: 2.8, opacity: 0.88, zRank: 30 };
  if (r2 >= 0.2) return { color, radius: 2.6, opacity: 0.84, zRank: 20 };
  return { color, radius: 2.3, opacity: 0.58, zRank: 10 };
}

export function diamondPoints(cx: number, cy: number, r: number): string {
  return `${cx.toFixed(1)},${(cy - r).toFixed(1)} ${(cx + r).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + r).toFixed(1)} ${(cx - r).toFixed(1)},${cy.toFixed(1)}`;
}

export function trianglePoints(cx: number, cy: number, r: number, pointUp: boolean): string {
  if (pointUp) {
    return `${cx.toFixed(1)},${(cy - r).toFixed(1)} ${(cx + r * 0.95).toFixed(1)},${(cy + r * 0.78).toFixed(1)} ${(cx - r * 0.95).toFixed(1)},${(cy + r * 0.78).toFixed(1)}`;
  }
  return `${cx.toFixed(1)},${(cy + r).toFixed(1)} ${(cx + r * 0.95).toFixed(1)},${(cy - r * 0.78).toFixed(1)} ${(cx - r * 0.95).toFixed(1)},${(cy - r * 0.78).toFixed(1)}`;
}

function shortVariantLabel(pt: ColocIntersectionPoint): string {
  if (pt.rsid) return pt.rsid;
  return `${pt.chrom}:${pt.pos.toLocaleString("en-US")}`;
}

function buildPanelCallouts(
  points: readonly MirrorRenderedPoint[],
  topJointId: string | null,
  leadId: string | null,
  secondaryId: string | null,
  secondaryCondZ: number | null,
  direction: -1 | 1,
  plotLeft: number,
  plotRight: number,
  outerY: number,
  baselineY: number,
): MirrorCalloutAnnotation[] {
  const byId = new Map(points.map((p) => [p.point.variantId, p]));
  const candidates: {
    readonly pt: MirrorRenderedPoint;
    readonly label: string;
    readonly sublabel: string | null;
    readonly tone: "cs" | "lead" | "secondary";
  }[] = [];

  if (topJointId) {
    const pt = byId.get(topJointId);
    if (pt) {
      candidates.push({
        pt,
        label: shortVariantLabel(pt.point),
        sublabel: `PIP ${pt.point.snpPpH4.toFixed(2)}`,
        tone: "cs",
      });
    }
  }
  if (leadId && leadId !== topJointId) {
    const pt = byId.get(leadId);
    if (pt) {
      candidates.push({
        pt,
        label: shortVariantLabel(pt.point),
        sublabel: "lead",
        tone: "lead",
      });
    }
  }
  if (secondaryId && secondaryId !== topJointId && secondaryId !== leadId) {
    const pt = byId.get(secondaryId);
    if (pt) {
      candidates.push({
        pt,
        label: shortVariantLabel(pt.point),
        sublabel: secondaryCondZ !== null ? `2° Zc=${secondaryCondZ.toFixed(1)}` : "2° signal",
        tone: "secondary",
      });
    }
  }

  const placed: MirrorCalloutAnnotation[] = [];
  for (const cand of candidates) {
    const { pt } = cand;
    // Skip if too close horizontally to an already placed higher-priority callout in the same panel.
    if (placed.some((p) => Math.abs(p.x - pt.x) < 76 && Math.abs(p.y - pt.y) < 28)) {
      continue;
    }
    const nearRight = pt.x > plotRight - 96;
    const nearLeft = pt.x < plotLeft + 96;
    const anchor: "start" | "middle" | "end" = nearRight ? "end" : nearLeft ? "start" : "start";
    const dx = anchor === "end" ? -9 : 9;
    const labelX = clamp(pt.x + dx, plotLeft + 4, plotRight - 4);
    const minY = Math.min(outerY, baselineY) + 11;
    const maxY = Math.max(outerY, baselineY) - 6;
    const preferredY = direction === -1 ? pt.y - 3 : pt.y + 9;
    const labelY = clamp(preferredY, minY, maxY);
    placed.push({
      variantId: pt.point.variantId,
      label: cand.label,
      sublabel: cand.sublabel,
      x: pt.x,
      y: pt.y,
      labelX,
      labelY,
      anchor,
      tone: cand.tone,
    });
  }
  return placed;
}

export function buildMirrorPlotModel(
  response: ColocApiResponse,
  options?: {
    readonly trackMode?: MirrorTrackMode;
    readonly width?: number;
    readonly halfHeight?: number;
    readonly topPad?: number;
    readonly footerPad?: number;
  },
): MirrorPlotModel {
  const trackMode: MirrorTrackMode = options?.trackMode ?? "mlogp";
  const width = options?.width ?? 700;
  const halfHeight = options?.halfHeight ?? 132;
  const padL = 54;
  const padR = 18;
  const topPad = options?.topPad ?? 14;
  const footerPad = options?.footerPad ?? 8;
  const centerGap = 6;

  const plotLeft = padL;
  const plotRight = width - padR;
  const plotW = Math.max(1, plotRight - plotLeft);

  const topOuterY = topPad;
  const topBaselineY = topOuterY + halfHeight;
  const midY = topBaselineY + centerGap;
  const bottomBaselineY = midY + centerGap;
  const bottomOuterY = bottomBaselineY + halfHeight;

  const xAxisY = bottomOuterY + 6;
  const xTickLabelY = xAxisY + 14;
  const xAxisTitleY = xAxisY + 29;

  const start = response.window.start;
  const end = Math.max(start + 1, response.window.end);
  const mapX = (pos: number) => plotLeft + ((pos - start) / (end - start)) * plotW;

  const series = response.coloc?.intersectionSeries ?? [];
  let strongest1 = 0;
  let strongest2 = 0;
  let maxPip1 = 0;
  let maxPip2 = 0;
  let hasSingleCohortPips = false;
  const pointById = new Map<string, ColocIntersectionPoint>();

  for (const pt of series) {
    pointById.set(pt.variantId, pt);
    if (pt.mlogp1 !== null && Number.isFinite(pt.mlogp1) && pt.mlogp1 > strongest1) {
      strongest1 = pt.mlogp1;
    }
    if (pt.mlogp2 !== null && Number.isFinite(pt.mlogp2) && pt.mlogp2 > strongest2) {
      strongest2 = pt.mlogp2;
    }
    if (typeof pt.pip1 === "number" && Number.isFinite(pt.pip1)) {
      hasSingleCohortPips = true;
      if (pt.pip1 > maxPip1) maxPip1 = pt.pip1;
    }
    if (typeof pt.pip2 === "number" && Number.isFinite(pt.pip2)) {
      hasSingleCohortPips = true;
      if (pt.pip2 > maxPip2) maxPip2 = pt.pip2;
    }
  }

  const topScale =
    trackMode === "pip"
      ? buildHalfPipScale(topBaselineY, topOuterY, maxPip1)
      : buildHalfMlogpScale(topBaselineY, topOuterY, strongest1);
  const bottomScale =
    trackMode === "pip"
      ? buildHalfPipScale(bottomBaselineY, bottomOuterY, maxPip2)
      : buildHalfMlogpScale(bottomBaselineY, bottomOuterY, strongest2);

  const gwsY1 = trackMode === "mlogp" ? topScale.yOf(GENOME_WIDE_Q) : null;
  const gwsY2 = trackMode === "mlogp" ? bottomScale.yOf(GENOME_WIDE_Q) : null;
  const xTicks = regionXTicks({ start, end }, 6);

  const topLeadId = resolvePanelLeadVariantId(
    series,
    response.cohort1.ldRefVariantId,
    response.coloc?.cohort1Cs?.leadVariantId,
    1,
  );
  const bottomLeadId = resolvePanelLeadVariantId(
    series,
    response.cohort2.ldRefVariantId,
    response.coloc?.cohort2Cs?.leadVariantId,
    2,
  );
  const topSecondaryId = resolveSecondarySignalVariantId(response, series, 1);
  const bottomSecondaryId = resolveSecondarySignalVariantId(response, series, 2);

  const topPoints: MirrorRenderedPoint[] = [];
  const bottomPoints: MirrorRenderedPoint[] = [];

  for (const pt of series) {
    const x = mapX(pt.pos);
    const pip1 = typeof pt.pip1 === "number" && Number.isFinite(pt.pip1) ? pt.pip1 : null;
    const pip2 = typeof pt.pip2 === "number" && Number.isFinite(pt.pip2) ? pt.pip2 : null;

    if (pt.mlogp1 !== null && Number.isFinite(pt.mlogp1)) {
      const isLead = pt.variantId === topLeadId;
      const inSingleCs = pt.inCs1 === true;
      const isSecondarySignal = pt.variantId === topSecondaryId;
      const style = ldPointStyle(pt.r2_1, isLead, inSingleCs, pt.inJointCs, isSecondarySignal);
      const val = trackMode === "pip" ? (pip1 ?? 0) : pt.mlogp1;
      topPoints.push({
        point: pt,
        x,
        y: topScale.yOf(val),
        jointPipY: trackMode === "pip" && pt.inJointCs ? topScale.yOf(pt.snpPpH4) : null,
        value: val,
        mlogp: pt.mlogp1,
        pip: pip1,
        r2: pt.r2_1,
        color: style.color,
        radius: style.radius,
        opacity: style.opacity,
        isLead,
        inSingleCs,
        inJointCs: pt.inJointCs,
        isSecondarySignal,
        zRank: style.zRank,
      });
    }
    if (pt.mlogp2 !== null && Number.isFinite(pt.mlogp2)) {
      const isLead = pt.variantId === bottomLeadId;
      const inSingleCs = pt.inCs2 === true;
      const isSecondarySignal = pt.variantId === bottomSecondaryId;
      const style = ldPointStyle(pt.r2_2, isLead, inSingleCs, pt.inJointCs, isSecondarySignal);
      const val = trackMode === "pip" ? (pip2 ?? 0) : pt.mlogp2;
      bottomPoints.push({
        point: pt,
        x,
        y: bottomScale.yOf(val),
        jointPipY: trackMode === "pip" && pt.inJointCs ? bottomScale.yOf(pt.snpPpH4) : null,
        value: val,
        mlogp: pt.mlogp2,
        pip: pip2,
        r2: pt.r2_2,
        color: style.color,
        radius: style.radius,
        opacity: style.opacity,
        isLead,
        inSingleCs,
        inJointCs: pt.inJointCs,
        isSecondarySignal,
        zRank: style.zRank,
      });
    }
  }

  const sortZ = (a: MirrorRenderedPoint, b: MirrorRenderedPoint) =>
    a.zRank - b.zRank || a.value - b.value || a.point.pos - b.point.pos;
  topPoints.sort(sortZ);
  bottomPoints.sort(sortZ);

  const topJointId = response.coloc?.jointCs[0]?.variantId ?? null;
  const warn1CondZ = response.coloc?.multiSignalWarnings.find((w) => w.cohort === 1)?.conditionalZ ?? null;
  const warn2CondZ = response.coloc?.multiSignalWarnings.find((w) => w.cohort === 2)?.conditionalZ ?? null;

  const topAnnotations = buildPanelCallouts(
    topPoints,
    topJointId,
    topLeadId,
    topSecondaryId,
    warn1CondZ,
    -1,
    plotLeft,
    plotRight,
    topOuterY,
    topBaselineY,
  );
  const bottomAnnotations = buildPanelCallouts(
    bottomPoints,
    topJointId,
    bottomLeadId,
    bottomSecondaryId,
    warn2CondZ,
    1,
    plotLeft,
    plotRight,
    bottomOuterY,
    bottomBaselineY,
  );

  let geneTrack: MirrorGeneTrackLayout | null = null;
  const rawGenes: readonly RegionGene[] = (response.genes ?? []).filter(
    (g) => g.end >= start && g.start <= end,
  );
  if (rawGenes.length > 0) {
    const coding = rawGenes.filter(isCodingGene);
    const displayGenes = coding.length > 0 ? coding : rawGenes;
    const bpPerPx = (end - start) / plotW;
    const layout = packGenes(displayGenes, {
      bpPerPx,
      minWidthPx: 6,
      gapPx: 10,
      labelWidthPx: (name) => name.length * 6.0 + 8,
      view: { start, end },
    });
    const visibleRows = Math.min(MIRROR_MAX_GENE_ROWS, Math.max(1, layout.rows));
    const visiblePlaced = layout.placed.filter((p) => p.row < visibleRows);
    const hiddenGeneCount = layout.placed.length - visiblePlaced.length;
    const trackTop = xAxisTitleY + 12;
    const extraNoteH = hiddenGeneCount > 0 ? 14 : 0;
    const trackBottom = trackTop + 4 + visibleRows * MIRROR_GENE_ROW_HEIGHT + extraNoteH;
    geneTrack = {
      top: trackTop,
      bottom: trackBottom,
      rows: visibleRows,
      placed: visiblePlaced,
      hiddenGeneCount,
      totalGenes: displayGenes.length,
    };
  }

  const height = (geneTrack ? geneTrack.bottom : xAxisTitleY + 6) + footerPad;

  return {
    trackMode,
    width,
    height,
    padL,
    padR,
    plotLeft,
    plotRight,
    topOuterY,
    topBaselineY,
    midY,
    bottomBaselineY,
    bottomOuterY,
    xAxisY,
    xTickLabelY,
    xAxisTitleY,
    start,
    end,
    mapX,
    topScale,
    bottomScale,
    gwsY1,
    gwsY2,
    xTicks,
    topPoints,
    bottomPoints,
    topAnnotations,
    bottomAnnotations,
    pointById,
    topLeadId,
    bottomLeadId,
    topSecondaryId,
    bottomSecondaryId,
    hasSingleCohortPips,
    geneTrack,
  };
}

function buildLinearAxis(
  minVal: number,
  maxVal: number,
  pxStart: number,
  pxEnd: number,
  targetTicks = 4,
): {
  readonly map: (v: number) => number;
  readonly ticks: readonly LocusCompareAxisTick[];
} {
  const span = Math.max(1e-6, maxVal - minVal);
  const map = (v: number) => pxStart + ((clamp(v, minVal, maxVal) - minVal) / span) * (pxEnd - pxStart);
  const step = niceStep(span, targetTicks);
  const first = Math.ceil(minVal / step - 1e-9) * step;
  const ticks: LocusCompareAxisTick[] = [];
  for (let v = first; v <= maxVal + 1e-9; v += step) {
    const clean = Math.abs(v) < 1e-9 ? 0 : v;
    const pos = map(clean);
    const prev = ticks[ticks.length - 1];
    if (prev && Math.abs(pos - prev.pos) < 18) continue;
    ticks.push({ value: clean, pos, label: formatQ(clean, step) });
  }
  return { map, ticks };
}

function computePearsonR(pairs: readonly [number, number][]): number | null {
  if (pairs.length < 3) return null;
  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of pairs) {
    sumX += x;
    sumY += y;
  }
  const mx = sumX / pairs.length;
  const my = sumY / pairs.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of pairs) {
    const dx = x - mx;
    const dy = y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const den = Math.sqrt(sxx * syy);
  if (!(den > 0) || !Number.isFinite(den)) return null;
  return clamp(sxy / den, -1, 1);
}

/**
 * Build the synchronized LocusCompare scatter model (`Signed Z1 vs Z2` default,
 * or classic `-log10(p1) vs -log10(p2)` with piecewise break above 20).
 *
 * Signed Z uses allele-aligned `beta1 / se1` vs `beta2 / se2` — visually separating
 * concordant H4 (clean Q1/Q3 diagonal), antagonistic pleiotropy (Q2/Q4 diagonal),
 * distinct H3 signals (perpendicular L-shape along the axes), and multi-signal loci.
 */
export function buildLocusCompareModel(
  response: ColocApiResponse,
  options?: {
    readonly mode?: LocusCompareMode;
    readonly width?: number;
    readonly height?: number;
  },
): LocusCompareModel {
  const mode: LocusCompareMode = options?.mode ?? "signed_z";
  const width = options?.width ?? 330;
  const height = options?.height ?? 316;
  const plotLeft = 46;
  const plotRight = width - 16;
  const plotTop = 16;
  const plotBottom = height - 42;

  const series = response.coloc?.intersectionSeries ?? [];
  const lead1Id = resolvePanelLeadVariantId(
    series,
    response.cohort1.ldRefVariantId,
    response.coloc?.cohort1Cs?.leadVariantId,
    1,
  );
  const lead2Id = resolvePanelLeadVariantId(
    series,
    response.cohort2.ldRefVariantId,
    response.coloc?.cohort2Cs?.leadVariantId,
    2,
  );

  // Compute aligned signed Wald Z pairs for correlation & signed_z mode.
  const allZPairs: [number, number][] = [];
  const activeZPairs: [number, number][] = [];
  let minZ1 = 0;
  let maxZ1 = 0;
  let minZ2 = 0;
  let maxZ2 = 0;
  let maxM1 = 0;
  let maxM2 = 0;

  const enriched = series.map((pt) => {
    const z1 =
      Number.isFinite(pt.beta1) && Number.isFinite(pt.se1) && pt.se1 > 0
        ? pt.beta1 / pt.se1
        : null;
    const z2 =
      Number.isFinite(pt.beta2) && Number.isFinite(pt.se2) && pt.se2 > 0
        ? pt.beta2 / pt.se2
        : null;
    if (z1 !== null && z2 !== null) {
      allZPairs.push([z1, z2]);
      if (Math.abs(z1) >= 2 || Math.abs(z2) >= 2) {
        activeZPairs.push([z1, z2]);
      }
      if (z1 < minZ1) minZ1 = z1;
      if (z1 > maxZ1) maxZ1 = z1;
      if (z2 < minZ2) minZ2 = z2;
      if (z2 > maxZ2) maxZ2 = z2;
    }
    if (pt.mlogp1 !== null && Number.isFinite(pt.mlogp1) && pt.mlogp1 > maxM1) maxM1 = pt.mlogp1;
    if (pt.mlogp2 !== null && Number.isFinite(pt.mlogp2) && pt.mlogp2 > maxM2) maxM2 = pt.mlogp2;
    return { pt, z1, z2 };
  });

  const corrPairs = activeZPairs.length >= 5 ? activeZPairs : allZPairs;
  const pearsonRZ = computePearsonR(corrPairs);

  let mapX: (v: number) => number;
  let mapY: (v: number) => number;
  let xTicks: readonly LocusCompareAxisTick[];
  let yTicks: readonly LocusCompareAxisTick[];
  let zeroX: number | null = null;
  let zeroY: number | null = null;
  let gwsX: number | null = null;
  let gwsY: number | null = null;
  let xBreakActive = false;
  let yBreakActive = false;
  let xBreakMid = plotLeft;
  let yBreakMid = plotBottom;
  const breakGap = 5;

  if (mode === "signed_z") {
    const span1 = Math.max(4, maxZ1 - minZ1);
    const span2 = Math.max(4, maxZ2 - minZ2);
    const xMin = Math.min(-1, minZ1 - span1 * 0.08);
    const xMax = Math.max(1, maxZ1 + span1 * 0.08);
    const yMin = Math.min(-1, minZ2 - span2 * 0.08);
    const yMax = Math.max(1, maxZ2 + span2 * 0.08);
    const xAxis = buildLinearAxis(xMin, xMax, plotLeft, plotRight, 4);
    const yAxis = buildLinearAxis(yMin, yMax, plotBottom, plotTop, 4);
    mapX = xAxis.map;
    mapY = yAxis.map;
    xTicks = xAxis.ticks;
    yTicks = yAxis.ticks;
    zeroX = mapX(0);
    zeroY = mapY(0);
  } else {
    // Reuse piecewise mlogp scales horizontally (left -> right) and vertically (bottom -> top).
    const xScale = buildHalfMlogpScale(plotLeft, plotRight, maxM1);
    const yScale = buildHalfMlogpScale(plotBottom, plotTop, maxM2);
    mapX = xScale.yOf;
    mapY = yScale.yOf;
    xTicks = [
      { value: 0, pos: plotLeft, label: "0" },
      ...xScale.ticks.map((t) => ({ value: t.q, pos: t.y, label: t.label })),
    ];
    yTicks = [
      { value: 0, pos: plotBottom, label: "0" },
      ...yScale.ticks.map((t) => ({ value: t.q, pos: t.y, label: t.label })),
    ];
    gwsX = mapX(GENOME_WIDE_Q);
    gwsY = mapY(GENOME_WIDE_Q);
    xBreakActive = xScale.active;
    yBreakActive = yScale.active;
    xBreakMid = xScale.breakMidY;
    yBreakMid = yScale.breakMidY;
  }

  const points: LocusComparePoint[] = [];
  const pointById = new Map<string, LocusComparePoint>();

  for (const { pt, z1, z2 } of enriched) {
    const val1 = mode === "signed_z" ? z1 : pt.mlogp1;
    const val2 = mode === "signed_z" ? z2 : pt.mlogp2;
    if (val1 === null || val2 === null || !Number.isFinite(val1) || !Number.isFinite(val2)) {
      continue;
    }
    const isLead1 = pt.variantId === lead1Id;
    const isLead2 = pt.variantId === lead2Id;
    const r2Display = pt.r2_1 ?? pt.r2_2;
    const style = ldPointStyle(r2Display, isLead1 || isLead2, false, pt.inJointCs, false);
    const rendered: LocusComparePoint = {
      point: pt,
      x: mapX(val1),
      y: mapY(val2),
      val1,
      val2,
      z1,
      z2,
      color: style.color,
      radius: style.radius,
      opacity: style.opacity,
      isLead1,
      isLead2,
      inJointCs: pt.inJointCs,
      zRank: style.zRank,
    };
    points.push(rendered);
    pointById.set(pt.variantId, rendered);
  }

  points.sort(
    (a, b) =>
      a.zRank - b.zRank ||
      Math.hypot(a.val1, a.val2) - Math.hypot(b.val1, b.val2) ||
      a.point.pos - b.point.pos,
  );

  const topJointId = response.coloc?.jointCs[0]?.variantId ?? null;
  const topJointRendered = topJointId ? (pointById.get(topJointId) ?? null) : null;
  const topJointCallout = topJointRendered
    ? {
        variantId: topJointRendered.point.variantId,
        label: shortVariantLabel(topJointRendered.point),
        x: topJointRendered.x,
        y: topJointRendered.y,
      }
    : null;

  return {
    mode,
    width,
    height,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    zeroX,
    zeroY,
    gwsX,
    gwsY,
    xBreakActive,
    yBreakActive,
    xBreakMid,
    yBreakMid,
    breakGap,
    xTicks,
    yTicks,
    points,
    pointById,
    pearsonRZ,
    pearsonSampleCount: corrPairs.length,
    topJointCallout,
  };
}

export function summarizeColocForResearcher(response: ColocApiResponse): ResearcherColocSummary {
  const coloc = response.coloc;
  const pp = coloc?.posteriors ?? null;
  const bothMass = pp ? pp.ppH3 + pp.ppH4 : 0;
  const conditionalH4GivenBoth = pp && bothMass >= 0.05 ? pp.ppH4 / bothMass : null;

  const jointCs = coloc?.jointCs ?? [];
  const topJoint = jointCs[0] ?? null;

  // Determine aligned effect-direction concordance across top credible-set variants (PIP >= 0.05, or top variant).
  const dirSample = jointCs.filter((s, idx) => idx === 0 || s.pip >= 0.05);
  let posCount = 0;
  let negCount = 0;
  for (const s of dirSample) {
    if (
      typeof s.beta1 === "number" &&
      Number.isFinite(s.beta1) &&
      typeof s.beta2 === "number" &&
      Number.isFinite(s.beta2) &&
      s.beta1 !== 0 &&
      s.beta2 !== 0
    ) {
      if (s.beta1 * s.beta2 > 0) posCount += 1;
      else negCount += 1;
    }
  }
  const directionStatus: EffectDirectionStatus =
    posCount > 0 && negCount === 0
      ? "concordant"
      : negCount > 0 && posCount === 0
        ? "opposite"
        : posCount > 0 && negCount > 0
          ? "mixed"
          : "unknown";

  const series = coloc?.intersectionSeries ?? [];
  const lead1Id = resolvePanelLeadVariantId(
    series,
    response.cohort1.ldRefVariantId,
    coloc?.cohort1Cs?.leadVariantId,
    1,
  );
  const lead2Id = resolvePanelLeadVariantId(
    series,
    response.cohort2.ldRefVariantId,
    coloc?.cohort2Cs?.leadVariantId,
    2,
  );
  const lead1Pos = parseVariantPos(lead1Id) ?? parseVariantPos(coloc?.cohort1Cs?.leadVariantId);
  const lead2Pos = parseVariantPos(lead2Id) ?? parseVariantPos(coloc?.cohort2Cs?.leadVariantId);
  const leadDistanceBp =
    lead1Pos !== null && lead2Pos !== null ? Math.abs(lead1Pos - lead2Pos) : null;
  const sameCohortLead =
    lead1Pos !== null && lead2Pos !== null ? lead1Pos === lead2Pos : null;

  const topSeriesPt = topJoint ? series.find((p) => p.variantId === topJoint.variantId) : null;

  // Suggest narrowing the focal window if an independent secondary signal sits far in the flank.
  let focalWindowSuggestionKb: number | null = null;
  let focalWindowReason: string | null = null;
  const warnings = coloc?.multiSignalWarnings ?? [];
  if (warnings.length > 0 && response.window.windowKb > 100) {
    const farthest = warnings.reduce(
      (best, w) => {
        const dist = Math.abs(w.secondaryPos - response.window.centerPos);
        return dist > best.dist ? { dist, warn: w } : best;
      },
      { dist: -1, warn: warnings[0] },
    );
    if (response.window.windowKb > 250 && farthest.dist >= 110_000) {
      focalWindowSuggestionKb = 250;
      focalWindowReason = `Secondary signal lies ${Math.round(farthest.dist / 1000)} kb from locus center; test a focal 250 kb window to check flanking-peak sensitivity.`;
    } else if (response.window.windowKb > 100 && farthest.dist >= 55_000) {
      focalWindowSuggestionKb = 100;
      focalWindowReason = `Secondary signal lies ${Math.round(farthest.dist / 1000)} kb from locus center; test a tight 100 kb focal window.`;
    }
  }

  return {
    conditionalH4GivenBoth,
    directionStatus,
    topJointVariantId: topJoint?.variantId ?? null,
    topJointLabel: topJoint ? (topJoint.rsid ?? topJoint.variantId) : null,
    topJointPip: topJoint?.pip ?? null,
    topJointR2_1: topJoint?.r2_1 ?? topSeriesPt?.r2_1 ?? null,
    topJointR2_2: topJoint?.r2_2 ?? topSeriesPt?.r2_2 ?? null,
    leadDistanceBp,
    sameCohortLead,
    focalWindowSuggestionKb,
    focalWindowReason,
  };
}
