import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { slugifyAncestry } from "@/lib/ancestry";
import { parseDecodedVariantId } from "@/lib/variants";
import { negLog10 } from "@/lib/constants";
import { sourceAf } from "@/lib/association-filters/frequency";
import { getCatalog, type PhewebSeries } from "./catalog";
import { getPhewebPaths, precomputedPlotFiles } from "./paths";
import { recordLocalFileReceipt } from "./provenance";
import { geneByName, resolveGene } from "./genes";
import { searchAutocomplete } from "./autocomplete";
import { getLocalDataset } from "./local-dataset";
import { seriesRegion, variantPhewas, matrixVariantSuggestions, SeriesRowLimitError, type SeriesRow } from "./tabix";
import { createPheweb2Binner, type Pheweb2PlotRow } from "./pheweb2-binner";
import { EXTRA_ASSOCIATION_FIELDS } from "./series-columns";
import { afterStopped, rememberWithin, subscribeShared, touch } from "./shared-jobs";

export class Pheweb2ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "Pheweb2ApiError";
  }
}

export type Pheweb2ApiResult = {
  status: number;
  data: unknown;
  headers?: Record<string, string>;
};
type Options = { signal?: AbortSignal };
type JsonObject = Record<string, unknown>;
const decompress = promisify(gunzip);
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
type Entry = { data: unknown; bytes: number; etag: string };
type FileJob = { promise: Promise<Entry>; controller: AbortController; subscribers: number; stopped: Promise<void> };
type FileCache = { entries: Map<string, Entry>; pending: Map<string, FileJob>; bytes: number };
type CacheLane = { symbol: symbol; maxBytes: number; maxEntries: number; maxPending: number };
// Independent admission and LRU budgets keep filter bursts from occupying or
// evicting prepared reads. Sources are shared across all filters of a series.
const PREPARED: CacheLane = { symbol: Symbol.for("pheweb.pheweb2-api-files.v2"), maxBytes: 32 * 1024 * 1024, maxEntries: 32, maxPending: 8 };
const BEST_OF: CacheLane = { symbol: Symbol.for("pheweb.pheweb2-best-of.v2"), maxBytes: 64 * 1024 * 1024, maxEntries: 4, maxPending: 2 };
const FILTERED: CacheLane = { symbol: Symbol.for("pheweb.pheweb2-filters.v2"), maxBytes: 32 * 1024 * 1024, maxEntries: 32, maxPending: 4 };

function cache(lane: CacheLane): FileCache {
  const scope = globalThis as typeof globalThis & { [key: symbol]: FileCache };
  return scope[lane.symbol] ??= { entries: new Map(), pending: new Map(), bytes: 0 };
}

/** Clear prepared summaries, compact strongest-association sources and filters. */
export function clearPheweb2ApiCache() {
  for (const lane of [PREPARED, BEST_OF, FILTERED]) Reflect.deleteProperty(globalThis, lane.symbol);
  closeGeneDatabase();
}

const fail = (status: number, code: string, message: string): never => {
  throw new Pheweb2ApiError(status, code, message);
};
const object = (value: unknown): JsonObject => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail(422, "source_invalid", "The source does not contain the expected object.");
  return value as JsonObject;
};
const array = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) return fail(422, "source_invalid", "The source does not contain the expected list.");
  return value;
};
const numeric = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function token(value: string, label: string) {
  if (!value.length || value.length > 256 || !/^[A-Za-z0-9_.-]+$/.test(value) || value === "." || value === "..")
    fail(400, "invalid_request", `Invalid ${label}.`);
  return value;
}

function stamp(stat: Awaited<ReturnType<typeof fs.stat>>) {
  return JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
}

function subscribeFile(job: FileJob, signal?: AbortSignal): Promise<Entry> {
  return subscribeShared(job, signal, reason => job.controller.abort(reason));
}

async function sourceFingerprint(file: string) {
  let stat;
  try { stat = await fs.stat(file); }
  catch { return fail(501, "source_not_supplied", "This dataset does not supply the requested prepared artifact."); }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES)
    return fail(422, "source_invalid", "The prepared artifact is invalid or exceeds its size limit.");
  recordLocalFileReceipt(file);
  return stamp(stat);
}

async function assertSourceUnchanged(file: string, fingerprint: string) {
  let after;
  try { after = await fs.stat(file); }
  catch { return fail(409, "source_changed", "The source changed while loading. Retry the request."); }
  if (fingerprint !== stamp(after)) return fail(409, "source_changed", "The source changed while loading. Retry the request.");
}

async function sourceBuffer(file: string, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const handle = await fs.open(file, "r");
  let buffer: Buffer;
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    signal.throwIfAborted();
    for await (const chunk of handle.createReadStream({ signal, autoClose: false })) {
      bytes += chunk.length;
      if (bytes > MAX_FILE_BYTES) return fail(422, "source_invalid", "The prepared artifact exceeds its size limit.");
      chunks.push(chunk);
    }
    buffer = Buffer.concat(chunks, bytes);
  } finally { await handle.close(); }
  if (buffer[0] === 0x1f && buffer[1] === 0x8b) {
    try { buffer = await decompress(buffer, { maxOutputLength: MAX_EXPANDED_BYTES }); }
    catch { return fail(422, "source_invalid", "The compressed source artifact is invalid or exceeds its size limit."); }
  }
  signal.throwIfAborted();
  return buffer;
}

