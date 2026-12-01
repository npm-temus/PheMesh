import {
  GENOME_WIDE_P_VALUE,
  MANHATTAN_CHROMOSOME_ORDER,
  PEAK_CANDIDATE_P_VALUE,
  P_VALUE_FLOOR_Q,
  positionX,
  type ManhattanBandModel,
  type ManhattanFrame,
  type ManhattanModel,
  type ManhattanPointModel,
  type ManhattanSourceDto,
  type ManhattanSourcePoint,
} from "@/features/visualizations-next/phenotype/manhattan/contracts";
import { packDensityBinsDirect } from "@/features/visualizations-next/phenotype/manhattan/density-codec";
import {
  buildManhattanScale,
  ticksForScale,
  yOfQ,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";
import { AXIS_BREAK_Q } from "@/features/visualizations-next/axis-break";
import { isAncestrySlug } from "@/lib/ancestry";
import { GENOME_WIDE_Q, chromRank, isGenomeWideSignificant } from "@/lib/constants";
import { isAtPValueFloor } from "@/lib/pvalues";

const BAND_COLORS = ["#234f86", "#78a6c8"] as const;
const BAND_GAP = 3;
const AUTOSOME_ORDER = MANHATTAN_CHROMOSOME_ORDER.slice(0, 22);
const AUTOSOMES = new Set<string>(AUTOSOME_ORDER);
const TERMINAL_CUTOFF_FRACTION = 0.5;

export type PartialGenomeCoverage = Readonly<{
  coveredAutosomes: readonly string[];
  missingAutosomes: readonly string[];
  terminalCutoff: Readonly<{
    chrom: string;
    maxPos: number;
    chromLength: number;
    coverageFraction: number;
  }> | null;
  message: string;
}>;

function formatChromRanges(chroms: readonly string[]): string {
  if (chroms.length === 0) return "";
  const ranges: string[] = [];
  let start = chroms[0];
  let prev = chroms[0];
  let prevRank = chromRank(prev);
  for (let index = 1; index < chroms.length; index += 1) {
    const current = chroms[index];
    const currentRank = chromRank(current);
    if (currentRank === prevRank + 1) {
      prev = current;
      prevRank = currentRank;
    } else {
      ranges.push(start === prev ? start : `${start}-${prev}`);
      start = current;
      prev = current;
      prevRank = currentRank;
    }
  }
  ranges.push(start === prev ? start : `${start}-${prev}`);
  return ranges.join(", ");
}

/**
 * Detect incomplete autosomal coverage on a full-genome Manhattan source.
 *
 * Returns null for minimal unit fixtures that do not declare all 22 autosomes,
 * for completely empty sources (handled by empty-state notices), and for
 * sources with data across every autosome 1-22.
 */
export function detectPartialGenomeCoverage(source: ManhattanSourceDto): PartialGenomeCoverage | null {
  const lengths = new Map(source.chromosomes.map((chromosome) => [chromosome.name, chromosome.length]));
  if (!AUTOSOME_ORDER.every((chrom) => lengths.has(chrom))) return null;

  const maxPosByChrom = new Map<string, number>();
  let hasAnyData = false;
  const recordPos = (chrom: string, pos: number) => {
    hasAnyData = true;
    const previous = maxPosByChrom.get(chrom);
    if (previous === undefined || pos > previous) maxPosByChrom.set(chrom, pos);
  };
  for (const point of source.peaks) recordPos(point.chrom, point.pos);
  for (const point of source.unbinned) recordPos(point.chrom, point.pos);
  for (const bin of source.densityBins) recordPos(bin.chrom, bin.end);
  for (const bin of source.summaryBins ?? []) recordPos(bin.chrom, bin.pos);

  if (!hasAnyData) return null;

  const coveredAutosomes = AUTOSOME_ORDER.filter((chrom) => maxPosByChrom.has(chrom));
  const missingAutosomes = AUTOSOME_ORDER.filter((chrom) => !maxPosByChrom.has(chrom));
  if (missingAutosomes.length === 0) return null;

  let terminalCutoff: PartialGenomeCoverage["terminalCutoff"] = null;
  if (coveredAutosomes.length > 0) {
    const lastChrom = coveredAutosomes[coveredAutosomes.length - 1];
    const lastRank = chromRank(lastChrom);
    const chromLength = lengths.get(lastChrom) ?? 0;
    const maxPos = maxPosByChrom.get(lastChrom) ?? 0;
    const coverageFraction = chromLength > 0 ? Math.min(1, maxPos / chromLength) : 1;
    if (lastRank < AUTOSOME_ORDER.length - 1 && coverageFraction < TERMINAL_CUTOFF_FRACTION) {
      terminalCutoff = { chrom: lastChrom, maxPos, chromLength, coverageFraction };
    }
  }

  const coveredRange = formatChromRanges(coveredAutosomes);
  const missingRange = formatChromRanges(missingAutosomes);
  const message = terminalCutoff
    ? `Source data covers only chr ${coveredRange} (stopping at chr${terminalCutoff.chrom}:${(terminalCutoff.maxPos / 1_000_000).toFixed(1)} Mb of ${(terminalCutoff.chromLength / 1_000_000).toFixed(1)} Mb); autosomes ${missingRange} have no data.`
    : coveredAutosomes.length === 0
      ? `Source data has no autosomal variants; autosomes ${missingRange} have no data.`
      : `Partial genome coverage: data spans chr ${coveredRange}; autosome${missingAutosomes.length === 1 ? "" : "s"} ${missingRange} ${missingAutosomes.length === 1 ? "has" : "have"} no data.`;

  return { coveredAutosomes, missingAutosomes, terminalCutoff, message };
}

function finitePositive(value: number, field: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${field} must be finite and positive`);
  return value;
}

function buildFrame(width = 1_200, height = 520): ManhattanFrame {
  finitePositive(width, "width");
  finitePositive(height, "height");
  const frame = { width, height, left: 72, right: width - 24, top: 28, bottom: height - 62 };
  if (frame.right <= frame.left || frame.bottom <= frame.top) {
    throw new TypeError("Manhattan dimensions are too small for the scientific frame");
  }
  return frame;
}

function round3(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

/** Peaks, then unbinned records, in source order; the first record with a given `recordId` wins. */
function uniquePoints(source: ManhattanSourceDto): ManhattanSourcePoint[] {
  const seen = new Set<string>();
  const unique: ManhattanSourcePoint[] = [];
  for (const points of [source.peaks, source.unbinned]) {
    for (const point of points) {
      if (seen.has(point.recordId)) continue;
      seen.add(point.recordId);
      unique.push(point);
    }
  }
  return unique;
}

function mergePoints(source: ManhattanSourceDto): ManhattanSourcePoint[] {
  return uniquePoints(source).sort((left, right) => left.q - right.q || chromRank(left.chrom) - chromRank(right.chrom) || left.pos - right.pos || left.recordId.localeCompare(right.recordId));
}

/** Whether an aggregated record -- a density bin or a supplied summary bin -- reaches the p-value floor. */
function binsReachFloor(source: ManhattanSourceDto): boolean {
  return (
    source.densityBins.some((bin) => bin.qMax >= P_VALUE_FLOOR_Q) ||
    (source.summaryBins ?? []).some(
      (bin) =>
        bin.values.some((q) => q >= P_VALUE_FLOOR_Q) ||
        bin.extents.some(([, hi]) => hi >= P_VALUE_FLOOR_Q),
    )
  );
}

function buildBands(source: ManhattanSourceDto, frame: ManhattanFrame): ManhattanBandModel[] {
  const present = new Set([
    ...(source.summaryBins ?? []).map((bin) => bin.chrom),
    ...source.densityBins.map((bin) => bin.chrom),
    ...source.peaks.map((point) => point.chrom),
    ...source.unbinned.map((point) => point.chrom),
  ]);
  const lengths = new Map(source.chromosomes.map((chromosome) => [chromosome.name, chromosome.length]));
  const declaredAutosomes = source.chromosomes
    .map((chromosome) => chromosome.name)
    .filter((name) => AUTOSOMES.has(name));
  const included = declaredAutosomes.length > 0
    ? new Set([...declaredAutosomes, ...present])
    : present;
  const names = [...included].sort((left, right) => chromRank(left) - chromRank(right) || left.localeCompare(right));
  if (names.length === 0) return [];
  const totalLength = names.reduce((sum, name) => sum + finitePositive(lengths.get(name) ?? 0, `chromosome ${name} length`), 0);
  const drawable = frame.right - frame.left - BAND_GAP * Math.max(0, names.length - 1);
  let cursor = frame.left;
  return names.map((chrom, index) => {
    const length = lengths.get(chrom)!;
    const width = drawable * (length / totalLength);
    const rank = chromRank(chrom);
    const parity = rank < MANHATTAN_CHROMOSOME_ORDER.length ? rank % 2 : index % 2;
    const band = {
      chrom,
      length,
      x0: cursor,
      x1: cursor + width,
      labelX: cursor + width / 2,
      color: BAND_COLORS[parity],
    };
    cursor = band.x1 + BAND_GAP;
    return band;
  });
}

/* The artifact carries `ancestry` as a plain string, and the model's `ancestry`
   goes into export filenames and metadata. Which strata exist is the release's to
   say and the source was built from one of them, so what is checked here is that
   the string can be an id at all (a slug), once, so a malformed one is a refused
   model. */
function assertAncestrySlug(source: ManhattanSourceDto): void {
  if (!isAncestrySlug(source.ancestry)) {
    throw new TypeError(`Manhattan source has an unsupported ancestry: ${source.ancestry}`);
  }
}

function validateCountReconciliation(source: ManhattanSourceDto, pointCount: number) {
  const density = source.densityBins.reduce((sum, bin) => sum + bin.count, 0);
  const total = density + pointCount;
  if (
    density !== source.counts.binnedVariants ||
    pointCount !== source.counts.displayedPeaks + source.counts.displayedUnbinned ||
    total !== source.counts.testedVariants
  ) {
    throw new TypeError("Manhattan density counts do not reconcile with displayed points and tested variants");
  }
  return { density, points: pointCount, total, tested: source.counts.testedVariants };
}

/**
 * Lightweight validation + summary for export handlers that only need
 * `pointCount` and `pValueFloorActive`, avoiding full geometry projection and
 * density-layer encoding (~13-16 ms and 58k allocations saved per export).
 * It shares the dedupe, count check and floor rule with `buildManhattanModel`,
 * so the export's numbers cannot drift from the page's.
 */
export function summarizeManhattanSource(
  source: ManhattanSourceDto,
): Readonly<{ pointCount: number; pValueFloorActive: boolean }> {
  assertAncestrySlug(source);
  const points = uniquePoints(source);
  validateCountReconciliation(source, points.length);
  return {
    pointCount: points.length,
    pValueFloorActive:
      points.some((point) => isAtPValueFloor(point.pval, point.q, P_VALUE_FLOOR_Q)) || binsReachFloor(source),
  };
}

/* The only fields of a model that depend on the requested focus; everything else is a function of
   the source and the frame. With no focus the strongest point (the last: points are sorted by
   ascending q) is selected; a focus that names no plotted point selects nothing. */
function focusFields(
  points: readonly ManhattanPointModel[],
  requested: string | null,
): Pick<ManhattanModel, "selectedPoint" | "requestedFocus" | "requestedFocusFound"> {
  const focused = requested ? points.find((point) => point.variantId === requested) : undefined;
  return {
    selectedPoint: requested === null ? points.at(-1) ?? null : focused ?? null,
    requestedFocus: requested,
    requestedFocusFound: requested === null || Boolean(focused),
  };
}

/**
 * `model` with its focus fields recomputed for `focus`, sharing every other field -- and every point
 * object -- with `model`. Equal to rebuilding the model from the same source and options with this
 * focus, without re-projecting the points or re-encoding the density layer.
 */
export function focusManhattanModel(model: ManhattanModel, focus: string | null): ManhattanModel {
  return { ...model, ...focusFields(model.points, focus) };
}

export function buildManhattanModel(
  source: ManhattanSourceDto,
  options: { focus: string | null; width?: number; height?: number },
): ManhattanModel {
  assertAncestrySlug(source);
  const frame = buildFrame(options.width, options.height);
  const bands = buildBands(source, frame);
  const bandByChrom = new Map(bands.map((band) => [band.chrom, band]));
  const rawPoints = mergePoints(source);
  const countReconciliation = validateCountReconciliation(source, rawPoints.length);
  /* Seeded loop, not spread. `Math.max(seed, ...array)` passes every element as
     a call argument, and this fused BOTH arrays into one argument list: the
     density layer alone is ~59,000 bins on a supplied-drop trait, and raising
     the artifact's bin resolution -- a release-parameter change, not a code
     change -- would throw `RangeError: too many arguments` here. Same hazard
     `qq-model.ts` documents at its own maxima. */
  let maximumQ = GENOME_WIDE_Q + 0.5;
  for (const point of rawPoints) {
    const q = Math.min(P_VALUE_FLOOR_Q, point.q);
    if (q > maximumQ) maximumQ = q;
  }
  for (const bin of source.densityBins) {
    const q = Math.min(P_VALUE_FLOOR_Q, bin.qMax);
    if (q > maximumQ) maximumQ = q;
  }
  for (const bin of source.summaryBins ?? []) {
    for (const q of bin.values) maximumQ = Math.max(maximumQ, Math.min(P_VALUE_FLOOR_Q, q));
    for (const [, q] of bin.extents) maximumQ = Math.max(maximumQ, Math.min(P_VALUE_FLOOR_Q, q));
  }
  const scale = buildManhattanScale(frame, maximumQ);
  const xOf = (chrom: string, pos: number): number => {
    const band = bandByChrom.get(chrom);
    if (!band) throw new TypeError(`Manhattan geometry has no band for chromosome ${chrom}`);
    return positionX(band, pos);
  };
  let floorActive = false;
  const points: ManhattanPointModel[] = rawPoints.map((point) => {
    const band = bandByChrom.get(point.chrom)!;
    const genomeWide = isGenomeWideSignificant(point.pval);
    const isPeakCandidate = point.pval >= 0 && point.pval <= PEAK_CANDIDATE_P_VALUE;
    const atPValueFloor = isAtPValueFloor(point.pval, point.q, P_VALUE_FLOOR_Q);
    if (atPValueFloor) floorActive = true;
    const q = round3(point.q);
    const x = round3(xOf(point.chrom, point.pos));
    const y = round3(yOfQ(scale, q));
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError("Manhattan point geometry must be finite");
    }
    return {
      ...point,
      q,
      x,
      y,
      color: genomeWide ? "#b42318" : band.color,
      atPValueFloor,
      isGenomeWideSignificant: genomeWide,
      isPeakCandidate,
    };
  });
  if (!floorActive) floorActive = binsReachFloor(source);
  const densityPacked = packDensityBinsDirect(source.densityBins, bands, (q) => yOfQ(scale, q));
  const densityCellCount = source.densityBins.length;

  const focus = focusFields(points, options.focus);

  return {
    recordUnit: source.recordUnit,
    trait: source.trait,
    ancestry: source.ancestry,
    parameters: {
      peakAlgorithmVersion: source.parameters.peakAlgorithmVersion,
      positionBinBp: source.parameters.positionBinBp,
      qBuckets: source.parameters.qBuckets.map((bucket) => ({ ...bucket })),
    },
    frame,
    scale,
    bands,
    points,
    densityCells: [],
    // Built here rather than in the loader so that EVERY consumer of a model has
    // the packed layer -- including the Playwright visual fixture, which calls
    // `buildManhattanModel` directly and never touches a loader. Without this the
    // canvas's packed path would have zero pixel coverage in the only suite that
    // renders it, and the baselines would prove nothing about the codec.
    densityPacked,
    densityCellCount,
    selectedPoint: focus.selectedPoint,
    requestedFocus: focus.requestedFocus,
    requestedFocusFound: focus.requestedFocusFound,
    yTicks: ticksForScale(scale),
    threshold: {
      pValue: GENOME_WIDE_P_VALUE,
      q: GENOME_WIDE_Q,
      y: yOfQ(scale, GENOME_WIDE_Q),
      boundary: "<=",
    },
    axisBreak: {
      active: scale.active,
      y: scale.breakY,
      lowerQ: AXIS_BREAK_Q,
      upperQ: maximumQ,
      label: "Axis compressed above −log10(p) = 20.",
    },
    pValueFloor: {
      active: floorActive,
      q: P_VALUE_FLOOR_Q,
      label: "Capped at −log10(p) = 323.",
    },
    countReconciliation,
    ...(source.summaryBins ? { summaryBins: source.summaryBins } : {}),
  };
}
