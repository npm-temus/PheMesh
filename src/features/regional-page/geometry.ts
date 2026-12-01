import type { RegionWindow } from "@/features/regional-page/contracts";
import { AXIS_BREAK_TRIGGER_Q } from "@/features/visualizations-next/axis-break";
import { buildManhattanScale, ticksForScale, type ManhattanScale, type ManhattanTick } from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";
import { niceStep } from "@/features/visualizations-next/plot-ticks";
import { negLog10 } from "@/lib/constants";
import { formatPValueExponent, TYPOGRAPHIC_MINUS } from "@/lib/pvalues";

/** Below this the plot is the compact (phone) layout. */
export const COMPACT_BELOW = 640;
const MIN_WIDTH = 240;

export const GENE_ROW_HEIGHT = 27;
const CATALOG_HEIGHT = 40;

export type Box = Readonly<{ left: number; right: number; top: number; bottom: number }>;

/**
 * The regional plot's layout in CSS pixels, top to bottom: an optional GWAS
 * Catalog track, the association panel, its x axis, and the genes. Everything is
 * positioned from these numbers and the SVG's viewBox is exactly `width x
 * height`, so what is on screen and what the image export rasterises are the
 * same drawing -- the rule the Manhattan plot follows too.
 */
export type RegionDims = Readonly<{
  width: number;
  height: number;
  compact: boolean;
  left: number;
  right: number;
  catalog: Box | null;
  /** The association panel's frame; `dataTop` is where the strongest value sits, a headroom below `top`. */
  assoc: Box & Readonly<{ dataTop: number }>;
  /** Baseline of the x axis tick labels, and of its title. */
  tickY: number;
  titleY: number;
  genes: Box;
}>;

export function regionDims(containerWidth: number, options: Readonly<{ catalog: boolean; geneRows: number }>): RegionDims {
  const width = Math.max(MIN_WIDTH, Math.round(containerWidth));
  const compact = width < COMPACT_BELOW;
  const left = compact ? 40 : 54;
  const right = width - (compact ? 40 : 58);
  let cursor = 4;
  let catalog: Box | null = null;
  if (options.catalog) {
    catalog = { left, right, top: cursor, bottom: cursor + CATALOG_HEIGHT };
    cursor = catalog.bottom + 8;
  }
  // 22px above the frame for the axis titles, then headroom so the strongest dot is not half outside the clip.
  const top = cursor + 22;
  const dataTop = top + (compact ? 12 : 16);
  const bottom = dataTop + (compact ? 210 : 270);
  const tickY = bottom + 16;
  const titleY = bottom + 34;
  const genesTop = titleY + 10;
  // No cap, as in LocusZoom: the track is as tall as the rows it is given (the plot gives it the rows the genes in view use).
  const rows = Math.max(1, options.geneRows);
  const genesBottom = genesTop + 12 + rows * GENE_ROW_HEIGHT;
  return {
    width,
    height: genesBottom + 6,
    compact,
    left,
    right,
    catalog,
    assoc: { left, right, top, bottom, dataTop },
    tickY,
    titleY,
    genes: { left, right, top: genesTop, bottom: genesBottom },
  };
}

/** Base pair → x pixel for a view. */
export function xScale(view: Pick<RegionWindow, "start" | "end">, left: number, right: number): (bp: number) => number {
  const span = Math.max(1, view.end - view.start);
  const scale = (right - left) / span;
  return (bp) => left + (bp - view.start) * scale;
}

/** x pixel → base pair, the inverse. */
export function bpAt(view: Pick<RegionWindow, "start" | "end">, left: number, right: number, x: number): number {
  const span = Math.max(1, view.end - view.start);
  return view.start + ((x - left) / (right - left)) * span;
}

/** −log10(p), capped at the p-value floor that every plot in this app uses; null for a p that is not a probability. */
export const logP: (p: number) => number | null = negLog10;

/**
 * Format a GWAS Catalog p-value directly from its −log10(p) without computing
 * `10 ** -logP`, which underflows to 0 for logP >= 324 and loses precision in
 * the IEEE-754 subnormal range (308 < logP < 324).
 */
export function formatCatalogPValue(negLog10P: number): string {
  if (!Number.isFinite(negLog10P) || negLog10P < 0) return "—";
  let exp = Math.floor(-negLog10P);
  let mantissa = 10 ** (-negLog10P - exp);
  if (Number(mantissa.toFixed(2)) >= 10) {
    exp += 1;
    mantissa /= 10;
  }
  return `${mantissa.toFixed(2)}e${formatPValueExponent(exp, TYPOGRAPHIC_MINUS)}`;
}

/**
 * The y axis for a window's rows. LocusZoom's `min_extent [0, 10]` with a 10%
 * upper buffer, so a window with nothing significant still shows the 5e-8 line;
 * and above the trigger the axis compresses at 20 with a break, exactly as the
 * Manhattan plot's does, so the two plots read alike where they share an axis.
 * A p of zero sits at the floor (323), which is what forces the break at HBB.
 */
export function regionScale(frame: Readonly<{ top: number; bottom: number }>, strongest: number): ManhattanScale {
  const maxQ = strongest > AXIS_BREAK_TRIGGER_Q ? strongest : Math.min(AXIS_BREAK_TRIGGER_Q, Math.max(10, strongest * 1.1));
  return buildManhattanScale(frame, maxQ);
}

export type YTick = ManhattanTick;

/**
 * Labelled stops for the −log10(p) axis: the Manhattan's own tick builder, so the two plots
 * read alike where they share an axis (e.g. 0, 5, 10, 15, 20 // 100, 200, >300 at the floor).
 */
export function regionYTicks(scale: ManhattanScale): YTick[] {
  return ticksForScale(scale, 4);
}

export type XTick = Readonly<{ bp: number; label: string }>;

/**
 * Mb stops across a view, on round numbers, labelled with as many decimals as
 * the step needs (5.1, 5.2 ... at 400 kb; 5.226, 5.227 ... at 4 kb), which is
 * how LocusZoom labels its region axis.
 */
export function regionXTicks(view: Pick<RegionWindow, "start" | "end">, target = 6): XTick[] {
  const fromMb = view.start / 1e6;
  const toMb = view.end / 1e6;
  const step = niceStep(toMb - fromMb, target);
  const decimals = Math.min(6, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
  const ticks: XTick[] = [];
  for (let index = Math.ceil(fromMb / step - 1e-9); index <= Math.floor(toMb / step + 1e-9); index += 1) {
    const mb = Math.round(index * step * 1e6) / 1e6;
    ticks.push({ bp: Math.round(mb * 1e6), label: mb.toFixed(decimals) });
  }
  return ticks;
}

/** Recombination-rate stops: LocusZoom pins the right axis to 0-100 cM/Mb. */
export const RECOMB_TICKS: readonly number[] = [0, 25, 50, 75, 100];
export const RECOMB_CEILING = 100;

export function recombY(box: Readonly<{ dataTop: number; bottom: number }>, rate: number): number {
  return box.bottom - (Math.min(RECOMB_CEILING, Math.max(0, rate)) / RECOMB_CEILING) * (box.bottom - box.dataTop);
}
