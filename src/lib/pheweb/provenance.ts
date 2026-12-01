import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import path from "node:path";
import type { Dataset } from "@/lib/datasets";
import { getPhewebPaths, localReleaseIdentity } from "./paths";
import { localSourceIdentity } from "./local-release";
import type {
  DatasetProvenance,
  ReleaseKind,
  ResultSnapshot,
  SourceReceipt,
} from "./provenance-types";

export type {
  DatasetProvenance,
  ReleaseKind,
  ResultSnapshot,
  SourceReceipt,
};

type ReceiptScope = { receipts: Map<string, SourceReceipt>; parent?: ReceiptScope };
const CAPTURE = Symbol.for("pheweb.provenance-capture.v1");
function captureStorage(): AsyncLocalStorage<ReceiptScope> {
  const scope = globalThis as typeof globalThis & { [CAPTURE]?: AsyncLocalStorage<ReceiptScope> };
  return (scope[CAPTURE] ??= new AsyncLocalStorage<ReceiptScope>());
}

const FLUSH_BYTES = 32_768;
const ESCAPE_RE = /["\\\u0000-\u001f\ud800-\udfff]/;

function jsonString(value: string): string {
  return ESCAPE_RE.test(value) ? JSON.stringify(value) : `"${value}"`;
}

type KeyShape = {
  rawKeys: readonly string[];
  sortedKeys: readonly string[];
  keyTokens: readonly string[];
};

function matchesShape(keys: readonly string[], shape: KeyShape | null): boolean {
  if (shape === null || keys.length !== shape.rawKeys.length) return false;
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i] !== shape.rawKeys[i]) return false;
  }
  return true;
}

/**
 * Stream canonical JSON directly into a SHA-256 hash without allocating cloned
 * objects or a multi-megabyte JSON string. Caches the sorted key order and
 * pre-quoted key tokens for repeated record shapes (e.g. 13k-50k variant rows).
 * Byte-for-byte identical to `JSON.stringify(canonical(value))`.
 */
export function scientificDigest(value: unknown): string {
  const hash = createHash("sha256");
  const parents = new Set<object>();
  let buffer = "";
  let lastShape: KeyShape | null = null;

  const flush = () => {
    if (buffer.length === 0) return;
    hash.update(buffer);
    buffer = "";
  };

  const write = (current: unknown): void => {
    if (current === null) {
      buffer += "null";
      return;
    }
    const type = typeof current;
    if (type === "string") {
      buffer += jsonString(current as string);
      return;
    }
    if (type === "boolean") {
      buffer += current ? "true" : "false";
      return;
    }
    if (type === "number") {
      if (!Number.isFinite(current as number)) throw new TypeError("Scientific snapshot values must be finite");
      buffer += Object.is(current, -0) ? "0" : String(current);
      return;
    }
    if (type !== "object" || current === undefined) {
      throw new TypeError("Scientific snapshot values must be JSON data");
    }
    const obj = current as object;
    if (parents.has(obj)) throw new TypeError("Scientific snapshots cannot contain cycles");
    parents.add(obj);
    try {
      if (Array.isArray(obj)) {
        buffer += "[";
        for (let i = 0; i < obj.length; i += 1) {
          if (i > 0) buffer += ",";
          write(obj[i]);
          if (buffer.length >= FLUSH_BYTES) flush();
        }
        buffer += "]";
        return;
      }
      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError("Scientific snapshot objects must be plain records");
      }
      const record = obj as Record<string, unknown>;
      const rawKeys = Object.keys(record);
      let shape = lastShape;
      if (!matchesShape(rawKeys, shape)) {
        const sortedKeys = rawKeys.slice();
        for (let i = 1; i < sortedKeys.length; i += 1) {
          if (sortedKeys[i - 1] > sortedKeys[i]) {
            sortedKeys.sort();
            break;
          }
        }
        const keyTokens = new Array<string>(sortedKeys.length);
        for (let i = 0; i < sortedKeys.length; i += 1) {
          keyTokens[i] = `${jsonString(sortedKeys[i])}:`;
        }
        shape = { rawKeys, sortedKeys, keyTokens };
        lastShape = shape;
      }
      const { sortedKeys, keyTokens } = shape!;
      buffer += "{";
      let written = 0;
      for (let i = 0; i < sortedKeys.length; i += 1) {
        const entry = record[sortedKeys[i]];
        if (entry === undefined) continue;
        if (written > 0) buffer += ",";
        written += 1;
        buffer += keyTokens[i];
        write(entry);
      }
      buffer += "}";
      if (buffer.length >= FLUSH_BYTES) flush();
    } finally {
      parents.delete(obj);
    }
  };

  write(value);
  flush();
  return hash.digest("hex");
}

