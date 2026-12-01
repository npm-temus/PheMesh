import {
  positionX,
  type ManhattanBandModel,
  type ManhattanDensityCellModel,
  type ManhattanDensityPaintCell,
} from "@/features/visualizations-next/phenotype/manhattan/contracts";

/**
 * A compact wire form for the Manhattan density layer.
 *
 * BEFORE this codec and `withoutDensityCells`, `/pheno/TRAIT_NULL` decoded to
 * 9.11 MB of markup, of which one `self.__next_f.push` carrying this
 * workspace's props was 8.0 MB. Re-measured after both landed, the same page
 * serves a 1.49 MB RSC payload. Do not quote the 9.11 MB as current. The
 * cause is 58,764 density cells serialised as objects at roughly 143 bytes each
 * -- `{chrom, x, y, count, opacity, color}` -- because the workspace is a client
 * component and React must reproduce every prop in the flight payload. Only
 * ~1 MB of that crosses the network (gzip handles repetitive JSON well); the
 * cost that produces the stall is decompressing it and materialising 58,764
 * objects on the main thread.
 *
 * Three of those six fields never needed to travel:
 *   `color` is exactly `bands[chromIndex].color`;
 *   `chrom` is exactly `bands[chromIndex].chrom`;
 *   `count` is consumed entirely server-side -- it is the sole input to
 *     `opacity` (`packDensityBinsDirect` below for the Manhattan, `buildMiami`
 *     in comparison/model.ts for the Miami), which is packed into one byte.
 * So the irreducible per-cell payload is (x, y, chromIndex, opacity) in 6 bytes.
 *
 * WHY UINT16 AT 1/32 px RATHER THAN A BARE INT16
 * `x` and `y` are floats: `xOf` interpolates a bin centre across a band and
 * `yOf` maps q through a piecewise scale, and nothing rounds. Quantising to
 * whole model pixels would move every cell by up to 0.5px against a mark of
 * radius 2.2px, which is a visible change and would invalidate the pixel
 * baselines this phase must leave untouched. The frame is a fixed 1200x520 with
 * x in [72, 1176] and y in [28, 458] -- all positive -- so an unsigned 16-bit
 * field at 1/32 px holds 1176 * 32 = 37,632, well inside 65,535, and bounds the
 * error at 1/64 px. The scale travels in the header so a larger frame changes a
 * constant rather than silently wrapping.
 *
 * Opacity is quantised to 8 bits. That is bounded, not lossless, and the bound is
 * worth stating exactly rather than hand-waving: the value error is at most
 * 1/510, and since compositing is `src*a + dst*(1-a)`, the per-composite pixel
 * error is at most 0.5/255 -- one LSB, and only on an exact rounding tie. Density
 * marks overlap (measured maximum depth 12 on a real artifact), so deviations can
 * compose. Pixel identity is a claim for the visual baselines to make, not for
 * this arithmetic. Measured across 236,092 real cells from four artifacts, zero
 * cells changed alpha byte, colour or band.
 */

/** Bumped whenever the layout changes; `readDensityPayload` refuses anything it cannot read. */
const FORMAT_VERSION = 1;
const HEADER_BYTES = 8;
const BYTES_PER_CELL = 6;

/**
 * Fixed-point denominator for x/y. A power of two so `value / SCALE` is exact in
 * binary floating point and the round-trip introduces no second error term.
 */
const COORDINATE_SCALE = 32;

/** Uint16 ceiling, so the guard below reads as the reason rather than a magic number. */
const MAX_ENCODED_COORDINATE = 0xffff;

/** `chromIndex` is one byte, so a release may not exceed this many drawn bands. */
const MAX_BANDS = 256;

/** Byte offset of each field inside one BYTES_PER_CELL cell: x and y (little-endian Uint16 at 1/COORDINATE_SCALE px), then the band index and the alpha byte. */
export const DENSITY_CELL_FIELDS = { x: 0, y: 2, chromIndex: 4, alpha: 5 } as const;

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  // Chunked well below the engine argument limit of `fromCharCode`: the buffer
  // grows with the release's bin count, so headroom here is not optional.
  const CHUNK = 0x2000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    const buffer = Buffer.from(value, "base64");
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export type DensityBinInput = Readonly<{
  chrom: string;
  start: number;
  end: number;
  qMin: number;
  qMax: number;
  count: number;
}>;

/**
 * Encode raw Manhattan density bins directly into the FORMAT_VERSION = 1 wire
 * buffer without allocating intermediate `ManhattanDensityCellModel` objects.
 * Byte-for-byte what `packDensityCells` gives for the same bins projected one
 * object per cell (x at the bin's centre position, y at its q-bucket centre,
 * opacity 0.18 + 0.62 · log1p(count) / log1p(max count)); the oracle is in
 * manhattan-geometry.test.ts.
 */