async function cachedJob(
  lane: CacheLane, key: string,
  compute: (signal: AbortSignal) => Promise<{ data: unknown; bytes?: number }>, options: Options,
): Promise<Entry> {
  options.signal?.throwIfAborted();
  const store = cache(lane);
  const remembered = touch(store.entries, key);
  if (remembered) return remembered;
  const pending = store.pending.get(key);
  if (pending) {
    if (!pending.controller.signal.aborted) return subscribeFile(pending, options.signal);
    // A fresh caller waits until cancelled work physically releases its slot.
    return afterStopped(pending.stopped, options.signal).then(() => cachedJob(lane, key, compute, options));
  }
  if (store.pending.size >= lane.maxPending) return fail(503, "service_busy", "The data service is busy. Try again shortly.");
  const controller = new AbortController();
  let stop!: () => void;
  const stopped = new Promise<void>(resolve => { stop = resolve; });
  const work = Promise.resolve().then(async () => {
    const signal = controller.signal;
    signal.throwIfAborted();
    const computed = await compute(signal);
    signal.throwIfAborted();
    const bytes = computed.bytes ?? Buffer.byteLength(JSON.stringify(computed.data));
    const entry = { data: computed.data, bytes, etag: `W/"${createHash("sha256").update(key).digest("hex")}"` };
    rememberWithin(store, store.entries, key, entry, lane.maxEntries, lane.maxBytes);
    return entry;
  }).finally(() => {
    if (store.pending.get(key) === job) store.pending.delete(key);
    stop();
  });
  const job: FileJob = { promise: work, controller, subscribers: 0, stopped };
  store.pending.set(key, job);
  void work.catch(() => {});
  return subscribeFile(job, options.signal);
}

async function cachedFile(
  file: string, tag: string, parse: (buffer: Buffer, options: Options) => unknown | Promise<unknown>, options: Options = {},
): Promise<Entry> {
  options.signal?.throwIfAborted();
  const fingerprint = await sourceFingerprint(file);
  return cachedJob(PREPARED, `${file}:${fingerprint}:${tag}`, async signal => {
    const data = await parse(await sourceBuffer(file, signal), { signal });
    signal.throwIfAborted();
    await assertSourceUnchanged(file, fingerprint);
    return { data };
  }, options);
}

function json(buffer: Buffer): unknown {
  try { return JSON.parse(buffer.toString("utf8")); }
  catch { return fail(422, "source_invalid", "The prepared artifact is not valid JSON."); }
}
const result = (data: unknown, headers?: Record<string, string>): Pheweb2ApiResult => ({ status: 200, data, headers });
const fileResult = (entry: Entry): Pheweb2ApiResult => result(entry.data, { ETag: entry.etag });

export function resolvePheweb2Series(trait: string, group?: string): PhewebSeries {
  token(trait, "phenotype");
  const catalog = getCatalog();
  if (group === undefined) {
    const native = catalog.byPhenocode.get(trait);
    if (native) return native;
    const matches = catalog.byTrait.get(trait);
    if (matches?.length === 1) return matches[0];
    if (matches?.length) return fail(400, "stratification_required", "Select one of this phenotype's declared analysis groups.");
    return fail(404, "result_not_found", "This phenotype was not found.");
  }
  token(group.replace(/^\./, ""), "stratification");
  const id = slugifyAncestry(group.replace(/^\./, ""));
  const row = catalog.byTrait.get(trait)?.find(row => row.ancestry === id)
    ?? (catalog.byPhenocode.get(trait)?.ancestry === id ? catalog.byPhenocode.get(trait) : undefined);
  return row ?? fail(404, "result_not_found", "This phenotype was not analyzed in the requested group.");
}

function metadata(row: PhewebSeries): JsonObject {
  return {
    phenocode: row.trait,
    phenostring: row.traitLabel,
    category: row.category,
    stratification: { ancestry: row.ancestry },
    num_samples: row.numSamples ?? null,
    num_cases: row.numCases ?? null,
    num_controls: row.numControls ?? null,
    interaction: null,
  };
}

function phenotype(row: PhewebSeries): JsonObject {
  return {
    ...metadata(row),
    chrom: row.best?.chrom ?? null, pos: row.best?.pos ?? null,
    ref: row.best?.ref ?? null, alt: row.best?.alt ?? null,
    rsids: row.best?.rsids.join(",") ?? "", nearest_genes: row.best?.nearestGenes.join(",") ?? "",
    pval: row.best?.pval ?? -1,
    beta: row.bestEffect?.beta ?? null, sebeta: row.bestEffect?.se ?? null, af: row.bestEffect?.af ?? null,
    num_peaks: row.numPeaks, secondary_num_peaks: row.secondaryNumPeaks,
    gc_lambda_hundred: row.gcLambdaAtHundredth,
  };
}

type SummaryKind = "phenotype summary" | "gene summary" | "top-hit summary";
/** The catalog series a prepared summary row names, after its p-value (optional only for phenotypes) is checked. */
function summarySeries(
  catalog: ReturnType<typeof getCatalog>, row: JsonObject, kind: SummaryKind, { optionalPval = false } = {},
): PhewebSeries {
  if (!(optionalPval && (row.pval === undefined || row.pval === null))
    && (numeric(row.pval) === null || (row.pval as number) < 0 || (row.pval as number) > 1))
    return fail(422, "source_invalid", `The ${kind} contains an invalid p-value.`);
  return catalog.byPhenocode.get(String(row.phenocode))
    ?? fail(422, "source_invalid", `The ${kind} names an unknown analysis series.`);
}