export function recordSourceReceipt(receipt: SourceReceipt): void {
  const owned = Object.freeze({ ...receipt });
  const key = `${owned.sourceId}\0${owned.contentDigest}\0${owned.identityKind}`;
  for (let scope = captureStorage().getStore(); scope; scope = scope.parent) {
    // Repeated reads retain the first receipt, including its original retrieval time.
    if (!scope.receipts.has(key)) scope.receipts.set(key, owned);
  }
}

export function currentSourceReceipts(): readonly SourceReceipt[] {
  return Object.freeze([...(captureStorage().getStore()?.receipts.values() ?? [])]
    .sort((a, b) => a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : a.contentDigest.localeCompare(b.contentDigest)));
}

/** Describe only the file actually used. This never hashes an association file. */
export function localFileReceipt(file: string): SourceReceipt {
  const paths = getPhewebPaths();
  const relative = path.relative(paths.root, file).split(path.sep).join("/");
  if (relative.startsWith("../") || path.isAbsolute(relative)) throw new TypeError("Local evidence must belong to the configured dataset");
  const identity = localSourceIdentity(paths, file);
  const receipt: SourceReceipt = Object.freeze({
    sourceId: `local:${relative}`,
    ...identity,
    retrievedAt: new Date().toISOString(),
  });
  return receipt;
}

export function recordLocalFileReceipt(file: string): void {
  if (captureStorage().getStore()) recordSourceReceipt(localFileReceipt(file));
}

/** Nested result loads get their own receipts while remaining visible to their parent. */
export async function captureProvenance<T>(run: () => Promise<T>): Promise<T> {
  return captureStorage().run({ receipts: new Map(), parent: captureStorage().getStore() }, run);
}

/** `captureProvenance`, also returning the receipts the load recorded. */
export function withProvenanceCapture<T>(run: () => Promise<T>): Promise<{ value: T; receipts: readonly SourceReceipt[] }> {
  return captureProvenance(async () => ({ value: await run(), receipts: currentSourceReceipts() }));
}

export function getDatasetProvenance(dataset: Dataset): DatasetProvenance {
  if (dataset.source === "local") return { datasetId: dataset.id, ...localReleaseIdentity() };
  // A live upstream's URL/API/build identify its namespace, not an immutable data release.
  const namespace = scientificDigest({ id: dataset.id, url: dataset.url, api: dataset.publicApi, build: dataset.genomeBuild });
  return { datasetId: dataset.id, releaseId: `public-${dataset.id}-live-${namespace.slice(0, 16)}`, releaseKind: "live_fingerprint" };
}

/**
 * Digests of payload objects already hashed, per identity. A cached source is hashed
 * once rather than on every page render, export and comparison that reads it; like
 * every shared payload, it must not be mutated.
 */
const payloadDigests = new WeakMap<object, Map<string, string>>();

function snapshotDigest(identity: Readonly<Record<string, unknown>>, payload: unknown): string {
  if (typeof payload !== "object" || payload === null) return scientificDigest({ ...identity, payload });
  const key = scientificDigest(identity);
  let digests = payloadDigests.get(payload);
  if (!digests) payloadDigests.set(payload, digests = new Map());
  let digest = digests.get(key);
  if (digest === undefined) digests.set(key, digest = scientificDigest({ ...identity, payload }));
  return digest;
}

/**
 * Hash the SAME scientific payload/query in page and export loaders. Receipts are
 * attached evidence, not hash inputs: an incidental catalog request, retrieval time
 * or output format must not alter the identity of an otherwise identical result.
 */
export function buildResultSnapshot(input: {
  dataset: Dataset | DatasetProvenance;
  query: unknown;
  payload: unknown;
  transformVersions?: Readonly<Record<string, string>>;
  receipts?: readonly SourceReceipt[];
}): ResultSnapshot {
  const dataset = "source" in input.dataset ? getDatasetProvenance(input.dataset) : input.dataset;
  const digest = snapshotDigest({
    schema: "pheweb-result-snapshot-v1",
    dataset,
    query: input.query,
    transformVersions: input.transformVersions ?? {},
  }, input.payload);
  return Object.freeze({
    ...dataset,
    snapshotId: `snapshot-v1-${digest}`,
    sources: Object.freeze((input.receipts ?? currentSourceReceipts()).map((receipt) => Object.freeze({ ...receipt }))),
  });
}
