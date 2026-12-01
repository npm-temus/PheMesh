import {
  serializeExportMetadata,
  type ExportMetadata,
} from "@/features/visualizations-next/export-metadata";
import type { VisualizationFamily } from "@/features/visualizations-next/contracts";
import { QQ_STRATUM_COLORS } from "@/features/visualizations-next/phenotype/qq/qq-palette";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const GEOMETRIC_STYLE_PROPERTIES = [
  "color",
  "fill",
  "fill-opacity",
  "opacity",
  "stroke",
  "stroke-dasharray",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-opacity",
  "stroke-width",
  "visibility",
] as const;
const TEXT_STYLE_PROPERTIES = [
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "text-anchor",
] as const;
const PORTABLE_STYLE_PROPERTIES = [
  ...GEOMETRIC_STYLE_PROPERTIES,
  ...TEXT_STYLE_PROPERTIES,
] as const;
/** Elements that never render text directly and should never receive `font-*`, `letter-spacing`, or `text-anchor`. */
const NON_TEXT_SVG_TAGS = new Set([
  "circle",
  "ellipse",
  "line",
  "rect",
  "path",
  "polyline",
  "polygon",
  "g",
]);
/** Leaf geometric primitives that can skip `getComputedStyle` when unstyled via CSS classes and already attributed inline. */
const LEAF_GEOMETRIC_SVG_TAGS = new Set([
  "circle",
  "line",
  "rect",
  "polyline",
]);

function portableStylePropertiesForTag(tag: string): readonly string[] {
  return NON_TEXT_SVG_TAGS.has(tag) ? GEOMETRIC_STYLE_PROPERTIES : PORTABLE_STYLE_PROPERTIES;
}

/**
 * Families whose picture can be written as one SVG. `regional` is here although its
 * live drawing keeps the dots on a canvas: `regional-vector-export.ts` writes the dots and
 * the recombination curve into a copy of the drawing at export time, so what reaches this
 * function is complete. A caller that handed it the live drawing instead would get axes
 * and genes with no data in them.
 */
export const VECTOR_EXPORT_FAMILIES = Object.freeze([
  "qq",
  "phewas",
  "distribution",
  "regional",
] as const satisfies readonly VisualizationFamily[]);

export type SvgViewBox = Readonly<{
  minX: number;
  minY: number;
  width: number;
  height: number;
}>;

export type SvgExportLayout = Readonly<{
  chart: SvgViewBox;
  headerHeight: number;
  footerHeight: number;
  provenanceLines: readonly ProvenanceLineLayout[];
  provenanceAvailableWidth: number;
  width: number;
  height: number;
}>;

export type ProvenanceTextMeasurer = (value: string) => number;

export type ProvenanceLineLayout = Readonly<{
  text: string;
  naturalWidth: number;
  portableWidth: number;
}>;

export type ProvenanceMeasurementSession = Readonly<{
  measureProvenanceText: ProvenanceTextMeasurer;
  method: "svg_getComputedTextLength_with_canvas_measureText_fallback";
  dispose: () => void;
}>;

type ExportLegendEntry = Readonly<{ symbol: string; text: string; color?: string }>;

const EXPORT_LEGEND_LINE_HEIGHT = 14;
const EXPORT_HEADER_HORIZONTAL_PADDING = 10;
const EXPORT_HEADER_TITLE_HEIGHT = 34;
const EXPORT_HEADER_TITLE_LINE_HEIGHT = 16;
const EXPORT_HEADER_TITLE_MAX_LINES = 2;
const EXPORT_HEADER_LEGEND_MAX_LINES = 2;
const EXPORT_HEADER_TITLE_CHAR_WIDTH = 7.8;
const EXPORT_HEADER_LEGEND_CHAR_WIDTH = 6.2;
const EXPORT_MINIMUM_HEADER_HEIGHT = 62;
const EXPORT_PROVENANCE_FONT_SIZE = 10;
const EXPORT_PROVENANCE_FONT_FAMILY = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";
const EXPORT_PROVENANCE_HORIZONTAL_PADDING = 8;
const EXPORT_PROVENANCE_LINE_HEIGHT = 14;
const EXPORT_PROVENANCE_MAX_CODE_POINTS = 4_096;
const EXPORT_PROVENANCE_MAX_LINES = EXPORT_PROVENANCE_MAX_CODE_POINTS + 1;
const EXPORT_PROVENANCE_MAX_LAYOUT_ITERATIONS = 12;
const EXPORT_PROVENANCE_VERTICAL_PADDING = 7;
const EXPORT_PROVENANCE_GRAPHEME_SEGMENTER = new Intl.Segmenter("en", { granularity: "grapheme" });
const VISIBLE_PROVENANCE_CODE_POINT = /[\p{Letter}\p{Number}\p{Punctuation}\p{Symbol}]/u;
const TEXT_LENGTH_PRECISION = 1_000;
const SMIL_ELEMENT_NAMES = new Set([
  "animate",
  "animatecolor",
  "animatemotion",
  "animatetransform",
  "animation",
  "audio",
  "discard",
  "mpath",
  "set",
  "video",
]);
const TIME_BEHAVIOR_ATTRIBUTES = new Set([
  "begin",
  "dur",
  "end",
  "repeatcount",
  "repeatdur",
  "restart",
]);

type PortableSvgInput = Readonly<{
  svg: SVGSVGElement;
  metadata: ExportMetadata;
  getComputedStyle?: (element: Element) => CSSStyleDeclaration;
  measureProvenanceText: ProvenanceTextMeasurer;
  provenanceMeasurementMethod?: "injected" | ProvenanceMeasurementSession["method"];
  resolvedLayout?: SvgExportLayout;
}>;

export type VectorSvgExportBrowser = Readonly<{
  fontsReady?: Promise<unknown>;
  getComputedStyle?: (element: Element) => CSSStyleDeclaration;
  measureProvenanceText?: ProvenanceTextMeasurer;
}>;

