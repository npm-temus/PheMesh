"use client";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  GENOME_WIDE_LOGP,
  P_FLOOR_Q,
  ROW_BETA,
  ROW_GENE,
  ROW_AF,
  ROW_P,
  ROW_POS,
  ROW_RSID,
  ROW_SE,
  keyOfRow,
  type CatalogEntry,
  type RegionContext,
  type RegionGene,
  type RegionRow,
  type RegionWindow,
} from "@/features/regional-page/contracts";
import { catalogLabelTargets } from "@/features/regional-page/catalog-labels";
import type { VectorLayers } from "@/features/regional-page/regional-vector-export";
import {
  RECOMB_HALO_WIDTH,
  RECOMB_HEX,
  RECOMB_STROKE_WIDTH,
  VECTOR_POINT_LIMIT,
  recombCurve,
  regionalVectorLayers,
} from "@/features/regional-page/vector-layers";
import { isCodingGene, packGenes } from "@/features/regional-page/gene-layout";
import {
  GENE_ROW_HEIGHT,
  RECOMB_TICKS,
  bpAt,
  formatCatalogPValue,
  logP,
  recombY,
  regionDims,
  regionScale,
  regionXTicks,
  regionYTicks,
  xScale,
} from "@/features/regional-page/geometry";
import { indexOfKey, isUnderflowedSe, labelOfRow } from "@/features/regional-page/model";
import { BUCKET_REFERENCE, buildScatterIndex, nearestRow, paintScatter, visibleScatterStats, type ScatterContext } from "@/features/regional-page/scatter";
import { placeLabels } from "@/features/phenotype-page/plot-geometry";
import { clampToChromosome, panWindow, spanOf, zoomWindow } from "@/lib/genomics/region-window";
import { formatBeta, formatCount, formatFreq, formatPClause, formatSe } from "@/features/variant-page/format";
import { formatFloorTickLabel, thinTicks, yOfQ } from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";
import { isPValueUnderflow } from "@/lib/pvalues";

const FONT = "Geist, system-ui, sans-serif";
/* LocusZoom's gene colour is a navy; coding genes are drawn in it and the rest (lncRNA, pseudogenes) in a pale tint of it. */
const GENE_COLOR = "#363696";
const GENE_MUTED = "#8a8dcb";
const CATALOG_COLOR = "#2a3fb5";
const RECOMB_COLOR = RECOMB_HEX;
const RECOMB_FILL = "rgba(15,118,110,.075)";
const RECOMB_HALO = "rgba(255,255,255,.88)";
const RECOMB_STROKE = "rgba(15,118,110,.88)";
const RECOMB_TEXT = RECOMB_HEX;
const THRESHOLD_STROKE = "#c46167";
const THRESHOLD_TEXT = "#a8434a";
const AXIS_TEXT = "#637086";
const GRID = "#efedf2";
const FRAME = "#e8e5ec";
const INK = "#1f2937";
const BRAND = "#584199";
const TOOLTIP_WIDTH = 252;
const POINT_RADIUS = 3.6;
const DRAG_THRESHOLD = 4;
const DOUBLE_CLICK_MS = 400;
const GENE_BAR = 10;

type Hover =
  | Readonly<{ kind: "variant"; index: number; x: number; y: number }>
  | Readonly<{ kind: "gene"; gene: RegionGene; x: number; y: number }>
  | Readonly<{ kind: "catalog"; entry: CatalogEntry; x: number; y: number }>;

function sameHover(a: Hover | null, b: Hover | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "variant" && b.kind === "variant") return a.index === b.index;
  if (a.kind === "gene" && b.kind === "gene") return a.gene === b.gene;
  if (a.kind === "catalog" && b.kind === "catalog") return a.entry === b.entry;
  return false;
}

export type RegionalPlotProps = Readonly<{
  /** A paired comparison can hold both panels to the same significance scale. */
  qCeiling?: number;
  genomeBuild: GenomeBuild;
  rows: readonly RegionRow[];
  chrom: string;
  /** The window `rows` were read for. The view can move past it while the next window loads. */
  dataWindow: RegionWindow;
  /** The committed view. */
  view: RegionWindow;
  context: RegionContext | null;
  /** r² by `rowKey`, or null when there is no LD to colour by. */
  ld: ReadonlyMap<string, number> | null;
  /** `rowKey` of the LD reference variant. */
  referenceKey: string | null;
  genesFilter: "coding" | "all";
  /** LocusZoom's "Label catalog traits": name the catalogued variants in LD with the reference. */
  labelCatalog: boolean;
  selectedKey: string | null;
  /** A gene to mark across the panels: the one the page is about. */
  highlightGene: Readonly<{ name: string; start: number; end: number }> | null;
  title: string;
  ariaLabel: string;
  loading: boolean;
  /** The rows for this window could not be loaded: the panel says so, and does not say "no variants were tested". */
  rowsFailed?: boolean;
  /** The gene models, recombination and catalog could not be loaded: the gene track says so, and does not say "Loading genes…" for ever. */
  contextFailed?: boolean;
  exportRootId: string;
  /** The plot tells its owner how to write its scatter as SVG (or that it cannot), for the vector download. */
  onVectorLayers?: (layers: VectorLayers | null) => void;
  onViewChange: (view: RegionWindow) => void;
  onSelect: (index: number | null) => void;
  onOpenVariant: (index: number) => void;
  onOpenGene: (name: string) => void;
  /** The drawing's size, which the image export states as its render size. */
  onLayout?: (layout: { width: number; height: number }) => void;
}>;


/**
 * The regional association plot: a LocusZoom-style stack of a GWAS Catalog
 * track, the association scatter coloured by linkage disequilibrium with a
 * reference variant over the recombination curve, and the genes of the window.
 *
 * Built the way the Manhattan plot is. The dots and the curve are painted on a
 * canvas (a window can hold thousands of rows, and a drag repaints them every
 * frame); the axes, threshold, tracks and labels are an SVG laid over it, and
 * that pair is what the image export composites, so the picture on screen and
 * the downloaded image are one drawing. The selection and the hover live in a
 * second SVG after the export one.
 *
 * It owns no data and no fetching: `view` is where the plot is, `rows` and
 * `context` are what it has been given for it, and every way of moving
 * (dragging, the wheel with ctrl or cmd, the keys) is reported through
 * `onViewChange`. While a drag is in progress the plot draws the dragged view
 * from the rows it already has and commits only on release.
 */