async function phenotypeSource(catalog: ReturnType<typeof getCatalog>, options: Options): Promise<Entry> {
  return cachedFile(getPhewebPaths().phenotypes,
    `phenotypes-source-v2:${catalog.releaseId}:${catalog.ancestriesStamp}`, buffer => array(json(buffer)).flatMap(value => {
      const row = object(value);
      // Upstream separates interaction analyses from its ordinary phenotype list.
      if (row.interaction) return [];
      const series = summarySeries(catalog, row, "phenotype summary", { optionalPval: true });
      const sourceGroup = row.stratification == null ? {} : object(row.stratification);
      return [{
        ...phenotype(series),
        ...row,
        // Native scientific fields, including explicit nulls, take precedence
        // over catalog enrichment. Only dataset identity/grouping is adapted.
        phenocode: series.trait,
        stratification: { ...sourceGroup, ancestry: series.ancestry },
      }];
    }), options);
}

function validateAssociationPval(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1)
    return fail(422, "source_invalid", "The association source contains an invalid p-value.");
}

export function serializePheweb2SeriesRow(row: SeriesRow): JsonObject {
  validateAssociationPval(row.pval);
  return {
    ...row.extraStats,
    chrom: row.chrom, pos: row.pos, ref: row.ref, alt: row.alt,
    rsids: row.rsids.join(","), nearest_genes: row.nearestGenes.join(","),
    pval: row.pval, beta: row.beta, sebeta: row.se, af: row.af, maf: row.maf,
    test: row.sourceTest ?? "", n_samples: row.nSamples !== undefined ? row.nSamples : row.numSamples ?? null,
    ...(row.impQuality !== undefined ? { imp_quality: row.impQuality } : {}),
    ...(row.geneName !== undefined ? { gene_name: row.geneName } : {}),
    ...(row.consequence === null ? {} : { consequence: row.consequence }),
  };
}

export type Pheweb2Filter = { minMaf: number; maxMaf: number; indel: "both" | "true" | "false" };
export function parsePheweb2Filter(params: URLSearchParams): Pheweb2Filter {
  const bound = (name: string, fallback: number) => {
    if (params.getAll(name).length > 1) return fail(400, "invalid_request", `Supply ${name} once.`);
    const raw = params.get(name);
    if (raw === null) return fallback;
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw))
      return fail(400, "invalid_request", `Invalid ${name}.`);
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 0.5) return fail(400, "invalid_request", `Invalid ${name}.`);
    return value;
  };
  const minMaf = bound("min_maf", 0), maxMaf = bound("max_maf", 0.5);
  const indel = params.get("indel") ?? "both";
  if (params.getAll("indel").length > 1 || !["both", "true", "false"].includes(indel) || minMaf >= maxMaf)
    return fail(400, "invalid_request", "Expected 0 <= min_maf < max_maf <= 0.5 and indel=both, true or false.");
  return { minMaf, maxMaf, indel: indel as Pheweb2Filter["indel"] };
}

export function pheweb2RowMatchesFilter(row: Pick<SeriesRow, "af" | "ref" | "alt">, filter: Pheweb2Filter) {
  if (row.af === null) return false;
  const maf = Math.min(row.af, 1 - row.af);
  const isIndel = row.ref.length !== row.alt.length;
  return maf >= filter.minMaf && maf <= filter.maxMaf
    && (filter.indel === "both" || (filter.indel === "true") === isIndel);
}

type BestOfKind = "integer" | "float" | "boolean" | "text";
type BestOfColumn =
  | { name: string; kind: "integer" | "float"; numbers: Float64Array }
  | { name: string; booleans: Uint8Array }
  | { name: string; codes: Uint32Array; dictionary: (string | null)[] };
type BestOfTable = {
  columns: BestOfColumn[]; length: number; maf: Float64Array; indel: Uint8Array;
  weakest: number | null; bytes: number;
};
// Preserve the local numbers/nulls contract for recognized scientific fields,
// including optional statistics. Only genuinely unknown annotations are inferred.
const BEST_OF_COUNTS = new Set(["num_samples", "n_samples"]);
const BEST_OF_NUMBERS = new Map<string, BestOfKind>([
  ["pos", "integer"], ["pval", "float"], ["af", "float"], ["beta", "float"], ["sebeta", "float"], ["se", "float"], ["imp_quality", "float"],
  ...[...BEST_OF_COUNTS].map(name => [name, "integer"] as [string, BestOfKind]),
  ...EXTRA_ASSOCIATION_FIELDS.filter(name => !BEST_OF_COUNTS.has(name)).map(name => [name, "float"] as [string, BestOfKind]),
]);
const BEST_OF_TEXT = new Set(["chrom", "ref", "alt", "rsids", "nearest_genes"]);
const MISSING_NUMBERS = new Set(["", ".", "NA", "NaN", "nan", "null", "NULL"]);
// Polars 1.28.1 uses these categories for the first 100 rows. Explicit
// overrides include upstream extract_variants and recognized local scientific
// fields; dates remain text.
const INFER_INTEGER = /^-?\d+$/;
const INFER_FLOAT = /^[+-]?(?:\d*\.\d+(?:e[+-]?\d+)?|\d+e[+-]?\d+|\d+\.)$/;
const INFER_BOOLEAN = /^(?:true|false)$/i;
const isInferredInteger = (value: string) => INFER_INTEGER.test(value) && Number.isSafeInteger(Number(value));
const isInferredFloat = (value: string) => INFER_FLOAT.test(value.replace(/E/g, "e")) && Number.isFinite(Number(value));

function unquotedBestOfFields(line: string): (string | null)[] {
  return line.split("\t").map(value => value === "" ? null : value);
}

/** A quoted field may contain tabs and escaped quotes. Multiline records are
 * explicitly rejected instead of silently treating their fragments as rows. */
