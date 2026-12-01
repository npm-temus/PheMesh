import "server-only";

import fs from "node:fs";
import readline from "node:readline";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";

import {
  CHROM_ORDER,
  GENOME_WIDE_SIG,
  MANHATTAN_BIN_LENGTH,
  MANHATTAN_NUM_UNBINNED,
  MANHATTAN_PEAK_MAX_COUNT,
  PEAK_PVAL_THRESHOLD,
  PEAK_SPRAWL_DIST,
  P_VALUE_FLOOR_Q,
  negLog10,
  normalizeChrom,
} from "@/lib/constants";
import { chromosomeLengths, type GenomeBuild } from "@/lib/genomics/genome-build";
import { computedLambda } from "@/lib/plots/contracts/normal-quantile.mjs";
import plotContract from "@/lib/plots/contracts/plot-contract.json";
import { inverseRegularizedBeta, selectQqRanks } from "@/lib/plots/contracts/qq-artifact-contract.mjs";
import { afPresetMatcher, parseAfFilterPreset } from "@/lib/association-filters/presets";
import { afMatchesBounds, validAfBounds, type AfBounds } from "@/lib/association-filters/frequency";
import { classifyVariant } from "@/lib/association-filters/variant-class";
import { sourceAf, sourceMaf } from "@/lib/association-filters/frequency";
import { checkScanAbort, type ScanOptions } from "./scan-errors";
import { canonicalVariantId } from "@/lib/variants";
import { consequenceAnnotation, consequenceMatchesCategory, type ConsequenceCategory } from "@/lib/consequences";

import { getLocalDataset } from "./local-dataset";
import { assertSeriesReadable } from "./paths";
import { seriesColumns, splitLabels, type SeriesColumns } from "./series-columns";
import type { QqSourceDto, QqSourcePoint, QqSourceStratum } from "@/lib/plots/source-contracts";

/**
 * One streaming pass over a series file, producing everything the plots need.
 *
 * PheWeb ships precomputed `manhattan/*.json` and `qq/*.json`, and we
 * deliberately do not use them, because three things the UI needs are absent
 * from those files and cannot be recovered:
 *
 *   - `variant_bins` carry `qval_extents` but NO per-bin count, and the density
 *     layer's alpha ramp is a function of count. Defaulting it to 1 would not
 *     be a missing feature, it would be a plot that misstates where the mass is.
 *   - there is no filtered-Manhattan artifact at all, so the 15 AF x variant-class
 *     presets the toolbar offers would have to lose their controls.
 *   - the QQ carries one SHARED confidence band and no per-rank ranks or
 *     p-values, while the chart draws a per-stratum interval.
 *
 * The default Manhattan scan counts and retains exact plot inputs without
 * collecting every p-value. QQ uses a separate full scan that additionally
 * retains and sorts p-values. Both have persistent snapshots, so preparation
 * can move this work ahead of requests without changing scientific payloads.
 *
 * The partition is the part to be careful about. `validateCountReconciliation`
 * in `manhattan-model.ts` throws unless every tested variant is counted exactly
 * once, as either a density-bin member or an individually-drawn point:
 *
 *   sum(densityBins.count) === counts.binnedVariants
 *   peaks.length + unbinned.length === displayedPeaks + displayedUnbinned
 *   binnedVariants + displayed === testedVariants
 *
 * so the scan bins EVERY row, then decrements the bins that donated a displayed
 * point. Choosing the display set first would need a second pass, because the
 * cutoff for "strongest 500" is not known until the file has been read.
 */

const Q_BUCKETS = plotContract.manhattan.q_buckets;
const QQ_MAF_STRATA = plotContract.qq.maf_strata;
const QQ_STRATA_MIN = QQ_MAF_STRATA.map((band) => band.min);
const QQ_STRATA_MAX = QQ_MAF_STRATA.map((band) => band.max);
const QQ_STRATA_INCLUDE_MAX = QQ_MAF_STRATA.map((band) => band.include_max);
const QQ_STRATA_DISJOINT = QQ_MAF_STRATA.every((left, i) =>
  QQ_MAF_STRATA.every((right, j) => {
    if (i === j) return true;
    if (left.max < right.min || right.max < left.min) return true;
    if (left.max === right.min) return !left.include_max;
    if (right.max === left.min) return !right.include_max;
    return false;
  }),
);
const QQ_STRATA_STANDARD_FOUR =
  QQ_MAF_STRATA.length === 4 &&
  QQ_MAF_STRATA[0].min === 0 && QQ_MAF_STRATA[0].max === 0.005 && !QQ_MAF_STRATA[0].include_max &&
  QQ_MAF_STRATA[1].min === 0.005 && QQ_MAF_STRATA[1].max === 0.01 && !QQ_MAF_STRATA[1].include_max &&
  QQ_MAF_STRATA[2].min === 0.01 && QQ_MAF_STRATA[2].max === 0.05 && !QQ_MAF_STRATA[2].include_max &&
  QQ_MAF_STRATA[3].min === 0.05 && QQ_MAF_STRATA[3].max === 0.5 && QQ_MAF_STRATA[3].include_max;
const CANONICAL_CHROM_INDEX = new Map<string, number>(
  CHROM_ORDER.map((chrom, index) => [chrom, index]),
);
function chromLengthsByIndex(build: GenomeBuild): readonly (number | undefined)[] {
  const lengths = chromosomeLengths(build);
  return CHROM_ORDER.map((chrom) => lengths[chrom]);
}
const VARIANT_CLASS_NAMES = ["snv", "indel", "other"] as const;
const AF_BAND_IDS: readonly (string | null)[] = ["0-0.005", "0.005-0.01", "0.01-0.05", "0.05-1", null];

