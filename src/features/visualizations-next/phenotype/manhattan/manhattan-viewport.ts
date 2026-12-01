import type { ManhattanBandModel } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { niceStep } from "@/features/visualizations-next/plot-ticks";
import type { PlotProjection, PlotViewport } from "@/features/visualizations-next/plot-viewport";

const MEGABASE = 1_000_000;
const KILOBASE = 1_000;

function formatPositionTick(bp: number, step: number, endBp: number): string {
  if (step >= MEGABASE) return `${(bp / MEGABASE).toFixed(0)} Mb`;
  if (step >= 100_000) return `${(bp / MEGABASE).toFixed(1)} Mb`;
  if (step >= 10_000) return `${(bp / MEGABASE).toFixed(2)} Mb`;
  if (endBp < MEGABASE) {
    if (step >= KILOBASE) return `${(bp / KILOBASE).toFixed(0)} kb`;
    if (step >= 100) return `${(bp / KILOBASE).toFixed(1)} kb`;
    if (step >= 1) return `${Math.round(bp)} bp`;
    const bpDecimals = Math.min(6, Math.max(1, Math.ceil(-Math.log10(step) - 1e-12)));
    return `${bp.toFixed(bpDecimals)} bp`;
  }
  const mbDecimals = step >= 1_000
    ? 3
    : step >= 100
      ? 4
      : step >= 10
        ? 5
        : step >= 1
          ? 6
          : Math.min(9, Math.max(6, Math.ceil(-Math.log10(step / MEGABASE) - 1e-12)));
  return `${(bp / MEGABASE).toFixed(mbDecimals)} Mb`;
}

export type ManhattanXTick = { x: number; label: string };

/**
 * X labels that change meaning with the zoom level.
 *
 * At the whole genome the only readable label is the chromosome number, which
 * is what the plot has always drawn. Zoomed into a single chromosome that label
 * is a constant, and the axis becomes unreadable in the way the y-axis was
 * before it grew ticks: a reader can see a peak but cannot say where it is.
 * Below one chromosome of span the ticks become megabase positions.
 */
/** A window is "on one chromosome" when that chromosome fills this much of it. */
const DOMINANT_BAND_COVERAGE = 0.75;

/**
 * The band that fills the window, if one does.
 *
 * COVERAGE, not "exactly one band is touched". Zooming to a chromosome pads the
 * window by 4% so its first and last bins are not flush against the axis, and
 * that padding is wider than the 10 px inter-band gap -- so a count-the-bands
 * rule reported "not one chromosome" for the one view that most needs to be
 * named as one. Coverage also gets the ambiguous case right on its own: a brush
 * dropped across a boundary is genuinely two chromosomes.
 */
function dominantBand(
  viewport: PlotViewport,
  bands: readonly ManhattanBandModel[],
): ManhattanBandModel | null {
  const width = viewport.x1 - viewport.x0;
  if (!(width > 0)) return null;
  let best: ManhattanBandModel | null = null;
  let bestOverlap = 0;
  for (const band of bands) {
    const overlap = Math.min(band.x1, viewport.x1) - Math.max(band.x0, viewport.x0);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = band;
    }
  }
  return bestOverlap / width >= DOMINANT_BAND_COVERAGE ? best : null;
}

export function xTicksForViewport(
  viewport: PlotViewport,
  bands: readonly ManhattanBandModel[],
  projection: PlotProjection,
): { mode: "chromosome" | "position"; ticks: ManhattanXTick[]; chrom: string | null } {
  const spanned = bands.filter((band) => band.x1 >= viewport.x0 && band.x0 <= viewport.x1);
  const band = dominantBand(viewport, bands);
  if (!band) {
    return {
      mode: "chromosome",
      chrom: null,
      ticks: spanned.map((candidate) => ({
        x: projection.x(Math.min(Math.max(candidate.labelX, viewport.x0), viewport.x1)),
        label: candidate.chrom,
      })),
    };
  }
  const perPixel = band.length / (band.x1 - band.x0);
  const startBp = Math.max(0, (viewport.x0 - band.x0) * perPixel);
  const endBp = Math.min(band.length, (viewport.x1 - band.x0) * perPixel);
  const span = endBp - startBp;
  if (!(span > 0)) return { mode: "chromosome", chrom: band.chrom, ticks: [] };

  const step = niceStep(span, 6);

  const ticks: ManhattanXTick[] = [];
  for (let bp = Math.ceil(startBp / step) * step; bp <= endBp + step * 1e-6; bp += step) {
    ticks.push({
      x: projection.x(band.x0 + bp / perPixel),
      label: formatPositionTick(bp, step, endBp),
    });
  }
  return { mode: "position", chrom: band.chrom, ticks };
}