async function quotedBestOfFields(line: string, options: Options): Promise<(string | null)[]> {
  const fields: (string | null)[] = [];
  let value = "", quoted = false, closed = false, atStart = true, wasQuoted = false;
  for (let index = 0; index < line.length; index += 1) {
    if ((index & 65535) === 0) {
      options.signal?.throwIfAborted();
      await yieldToEventLoop();
      options.signal?.throwIfAborted();
    }
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') { value += '"'; index += 1; }
        else { quoted = false; closed = true; }
      } else value += char;
    } else if (char === "\t") {
      fields.push(value === "" && !wasQuoted ? null : value);
      value = ""; atStart = true; closed = false; wasQuoted = false;
    } else if (char === '"' && atStart) {
      quoted = true; wasQuoted = true; atStart = false;
    } else {
      if (closed || char === '"') return fail(422, "source_invalid", "The strongest-association table contains invalid TSV quoting.");
      value += char; atStart = false;
    }
  }
  if (quoted) return fail(422, "source_invalid", "Multiline or unterminated quoted TSV fields are not supported.");
  fields.push(value === "" && !wasQuoted ? null : value);
  return fields;
}

async function parseBestOf(buffer: Buffer, options: Options): Promise<BestOfTable> {
  const lines = buffer.toString("utf8").split(/\r?\n/);
  while (lines.at(-1) === "") lines.pop();
  const headerLine = lines.shift()?.replace(/^#/, "") ?? "";
  const rawHeader = headerLine.includes('"') ? await quotedBestOfFields(headerLine, options) : unquotedBestOfFields(headerLine);
  if (rawHeader.some(name => name === null || name === "")) return fail(422, "source_invalid", "The strongest-association table has an invalid header.");
  const header = rawHeader as string[];
  const indices = new Map(header.map((name, i) => [name, i]));
  if (indices.size !== header.length) return fail(422, "source_invalid", "The strongest-association table has duplicate columns.");
  for (const field of ["chrom", "pos", "ref", "alt", "pval", "af"])
    if (!indices.has(field)) return fail(422, "source_invalid", "The strongest-association table has an invalid header.");
  if (lines.length > 100_000) return fail(422, "source_invalid", "The strongest-association table exceeds 100,000 rows.");
  const size = lines.length;
  const possibilities = header.map(() => 0);
  const sample: ((string | null)[] | null)[] = [];
  for (let index = 0; index < Math.min(100, size); index += 1) {
    if (!lines[index]) { sample.push(null); continue; }
    const fields = lines[index].includes('"') ? await quotedBestOfFields(lines[index], options) : unquotedBestOfFields(lines[index]);
    if (fields.length !== header.length) return fail(422, "source_invalid", "The strongest-association table contains an invalid row.");
    sample.push(fields);
    for (let c = 0; c < header.length; c += 1) {
      if (BEST_OF_NUMBERS.has(header[c]) || BEST_OF_TEXT.has(header[c]) || fields[c] === null) continue;
      const value = fields[c]!;
      possibilities[c] |= INFER_BOOLEAN.test(value) ? 1 : isInferredInteger(value) ? 2 : isInferredFloat(value) ? 4 : 8;
    }
  }
  const kinds = header.map((name, index): BestOfKind => BEST_OF_NUMBERS.get(name) ?? (BEST_OF_TEXT.has(name) ? "text"
    : possibilities[index] === 1 ? "boolean" : possibilities[index] === 2 ? "integer"
    : possibilities[index] === 4 || possibilities[index] === 6 ? "float" : "text"));
  const columnBytes = header.reduce((sum, name, index) => sum + 128 + name.length * 2 + size * (kinds[index] === "text" ? 4 : kinds[index] === "boolean" ? 1 : 8), 0);
  // Text slices can retain the full decoded backing string. Count its UTF-16
  // size in addition to columns and dictionaries, before allocating buffers.
  const backingBytes = buffer.byteLength * 2;
  if (512 + size * 9 + columnBytes + backingBytes > BEST_OF.maxBytes)
    return fail(422, "source_invalid", "The parsed strongest-association table exceeds its memory limit.");
  const columns: BestOfColumn[] = header.map((name, index) => {
    const kind = kinds[index];
    if (kind === "text") return { name, codes: new Uint32Array(size), dictionary: [null] };
    if (kind === "boolean") return { name, booleans: new Uint8Array(size) };
    return { name, kind, numbers: new Float64Array(size) };
  });
  const dictionaries = columns.map(column => "codes" in column ? new Map<string, number>() : null);
  const maf = new Float64Array(size), indel = new Uint8Array(size);
  let bytes = 512 + maf.byteLength + indel.byteLength + columnBytes + backingBytes;
  let weakest: number | null = null, length = 0;
  for (let index = 0; index < size; index += 1) {
    if ((index & 511) === 0) {
      options.signal?.throwIfAborted();
      await yieldToEventLoop();
      options.signal?.throwIfAborted();
    }
    if (!lines[index]) continue;
    const fields = index < sample.length ? sample[index]!
      : lines[index].includes('"') ? await quotedBestOfFields(lines[index], options) : unquotedBestOfFields(lines[index]);
    if (fields.length !== header.length) return fail(422, "source_invalid", "The strongest-association table contains an invalid row.");
    const chrom = fields[indices.get("chrom")!] ?? "", rawPval = fields[indices.get("pval")!] ?? "", rawPos = fields[indices.get("pos")!] ?? "";
    const ref = fields[indices.get("ref")!], alt = fields[indices.get("alt")!];
    if (!ref?.trim() || !alt?.trim()) return fail(422, "source_invalid", "The strongest-association table contains an empty allele.");
    if (!DECIMAL_NUMBER.test(rawPval.trim()) || !/^\+?\d+$/.test(rawPos.trim()))
      return fail(422, "source_invalid", "The strongest-association table contains an invalid association value.");
    const pval = Number(rawPval), pos = Number(rawPos);
    if (!Number.isFinite(pval) || pval < 0 || pval > 1 || !Number.isSafeInteger(pos) || pos < 1 || !/^(?:[1-9]|1[0-9]|2[0-2]|X|Y|MT)$/.test(chrom))
      return fail(422, "source_invalid", "The strongest-association table contains an invalid association.");
    weakest = Math.max(weakest ?? 0, pval);
    let af;
    try { af = sourceAf(fields[indices.get("af")!]); }
    catch { return fail(422, "source_invalid", "The strongest-association table contains an invalid AF."); }
    maf[length] = af === null ? NaN : Math.min(af, 1 - af);
    indel[length] = Number(Buffer.byteLength(ref) !== Buffer.byteLength(alt));
    for (let c = 0; c < columns.length; c += 1) {
      const column = columns[c], raw = fields[c];
      if ("numbers" in column) {
        if (column.name === "af") column.numbers[length] = af ?? NaN;
        else if (column.name === "pval") column.numbers[length] = pval;
        else if (column.name === "pos") column.numbers[length] = pos;
        else if (raw === null || (BEST_OF_NUMBERS.has(column.name) && MISSING_NUMBERS.has(raw.trim()))) column.numbers[length] = NaN;
        else {
          const value = BEST_OF_NUMBERS.has(column.name) ? raw.trim() : raw;
          const number = Number(value);
          if (!(column.kind === "integer" ? INFER_INTEGER : DECIMAL_NUMBER).test(value) || !Number.isFinite(number)
            || (column.kind === "integer" && !Number.isSafeInteger(number))
            || ((BEST_OF_COUNTS.has(column.name) || column.name === "ac") && number < 0))
            return fail(422, "source_invalid", "The strongest-association table contains an invalid numeric field.");
          column.numbers[length] = number;
        }
      } else if ("booleans" in column) {
        if (raw === null) column.booleans[length] = 2;
        else if (!INFER_BOOLEAN.test(raw)) return fail(422, "source_invalid", "The strongest-association table contains an invalid boolean field.");
        else column.booleans[length] = Number(raw.toLowerCase() === "true");
      } else if (raw === null) column.codes[length] = 0;
      else {
        const dictionary = dictionaries[c]!;
        let code = dictionary.get(raw);
        if (code === undefined) {
          code = column.dictionary.length;
          dictionary.set(raw, code);
          column.dictionary.push(raw);
          bytes += 48 + raw.length * 2;
        }
        column.codes[length] = code;
      }
    }
    if (bytes > BEST_OF.maxBytes) return fail(422, "source_invalid", "The parsed strongest-association table exceeds its memory limit.");
    length += 1;
  }
  options.signal?.throwIfAborted();
  return { columns, length, maf, indel, weakest, bytes };
}

async function filteredBestOf(table: BestOfTable, filter: Pheweb2Filter, options: Options) {
  const binner = createPheweb2Binner();
  const indel = filter.indel === "both" ? -1 : Number(filter.indel === "true");
  const hasProtoColumn = table.columns.some(column => column.name === "__proto__");
  for (let index = 0; index < table.length; index += 1) {
    if ((index & 511) === 0) {
      options.signal?.throwIfAborted();
      await yieldToEventLoop();
      options.signal?.throwIfAborted();
    }
    const maf = table.maf[index];
    if (!(maf >= filter.minMaf && maf <= filter.maxMaf) || (indel !== -1 && indel !== table.indel[index])) continue;
    // Ordinary objects keep stable V8 shapes through the binner's row copies.
    // Only a supplied __proto__ annotation needs an explicit own data property.
    const row: JsonObject = {};
    if (hasProtoColumn) Object.defineProperty(row, "__proto__", { value: null, enumerable: true, writable: true, configurable: true });
    for (const column of table.columns) {
      if ("numbers" in column) {
        const value = column.numbers[index];
        row[column.name] = Number.isNaN(value) ? null : value;
      } else if ("booleans" in column) {
        const value = column.booleans[index];
        row[column.name] = value === 2 ? null : value === 1;
      } else row[column.name] = column.dictionary[column.codes[index]];
    }
    row.maf = maf;
    binner.processVariant(row as Pheweb2PlotRow);
  }
  options.signal?.throwIfAborted();
  const output = binner.getResult();
  // Cached result strings must own their backing storage: dictionary cells
  // can be slices of the entire decoded TSV. Copy only final retained values,
  // otherwise a tiny plot could keep an evicted 32 MiB source alive.
  const strings = new Map<string, string>();
  const owned = (value: string) => {
    let copy = strings.get(value);
    if (copy === undefined) { copy = Buffer.from(value, "utf8").toString("utf8"); strings.set(value, copy); }
    return copy;
  };
  for (const row of output.unbinned_variants)
    for (const [field, value] of Object.entries(row)) if (typeof value === "string") (row as JsonObject)[field] = owned(value);
  for (const bin of output.variant_bins) bin.chrom = owned(bin.chrom);
  return { ...output, weakest_pval: table.weakest };
}

async function cachedBestOfFilter(file: string, filter: Pheweb2Filter, options: Options): Promise<Entry> {
  options.signal?.throwIfAborted();
  const fingerprint = await sourceFingerprint(file);
  const sourceKey = `${file}:${fingerprint}:best-of-v2`;
  return cachedJob(FILTERED, `${file}:${fingerprint}:filter-v2:${JSON.stringify(filter)}`, async signal => {
    const source = await cachedJob(BEST_OF, sourceKey, async sourceSignal => {
      const table = await parseBestOf(await sourceBuffer(file, sourceSignal), { signal: sourceSignal });
      sourceSignal.throwIfAborted();
      await assertSourceUnchanged(file, fingerprint);
      return { data: table, bytes: table.bytes };
    }, { signal });
    const data = await filteredBestOf(source.data as BestOfTable, filter, { signal });
    await assertSourceUnchanged(file, fingerprint);
    return { data };
  }, options);
}

type GeneDbState = { key: string; db: InstanceType<typeof DatabaseSync>; names?: string[] };
const GENE_DB_KEY = Symbol.for("pheweb.pheweb2-gene-db.v1");
function getGeneDb(): GeneDbState | undefined {
  return (globalThis as typeof globalThis & { [GENE_DB_KEY]?: GeneDbState })[GENE_DB_KEY];
}
function setGeneDb(state: GeneDbState | undefined) {
  const scope = globalThis as typeof globalThis & { [GENE_DB_KEY]?: GeneDbState };
  if (state === undefined) Reflect.deleteProperty(scope, GENE_DB_KEY);
  else scope[GENE_DB_KEY] = state;
}
function closeGeneDatabase() {
  const prev = getGeneDb();
  setGeneDb(undefined);
  try { prev?.db.close(); } catch { /* Already closed or invalid handle. */ }
}

async function geneDatabase() {
  const file = getPhewebPaths().bestPhenosByGene;
  let stat;
  try { stat = await fs.stat(file); }
  catch { return fail(501, "source_not_supplied", "This dataset does not supply gene association summaries."); }
  if (!stat.isFile()) return fail(422, "source_invalid", "The gene association source is invalid.");
  recordLocalFileReceipt(file);
  const key = `${file}:${stamp(stat)}`;
  const current = getGeneDb();
  if (!current || current.key !== key) {
    closeGeneDatabase();
    try {
      const opened: GeneDbState = { key, db: new DatabaseSync(file, { readOnly: true }) };
      setGeneDb(opened);
      return opened;
    } catch {
      return fail(422, "source_invalid", "The gene association database is invalid.");
    }
  }
  return current;
}

async function genes(resource: readonly string[]) {
  if (resource.length === 3 && resource[2] === "gene_position") {
    const symbol = token(resource[1], "gene");
    const gene = resolveGene(symbol)?.gene;
    if (!gene) return fail(404, "result_not_found", "No data found for this gene.");
    return result([gene.chrom, gene.start - 1, gene.end]);
  }
  const store = await geneDatabase();
  if (resource.length === 1) {
    try {
      store.names ??= (store.db.prepare("SELECT gene FROM best_phenos_for_each_gene").all() as { gene: string }[]).map(row => row.gene);
    } catch {
      if (getGeneDb() === store) closeGeneDatabase();
      return fail(422, "source_invalid", "The gene association database is invalid.");
    }
    return result(store.names);
  }
  const symbol = token(resource[1], "gene");
  const gene = resolveGene(symbol)?.gene;
  if (!gene) return fail(404, "result_not_found", "No data found for this gene.");
  if (resource.length !== 2) return fail(404, "result_not_found", "Unknown API resource.");
  let row: { json: string } | undefined;
  try {
    row = store.db.prepare("SELECT json FROM best_phenos_for_each_gene WHERE gene = ?").get(gene.name) as { json: string } | undefined;
  } catch {
    if (getGeneDb() === store) closeGeneDatabase();
    return fail(422, "source_invalid", "The gene association database is invalid.");
  }
  if (!row) return fail(404, "result_not_found", "No data found for this gene.");
  const catalog = getCatalog();
  let entries;
  try { entries = array(JSON.parse(row.json)); }
  catch { return fail(422, "source_invalid", "The gene summary is invalid."); }
  const data = entries.map(value => {
    const entry = object(value);
    const series = summarySeries(catalog, entry, "gene summary");
    return { ...metadata(series), ...entry, phenocode: `${series.trait}.${series.ancestry}`, stratification: { ancestry: series.ancestry } };
  });
  return result({ gene: gene.name, data });
}

async function variant(resource: readonly string[]) {
  const catalog = getCatalog();
  if (resource.length === 2 && resource[1] === "stratification_list") return result(catalog.ancestries.map(group => group.id));
  if (resource.length === 2 && resource[1] === "category_list") return result([...catalog.categories.keys()]);
  if (resource.length !== 3) return fail(404, "result_not_found", "Unknown API resource.");
  const utility = resource[1] === "nearest_genes" || resource[1] === "rsid";
  const id = utility ? resource[2] : resource[1];
  if (id.length > 4096) return fail(400, "invalid_request", "Invalid variant identifier.");
  const parsed = parseDecodedVariantId(id);
  if (!parsed) return fail(400, "invalid_request", "Expected a chromosome-position-reference-alternate variant identifier.");
  let group: string | undefined;
  if (!utility) {
    token(resource[2], "stratification");
    group = catalog.ancestries.find(candidate => candidate.id === resource[2])?.id;
    if (!group) return fail(404, "result_not_found", "This analysis group was not found.");
  }
  const hit = await variantPhewas(parsed);
  if (!hit) return fail(404, "result_not_found", "This variant was not found.");
  if (resource[1] === "nearest_genes") return result({ nearest_genes: hit.nearestGenes });
  if (resource[1] === "rsid") return result({ rsid: hit.rsids.length ? [hit.rsids.join(",")] : null });
  const cells = new Map(hit.cells.map(cell => [cell.phenocode, cell]));
  const phenos = catalog.series.filter(series => series.ancestry === group).map(series => {
    const cell = cells.get(series.phenocode);
    if (cell) validateAssociationPval(cell.pval);
    return {
      ...cell?.extraStats,
      ...metadata(series),
      pval: cell?.pval ?? -1, beta: cell?.beta ?? null, sebeta: cell?.se ?? null,
      af: cell?.af ?? null, maf: cell?.maf ?? null,
      num_samples: cell ? (cell.nSamples !== undefined ? series.numSamples ?? null : cell.numSamples ?? series.numSamples ?? null) : null,
      ...(cell?.nSamples !== undefined ? { n_samples: cell.nSamples } : {}),
      ...(cell?.impQuality !== undefined ? { imp_quality: cell.impQuality } : {}),
      test: cell?.sourceTest ?? "",
    };
  });
  return result({ chrom: hit.chrom, pos: hit.pos, ref: hit.ref, alt: hit.alt, rsids: hit.rsids.join(","), nearest_genes: hit.nearestGenes.join(","), phenos });
}

function parseRegion(raw: string) {
  const match = /^(?:chr)?([1-9]|1[0-9]|2[0-2]|X|Y|MT|M):(\d+)-(\d+)$/i.exec(raw);
  if (!match) return fail(400, "invalid_request", "Expected a region in chromosome:start-end form.");
  const start = Number(match[2]), end = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start)
    return fail(400, "invalid_request", "Invalid region coordinates.");
  if (end - start > 500_000) return fail(413, "region_too_wide", "Regional requests are limited to 500,000 base pairs.");
  const rawChrom = match[1].toUpperCase();
  return { chrom: rawChrom === "M" ? "MT" : rawChrom, start, end };
}

