import type { FamilyView } from "@/features/variant-page/family";
import type { Ancestry } from "@/lib/ancestry";

/** The plot's viewBox is `0 0 FOREST_WIDTH FOREST_HEIGHT`; it scales to the rail's width. */
export const FOREST_WIDTH = 300;
export const FOREST_HEIGHT = 26;
const FOREST_PAD = 10;
const Z95 = 1.96;
const MIN_EXTENT = 0.1;

/** Smallest 1 / 1.5 / 2 / 2.5 / 5 × 10^k outer tick step that brackets `bound` (at least `MIN_EXTENT`). */
export function forestTickStep(bound: number): number {
  if (!Number.isFinite(bound) || bound <= MIN_EXTENT) return MIN_EXTENT;
  const exponent = Math.floor(Math.log10(bound));
  const candidates = [
    Number(`1e${exponent}`),
    Number(`1.5e${exponent}`),
    Number(`2e${exponent}`),
    Number(`2.5e${exponent}`),
    Number(`5e${exponent}`),
    Number(`1e${exponent + 1}`),
  ];
  for (const candidate of candidates) {
    if (Number.isFinite(candidate) && candidate >= bound) return Math.max(MIN_EXTENT, candidate);
  }
  return Math.max(MIN_EXTENT, bound);
}

/** One ancestry's result for the inspected phenotype. `null` is "not supplied", never zero. */
export type ForestRow = Readonly<{
  ancestry: Ancestry;
  /** A p-value was supplied. A row can be supplied with no estimate. */
  supplied: boolean;
  p: number | null;
  atFloor: boolean;
  significant: boolean;
  beta: number | null;
  se: number | null;
  af: number | null;
  numSamples: number | null;
  numCases: number | null;
  numControls: number | null;
}>;

const orNull = (value: number): number | null => (Number.isNaN(value) ? null : value);

/**
 * The inspected phenotype in every ancestry that supplied ANY result for this
 * variant, in the view's ancestry order. An ancestry that supplied none has no column in
 * the table either, so it is not drawn as a row of nothing here.
 */
export function forestRows(view: FamilyView, t: number): ForestRow[] {
  return view.ancestries.flatMap(({ id: ancestry }, slot) => {
    const j = view.panelOf[slot];
    if (j < 0) return [];
    const columns = view.cols[j];
    const p = orNull(columns.p[t]);
    const supplied = p !== null;
    return [{
      ancestry,
      supplied,
      p,
      atFloor: supplied && columns.atFloor[t] === 1,
      significant: supplied && columns.sig[t] === 1,
      beta: supplied ? orNull(columns.beta[t]) : null,
      se: supplied ? orNull(columns.se[t]) : null,
      af: supplied ? orNull(columns.af[t]) : null,
      numSamples: supplied ? orNull(columns.numSamples[t]) : null,
      numCases: supplied ? orNull(columns.numCases[t]) : null,
      numControls: supplied ? orNull(columns.numControls[t]) : null,
    }];
  });
}

/** The 95% interval of a row, or null when there is no estimate, no positive standard error, or endpoints overflow. */
export function interval(row: Pick<ForestRow, "beta" | "se">): readonly [number, number] | null {
  if (row.beta === null || !Number.isFinite(row.beta) || row.se === null || !Number.isFinite(row.se) || !(row.se > 0)) return null;
  const half = Z95 * row.se;
  const low = row.beta - half;
  const high = row.beta + half;
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  return [low, high];
}

/**
 * Scale for the forest plot: chooses a clean outer tick step that brackets the
 * widest |beta| + 1.96 SE across the ancestries, then pads the extent 10%
 * beyond that tick so every point and interval sits strictly inside `−step .. +step`.
 * A beta with no positive SE is still plotted, as a point without an interval.
 */
export function forestScale(rows: readonly Pick<ForestRow, "beta" | "se">[]) {
  let maxBound = MIN_EXTENT;
  for (const row of rows) {
    if (row.beta === null || !Number.isFinite(row.beta)) continue;
    const ci = interval(row);
    const bound = ci !== null ? Math.max(Math.abs(ci[0]), Math.abs(ci[1])) : Math.abs(row.beta);
    if (Number.isFinite(bound)) maxBound = Math.max(maxBound, bound);
  }
  const step = forestTickStep(maxBound);
  const padded = step * 1.1;
  const extent = Number.isFinite(padded) && padded > 0 ? padded : step;
  const x = (value: number) => {
    if (!Number.isFinite(value)) return FOREST_WIDTH / 2;
    const normalized = (value / extent) * 0.5 + 0.5;
    const clamped = Math.max(0, Math.min(1, normalized));
    return FOREST_PAD + clamped * (FOREST_WIDTH - 2 * FOREST_PAD);
  };
  return { extent, x, step };
}
