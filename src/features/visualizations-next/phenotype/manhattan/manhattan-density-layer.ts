import type {
  ManhattanBandModel,
  ManhattanSourceDto,
} from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { DENSITY_CELL_FIELDS, DENSITY_CODEC, readDensityPayload } from "@/features/visualizations-next/phenotype/manhattan/density-codec";
import {
  qOfY,
  yOfQ,
  type ManhattanScale,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";
import type { PlotProjection } from "@/features/visualizations-next/plot-viewport";

/**
 * The aggregated layer, as tiled rectangles rather than as dots.
 *
 * A density bin is not a point. It is `parameters.positionBinBp` of genome --
 * 3,000,000 bp in this release -- crossed with one `q_buckets` step, and it
 * carries a record count for that box. The old painter drew a fixed 2.2 px
 * circle at the box's centre, which had two consequences:
 *
 *  1. A VISIBLE LATTICE. The release bins to 939 distinct genomic positions and
 *     95 q steps genome-wide, so the "cloud" was a regular 939 x 95 grid of
 *     dots. On the null trait a null trait it reads unmistakably as ruled
 *     vertical columns -- an artefact of the binning, rendered as if it were
 *     structure in the data.
 *  2. SATURATION. Circles of radius 2.2 px at 0.44 alpha overlap roughly twelve
 *     deep at whole-genome zoom, so the entire lower band composited to solid
 *     colour and the count gradient the alpha was carrying was invisible.
 *
 * Tiles fix both. Adjacent bins abut instead of overlapping, so alpha reads as
 * density again; and because a tile shrinks with the zoom instead of staying
 * 2.2 px, zooming in resolves the aggregation rather than magnifying dots.
 *
 * Geometry is precomputed ONCE per artifact into typed arrays. Panning and
 * zooming are then a pure affine map over flat memory, with no per-frame
 * allocation and no re-derivation of q -- which matters because this runs on
 * every viewport change over ~59,000 cells.
 */
export type ManhattanDensityLayer = {
  count: number;
  /** Left edge, base model pixels. */
  x: Float32Array;
  /** TOP edge, base model pixels. */
  y: Float32Array;
  width: Float32Array;
  height: Float32Array;
  /** 0-255, as decoded. */
  alpha: Uint8Array;
  /** Index into `colors`. */
  band: Uint8Array;
  colors: readonly string[];
  /**
   * Draw order: cells sorted by (band, quantised alpha, EXACT alpha), so every
   * distinct (band, exact alpha) pair comes out as one contiguous run.
   *
   * The pair count -- not `colors.length × ALPHA_LEVELS` -- is what bounds the
   * canvas state changes, because `paintDensityLayer` breaks its batch on the
   * exact alpha byte rather than on the quantised level. Group by the level
   * alone and the runs shatter: the 2026-09-02 audit measured 45,690 state
   * changes over the shipped a null-trait artifact that way, against 2,329 once the
   * exact byte is the tiebreak.
   */
  order: Uint32Array;
};

export type DensityAlphaRemapper = (bandIndex: number, rawAlpha: number) => number;

/**
 * Resolve the vertical extent of `cellY` inside `qBuckets` and write directly
 * into the layer's typed arrays without allocating an intermediate `{ low, high }`
 * object per cell (~59,000 cells per release).
 *
 * `q_buckets` are contiguous, widening steps (0.05 below 20, 0.1 to 40, 0.5 to
 * the floor), so a bin's height is not a constant and cannot be assumed.
 * A cell whose q falls outside every declared bucket keeps the centre and a
 * zero extent rather than being dropped: it is real aggregated data, and a
 * degenerate rectangle still paints as the hairline the old dot implied.
 */
function fillVerticalGeometry(
  yOut: Float32Array,
  heightOut: Float32Array,
  index: number,
  cellY: number,
  scale: ManhattanScale,
  buckets: ManhattanSourceDto["parameters"]["qBuckets"],
): void {
  const q = qOfY(scale, cellY);
  for (let b = 0; b < buckets.length; b += 1) {
    const bucket = buckets[b];
    const inside = q >= bucket.min && (q < bucket.max || (bucket.includeMax && q <= bucket.max));
    if (!inside) continue;
    if (!(bucket.width > 0)) break;
    /* The decoded y is the bucket CENTRE (the model plots `(qMin + qMax) / 2`)
       round-tripped through 1/32 px fixed point, so the step index is exact up
       to quantisation noise well under half a step. */
    const step = Math.floor((q - bucket.min) / bucket.width + 1e-9);
    const low = bucket.min + step * bucket.width;
    const high = Math.min(bucket.max, low + bucket.width);
    const top = yOfQ(scale, high);
    const bottom =
      scale.active && low === scale.breakQ && high > scale.breakQ
        ? scale.breakY - scale.gap
        : yOfQ(scale, low);
    yOut[index] = top;
    heightOut[index] = Math.max(0, bottom - top);
    return;
  }
  yOut[index] = cellY;
  heightOut[index] = 0;
}

/**
 * Stable O(N + K) counting sort over `(group << 8) | alpha`.
 *
 * Because quantised alpha is monotonically non-decreasing in the exact alpha
 * byte, sorting stably by `(band, exactAlpha)` produces the exact same draw
 * order as the earlier comparator `(band, quantisedAlpha, exactAlpha, index)`
 * while eliminating the O(N log N) JS comparator sort and boxed index array.
 */
function fillDensityOrder(
  groupByCell: Uint8Array,
  alpha: Uint8Array,
  order: Uint32Array,
  count: number,
  groupCount: number,
): void {
  if (count === 0) return;
  const bucketCount = Math.max(1, groupCount) << 8;
  const offsets = new Uint32Array(bucketCount);
  for (let index = 0; index < count; index += 1) {
    offsets[(groupByCell[index] << 8) | alpha[index]] += 1;
  }
  let running = 0;
  for (let key = 0; key < bucketCount; key += 1) {
    const frequency = offsets[key];
    offsets[key] = running;
    running += frequency;
  }
  for (let index = 0; index < count; index += 1) {
    const key = (groupByCell[index] << 8) | alpha[index];
    order[offsets[key]++] = index;
  }
}

function buildBinWidths(
  bands: readonly ManhattanBandModel[],
  positionBinBp: number,
): Float64Array {
  const binWidthByBand = new Float64Array(bands.length);
  for (let i = 0; i < bands.length; i += 1) {
    const band = bands[i];
    binWidthByBand[i] = band.length > 0 ? (positionBinBp / band.length) * (band.x1 - band.x0) : 0;
  }
  return binWidthByBand;
}

/**
 * Decode a packed `FORMAT_VERSION = 1` density payload directly into flat typed
 * arrays and sort draw order in O(N + K), avoiding ~59k ephemeral cell objects
 * and optional second-pass alpha copies.
 *
 * Groups draw order by distinct band colour + remapped alpha so painting across
 * 22+ alternating chromosomes switches `fillStyle` at most once per unique tone
 * (typically 2) and minimises `globalAlpha` transitions.
 */
export function buildDensityLayerFromPacked(
  packed: string,
  bands: readonly ManhattanBandModel[],
  scale: ManhattanScale,
  parameters: ManhattanSourceDto["parameters"],
  remapAlpha?: DensityAlphaRemapper,
): ManhattanDensityLayer {
  const colors = bands.map((band) => band.color);
  const payload = readDensityPayload(packed);
  if (payload === null) {
    return {
      count: 0,
      x: new Float32Array(0),
      y: new Float32Array(0),
      width: new Float32Array(0),
      height: new Float32Array(0),
      alpha: new Uint8Array(0),
      band: new Uint8Array(0),
      colors,
      order: new Uint32Array(0),
    };
  }

  const { view, count, coordinateScale } = payload;

  const layer: ManhattanDensityLayer = {
    count,
    x: new Float32Array(count),
    y: new Float32Array(count),
    width: new Float32Array(count),
    height: new Float32Array(count),
    alpha: new Uint8Array(count),
    band: new Uint8Array(count),
    colors,
    order: new Uint32Array(count),
  };

  const bandCount = bands.length;
  /* Per band, not per cell: `positionBinBp` is a genomic span and the pixels it
     buys depend on the chromosome's own length and drawn width. */
  const binWidthByBand = buildBinWidths(bands, parameters.positionBinBp);
  const qBuckets = parameters.qBuckets;

  // Map each band index to a compact colour-group index (e.g. 0/1 for alternating
  // chromosome tones) so counting sort batches all chromosomes sharing a colour.
  const colorGroupByBand = new Uint8Array(bandCount);
  const colorToGroup = new Map<string, number>();
  for (let i = 0; i < bandCount; i += 1) {
    const color = colors[i];
    let group = colorToGroup.get(color);
    if (group === undefined) {
      group = colorToGroup.size;
      colorToGroup.set(color, group);
    }
    colorGroupByBand[i] = group;
  }
  const distinctColorCount = colorToGroup.size;
  const useColorGroups = distinctColorCount > 0 && distinctColorCount < bandCount;
  const sortGroup = useColorGroups ? new Uint8Array(count) : layer.band;

  let offset = DENSITY_CODEC.headerBytes;
  for (let index = 0; index < count; index += 1) {
    const chromIndex = view.getUint8(offset + DENSITY_CELL_FIELDS.chromIndex);
    if (chromIndex >= bandCount) {
      throw new TypeError(`Manhattan density payload references band ${chromIndex}, which was not supplied`);
    }
    const cellX = view.getUint16(offset + DENSITY_CELL_FIELDS.x, true) / coordinateScale;
    const cellY = view.getUint16(offset + DENSITY_CELL_FIELDS.y, true) / coordinateScale;
    const rawAlpha = view.getUint8(offset + DENSITY_CELL_FIELDS.alpha);
    const binWidth = binWidthByBand[chromIndex];
    fillVerticalGeometry(layer.y, layer.height, index, cellY, scale, qBuckets);
    layer.x[index] = cellX - binWidth * 0.5;
    layer.width[index] = binWidth;
    layer.alpha[index] = remapAlpha
      ? Math.max(0, Math.min(255, Math.round(remapAlpha(chromIndex, rawAlpha))))
      : rawAlpha;
    layer.band[index] = chromIndex;
    if (useColorGroups) sortGroup[index] = colorGroupByBand[chromIndex];
    offset += DENSITY_CODEC.bytesPerCell;
  }

  fillDensityOrder(sortGroup, layer.alpha, layer.order, count, useColorGroups ? distinctColorCount : bandCount);
  return layer;
}

type DensityContext = Pick<
  CanvasRenderingContext2D,
  | "setTransform" | "clearRect" | "fillRect" | "globalAlpha" | "fillStyle"
  | "save" | "restore" | "beginPath" | "rect" | "clip"
>;

export type DensityPaintOptions = {
  width: number;
  height: number;
  devicePixelRatio: number;
  projection: PlotProjection;
  /**
   * What is on screen, in BASE model pixels. Tiles outside it are skipped
   * entirely -- which is what makes a zoomed repaint cheap, since a locus view
   * excludes 99% of the layer.
   */
  cull: { x0: number; x1: number; y0: number; y1: number };
  /**
   * The plot rectangle, in SCREEN model pixels, applied as a real canvas clip.
   *
   * A SECOND rectangle in a DIFFERENT space, and collapsing the two is a bug
   * rather than a simplification: culling in screen space would need every
   * tile projected before it could be rejected, and clipping in base space
   * would put the clip in the wrong place at any zoom above 1x -- where the
   * leftmost visible tile extends past `frame.left` and would otherwise paint
   * across the −log10(p) labels.
   */
  clip: { left: number; right: number; top: number; bottom: number };
  /** Extra alpha multiplier, for dimming the layer while a peak is highlighted. */
  intensity?: number;
};

/**
 * Paint the layer. Returns the number of tiles actually drawn, which is a
 * meaningful number rather than a formality: at a 40x zoom it falls by three
 * orders of magnitude, and that is the whole reason zooming stays responsive.
 *
 * The transform stays UNIFORM -- `dpr` on both axes -- and the viewport is
 * applied to the coordinates instead. Folding the zoom into `setTransform`
 * would be shorter, but a non-uniform scale distorts every drawn primitive with
 * it: at a 10x x-zoom each tile would stretch 10x wide independently of the
 * genomic span it represents, and any circular mark drawn in the same space
 * would become an ellipse.
 */
export function paintDensityLayer(
  context: DensityContext,
  layer: ManhattanDensityLayer,
  options: DensityPaintOptions,
): number {
  const dpr = Number.isFinite(options.devicePixelRatio) && options.devicePixelRatio > 0
    ? options.devicePixelRatio
    : 1;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, options.width, options.height);

  const { projection, clip, cull } = options;
  const intensity = Number.isFinite(options.intensity) ? Math.max(0, Math.min(1, options.intensity!)) : 1;
  if (intensity === 0) return 0;

  context.save();
  context.beginPath();
  context.rect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
  context.clip();

  /* One device pixel, expressed in the model units the loop works in. Tiles
     thinner than this are widened to it: below one pixel the rasteriser drops
     the tile's alpha in proportion to its coverage, and at whole-genome zoom a
     3 Mbp bin on chromosome 1 is 0.58 px wide -- so the aggregated layer would
     fade out exactly where it carries the most records. */
  const minimum = 1 / dpr;

  let painted = 0;
  let currentAlpha = -1;
  let currentColor: string | undefined;
  for (let cursor = 0; cursor < layer.count; cursor += 1) {
    const index = layer.order[cursor];
    const baseX = layer.x[index];
    const baseY = layer.y[index];
    const baseWidth = layer.width[index];
    const baseHeight = layer.height[index];
    if (
      baseX + baseWidth < cull.x0 || baseX > cull.x1 ||
      baseY + baseHeight < cull.y0 || baseY > cull.y1
    ) continue;

    const alpha = layer.alpha[index];
    const color = layer.colors[layer.band[index]] ?? layer.colors[0];
    if (alpha !== currentAlpha) {
      currentAlpha = alpha;
      context.globalAlpha = (alpha / 255) * intensity;
    }
    if (color !== undefined && color !== currentColor) {
      currentColor = color;
      context.fillStyle = color;
    }

    const screenX = projection.x(baseX);
    const screenY = projection.y(baseY);
    const screenWidth = Math.max(minimum, baseWidth * projection.scaleX);
    const screenHeight = Math.max(minimum, baseHeight * projection.scaleY);
    context.fillRect(screenX, screenY, screenWidth, screenHeight);
    painted += 1;
  }
  context.globalAlpha = 1;
  context.restore();
  return painted;
}