export const FONT_READY_TIMEOUT_MS = 3_000;

function safeStyleValue(value: string): boolean {
  return !/(?:javascript\s*:|expression\s*\(|url\s*\()/iu.test(value);
}

export function waitForExportFonts(targetDocument: Document): Promise<void> {
  const ready = targetDocument.fonts?.ready;
  if (!ready) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timeout);
      resolve();
    };
    // Resolve with fallback fonts instead of failing SVG/PNG export if fonts stall.
    const timeout = globalThis.setTimeout(finish, FONT_READY_TIMEOUT_MS);
    ready.then(finish, finish);
  });
}

export function createBrowserProvenanceMeasurementSession(
  targetDocument: Document,
): ProvenanceMeasurementSession {
  const host = targetDocument.createElementNS(SVG_NAMESPACE, "svg");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("width", "1");
  host.setAttribute("height", "1");
  host.style.cssText = "position:absolute;left:-10000px;top:0;visibility:hidden;pointer-events:none";
  const svgText = targetDocument.createElementNS(SVG_NAMESPACE, "text");
  svgText.setAttribute("font-family", EXPORT_PROVENANCE_FONT_FAMILY);
  svgText.setAttribute("font-size", String(EXPORT_PROVENANCE_FONT_SIZE));
  svgText.setAttribute("font-style", "normal");
  svgText.setAttribute("font-weight", "400");
  host.append(svgText);
  (targetDocument.body ?? targetDocument.documentElement).append(host);

  let canvasContext: CanvasRenderingContext2D | null | undefined;
  const canvasWidth = (value: string): number => {
    if (canvasContext === undefined) {
      const canvas = targetDocument.createElement("canvas");
      canvasContext = canvas.getContext("2d");
      if (canvasContext) {
        canvasContext.font = `normal 400 ${EXPORT_PROVENANCE_FONT_SIZE}px ${EXPORT_PROVENANCE_FONT_FAMILY}`;
      }
    }
    return canvasContext?.measureText(value).width ?? Number.NaN;
  };

  return {
    method: "svg_getComputedTextLength_with_canvas_measureText_fallback",
    measureProvenanceText(value) {
      svgText.textContent = value;
      const getComputedTextLength = (svgText as SVGTextContentElement).getComputedTextLength;
      if (typeof getComputedTextLength === "function") {
        try {
          const width = getComputedTextLength.call(svgText);
          if (Number.isFinite(width) && width >= 0 && (width > 0 || !VISIBLE_PROVENANCE_CODE_POINT.test(value))) {
            return width;
          }
        } catch {
          // Canvas2D below is the renderer-backed fallback for incomplete SVG DOM implementations.
        }
      }
      return canvasWidth(value);
    },
    dispose() {
      host.remove();
    },
  };
}

function dimensionsMatch(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(1, Math.abs(left), Math.abs(right)) * Number.EPSILON * 8;
}

export function readSvgViewBox(svg: SVGSVGElement): SvgViewBox {
  const raw = svg.getAttribute("viewBox")?.trim() ?? "";
  const values = raw.split(/[\s,]+/u).filter(Boolean).map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) {
    throw new TypeError("SVG export requires a finite four-number viewBox");
  }
  const [minX, minY, width, height] = values;
  if (width <= 0 || height <= 0) {
    throw new TypeError("SVG export viewBox dimensions must be positive");
  }
  return { minX, minY, width, height };
}

function assertMetadataDimensions(metadata: ExportMetadata, viewBox: SvgViewBox): NonNullable<ExportMetadata["render"]> {
  const render = metadata.render;
  if (!render) throw new TypeError("Image export metadata requires render dimensions");
  if (!dimensionsMatch(render.width, viewBox.width) || !dimensionsMatch(render.height, viewBox.height)) {
    throw new TypeError("Export metadata dimensions must match the SVG viewBox dimensions");
  }
  return render;
}

function qqLegendEntries(metadata: ExportMetadata): ExportLegendEntry[] {
  const supplied = metadata.scientificParameters.strata;
  if (!Array.isArray(supplied)) return [];
  return supplied.flatMap((value, index) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
    const record = value as Record<string, unknown>;
    const min = typeof record.min === "number" ? record.min : null;
    const max = typeof record.max === "number" ? record.max : null;
    const label = typeof record.label === "string"
      ? record.label
      : min !== null && max !== null
        ? `${min} ≤ folded AF ${record.includeMax === true ? "≤" : "<"} ${max}`
        : `Supplied AF stratum ${index + 1}`;
    const count = typeof record.count === "number" ? record.count : null;
    const drawn = record.drawn !== false && count !== 0;
    /* Dormant: the workspace always supplies a colour. A record without a usable one falls back to the workspace's own ramp. */
    const fallbackColor = QQ_STRATUM_COLORS[Math.min(index, QQ_STRATUM_COLORS.length - 1)];
    const candidateColor = typeof record.color === "string" ? record.color : fallbackColor;
    const color = safeStyleValue(candidateColor) ? candidateColor : fallbackColor;
    return [{
      symbol: "●",
      color,
      text: `${label}${count === null ? "" : ` · ${count.toLocaleString("en-US")} result${count === 1 ? "" : "s"}`}${drawn ? "" : " · not drawn"}`,
    }];
  });
}

/**
 * The QQ legend, which now has to name WHICH series the image shows.
 *
 * The chart draws one series per panel against its own null, so a legend that
 * always said "All-MAF Observed ranks" would caption a stratum export with the
 * wrong series and the wrong colour. Both come from `scientificParameters`,
 * with an EXPLICIT fallback to the old literals: the neighbouring
 * `qqLegendEntries` already degrades silently to an empty legend when its input
 * is absent, and that precedent must not spread.
 */