type QBucketSlot = Readonly<{ qMin: number; qMax: number }>;
const Q_BUCKET_OFFSETS: number[] = [];
const Q_BUCKET_SLOTS: QBucketSlot[] = [];
const Q_MIN_TO_BUCKET_ID = new Map<number, number>();
for (const bucket of Q_BUCKETS) {
  Q_BUCKET_OFFSETS.push(Q_BUCKET_SLOTS.length);
  const steps = Math.floor((bucket.max - bucket.min) / bucket.width) + (bucket.include_max ? 1 : 0);
  for (let index = 0; index < steps; index += 1) {
    const qMin = bucket.min + index * bucket.width;
    const id = Q_BUCKET_SLOTS.length;
    Q_BUCKET_SLOTS.push(Object.freeze({ qMin, qMax: Math.min(bucket.max, qMin + bucket.width) }));
    if (!Q_MIN_TO_BUCKET_ID.has(qMin)) Q_MIN_TO_BUCKET_ID.set(qMin, id);
  }
}

function isSingleBase(value: string): boolean {
  const code = value.charCodeAt(0);
  return code === 65 || code === 67 || code === 71 || code === 84; // A, C, G, T
}

function classifyVariantIndex(ref: string, alt: string): 0 | 1 | 2 {
  if (ref.length === 1 && alt.length === 1) {
    return isSingleBase(ref) && isSingleBase(alt) ? 0 : 2;
  }
  const verdict = classifyVariant(ref, alt);
  return verdict === "snv" ? 0 : verdict === "indel" ? 1 : 2;
}

function afBandIndexOf(af: number | null): 0 | 1 | 2 | 3 | 4 {
  if (af === null) return 4;
  if (af < 0.005) return af >= 0 ? 0 : 4;
  if (af < 0.01) return 1;
  if (af < 0.05) return 2;
  if (af <= 1) return 3;
  return 4;
}

export interface ScannedRow {
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  rsids: readonly string[];
  nearestGenes: readonly string[];
  consequence: string | null;
  pval: number;
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
  q: number;
}

/** One ordering for candidate retention and the final displayed-point ranking. */
function compareCandidates(a: ScannedRow, b: ScannedRow): number {
  return a.pval - b.pval || a.chrom.localeCompare(b.chrom) || a.pos - b.pos ||
    a.ref.localeCompare(b.ref) || a.alt.localeCompare(b.alt);
}

/** A max-heap keeps the weakest retained row at its root. */
function retainCandidate(heap: ScannedRow[], row: ScannedRow): void {
  if (heap.length < MANHATTAN_NUM_UNBINNED) {
    let index = heap.length;
    heap.push(row);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (compareCandidates(heap[parent], row) >= 0) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = row;
    return;
  }
  if (compareCandidates(row, heap[0]) >= 0) return;
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    const left = index * 2 + 1;
    const right = left + 1;
    const weaker = right < heap.length && compareCandidates(heap[right], heap[left]) > 0 ? right : left;
    if (compareCandidates(row, heap[weaker]) >= 0) break;
    heap[index] = heap[weaker];
    index = weaker;
  }
  heap[index] = row;
}

interface DensityAccumulator {
  chrom: string;
  start: number;
  end: number;
  qMin: number;
  qMax: number;
  count: number;
  /** `classifyVariant`'s verdict: snv | indel | other. */
  variantClass: string;
  /** The source-AF band this row falls in, or null when its AF is missing. */
  afBand: string | null;
}

/** Bucket slot index containing `q`, per the frozen contract ladder (0..1166). */
function qBucketIdOf(q: number): number {
  const clamped = q <= 0 ? 0 : q >= P_VALUE_FLOOR_Q ? P_VALUE_FLOOR_Q : q;
  for (let b = 0; b < Q_BUCKETS.length; b += 1) {
    const bucket = Q_BUCKETS[b];
    const inside = bucket.include_max
      ? clamped >= bucket.min && clamped <= bucket.max
      : clamped >= bucket.min && clamped < bucket.max;
    if (!inside) continue;
    const index = Math.floor((clamped - bucket.min) / bucket.width);
    return Q_BUCKET_OFFSETS[b] + index;
  }
  return Q_BUCKET_SLOTS.length - 1;
}

