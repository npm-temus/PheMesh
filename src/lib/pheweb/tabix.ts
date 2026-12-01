import "server-only";

import { sourceAf, sourceMaf } from "@/lib/association-filters/frequency";
import { publicDatasetContext } from "./dataset-context";
import { publicSeriesRegion, publicSeriesVariant } from "./public-adapter";

import fs from "node:fs";
import { TabixIndexedFile } from "@gmod/tabix";

import { normalizeChrom, type Ancestry } from "@/lib/constants";
import { canonicalVariantId, type ParsedVariant } from "@/lib/variants";
import { consequenceAnnotation } from "@/lib/consequences";
import { seriesColumns, splitLabels, type SeriesColumns, type ExtraAssociationField } from "./series-columns";
import { matrixColumns, type MatrixColumns } from "./matrix-columns";

import { phenocodeFor } from "./catalog";
import * as phewebPaths from "./paths";
import { recordLocalFileReceipt } from "./provenance";

/**
 * Random access into the BGZF association files.
 *
 * Both `pheno_gz/<phenocode>.gz` and `matrix.tsv.gz` are BGZF with a `.tbi`, so
 * a locus or a region is a seek rather than a scan. Measured on this drop: a
 * point lookup in the 639 MB matrix returns all 40 series in ONE seek, and a
 * 500 kb region out of a 2.4M-row series file takes 12 ms.
 *
 * `@gmod/tabix` is used rather than shelling out, because no `tabix` binary is
 * on the deployment image. Its `getLines` window is 0-based half-open, while
 * every position in this app is 1-based, so a single position P is the window
 * [P-1, P).
 */

const PINNED = Symbol.for("pheweb.tabix");
type Indexed = InstanceType<typeof TabixIndexedFile>;
type ReaderStore = {
  series: Map<string, Indexed>;
  matrix?: Indexed;
  readerSources: WeakMap<Indexed, string>;
  columnCache: WeakMap<Indexed, Promise<SeriesColumns>>;
  matrixColumnCache: WeakMap<Indexed, Promise<MatrixColumns>>;
};
type PinnedGlobal = typeof globalThis & {
  [PINNED]?: Partial<ReaderStore> & { series: Map<string, Indexed>; matrix?: Indexed };
};

function store(): ReaderStore {
  const scope = globalThis as PinnedGlobal;
  const pinned = scope[PINNED];
  if (pinned) {
    pinned.readerSources ??= new WeakMap<Indexed, string>();
    pinned.columnCache ??= new WeakMap<Indexed, Promise<SeriesColumns>>();
    pinned.matrixColumnCache ??= new WeakMap<Indexed, Promise<MatrixColumns>>();
    return pinned as ReaderStore;
  }
  const created: ReaderStore = {
    series: new Map<string, Indexed>(),
    readerSources: new WeakMap<Indexed, string>(),
    columnCache: new WeakMap<Indexed, Promise<SeriesColumns>>(),
    matrixColumnCache: new WeakMap<Indexed, Promise<MatrixColumns>>(),
  };
  scope[PINNED] = created;
  return created;
}

/**
 * How many series readers stay open at once.
 *
 * Each reader permanently retains its decompressed `.tbi` -- measured at
 * 2,703,901 bytes on this drop -- plus, once warmed, a five-chromosome LRU of
 * materialised index graph. Nothing used to release them: the map was keyed by
 * phenocode and grew for the life of the process, so the ceiling was the size
 * of the catalog. That is ~103 MB across today's 40 series, but the target is
 * 10,000 phenotypes x 4 ancestries, where the same code retains ~103 GB.
 *
 * Eight covers the widest thing one reader does in a sitting -- two traits
 * across all four strata -- for a ~21 MB floor. `MAX_CACHED_SCANS` in
 * `./plots.ts` bounds the much heavier scan cache the same way.
 */
const MAX_SERIES_READERS = 8;
/**
 * Nominal decompressed retention per reader (eight series plus one matrix).
 * The library may retain its largest entry and in-flight chunks above this;
 * this does not bound process RSS. Existing idle cleanup still applies.
 */