function qqFamilyEntries(metadata: ExportMetadata): ExportLegendEntry[] {
  const selected = metadata.scientificParameters.selectedSeries;
  const record = selected !== null && typeof selected === "object" && !Array.isArray(selected)
    ? selected as Record<string, unknown>
    : null;
  const label = typeof record?.label === "string" ? record.label : "All AF";
  const candidate = typeof record?.color === "string" ? record.color : "#667085";
  const color = safeStyleValue(candidate) ? candidate : "#667085";
  const detrended = metadata.scientificParameters.projection === "deviation";
  /* `curve === false` means the panel drew NO reference line and NO band --
     below `MIN_CURVE_RANKS` the chart suppresses both. A legend row naming them
     tells the reader the marks sit inside an interval that was never computed
     for them, which is the reverse of what this chart is for. */
  const curve = record === null || record.curve !== false;
  /* A stratum is named by `qqLegendEntries` below, so naming it here too
     printed the same label twice in a four-row legend. */
  const stratumNamed = Array.isArray(metadata.scientificParameters.strata)
    && metadata.scientificParameters.strata.length > 0;
  return [
    { symbol: "●", color, text: stratumNamed ? "Observed ranks" : `${label} — observed ranks` },
    ...(curve ? [{
      symbol: "—",
      text: detrended
        ? "Zero rule; shaded supplied interval for the series shown, detrended"
        : "Dashed identity line; shaded supplied interval for the series shown",
    }] : [{
      symbol: "·",
      text: "Too few sampled ranks for a quantile curve: no reference line and no interval are drawn",
    }]),
    ...qqLegendEntries(metadata),
  ];
}

/**
 * Legend rows an export record supplies for itself: up to a dozen of
 * `{ symbol, text, color? }`, every one validated, or null when any is not. A
 * colour must pass the same `safeStyleValue` every style in this file does; the
 * record crosses from the page into a standalone SVG, so nothing in it is trusted
 * to be a plain string.
 */
function suppliedLegendRows(value: unknown): ExportLegendEntry[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) return null;
  const rows: ExportLegendEntry[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const { symbol, text, color } = raw as Record<string, unknown>;
    if (typeof symbol !== "string" || symbol.length === 0 || symbol.length > 2) return null;
    if (typeof text !== "string" || text.length === 0 || text.length > 160 || /[\u0000-\u001f\u007f]/u.test(text)) return null;
    rows.push(typeof color === "string" && safeStyleValue(color) ? { symbol, text, color } : { symbol, text });
  }
  return rows;
}

function familyLegendEntries(metadata: ExportMetadata): ExportLegendEntry[] {
  switch (metadata.visualization.family) {
    case "manhattan":
      return suppliedLegendRows(metadata.scientificParameters.legendRows) ?? [
        { symbol: "●", text: "Circle: exact retained association point" },
        { symbol: "■", text: "Shaded tiles: positional/Q-value aggregate density bins" },
      ];
    case "filtered-manhattan":
      return suppliedLegendRows(metadata.scientificParameters.legendRows) ?? [
        { symbol: "●", text: "Circle: exact retained filtered association" },
        { symbol: "■", text: "Shaded tiles: eligible positional/Q-value density bins" },
      ];
    case "regional":
      /* The regional plot's marks depend on what it could colour by (linkage disequilibrium
         with a reference variant, or nothing when the panel lacked the reference), so the
         record carries its own legend rows rather than this file describing marks the image
         may not contain. The fallback is the one mark that is always true. */
      return suppliedLegendRows(metadata.scientificParameters.legendRows) ?? [{ symbol: "●", text: "Circle: association" }];
    case "qq": return qqFamilyEntries(metadata);
    case "phewas": return [
      { symbol: "▲", text: "Positive signed estimate" },
      { symbol: "▼", text: "Negative signed estimate" },
      { symbol: "◆", text: "Zero signed estimate" },
      { symbol: "●", text: "Estimate not supplied" },
    ];
    case "distribution": return [
      { symbol: "■", text: "Bars and bins encode exact source-supplied aggregate counts" },
    ];
    case "gene-locus": return [{ symbol: "●", text: "Exact association result" }];
    case "genetic-correlations": return [{ symbol: "●", text: "Exact source-supplied correlation row" }];
  }
}

function exportLegendEntries(metadata: ExportMetadata): ExportLegendEntry[] {
  /* A threshold the chart DECLARES but does not DRAW must not be captioned.
     The QQ scales its y axis per series, so a rare-MAF band whose own null ends
     at 3.5 never reaches 7.301 and its export listed a red rule the file does
     not contain. Opt-in: only a family that reports `thresholdDrawn` is
     filtered, so every other family keeps today's behaviour. */
  const drawn = metadata.scientificParameters.thresholdDrawn;
  const thresholds = drawn === false ? [] : metadata.visualization.thresholds;
  const isManhattan = metadata.visualization.family === "manhattan" || metadata.visualization.family === "filtered-manhattan";
  return [
    ...familyLegendEntries(metadata),
    ...thresholds.map((threshold) => {
      const isCandidate =
        threshold.id === "peak-candidate" ||
        threshold.id === "candidate" ||
        /candidate/i.test(threshold.label);
      if (isCandidate) {
        return {
          symbol: "┈",
          color: "#64748b",
          text: `${threshold.label}: p ${threshold.boundary} ${threshold.pValue}`,
        };
      }
      return {
        symbol: isManhattan ? "╌" : "—",
        color: "#b93842",
        text: `${threshold.label}: p ${threshold.boundary} ${threshold.pValue}`,
      };
    }),
  ];
}

function provenanceLabel(
  metadata: ExportMetadata,
  chart: SvgViewBox,
  exportWidth: number,
  exportHeight: number,
): string {
  const render = metadata.render!;
  const source = metadata.visualization.provenance.sourceVersion;
  const genomeBuild = metadata.visualization.provenance.genomeBuild;
  return [
    `Release ${metadata.releaseId}`,
    source ? `source ${source}` : "source version not supplied",
    `${chart.width} × ${chart.height} logical chart px`,
    `${exportWidth} × ${exportHeight} logical export px · ${render.scale}× scale`,
    `${genomeBuild.value} (${genomeBuild.attestation.replaceAll("_", " ")})`,
  ].join(" · ");
}