export function packDensityBinsDirect(
  bins: readonly DensityBinInput[],
  bands: readonly ManhattanBandModel[],
  yOf: (q: number) => number,
): string {
  if (bands.length > MAX_BANDS) {
    throw new RangeError(
      `Manhattan density codec supports at most ${MAX_BANDS} bands, received ${bands.length}`,
    );
  }
  const bandLookup = new Map<string, { index: number; band: ManhattanBandModel }>();
  for (let i = 0; i < bands.length; i += 1) {
    bandLookup.set(bands[i].chrom, { index: i, band: bands[i] });
  }
  let maxDensityCount = 1;
  for (let i = 0; i < bins.length; i += 1) {
    const count = bins[i].count;
    if (count > maxDensityCount) maxDensityCount = count;
  }
  const logMaxDensity = Math.log1p(maxDensityCount);

  const buffer = new ArrayBuffer(HEADER_BYTES + bins.length * BYTES_PER_CELL);
  const view = new DataView(buffer);
  view.setUint8(0, FORMAT_VERSION);
  view.setUint8(1, 0); // reserved, keeps the cell array 2-byte aligned
  view.setUint16(2, COORDINATE_SCALE, true);
  view.setUint32(4, bins.length, true);

  let offset = HEADER_BYTES;
  let lastChrom = "";
  let lastEntry: { index: number; band: ManhattanBandModel } | undefined;
  for (let i = 0; i < bins.length; i += 1) {
    const bin = bins[i];
    let entry = bin.chrom === lastChrom ? lastEntry : undefined;
    if (!entry) {
      entry = bandLookup.get(bin.chrom);
      if (!entry) {
        throw new TypeError(`Manhattan density has no band for chromosome ${bin.chrom}`);
      }
      lastChrom = bin.chrom;
      lastEntry = entry;
    }
    const { band, index: chromIndex } = entry;
    const rawX = positionX(band, (bin.start + bin.end) / 2);
    const rawY = yOf((bin.qMin + bin.qMax) / 2);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      throw new TypeError("Manhattan density geometry must be finite");
    }
    const x = Math.round(rawX * COORDINATE_SCALE);
    const y = Math.round(rawY * COORDINATE_SCALE);
    if (x < 0 || y < 0 || x > MAX_ENCODED_COORDINATE || y > MAX_ENCODED_COORDINATE) {
      throw new RangeError(
        `Manhattan density coordinate (${rawX}, ${rawY}) does not fit the 1/${COORDINATE_SCALE} px wire format`,
      );
    }
    const opacity = 0.18 + 0.62 * (Math.log1p(bin.count) / logMaxDensity);
    view.setUint16(offset + DENSITY_CELL_FIELDS.x, x, true);
    view.setUint16(offset + DENSITY_CELL_FIELDS.y, y, true);
    view.setUint8(offset + DENSITY_CELL_FIELDS.chromIndex, chromIndex);
    view.setUint8(offset + DENSITY_CELL_FIELDS.alpha, Math.max(0, Math.min(255, Math.round(opacity * 255))));
    offset += BYTES_PER_CELL;
  }

  return toBase64(new Uint8Array(buffer));
}

/**
 * Encode the density layer for transport. `bands` fixes the chromosome index
 * space, so the same array must be supplied to `unpackDensityCells`; it already
 * travels on the model because the axis labels need it.
 */
export function packDensityCells(
  cells: readonly ManhattanDensityCellModel[],
  bands: readonly ManhattanBandModel[],
): string {
  if (bands.length > MAX_BANDS) {
    throw new RangeError(
      `Manhattan density codec supports at most ${MAX_BANDS} bands, received ${bands.length}`,
    );
  }
  const indexByChrom = new Map(bands.map((band, index) => [band.chrom, index]));

  const buffer = new ArrayBuffer(HEADER_BYTES + cells.length * BYTES_PER_CELL);
  const view = new DataView(buffer);
  view.setUint8(0, FORMAT_VERSION);
  view.setUint8(1, 0); // reserved, keeps the cell array 2-byte aligned
  view.setUint16(2, COORDINATE_SCALE, true);
  view.setUint32(4, cells.length, true);

  let offset = HEADER_BYTES;
  for (const cell of cells) {
    const chromIndex = indexByChrom.get(cell.chrom);
    if (chromIndex === undefined) {
      throw new TypeError(`Manhattan density cell references chromosome ${cell.chrom}, which has no band`);
    }
    // Callers project the cells themselves (`buildMiami` in comparison/model.ts), so non-finite geometry is refused here rather than encoded.
    if (!Number.isFinite(cell.x) || !Number.isFinite(cell.y)) {
      throw new TypeError("Manhattan density geometry must be finite to encode");
    }
    const x = Math.round(cell.x * COORDINATE_SCALE);
    const y = Math.round(cell.y * COORDINATE_SCALE);
    if (x < 0 || y < 0 || x > MAX_ENCODED_COORDINATE || y > MAX_ENCODED_COORDINATE) {
      throw new RangeError(
        `Manhattan density coordinate (${cell.x}, ${cell.y}) does not fit the 1/${COORDINATE_SCALE} px wire format`,
      );
    }
    view.setUint16(offset + DENSITY_CELL_FIELDS.x, x, true);
    view.setUint16(offset + DENSITY_CELL_FIELDS.y, y, true);
    view.setUint8(offset + DENSITY_CELL_FIELDS.chromIndex, chromIndex);
    // Clamped rather than asserted: `opacity` is a derived ratio and a source
    // with a single bin yields exactly the formula's upper bound.
    view.setUint8(offset + DENSITY_CELL_FIELDS.alpha, Math.max(0, Math.min(255, Math.round(cell.opacity * 255))));
    offset += BYTES_PER_CELL;
  }

  return toBase64(new Uint8Array(buffer));
}

