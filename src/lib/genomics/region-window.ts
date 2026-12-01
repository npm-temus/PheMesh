export type RegionWindow = Readonly<{ chrom: string; start: number; end: number }>;
import { CHROM_ORDER, GENE_PAD_BP, MAX_REGION_SPAN, normalizeChrom } from "@/lib/constants";
import { chromosomeLengths, type GenomeBuild } from "./genome-build";

/** The narrowest window the plot zooms to: below this a "region" is a handful of variants. */
export const MIN_REGION_SPAN = 1_000;

/**
 * The widest window of context (genes, recombination, catalog) one request may
 * cover: a view at the region limit plus a view's width either side, and the
 * grid's rounding. Association rows have the narrower `MAX_REGION_SPAN`.
 */
export const CONTEXT_MAX_SPAN = 3 * MAX_REGION_SPAN + 100_000;

/** The flank a variant's regional plot opens with, as the old PheWeb sized it (`get_link_to_LZ`). */
export const VARIANT_FLANK_BP = 200_000;

export const spanOf = (window: Pick<RegionWindow, "start" | "end">): number => window.end - window.start + 1;

/**
 * The window a gene opens on: the gene with up to 100 kb either side.
 *
 * A port of PheWeb's `pad_gene` (`pheweb/utils.py`), which its own asserts pin:
 * the padding is whatever brings the window to 500 kb, but never more than
 * 200 kb in total, never below the chromosome's start, and never more than
 * 100 kb on the right. A gene that is already 500 kb or longer gets none.
 *
 * Two differences from PheWeb, both about coordinates. Its starts are 0-based
 * and ours are 1-based, so the start is held at 1 rather than 0. And its window
 * is half-open while ours counts both ends (`spanOf`), so the 500 kb PheWeb
 * asks for is 500,001 here and the region parser would refuse it; the end gives
 * up that one base. A gene longer than the region limit cannot be shown whole:
 * the window is the limit's width, centred on the gene, and `truncated` says so.
 */
export function padGene(gene: Readonly<{ chrom: string; start: number; end: number }>, build: GenomeBuild): {
  window: RegionWindow;
  truncated: boolean;
} {
  const { chrom, start, end } = gene;
  if (spanOf({ start, end }) > MAX_REGION_SPAN) {
    const middle = Math.round((start + end) / 2);
    const from = Math.max(1, middle - Math.floor(MAX_REGION_SPAN / 2));
    return { window: clampToChromosome({ chrom, start: from, end: from + MAX_REGION_SPAN - 1 }, build), truncated: true };
  }
  const totalPadding = Math.min(Math.max(MAX_REGION_SPAN - (end - start), 0), 2 * GENE_PAD_BP);
  const left = Math.min(Math.floor(totalPadding / 2), start);
  const right = Math.min(GENE_PAD_BP, totalPadding - left);
  const paddedStart = Math.max(1, start - left);
  const paddedEnd = Math.min(end + right, paddedStart + MAX_REGION_SPAN - 1);
  return { window: clampToChromosome({ chrom, start: paddedStart, end: paddedEnd }, build), truncated: false };
}

/** How far inside a window a variant is kept when the window is moved to reach it: 5% of the widest window. */
export const CONTAIN_MARGIN_BP = 25_000;

/**
 * The window moved, at its own width, just far enough that `pos` is inside it with
 * `margin` to spare (never more than a quarter of the window), and held on its
 * chromosome. A window that already has `pos` that far in is returned as it is.
 *
 * For a link that names a variant the window the gene opens on does not reach: a
 * gene longer than the limit opens on its middle, and a variant far from its
 * nearest gene cannot share a window with it.
 */
export function shiftToContain(window: RegionWindow, pos: number, build: GenomeBuild, margin = CONTAIN_MARGIN_BP): RegionWindow {
  const clearance = Math.min(margin, Math.floor(spanOf(window) / 4));
  let shift = 0;
  if (pos - clearance < window.start) shift = pos - clearance - window.start;
  else if (pos + clearance > window.end) shift = pos + clearance - window.end;
  if (shift === 0) return window;
  return clampToChromosome({ chrom: window.chrom, start: window.start + shift, end: window.end + shift }, build);
}