function assertProvenanceCodePointBound(value: string): void {
  let codePointCount = 0;
  for (const unusedCodePoint of value) {
    void unusedCodePoint;
    codePointCount += 1;
    if (codePointCount > EXPORT_PROVENANCE_MAX_CODE_POINTS) {
      throw new RangeError(
        `Export provenance text exceeds the ${EXPORT_PROVENANCE_MAX_CODE_POINTS.toLocaleString("en-US")} code-point bound`,
      );
    }
  }
}

function measuredProvenanceWidth(measure: ProvenanceTextMeasurer, value: string): number {
  let width: number;
  try {
    width = measure(value);
  } catch (error) {
    throw new Error("Renderer-backed provenance text measurement is unavailable", { cause: error });
  }
  if (
    !Number.isFinite(width) || width < 0 ||
    (width === 0 && VISIBLE_PROVENANCE_CODE_POINT.test(value))
  ) {
    throw new Error("Renderer-backed provenance text measurement must return a finite visible width");
  }
  return width;
}

function portableTextWidth(naturalWidth: number, availableWidth: number): number {
  const capped = Math.min(naturalWidth, availableWidth);
  return Math.floor(capped * TEXT_LENGTH_PRECISION) / TEXT_LENGTH_PRECISION;
}

function wrapMeasuredText(
  value: string,
  availableWidth: number,
  measure: ProvenanceTextMeasurer,
): readonly ProvenanceLineLayout[] {
  assertProvenanceCodePointBound(value);
  const graphemes = [...EXPORT_PROVENANCE_GRAPHEME_SEGMENTER.segment(
    value.replace(/\s+/gu, " ").trim(),
  )].map(({ segment }) => segment);
  const lines: ProvenanceLineLayout[] = [];
  const total = graphemes.length;
  const sliceText = (from: number, to: number) => graphemes.slice(from, to).join("");
  let start = 0;
  while (start < total) {
    let hardBoundary: number;
    let hardWidth: number;
    let preferredBoundary = -1;

    const remainingText = sliceText(start, total);
    const remainingWidth = measuredProvenanceWidth(measure, remainingText);
    if (remainingWidth <= availableWidth) {
      hardBoundary = total;
      hardWidth = remainingWidth;
    } else {
      // Binary search for the longest prefix [start, lo) that fits within availableWidth.
      // Invariant: [start, lo) fits (or lo === start); [start, hi) overflows (> availableWidth).
      let lo = start;
      let loWidth = 0;
      let hi = total;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        const midWidth = measuredProvenanceWidth(measure, sliceText(start, mid));
        if (midWidth <= availableWidth) {
          lo = mid;
          loWidth = midWidth;
        } else {
          hi = mid;
        }
      }
      if (lo === start) {
        hardBoundary = start + 1;
        hardWidth = measuredProvenanceWidth(measure, graphemes[start]);
      } else {
        hardBoundary = lo;
        hardWidth = loWidth;

        // Under monotonic prefix widths, the last space before hardBoundary is the only
        // space that can maximize preferredBoundary while reaching at least half the width.
        let lastSpace = -1;
        for (let index = hardBoundary - 1; index > start; index -= 1) {
          if (graphemes[index] === " ") {
            lastSpace = index;
            break;
          }
        }
        if (lastSpace > start) {
          const spacePrefixWidth = measuredProvenanceWidth(measure, sliceText(start, lastSpace + 1));
          if (spacePrefixWidth >= availableWidth / 2) {
            preferredBoundary = lastSpace;
          }
        }
      }
    }

    const reachedEnd = hardBoundary === total;
    const boundary = reachedEnd
      ? hardBoundary
      : preferredBoundary > start
        ? preferredBoundary
        : hardBoundary;
    const rawSlice = reachedEnd ? remainingText : sliceText(start, boundary);
    const text = rawSlice.trimEnd();
    if (!text) {
      throw new Error("Renderer-backed provenance wrapping could not make lossless progress");
    }
    const naturalWidth = boundary === hardBoundary && text === rawSlice
      ? hardWidth
      : measuredProvenanceWidth(measure, text);
    lines.push({
      text,
      naturalWidth,
      portableWidth: portableTextWidth(naturalWidth, availableWidth),
    });
    start = boundary;
    while (graphemes[start] === " ") start += 1;
    if (lines.length > EXPORT_PROVENANCE_MAX_LINES) {
      throw new RangeError(
        `Export provenance layout exceeds the ${EXPORT_PROVENANCE_MAX_LINES.toLocaleString("en-US")} line bound`,
      );
    }
  }
  if (lines.length > 0) return lines;
  return [{ text: "", naturalWidth: 0, portableWidth: 0 }];
}

function provenanceFooterHeight(lineCount: number): number {
  return EXPORT_PROVENANCE_VERTICAL_PADDING * 2 + lineCount * EXPORT_PROVENANCE_LINE_HEIGHT;
}

