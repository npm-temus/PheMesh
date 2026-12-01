import "server-only";

import type { NextRequest } from "next/server";
import { Readable, PassThrough, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { createGunzip } from "node:zlib";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { sourceAf } from "@/lib/association-filters/frequency";
import { exportFilenamePart } from "@/features/visualizations-next/export/server-response";
import { openFullSeries, SeriesChangedError } from "@/lib/pheweb/full-series";
import { Pheweb2ApiError, parsePheweb2Filter, pheweb2RowMatchesFilter, resolvePheweb2Series, type Pheweb2Filter } from "@/lib/pheweb/pheweb2-api";
import { seriesColumns, type SeriesColumns } from "@/lib/pheweb/series-columns";

const CHUNK_BYTES = 64 * 1024;
const MAX_LINE_BYTES = 1024 * 1024;
const MAX_FILTERED_DOWNLOADS = 2;
const MAX_UNFILTERED_GUNZIP = 4;
const DECOMPRESS_TIMEOUT_MS = 120_000;
const FILTER_SLOTS = Symbol.for("pheweb.pheweb2-downloads.v1");
type FilterState = { active: number; gunzipActive: number };
function filterState(): FilterState {
  const scope = globalThis as typeof globalThis & { [FILTER_SLOTS]?: Partial<FilterState> };
  const current = scope[FILTER_SLOTS];
  if (current) {
    current.active ??= 0;
    current.gunzipActive ??= 0;
    return current as FilterState;
  }
  const created: FilterState = { active: 0, gunzipActive: 0 };
  scope[FILTER_SLOTS] = created;
  return created;
}
const invalidSource = () => new Pheweb2ApiError(422, "source_invalid", "The supplied association series cannot support this filter.");
const busyResponse = (message: string) => Response.json(
  { data: [], error: "service_busy", message },
  { status: 503, headers: { ...PRIVATE_NO_STORE, "Retry-After": "5" } },
);

/** Work once per decompressed chunk; preserve native columns and line endings. */
class FilterSeries extends Transform {
  readonly ready: Promise<void>;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private readonly decoder = new StringDecoder("utf8");
  private pending = "";
  private columns: SeriesColumns | null = null;
  private width = 0;
  private headerReady = false;

  constructor(private readonly selection: Pheweb2Filter) {
    super({ readableHighWaterMark: CHUNK_BYTES, writableHighWaterMark: CHUNK_BYTES });
    this.ready = new Promise((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject; });
  }

  private consume(final: boolean): void {
    const output: string[] = [];
    let start = 0;
    while (start < this.pending.length) {
      const newline = this.pending.indexOf("\n", start);
      if (newline < 0 && !final) break;
      const end = newline < 0 ? this.pending.length : newline;
      const nativeLine = this.pending.slice(start, end);
      const line = nativeLine.endsWith("\r") ? nativeLine.slice(0, -1) : nativeLine;
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw invalidSource();
      const ending = newline < 0 ? "" : "\n";
      if (this.columns === null) {
        const names = line.replace(/^#/, "").split("\t");
        if (names.some(name => !name.length) || new Set(names).size !== names.length) throw invalidSource();
        try { this.columns = seriesColumns(line); }
        catch { throw invalidSource(); }
        if (this.columns.af < 0) throw invalidSource();
        this.width = names.length;
        output.push(nativeLine + ending);
        this.headerReady = true;
        this.readyResolve();
      } else if (line.length) {
        const fields = line.split("\t");
        if (fields.length !== this.width) throw invalidSource();
        if (pheweb2RowMatchesFilter({
          af: sourceAf(fields[this.columns.af]), ref: fields[this.columns.ref], alt: fields[this.columns.alt],
        }, this.selection)) output.push(nativeLine + ending);
      }
      start = newline < 0 ? end : end + 1;
    }
    this.pending = this.pending.slice(start);
    if (Buffer.byteLength(this.pending) > MAX_LINE_BYTES) throw invalidSource();
    if (output.length) {
      const bytes = Buffer.from(output.join(""));
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) this.push(bytes.subarray(offset, offset + CHUNK_BYTES));
    }
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try { this.pending += this.decoder.write(chunk); this.consume(false); callback(); }
    catch (error) { callback(error instanceof Error ? error : invalidSource()); }
  }
  override _flush(callback: TransformCallback): void {
    try {
      this.pending += this.decoder.end(); this.consume(true);
      if (this.columns === null) throw invalidSource();
      callback();
    } catch (error) { callback(error instanceof Error ? error : invalidSource()); }
  }
  override _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    if (!this.headerReady) this.readyReject(error ?? invalidSource());
    callback(error);
  }
}