export function RegionalPlot({
  genomeBuild,
  rows,
  chrom,
  dataWindow,
  view,
  context,
  ld,
  referenceKey,
  genesFilter,
  labelCatalog,
  selectedKey,
  highlightGene,
  title,
  ariaLabel,
  loading,
  rowsFailed = false,
  contextFailed = false,
  exportRootId,
  onVectorLayers,
  onViewChange,
  onSelect,
  onOpenVariant,
  onOpenGene,
  onLayout,
  qCeiling,
}: RegionalPlotProps) {
  const clipId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const touchRef = useRef(false);
  const dragRef = useRef<{ pointerId: number; startX: number; startView: RegionWindow; moved: boolean } | null>(null);
  const liveViewRef = useRef<RegionWindow | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const lastClickRef = useRef<{ index: number; at: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [liveView, setLiveView] = useState<RegionWindow | null>(null);
  /* A hit is an index into the rows it was found in and a position on the scale it
     was found against. Both go stale: another ancestry or window replaces the rows,
     a pan or a resize replaces the scale, and an index into the old rows is
     undefined (or the wrong variant) in the new. So the hit carries what it was
     found against and is ignored once either has changed; the next pointer move
     finds a fresh one. */
  const [hoverState, setHoverState] = useState<{ hit: Hover; rows: readonly RegionRow[]; x: (bp: number) => number } | null>(null);

  /* The ROOT is measured, never a padded wrapper: the viewBox, the canvas and the
     hit-test all rely on `dims.width` being this box's own width, exactly as the
     Manhattan plot does. Before first paint so a phone does not flash the wide plot. */
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => setWidth(Math.floor(root.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const shown = liveView ?? view;
  const catalogReady = context?.catalog.status === "ok";

  const genes = useMemo<readonly RegionGene[]>(() => {
    const layer = context?.genes;
    if (!layer || layer.status === "unavailable") return [];
    return genesFilter === "coding" ? layer.value.filter(isCodingGene) : layer.value;
  }, [context, genesFilter]);

  /* Rows are packed for the COMMITTED view and a margin past its edges, in base
     pairs, so a drag moves every gene together and no gene changes row under the
     pointer; only a commit (or a zoom) re-packs. */
  const probeDims = regionDims(width || 1000, { catalog: catalogReady, geneRows: 1 });
  const bpPerPx = spanOf(view) / Math.max(1, probeDims.right - probeDims.left);
  const geneLayout = useMemo(() => {
    const margin = Math.round(spanOf(view) * 0.25);
    const nearby = genes.filter((gene) => gene.end >= view.start - margin && gene.start <= view.end + margin);
    return packGenes(nearby, {
      bpPerPx,
      minWidthPx: 5,
      gapPx: 8,
      labelWidthPx: (name) => name.length * 6.6 + 6,
      view,
    });
  }, [genes, view, bpPerPx]);

  const dims = useMemo(
    () => regionDims(width || 1000, { catalog: catalogReady, geneRows: geneLayout.rows }),
    [width, catalogReady, geneLayout.rows],
  );
  const scatterIndex = useMemo(() => buildScatterIndex(rows, ld, referenceKey), [rows, ld, referenceKey]);
  const buckets = scatterIndex.buckets;
  const x = useMemo(() => xScale(shown, dims.left, dims.right), [shown, dims.left, dims.right]);
  const visibleStats = useMemo(
    () => visibleScatterStats(scatterIndex, view.start, view.end),
    [scatterIndex, view.start, view.end],
  );
  const strongest = Math.max(visibleStats.maxQ, qCeiling ?? 0);
  const scale = useMemo(
    () => regionScale({ top: dims.assoc.dataTop, bottom: dims.assoc.bottom }, strongest),
    [dims.assoc.dataTop, dims.assoc.bottom, strongest],
  );
  const y = useCallback((q: number) => yOfQ(scale, q), [scale]);
  const hover = hoverState !== null && hoverState.rows === rows && hoverState.x === x ? hoverState.hit : null;

  useEffect(() => {
    if (hover === null) return;
    const onDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setHoverState(null);
      }
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [hover]);

  const rowPositions = useMemo(() => {
    const positions = new Set<number>();
    for (let i = 0; i < rows.length; i += 1) positions.add(rows[i][ROW_POS]);
    return positions;
  }, [rows]);
  /* Where LocusZoom's catalog track draws a mark: a tested variant that also has a
     genome-wide significant claim in the catalog. Catalog hits at positions this
     series never tested are not drawn. */
  const catalogMarks = useMemo<readonly CatalogEntry[]>(
    () => (context?.catalog.status === "ok" ? context.catalog.value.filter((entry) => rowPositions.has(entry.pos)) : []),
    [context, rowPositions],
  );
  const visibleCatalogMarks = useMemo<readonly CatalogEntry[]>(
    () =>
      catalogMarks.filter((entry) => {
        const px = x(entry.pos);
        return px >= dims.left && px <= dims.right;
      }),
    [catalogMarks, x, dims.left, dims.right],
  );
  const recomb = context?.recomb.status === "ok" ? context.recomb.value : null;
  /* When the −log10(p) axis compresses above 20, confine the linear 0-100 cM/Mb recombination
     scale to the continuous lower segment so the curve never crosses the scale discontinuity. */
  const recombBox = useMemo(
    () => (scale.active ? { ...dims.assoc, dataTop: scale.breakY + scale.gap } : dims.assoc),
    [scale.active, scale.breakY, scale.gap, dims.assoc],
  );
  const recombPoints = useMemo(
    () => (recomb ? recombCurve(recomb, x, recombBox) : []),
    [recomb, x, recombBox],
  );

  /* Which catalogued variants get a label is decided by the data (`catalogLabelTargets`); where each goes is decided
     below, against the view, so a label never lands on another or outside the plot. Left out on a phone: there is no
     room to put a name beside a dot. The two are separate memos because the view moves on every frame of a drag and
     the data does not. */
  const catalogTargets = useMemo(
    () => (labelCatalog && !dims.compact && context?.catalog.status === "ok" ? catalogLabelTargets(rows, ld, referenceKey, context.catalog.value) : []),
    [labelCatalog, dims.compact, context, rows, ld, referenceKey],
  );
  const catalogLabels = useMemo(() => {
    const candidates = catalogTargets
      .map((target) => ({ x: x(rows[target.index][ROW_POS]), y: y(target.q), text: target.text }))
      .filter((candidate) => candidate.x > dims.left && candidate.x < dims.right);
    return placeLabels(candidates, { left: dims.left, right: dims.right, top: dims.assoc.dataTop }, Number.POSITIVE_INFINITY);
  }, [catalogTargets, dims.left, dims.right, dims.assoc.dataTop, rows, x, y]);

  useEffect(() => {
    if (width > 0) onLayout?.({ width: dims.width, height: dims.height });
  }, [width, dims.width, dims.height, onLayout]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(dims.width * dpr);
    const pixelHeight = Math.round(dims.height * dpr);
    // Resizing clears and reallocates the backing store: only when it really changed, not on every frame of a drag.
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const painter = canvas.getContext("2d");
    if (!painter) return;
    const box = dims.assoc;
    const margin = POINT_RADIUS + 1;
    const xRange = {
      minBp: bpAt(shown, dims.left, dims.right, box.left - margin),
      maxBp: bpAt(shown, dims.left, dims.right, box.right + margin),
    };
    paintScatter(painter, {
      rows,
      buckets,
      index: scatterIndex,
      xRange,
      x,
      y,
      box,
      width: dims.width,
      height: dims.height,
      devicePixelRatio: dpr,
      radius: POINT_RADIUS,
      underlay:
        recombPoints.length >= 2
          ? (context2d: ScatterContext) => {
              const firstX = recombPoints[0][0];
              const lastX = recombPoints[recombPoints.length - 1][0];
              context2d.fillStyle = RECOMB_FILL;
              context2d.globalAlpha = 1;
              context2d.beginPath();
              context2d.moveTo(firstX, box.bottom);
              for (const [px, py] of recombPoints) context2d.lineTo(px, py);
              context2d.lineTo(lastX, box.bottom);
              context2d.closePath();
              context2d.fill();
            }
          : undefined,
      beforeReference:
        recombPoints.length >= 2
          ? (context2d: ScatterContext) => {
              context2d.strokeStyle = RECOMB_HALO;
              context2d.lineWidth = RECOMB_HALO_WIDTH;
              context2d.globalAlpha = 1;
              context2d.beginPath();
              recombPoints.forEach(([px, py], i) => (i === 0 ? context2d.moveTo(px, py) : context2d.lineTo(px, py)));
              context2d.stroke();

              context2d.strokeStyle = RECOMB_STROKE;
              context2d.lineWidth = RECOMB_STROKE_WIDTH;
              context2d.globalAlpha = 1;
              context2d.beginPath();
              recombPoints.forEach(([px, py], i) => (i === 0 ? context2d.moveTo(px, py) : context2d.lineTo(px, py)));
              context2d.stroke();
            }
          : undefined,
    });
  }, [rows, buckets, scatterIndex, shown, x, y, dims, width, recombPoints]);

  /* The vector download asks for the scatter at the moment it is chosen, so what the owner is handed is ONE stable
     function that reads what is drawn now, not a copy made on every render. The latest layers live in a ref the plot
     keeps to itself and only the function reads. */
  const layersRef = useRef<VectorLayers | null>(null);
  const readLayers = useCallback<VectorLayers>(() => layersRef.current?.() ?? null, []);
  useEffect(() => {
    layersRef.current = () =>
      rows.length > VECTOR_POINT_LIMIT
        ? null
        : regionalVectorLayers({ rows, buckets, x, y, box: dims.assoc, recombBox, radius: POINT_RADIUS, recomb }).markup;
    return () => {
      layersRef.current = null;
    };
  }, [rows, buckets, x, y, dims.assoc, recombBox, recomb]);
  useEffect(() => {
    onVectorLayers?.(readLayers);
    return () => onVectorLayers?.(null);
  }, [onVectorLayers, readLayers]);

  /* Handlers read the latest view and layout through a ref, so the wheel listener
     (which must be attached natively to be non-passive) is attached once. */
  const latest = useRef({ view, dims, onViewChange });
  useEffect(() => {
    latest.current = { view, dims, onViewChange };
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (event: WheelEvent) => {
      // Plain scrolling must keep scrolling the page; ctrl/cmd + wheel (and a trackpad pinch, which arrives as ctrl) zooms.
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { view: current, dims: layout, onViewChange: commit } = latest.current;
      const box = root.getBoundingClientRect();
      const anchor = bpAt(current, layout.left, layout.right, event.clientX - box.left);
      /* In pixels whatever the device reports: a Chrome mouse notch is 100 px, but Firefox reports the same notch as 3 LINES
         (`deltaMode` 1), which read as pixels is a 1.2% zoom and no zoom at all. A line is about 33 px, a page about 400. */
      const pixels = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
      const next = zoomWindow(current, Math.exp(Math.max(-300, Math.min(300, pixels)) * 0.004), genomeBuild, anchor);
      if (next.start !== current.start || next.end !== current.end) commit(next);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [genomeBuild]);

  useEffect(() => () => {
    if (dragRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
  }, []);

  const cancelDragFrame = () => {
    if (dragRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
  };

  const selectedIndex = useMemo(() => indexOfKey(rows, selectedKey), [rows, selectedKey]);

  const hitAt = (px: number, py: number): Hover | null => {
    if (px < dims.left || px > dims.right) return null;
    const assoc = dims.assoc;
    if (py >= assoc.top && py <= assoc.bottom) {
      const hitRadius = touchRef.current ? 22 : 11;
      const xBounds = { minX: assoc.left - 1, maxX: assoc.right + 1 };
      const bpRange = {
        minBp: bpAt(shown, dims.left, dims.right, Math.max(xBounds.minX, px - hitRadius)),
        maxBp: bpAt(shown, dims.left, dims.right, Math.min(xBounds.maxX, px + hitRadius)),
      };
      const index = nearestRow(rows, buckets, x, y, px, py, hitRadius, scatterIndex, bpRange, xBounds);
      if (index >= 0) {
        const hitX = x(rows[index][ROW_POS]);
        const q = logP(rows[index][ROW_P]) ?? 0;
        return { kind: "variant", index, x: hitX, y: y(q) };
      }
      return null;
    }
    if (dims.catalog && py >= dims.catalog.top && py <= dims.catalog.bottom) {
      let best: CatalogEntry | null = null;
      let bestDistance = 8;
      for (const entry of visibleCatalogMarks) {
        const distance = Math.abs(x(entry.pos) - px);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = entry;
        }
      }
      return best ? { kind: "catalog", entry: best, x: x(best.pos), y: dims.catalog.bottom - 8 } : null;
    }
    if (py >= dims.genes.top && py <= dims.genes.bottom) {
      for (const { gene, row, labelBp } of geneLayout.placed) {
        if (row >= geneLayout.rows) continue;
        if (liveView === null && (gene.end < view.start || gene.start > view.end)) continue;
        const top = dims.genes.top + 12 + row * GENE_ROW_HEIGHT;
        if (py < top || py > top + GENE_ROW_HEIGHT) continue;
        const x0 = x(gene.start);
        const rawX1 = x(gene.end);
        if (rawX1 < dims.left || x0 > dims.right) continue;
        const x1 = Math.max(rawX1, x0 + 5);
        const from = Math.max(dims.left, x0);
        const to = Math.min(dims.right, x1);
        const centre = x(labelBp);
        const half = Math.max((gene.name.length * 6.6) / 2, 0);
        const onBar = px >= from - 3 && px <= to + 3 && py <= top + 16;
        const onLabel = py > top + 14 && px >= centre - half && px <= centre + half;
        if (onBar || onLabel) return { kind: "gene", gene, x: centre, y: top + 8 };
      }
    }
    return null;
  };

  const localPoint = (event: { clientX: number; clientY: number }) => {
    const box = rootRef.current?.getBoundingClientRect();
    return { px: event.clientX - (box?.left ?? 0), py: event.clientY - (box?.top ?? 0) };
  };

  const releaseCaptureIfHeld = (pointerId: number) => {
    const root = rootRef.current;
    if (!root) return;
    if (typeof root.hasPointerCapture === "function" && !root.hasPointerCapture(pointerId)) return;
    try {
      root.releasePointerCapture?.(pointerId);
    } catch {
      // Ignore synthetic events where capture was never established.
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    touchRef.current = event.pointerType === "touch";
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (dragRef.current !== null) return;
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startView: shown, moved: false };
    /* Captured from the press, so the release is heard wherever it happens. Captured only once a drag began, a press that left
       the plot without travelling "far enough" sent its pointerup elsewhere, and the plot stayed armed: coming back with no
       button held, the view followed the mouse. */
    try {
      rootRef.current?.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer ids without an active pointer.
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    let drag = dragRef.current;
    if (drag && drag.pointerId !== event.pointerId) return;
    if (drag && event.buttons === 0) {
      // No button is down, so the release happened somewhere this plot did not hear (an alt-tab, a context menu): the drag is over.
      releaseCaptureIfHeld(drag.pointerId);
      cancelDragFrame();
      dragRef.current = null;
      liveViewRef.current = null;
      setLiveView(null);
      drag = null;
    }
    if (drag) {
      const dx = event.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) > DRAG_THRESHOLD) {
        drag.moved = true;
        setHoverState(null);
      }
      if (drag.moved) {
        const perPixel = spanOf(drag.startView) / Math.max(1, dims.right - dims.left);
        const shift = Math.round(-dx * perPixel);
        const next = clampToChromosome({ chrom, start: drag.startView.start + shift, end: drag.startView.end + shift }, genomeBuild);
        liveViewRef.current = next;
        // Coalesce high-frequency pointermove events to one render + canvas paint per animation frame.
        if (typeof requestAnimationFrame === "function") {
          if (dragRafRef.current === null) {
            dragRafRef.current = requestAnimationFrame(() => {
              dragRafRef.current = null;
              if (dragRef.current?.moved && liveViewRef.current) setLiveView(liveViewRef.current);
            });
          }
        } else {
          setLiveView(next);
        }
        return;
      }
    }
    if (event.pointerType === "touch") return;
    touchRef.current = false;
    const { px, py } = localPoint(event);
    const hit = hitAt(px, py);
    setHoverState((current) => {
      if (hit === null) return null;
      return current !== null && current.rows === rows && current.x === x && sameHover(current.hit, hit) ? current : { hit, rows, x };
    });
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    cancelDragFrame();
    releaseCaptureIfHeld(event.pointerId);
    if (drag.moved) {
      const committed = liveViewRef.current;
      liveViewRef.current = null;
      setLiveView(null);
      if (committed && (committed.start !== view.start || committed.end !== view.end)) onViewChange(committed);
      return;
    }
    // A press that did not travel is a click.
    const { px, py } = localPoint(event);
    const hit = hitAt(px, py);
    if (hit?.kind === "variant") {
      const now = Date.now();
      const previous = lastClickRef.current;
      if (event.ctrlKey || event.metaKey || (previous && previous.index === hit.index && now - previous.at < DOUBLE_CLICK_MS)) {
        lastClickRef.current = null;
        onOpenVariant(hit.index);
        return;
      }
      lastClickRef.current = { index: hit.index, at: now };
      onSelect(hit.index);
    } else if (hit?.kind === "gene") {
      if (hit.gene.linked) onOpenGene(hit.gene.name);
    } else if (hit?.kind === "catalog") {
      /* A catalog mark is drawn only where a tested variant sits (`catalogMarks`), so it selects that variant:
         the selected card is where its catalog trait, rsID and the links to the catalog and dbSNP are. At a
         position with more than one allele, the strongest. */
      let best = -1;
      for (let i = 0; i < rows.length; i += 1) {
        if (rows[i][ROW_POS] === hit.entry.pos && (best === -1 || rows[i][ROW_P] < rows[best][ROW_P])) best = i;
      }
      if (best >= 0) onSelect(best);
    } else if (hit === null) {
      onSelect(null);
    }
  };

  const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    releaseCaptureIfHeld(event.pointerId);
    cancelDragFrame();
    dragRef.current = null;
    liveViewRef.current = null;
    setLiveView(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    /* The browser's and the system's shortcuts are not the plot's: Alt+Left and Cmd+Left are Back, and Ctrl or Cmd with + and - is
       the page zoom (WCAG 1.4.4). Swallowing them took Back away from a keyboard user who had only clicked the plot. */
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next: RegionWindow | null = null;
    if (event.key === "ArrowLeft") next = panWindow(view, -0.25, genomeBuild);
    else if (event.key === "ArrowRight") next = panWindow(view, 0.25, genomeBuild);
    else if (event.key === "+" || event.key === "=") next = zoomWindow(view, 0.5, genomeBuild);
    else if (event.key === "-" || event.key === "_") next = zoomWindow(view, 2, genomeBuild);
    else if (event.key === "Escape") {
      if (hover !== null) {
        event.preventDefault();
        setHoverState(null);
        return;
      }
      if (selectedKey !== null) {
        event.preventDefault();
        onSelect(null);
        return;
      }
    }
    if (next === null) return;
    event.preventDefault();
    if (next.start !== view.start || next.end !== view.end) onViewChange(next);
  };

  /* --------------------------------------------------------------- drawing */

  const yTicks = useMemo(() => thinTicks(regionYTicks(scale), scale, 14), [scale]);
  const xTicks = useMemo(() => regionXTicks(shown, dims.compact ? 4 : 6), [shown, dims.compact]);
  const assoc = dims.assoc;
  const thresholdY = y(GENOME_WIDE_LOGP);
  const hasUnderflow = visibleStats.hasUnderflow;
  const floorY = y(P_FLOOR_Q);
  const selected = selectedIndex >= 0
    ? { x: x(rows[selectedIndex][ROW_POS]), y: y(logP(rows[selectedIndex][ROW_P]) ?? 0) }
    : null;
  const hovered = hover?.kind === "variant" ? { x: x(rows[hover.index][ROW_POS]), y: y(logP(rows[hover.index][ROW_P]) ?? 0) } : null;
  const geneSpan = highlightGene
    ? { x0: Math.max(dims.left, x(highlightGene.start)), x1: Math.min(dims.right, x(highlightGene.end)) }
    : null;
  /* Only while data is in flight or the plot is being dragged: the part of the
     panel the loaded rows do not reach is shaded, so an empty edge reads as
     "not loaded yet" and not as "no variants here". */
  const uncovered = loading || rowsFailed || liveView !== null
    ? [
        dataWindow.start > shown.start ? { x0: dims.left, x1: Math.min(dims.right, x(dataWindow.start)) } : null,
        dataWindow.end < shown.end ? { x0: Math.max(dims.left, x(dataWindow.end)), x1: dims.right } : null,
      ].filter((band): band is { x0: number; x1: number } => band !== null && band.x1 > band.x0)
    : [];

  const tip = hover
    ? {
        left: Math.max(4, hover.x + 16 + TOOLTIP_WIDTH > dims.width - 4 ? hover.x - TOOLTIP_WIDTH - 16 : hover.x + 16),
        top: Math.max(4, Math.min(dims.height - 165, hover.y - 14)),
      }
    : null;
  const hoverRow = hover?.kind === "variant" ? rows[hover.index] : null;
  const hoverKey = hoverRow ? keyOfRow(hoverRow) : null;
  const hoverR2 = hoverKey !== null && ld ? ld.get(hoverKey) : undefined;
  const hoverAtFloor = hoverRow !== null && isPValueUnderflow(hoverRow[ROW_P]);
  const hoverSeUnderflow = hoverRow !== null && isUnderflowedSe(hoverRow);

  return (
    /* Padding only. It is deliberately OUTSIDE the measured box. */
    <div className="relative px-2 pt-1.5">
      <div
        ref={rootRef}
        id={exportRootId}
        role="region"
        aria-roledescription="interactive regional association plot"
        tabIndex={0}
        aria-label={ariaLabel}
        data-regional-plot=""
        data-plot-root=""
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={() => setHoverState(null)}
        className="relative select-none rounded-[4px] bg-white focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199] focus-visible:ring-offset-2"
        // `pan-y pinch-zoom` stays allowed: vertical swipes keep scrolling the page and a pinch can still zoom it (WCAG 1.4.4); a sideways drag is the plot's.
        style={{
          height: dims.height,
          touchAction: "pan-y pinch-zoom",
          cursor: liveView ? "grabbing" : hover && (hover.kind !== "gene" || hover.gene.linked) ? "pointer" : "grab",
        }}
      >
        {/* The canvas must be the FIRST canvas and the main svg the FIRST svg in
            this root: `canvasPngExportAction` takes `querySelector` of each. */}
        <canvas ref={canvasRef} aria-hidden="true" className="absolute left-0 top-0 h-full w-full" />
        <svg aria-hidden="true" viewBox={`0 0 ${dims.width} ${dims.height}`} className="pointer-events-none absolute left-0 top-0 h-full w-full">
          <title>{title}</title>
          <desc>
            Regional association plot: −log10 p-values of the variants in the window against position, coloured by linkage
            disequilibrium with the reference variant, with the genes of the window beneath.
          </desc>
          <defs>
            <clipPath id={`${clipId}-genes`}>
              <rect x={dims.genes.left} y={dims.genes.top} width={dims.genes.right - dims.genes.left} height={dims.genes.bottom - dims.genes.top} />
            </clipPath>
          </defs>

          {geneSpan && geneSpan.x1 > geneSpan.x0 ? (
            <rect
              data-testid="gene-highlight"
              x={geneSpan.x0}
              y={assoc.top}
              width={geneSpan.x1 - geneSpan.x0}
              height={dims.genes.bottom - assoc.top}
              fill={BRAND}
              fillOpacity={0.055}
            />
          ) : null}

          {/* GWAS Catalog track */}
          {dims.catalog ? (
            <g data-testid="catalog-track">
              <text x={dims.left} y={dims.catalog.top + 10} fontSize={10.5} fontWeight={600} fontFamily={FONT} fill={AXIS_TEXT}>
                Hits in GWAS Catalog
              </text>
              <line x1={dims.left} x2={dims.right} y1={dims.catalog.bottom - 4} y2={dims.catalog.bottom - 4} stroke={FRAME} />
              {visibleCatalogMarks.length === 0 ? (
                <text x={(dims.left + dims.right) / 2} y={dims.catalog.bottom - 12} textAnchor="middle" fontSize={11} fontFamily={FONT} fill={AXIS_TEXT}>
                  No catalog hits at tested variants in this window
                </text>
              ) : (
                visibleCatalogMarks.map((entry) => {
                  const px = x(entry.pos);
                  return <line key={entry.pos} x1={px} x2={px} y1={dims.catalog!.bottom - 4} y2={dims.catalog!.bottom - 21} stroke={CATALOG_COLOR} strokeWidth={2} />;
                })
              )}
            </g>
          ) : null}

          {/* Association panel: shading of unloaded edges, grid, y labels */}
          {uncovered.map((band) => (
            <rect key={band.x0} x={band.x0} y={assoc.top} width={band.x1 - band.x0} height={assoc.bottom - assoc.top} fill="#f3f2f7" />
          ))}
          {yTicks.map((tick) => (
            <g key={tick.q}>
              <line x1={assoc.left} x2={assoc.right} y1={tick.y} y2={tick.y} stroke={GRID} strokeWidth={1} />
              <text x={assoc.left - 7} y={tick.y} textAnchor="end" dominantBaseline="middle" fontSize={11} fontFamily={FONT} fill={AXIS_TEXT}>
                {formatFloorTickLabel(tick, P_FLOOR_Q)}
              </text>
            </g>
          ))}
          <line x1={assoc.left} x2={assoc.right} y1={thresholdY} y2={thresholdY} stroke={THRESHOLD_STROKE} strokeWidth={1.25} strokeDasharray="6 5" />
          <g data-testid="threshold-label">
            <rect
              x={assoc.left + 4}
              y={thresholdY - 17}
              width={48}
              height={15}
              rx={3}
              fill="rgba(255,255,255,0.92)"
              stroke="rgba(196,97,103,0.35)"
              strokeWidth={0.75}
            />
            <text
              x={assoc.left + 28}
              y={thresholdY - 9.2}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={10.5}
              fontWeight={600}
              fontFamily={FONT}
              fill={THRESHOLD_TEXT}
            >
              5×10⁻⁸
            </text>
          </g>
          {hasUnderflow ? (
            <g data-testid="underflow-ceiling">
              <line
                x1={assoc.left}
                x2={assoc.right}
                y1={floorY}
                y2={floorY}
                stroke="#b8b2c4"
                strokeWidth={1}
                strokeDasharray="2 3"
              />
              {!dims.compact ? (
                <text
                  x={assoc.left + 6}
                  y={floorY - 7}
                  textAnchor="start"
                  fontSize={9.5}
                  fontFamily={FONT}
                  fill={AXIS_TEXT}
                  stroke="rgba(255,255,255,.94)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  p &lt; 2.2×10⁻³⁰⁸ floor
                </text>
              ) : null}
            </g>
          ) : null}
          {scale.active ? (
            <g>
              <rect
                data-testid="axis-break-band"
                x={assoc.left + 1}
                y={scale.breakY - 4}
                width={Math.max(0, assoc.right - assoc.left - 2)}
                height={8}
                fill="#f6f5fa"
                fillOpacity={0.8}
              />
              <line
                data-testid="axis-break-guide"
                x1={assoc.left}
                x2={assoc.right}
                y1={scale.breakY}
                y2={scale.breakY}
                stroke="#d5d0df"
                strokeWidth={1}
                strokeDasharray="3 4"
              />
            </g>
          ) : null}
          <rect x={assoc.left + 0.5} y={assoc.top + 0.5} width={assoc.right - assoc.left - 1} height={assoc.bottom - assoc.top - 1} fill="none" stroke={FRAME} />
          {scale.active ? (
            <g data-testid="axis-break-mark">
              <rect x={assoc.left - 2} y={scale.breakY - 5} width={4} height={10} fill="#ffffff" />
              <polyline
                points={`${assoc.left - 5},${scale.breakY - 6} ${assoc.left + 5},${scale.breakY - 2} ${assoc.left - 5},${scale.breakY + 2} ${assoc.left + 5},${scale.breakY + 6}`}
                fill="none"
                stroke="#8b8494"
                strokeWidth={1.25}
              />
            </g>
          ) : null}
          <text x={assoc.left} y={assoc.top - 6} fontSize={11} fontFamily={FONT} fill={AXIS_TEXT}>−log₁₀(p)</text>

          {catalogLabels.length > 0 ? (
            <g data-testid="catalog-labels">
              {/* Keyed by place in the list, not by where the label is: x moves on every frame of a drag, and a key that carried it
                  would unmount and remount every label on every frame. They hold no state, so a node can be reused for whichever
                  label lands in its place. */}
              {catalogLabels.map((label, index) => (
                <text
                  key={index}
                  x={label.x}
                  y={label.y}
                  textAnchor={label.anchor}
                  dominantBaseline="middle"
                  fontSize={10.5}
                  fontWeight={700}
                  fontFamily={FONT}
                  fill="#333333"
                  stroke="rgba(255,255,255,.92)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {label.text}
                </text>
              ))}
            </g>
          ) : null}

          {/* The recombination axis (confined to the continuous lower segment when the left y-axis breaks) */}
          {recombPoints.length >= 2 ? (
            <g data-testid="recomb-axis">
              <text x={assoc.right} y={assoc.top - 6} textAnchor="end" fontSize={11} fontFamily={FONT} fill={RECOMB_TEXT}>
                Recombination rate (cM/Mb)
              </text>
              {scale.active ? (
                <line
                  data-testid="recomb-axis-rail"
                  x1={assoc.right - 0.5}
                  x2={assoc.right - 0.5}
                  y1={recombBox.dataTop}
                  y2={recombBox.bottom}
                  stroke={RECOMB_COLOR}
                  strokeOpacity={0.45}
                  strokeWidth={1.25}
                />
              ) : null}
              {RECOMB_TICKS.map((tick) => {
                const ty = recombY({ dataTop: recombBox.dataTop, bottom: recombBox.bottom }, tick);
                return (
                  <g key={tick}>
                    <line x1={assoc.right} x2={assoc.right + 4} y1={ty} y2={ty} stroke={RECOMB_COLOR} strokeOpacity={0.78} />
                    <text x={assoc.right + 7} y={ty} dominantBaseline="middle" fontSize={11} fontFamily={FONT} fill={RECOMB_TEXT}>
                      {tick}
                    </text>
                  </g>
                );
              })}
            </g>
          ) : null}

          {rows.length === 0 && !loading ? (
            <text x={(assoc.left + assoc.right) / 2} y={(assoc.dataTop + assoc.bottom) / 2} textAnchor="middle" fontSize={13} fontFamily={FONT} fill={AXIS_TEXT}>
              {rowsFailed ? "The variants of this window could not be loaded." : "No variants were tested in this window."}
            </text>
          ) : null}

          {/* x axis */}
          {xTicks.map((tick) => {
            const px = x(tick.bp);
            if (px < assoc.left - 1 || px > assoc.right + 1) return null;
            return (
              <g key={tick.bp}>
                <line x1={px} x2={px} y1={assoc.bottom} y2={assoc.bottom + 4} stroke="#b9b4c4" />
                <text x={px} y={dims.tickY} textAnchor="middle" fontSize={11} fontFamily={FONT} fill={AXIS_TEXT}>
                  {tick.label}
                </text>
              </g>
            );
          })}
          <text x={(assoc.left + assoc.right) / 2} y={dims.titleY} textAnchor="middle" fontSize={11.5} fontWeight={600} fontFamily={FONT} fill="#374151">
            Chromosome {chrom} (Mb)
          </text>

          {/* Genes */}
          <g data-testid="gene-track">
            <text x={dims.left} y={dims.genes.top + 8} fontSize={10.5} fontWeight={600} fontFamily={FONT} fill={AXIS_TEXT}>Genes</text>
            {geneLayout.rows === 0 && context?.genes.status !== "unavailable" ? (
              <text x={(dims.left + dims.right) / 2} y={dims.genes.top + 30} textAnchor="middle" fontSize={11} fontFamily={FONT} fill={AXIS_TEXT}>
                {context === null ? (contextFailed ? "Gene models could not be loaded." : "Loading genes…") : "No genes in this window."}
              </text>
            ) : null}
            {context?.genes.status === "unavailable" ? (
              <text x={(dims.left + dims.right) / 2} y={dims.genes.top + 30} textAnchor="middle" fontSize={11} fontFamily={FONT} fill={AXIS_TEXT}>
                Genes are unavailable for this window.
              </text>
            ) : null}
            {/* The clip serves the live drawing, where a drag carries a label past the edge. The image
                export strips `clip-path` (it will not follow a reference), so the geometry below
                clamps to the plot area as well: at rest nothing here depends on the clip. */}
            <g clipPath={`url(#${clipId}-genes)`}>
              {geneLayout.placed.map(({ gene, row, labelBp }) => {
                if (row >= geneLayout.rows) return null;
                if (liveView === null && (gene.end < view.start || gene.start > view.end)) return null;
                const top = dims.genes.top + 12 + row * GENE_ROW_HEIGHT;
                const cy = top + 9;
                const x0 = x(gene.start);
                const rawX1 = x(gene.end);
                if (rawX1 < dims.left || x0 > dims.right) return null;
                const x1 = Math.max(rawX1, x0 + 5);
                const from = Math.max(dims.left, x0);
                const to = Math.min(dims.right, x1);
                const fallbackWidth = Math.min(dims.right - from, Math.max(5, to - from));
                const color = gene.type === null || isCodingGene(gene) ? GENE_COLOR : GENE_MUTED;
                const emphasised = highlightGene?.name === gene.name;
                const centre = x(labelBp);
                const arrows: number[] = [];
                if (gene.strand !== null && gene.exons.length > 0) {
                  for (let ax = from + 22; ax < to - 8; ax += 42) arrows.push(ax);
                }
                const direction = gene.strand === "-" ? -1 : 1;
                return (
                  <g key={`${gene.id ?? gene.name}:${gene.start}`} data-gene={gene.name}>
                    {gene.exons.length > 0 ? (
                      <>
                        <line x1={from} x2={to} y1={cy} y2={cy} stroke={color} strokeWidth={1.2} />
                        {arrows.map((ax) => (
                          <polyline
                            key={ax}
                            points={`${ax - 2 * direction},${cy - 3} ${ax + 2 * direction},${cy} ${ax - 2 * direction},${cy + 3}`}
                            fill="none"
                            stroke={color}
                            strokeWidth={1}
                          />
                        ))}
                        {gene.exons.map(([start, end], index) => {
                          const ex0 = x(start);
                          const rawEx1 = x(end);
                          if (rawEx1 < dims.left || ex0 > dims.right) return null;
                          const e0 = Math.max(dims.left, ex0);
                          const e1 = Math.min(dims.right, Math.max(rawEx1, ex0 + 1.4));
                          return e1 > e0 ? <rect key={`${start}-${end}-${index}`} x={e0} y={cy - GENE_BAR / 2} width={e1 - e0} height={GENE_BAR} fill={color} /> : null;
                        })}
                      </>
                    ) : fallbackWidth > 0 ? (
                      <rect x={from} y={cy - 3.5} width={fallbackWidth} height={7} fill={color} fillOpacity={0.85} rx={1.5} />
                    ) : null}
                    <text
                      x={centre}
                      y={top + 25}
                      textAnchor="middle"
                      fontSize={11}
                      fontStyle="italic"
                      fontWeight={emphasised ? 700 : 500}
                      fontFamily={FONT}
                      fill={emphasised ? BRAND : "#34303c"}
                    >
                      {gene.name}
                    </text>
                  </g>
                );
              })}
            </g>
          </g>
        </svg>

        {/* Interaction layer: the selection and the hover. A SECOND svg, after the
            export one, so a hover never repaints the drawing the image captures. */}
        <svg aria-hidden="true" viewBox={`0 0 ${dims.width} ${dims.height}`} className="pointer-events-none absolute left-0 top-0 h-full w-full">
          {[
            hovered && hover?.kind === "variant" && hover.index !== selectedIndex ? { at: hovered, selected: false } : null,
            selected ? { at: selected, selected: true } : null,
          ].map((mark) =>
            mark && mark.at.x >= assoc.left - 1 && mark.at.x <= assoc.right + 1 ? (
              <g key={mark.selected ? "selected" : "hover"} data-testid={mark.selected ? "selected-mark" : "hover-mark"}>
                {dims.catalog ? (
                  <line
                    data-guide="catalog"
                    x1={mark.at.x}
                    x2={mark.at.x}
                    y1={dims.catalog.top + 14}
                    y2={dims.catalog.bottom - 4}
                    stroke={mark.selected ? "rgba(31,41,55,.35)" : "rgba(31,41,55,.18)"}
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                ) : null}
                <line
                  data-guide="assoc"
                  x1={mark.at.x}
                  x2={mark.at.x}
                  y1={assoc.top}
                  y2={assoc.bottom}
                  stroke={mark.selected ? "rgba(31,41,55,.55)" : "rgba(31,41,55,.28)"}
                  strokeWidth={1}
                />
                <line
                  data-guide="genes"
                  x1={mark.at.x}
                  x2={mark.at.x}
                  y1={dims.genes.top + 12}
                  y2={dims.genes.bottom}
                  stroke={mark.selected ? "rgba(31,41,55,.35)" : "rgba(31,41,55,.18)"}
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
                <circle cx={mark.at.x} cy={mark.at.y} r={mark.selected ? 9.5 : 8} fill="none" stroke={INK} strokeWidth={mark.selected ? 2.25 : 1.5} />
              </g>
            ) : null,
          )}
        </svg>

        {hover && tip ? (
          <div
            role="presentation"
            data-testid="region-tooltip"
            style={{
              position: "absolute",
              left: tip.left,
              top: tip.top,
              width: TOOLTIP_WIDTH,
              zIndex: 5,
              padding: "10px 12px",
              borderRadius: 6,
              background: "#34303c",
              color: "#fff",
              fontSize: 12,
              lineHeight: 1.45,
              boxShadow: "0 8px 24px rgba(20,16,40,.3)",
              pointerEvents: "none",
            }}
          >
            {hover.kind === "variant" && hoverRow ? (
              <>
                <div style={{ fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>
                  {labelOfRow(chrom, hoverRow)}
                </div>
                <div style={{ opacity: 0.75 }}>
                  {[hoverRow[ROW_RSID], hoverRow[ROW_GENE]].filter(Boolean).join(" · ") || "no nearby gene"}
                </div>
                <div style={{ marginTop: 4, fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                  {formatPClause(hoverRow[ROW_P], hoverAtFloor)}
                </div>
                {hoverSeUnderflow ? (
                  <>
                    <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                      β {formatBeta(hoverRow[ROW_BETA])} · SE {formatSe(hoverRow[ROW_SE])} (p underflow)
                    </div>
                    <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                      AF {formatFreq(hoverRow[ROW_AF])}
                    </div>
                  </>
                ) : (
                  <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                    β {formatBeta(hoverRow[ROW_BETA])} (SE {formatSe(hoverRow[ROW_SE])}) · AF {formatFreq(hoverRow[ROW_AF])}
                  </div>
                )}
                {ld ? (
                  <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                    {buckets[hover.index] === BUCKET_REFERENCE
                      ? "LD reference variant"
                      : hoverR2 === undefined
                        ? "r² not available"
                        : `r² ${hoverR2.toFixed(3)} with the reference`}
                  </div>
                ) : null}
                <div style={{ marginTop: 4, fontSize: 10.5, opacity: 0.6 }}>Click to select · double-click for the variant page</div>
              </>
            ) : null}
            {hover.kind === "gene" ? (
              <>
                <div style={{ fontStyle: "italic", fontWeight: 700 }}>{hover.gene.name}</div>
                <div style={{ opacity: 0.75, fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                  {formatCount(hover.gene.start)}-{formatCount(hover.gene.end)}
                  {hover.gene.strand ? ` (${hover.gene.strand})` : ""}
                </div>
                {hover.gene.type ? <div style={{ opacity: 0.75 }}>{hover.gene.type.replaceAll("_", " ")}</div> : null}
                {hover.gene.id ? <div style={{ opacity: 0.75, fontFamily: "ui-monospace, monospace", fontSize: 11 }}>{hover.gene.id}</div> : null}
                {hover.gene.transcriptId ? <div style={{ opacity: 0.6, fontFamily: "ui-monospace, monospace", fontSize: 11 }}>{hover.gene.transcriptId}</div> : null}
                {hover.gene.linked ? <div style={{ marginTop: 4, fontSize: 10.5, opacity: 0.6 }}>Click to open the gene page</div> : null}
              </>
            ) : null}
            {hover.kind === "catalog" ? (
              <>
                <div style={{ fontWeight: 600 }}>{hover.entry.rsid ?? `${chrom}:${formatCount(hover.entry.pos)}`}</div>
                <div>{hover.entry.trait}</div>
                <div style={{ marginTop: 2, fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
                  p = {formatCatalogPValue(hover.entry.logP)}
                </div>
                <div style={{ opacity: 0.75 }}>
                  {hover.entry.count} GWAS Catalog {hover.entry.count === 1 ? "entry" : "entries"} at this position
                </div>
                <div style={{ marginTop: 4, fontSize: 10.5, opacity: 0.6 }}>Click to select this variant</div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {loading ? (
        <div
          role="status"
          data-testid="region-loading"
          style={{
            position: "absolute",
            right: 16,
            top: 8,
            padding: "1px 8px",
            borderRadius: 6,
            border: "1px solid #e2e4e8",
            background: "rgba(255,255,255,.92)",
            fontSize: 12,
            lineHeight: "16px",
            color: "#4b5563",
            pointerEvents: "none",
          }}
        >
          Loading region…
        </div>
      ) : null}
    </div>
  );
}