/** The most association rows one regional response carries; the reader stops at the next one. */
const REGION_ROW_LIMIT = 200_000;
async function region(series: PhewebSeries, raw: string) {
  const window = parseRegion(raw);
  let rows;
  try { rows = await seriesRegion(series.trait, series.ancestry, window.chrom, window.start, window.end, { maxRows: REGION_ROW_LIMIT }); }
  catch (error) {
    if (error instanceof SeriesRowLimitError) return fail(413, "region_too_dense", "This region exceeds the association-row limit.");
    throw error;
  }
  if (rows === null) return fail(404, "result_not_found", "This analysis series was not found.");
  const data: Record<string, unknown> = { chr: [], position: [], ref: [], alt: [], rsid: [], pvalue: [], beta: [], sebeta: [], af: [], maf: [], test: [], n_samples: [], nearest_genes: [], id: [], end: [] };
  let minP: number | null = null;
  for (const [index, row] of rows.entries()) {
    const { chrom, pos, rsids, pval, ...other } = serializePheweb2SeriesRow(row);
    const value = { ...other, chr: chrom, position: pos, rsid: rsids, pvalue: pval, id: `${chrom}:${pos}_${row.ref}/${row.alt}`, end: pos };
    for (const key of Object.keys(value)) if (!Object.hasOwn(data, key)) data[key] = Array(index).fill(null);
    for (const key of Object.keys(data)) (data[key] as unknown[]).push((value as JsonObject)[key] ?? null);
    minP = Math.min(minP ?? 1, row.pval);
  }
  data.max_log10p = minP !== null ? negLog10(minP) : null;
  return result({ data, lastpage: null });
}