/** A payload `readDensityPayload` has validated: `count` cells start at HEADER_BYTES, BYTES_PER_CELL apart. */
export type DensityPayload = Readonly<{ view: DataView; count: number; coordinateScale: number }>;

/**
 * Decode and validate a packed layer's header: the ONE reader of the wire header, shared by
 * `unpackDensityCells` and the canvas's `buildDensityLayerFromPacked`. `null` for the empty string
 * (no layer); a TypeError for anything this format version cannot read.
 */
export function readDensityPayload(packed: string): DensityPayload | null {
  if (packed.length === 0) return null;
  const bytes = fromBase64(packed);
  if (bytes.length < HEADER_BYTES) {
    throw new TypeError("Manhattan density payload is shorter than its header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(0);
  if (version !== FORMAT_VERSION) {
    throw new TypeError(`Manhattan density payload is version ${version}, expected ${FORMAT_VERSION}`);
  }
  const coordinateScale = view.getUint16(2, true);
  if (coordinateScale <= 0) throw new TypeError("Manhattan density payload declares a non-positive coordinate scale");
  const count = view.getUint32(4, true);
  if (bytes.length !== HEADER_BYTES + count * BYTES_PER_CELL) {
    throw new TypeError(
      `Manhattan density payload declares ${count} cells but carries ${bytes.length - HEADER_BYTES} bytes`,
    );
  }
  return { view, count, coordinateScale };
}

/**
 * Decode for painting. Returns paint-only cells: `count` is deliberately absent
 * rather than defaulted, because a zero there would be a fabricated statistic
 * sitting in the same object as real geometry.
 */
export function unpackDensityCells(
  packed: string,
  /* Only `color` is read, so the parameter is typed to exactly that. The canvas
     relies on the widening: it memoises the decode on a joined colour string,
     because `model.bands` is a fresh array identity on every server render and
     would defeat the memo if it had to be passed through by reference. */
  bands: readonly { color: string }[],
): ManhattanDensityPaintCell[] {
  const payload = readDensityPayload(packed);
  if (payload === null) return [];
  const { view, count, coordinateScale } = payload;

  const cells: ManhattanDensityPaintCell[] = new Array(count);
  let offset = HEADER_BYTES;
  for (let index = 0; index < count; index += 1) {
    const chromIndex = view.getUint8(offset + DENSITY_CELL_FIELDS.chromIndex);
    const band = bands[chromIndex];
    if (!band) {
      throw new TypeError(`Manhattan density payload references band ${chromIndex}, which was not supplied`);
    }
    cells[index] = {
      x: view.getUint16(offset + DENSITY_CELL_FIELDS.x, true) / coordinateScale,
      y: view.getUint16(offset + DENSITY_CELL_FIELDS.y, true) / coordinateScale,
      opacity: view.getUint8(offset + DENSITY_CELL_FIELDS.alpha) / 255,
      color: band.color,
      /* Already read above to resolve `color`; returning it is one integer per
         cell and no allocation. The painter needs it to convert a bin's
         `positionBinBp` span into pixels, which requires the band's own length
         and drawn width. FORMAT UNCHANGED -- this is a decoder output, not a
         wire field, so `FORMAT_VERSION` is deliberately not bumped. */
      chromIndex,
    };
    offset += BYTES_PER_CELL;
  }
  return cells;
}

/** The wire layout, for decoders outside this module: `buildDensityLayerFromPacked` steps through the cells `readDensityPayload` validated. */
export const DENSITY_CODEC = {
  bytesPerCell: BYTES_PER_CELL,
  headerBytes: HEADER_BYTES,
} as const;