/** Resolves once the first decompressed chunk (or clean EOF) passes gunzip. */
class UnfilteredReady extends Transform {
  readonly ready: Promise<void>;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private settled = false;

  constructor() {
    super({ readableHighWaterMark: CHUNK_BYTES, writableHighWaterMark: CHUNK_BYTES });
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
  }

  private markReady(): void {
    if (this.settled) return;
    this.settled = true;
    this.readyResolve();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.markReady();
    callback(null, chunk);
  }

  override _flush(callback: TransformCallback): void {
    this.markReady();
    callback();
  }

  override _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    if (!this.settled) {
      this.settled = true;
      this.readyReject(error ?? invalidSource());
    }
    callback(error);
  }
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError") return true;
  return error.cause instanceof Error && error.cause.name === "TimeoutError";
}

/**
 * Root checks EXPORTS_ENABLED before entering this data handler.
 *
 * Emits plain UTF-8 TSV and leaves HTTP `Content-Encoding` negotiation to the
 * Next.js server / proxy layer: Next.js 16.4.5+ strips `content-encoding`,
 * `content-length`, and `transfer-encoding` from App Router `Response` objects
 * in `sendResponse`, so manually gzip-encoding here would be double-compressed
 * when `compress` is enabled or delivered as unlabeled binary when disabled.
 */