function parseVariantAutocompletePrefix(raw: string): { chrom: string; pos: number; prefix: string } | null {
  const trimmed = raw.trim();
  const full = parseDecodedVariantId(trimmed);
  if (full) {
    return { chrom: full.chrom, pos: full.pos, prefix: `${full.chrom}-${full.pos}-${full.ref}-${full.alt}` };
  }
  const match = /^(?:CHR)?([1-9]|1[0-9]|2[0-2]|X|Y|MT|M)[:\-](\d+)(?:[:\-](.*))?$/.exec(trimmed.toUpperCase());
  if (!match) return null;
  const chrom = match[1] === "M" ? "MT" : match[1];
  const pos = Number(match[2]);
  if (!Number.isSafeInteger(pos) || pos < 1) return null;
  const rest = match[3];
  if (rest === undefined || rest === "") return { chrom, pos, prefix: `${chrom}-${pos}` };
  const angle = rest.indexOf("<");
  if (angle >= 2 && (rest[angle - 1] === ":" || rest[angle - 1] === "-")) {
    const ref = rest.slice(0, angle - 1);
    const altPrefix = rest.slice(angle);
    if (/^[-ACGTN.]+$/.test(ref) && /^<[A-Z0-9._:-]*>?$/.test(altPrefix)) {
      return { chrom, pos, prefix: `${chrom}-${pos}-${ref}-${altPrefix}` };
    }
    return null;
  }
  const colon = rest.indexOf(":");
  if (colon >= 1) {
    const ref = rest.slice(0, colon);
    const altPrefix = rest.slice(colon + 1);
    if (/^[-ACGTN.]+$/.test(ref) && (altPrefix === "" || /^[-ACGTN.*]+$/.test(altPrefix))) {
      return { chrom, pos, prefix: `${chrom}-${pos}-${ref}-${altPrefix}` };
    }
    return null;
  }
  if (/^[-ACGTN.]+$/.test(rest)) {
    return { chrom, pos, prefix: `${chrom}-${pos}-${rest}` };
  }
  return null;
}

