import type { ManhattanScale } from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";

/* The app-wide significance constants (`@/lib/constants`), under the names this plot's modules use. */
export {
  GENOME_WIDE_SIG as GENOME_WIDE_P_VALUE,
  PEAK_PVAL_THRESHOLD as PEAK_CANDIDATE_P_VALUE,
  P_VALUE_FLOOR_Q,
  CHROM_ORDER as MANHATTAN_CHROMOSOME_ORDER,
} from "@/lib/constants";

export type { ManhattanScale } from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";

export type { ManhattanSourcePoint, ManhattanSourceDto } from "@/lib/plots/source-contracts";
import type { PublicBin } from "@/lib/pheweb/public-model";
import type { ManhattanSourcePoint, ManhattanSourceDto } from "@/lib/plots/source-contracts";

export type ManhattanFrame = {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export type ManhattanBandModel = {
  chrom: string;
  length: number;
  x0: number;
  x1: number;
  labelX: number;
  color: string;
};

/**
 * Base pair → model x inside one chromosome band: the band's left edge plus the position's share of
 * the band's length, with the position clamped to [0, band.length]. The one definition: the model's
 * points, the packed density cells, the phenotype plot's summary bins and the Miami plot all use it.
 */
export function positionX(band: Pick<ManhattanBandModel, "x0" | "x1" | "length">, pos: number): number {
  return band.x0 + (Math.max(0, Math.min(band.length, pos)) / band.length) * (band.x1 - band.x0);
}

export type ManhattanPointModel = ManhattanSourcePoint & {
  x: number;
  y: number;
  color: string;
  atPValueFloor: boolean;
  isGenomeWideSignificant: boolean;
  isPeakCandidate: boolean;
};

export type ManhattanDensityCellModel = {
  chrom: string;
  x: number;
  y: number;
  count: number;
  opacity: number;
  color: string;
};

/**
 * What the canvas actually needs to paint one density cell.
 *
 * Deliberately NOT a `Partial<ManhattanDensityCellModel>`: `count` is absent
 * rather than optional, because the wire form does not carry it and a defaulted
 * zero would be a fabricated statistic sitting beside real geometry. `chrom` is
 * absent for the same reason -- it is recoverable from the band, but nothing in
 * the paint path reads it, so re-materialising 58,772 strings to satisfy a type
 * would give back the allocation cost the codec exists to remove.
 *
 * `chromIndex` IS present, and is not a violation of that rule: it is the byte
 * the decoder already reads to resolve `color`, so carrying it forward costs
 * one integer field and no allocation. The painter needs it because a bin is a
 * RECTANGLE -- `parameters.positionBinBp` wide -- and converting that span to
 * pixels requires the band's own length and width. Painting the bins as circles
 * at their centres instead is what produced the visible 939-column lattice
 * across the aggregated layer.
 */
export type ManhattanDensityPaintCell = {
  x: number;
  y: number;
  opacity: number;
  color: string;
  chromIndex: number;
};

export type ManhattanModel = {
  summaryBins?: readonly PublicBin[];
  recordUnit: ManhattanSourceDto["recordUnit"];
  trait: string;
  ancestry: string;
  parameters: ManhattanSourceDto["parameters"];
  frame: ManhattanFrame;
  /**
   * The q <-> pixel mapping, as seven numbers instead of a closure.
   *
   * Every other geometry on this model is a pixel the client cannot read back:
   * `points[].y`, `yTicks[].y`, and the 16 bits per cell in `densityPacked` are
   * all outputs of a piecewise scale that used to exist only as a captured
   * function on the server. Carrying the scale itself is what lets the browser
   * re-tick a zoomed axis, report a p-value under the cursor, and size an
   * aggregated bin's q extent -- none of which are derivable from a bare y.
   *
   * See `manhattan-scale.ts`. The model projects through the same descriptor,
   * so server and client geometry cannot drift apart.
   */
  scale: ManhattanScale;
  bands: readonly ManhattanBandModel[];
  points: readonly ManhattanPointModel[];
  /**
   * Always empty: `buildManhattanModel` ships the density layer only as `densityPacked`, because ~58,772
   * cell objects in the RSC flight payload are what made these pages 9-17 MB of parsed markup. Kept as
   * `[]` so the model's shape, and the payload it serialises to, are unchanged.
   */
  densityCells: readonly ManhattanDensityCellModel[];
  /** The same layer in the 6-bytes-per-cell wire form. See `density-codec.ts`. */
  densityPacked: string;
  /**
   * How many cells `densityPacked` carries. Survives the emptying of
   * `densityCells`, which `createExportMetadata` reads as the `aggregate_bins`
   * row count. NOT `countReconciliation.density`, which is the summed record
   * total (~12M) rather than the bin count (~58.7K) -- substituting it would
   * recreate exactly the two-integers-under-one-name defect this pass fixed on
   * the per-ancestry page.
   */
  densityCellCount: number;
  selectedPoint: ManhattanPointModel | null;
  requestedFocus: string | null;
  requestedFocusFound: boolean;
  /** Labelled −log10(p) gridline stops. The plot previously drew the y-axis
   *  line and its rotated title but no tick and no number, so a peak's height
   *  could not be read off the chart at any viewport width. */
  yTicks: readonly { q: number; y: number; label: string }[];
  threshold: { pValue: number; q: number; y: number; boundary: "<=" };
  axisBreak: { active: boolean; y: number; lowerQ: number; upperQ: number; label: string };
  pValueFloor: { active: boolean; q: 323; label: string };
  countReconciliation: { density: number; points: number; total: number; tested: number };
};

export type ManhattanVariantEvidence = {
  associationId: string | null;
  associationRecordCount: number | null;
  sourceRank: number | null;
  sourceRecordNumber: number | null;
  variantId: string;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  pval: number;
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
  geneName: string | null;
  consequence: string | null;
};

export type ManhattanWorkspaceData = {
  model: ManhattanModel;
  selectedEvidence: ManhattanVariantEvidence | null;
  focusStatus:
    | { status: "not_requested" }
    | { status: "ready"; requestedVariantId: string; retainedInPlot: boolean }
    | { status: "unavailable"; code: "variant_not_found"; requestedVariantId: string };
};