function resolveProvenanceLayout(
  metadata: ExportMetadata,
  chart: SvgViewBox,
  headerHeight: number,
  measureProvenanceText: ProvenanceTextMeasurer,
): Pick<SvgExportLayout, "footerHeight" | "provenanceLines" | "provenanceAvailableWidth"> {
  const provenanceAvailableWidth = chart.width - EXPORT_PROVENANCE_HORIZONTAL_PADDING * 2;
  if (provenanceAvailableWidth <= 0) {
    throw new RangeError("SVG export is too narrow for lossless provenance");
  }
  // Cache text widths across layout convergence iterations so unchanged leading lines
  // and repeated binary-search prefixes never force redundant SVG text layouts.
  const widthCache = new Map<string, number>();
  const cachedMeasure: ProvenanceTextMeasurer = (text) => {
    const cached = widthCache.get(text);
    if (cached !== undefined) return cached;
    const width = measureProvenanceText(text);
    widthCache.set(text, width);
    return width;
  };
  let lineCount = 1;
  let conservativeFallback: Pick<SvgExportLayout, "footerHeight" | "provenanceLines" | "provenanceAvailableWidth"> | null = null;
  for (let iteration = 0; iteration < EXPORT_PROVENANCE_MAX_LAYOUT_ITERATIONS; iteration += 1) {
    const footerHeight = provenanceFooterHeight(lineCount);
    const exportHeight = chart.height + headerHeight + footerHeight;
    const provenanceLines = wrapMeasuredText(
      provenanceLabel(metadata, chart, chart.width, exportHeight),
      provenanceAvailableWidth,
      cachedMeasure,
    );
    if (provenanceLines.length === lineCount) {
      return {
        footerHeight,
        provenanceLines,
        provenanceAvailableWidth,
      };
    }
    if (provenanceLines.length <= lineCount) {
      conservativeFallback = {
        footerHeight,
        provenanceLines,
        provenanceAvailableWidth,
      };
    }
    lineCount = provenanceLines.length;
  }
  if (conservativeFallback !== null) return conservativeFallback;
  throw new RangeError("Export provenance layout did not converge within the iteration bound");
}

function wrapHeaderLines(value: string, maxChars: number, maxLines: number): readonly string[] {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (!normalized) return [""];
  const limit = Math.max(4, maxChars);
  const graphemes = [...EXPORT_PROVENANCE_GRAPHEME_SEGMENTER.segment(normalized)].map(({ segment }) => segment);
  if (graphemes.length <= limit) return [normalized];
  const lines: string[] = [];
  let start = 0;
  while (start < graphemes.length && lines.length < maxLines) {
    const remaining = graphemes.length - start;
    if (remaining <= limit) {
      lines.push(graphemes.slice(start).join("").trimEnd());
      break;
    }
    if (lines.length === maxLines - 1) {
      const sliceLimit = Math.max(1, limit - 1);
      let cut = sliceLimit;
      for (let index = sliceLimit; index > Math.floor(sliceLimit / 2); index -= 1) {
        if (graphemes[start + index] === " ") {
          cut = index;
          break;
        }
      }
      const prefix = graphemes.slice(start, start + cut).join("").trimEnd();
      lines.push(`${prefix}…`);
      break;
    }
    let boundary = start + limit;
    for (let index = boundary; index > start + Math.floor(limit / 2); index -= 1) {
      if (graphemes[index] === " ") {
        boundary = index;
        break;
      }
    }
    lines.push(graphemes.slice(start, boundary).join("").trimEnd());
    start = boundary;
    while (graphemes[start] === " ") start += 1;
  }
  return lines;
}

type ExportHeaderLayout = Readonly<{
  titleLabel: string;
  titleLines: readonly string[];
  legendRows: readonly Readonly<{ entry: ExportLegendEntry; lines: readonly string[] }>[];
  headerHeight: number;
}>;

function resolveExportTitle(svg: SVGSVGElement, metadata: ExportMetadata): string {
  const override = metadata.scientificParameters.exportTitle;
  if (typeof override === "string" && override.trim()) return override.trim();
  const existing = svg.querySelector(":scope > title")?.textContent?.trim();
  if (existing) return existing;
  const trait = metadata.normalizedState.trait;
  return typeof trait === "string" && trait
    ? `${familyLabel(metadata.visualization.family)} for ${trait}`
    : `${familyLabel(metadata.visualization.family)} visualization`;
}

function resolveHeaderLayout(
  svg: SVGSVGElement,
  metadata: ExportMetadata,
  chartWidth: number,
): ExportHeaderLayout {
  const availableWidth = Math.max(40, chartWidth - EXPORT_HEADER_HORIZONTAL_PADDING * 2);
  const maxTitleChars = Math.max(12, Math.floor(availableWidth / EXPORT_HEADER_TITLE_CHAR_WIDTH));
  const maxLegendChars = Math.max(16, Math.floor(availableWidth / EXPORT_HEADER_LEGEND_CHAR_WIDTH));
  const titleLabel = resolveExportTitle(svg, metadata);
  const titleLines = wrapHeaderLines(titleLabel, maxTitleChars, EXPORT_HEADER_TITLE_MAX_LINES);
  const legendRows = exportLegendEntries(metadata).map((entry) => ({
    entry,
    lines: wrapHeaderLines(`${entry.symbol} ${entry.text}`, maxLegendChars, EXPORT_HEADER_LEGEND_MAX_LINES),
  }));
  const titleBlockHeight = EXPORT_HEADER_TITLE_HEIGHT + (titleLines.length - 1) * EXPORT_HEADER_TITLE_LINE_HEIGHT;
  const totalLegendLines = legendRows.reduce((sum, row) => sum + row.lines.length, 0);
  const headerHeight = Math.max(
    EXPORT_MINIMUM_HEADER_HEIGHT,
    titleBlockHeight + totalLegendLines * EXPORT_LEGEND_LINE_HEIGHT + 8,
  );
  return { titleLabel, titleLines, legendRows, headerHeight };
}

export type SvgExportPreflight = Readonly<{
  chart: SvgViewBox;
  headerLayout: ExportHeaderLayout;
}>;

/** Caches header layout per resolved `SvgExportLayout` so `appendExportHeader` never recomputes it. */
const HEADER_LAYOUT_BY_EXPORT_LAYOUT = new WeakMap<SvgExportLayout, ExportHeaderLayout>();

export function preflightSvgExportDetail(svg: SVGSVGElement, metadata: ExportMetadata): SvgExportPreflight {
  const chart = readSvgViewBox(svg);
  assertMetadataDimensions(metadata, chart);
  const headerLayout = resolveHeaderLayout(svg, metadata, chart.width);
  assertProvenanceCodePointBound(
    provenanceLabel(
      metadata,
      chart,
      chart.width,
      chart.height + headerLayout.headerHeight + provenanceFooterHeight(1),
    ),
  );
  return { chart, headerLayout };
}