/**
 * Why a gene's window is not the gene with its flanks, for the note above the plot.
 * `gene`: the gene alone is longer than the limit. `variant`: the gene fits, but not
 * together with the variant the link came from. `moved`: the window was moved off the
 * middle of what it had to cover so that the variant stays in view.
 */
export type WindowCut = Readonly<{ reason: "gene" | "variant"; moved: boolean }>;

export function windowCutNote(geneName: string, cut: WindowCut): string {
  if (cut.reason === "variant") {
    return `The variant you came from is too far from ${geneName} for both to fit in the 500 kb the plot can draw, so it shows 500 kb that include the variant, and whatever of the gene falls inside them.`;
  }
  return cut.moved
    ? `${geneName} is longer than the 500 kb the plot can draw, so it shows 500 kb of the gene, moved to keep the variant you came from in view.`
    : `${geneName} is longer than the 500 kb the plot can draw, so it shows the middle 500 kb of the gene.`;
}

/**
 * The window widened outward to a grid of `grid` bp, never below base 1 nor past the chromosome's
 * end. What a cache key or an upstream request is made from, so that windows a few kilobases apart
 * are one request, not as many as there are pixels to drag.
 */
export function snapOut(window: RegionWindow, grid: number, build: GenomeBuild): RegionWindow {
  const length = chromosomeLengths(build)[window.chrom];
  const start = Math.max(1, Math.floor(window.start / grid) * grid);
  let end = Math.ceil(window.end / grid) * grid;
  if (Number.isFinite(length)) end = Math.min(end, length);
  return { chrom: window.chrom, start, end: Math.max(end, start) };
}

/** A window that starts after its chromosome ends is a place that does not exist, not an empty plot of one. */
export function startsPastChromosome(window: Pick<RegionWindow, "chrom" | "start">, build: GenomeBuild): boolean {
  return window.start > (chromosomeLengths(build)[window.chrom] ?? Number.POSITIVE_INFINITY);
}

/** ±200 kb around a variant: where a click on the Manhattan plot lands. */
export function flankWindow(chrom: string, pos: number, build: GenomeBuild, flank = VARIANT_FLANK_BP): RegionWindow {
  return clampToChromosome({ chrom, start: Math.max(1, pos - flank), end: pos + flank }, build);
}

/**
 * A window that stays on its chromosome, keeping its width where it can.
 *
 * The end is held to the reference length when one is known; a chromosome this
 * app has no length for is left unbounded rather than refused, because the
 * source answers an overshoot with an ordinary empty plot.
 */
export function clampToChromosome(window: RegionWindow, build: GenomeBuild): RegionWindow {
  const length = chromosomeLengths(build)[window.chrom];
  let { start, end } = window;
  if (Number.isFinite(length) && end > length) {
    const shift = end - length;
    end = length;
    start = Math.max(1, start - shift);
  }
  if (start < 1) {
    end += 1 - start;
    start = 1;
    if (Number.isFinite(length)) end = Math.min(end, length);
  }
  return { chrom: window.chrom, start: Math.round(start), end: Math.round(end) };
}

/** The window shifted by a fraction of its own width (negative is left), clamped to the chromosome. */
export function panWindow(window: RegionWindow, fraction: number, build: GenomeBuild): RegionWindow {
  const span = spanOf(window);
  const delta = Math.round(span * fraction);
  return clampToChromosome({ chrom: window.chrom, start: window.start + delta, end: window.end + delta }, build);
}

/**
 * The window rescaled about `anchor` (a base-pair position, the centre by
 * default). `factor` 0.5 halves the span (zoom in), 2 doubles it (zoom out).
 * The span stays within [MIN_REGION_SPAN, MAX_REGION_SPAN]; the anchor keeps its
 * relative place in the window, so zooming with the pointer holds what is under it.
 */
export function zoomWindow(window: RegionWindow, factor: number, build: GenomeBuild, anchor?: number): RegionWindow {
  const span = spanOf(window);
  const target = Math.round(Math.min(MAX_REGION_SPAN, Math.max(MIN_REGION_SPAN, span * factor)));
  if (target === span) return window;
  const at = Math.min(window.end, Math.max(window.start, anchor ?? (window.start + window.end) / 2));
  const relative = span <= 1 ? 0.5 : (at - window.start) / (span - 1);
  const start = Math.round(at - relative * (target - 1));
  return clampToChromosome({ chrom: window.chrom, start, end: start + target - 1 }, build);
}