export async function handlePheweb2Download(request: NextRequest, trait: string, group: string): Promise<Response> {
  const filter = parsePheweb2Filter(request.nextUrl.searchParams);
  const series = resolvePheweb2Series(trait, group);
  const filtered = filter.minMaf !== 0 || filter.maxMaf !== .5 || filter.indel !== "both";
  const head = request.method === "HEAD";
  const state = filterState();
  if (!head) {
    if (filtered && state.active >= MAX_FILTERED_DOWNLOADS) {
      return busyResponse("Filtered downloads are busy. Try again shortly.");
    }
    if (!filtered && state.gunzipActive >= MAX_UNFILTERED_GUNZIP) {
      return busyResponse("Uncompressed downloads are busy. Try again shortly.");
    }
  }
  if (request.signal.aborted) return new Response(null, { status: 499, headers: PRIVATE_NO_STORE });
  if (!head) {
    if (filtered) state.active += 1;
    else state.gunzipActive += 1;
  }
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      if (!head) {
        if (filtered) state.active -= 1;
        else state.gunzipActive -= 1;
      }
    }
  };
  let opened;
  try {
    opened = await openFullSeries(series.trait, series.ancestry);
    if (!opened) throw new Pheweb2ApiError(404, "series_not_found", "No association series is available for this analysis group.");
    await opened.assertUnchanged();
  } catch (error) {
    try { if (opened) await opened.handle.close(); }
    finally { release(); }
    if (error instanceof SeriesChangedError) throw new Pheweb2ApiError(409, "source_changed", "The supplied association series changed.");
    throw error;
  }
  const source = opened;
  const stem = `${exportFilenamePart(trait)}-${exportFilenamePart(group)}${filtered ? "-filtered" : ""}`;
  const headers: Record<string, string> = {
    ...PRIVATE_NO_STORE,
    Vary: "Cookie, Accept-Encoding",
    "Content-Type": "text/tab-separated-values; charset=utf-8",
    "Content-Disposition": `attachment; filename="${stem}.tsv"`,
    "X-Pheweb-Series-Identity": source.manifest.seriesId,
    "X-Pheweb-Download-Scope": "complete_supplied_series",
  };
  if (head) {
    await source.handle.close();
    return new Response(null, { headers });
  }
  let closed = false;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    closed = true;
    await source.handle.close();
  })();
  const prepController = new AbortController();
  let prepDone = false;
  const prepTimer = setTimeout(() => {
    if (!prepDone) {
      prepController.abort(new DOMException("Preparing the download timed out.", "TimeoutError"));
    }
  }, DECOMPRESS_TIMEOUT_MS);
  prepTimer.unref?.();
  const clearPrepTimer = () => {
    if (!prepDone) {
      prepDone = true;
      clearTimeout(prepTimer);
    }
  };
  const prepSignal = AbortSignal.any([request.signal, prepController.signal]);
  async function* chunks() {
    let offset = 0;
    try {
      while (!closed) {
        const activeSignal = prepDone ? request.signal : prepSignal;
        activeSignal.throwIfAborted();
        await awaitWithAbort(source.assertUnchanged(), activeSignal);
        const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
        const { bytesRead } = await awaitWithAbort(
          source.handle.read(buffer, 0, buffer.length, offset),
          activeSignal,
        );
        if (!bytesRead) {
          await awaitWithAbort(source.assertUnchanged(), activeSignal);
          return;
        }
        offset += bytesRead;
        yield buffer.subarray(0, bytesRead);
      }
    } finally { await close(); }
  }
  const input = Readable.from(chunks(), { objectMode: false, highWaterMark: CHUNK_BYTES });
  const output = new PassThrough({ highWaterMark: CHUNK_BYTES });
  const readyStage = filtered ? new FilterSeries(filter) : new UnfilteredReady();
  // A byte-counted strategy avoids treating 64 KiB chunks as single queue units.
  const body = Readable.toWeb(output, { strategy: { highWaterMark: CHUNK_BYTES, size: chunk => chunk.byteLength } }) as ReadableStream<Uint8Array>;
  const stages: Transform[] = [createGunzip({ chunkSize: CHUNK_BYTES }), readyStage];
  const completed = pipeline([input, ...stages, output], { signal: request.signal }).finally(async () => {
    try { await close(); }
    finally { release(); }
  });
  // The response body receives streaming errors; keep the pipeline promise observed too.
  void completed.catch(() => {});
  const onPrepAbort = () => {
    const reason = prepController.signal.reason instanceof Error
      ? prepController.signal.reason
      : new DOMException("Preparing the download timed out.", "TimeoutError");
    input.destroy(reason);
    output.destroy(reason);
  };
  prepController.signal.addEventListener("abort", onPrepAbort, { once: true });
  try {
    await readyStage.ready;
    prepSignal.throwIfAborted();
  } catch (error) {
    clearPrepTimer();
    prepController.signal.removeEventListener("abort", onPrepAbort);
    output.destroy(error instanceof Error ? error : invalidSource());
    await completed.catch(() => {});
    if (request.signal.aborted) return new Response(null, { status: 499, headers: PRIVATE_NO_STORE });
    if (error instanceof Pheweb2ApiError) throw error;
    if (error instanceof SeriesChangedError) {
      throw new Pheweb2ApiError(409, "source_changed", "The supplied association series changed.");
    }
    if (prepController.signal.aborted || isTimeoutError(error)) {
      throw new Pheweb2ApiError(504, "query_timeout", "Preparing the download timed out.");
    }
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code === "SOURCE_INVALID" || code.startsWith("Z_") || code.startsWith("ERR_ZLIB") || code === "ERR_UNEXPECTED_EOF") {
      throw invalidSource();
    }
    throw error;
  } finally {
    clearPrepTimer();
    prepController.signal.removeEventListener("abort", onPrepAbort);
  }
  return new Response(body, { headers });
}
