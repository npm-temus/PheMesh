import "server-only";
import { getDataset, type Dataset } from "@/lib/datasets";
import { readCapped } from "@/lib/read-capped";
import { InvalidPublicData, parsePublicRegion, type PublicRegion } from "./public-model";
import { recordSourceReceipt, scientificDigest, type SourceReceipt } from "./provenance";
import { rememberWithin } from "./shared-jobs";

export class PublicSourceError extends Error {
  constructor(
    readonly reason: "not_found" | "unavailable",
    message: string,
  ) {
    super(message);
  }
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** Explicit upper bound for dense multi-cohort meta-analysis Manhattan summaries (e.g. FinnGen-MVP-UKBB). */
export const MAX_LARGE_RESPONSE_BYTES = 36 * 1024 * 1024;
export const PHEMESH_USER_AGENT = "PheMesh/1.0 (+https://github.com/npm-temus/PheMesh)";
const REQUEST_TIMEOUT_MS = 15_000;
/** One stratified PheWeb 2 variant page alone holds up to seven group requests. */
const MAX_PENDING_PER_SOURCE = 16;
export const PUBLIC_CACHE_MAX_ENTRIES = 256;
export const PUBLIC_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const CACHE_TTL_MS = 60 * 60 * 1000;
/** Short TTL for HTTP 404 responses (e.g., missing upstream QQ endpoints); 5xx/timeouts are never cached. */
const NEGATIVE_404_TTL_MS = 120_000;
type PositiveCacheEntry = { kind: "ok"; value: unknown; bytes: number; expires: number; receipt: SourceReceipt };
type NegativeCacheEntry = { kind: "not_found"; bytes: 0; expires: number; message: string };
type CacheEntry = PositiveCacheEntry | NegativeCacheEntry;
type PendingEntry = {
  promise: Promise<CacheEntry>;
  controller: AbortController;
  subscribers: number;
};
type SourceCache = {
  entries: Map<string, CacheEntry>;
  pending: Map<string, PendingEntry>;
  bytes: number;
};
const CACHE_KEY = Symbol.for("pheweb.public-source.v1");
/** Bump when parsed public payloads change shape so HMR never serves stale entries. */
const CACHE_VERSION = "receipts-v7";

/** For tests: forget every remembered payload and request. */
export function clearPublicSourceCache(): void {
  Reflect.deleteProperty(globalThis, CACHE_KEY);
}

function sourceCache(): SourceCache {
  const scope = globalThis as typeof globalThis & { [CACHE_KEY]?: SourceCache };
  return (scope[CACHE_KEY] ??= {
    entries: new Map(),
    pending: new Map(),
    bytes: 0,
  });
}

function subscribePending(
  cache: SourceCache,
  key: string,
  entry: PendingEntry,
  callerSignal?: AbortSignal,
): Promise<CacheEntry> {
  if (callerSignal?.aborted) {
    return Promise.reject(
      new PublicSourceError("unavailable", "The request to this dataset's source was cancelled."),
    );
  }
  entry.subscribers += 1;
  return new Promise<CacheEntry>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      callerSignal?.removeEventListener("abort", onAbort);
      entry.subscribers -= 1;
      callback();
    };
    const onAbort = () =>
      finish(() => {
        reject(new PublicSourceError("unavailable", "The request to this dataset's source was cancelled."));
        if (entry.subscribers === 0) {
          if (cache.pending.get(key) === entry) {
            cache.pending.delete(key);
          }
          entry.controller.abort();
        }
      });
    callerSignal?.addEventListener("abort", onAbort, { once: true });
    if (callerSignal?.aborted) {
      onAbort();
      return;
    }
    entry.promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

/** Never forward the app's session cookies or credentials to a public source. */
export async function read<T>(
  dataset: Dataset,
  resource: string,
  parse: (content: string) => T,
  html = false,
  timeoutMs = REQUEST_TIMEOUT_MS,
  callerSignal?: AbortSignal,
  maxResponseBytes = MAX_RESPONSE_BYTES,
): Promise<T> {
  if (dataset.source !== "public")
    throw new Error("A public reader needs a public dataset.");
  const registered = getDataset(dataset.id);
  if (!registered || registered.source !== "public" || registered.url !== dataset.url) {
    throw new Error("A public reader requires a registered public dataset.");
  }
  if (!resource.startsWith("/") || resource.startsWith("//")) {
    throw new PublicSourceError("not_found", "This result identifier is not supported.");
  }
  let base: URL;
  let target: URL;
  try {
    base = new URL(dataset.url);
    target = new URL(`${dataset.url}${resource}`);
  } catch {
    throw new PublicSourceError("not_found", "This result identifier is not supported.");
  }
  const basePrefix = base.pathname.replace(/\/+$/, "");
  if (
    target.origin !== base.origin ||
    (basePrefix && target.pathname !== basePrefix && !target.pathname.startsWith(`${basePrefix}/`))
  ) {
    throw new PublicSourceError("not_found", "This result identifier is not supported.");
  }
  if (callerSignal?.aborted) {
    throw new PublicSourceError("unavailable", "The request to this dataset's source was cancelled.");
  }
  const cappedBytes = Math.min(Math.max(1, maxResponseBytes), MAX_LARGE_RESPONSE_BYTES);
  const cache = sourceCache();
  // Parsed payloads belong to one API contract, including across hot reloads.
  const sourceId = `${dataset.id}:${dataset.publicApi}:${dataset.url}${resource}`;
  // Versioned entry keys also exclude pre-receipt or pre-schema values retained by hot reload.
  const key = `${CACHE_VERSION}:${sourceId}`;
  const deliver = (entry: CacheEntry): T => {
    if (entry.kind === "not_found") {
      throw new PublicSourceError("not_found", entry.message);
    }
    recordSourceReceipt(entry.receipt);
    return entry.value as T;
  };
  const storeEntry = (entry: CacheEntry): void =>
    rememberWithin(cache, cache.entries, key, entry, PUBLIC_CACHE_MAX_ENTRIES, PUBLIC_CACHE_MAX_BYTES);
  const cached = cache.entries.get(key);
  if (cached) {
    cache.entries.delete(key);
    if (cached.expires > Date.now()) {
      cache.entries.set(key, cached);
      return deliver(cached);
    }
    cache.bytes -= cached.bytes;
  }
  const pending = cache.pending.get(key);
  if (pending && !pending.controller.signal.aborted) {
    return deliver(await subscribePending(cache, key, pending, callerSignal));
  }
  // Counted per source: a search of every dataset holds one request to each, and a slow
  // source must not use up the requests of the others.
  const sourcePrefix = `${CACHE_VERSION}:${dataset.id}:`;
  let pendingForSource = 0;
  for (const pendingKey of cache.pending.keys())
    if (pendingKey.startsWith(sourcePrefix)) pendingForSource++;
  if (pendingForSource >= MAX_PENDING_PER_SOURCE)
    throw new PublicSourceError(
      "unavailable",
      "The public data service is busy. Try again shortly.",
    );
  const controller = new AbortController();
  const request = (async () => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([timeoutSignal, controller.signal]);
    try {
      const response = await fetch(`${dataset.url}${resource}`, {
        headers: {
          Accept: html ? "text/html" : "application/json",
          "User-Agent": PHEMESH_USER_AGENT,
        },
        credentials: "omit",
        redirect: "error",
        signal,
        // High-cardinality variant/region requests must not grow Next's disk
        // cache indefinitely. Keep a bounded cache of validated payloads here.
        cache: "no-store",
      });
      if (response.status === 404) {
        void response.body?.cancel().catch(() => undefined);
        if (controller.signal.aborted && !timeoutSignal.aborted) {
          throw new PublicSourceError(
            "unavailable",
            "The request to this dataset's source was cancelled.",
          );
        }
        const entry: NegativeCacheEntry = {
          kind: "not_found",
          bytes: 0,
          expires: Date.now() + NEGATIVE_404_TTL_MS,
          message: "No matching result was found in this dataset.",
        };
        storeEntry(entry);
        return entry;
      }
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        throw new PublicSourceError(
          "unavailable",
          "This dataset's source is temporarily unavailable. Try again later.",
        );
      }
      const body = await readCapped(response, cappedBytes);
      if (body === null) throw new InvalidPublicData();
      if (controller.signal.aborted && !timeoutSignal.aborted) {
        throw new PublicSourceError(
          "unavailable",
          "The request to this dataset's source was cancelled.",
        );
      }
      const value = parse(body.text);
      // Dense upstream JSON (e.g. FinnGen-MVP-UKBB Manhattan with dozens of unused LOO columns)
      // parses into a much smaller normalized object; measure retained size when raw > 8 MiB so
      // one large raw payload does not evict the entire cache.
      const retainedBytes =
        body.bytes > MAX_RESPONSE_BYTES
          ? Math.min(body.bytes, Buffer.byteLength(JSON.stringify(value), "utf8"))
          : body.bytes;
      const header = (name: string): string | undefined => {
        const value = response.headers.get(name);
        return value && value.length <= 2048 && !/[\u0000-\u001f\u007f]/u.test(value) ? value : undefined;
      };
      const etag = header("ETag"), lastModified = header("Last-Modified");
      const entry: PositiveCacheEntry = {
        kind: "ok",
        value,
        bytes: retainedBytes,
        expires: Date.now() + CACHE_TTL_MS,
        receipt: Object.freeze({
          sourceId,
          contentDigest: scientificDigest(value),
          retrievedAt: new Date(Date.now()).toISOString(),
          identityKind: "content",
          ...(etag ? { etag } : {}),
          ...(lastModified ? { lastModified } : {}),
        }),
      };
      storeEntry(entry);
      return entry;
    } catch (error) {
      if (
        error instanceof PublicSourceError ||
        error instanceof InvalidPublicData
      )
        throw error;
      if (controller.signal.aborted && !timeoutSignal.aborted) {
        throw new PublicSourceError(
          "unavailable",
          "The request to this dataset's source was cancelled.",
        );
      }
      throw new PublicSourceError(
        "unavailable",
        timeoutSignal.aborted
          ? "This dataset's source took too long to respond. Try again shortly."
          : "A connection to this dataset's source could not be completed. Try again later.",
      );
    }
  })();
  const pendingEntry: PendingEntry = { promise: request, controller, subscribers: 0 };
  cache.pending.set(key, pendingEntry);
  // A last-subscriber cancellation (or any error path) must not leave an unhandled rejection on the cleanup chain.
  void request
    .finally(() => {
      if (cache.pending.get(key) === pendingEntry) {
        cache.pending.delete(key);
      }
    })
    .catch(() => undefined);
  return deliver(await subscribePending(cache, key, pendingEntry, callerSignal));
}

export async function json<T>(
  dataset: Dataset,
  resource: string,
  parse: (value: unknown) => T,
  timeoutMs?: number,
  callerSignal?: AbortSignal,
  maxResponseBytes?: number,
): Promise<T> {
  return read(dataset, resource, (content) => {
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      throw new InvalidPublicData();
    }
    return parse(value);
  }, false, timeoutMs, callerSignal, maxResponseBytes);
}

/** Protect path identities before constructing an upstream URL. */
export function segment(value: string): string {
  if (
    !value ||
    value.length > 2048 ||
    value === "." ||
    value === ".." ||
    /[\/\\\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new PublicSourceError(
      "not_found",
      "This result identifier is not supported.",
    );
  }
  return encodeURIComponent(value);
}

/** Protect a region window the same way: an unsupported one is not found, before any request. */
export function checkedPublicRegion(window: PublicRegion): PublicRegion {
  const checked = parsePublicRegion(`${window.chrom}:${window.start}-${window.end}`);
  if (!checked) throw new PublicSourceError("not_found", "Regions must span at most 500 kb.");
  return checked;
}