/** The same window, held inside [MIN_REGION_SPAN, MAX_REGION_SPAN] wide and bounded to the chromosome: what an arbitrary edit is brought back to. */
export function limitSpan(window: RegionWindow, build: GenomeBuild): RegionWindow {
  const length = chromosomeLengths(build)[window.chrom];
  const clamped = Number.isFinite(length) && window.end > length
    ? { chrom: window.chrom, start: Math.min(window.start, length), end: length }
    : window;
  const span = spanOf(clamped);
  if (span <= MAX_REGION_SPAN && span >= MIN_REGION_SPAN) {
    return clamped.start < 1 ? clampToChromosome(clamped, build) : clamped;
  }
  return zoomWindow(clamped, (span > MAX_REGION_SPAN ? MAX_REGION_SPAN : MIN_REGION_SPAN) / span, build);
}

/** `chr11:5.03-5.43 Mb`, with enough digits for the window's width. */
export function formatWindowMb(window: RegionWindow): string {
  const span = spanOf(window);
  const digits = span >= 200_000 ? 2 : span >= 20_000 ? 3 : 4;
  const mb = (bp: number) => (bp / 1e6).toFixed(digits);
  return `chr${window.chrom}:${mb(window.start)}-${mb(window.end)} Mb`;
}

export const sameWindow = (a: RegionWindow, b: RegionWindow): boolean =>
  a.chrom === b.chrom && a.start === b.start && a.end === b.end;

/** `a` lies inside `b`. */
export const windowWithin = (a: RegionWindow, b: RegionWindow): boolean =>
  a.chrom === b.chrom && a.start >= b.start && a.end <= b.end;

/**
 * What the context layers (genes, recombination, catalog) are fetched for: the
 * view with one view's width of margin either side, on a 10 kb grid. Genes and
 * the recombination curve are cheap and the same for every phenotype, so
 * fetching past the edge lets a pan, or a zoom-out, land inside what is already
 * loaded; the grid keeps neighbouring views on the same cached response.
 */
export function contextWindowFor(view: RegionWindow, build: GenomeBuild): RegionWindow {
  const span = spanOf(view);
  const grid = 10_000;
  const start = Math.max(1, Math.floor((view.start - span) / grid) * grid);
  const end = Math.ceil((view.end + span) / grid) * grid;
  return clampToChromosome({ chrom: view.chrom, start, end }, build);
}

export function regionString(window: RegionWindow): string {
  return `${window.chrom}:${window.start}-${window.end}`;
}

const REGION_TEXT = /^(?:chr)?([0-9]{1,2}|X|Y|M|MT)[:\-]([0-9]+)[\-]([0-9]+)$/i;

/**
 * A region from its text, whatever its width: `11:5026943-5426943`, with commas,
 * a `chr` prefix, or the old `11-5026943-5426943`. Null when it is not one:
 * a chromosome PheWeb has no plot for (past 22, X, Y and MT), a start below 1, or an
 * end before the start.
 *
 * It does not apply the region limit. The association routes refuse a window over
 * 500 kb; the page would rather open a wider URL at the limit than 404 an old link,
 * and the context route has a limit of its own, so the limit is each caller's.
 */
export function parseRegionLoose(raw: string): RegionWindow | null {
  const cleaned = raw.trim().replaceAll(",", "");
  const match = cleaned.length > 0 && cleaned.length <= 64 ? REGION_TEXT.exec(cleaned) : null;
  if (!match) return null;
  const rawChrom = match[1].toUpperCase();
  if (/^[0-9]+$/.test(rawChrom) && (Number(rawChrom) < 1 || Number(rawChrom) > 22)) return null;
  const chrom = normalizeChrom(rawChrom);
  const start = Number(match[2]);
  const end = Number(match[3]);
  if (!(CHROM_ORDER as readonly string[]).includes(chrom) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return null;
  return { chrom, start, end };
}
