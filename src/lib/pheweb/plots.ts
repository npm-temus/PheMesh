import "server-only";
import { publicDatasetContext } from "./dataset-context";
import { publicFilteredManhattan } from "./public-adapter";

import type {
  FilteredManhattanSourceDto, FilteredSelection,
} from "@/lib/plots/source-contracts";
import { parseAfFilterPreset } from "@/lib/association-filters/presets";
import { validAfBounds, type AfBounds } from "@/lib/association-filters/frequency";
import type { QqSourceDto } from "@/lib/plots/source-contracts";
import { GENOME_BUILD, type Ancestry } from "@/lib/constants";
import plotContract from "@/lib/plots/contracts/plot-contract.json";
import type { ConsequenceCategory } from "@/lib/consequences";

import { getCatalog, phenocodeFor } from "./catalog";
import { assertSeriesReadable } from "./paths";
import { manhattanCacheKey, persistentManhattanScan, persistentQqScan, persistentScan, qqCacheKey, scanCacheKey } from "./scan-cache";
import {
  manhattanSourceFrom, qqSourceFrom, scanManhattanSeries, scanQqSeries, scanSeries,
  type CompactQqScan, type ManhattanScan, type QqCapableScan, type SeriesScan,
} from "./series-scan";

import { sharedSeriesScan } from "./scan-scheduler";
import { checkScanAbort, type ScanOptions } from "./scan-errors";
import { recordLocalFileReceipt } from "./provenance";

/**
 * How one cached scan format is keyed, computed and persisted. Each loader below passes its own three
 * functions on every call instead of reading them from a module-level table, so a test that mocks only
 * one format's functions (test/pheweb-scan-dedup.test.ts) can still import this module.
 */
interface ScanFormat<T extends ManhattanScan> {
  readonly cacheKey: typeof scanCacheKey;
  readonly scan: (phenocode: string, afBounds: AfBounds | undefined, consequenceCategory: ConsequenceCategory, options: ScanOptions) => Promise<T>;
  readonly persist: (
    key: string, phenocode: string, compute: () => Promise<T>, directory: undefined,
    options: ScanOptions & { expected: { consequenceCategory: ConsequenceCategory } },
  ) => Promise<T>;
}

/**
 * One series' scan in one format, shared through the scan scheduler. Base and consequence scans go
 * through the persistent cache; custom AF ranges stay memory-only.
 */
async function loadScan<T extends ManhattanScan>(
  { cacheKey, scan, persist }: ScanFormat<T>, phenocode: string, afBounds: AfBounds | undefined,
  consequenceCategory: ConsequenceCategory, options: ScanOptions,
): Promise<T> {
  checkScanAbort(options);
  if (afBounds && !validAfBounds(afBounds)) throw new TypeError("Invalid AF bounds");
  const { data } = assertSeriesReadable(phenocode);
  recordLocalFileReceipt(data);
  const key = await cacheKey(data, getCatalog().releaseId, afBounds, consequenceCategory);
  checkScanAbort(options);
  return sharedSeriesScan(key, jobOptions => afBounds
    ? scan(phenocode, afBounds, consequenceCategory, jobOptions)
    : persist(key, phenocode, () => scan(phenocode, undefined, consequenceCategory, jobOptions), undefined, { ...jobOptions, expected: { consequenceCategory } }), options);
}

// Plain functions, not `async`: each returns loadScan's own promise, so callers see the same settle timing
// as before (an async wrapper would add a promise-adoption step).
export function getSeriesScan(phenocode: string, afBounds?: AfBounds, consequenceCategory: ConsequenceCategory = "all", options: ScanOptions = {}): Promise<SeriesScan> {
  return loadScan({ cacheKey: scanCacheKey, scan: scanSeries, persist: persistentScan }, phenocode, afBounds, consequenceCategory, options);
}

/** Exact plot preparation, without the per-row QQ arrays or their synchronous sort. */
export function getManhattanScan(phenocode: string, afBounds?: AfBounds, consequenceCategory: ConsequenceCategory = "all", options: ScanOptions = {}): Promise<ManhattanScan> {
  return loadScan({ cacheKey: manhattanCacheKey, scan: scanManhattanSeries, persist: persistentManhattanScan }, phenocode, afBounds, consequenceCategory, options);
}

/** Compact pre-sampled QQ scan (<2 MB cached instead of up to 186 MB of raw Float64Arrays). */
export function getQqScan(phenocode: string, afBounds?: AfBounds, consequenceCategory: ConsequenceCategory = "all", options: ScanOptions = {}): Promise<CompactQqScan> {
  return loadScan({ cacheKey: qqCacheKey, scan: scanQqSeries, persist: persistentQqScan }, phenocode, afBounds, consequenceCategory, options);
}

/**
 * A filtered source is a pure function of its two scans and the selection, so it is reused for as
 * long as the scheduler keeps those scans: a page, its export and a comparison then share one
 * object (and one snapshot digest) instead of rebuilding and rehashing it. Like the scans and the
 * public-source payloads, it is shared between requests and must not be mutated.
 */
const filteredSources = new WeakMap<ManhattanScan, WeakMap<ManhattanScan, Map<string, FilteredManhattanSourceDto>>>();
/**
 * A QQ source is a pure function of its scan and release/series metadata, so reusing it for the
 * lifetime of the cached scan lets pages and exports share one object (and one snapshot digest).
 */
const qqSources = new WeakMap<QqCapableScan, Map<string, QqSourceDto>>();