async function autocomplete(params: URLSearchParams) {
  if (params.getAll("query").length > 1) return fail(400, "invalid_request", "Supply query once.");
  const query = params.get("query") ?? "";
  if (query.length > 512) return fail(400, "invalid_request", "The search query is too long.");
  const partial = parseVariantAutocompletePrefix(query);
  if (partial) {
    const found = await matrixVariantSuggestions(partial.chrom, partial.pos, partial.prefix);
    return result({ suggestions: found.map(({ variant, rsids }) => ({ variant_id: `${variant.chrom}-${variant.pos}-${variant.ref}-${variant.alt}`, rsid: rsids.join(",") || null, feature: "variant" })) });
  }
  const dataset = getLocalDataset();
  const genomeBuild = dataset.genomeBuild;
  if (!genomeBuild) return fail(501, "source_not_supplied", "This dataset does not declare a genome build.");
  const kinds = /^rs\d*$/i.test(query.trim()) ? ["variant"] as const : ["trait", "gene"] as const;
  const rows = kinds.flatMap(kind => searchAutocomplete(query, 25, kind, genomeBuild)).slice(0, 25);
  const suggestions = rows.flatMap<JsonObject>(row => {
    if (row.kind === "trait") return [{ phenocode: row.value, phenostring: row.label, feature: "pheno" }];
    if (row.kind === "gene") {
      const gene = geneByName(row.value);
      return gene ? [{ gene: gene.name, chrom: gene.chrom, start: gene.start - 1, stop: gene.end, feature: "gene" }] : [];
    }
    if (row.kind === "variant") {
      const parsed = parseDecodedVariantId(row.value);
      return parsed ? [{ variant_id: `${parsed.chrom}-${parsed.pos}-${parsed.ref}-${parsed.alt}`, rsid: /^rs\d+$/i.test(row.label) ? row.label : null, feature: "variant" }] : [];
    }
    return [];
  });
  return result({ suggestions });
}