function numberOrNull(raw: string | undefined): number | null {
  if (!raw || raw === "NA" || raw === ".") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Exact Manhattan inputs; independent of the per-row arrays needed only by QQ. */
export interface ManhattanScan {
  readonly phenocode: string;
  readonly consequenceCategory: ConsequenceCategory;
  /** Nonempty annotations in the source, counted before applying any filters. */
  readonly annotatedVariants: number;
  /** Present only when rows were filtered by exact AF before aggregation. */
  readonly afBounds?: AfBounds;
  /** Every accepted row, in file order (chrom/pos sorted upstream). */
  readonly total: number;
  /** Rows held for individual display: peak representatives plus the strongest. */
  readonly candidates: readonly ScannedRow[];
  readonly densityBins: readonly DensityAccumulator[];
}

/** Pre-sampled QQ curves (~160 KB) replacing ~186 MB of raw sorted p-value arrays in cached QQ scans. */
export interface QqSample {
  readonly confidence: number;
  readonly maxPoints: number;
  readonly algorithmVersion: string;
  readonly overall: {
    readonly count: number;
    readonly points: readonly QqSourcePoint[];
  };
  readonly strata: readonly QqSourceStratum[];
}

/** Compact QQ scan: holds pre-sampled QQ curves without retaining raw length-N Float64Arrays. */
export interface CompactQqScan extends ManhattanScan {
  readonly qqSample: QqSample;
  /** Median of every accepted row, used for whole-series summaries. */
  readonly medianPval: number | null;
  /** Median of accepted autosomal rows only, used for lambda GC. */
  readonly medianAutosomalPval: number | null;
  readonly autosomalCount: number;
  readonly significantVariants: { genomeWide: number; candidate: number };
}

export interface SeriesScan extends ManhattanScan {
  /** Ascending p-values, for the QQ. */
  readonly sortedPvals: Float64Array;
  /** Ascending MAF-banded p-values, for the QQ strata. */
  readonly mafOfSortedPvals: Float64Array;
  /** Pre-sampled QQ curves (~160 KB) so `qqSourceFrom` avoids rescanning the raw arrays. */
  readonly qqSample?: QqSample;
  /** Median of every accepted row, used for whole-series summaries. */
  readonly medianPval: number | null;
  /** Median of accepted autosomal rows only, used for lambda GC. */
  readonly medianAutosomalPval: number | null;
  readonly autosomalCount: number;
  /**
   * Exact VARIANT counts at each tier, for the expected-by-chance verdict.
   *
   * These have to be variant counts, not locus counts, because they are
   * compared against `testsPerformed * threshold` -- an expectation in variants.
   * PheWeb supplies `num_peaks`/`secondary_num_peaks`, which are LOCI, and
   * `sum(num_significant_in_peak)` over the top hits, which is variants but only
   * at 5e-8 (verified: 195 for B_dlab27_hba1c_percent, exactly the number of
   * rows at p <= 5e-8). Nothing upstream gives the candidate tier in variants,
   * so it is counted here.
   */
  readonly significantVariants: { genomeWide: number; candidate: number };
}

export type QqCapableScan = CompactQqScan | SeriesScan;

/**
 * Read one series end to end.
 *
 * Keep every peak-eligible row, plus the strongest `MANHATTAN_NUM_UNBINNED`
 * nonsignificant rows in each (variant class, AF band) partition. Every fixed
 * preset is a union of these partitions, so its strongest points survive even
 * when they occur late in the file or are weak compared with another preset.
 */
export async function scanSeries(
  phenocode: string, afBounds?: AfBounds, consequenceCategory: ConsequenceCategory = "all", options: ScanOptions = {},
): Promise<SeriesScan> {
  return scanSource(phenocode, afBounds, consequenceCategory, options, "full");
}

/** Build a compact QQ scan: pre-samples the QQ curves and discards the raw length-N Float64Arrays. */
export async function scanQqSeries(
  phenocode: string, afBounds?: AfBounds, consequenceCategory: ConsequenceCategory = "all", options: ScanOptions = {},
): Promise<CompactQqScan> {
  return scanSource(phenocode, afBounds, consequenceCategory, options, "qq-compact");
}

/** Build all fixed Manhattan presets without retaining or sorting every p-value. */
export async function scanManhattanSeries(
  phenocode: string, afBounds?: AfBounds, consequenceCategory: ConsequenceCategory = "all", options: ScanOptions = {},
): Promise<ManhattanScan> {
  return scanSource(phenocode, afBounds, consequenceCategory, options, "manhattan");
}

function scanSource(phenocode: string, afBounds: AfBounds | undefined, consequenceCategory: ConsequenceCategory, options: ScanOptions, mode: "full"): Promise<SeriesScan>;
function scanSource(phenocode: string, afBounds: AfBounds | undefined, consequenceCategory: ConsequenceCategory, options: ScanOptions, mode: "qq-compact"): Promise<CompactQqScan>;
function scanSource(phenocode: string, afBounds: AfBounds | undefined, consequenceCategory: ConsequenceCategory, options: ScanOptions, mode: "manhattan"): Promise<ManhattanScan>;
async function scanSource(
  phenocode: string, afBounds: AfBounds | undefined, consequenceCategory: ConsequenceCategory, options: ScanOptions, mode: "full" | "qq-compact" | "manhattan",
): Promise<SeriesScan | CompactQqScan | ManhattanScan> {
  const includeQq = mode !== "manhattan";
  checkScanAbort(options);
  if (afBounds && !validAfBounds(afBounds)) throw new TypeError("Invalid AF bounds");
  const resolvedBuild: GenomeBuild = getLocalDataset().genomeBuild ?? "GRCh38";
  const activeChromLengths = chromLengthsByIndex(resolvedBuild);
  const { data } = assertSeriesReadable(phenocode);
  const bins = new Map<number, DensityAccumulator>();
  const candidates: ScannedRow[] = [];
  const strongestByPartition: ScannedRow[][] = Array.from({ length: 15 }, () => []);
  const pvals: number[] = [];
  const mafs: number[] = [];
  // One bit per row avoids duplicating millions of p-values just to find the
  // autosomal median after the whole-series p-values have been sorted.
  const autosomalMembership: number[] = [];

  let total = 0;
  let annotatedVariants = 0;
  let autosomalCount = 0;

  const stream = zlib.createGunzip();
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const closed = new Promise<void>((resolve, reject) => {
    lines.once("close", resolve);
    lines.once("error", reject);
  });
  let columns: SeriesColumns | null = null;
  const processLine = (line: string) => {
    if (columns === null) {
      columns = seriesColumns(line);
      return;
    }
    if (line.length === 0) return;
    const f = line.split("\t");
    const pval = numberOrNull(f[columns.pval]);
    if (pval === null || pval < 0 || pval > 1) return;
    const rawPos = f[columns.pos]?.trim();
    if (!rawPos) return;
    const pos = Number(rawPos);
    if (!Number.isSafeInteger(pos) || pos < 1) return;

    const rawChrom = f[columns.chrom]?.trim();
    const ref = f[columns.ref]?.trim();
    const alt = f[columns.alt]?.trim();
    if (!rawChrom || !ref || !alt) return;
    let chromIndex = CANONICAL_CHROM_INDEX.get(rawChrom);
    let chrom: string;
    if (chromIndex !== undefined) {
      chrom = rawChrom;
    } else {
      chrom = normalizeChrom(rawChrom);
      chromIndex = CANONICAL_CHROM_INDEX.get(chrom);
      if (chromIndex === undefined) return;
    }
    const consequence = consequenceAnnotation(f[columns.consequence]);
    if (consequence !== null) annotatedVariants += 1;
    // Retain candidates and build density only after the consequence predicate.
    const af = sourceAf(f[columns.af]);
    if (!consequenceMatchesCategory(consequence, consequenceCategory)) return;
    // A fixed-band bin cannot be sliced accurately at an arbitrary bound.
    // Filter original rows before counting, retaining points, or building bins.
    if (afBounds && !afMatchesBounds(af, afBounds)) return;
    const q = Math.min(P_VALUE_FLOOR_Q, negLog10(pval) ?? 0);

    total += 1;
    let mafParsed = false;
    let maf: number | null = null;
    if (includeQq) {
      pvals.push(pval);
      // Isolated legacy QQ strata retain folded AF, falling back to source MAF when AF is absent;
      // active filters always use source AF.
      if (af !== null) {
        mafs.push(Math.min(af, 1 - af));
      } else {
        maf = sourceMaf(f[columns.maf]);
        mafParsed = true;
        mafs.push(maf ?? Number.NaN);
      }
      if (chromIndex < 22) {
        autosomalCount += 1;
        const rowIndex = total - 1;
        const word = rowIndex >>> 5;
        autosomalMembership[word] = (autosomalMembership[word] ?? 0) | (1 << (rowIndex & 31));
      }
    }

    const variantClassIndex = classifyVariantIndex(ref, alt);
    const afBandIndex = afBandIndexOf(af);
    const partitionIndex = variantClassIndex * 5 + afBandIndex;

    /* Bins are keyed by (position, q, variant class, AF band) rather than by
       (position, q) alone, so all 15 filter presets aggregate out of ONE pass.
       Numeric 28-bit Smi keys eliminate per-row template-string allocation:
       [posBin: 8+ bits][chromIndex: 5 bits][qBucketId: 11 bits][partition: 4 bits]. */
    const posBin = Math.floor(pos / MANHATTAN_BIN_LENGTH);
    const qBucketId = qBucketIdOf(q);
    const low20 = (chromIndex << 15) | (qBucketId << 4) | partitionIndex;
    const key = posBin < 1024 ? ((posBin << 20) | low20) : posBin * 1_048_576 + low20;
    const bin = bins.get(key);
    if (bin) {
      bin.count += 1;
    } else {
      const start = posBin * MANHATTAN_BIN_LENGTH;
      const chromLength = activeChromLengths[chromIndex];
      const end = chromLength !== undefined
        ? Math.max(start, Math.min(start + MANHATTAN_BIN_LENGTH, chromLength))
        : start + MANHATTAN_BIN_LENGTH;
      const { qMin, qMax } = Q_BUCKET_SLOTS[qBucketId];
      bins.set(key, {
        chrom, start, end, qMin, qMax, count: 1,
        variantClass: VARIANT_CLASS_NAMES[variantClassIndex],
        afBand: AF_BAND_IDS[afBandIndex],
      });
    }

    const strongest = strongestByPartition[partitionIndex];
    // Most rows lose this cheap p-value comparison before their annotation and
    // effect-size fields need to be materialised.
    if (pval <= PEAK_PVAL_THRESHOLD || strongest.length < MANHATTAN_NUM_UNBINNED || pval <= strongest[0].pval) {
      if (!mafParsed) {
        maf = sourceMaf(f[columns.maf]);
      }
      const rawSe = numberOrNull(f[columns.se]);
      const row: ScannedRow = {
        chrom,
        pos,
        ref,
        alt,
        rsids: splitLabels(f[columns.rsids]),
        nearestGenes: splitLabels(f[columns.nearestGenes]),
        consequence,
        pval,
        beta: numberOrNull(f[columns.beta]),
        se: rawSe !== null && rawSe > 0 ? rawSe : null,
        af,
        maf,
        q,
      };
      if (pval <= PEAK_PVAL_THRESHOLD) candidates.push(row);
      else retainCandidate(strongest, row);
    }
  };
  // A promise per row makes React's development async-stack tracking retain
  // millions of tasks. Parse line events synchronously within each I/O chunk.
  // Cancellation and the deadline are checked every 1,024 rows rather than on
  // each: the check reads the clock, and a few rows' delay before stopping is moot.
  let lineCount = 0;
  lines.on("line", (line) => {
    try {
      if ((lineCount++ & 1023) === 0) checkScanAbort(options);
      processLine(line);
    } catch (error) {
      stream.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  });
  // readline forwards input errors as well as EOF. Observe both promises from
  // the start: on Node 22 a truncated gzip can finish its writable side before
  // the readable-side error, and readline may never emit close after that error.
  lines.on("error", () => {});
  try {
    // pipeline ending at a Transform can finish its writable side before
    // readline consumes the readable EOF and emits an unterminated final row.
    await Promise.all([pipeline(fs.createReadStream(data), stream, { signal: options.signal }), closed]);
  } finally {
    lines.close();
  }

  checkScanAbort(options);
  if (columns === null) {
    throw Object.assign(new TypeError("Series file has no header row"), { code: "SOURCE_INVALID" });
  }
  for (let p = 0; p < strongestByPartition.length; p += 1) {
    const strongest = strongestByPartition[p];
    if (strongest.length > 0) candidates.push(...strongest);
  }
  candidates.sort(compareCandidates);
  checkScanAbort(options);
  const manhattan: ManhattanScan = {
    phenocode,
    consequenceCategory,
    annotatedVariants,
    ...(afBounds ? { afBounds: { ...afBounds } } : {}),
    total,
    candidates,
    densityBins: [...bins.values()],
  };
  if (!includeQq) return manhattan;

  const order = Array.from(pvals.keys()).sort((a, b) => pvals[a] - pvals[b]);
  /* NOT `Float64Array.from(pvals)`. The loop below writes every element without
     reading one of them, so copying first is 8 bytes x rows of discarded writes
     -- 29.1 MiB on the largest series here, 8 B x 3,817,368 -- paid at the one moment the
     scan is already holding five arrays of length N at once (pvals, mafs,
     order, and these two). `order.length === pvals.length` by construction, so
     the allocation is the same size the copy would have been. */
  checkScanAbort(options);
  const sortedPvals = new Float64Array(order.length);
  const mafOfSortedPvals = new Float64Array(order.length);
  const lowerAutosomalRank = (autosomalCount - 1) >> 1;
  const upperAutosomalRank = autosomalCount >> 1;
  let autosomalRank = 0;
  let autoLo = 0;
  let autoHi = 0;
  for (let i = 0; i < order.length; i += 1) {
    const sourceIndex = order[i];
    sortedPvals[i] = pvals[sourceIndex];
    mafOfSortedPvals[i] = mafs[sourceIndex];
    if (((autosomalMembership[sourceIndex >>> 5] ?? 0) & (1 << (sourceIndex & 31))) !== 0) {
      if (autosomalRank === lowerAutosomalRank) autoLo = sortedPvals[i];
      if (autosomalRank === upperAutosomalRank) autoHi = sortedPvals[i];
      autosomalRank += 1;
    }
  }
  const medianAutosomalPval: number | null = autosomalCount > 0 ? (autoLo + autoHi) / 2 : null;

  // `sortedPvals` is ascending, so each tier is the length of a prefix.
  const countAtOrBelow = (threshold: number) => {
    let lo = 0;
    let hi = sortedPvals.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedPvals[mid] <= threshold) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const qqSample = buildQqSample(sortedPvals, mafOfSortedPvals);
  const medianPval = total === 0
    ? null
    : total % 2 === 1
      ? sortedPvals[(total - 1) >> 1]
      : (sortedPvals[(total >> 1) - 1] + sortedPvals[total >> 1]) / 2;
  const summary = {
    ...manhattan,
    qqSample,
    medianPval,
    medianAutosomalPval,
    autosomalCount,
    significantVariants: {
      genomeWide: countAtOrBelow(GENOME_WIDE_SIG),
      candidate: countAtOrBelow(PEAK_PVAL_THRESHOLD),
    },
  };
  if (mode === "qq-compact") return summary;

  return {
    ...summary,
    sortedPvals,
    mafOfSortedPvals,
  };
}

export interface PeakGroup {
  representative: ScannedRow;
  members: readonly ScannedRow[];
  significantInPeak: number;
}

/**
 * Connected peaks: variants at or below `PEAK_PVAL_THRESHOLD` join while
 * consecutive positions on a chromosome are within `PEAK_SPRAWL_DIST`.
 *
 * The representative is the whole-row lowest p-value in the group, and
 * `significantInPeak` counts group members at genome-wide significance -- not
 * at the candidacy threshold, which is two orders of magnitude weaker.
 */
function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function absZScore(row: ScannedRow): number {
  return row.beta !== null && row.se !== null && row.se > 0 ? Math.abs(row.beta / row.se) : 0;
}

function comparePeakCoordinates(a: ScannedRow, b: ScannedRow): number {
  return (
    (CANONICAL_CHROM_INDEX.get(a.chrom) ?? Number.MAX_SAFE_INTEGER) -
      (CANONICAL_CHROM_INDEX.get(b.chrom) ?? Number.MAX_SAFE_INTEGER) ||
    compareAscii(a.chrom, b.chrom) ||
    a.pos - b.pos ||
    compareAscii(a.ref, b.ref) ||
    compareAscii(a.alt, b.alt)
  );
}

function comparePeakStrength(a: ScannedRow, b: ScannedRow): number {
  return a.pval - b.pval || absZScore(b) - absZScore(a) || comparePeakCoordinates(a, b);
}

export function detectPeaks(
  candidates: readonly ScannedRow[],
  maxCount: number | null = MANHATTAN_PEAK_MAX_COUNT,
): PeakGroup[] {
  const eligible = candidates
    .filter((row) => row.pval <= PEAK_PVAL_THRESHOLD)
    .sort(comparePeakCoordinates);

  const groups: PeakGroup[] = [];
  let current: ScannedRow[] = [];
  const flush = () => {
    if (current.length === 0) return;
    let best = current[0];
    let significantInPeak = 0;
    for (let i = 0; i < current.length; i += 1) {
      const row = current[i];
      if (comparePeakStrength(row, best) < 0) best = row;
      if (row.pval <= GENOME_WIDE_SIG) significantInPeak += 1;
    }
    groups.push({
      representative: best,
      members: current,
      significantInPeak,
    });
    current = [];
  };
  for (const row of eligible) {
    const previous = current[current.length - 1];
    if (previous && previous.chrom === row.chrom && row.pos - previous.pos <= PEAK_SPRAWL_DIST) {
      current.push(row);
    } else {
      flush();
      current = [row];
    }
  }
  flush();
  groups.sort((a, b) => comparePeakStrength(a.representative, b.representative));
  return maxCount === null ? groups : groups.slice(0, maxCount);
}

/**
 * Turn a scan into the Manhattan source contract for one filter preset,
 * partitioning exactly.
 *
 * `preset` selects which of the scan's (class, band)-keyed bins participate, so
 * all 15 toolbar presets come out of the single pass rather than 15 re-scans.
 * `all:all` aggregates every bin and is the unfiltered Manhattan.
 *
 * Every matching row was binned during the scan, so the displayed set has to be
 * handed back: each peak representative and each individually-drawn unbinned
 * point decrements the bin it landed in. A bin emptied this way is dropped
 * rather than emitted with `count: 0`, which the density codec would otherwise
 * pack as a fully-transparent tile.
 */
export function manhattanSourceFrom(
  scan: ManhattanScan,
  meta: { releaseId: string; genomeBuild: string; trait: string; ancestry: string;
          chromosomes: readonly { name: string; length: number }[] },
  preset: string = "all:all",
  consequenceCategory: ConsequenceCategory = "all",
) {
  if (scan.consequenceCategory !== consequenceCategory) {
    throw new TypeError("Consequence filtering requires an exact scan of matching source rows");
  }
  const definition = parseAfFilterPreset(preset);
  if (!definition) throw new TypeError(`Unsupported filtered Manhattan preset ${preset}`);
  const custom = definition.afBand === "custom";
  if (custom && (scan.afBounds?.min !== definition.afMin || scan.afBounds?.max !== definition.afMax)) {
    throw new TypeError("Custom AF ranges require an exact scan of matching source rows");
  }
  if (!custom && scan.afBounds) throw new TypeError("A bounded scan cannot supply a fixed preset");
  const matchesPreset = afPresetMatcher(definition);

  const eligibleCandidates = scan.candidates.filter((row) =>
    matchesPreset(VARIANT_CLASS_NAMES[classifyVariantIndex(row.ref, row.alt)], row.af));

  const allPeakGroups = detectPeaks(eligibleCandidates, null);
  const totalRepresentatives = allPeakGroups.length;
  const genomeWideRepresentatives = allPeakGroups
    .filter((g) => g.representative.pval <= GENOME_WIDE_SIG).length;
  const peakGroups = allPeakGroups.slice(0, MANHATTAN_PEAK_MAX_COUNT);
  const seenKeys = new Set(peakGroups.map((g) => keyOf(g.representative)));

  const unbinnedRows: ScannedRow[] = [];
  for (const row of eligibleCandidates) {
    if (unbinnedRows.length >= MANHATTAN_NUM_UNBINNED) break;
    const key = keyOf(row);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    unbinnedRows.push(row);
  }

  /* Collapse the (class, band)-keyed accumulators down to the (position, q)
     bins the contract wants, keeping only those the preset admits. Two source
     bins that differ only by class or band merge here. */
  const chromLengths = new Map(meta.chromosomes.map((chromosome) => [chromosome.name, chromosome.length]));
  const collapsedKey = (chrom: string, start: number, qMin: number): number | string => {
    const chromIndex = CANONICAL_CHROM_INDEX.get(chrom);
    const qBucketId = Q_MIN_TO_BUCKET_ID.get(qMin);
    if (chromIndex !== undefined && qBucketId !== undefined && start >= 0 && start % MANHATTAN_BIN_LENGTH === 0) {
      const posBin = start / MANHATTAN_BIN_LENGTH;
      const low16 = (chromIndex << 11) | qBucketId;
      return posBin < 16384 ? ((posBin << 16) | low16) : posBin * 65536 + low16;
    }
    return `${chrom} ${start} ${qMin}`;
  };
  const bins = new Map<number | string, DensityAccumulator>();
  for (let i = 0; i < scan.densityBins.length; i += 1) {
    const bin = scan.densityBins[i];
    // Custom scans have already applied AF to every member of these bins. A fixed preset admits whole
    // AF bands, and every bin holds rows of one band (null when AF is missing).
    if ((definition.variantClass !== "all" && definition.variantClass !== bin.variantClass)
      || (!custom && definition.afBand !== "all" && definition.afBand !== bin.afBand)) continue;
    const key = collapsedKey(bin.chrom, bin.start, bin.qMin);
    const merged = bins.get(key);
    if (merged) merged.count += bin.count;
    else {
      const chromLength = chromLengths.get(bin.chrom);
      const end = chromLength !== undefined
        ? Math.max(bin.start, Math.min(bin.end, chromLength))
        : bin.end;
      bins.set(key, { ...bin, end });
    }
  }

  const giveBack = (row: ScannedRow) => {
    const start = Math.floor(row.pos / MANHATTAN_BIN_LENGTH) * MANHATTAN_BIN_LENGTH;
    const bin = bins.get(collapsedKey(row.chrom, start, Q_BUCKET_SLOTS[qBucketIdOf(row.q)].qMin));
    if (bin) bin.count -= 1;
  };
  for (const group of peakGroups) giveBack(group.representative);
  for (const row of unbinnedRows) giveBack(row);

  const densityBins = [...bins.values()].filter((bin) => bin.count > 0);
  const binnedVariants = densityBins.reduce((sum, bin) => sum + bin.count, 0);

  return {
    recordUnit: "association_records" as const,
    releaseId: meta.releaseId,
    genomeBuild: meta.genomeBuild,
    trait: meta.trait,
    ancestry: meta.ancestry,
    chromosomes: meta.chromosomes,
    parameters: {
      peakAlgorithmVersion: plotContract.peak_algorithm_version,
      positionBinBp: MANHATTAN_BIN_LENGTH,
      qBuckets: Q_BUCKETS.map((b) => ({
        min: b.min, max: b.max, width: b.width, includeMax: b.include_max,
      })),
    },
    counts: {
      // Preset-scoped: for `all:all` this equals the whole series, and for a
      // filtered preset it is the eligible subset. `validateCountReconciliation`
      // checks it against this same partition, so the two cannot drift.
      testedVariants: binnedVariants + peakGroups.length + unbinnedRows.length,
      binnedVariants,
      displayedPeaks: peakGroups.length,
      displayedUnbinned: unbinnedRows.length,
      representatives: totalRepresentatives,
      secondaryRepresentatives: totalRepresentatives,
      genomeWideRepresentatives,
    },
    peaks: peakGroups.map((g) => pointOf(g.representative, true, g.significantInPeak)),
    unbinned: unbinnedRows.map((row) => pointOf(row, false, null)),
    densityBins,
  };
}

function keyOf(row: ScannedRow): string {
  return canonicalVariantId(row);
}

/**
 * `consequence` comes from the optional source annotation column.
 * `geneName` takes the FIRST of PheWeb's comma-joined `nearest_genes`, which is
 * what the plot labels a dot with; the full list rides along as `nearestGenes`,
 * with the row's effect estimate and frequencies, for the hover card. A drawn
 * dot that is not one of the table's loci has no other place to read them from.
 */
function pointOf(row: ScannedRow, isPeak: boolean, significantInPeak: number | null) {
  const variantId = canonicalVariantId(row);
  return {
    recordId: variantId,
    associationId: null,
    chrom: row.chrom,
    pos: row.pos,
    ref: row.ref,
    alt: row.alt,
    variantId,
    rsids: row.rsids,
    pval: row.pval,
    q: row.q,
    geneName: row.nearestGenes[0] ?? null,
    nearestGenes: row.nearestGenes,
    consequence: row.consequence,
    isPeak,
    significantInPeak,
    beta: row.beta,
    se: row.se,
    af: row.af,
    maf: row.maf,
  };
}

/**
 * 2-pass zero-allocation QQ sampler over ascending `sortedPvals` / `mafOfSortedPvals`.
 *
 * Pass 1 counts all four MAF strata in a single sequential scan (zero temp arrays).
 * Target ranks (`selectQqRanks(count, maxPoints)`, <= 400 each) are computed per stratum.
 * Pass 2 walks `sortedPvals` / `mafOfSortedPvals` once and collects only the <= 1,600
 * sampled p-values (~13 KB total instead of up to ~112 MB of temporary band arrays).
 */
export function buildQqSample(
  sortedPvals: Float64Array,
  mafOfSortedPvals: Float64Array,
): QqSample {
  const confidence = plotContract.qq.confidence;
  const maxPoints = plotContract.qq.max_points;
  const tail = (1 - confidence) / 2;
  const n = sortedPvals.length;
  const bandCount = QQ_MAF_STRATA.length;

  const pointsFromSampled = (ranks: readonly number[], pvals: Float64Array, count: number): QqSourcePoint[] => {
    const points = new Array<QqSourcePoint>(ranks.length);
    for (let k = 0; k < ranks.length; k += 1) {
      const rank = ranks[k];
      const pval = pvals[k];
      const lowP = inverseRegularizedBeta(tail, rank, count + 1 - rank);
      const highP = inverseRegularizedBeta(1 - tail, rank, count + 1 - rank);
      points[k] = {
        associationId: null,
        rank,
        pval,
        expectedQ: -Math.log10((rank - 0.5) / count),
        observedQ: negLog10(pval) ?? P_VALUE_FLOOR_Q,
        // Note the inversion: the LOWER p-value bound is the UPPER -log10 bound.
        lowerQ: negLog10(highP) ?? P_VALUE_FLOOR_Q,
        upperQ: negLog10(lowP) ?? P_VALUE_FLOOR_Q,
      };
    }
    return points;
  };

  const overallRanks: number[] = n > 0 ? selectQqRanks(n, maxPoints) : [];
  const overallPvals = new Float64Array(overallRanks.length);
  for (let k = 0; k < overallRanks.length; k += 1) {
    overallPvals[k] = sortedPvals[overallRanks[k] - 1];
  }

  // Pass 1: count each MAF stratum in one sequential scan with zero temporary band arrays.
  const stratumCounts = new Array<number>(bandCount).fill(0);
  if (QQ_STRATA_STANDARD_FOUR) {
    let c0 = 0, c1 = 0, c2 = 0, c3 = 0;
    for (let i = 0; i < n; i += 1) {
      const maf = mafOfSortedPvals[i];
      if (!(maf >= 0)) continue;
      if (maf < 0.005) c0 += 1;
      else if (maf < 0.01) c1 += 1;
      else if (maf < 0.05) c2 += 1;
      else if (maf <= 0.5) c3 += 1;
    }
    stratumCounts[0] = c0;
    stratumCounts[1] = c1;
    stratumCounts[2] = c2;
    stratumCounts[3] = c3;
  } else {
    for (let i = 0; i < n; i += 1) {
      const maf = mafOfSortedPvals[i];
      if (!Number.isFinite(maf)) continue;
      for (let b = 0; b < bandCount; b += 1) {
        const inside = QQ_STRATA_INCLUDE_MAX[b]
          ? maf >= QQ_STRATA_MIN[b] && maf <= QQ_STRATA_MAX[b]
          : maf >= QQ_STRATA_MIN[b] && maf < QQ_STRATA_MAX[b];
        if (inside) {
          stratumCounts[b] += 1;
          if (QQ_STRATA_DISJOINT) break;
        }
      }
    }
  }

  const targetRanks: number[][] = new Array(bandCount);
  const sampledPvals: Float64Array[] = new Array(bandCount);
  let remainingSamples = 0;
  for (let b = 0; b < bandCount; b += 1) {
    const count = stratumCounts[b];
    const ranks: number[] = count > 0 ? selectQqRanks(count, maxPoints) : [];
    targetRanks[b] = ranks;
    sampledPvals[b] = new Float64Array(ranks.length);
    remainingSamples += ranks.length;
  }

  // Pass 2: collect only the <= 1,600 target ranks across all strata in a single pass.
  if (remainingSamples > 0) {
    const seen = new Array<number>(bandCount).fill(0);
    const cursor = new Array<number>(bandCount).fill(0);
    if (QQ_STRATA_STANDARD_FOUR) {
      const nextTarget = [
        targetRanks[0].length > 0 ? targetRanks[0][0] : -1,
        targetRanks[1].length > 0 ? targetRanks[1][0] : -1,
        targetRanks[2].length > 0 ? targetRanks[2][0] : -1,
        targetRanks[3].length > 0 ? targetRanks[3][0] : -1,
      ];
      for (let i = 0; i < n; i += 1) {
        const maf = mafOfSortedPvals[i];
        if (!(maf >= 0)) continue;
        let b: number;
        if (maf < 0.005) b = 0;
        else if (maf < 0.01) b = 1;
        else if (maf < 0.05) b = 2;
        else if (maf <= 0.5) b = 3;
        else continue;
        const rank = (seen[b] += 1);
        if (rank === nextTarget[b]) {
          const pos = cursor[b];
          sampledPvals[b][pos] = sortedPvals[i];
          const nextPos = pos + 1;
          cursor[b] = nextPos;
          nextTarget[b] = nextPos < targetRanks[b].length ? targetRanks[b][nextPos] : -1;
          remainingSamples -= 1;
          if (remainingSamples === 0) break;
        }
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        const maf = mafOfSortedPvals[i];
        if (!Number.isFinite(maf)) continue;
        for (let b = 0; b < bandCount; b += 1) {
          const inside = QQ_STRATA_INCLUDE_MAX[b]
            ? maf >= QQ_STRATA_MIN[b] && maf <= QQ_STRATA_MAX[b]
            : maf >= QQ_STRATA_MIN[b] && maf < QQ_STRATA_MAX[b];
          if (!inside) continue;
          const rank = (seen[b] += 1);
          const pos = cursor[b];
          if (pos < targetRanks[b].length && rank === targetRanks[b][pos]) {
            sampledPvals[b][pos] = sortedPvals[i];
            cursor[b] = pos + 1;
            remainingSamples -= 1;
          }
          if (QQ_STRATA_DISJOINT) break;
        }
        if (remainingSamples === 0) break;
      }
    }
  }

  const strata: QqSourceStratum[] = QQ_MAF_STRATA.map((band, b) => ({
    min: band.min,
    max: band.max,
    includeMax: band.include_max,
    count: stratumCounts[b],
    points: pointsFromSampled(targetRanks[b], sampledPvals[b], stratumCounts[b]),
  }));

  return {
    confidence,
    maxPoints,
    algorithmVersion: plotContract.qq_algorithm_version,
    overall: { count: n, points: pointsFromSampled(overallRanks, overallPvals, n) },
    strata,
  };
}

/**
 * The QQ source, with every stratum carrying its OWN null.
 *
 * This is the property PheWeb's own `qq/*.json` cannot supply: it ships one
 * SHARED `ci` band for the whole file, while the chart draws a per-rank
 * interval per series. A stratum's expected quantiles and its Beta interval are
 * both functions of that stratum's own record count, so a `[0, 0.005)` band with
 * 600k rows and an `[0.05, 0.5]` band with 900k rows have genuinely different
 * nulls, and sharing one band between them understates the smaller one.
 *
 * The rank selection and order-statistic interval math are imported from
 * `qq-artifact-contract.mjs` (400 log-sampled ranks and a Beta 95% band, per
 * `qq_algorithm_version`).
 */
export function qqSourceFrom(
  scan: QqCapableScan,
  meta: { releaseId: string; genomeBuild: string; trait: string; ancestry: string },
): QqSourceDto {
  const confidence = plotContract.qq.confidence;
  const maxPoints = plotContract.qq.max_points;
  const algorithmVersion = plotContract.qq_algorithm_version;

  const sample =
    scan.qqSample
    && scan.qqSample.confidence === confidence
    && scan.qqSample.maxPoints === maxPoints
    && scan.qqSample.algorithmVersion === algorithmVersion
    && scan.qqSample.overall.count === scan.total
      ? scan.qqSample
      : "sortedPvals" in scan && "mafOfSortedPvals" in scan
        ? buildQqSample(scan.sortedPvals, scan.mafOfSortedPvals)
        : (() => {
            throw new TypeError("QQ scan requires pre-sampled QQ curves or raw sorted p-values");
          })();

  return {
    recordUnit: "association_records" as const,
    releaseId: meta.releaseId,
    genomeBuild: meta.genomeBuild,
    trait: meta.trait,
    ancestry: meta.ancestry,
    confidence,
    algorithmVersion,
    counts: { testedVariants: scan.total, autosomalVariants: scan.autosomalCount },
    lambda: {
      computed: computedLambda(scan.medianAutosomalPval),
      // PheWeb's `gc_lambda_hundred` is the 0.01 quantile, not the median, so it
      // is NOT a reported lambda for this slot. Nothing in the drop supplies one.
      reported: null,
      medianAutosomalPValue: scan.medianAutosomalPval,
    },
    overall: sample.overall,
    strata: sample.strata,
  };
}