function metaFor(trait: string, ancestry: Ancestry) {
  return {
    releaseId: getCatalog().releaseId,
    genomeBuild: GENOME_BUILD,
    trait,
    ancestry,
  };
}

/**
 * The filtered-Manhattan source for one series and one preset.
 *
 * Returns null when the (trait, ancestry) pair names no series, which the
 * caller reports as `series_missing` rather than as an error: a trait analysed
 * in three of four strata is missing data, not a fault.
 */
export async function filteredManhattanSource(
  trait: string, ancestry: Ancestry, preset: string,
  consequenceCategory: ConsequenceCategory = "all", options: ScanOptions = {},
): Promise<FilteredManhattanSourceDto | null> {
  const selected = publicDatasetContext();
  if (selected) {
    return options.signal
      ? publicFilteredManhattan(selected, trait, ancestry, preset, consequenceCategory, options.signal)
      : publicFilteredManhattan(selected, trait, ancestry, preset, consequenceCategory);
  }
  const definition = parseAfFilterPreset(preset);
  if (!definition) throw new TypeError(`Unsupported filtered Manhattan preset ${preset}`);
  const phenocode = phenocodeFor(trait, ancestry);
  if (phenocode === null) return null;
  const bounds = definition.afBand === "custom"
    ? { min: definition.afMin!, max: definition.afMax! } : undefined;
  const scan = await getManhattanScan(phenocode, undefined, "all", options);
  const consequenceAvailable = scan.annotatedVariants > 0;
  if (consequenceCategory !== "all" && !consequenceAvailable) {
    throw Object.assign(new Error("Consequence annotations unavailable"), {
      code: "CONSEQUENCE_ANNOTATIONS_UNAVAILABLE",
    });
  }
  const eligibleScan = bounds === undefined && consequenceCategory === "all"
    ? scan
    : await getManhattanScan(phenocode, bounds, consequenceCategory, options);
  const meta = metaFor(trait, ancestry);
  const memoKey = JSON.stringify([meta.releaseId, trait, ancestry, definition.id, consequenceCategory]);
  const remembered = filteredSources.get(eligibleScan)?.get(scan)?.get(memoKey);
  if (remembered) return remembered;
  const manhattan = manhattanSourceFrom(
    eligibleScan,
    { ...meta, chromosomes: plotContract.chromosomes },
    definition.id,
    consequenceCategory,
  );

  /* The nine counts the caption reads. They describe the WHOLE series against
     the preset, so they are computed from the scan's own totals rather than
     from the filtered source — `eligibleVariants` and `sourceVariants` are
     different numbers and the caption states both. */
  const eligibleVariants = manhattan.counts.testedVariants;
  const eligibleNullAf = definition.afBand === "all"
    ? eligibleScan.densityBins.reduce((sum, bin) => sum + (
      bin.afBand === null && (definition.variantClass === "all" || definition.variantClass === bin.variantClass)
        ? bin.count : 0
    ), 0)
    : 0;
  const classCounts = { snv: 0, indel: 0, other: 0 };
  let sourceNullAf = 0;
  for (const bin of scan.densityBins) {
    if (bin.variantClass === "snv") classCounts.snv += bin.count;
    else if (bin.variantClass === "indel") classCounts.indel += bin.count;
    else classCounts.other += bin.count;
    if (bin.afBand === null) sourceNullAf += bin.count;
  }
  // The bins hold every row INCLUDING the ones later drawn individually, so the
  // class totals above are already whole-series figures.

  const filter: FilteredSelection = {
    frequencyBasis: "source_af",
    preset: definition.id,
    variantClass: definition.variantClass,
    consequenceCategory,
    consequenceAvailable,
    afBand: {
      id: definition.afBand,
      min: definition.afMin,
      max: definition.afMax,
      includeMax: definition.includeMax,
    },
    // Every row in this drop carries an AF, so no row is excluded for a null
    // MAF. The policy is still stated rather than assumed.
    nullAfPolicy: definition.afBand === "all" ? "included" : "excluded",
    counts: {
      sourceVariants: scan.total,
      eligibleVariants,
      excludedVariants: scan.total - eligibleVariants,
      eligibleDistinctLoci: eligibleVariants,
      snvVariants: classCounts.snv,
      indelVariants: classCounts.indel,
      otherVariants: classCounts.other,
      sourceNullAfVariants: sourceNullAf,
      eligibleNullAfVariants: eligibleNullAf,
    },
  };

  const source: FilteredManhattanSourceDto = {
    manhattan,
    filter,
    algorithmVersion: "source-af-presets-v1",
  };
  let byScan = filteredSources.get(eligibleScan);
  if (!byScan) filteredSources.set(eligibleScan, byScan = new WeakMap());
  let byKey = byScan.get(scan);
  if (!byKey) byScan.set(scan, byKey = new Map());
  byKey.set(memoKey, source);
  return source;
}

/** The QQ source for one series. */
export async function qqSource(
  trait: string, ancestry: Ancestry, options: ScanOptions = {},
): Promise<QqSourceDto | null> {
  const phenocode = phenocodeFor(trait, ancestry);
  if (phenocode === null) return null;
  const scan = await getQqScan(phenocode, undefined, "all", options);
  const meta = metaFor(trait, ancestry);
  const memoKey = JSON.stringify([meta.releaseId, trait, ancestry]);
  const remembered = qqSources.get(scan)?.get(memoKey);
  if (remembered) return remembered;
  const source = qqSourceFrom(scan, meta);
  let byKey = qqSources.get(scan);
  if (!byKey) qqSources.set(scan, byKey = new Map());
  byKey.set(memoKey, source);
  return source;
}