export function preflightSvgExport(svg: SVGSVGElement, metadata: ExportMetadata): SvgViewBox {
  return preflightSvgExportDetail(svg, metadata).chart;
}

export function resolveSvgExportLayout(
  svg: SVGSVGElement,
  metadata: ExportMetadata,
  measureProvenanceText: ProvenanceTextMeasurer,
  preflight?: SvgExportPreflight,
): SvgExportLayout {
  const { chart, headerLayout } = preflight ?? preflightSvgExportDetail(svg, metadata);
  const { headerHeight } = headerLayout;
  const provenance = resolveProvenanceLayout(metadata, chart, headerHeight, measureProvenanceText);
  const layout: SvgExportLayout = {
    chart,
    headerHeight,
    ...provenance,
    width: chart.width,
    height: chart.height + headerHeight + provenance.footerHeight,
  };
  HEADER_LAYOUT_BY_EXPORT_LAYOUT.set(layout, headerLayout);
  return layout;
}

const NON_VISUAL_SVG_ELEMENTS = new Set(["title", "desc", "metadata", "defs", "clippath"]);

function isElementDisplayNone(element: Element, computed?: CSSStyleDeclaration): boolean {
  if (NON_VISUAL_SVG_ELEMENTS.has(element.localName.toLowerCase())) return false;
  const computedDisplay = computed?.getPropertyValue("display").trim().toLowerCase() ?? "";
  if (computedDisplay) return computedDisplay === "none";
  const inlineDisplay = (element as SVGElement).style?.getPropertyValue("display").trim().toLowerCase() ?? "";
  if (inlineDisplay) return inlineDisplay === "none";
  return element.getAttribute("display")?.trim().toLowerCase() === "none";
}

function canSkipLeafComputedStyle(element: Element, tag: string): boolean {
  if (!LEAF_GEOMETRIC_SVG_TAGS.has(tag)) return false;
  if (element.hasAttribute("class") || element.hasAttribute("style")) return false;
  if (element.getAttribute("display")?.trim().toLowerCase() === "none") return false;
  return element.hasAttribute("fill") || element.hasAttribute("stroke");
}

function inlineComputedStyles(
  source: SVGSVGElement,
  clone: SVGSVGElement,
  compute: ((element: Element) => CSSStyleDeclaration) | undefined,
): WeakSet<Element> | null {
  if (!compute) return null;
  const preSanitized = new WeakSet<Element>();
  const stack: Array<[Element, Element]> = [[source, clone]];
  while (stack.length > 0) {
    const [element, target] = stack.pop()!;
    const tag = element.localName.toLowerCase();
    const isRoot = element === source;

    if (!isRoot && NON_VISUAL_SVG_ELEMENTS.has(tag)) {
      continue;
    }

    if (!isRoot && canSkipLeafComputedStyle(element, tag)) {
      // Leaf primitive has no class/style and already carries explicit presentation attributes.
      continue;
    }

    const computed = compute(element);
    if (!isRoot && isElementDisplayNone(element, computed)) {
      target.remove();
      continue;
    }

    const properties = portableStylePropertiesForTag(tag);
    const declarations: string[] = [];
    for (let i = 0; i < properties.length; i += 1) {
      const property = properties[i];
      const value = computed.getPropertyValue(property).trim();
      if (value && safeStyleValue(value)) {
        declarations.push(`${property}: ${value}`);
      }
    }
    if (declarations.length > 0) {
      target.setAttribute("style", declarations.join("; "));
      preSanitized.add(target);
    } else if (target.hasAttribute("style")) {
      target.removeAttribute("style");
    }

    const sourceChildren = element.children;
    const targetChildren = target.children;
    const childCount = Math.min(sourceChildren.length, targetChildren.length);
    for (let i = childCount - 1; i >= 0; i -= 1) {
      stack.push([sourceChildren[i], targetChildren[i]]);
    }
  }
  return preSanitized;
}

function retainPortableInlineStyle(element: Element): void {
  const target = element as SVGElement;
  const properties = portableStylePropertiesForTag(element.localName.toLowerCase());
  const declarations: string[] = [];
  for (let i = 0; i < properties.length; i += 1) {
    const property = properties[i];
    const value = target.style.getPropertyValue(property).trim();
    if (value && safeStyleValue(value)) {
      declarations.push(`${property}: ${value}`);
    }
  }
  if (declarations.length > 0) {
    target.setAttribute("style", declarations.join("; "));
  } else {
    target.removeAttribute("style");
  }
}

