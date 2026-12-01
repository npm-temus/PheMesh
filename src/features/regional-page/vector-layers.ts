import { ROW_P, ROW_POS, type RecombSeries, type RegionRow } from "@/features/regional-page/contracts";
import { logP, recombY } from "@/features/regional-page/geometry";
import { BUCKET_COLORS, BUCKET_REFERENCE } from "@/features/regional-page/scatter";

/**
 * The scatter and the recombination curve as SVG, for the vector download.
 *
 * On screen they are a canvas under the plot's SVG, because a window can hold
 * thousands of dots and a drag repaints them every frame. A vector file needs them
 * as shapes, and the shared exporter reads only the plot's SVG, so this writes the
 * same two layers as markup at export time, from the same positions and buckets the
 * canvas painter uses, and `regional-vector-export.ts` slips them under the rest of
 * the drawing. Nothing here runs for a reader who does not download an SVG.
 *
 * The exporter strips every `clip-path`, so nothing is left to clipping: a dot
 * whose centre is outside the panel is not written, and the curve is cut at the
 * panel's edges, with a point interpolated where it crosses one.
 */

/** Past this many dots a vector file is a burden to open, and the PNG is the right export. */
export const VECTOR_POINT_LIMIT = 50_000;

/**
 * Shared recombination curve palette for both the live canvas/SVG axis and vector exports.
 * Deep teal is visually distinct from the LocusZoom cobalt-blue (`#357ebd`) and cyan
 * (`#46b8da`) LD bins while meeting WCAG AA contrast (5.47:1) on white for axis labels.
 */
export const RECOMB_HEX = "#0f766e";
export const RECOMB_FILL_OPACITY = 0.075;
export const RECOMB_STROKE_OPACITY = 0.88;
export const RECOMB_HALO_OPACITY = 0.88;
export const RECOMB_STROKE_WIDTH = 1.8;
export const RECOMB_HALO_WIDTH = 3.6;

export type VectorLayerInput = Readonly<{
  rows: readonly RegionRow[];
  buckets: Uint8Array;
  x: (bp: number) => number;
  y: (q: number) => number;
  box: Readonly<{ left: number; right: number; top: number; bottom: number; dataTop: number }>;
  /** Vertical extent for the recombination curve; defaults to `box` (narrowed to the lower linear segment when the left y-axis breaks). */
  recombBox?: Readonly<{ left: number; right: number; dataTop: number; bottom: number }>;
  radius: number;
  recomb: RecombSeries | null;
}>;

const n = (value: number): string => String(Math.round(value * 100) / 100);

/** The curve cut to [left, right] in x: one polyline, since it is a function of position. */
export function clipCurveToX(points: ReadonlyArray<readonly [number, number]>, left: number, right: number): Array<[number, number]> {
  const kept: Array<[number, number]> = [];
  for (let i = 0; i < points.length; i += 1) {
    const [px, py] = points[i];
    if (px >= left && px <= right) {
      if (kept.length === 0 && i > 0 && points[i - 1][0] < left) kept.push(crossing(points[i - 1], points[i], left));
      kept.push([px, py]);
    } else if (kept.length > 0 && px > right) {
      kept.push(crossing(points[i - 1], points[i], right));
      break;
    } else if (kept.length === 0 && px > right && i > 0 && points[i - 1][0] < left) {
      // One segment spans the whole panel.
      kept.push(crossing(points[i - 1], points[i], left), crossing(points[i - 1], points[i], right));
      break;
    }
  }
  return kept;
}

function crossing(a: readonly [number, number], b: readonly [number, number], at: number): [number, number] {
  const t = (at - a[0]) / (b[0] - a[0]);
  return [at, a[1] + (b[1] - a[1]) * t];
}