export const TABIX_CHUNK_CACHE_BYTES = 16 * 1024 * 1024;

function optionalPathsExport<K extends keyof typeof phewebPaths>(name: K): (typeof phewebPaths)[K] | undefined {
  try {
    return phewebPaths[name];
  } catch {
    return undefined;
  }
}

function noValidReleaseError(message: string): Error {
  const Ctor = optionalPathsExport("NoValidReleaseError");
  if (typeof Ctor === "function") {
    return new Ctor(message);
  }
  return Object.assign(new Error(message), {
    name: "NoValidReleaseError",
    code: "NO_VALID_RELEASE",
  });
}

function statSeriesFile(phenocode: string, file: string, label: string): fs.Stats {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw noValidReleaseError(`Series ${phenocode} is missing its ${label}.`);
  }
  if (!stat.isFile()) {
    throw noValidReleaseError(`Series ${phenocode}'s ${label} is not a regular file.`);
  }
  return stat;
}

function statStamp(stat: fs.Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

/**
 * `existing` while both files are still the versions it was opened on; otherwise a new reader, after
 * dropping the old one's chunks. A reused reader also gets the current chunk budget, which an object
 * kept across a hot reload may lack.
 */
function reuseOrOpen(
  readerSources: WeakMap<Indexed, string>, existing: Indexed | undefined,
  data: string, dataStat: fs.Stats, index: string, indexStat: fs.Stats,
): { reader: Indexed; reused: boolean } {
  const source = `${data}\0${statStamp(dataStat)}\0${index}\0${statStamp(indexStat)}`;
  if (existing && readerSources.get(existing) === source) {
    if (existing.chunkCache && existing.chunkCache.maxSize !== TABIX_CHUNK_CACHE_BYTES) existing.chunkCache.maxSize = TABIX_CHUNK_CACHE_BYTES;
    return { reader: existing, reused: true };
  }
  // A replaced source needs a new index/header reader, including new columns.
  existing?.clearChunkCache();
  const reader = new TabixIndexedFile({ path: data, tbiPath: index, chunkCacheSize: TABIX_CHUNK_CACHE_BYTES });
  readerSources.set(reader, source);
  return { reader, reused: false };
}

function seriesReader(phenocode: string): Indexed {
  const current = store();
  const cache = current.series;
  // Use `seriesFiles` directly when available so `data` and `index` are each
  // stat'd once per seek instead of twice (falling back to `assertSeriesReadable`
  // when unit tests mock `./paths` with only `assertSeriesReadable`).
  const resolveSeriesFiles = optionalPathsExport("seriesFiles");
  const { data, index } = typeof resolveSeriesFiles === "function"
    ? resolveSeriesFiles(phenocode)
    : phewebPaths.assertSeriesReadable(phenocode);
  const dataStat = statSeriesFile(phenocode, data, "association file");
  const indexStat = statSeriesFile(phenocode, index, "tabix index");
  recordLocalFileReceipt(data);
  recordLocalFileReceipt(index);
  const { reader, reused } = reuseOrOpen(current.readerSources, cache.get(phenocode), data, dataStat, index, indexStat);
  if (reused) {
    // Refresh recency: Map preserves insertion order, so re-inserting moves this
    // to the end and the eviction below takes the genuinely oldest reader.
    cache.delete(phenocode);
    cache.set(phenocode, reader);
    return reader;
  }
  cache.set(phenocode, reader);
  while (cache.size > MAX_SERIES_READERS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = cache.get(oldest);
    cache.delete(oldest);
    /* Drop the decompressed chunks now rather than waiting out
       `chunkCacheIdleTimeoutMs`; this is the "consumer that knows it is
       finished" case the library documents `clearChunkCache` for. The file
       descriptor needs nothing: generic-filehandle2 closes it after 30 s idle,
       and an in-flight `getLines` holds its own reference to the reader until
       it resolves, so eviction never pulls the file out from under a read. */
    evicted?.clearChunkCache();
  }
  return reader;
}

function matrixReader(): Indexed {
  const cache = store();
  const paths = phewebPaths.getPhewebPaths();
  recordLocalFileReceipt(paths.matrix);
  recordLocalFileReceipt(paths.matrixIndex);
  const matrixStat = fs.statSync(paths.matrix);
  const indexStat = fs.statSync(paths.matrixIndex);
  const { reader } = reuseOrOpen(cache.readerSources, cache.matrix, paths.matrix, matrixStat, paths.matrixIndex, indexStat);
  cache.matrix = reader;
  return reader;
}

/** One association row of a `pheno_gz` file. */
export interface SeriesRow {
  /** Original model/test label where supplied (for example ADD or ADD-CONDTL). */
  readonly sourceTest?: string | null;
  readonly variantId: string;
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  readonly rsids: readonly string[];
  readonly nearestGenes: readonly string[];
  readonly geneName?: string | null;
  readonly consequence: string | null;
  readonly pval: number;
  readonly beta: number | null;
  readonly se: number | null;
  readonly af: number | null;
  readonly maf: number | null;
  readonly numSamples?: number | null;
  /** PheWeb2's per-association count, distinct from legacy num_samples. */
  readonly nSamples?: number | null;
  readonly impQuality?: number | null;
  readonly extraStats?: Readonly<Partial<Record<ExtraAssociationField, number | null>>>;
}

export class InvalidSourceNumber extends TypeError {
  readonly code = "SOURCE_INVALID";
  constructor(message = "Association numeric fields must contain finite decimal or scientific numbers.") { super(message); }
}
const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const NULL_NUMBERS = new Set(["", ".", "NA", "N/A", "n/a", "nan", "-nan", "NaN", "-NaN", "null", "NULL"]);
function sourceNumber(raw: string): number {
  if (!DECIMAL_NUMBER.test(raw)) throw new InvalidSourceNumber();
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new InvalidSourceNumber();
  return value;
}
function num(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const text = raw.trim();
  return NULL_NUMBERS.has(text) ? null : sourceNumber(text);
}

function positiveSe(raw: string | undefined): number | null {
  const value = num(raw);
  if (value !== null && value < 0) {
    throw new InvalidSourceNumber("Association standard error must be nonnegative.");
  }
  return value !== null && value > 0 ? value : null;
}

function validPval(raw: string | undefined): number | null {
  const value = num(raw);
  if (value !== null && (value < 0 || value > 1)) {
    throw new InvalidSourceNumber("Association p-value must be between 0 and 1.");
  }
  return value;
}

const NULL_SAMPLE_COUNTS = new Set(["", ".", "NA", "N/A", "n/a", "null", "NULL"]);

function sampleCount(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const text = raw.trim();
  if (NULL_SAMPLE_COUNTS.has(text)) return null;
  const value = sourceNumber(text);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InvalidSourceNumber("Association sample counts must be missing or nonnegative safe integers.");
  }
  return value;
}