function sanitizeSvg(clone: SVGSVGElement, preSanitizedStyles: WeakSet<Element> | null = null): void {
  clone.querySelectorAll(
    "script, style, foreignObject, iframe, object, embed, image, use, link, [data-browser-chrome], [data-export-exclude], [data-layer='interaction-target']",
  ).forEach((element) => element.remove());

  const stack: Element[] = [clone];
  while (stack.length > 0) {
    const element = stack.pop()!;
    if (
      element !== clone &&
      (SMIL_ELEMENT_NAMES.has(element.localName.toLowerCase()) || isElementDisplayNone(element))
    ) {
      element.remove();
      continue;
    }

    const attributes = element.attributes;
    for (let i = attributes.length - 1; i >= 0; i -= 1) {
      const attribute = attributes[i];
      const name = attribute.name.toLowerCase();
      if (name === "style") {
        if (!preSanitizedStyles?.has(element)) {
          retainPortableInlineStyle(element);
        }
        continue;
      }
      const value = attribute.value.trim();
      if (
        name.startsWith("on") ||
        TIME_BEHAVIOR_ATTRIBUTES.has(name) ||
        name === "tabindex" ||
        name === "contenteditable" ||
        ((name === "href" || name.endsWith(":href")) && !value.startsWith("#")) ||
        !safeStyleValue(value)
      ) {
        element.removeAttribute(attribute.name);
      }
    }
    if (element.getAttribute("role") === "button") element.removeAttribute("role");

    const children = element.children;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
}

function familyLabel(family: VisualizationFamily): string {
  return family.split("-").map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`).join(" ");
}

/**
 * Make the clone's `<title>` carry the label the visible header shows. An explicit `exportTitle`
 * replaces (or supplies) the title; otherwise an existing non-empty title is left alone, and a
 * missing or empty one gets `label` prepended -- which is `resolveExportTitle`'s fallback in exactly
 * that case. `label` is `headerLayout.titleLabel`, so the derivation lives only in `resolveExportTitle`.
 */
function ensureTitleElement(clone: SVGSVGElement, metadata: ExportMetadata, label: string): void {
  const existing = clone.querySelector(":scope > title");
  const override = metadata.scientificParameters.exportTitle;
  if (typeof override === "string" && override.trim()) {
    if (existing) {
      existing.textContent = label;
      return;
    }
  } else if (existing?.textContent?.trim()) {
    return;
  }
  const title = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "title");
  title.textContent = label;
  clone.prepend(title);
}

function wrapChartContent(clone: SVGSVGElement, headerHeight: number): void {
  const group = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "g");
  group.setAttribute("data-export-only", "chart-content");
  group.setAttribute("transform", `translate(0 ${headerHeight})`);
  for (const child of [...clone.children]) {
    const tag = child.tagName.toLowerCase();
    if (tag !== "title" && tag !== "desc" && tag !== "metadata") group.append(child);
  }
  clone.append(group);
}

function appendExportHeader(
  clone: SVGSVGElement,
  metadata: ExportMetadata,
  layout: SvgExportLayout,
): void {
  const headerLayout = HEADER_LAYOUT_BY_EXPORT_LAYOUT.get(layout) ?? resolveHeaderLayout(clone, metadata, layout.width);
  ensureTitleElement(clone, metadata, headerLayout.titleLabel);
  const header = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "g");
  header.setAttribute("data-export-only", "header");
  const background = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "rect");
  background.setAttribute("x", String(layout.chart.minX));
  background.setAttribute("y", String(layout.chart.minY));
  background.setAttribute("width", String(layout.width));
  background.setAttribute("height", String(layout.headerHeight));
  background.setAttribute("fill", "#ffffff");
  header.append(background);

  const visibleTitle = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "text");
  visibleTitle.setAttribute("data-export-only", "visible-title");
  visibleTitle.setAttribute("x", String(layout.chart.minX + EXPORT_HEADER_HORIZONTAL_PADDING));
  visibleTitle.setAttribute("y", String(layout.chart.minY + 20));
  visibleTitle.setAttribute("font-family", "system-ui, sans-serif");
  visibleTitle.setAttribute("font-size", "13");
  visibleTitle.setAttribute("font-weight", "700");
  visibleTitle.setAttribute("fill", "#101828");
  if (headerLayout.titleLines.length === 1) {
    visibleTitle.textContent = headerLayout.titleLines[0] ?? headerLayout.titleLabel;
  } else {
    headerLayout.titleLines.forEach((line, lineIndex) => {
      const span = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "tspan");
      span.setAttribute("x", String(layout.chart.minX + EXPORT_HEADER_HORIZONTAL_PADDING));
      span.setAttribute("dy", lineIndex === 0 ? "0" : String(EXPORT_HEADER_TITLE_LINE_HEIGHT));
      span.textContent = line;
      visibleTitle.append(span);
    });
  }
  header.append(visibleTitle);

  const legend = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "g");
  legend.setAttribute("data-export-only", "legend");
  legend.setAttribute("font-family", "system-ui, sans-serif");
  legend.setAttribute("font-size", "10");
  let legendY = layout.chart.minY + EXPORT_HEADER_TITLE_HEIGHT +
    (headerLayout.titleLines.length - 1) * EXPORT_HEADER_TITLE_LINE_HEIGHT;
  headerLayout.legendRows.forEach(({ entry, lines }, index) => {
    const text = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "text");
    text.setAttribute("data-export-legend-entry", String(index));
    text.setAttribute("data-export-symbol", entry.symbol);
    text.setAttribute("x", String(layout.chart.minX + EXPORT_HEADER_HORIZONTAL_PADDING));
    text.setAttribute("y", String(legendY));
    text.setAttribute("fill", entry.color ?? "#344054");
    if (lines.length === 1) {
      text.textContent = lines[0] ?? `${entry.symbol} ${entry.text}`;
    } else {
      lines.forEach((line, lineIndex) => {
        const span = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "tspan");
        span.setAttribute("x", String(layout.chart.minX + EXPORT_HEADER_HORIZONTAL_PADDING));
        span.setAttribute("dy", lineIndex === 0 ? "0" : String(EXPORT_LEGEND_LINE_HEIGHT));
        span.textContent = line;
        text.append(span);
      });
    }
    legendY += lines.length * EXPORT_LEGEND_LINE_HEIGHT;
    legend.append(text);
  });
  header.append(legend);
  clone.append(header);
}

function appendMetadata(clone: SVGSVGElement, metadata: ExportMetadata): void {
  const embedded = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "metadata");
  embedded.setAttribute("data-visualization-export-metadata", "true");
  embedded.setAttribute("data-schema-version", metadata.schemaVersion);
  embedded.textContent = serializeExportMetadata(metadata).trimEnd();
  const title = clone.querySelector(":scope > title");
  if (title) title.after(embedded);
  else clone.prepend(embedded);
}

function appendProvenance(
  clone: SVGSVGElement,
  metadata: ExportMetadata,
  layout: SvgExportLayout,
): void {
  const group = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "g");
  group.setAttribute("data-export-only", "provenance");
  group.setAttribute(
    "aria-label",
    provenanceLabel(metadata, layout.chart, layout.width, layout.height),
  );
  const background = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "rect");
  const footerY = layout.chart.minY + layout.headerHeight + layout.chart.height;
  background.setAttribute("x", String(layout.chart.minX));
  background.setAttribute("y", String(footerY));
  background.setAttribute("width", String(layout.width));
  background.setAttribute("height", String(layout.footerHeight));
  background.setAttribute("fill", "#ffffff");
  background.setAttribute("fill-opacity", "0.94");
  const text = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "text");
  text.setAttribute("x", String(layout.chart.minX + 8));
  text.setAttribute("y", String(footerY + EXPORT_PROVENANCE_VERTICAL_PADDING + 10));
  text.setAttribute("font-family", EXPORT_PROVENANCE_FONT_FAMILY);
  text.setAttribute("font-size", String(EXPORT_PROVENANCE_FONT_SIZE));
  text.setAttribute("font-style", "normal");
  text.setAttribute("font-weight", "400");
  text.setAttribute("fill", "#344054");
  layout.provenanceLines.forEach((line, index) => {
    const span = clone.ownerDocument.createElementNS(SVG_NAMESPACE, "tspan");
    span.setAttribute("x", String(layout.chart.minX + EXPORT_PROVENANCE_HORIZONTAL_PADDING));
    span.setAttribute("dy", index === 0 ? "0" : String(EXPORT_PROVENANCE_LINE_HEIGHT));
    if (line.portableWidth > 0) {
      span.setAttribute("textLength", String(line.portableWidth));
      span.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    span.setAttribute("data-export-provenance-line", String(index + 1));
    span.setAttribute("data-export-natural-width", String(line.naturalWidth));
    span.textContent = line.text;
    text.append(span);
  });
  group.append(background, text);
  clone.append(group);
}

function metadataForLayout(
  metadata: ExportMetadata,
  layout: SvgExportLayout,
  measurementMethod: NonNullable<PortableSvgInput["provenanceMeasurementMethod"]>,
): ExportMetadata {
  return {
    ...metadata,
    scientificParameters: {
      ...metadata.scientificParameters,
      exportLayout: {
        chartViewBox: { ...layout.chart },
        headerHeight: layout.headerHeight,
        footerHeight: layout.footerHeight,
        provenanceLineCount: layout.provenanceLines.length,
        provenanceAvailableWidth: layout.provenanceAvailableWidth,
        provenanceFontFamily: EXPORT_PROVENANCE_FONT_FAMILY,
        provenanceFontSize: EXPORT_PROVENANCE_FONT_SIZE,
        provenanceMeasurementMethod: measurementMethod,
        provenanceMaximumCodePoints: EXPORT_PROVENANCE_MAX_CODE_POINTS,
        provenanceMaximumLines: EXPORT_PROVENANCE_MAX_LINES,
        provenanceOverflowPolicy: "lossless_word_wrap_then_grapheme",
        provenanceWidthPolicy: "renderer_measured_natural_width_capped_by_svg_textLength",
      },
    },
    render: {
      ...metadata.render!,
      width: layout.width,
      height: layout.height,
    },
  };
}

export function portableSvgBlob(input: PortableSvgInput): Blob {
  const layout = input.resolvedLayout ?? resolveSvgExportLayout(
    input.svg,
    input.metadata,
    input.measureProvenanceText,
  );
  const metadata = metadataForLayout(
    input.metadata,
    layout,
    input.provenanceMeasurementMethod ?? "injected",
  );
  const render = metadata.render!;
  const clone = input.svg.cloneNode(true) as SVGSVGElement;
  const preSanitizedStyles = inlineComputedStyles(input.svg, clone, input.getComputedStyle);
  sanitizeSvg(clone, preSanitizedStyles);
  wrapChartContent(clone, layout.headerHeight);
  clone.setAttribute("viewBox", `${layout.chart.minX} ${layout.chart.minY} ${layout.width} ${layout.height}`);
  clone.setAttribute("width", String(render.width * render.scale));
  clone.setAttribute("height", String(render.height * render.scale));
  clone.setAttribute("preserveAspectRatio", "xMidYMid meet");
  clone.setAttribute("role", "img");
  appendExportHeader(clone, metadata, layout);
  appendMetadata(clone, metadata);
  appendProvenance(clone, metadata, layout);
  const serialized = new XMLSerializer().serializeToString(clone);
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${serialized}\n`], {
    type: "image/svg+xml;charset=utf-8",
  });
}