/**
 * The recombination curve in panel pixels, cut to the panel's left and right edges with a point
 * interpolated where it crosses one: ONE polyline, drawn by the canvas on screen and written by the
 * vector file alike. The canvas used to keep only the points within 40 px of the panel and drop the
 * segments between them and the ones beyond, which at a zoom narrower than the gaps between the
 * portal's points (a 1-2 kb view) left only 57-59% of the curve drawn while the file had all of it.
 */
export function recombCurve(
  recomb: RecombSeries,
  x: (bp: number) => number,
  box: Readonly<{ left: number; right: number; dataTop: number; bottom: number }>,
): Array<[number, number]> {
  return clipCurveToX(recomb.pos.map((pos, i): [number, number] => [x(pos), recombY(box, recomb.rate[i])]), box.left, box.right);
}

/** `<g data-layer="regional-scatter">`: area fill under dots, LD buckets weakest-first, recombination halo + curve, and reference diamond last. */
export function regionalVectorLayers(input: VectorLayerInput): { markup: string; drawn: number } {
  const { rows, buckets, x, y, box, recombBox = box, radius, recomb } = input;
  const parts: string[] = [];
  const curve = recomb && recomb.pos.length > 0 ? recombCurve(recomb, x, recombBox) : [];
  const hasCurve = curve.length > 1;
  const curvePoints = hasCurve ? curve.map(([px, py]) => `${n(px)},${n(py)}`).join(" ") : "";
  if (hasCurve) {
    const firstX = n(curve[0][0]);
    const lastX = n(curve[curve.length - 1][0]);
    const bottomY = n(recombBox.bottom);
    parts.push(
      `<polygon data-layer="recombination-area" fill="${RECOMB_HEX}" fill-opacity="${RECOMB_FILL_OPACITY}" stroke="none" points="${firstX},${bottomY} ${curvePoints} ${lastX},${bottomY}"/>`,
    );
  }
  let drawn = 0;
  for (let bucket = 0; bucket < BUCKET_COLORS.length; bucket += 1) {
    const isReference = bucket === BUCKET_REFERENCE;
    if (isReference && hasCurve) {
      parts.push(
        `<polyline data-layer="recombination" data-recomb-halo="true" fill="none" stroke="#ffffff" stroke-opacity="${RECOMB_HALO_OPACITY}" stroke-width="${RECOMB_HALO_WIDTH}" stroke-linejoin="round" stroke-linecap="round" points="${curvePoints}"/>`,
        `<polyline data-layer="recombination" fill="none" stroke="${RECOMB_HEX}" stroke-opacity="${RECOMB_STROKE_OPACITY}" stroke-width="${RECOMB_STROKE_WIDTH}" stroke-linejoin="round" stroke-linecap="round" points="${curvePoints}"/>`,
      );
    }
    const marks: string[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      if (buckets[i] !== bucket) continue;
      const q = logP(rows[i][ROW_P]);
      if (q === null) continue;
      const px = x(rows[i][ROW_POS]);
      const py = y(q);
      if (px < box.left || px > box.right || py < box.top || py > box.bottom) continue;
      if (isReference) {
        const r = radius * 1.7;
        marks.push(`<path d="M${n(px)} ${n(py - r)}L${n(px + r)} ${n(py)}L${n(px)} ${n(py + r)}L${n(px - r)} ${n(py)}Z"/>`);
      } else {
        marks.push(`<circle cx="${n(px)}" cy="${n(py)}" r="${n(radius)}"/>`);
      }
      drawn += 1;
    }
    if (marks.length === 0) continue;
    parts.push(
      `<g data-bucket="${bucket}" fill="${BUCKET_COLORS[bucket]}" fill-opacity="${isReference ? 1 : 0.88}" stroke="${isReference ? "#ffffff" : "#0f172a"}" stroke-opacity="${isReference ? "0.92" : "0.32"}" stroke-width="${isReference ? "1" : "0.75"}">${marks.join("")}</g>`,
    );
  }
  return { markup: `<g data-layer="regional-scatter">${parts.join("")}</g>`, drawn };
}