/**
 * A reader's column layout, parsed from its header once. PheWeb writes an uncommented header,
 * which tabix records as a skipped line, so that is read only when no commented header line matches.
 * A failed read is forgotten, so the next request retries it.
 */
function headerColumns<T>(
  reader: Indexed, cache: WeakMap<Indexed, Promise<T>>,
  isHeader: (names: readonly string[]) => boolean, parse: (header: string) => T,
): Promise<T> {
  const existing = cache.get(reader);
  if (existing) return existing;
  const pending = (async () => {
    const commented = (await reader.getHeader()).trim().split("\n");
    const isColumnHeader = (line: string) => isHeader(line.replace(/^#/, "").split("\t"));
    const header = commented.find(isColumnHeader)
      ?? (await reader.getSkippedLines()).find(isColumnHeader);
    return parse(header ?? "");
  })().catch((error) => {
    cache.delete(reader);
    throw error;
  });
  cache.set(reader, pending);
  return pending;
}

function columnsFor(reader: Indexed): Promise<SeriesColumns> {
  return headerColumns(reader, store().columnCache, (names) => names.includes("pval"), seriesColumns);
}

function parseSeriesLine(line: string, columns: SeriesColumns): SeriesRow | null {
  const f = line.split("\t");
  const pos = num(f[columns.pos]);
  const pval = validPval(f[columns.pval]);
  if (pos === null || !Number.isSafeInteger(pos) || pos < 1 || pval === null) return null;
  const rawChrom = f[columns.chrom]?.trim();
  const ref = f[columns.ref]?.trim().toUpperCase();
  const alt = f[columns.alt]?.trim().toUpperCase();
  if (!rawChrom || !ref || !alt) return null;
  const chrom = normalizeChrom(rawChrom);
  const af = sourceAf(f[columns.af]);
  return {
    variantId: canonicalVariantId({ chrom, pos, ref, alt }),
    chrom,
    pos,
    ref,
    alt,
    rsids: splitLabels(f[columns.rsids]),
    nearestGenes: splitLabels(f[columns.nearestGenes]),
    ...(columns.geneName >= 0 ? { geneName: consequenceAnnotation(f[columns.geneName]) } : {}),
    consequence: consequenceAnnotation(f[columns.consequence]),
    pval,
    beta: num(f[columns.beta]),
    se: positiveSe(f[columns.se]),
    af,
    maf: sourceMaf(f[columns.maf]),
    ...(columns.numSamples >= 0 ? { numSamples: sampleCount(f[columns.numSamples]) } : {}),
    ...(columns.nSamples >= 0 ? { nSamples: sampleCount(f[columns.nSamples]) } : {}),
    ...(columns.sourceTest >= 0 ? { sourceTest: f[columns.sourceTest] ?? null } : {}),
    ...(columns.impQuality >= 0 ? { impQuality: num(f[columns.impQuality]) } : {}),
    ...(columns.extraStats.length ? { extraStats: Object.fromEntries(columns.extraStats.map(column => [column.field, num(f[column.index])])) } : {}),
  };
}

export class SeriesRowLimitError extends Error {
  readonly code = "REGION_ROW_LIMIT";
  constructor(readonly limit: number) {
    super("The association region exceeds its row limit.");
  }
}

async function readLines(
  reader: Indexed, chrom: string, start: number, end: number, maxRows?: number,
): Promise<string[]> {
  if (maxRows !== undefined && (!Number.isSafeInteger(maxRows) || maxRows < 0)) throw new TypeError("Invalid region row limit");
  const lines: string[] = [];
  await reader.getLines(chrom, start, end, (line: string) => {
    if (maxRows !== undefined && lines.length >= maxRows) throw new SeriesRowLimitError(maxRows);
    lines.push(line);
  });
  return lines;
}

/**
 * Every association row of one series in `chrom:start-end`, 1-based inclusive.
 *
 * The caller enforces the span ceiling; this does not, because a limit is the
 * caller's policy and does not belong in a reader.
 */
export async function seriesRegion(
  trait: string, ancestry: Ancestry, chrom: string, start: number, end: number,
  options: { maxRows?: number; signal?: AbortSignal } = {},
): Promise<SeriesRow[] | null> {
  const selected = publicDatasetContext();
  if (selected) return publicSeriesRegion(selected, trait, ancestry, chrom, start, end, options.signal);
  const phenocode = phenocodeFor(trait, ancestry);
  if (phenocode === null) return null;
  const reader = seriesReader(phenocode);
  const [lines, columns] = await Promise.all([
    readLines(reader, chrom, Math.max(0, start - 1), end, options.maxRows), columnsFor(reader),
  ]);
  const rows: SeriesRow[] = [];
  for (const line of lines) {
    const row = parseSeriesLine(line, columns);
    if (row !== null) rows.push(row);
  }
  return rows;
}

/** One variant in one series, or null when that series never tested it. */
export async function seriesVariant(
  trait: string, ancestry: Ancestry, variant: ParsedVariant,
): Promise<SeriesRow | null> {
  const selected = publicDatasetContext();
  if (selected) return publicSeriesVariant(selected, trait, ancestry, variant);
  const phenocode = phenocodeFor(trait, ancestry);
  if (phenocode === null) return null;
  const reader = seriesReader(phenocode);
  const [lines, columns] = await Promise.all([
    readLines(reader, variant.chrom, variant.pos - 1, variant.pos), columnsFor(reader),
  ]);
  const targetRef = variant.ref.toUpperCase();
  const targetAlt = variant.alt.toUpperCase();
  for (const line of lines) {
    const row = parseSeriesLine(line, columns);
    // A position can carry several alleles; match the whole natural key.
    if (row && row.pos === variant.pos && row.ref === targetRef && row.alt === targetAlt) {
      return row;
    }
  }
  return null;
}

export interface PhewasCell {
  readonly phenocode: string;
  readonly pval: number;
  readonly beta: number | null;
  readonly se: number | null;
  readonly af: number | null;
  readonly maf: number | null;
  readonly numSamples: number | null;
  readonly nSamples?: number | null;
  readonly sourceTest?: string | null;
  readonly impQuality?: number | null;
  readonly extraStats?: Readonly<Partial<Record<ExtraAssociationField, number | null>>>;
}

export interface PhewasHit {
  readonly variantId: string;
  readonly chrom: string;
  readonly pos: number;
  readonly ref: string;
  readonly alt: string;
  readonly rsids: readonly string[];
  readonly nearestGenes: readonly string[];
  readonly geneName: string | null;
  readonly consequence: string | null;
  /** Only the series that TESTED this variant. */
  readonly cells: readonly PhewasCell[];
  /** Series present in the matrix but with no value here -- not tested. */
  readonly untestedPhenocodes: readonly string[];
}

function matrixColumnsFor(reader: Indexed): Promise<MatrixColumns> {
  return headerColumns(reader, store().matrixColumnCache, (names) => names.some((name) => name.startsWith("pval@")), matrixColumns);
}

/**
 * Reads every series' result for one variant in a single Tabix seek into `matrix.tsv.gz`.
 *
 * An untested stratum is encoded as an EMPTY string rather than zero or null,
 * keeping "not tested in this stratum" distinct from "tested, no result".
 */
export async function variantPhewas(variant: ParsedVariant): Promise<PhewasHit | null> {
  const reader = matrixReader();
  const [columns, lines] = await Promise.all([
    matrixColumnsFor(reader), readLines(reader, variant.chrom, variant.pos - 1, variant.pos),
  ]);
  const targetChrom = normalizeChrom(variant.chrom);
  const targetRef = variant.ref.toUpperCase();
  const targetAlt = variant.alt.toUpperCase();
  for (const line of lines) {
    const f = line.split("\t");
    if (f.length !== columns.length) throw new InvalidSourceNumber("Matrix row does not match its header width");
    const rawChrom = f[columns.chrom]?.trim();
    const chrom = rawChrom ? normalizeChrom(rawChrom) : "";
    const pos = num(f[columns.pos]);
    const ref = f[columns.ref]?.trim().toUpperCase() ?? "";
    const alt = f[columns.alt]?.trim().toUpperCase() ?? "";
    if (
      pos === null ||
      !Number.isSafeInteger(pos) ||
      pos < 1 ||
      !ref ||
      !alt ||
      chrom !== targetChrom ||
      pos !== variant.pos ||
      ref !== targetRef ||
      alt !== targetAlt
    ) continue;

    const cells: PhewasCell[] = [];
    const untested: string[] = [];
    for (const series of columns.series) {
      const pval = validPval(f[series.pval]);
      if (pval === null) {
        untested.push(series.phenocode);
        continue;
      }
      const af = sourceAf(f[series.af]);
      const nSamples = series.nSamples >= 0 ? series.nSamples : columns.nSamples;
      const sourceTest = series.sourceTest >= 0 ? series.sourceTest : columns.sourceTest;
      const impQuality = series.impQuality >= 0 ? series.impQuality : columns.impQuality;
      cells.push({
        phenocode: series.phenocode,
        pval,
        beta: num(f[series.beta]),
        se: positiveSe(f[series.se]),
        af,
        maf: sourceMaf(f[series.maf]),
        numSamples: sampleCount(f[series.numSamples]) ?? sampleCount(f[columns.numSamples]),
        ...(nSamples >= 0 ? { nSamples: sampleCount(f[nSamples]) } : {}),
        ...(sourceTest >= 0 ? { sourceTest: f[sourceTest] ?? null } : {}),
        ...(impQuality >= 0 ? { impQuality: num(f[impQuality]) } : {}),
        ...(series.extraStats.length ? { extraStats: Object.fromEntries(series.extraStats.map(column => [column.field, num(f[column.index])])) } : {}),
      });
    }
    return {
      variantId: canonicalVariantId({ chrom, pos, ref, alt }),
      chrom,
      pos,
      ref,
      alt,
      rsids: splitLabels(f[columns.rsids]),
      nearestGenes: splitLabels(f[columns.nearestGenes]),
      geneName: consequenceAnnotation(f[columns.geneName]),
      consequence: consequenceAnnotation(f[columns.consequence]),
      cells,
      untestedPhenocodes: untested,
    };
  }
  return null;
}

/** Identity-only lookup for PheWeb2's chromosome/position/allele-prefix autocomplete. */
export async function matrixVariantSuggestions(
  chrom: string, pos: number, cpraPrefix: string, limit = 25,
): Promise<Array<{ variant: ParsedVariant; rsids: readonly string[] }>> {
  if (!Number.isSafeInteger(pos) || pos < 1 || limit < 1) return [];
  const reader = matrixReader();
  const columns = await matrixColumnsFor(reader);
  const targetChrom = normalizeChrom(chrom);
  const found: Array<{ variant: ParsedVariant; rsids: readonly string[] }> = [];
  await reader.getLines(chrom, pos - 1, pos, (line: string) => {
    if (found.length >= Math.min(25, limit)) return;
    const fields = line.split("\t");
    if (fields.length !== columns.length) throw new InvalidSourceNumber("Matrix row does not match its header width");
    const rowChrom = normalizeChrom(fields[columns.chrom]?.trim() ?? "");
    const rowPos = num(fields[columns.pos]);
    const ref = fields[columns.ref]?.trim().toUpperCase() ?? "";
    const alt = fields[columns.alt]?.trim().toUpperCase() ?? "";
    if (
      rowPos === null ||
      !Number.isSafeInteger(rowPos) ||
      rowPos < 1 ||
      !ref ||
      !alt ||
      rowChrom !== targetChrom ||
      rowPos !== pos
    ) return;
    const variant = { chrom: rowChrom, pos: rowPos, ref, alt };
    if (!`${targetChrom}-${pos}-${variant.ref}-${variant.alt}`.startsWith(cpraPrefix)) return;
    found.push({ variant, rsids: splitLabels(fields[columns.rsids]) });
  });
  return found;
}

/**
 * The focus-variant evidence the Manhattan rail shows, in the shape the
 * workspace already expects.
 *
 * Consequences come from the optional series annotation column. There is no
 * association identity: PheWeb supplies one row per (variant, series).
 */
export type SeriesVariantEvidenceResult =
  | { status: "ready"; data: {
      variant_id: string; chrom: string; pos: number; ref: string; alt: string;
      pval: number; beta: number | null; se: number | null; af: number | null;
      maf: number | null; gene_name: string | null; consequence: string | null;
    } }
  | { status: "unavailable"; code: "variant_not_found" | "series_missing" };

export async function seriesVariantEvidence(
  trait: string, ancestry: Ancestry, variant: ParsedVariant,
): Promise<SeriesVariantEvidenceResult> {
  if (phenocodeFor(trait, ancestry) === null) {
    return { status: "unavailable", code: "series_missing" };
  }
  const row = await seriesVariant(trait, ancestry, variant);
  if (row === null) return { status: "unavailable", code: "variant_not_found" };
  return {
    status: "ready",
    data: {
      variant_id: row.variantId,
      chrom: row.chrom,
      pos: row.pos,
      ref: row.ref,
      alt: row.alt,
      pval: row.pval,
      beta: row.beta,
      se: row.se,
      af: row.af,
      maf: row.maf,
      // PheWeb's NEAREST gene, and only the first when it names several.
      gene_name: row.nearestGenes[0] ?? null,
      consequence: row.consequence,
    },
  };
}