export async function renderVectorSvg(input: Readonly<{
  svg: SVGSVGElement;
  metadata: ExportMetadata;
  browser?: VectorSvgExportBrowser;
}>): Promise<Blob> {
  if (input.metadata.format !== "svg") {
    throw new TypeError("Vector export requires SVG export metadata");
  }
  if (!VECTOR_EXPORT_FAMILIES.includes(
    input.metadata.visualization.family as (typeof VECTOR_EXPORT_FAMILIES)[number],
  )) {
    throw new TypeError("SVG is available only for vector-native visualization families");
  }
  const preflight = preflightSvgExportDetail(input.svg, input.metadata);
  const ownerDocument = input.svg.ownerDocument;
  const fontsReady = input.browser?.fontsReady ?? waitForExportFonts(ownerDocument);
  await fontsReady;
  const session = input.browser?.measureProvenanceText
    ? null
    : createBrowserProvenanceMeasurementSession(ownerDocument);
  const ownerWindow = ownerDocument.defaultView;
  const getComputedStyle = input.browser?.getComputedStyle ?? (
    ownerWindow ? (element: Element) => ownerWindow.getComputedStyle(element) : undefined
  );
  try {
    const measureProvenanceText = input.browser?.measureProvenanceText ?? session!.measureProvenanceText;
    const layout = resolveSvgExportLayout(input.svg, input.metadata, measureProvenanceText, preflight);
    return portableSvgBlob({
      svg: input.svg,
      metadata: input.metadata,
      getComputedStyle,
      measureProvenanceText,
      provenanceMeasurementMethod: session?.method ?? "injected",
      resolvedLayout: layout,
    });
  } finally {
    session?.dispose();
  }
}