/** PheWeb2's local read contract. Authenticate before calling; this never fetches another study. */
export async function loadPheweb2ApiResource(resource: readonly string[], params: URLSearchParams, options: Options = {}): Promise<Pheweb2ApiResult> {
  options.signal?.throwIfAborted();
  const done = (value: Pheweb2ApiResult) => { options.signal?.throwIfAborted(); return value; };
  if (resource[0] === "gene") return done(await genes(resource));
  if (resource[0] === "variant") return done(await variant(resource));
  if (resource.length === 1 && resource[0] === "autocomplete") return done(await autocomplete(params));
  if (resource[0] !== "phenotypes") return fail(404, "result_not_found", "Unknown API resource.");
  const catalog = getCatalog();
  const allPhenotypes = resource.length === 1 || (resource.length === 2 && resource[1] === "phenotypes_list");
  if (allPhenotypes || (resource.length === 3 && resource[2] === "phenotypes_list")) {
    const trait = allPhenotypes ? null : token(resource[1], "phenotype");
    if (trait !== null && !catalog.byTrait.has(trait)) return fail(404, "result_not_found", "This phenotype was not found.");
    const source = await phenotypeSource(catalog, options);
    if (trait === null) return done(fileResult(source));
    const rows = (source.data as JsonObject[]).filter(row => row.phenocode === trait);
    if (!rows.length) return fail(404, "result_not_found", "This phenotype was not found.");
    return done(fileResult({ ...source, data: rows }));
  }
  if (resource.length === 2 && ["interaction", "interaction_list"].includes(resource[1])) return done(result([]));
  if (resource.length === 3 && resource[2] === "interaction_list") {
    token(resource[1], "phenotype");
    if (!catalog.byTrait.has(resource[1])) return fail(404, "result_not_found", "This phenotype was not found.");
    return done(result([]));
  }
  if (resource.length === 2 && resource[1] === "tophits") {
    return done(fileResult(await cachedFile(path.join(getPhewebPaths().generated, "top_hits_1k.json"), `tophits:${catalog.releaseId}`, buffer => array(json(buffer)).map(value => {
      const row = object(value);
      const series = summarySeries(catalog, row, "top-hit summary");
      return { ...metadata(series), ...row, phenocode: series.trait, stratification: { ancestry: series.ancestry } };
    }), options)));
  }
  if (resource.length === 4 && ["manhattan", "qq", "filter"].includes(resource[3])) {
    const series = resolvePheweb2Series(resource[1], resource[2]);
    if (resource[3] === "filter") {
      const filter = parsePheweb2Filter(params);
      const entry = await cachedBestOfFilter(path.join(getPhewebPaths().generated, "best_of_pheno", series.phenocode), filter, options);
      return done({ ...fileResult(entry), headers: { ETag: entry.etag, "X-PheWeb2-Coverage": "strongest-100000" } });
    }
    const file = precomputedPlotFiles(series.phenocode)[resource[3] as "manhattan" | "qq"];
    return done(fileResult(await cachedFile(file, resource[3], buffer => {
      const data = object(json(buffer));
      if (resource[3] === "manhattan") { array(data.variant_bins); array(data.unbinned_variants); }
      else object(data.overall);
      return data;
    }, options)));
  }
  if (resource.length === 5 && resource[3] === "region") return done(await region(resolvePheweb2Series(resource[1], resource[2]), resource[4]));
  if (resource.length === 4 && resource[2] === "region") return done(await region(resolvePheweb2Series(resource[1]), resource[3]));
  return fail(404, "result_not_found", "Unknown API resource.");
}
