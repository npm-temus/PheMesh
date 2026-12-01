import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REPLAY_BUNDLE_VERSION = 1 as const;

export const PRESERVED_RESPONSE_HEADERS = [
  "content-type",
  "content-range",
  "content-length",
  "accept-ranges",
  "etag",
  "last-modified",
  "content-encoding",
] as const;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const ACTIVE_ENV_HANDLE_KEY = Symbol.for("phemesh.replay-fetch.env-handle.v1");

export type ReplayMode = "record" | "replay";

export interface ReplayBundleManifest {
  readonly version: typeof REPLAY_BUNDLE_VERSION;
  readonly createdAt: string;
  readonly entryCount: number;
  readonly uniqueBlobCount: number;
  readonly totalRawBytes: number;
  readonly sha256Index: string;
}

export type ReplayErrorKind = "timeout" | "network_error";

export interface ReplayIndexEntry {
  readonly key: string;
  readonly method: string;
  readonly url: string;
  readonly range: string | null;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodySha256: string;
  readonly byteLength: number;
  readonly recordedAt: string;
  readonly errorKind?: ReplayErrorKind;
  readonly errorMessage?: string;
}

export interface ReplayFetchOptions {
  readonly mode: ReplayMode;
  readonly bundlePath: string;
  /**
   * When true (default in replay mode), any request missing from the replay bundle
   * throws `ReplayMissError` immediately with zero network access.
   */
  readonly strictOffline?: boolean;
  /** Verify manifest & every referenced blob SHA-256 when installing replay mode (default `true`). */
  readonly verifyOnLoad?: boolean;
  /** Optional underlying fetch implementation (defaults to the current `globalThis.fetch`). */
  readonly baseFetch?: typeof fetch;
}

export interface ReplayFetchStats {
  readonly mode: ReplayMode;
  readonly bundlePath: string;
  readonly resolvedDir: string;
  readonly totalRequests: number;
  readonly recordedCount: number;
  readonly replayHits: number;
  readonly replayMisses: number;
  readonly entryCount: number;
  readonly uniqueBlobCount: number;
  readonly totalRawBytes: number;
  readonly deduplicatedBytesSaved: number;
  readonly active: boolean;
}

export interface ReplayPackResult {
  readonly outPath: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly manifest: ReplayBundleManifest;
}

export interface ReplayIntegrityReport {
  readonly ok: true;
  readonly bundlePath: string;
  readonly entryCount: number;
  readonly uniqueBlobCount: number;
  readonly totalRawBytes: number;
  readonly sha256Index: string;
  readonly manifestPresent: boolean;
}

export interface ReplayFetchHandle {
  readonly mode: ReplayMode;
  readonly bundlePath: string;
  readonly resolvedDir: string;
  stats(): ReplayFetchStats;
  flush(): ReplayBundleManifest;
  packToTarGz(outPath: string): ReplayPackResult;
  verifyIntegrity(): ReplayIntegrityReport;
  restore(): void;
}

export class ReplayMissError extends Error {
  readonly method: string;
  readonly url: string;
  readonly range: string | null;
  readonly key: string;

  constructor(method: string, url: string, range: string | null, key: string) {
    super(
      `Replay bundle miss (strict offline mode): no recorded response for ${key}`,
    );
    this.name = "ReplayMissError";
    this.method = method;
    this.url = url;
    this.range = range;
    this.key = key;
  }
}

export class ReplayIntegrityError extends Error {
  readonly bundlePath: string;
  readonly detail: string;

  constructor(bundlePath: string, detail: string) {
    super(`Replay bundle integrity verification failed (${bundlePath}): ${detail}`);
    this.name = "ReplayIntegrityError";
    this.bundlePath = bundlePath;
    this.detail = detail;
  }
}

export interface RequestDescriptor {
  readonly method: string;
  readonly url: string;
  readonly range: string | null;
  readonly key: string;
  readonly signal: AbortSignal | null;
}

type ArchiveKind = "tgz" | "tzst" | null;

function detectArchiveKind(targetPath: string): ArchiveKind {
  const lower = targetPath.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tgz";
  if (lower.endsWith(".tar.zst") || lower.endsWith(".tzst")) return "tzst";
  return null;
}

function sha256Hex(data: Uint8Array | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function isNullBodyResponse(method: string, status: number): boolean {
  return method === "HEAD" || NULL_BODY_STATUSES.has(status);
}

function isRequestLike(input: unknown): input is Request {
  return (
    typeof input === "object" &&
    input !== null &&
    "url" in input &&
    typeof (input as { url?: unknown }).url === "string"
  );
}

export function canonicalizeReplayUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return rawUrl.trim();
  }
}

function extractHeaderCaseInsensitive(
  headers: HeadersInit | undefined | null,
  targetLowerName: string,
): string | null {
  if (!headers) return null;
  // Headers instance (or duck-typed Headers from another realm)
  if (typeof (headers as Headers).forEach === "function") {
    let found: string | null = null;
    (headers as Headers).forEach((value, key) => {
      if (key.toLowerCase() === targetLowerName) {
        found = value;
      }
    });
    return found;
  }
  if (Array.isArray(headers)) {
    let found: string | null = null;
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2 && String(pair[0]).toLowerCase() === targetLowerName) {
        found = String(pair[1]);
      }
    }
    return found;
  }
  if (typeof headers === "object") {
    for (const [key, value] of Object.entries(headers as Record<string, string | undefined>)) {
      if (key.toLowerCase() === targetLowerName && typeof value === "string") {
        return value;
      }
    }
  }
  return null;
}

export function buildReplayKey(
  method: string,
  canonicalUrl: string,
  range: string | null,
): string {
  return range !== null
    ? `${method} ${canonicalUrl} [Range: ${range}]`
    : `${method} ${canonicalUrl}`;
}

export function extractRequestDescriptor(
  input: RequestInfo | URL,
  init?: RequestInit,
): RequestDescriptor {
  let rawUrl: string;
  let reqMethod: string | undefined;
  let reqHeaders: HeadersInit | undefined;
  let reqSignal: AbortSignal | null = null;

  if (typeof input === "string") {
    rawUrl = input;
  } else if (isRequestLike(input)) {
    rawUrl = input.url;
    reqMethod = input.method;
    reqHeaders = input.headers;
    reqSignal = input.signal ?? null;
  } else {
    rawUrl = String(input);
  }

  const method = (init?.method ?? reqMethod ?? "GET").trim().toUpperCase() || "GET";
  const url = canonicalizeReplayUrl(rawUrl);

  // Per Fetch spec, init.headers replaces Request.headers when provided.
  const effectiveHeaders = init?.headers !== undefined ? init.headers : reqHeaders;
  const rawRange = extractHeaderCaseInsensitive(effectiveHeaders, "range");
  const trimmedRange = rawRange !== null ? rawRange.trim() : "";
  const range = trimmedRange.length > 0 ? trimmedRange : null;
  const signal = init?.signal !== undefined ? (init.signal ?? null) : reqSignal;

  return {
    method,
    url,
    range,
    key: buildReplayKey(method, url, range),
    signal,
  };
}

function capturePreservedHeaders(
  response: Response,
  method: string,
  status: number,
  bodyByteLength: number,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of PRESERVED_RESPONSE_HEADERS) {
    const val = response.headers.get(name);
    if (val !== null) {
      out[name] = val;
    }
  }

  if (isNullBodyResponse(method, status)) {
    // Preserve upstream content-length and content-encoding verbatim on HEAD / 204 / 304.
    return out;
  }

  // Node's undici fetch transparently decompresses gzip/br/deflate/zstd payloads when
  // reading response.arrayBuffer(), while leaving content-encoding and compressed
  // content-length on response.headers. Strip content-encoding and reconcile content-length
  // with the recorded decoded bytes so downstream readers (readCapped, readBoundedBytes,
  // generic-filehandle2) see exact byte lengths and never double-decompress.
  const encoding = out["content-encoding"]?.trim().toLowerCase();
  if (encoding && encoding !== "identity") {
    delete out["content-encoding"];
    out["content-length"] = String(bodyByteLength);
  } else {
    if (encoding === "identity") {
      delete out["content-encoding"];
    }
    if (out["content-length"] !== undefined) {
      const declared = Number(out["content-length"]);
      if (!Number.isSafeInteger(declared) || declared !== bodyByteLength) {
        out["content-length"] = String(bodyByteLength);
      }
    }
  }

  return out;
}

function makeReplayResponse(
  method: string,
  status: number,
  statusText: string,
  headers: Readonly<Record<string, string>>,
  bytes: Uint8Array,
): Response {
  const init: ResponseInit = {
    status,
    statusText,
    headers: { ...headers },
  };
  if (isNullBodyResponse(method, status)) {
    return new Response(null, init);
  }
  // Allocate an isolated Uint8Array copy (byteOffset === 0) so pooled Buffers never leak
  // and even 0-byte 200 OK responses expose a non-null ReadableStream `response.body`.
  return new Response(new Uint8Array(bytes), init);
}

function atomicWriteFileSync(targetPath: string, data: Uint8Array | string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  try {
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

function assertNotSymlink(filePath: string, bundlePath: string): fs.Stats {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new ReplayIntegrityError(bundlePath, `missing required file: ${path.basename(filePath)}`);
  }
  if (stat.isSymbolicLink()) {
    throw new ReplayIntegrityError(bundlePath, `refusing symlink inside replay bundle: ${filePath}`);
  }
  return stat;
}

function parseIndexEntry(rawLine: string, lineNumber: number, bundlePath: string): ReplayIndexEntry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine);
  } catch {
    throw new ReplayIntegrityError(bundlePath, `invalid JSON in index.ndjson at line ${lineNumber}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ReplayIntegrityError(bundlePath, `index.ndjson line ${lineNumber} must be a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;
  const errorKind =
    obj.errorKind === "timeout" || obj.errorKind === "network_error"
      ? (obj.errorKind as ReplayErrorKind)
      : obj.errorKind === undefined
        ? undefined
        : null;
  const statusValid =
    typeof obj.status === "number" &&
    Number.isInteger(obj.status) &&
    (errorKind ? obj.status === 0 : obj.status >= 100 && obj.status <= 599);
  if (
    errorKind === null ||
    (obj.errorMessage !== undefined && typeof obj.errorMessage !== "string") ||
    typeof obj.key !== "string" ||
    typeof obj.method !== "string" ||
    typeof obj.url !== "string" ||
    (obj.range !== null && typeof obj.range !== "string") ||
    !statusValid ||
    typeof obj.statusText !== "string" ||
    typeof obj.headers !== "object" ||
    obj.headers === null ||
    Array.isArray(obj.headers) ||
    typeof obj.bodySha256 !== "string" ||
    !SHA256_HEX_RE.test(obj.bodySha256) ||
    typeof obj.byteLength !== "number" ||
    !Number.isSafeInteger(obj.byteLength) ||
    obj.byteLength < 0 ||
    typeof obj.recordedAt !== "string"
  ) {
    throw new ReplayIntegrityError(bundlePath, `malformed index.ndjson entry at line ${lineNumber}`);
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw new ReplayIntegrityError(bundlePath, `non-string header value at line ${lineNumber}`);
    }
    headers[k.toLowerCase()] = v;
  }
  const canonicalUrl = canonicalizeReplayUrl(obj.url);
  const method = obj.method.trim().toUpperCase();
  const range = obj.range !== null && obj.range.trim().length > 0 ? obj.range.trim() : null;
  const expectedKey = buildReplayKey(method, canonicalUrl, range);
  if (obj.key !== expectedKey) {
    throw new ReplayIntegrityError(
      bundlePath,
      `index.ndjson line ${lineNumber} key mismatch (${obj.key} !== ${expectedKey})`,
    );
  }
  return {
    key: expectedKey,
    method,
    url: canonicalUrl,
    range,
    status: obj.status as number,
    statusText: obj.statusText,
    headers,
    bodySha256: obj.bodySha256,
    byteLength: obj.byteLength,
    recordedAt: obj.recordedAt,
    ...(errorKind ? { errorKind } : {}),
    ...(typeof obj.errorMessage === "string" ? { errorMessage: obj.errorMessage } : {}),
  };
}

function parseManifestFile(manifestPath: string, bundlePath: string): ReplayBundleManifest {
  const stat = assertNotSymlink(manifestPath, bundlePath);
  if (!stat.isFile()) {
    throw new ReplayIntegrityError(bundlePath, "manifest.json is not a regular file");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    throw new ReplayIntegrityError(bundlePath, "manifest.json is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ReplayIntegrityError(bundlePath, "manifest.json must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.version !== REPLAY_BUNDLE_VERSION ||
    typeof obj.createdAt !== "string" ||
    typeof obj.entryCount !== "number" ||
    !Number.isSafeInteger(obj.entryCount) ||
    obj.entryCount < 0 ||
    typeof obj.uniqueBlobCount !== "number" ||
    !Number.isSafeInteger(obj.uniqueBlobCount) ||
    obj.uniqueBlobCount < 0 ||
    typeof obj.totalRawBytes !== "number" ||
    !Number.isSafeInteger(obj.totalRawBytes) ||
    obj.totalRawBytes < 0 ||
    typeof obj.sha256Index !== "string" ||
    !SHA256_HEX_RE.test(obj.sha256Index)
  ) {
    throw new ReplayIntegrityError(bundlePath, "manifest.json failed schema validation");
  }
  return {
    version: REPLAY_BUNDLE_VERSION,
    createdAt: obj.createdAt,
    entryCount: obj.entryCount,
    uniqueBlobCount: obj.uniqueBlobCount,
    totalRawBytes: obj.totalRawBytes,
    sha256Index: obj.sha256Index,
  };
}

function runTarList(archivePath: string, kind: Exclude<ArchiveKind, null>): string[] {
  const args =
    kind === "tgz"
      ? ["-tzf", archivePath]
      : ["--zstd", "-tf", archivePath];
  let stdout: string;
  try {
    stdout = execFileSync("tar", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  } catch (err) {
    if (kind === "tzst") {
      stdout = execFileSync("tar", ["-I", "zstd", "-tf", archivePath], {
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      });
    } else {
      throw err;
    }
  }
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function runTarExtract(archivePath: string, kind: Exclude<ArchiveKind, null>, destDir: string): void {
  const args =
    kind === "tgz"
      ? ["-xzf", archivePath, "-C", destDir]
      : ["--zstd", "-xf", archivePath, "-C", destDir];
  try {
    execFileSync("tar", args, { stdio: "pipe" });
  } catch (err) {
    if (kind === "tzst") {
      execFileSync("tar", ["-I", "zstd", "-xf", archivePath, "-C", destDir], { stdio: "pipe" });
    } else {
      throw err;
    }
  }
}

function validateArchiveEntryPaths(entries: readonly string[], archivePath: string): void {
  for (const rawEntry of entries) {
    const normalized = rawEntry.replace(/^\.\//, "");
    if (
      normalized.includes("\0") ||
      normalized.startsWith("/") ||
      normalized.startsWith("\\") ||
      normalized.split(/[\\/]/).includes("..")
    ) {
      throw new ReplayIntegrityError(
        archivePath,
        `unsafe path entry inside replay archive: ${rawEntry}`,
      );
    }
  }
}

function extractArchiveToTemp(
  archivePath: string,
  kind: Exclude<ArchiveKind, null>,
): { readonly resolvedDir: string; readonly tempDir: string } {
  const stat = fs.statSync(archivePath);
  if (!stat.isFile()) {
    throw new ReplayIntegrityError(archivePath, "replay archive path is not a regular file");
  }
  const entries = runTarList(archivePath, kind);
  validateArchiveEntryPaths(entries, archivePath);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "phemesh-replay-"));
  try {
    runTarExtract(archivePath, kind, tempDir);
    if (fs.existsSync(path.join(tempDir, "index.ndjson"))) {
      return { resolvedDir: tempDir, tempDir };
    }
    const children = fs
      .readdirSync(tempDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."));
    if (children.length === 1) {
      const nested = path.join(tempDir, children[0].name);
      if (fs.existsSync(path.join(nested, "index.ndjson"))) {
        return { resolvedDir: nested, tempDir };
      }
    }
    throw new ReplayIntegrityError(archivePath, "extracted archive does not contain index.ndjson");
  } catch (err) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw err;
  }
}

function loadAndVerifyBundleDirectory(
  bundleDir: string,
  displayPath: string,
  verifyBlobs: boolean,
): {
  readonly entriesByKey: Map<string, ReplayIndexEntry>;
  readonly blobSizes: Map<string, number>;
  readonly manifest: ReplayBundleManifest;
  readonly manifestPresent: boolean;
} {
  const indexPath = path.join(bundleDir, "index.ndjson");
  const indexStat = assertNotSymlink(indexPath, displayPath);
  if (!indexStat.isFile()) {
    throw new ReplayIntegrityError(displayPath, "index.ndjson is not a regular file");
  }
  const rawIndexBytes = fs.readFileSync(indexPath);
  const sha256Index = sha256Hex(rawIndexBytes);
  const rawIndexText = rawIndexBytes.toString("utf8");

  const entriesByKey = new Map<string, ReplayIndexEntry>();
  const lines = rawIndexText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const entry = parseIndexEntry(trimmed, i + 1, displayPath);
    entriesByKey.set(entry.key, entry);
  }

  const blobSizes = new Map<string, number>();
  for (const entry of entriesByKey.values()) {
    const prev = blobSizes.get(entry.bodySha256);
    if (prev !== undefined && prev !== entry.byteLength) {
      throw new ReplayIntegrityError(
        displayPath,
        `conflicting byteLength for blob ${entry.bodySha256}: ${prev} vs ${entry.byteLength}`,
      );
    }
    blobSizes.set(entry.bodySha256, entry.byteLength);
  }

  const blobsDir = path.join(bundleDir, "blobs");
  if (verifyBlobs) {
    for (const [blobHash, expectedLen] of blobSizes.entries()) {
      const blobPath = path.join(blobsDir, `${blobHash}.bin`);
      const blobStat = assertNotSymlink(blobPath, displayPath);
      if (!blobStat.isFile()) {
        throw new ReplayIntegrityError(displayPath, `blob ${blobHash}.bin is not a regular file`);
      }
      const bytes = fs.readFileSync(blobPath);
      if (bytes.byteLength !== expectedLen) {
        throw new ReplayIntegrityError(
          displayPath,
          `blob ${blobHash}.bin byteLength mismatch (expected ${expectedLen}, got ${bytes.byteLength})`,
        );
      }
      const actualHash = sha256Hex(bytes);
      if (actualHash !== blobHash) {
        throw new ReplayIntegrityError(
          displayPath,
          `blob ${blobHash}.bin SHA-256 mismatch (computed ${actualHash})`,
        );
      }
    }
  }

  let totalRawBytes = 0;
  for (const len of blobSizes.values()) totalRawBytes += len;

  const manifestPath = path.join(bundleDir, "manifest.json");
  let manifestPresent = false;
  let manifest: ReplayBundleManifest;
  if (fs.existsSync(manifestPath)) {
    manifestPresent = true;
    manifest = parseManifestFile(manifestPath, displayPath);
    if (verifyBlobs) {
      if (manifest.sha256Index !== sha256Index) {
        throw new ReplayIntegrityError(
          displayPath,
          `manifest.json sha256Index mismatch (manifest ${manifest.sha256Index} !== index.ndjson ${sha256Index})`,
        );
      }
      if (manifest.entryCount !== entriesByKey.size) {
        throw new ReplayIntegrityError(
          displayPath,
          `manifest.json entryCount mismatch (manifest ${manifest.entryCount} !== index ${entriesByKey.size})`,
        );
      }
      if (manifest.uniqueBlobCount !== blobSizes.size) {
        throw new ReplayIntegrityError(
          displayPath,
          `manifest.json uniqueBlobCount mismatch (manifest ${manifest.uniqueBlobCount} !== blobs ${blobSizes.size})`,
        );
      }
      if (manifest.totalRawBytes !== totalRawBytes) {
        throw new ReplayIntegrityError(
          displayPath,
          `manifest.json totalRawBytes mismatch (manifest ${manifest.totalRawBytes} !== blobs ${totalRawBytes})`,
        );
      }
    }
  } else {
    manifest = {
      version: REPLAY_BUNDLE_VERSION,
      createdAt: new Date(indexStat.mtimeMs).toISOString(),
      entryCount: entriesByKey.size,
      uniqueBlobCount: blobSizes.size,
      totalRawBytes,
      sha256Index,
    };
  }

  return { entriesByKey, blobSizes, manifest, manifestPresent };
}

/**
 * Verify the full SHA-256 integrity of a replay bundle directory or `.tar.gz`/`.tgz`/`.tar.zst` archive.
 * Throws `ReplayIntegrityError` on any tampered manifest, index, or blob payload.
 */
export function verifyReplayBundleIntegrity(bundlePath: string): ReplayIntegrityReport {
  const resolved = path.resolve(bundlePath);
  const archiveKind = detectArchiveKind(resolved);
  let tempDir: string | null = null;
  let targetDir = resolved;
  try {
    if (archiveKind !== null) {
      const extracted = extractArchiveToTemp(resolved, archiveKind);
      targetDir = extracted.resolvedDir;
      tempDir = extracted.tempDir;
    } else if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      throw new ReplayIntegrityError(resolved, "replay bundle directory does not exist");
    }
    const { entriesByKey, blobSizes, manifest, manifestPresent } = loadAndVerifyBundleDirectory(
      targetDir,
      resolved,
      true,
    );
    return {
      ok: true,
      bundlePath: resolved,
      entryCount: entriesByKey.size,
      uniqueBlobCount: blobSizes.size,
      totalRawBytes: manifest.totalRawBytes,
      sha256Index: manifest.sha256Index,
      manifestPresent,
    };
  } finally {
    if (tempDir !== null) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

function makeAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  if (signal.reason !== undefined) return new Error(String(signal.reason));
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

/**
 * Wrap `globalThis.fetch` in transparent `"record"` or strict-offline `"replay"` mode.
 *
 * - In `"record"` mode, every outbound HTTP/S3/LD response (including `HEAD` and
 *   `206 Partial Content` binary BGZF Range responses from `@gmod/tabix` /
 *   `generic-filehandle2`) is content-addressed into `blobs/<sha256>.bin` and
 *   indexed in `index.ndjson` + `manifest.json`.
 * - In `"replay"` mode, loads a directory or `.tar.gz`/`.tgz`/`.tar.zst` bundle,
 *   verifies SHA-256 integrity, serves exact responses with zero network access,
 *   and throws `ReplayMissError` on any unrecorded request when `strictOffline !== false`.
 */
export function installReplayFetch(options: ReplayFetchOptions): ReplayFetchHandle {
  const { mode } = options;
  const resolvedBundlePath = path.resolve(options.bundlePath);
  const strictOffline = options.strictOffline ?? true;
  const verifyOnLoad = options.verifyOnLoad ?? true;
  const previousGlobalFetch = globalThis.fetch;
  const underlyingFetch = options.baseFetch ?? previousGlobalFetch;

  let tempExtractDir: string | null = null;
  let resolvedDir: string;
  let entriesByKey = new Map<string, ReplayIndexEntry>();
  const writtenBlobs = new Set<string>();
  let loadedManifest: ReplayBundleManifest | null = null;
  const createdAt = new Date().toISOString();

  if (mode === "record") {
    if (detectArchiveKind(resolvedBundlePath) !== null) {
      throw new Error(
        `Record mode requires a directory bundlePath (use handle.packToTarGz(...) after recording): ${resolvedBundlePath}`,
      );
    }
    resolvedDir = resolvedBundlePath;
    fs.mkdirSync(path.join(resolvedDir, "blobs"), { recursive: true });

    // Resume gracefully if recording into a directory with an existing index.ndjson.
    const existingIndex = path.join(resolvedDir, "index.ndjson");
    if (fs.existsSync(existingIndex)) {
      const existing = loadAndVerifyBundleDirectory(resolvedDir, resolvedBundlePath, false);
      entriesByKey = existing.entriesByKey;
      for (const blobHash of existing.blobSizes.keys()) {
        if (fs.existsSync(path.join(resolvedDir, "blobs", `${blobHash}.bin`))) {
          writtenBlobs.add(blobHash);
        }
      }
      loadedManifest = existing.manifest;
    }
  } else {
    const archiveKind = detectArchiveKind(resolvedBundlePath);
    if (archiveKind !== null) {
      const extracted = extractArchiveToTemp(resolvedBundlePath, archiveKind);
      resolvedDir = extracted.resolvedDir;
      tempExtractDir = extracted.tempDir;
    } else {
      if (!fs.existsSync(resolvedBundlePath) || !fs.statSync(resolvedBundlePath).isDirectory()) {
        throw new ReplayIntegrityError(
          resolvedBundlePath,
          "replay bundle directory does not exist",
        );
      }
      resolvedDir = resolvedBundlePath;
    }
    try {
      const loaded = loadAndVerifyBundleDirectory(
        resolvedDir,
        resolvedBundlePath,
        verifyOnLoad,
      );
      entriesByKey = loaded.entriesByKey;
      loadedManifest = loaded.manifest;
    } catch (err) {
      if (tempExtractDir !== null) {
        fs.rmSync(tempExtractDir, { recursive: true, force: true });
      }
      throw err;
    }
  }

  let totalRequests = 0;
  let recordedCount = 0;
  let replayHits = 0;
  let replayMisses = 0;
  let dirty = mode === "record" && !fs.existsSync(path.join(resolvedDir, "manifest.json"));
  let active = true;

  const blobsDir = path.join(resolvedDir, "blobs");
  const indexPath = path.join(resolvedDir, "index.ndjson");
  const manifestPath = path.join(resolvedDir, "manifest.json");

  const computeBlobTotals = (): {
    uniqueBlobCount: number;
    totalRawBytes: number;
    logicalBytes: number;
  } => {
    const uniqueSizes = new Map<string, number>();
    let logicalBytes = 0;
    for (const entry of entriesByKey.values()) {
      logicalBytes += entry.byteLength;
      if (!uniqueSizes.has(entry.bodySha256)) {
        uniqueSizes.set(entry.bodySha256, entry.byteLength);
      }
    }
    let totalRawBytes = 0;
    for (const size of uniqueSizes.values()) totalRawBytes += size;
    return {
      uniqueBlobCount: uniqueSizes.size,
      totalRawBytes,
      logicalBytes,
    };
  };

  const flush = (): ReplayBundleManifest => {
    if (mode === "replay") {
      if (loadedManifest) return loadedManifest;
      const totals = computeBlobTotals();
      const rawIndex = fs.existsSync(indexPath) ? fs.readFileSync(indexPath) : Buffer.alloc(0);
      return {
        version: REPLAY_BUNDLE_VERSION,
        createdAt,
        entryCount: entriesByKey.size,
        uniqueBlobCount: totals.uniqueBlobCount,
        totalRawBytes: totals.totalRawBytes,
        sha256Index: sha256Hex(rawIndex),
      };
    }

    fs.mkdirSync(blobsDir, { recursive: true });
    const sorted = [...entriesByKey.values()].sort((a, b) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
    );
    const ndjson =
      sorted.length > 0
        ? `${sorted.map((entry) => JSON.stringify(entry)).join("\n")}\n`
        : "";
    const ndjsonBytes = Buffer.from(ndjson, "utf8");
    const sha256Index = sha256Hex(ndjsonBytes);
    atomicWriteFileSync(indexPath, ndjsonBytes);

    const totals = computeBlobTotals();
    const manifest: ReplayBundleManifest = {
      version: REPLAY_BUNDLE_VERSION,
      createdAt,
      entryCount: sorted.length,
      uniqueBlobCount: totals.uniqueBlobCount,
      totalRawBytes: totals.totalRawBytes,
      sha256Index,
    };
    atomicWriteFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    loadedManifest = manifest;
    dirty = false;
    return manifest;
  };

  const wrappedFetch: typeof fetch = async (input, init) => {
    totalRequests += 1;
    const desc = extractRequestDescriptor(input, init);

    if (mode === "record") {
      let response: Response;
      try {
        response = await underlyingFetch(input, init);
      } catch (err) {
        const emptyBuf = Buffer.alloc(0);
        const emptySha = sha256Hex(emptyBuf);
        if (!writtenBlobs.has(emptySha)) {
          const blobPath = path.join(blobsDir, `${emptySha}.bin`);
          if (!fs.existsSync(blobPath)) {
            atomicWriteFileSync(blobPath, emptyBuf);
          }
          writtenBlobs.add(emptySha);
        }
        const errName = err instanceof Error ? err.name : "";
        const errMsg = err instanceof Error ? err.message : String(err);
        const isTimeout =
          errName === "AbortError" ||
          errName === "TimeoutError" ||
          desc.signal?.aborted === true ||
          /abort|timeout/i.test(errMsg);
        const errorKind: ReplayErrorKind = isTimeout ? "timeout" : "network_error";
        // Do not overwrite an already-recorded HTTP response with a transient transport error
        // unless no entry exists for this key yet.
        if (!entriesByKey.has(desc.key)) {
          const entry: ReplayIndexEntry = {
            key: desc.key,
            method: desc.method,
            url: desc.url,
            range: desc.range,
            status: 0,
            statusText: "",
            headers: {},
            bodySha256: emptySha,
            byteLength: 0,
            recordedAt: new Date().toISOString(),
            errorKind,
            errorMessage: errMsg,
          };
          entriesByKey.set(entry.key, entry);
          recordedCount += 1;
          dirty = true;
          fs.appendFileSync(indexPath, `${JSON.stringify(entry)}\n`, "utf8");
        }
        throw err;
      }
      const nullBody = isNullBodyResponse(desc.method, response.status);
      const bodyBuffer = nullBody
        ? Buffer.alloc(0)
        : Buffer.from(await response.arrayBuffer());
      const bodySha256 = sha256Hex(bodyBuffer);
      const headers = capturePreservedHeaders(
        response,
        desc.method,
        response.status,
        bodyBuffer.byteLength,
      );

      if (!writtenBlobs.has(bodySha256)) {
        const blobPath = path.join(blobsDir, `${bodySha256}.bin`);
        if (!fs.existsSync(blobPath)) {
          atomicWriteFileSync(blobPath, bodyBuffer);
        }
        writtenBlobs.add(bodySha256);
      }

      const entry: ReplayIndexEntry = {
        key: desc.key,
        method: desc.method,
        url: desc.url,
        range: desc.range,
        status: response.status,
        statusText: response.statusText,
        headers,
        bodySha256,
        byteLength: bodyBuffer.byteLength,
        recordedAt: new Date().toISOString(),
      };
      entriesByKey.set(entry.key, entry);
      recordedCount += 1;
      dirty = true;
      // Crash-resilient incremental append; flush() compacts & sorts deterministically.
      fs.appendFileSync(indexPath, `${JSON.stringify(entry)}\n`, "utf8");

      return makeReplayResponse(
        desc.method,
        entry.status,
        entry.statusText,
        entry.headers,
        bodyBuffer,
      );
    }

    // Replay mode
    if (desc.signal?.aborted) {
      throw makeAbortError(desc.signal);
    }

    const entry = entriesByKey.get(desc.key);
    if (!entry) {
      replayMisses += 1;
      if (strictOffline) {
        throw new ReplayMissError(desc.method, desc.url, desc.range, desc.key);
      }
      return underlyingFetch(input, init);
    }

    if (entry.errorKind === "timeout") {
      replayHits += 1;
      throw new DOMException(
        entry.errorMessage || "The operation was aborted.",
        "AbortError",
      );
    }
    if (entry.errorKind === "network_error") {
      replayHits += 1;
      throw new TypeError(entry.errorMessage || "fetch failed");
    }

    const blobPath = path.join(blobsDir, `${entry.bodySha256}.bin`);
    const blobStat = assertNotSymlink(blobPath, resolvedBundlePath);
    if (!blobStat.isFile()) {
      throw new ReplayIntegrityError(
        resolvedBundlePath,
        `blob ${entry.bodySha256}.bin is not a regular file`,
      );
    }
    const bodyBuffer = fs.readFileSync(blobPath);
    if (bodyBuffer.byteLength !== entry.byteLength) {
      throw new ReplayIntegrityError(
        resolvedBundlePath,
        `blob ${entry.bodySha256}.bin byteLength mismatch on read (expected ${entry.byteLength}, got ${bodyBuffer.byteLength})`,
      );
    }
    const actualHash = sha256Hex(bodyBuffer);
    if (actualHash !== entry.bodySha256) {
      throw new ReplayIntegrityError(
        resolvedBundlePath,
        `blob ${entry.bodySha256}.bin SHA-256 mismatch on read (computed ${actualHash})`,
      );
    }

    replayHits += 1;
    return makeReplayResponse(
      entry.method,
      entry.status,
      entry.statusText,
      entry.headers,
      bodyBuffer,
    );
  };

  globalThis.fetch = wrappedFetch;

  const handle: ReplayFetchHandle = {
    mode,
    bundlePath: resolvedBundlePath,
    resolvedDir,
    stats(): ReplayFetchStats {
      const totals = computeBlobTotals();
      return {
        mode,
        bundlePath: resolvedBundlePath,
        resolvedDir,
        totalRequests,
        recordedCount,
        replayHits,
        replayMisses,
        entryCount: entriesByKey.size,
        uniqueBlobCount: totals.uniqueBlobCount,
        totalRawBytes: totals.totalRawBytes,
        deduplicatedBytesSaved: Math.max(0, totals.logicalBytes - totals.totalRawBytes),
        active,
      };
    },
    flush,
    packToTarGz(outPath: string): ReplayPackResult {
      const manifest = flush();
      fs.mkdirSync(blobsDir, { recursive: true });
      const resolvedOut = path.resolve(outPath);
      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      const tmpOut = path.join(
        path.dirname(resolvedOut),
        `.${path.basename(resolvedOut)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
      );
      try {
        execFileSync(
          "tar",
          ["-czf", tmpOut, "-C", resolvedDir, "manifest.json", "index.ndjson", "blobs"],
          {
            env: { ...process.env, COPYFILE_DISABLE: "1" },
            stdio: "pipe",
          },
        );
        fs.renameSync(tmpOut, resolvedOut);
      } catch (err) {
        try {
          fs.rmSync(tmpOut, { force: true });
        } catch {
          // Ignore cleanup failure.
        }
        throw err;
      }
      const archiveBytes = fs.readFileSync(resolvedOut);
      return {
        outPath: resolvedOut,
        sha256: sha256Hex(archiveBytes),
        byteLength: archiveBytes.byteLength,
        manifest,
      };
    },
    verifyIntegrity(): ReplayIntegrityReport {
      if (mode === "record" && dirty) {
        flush();
      }
      const loaded = loadAndVerifyBundleDirectory(resolvedDir, resolvedBundlePath, true);
      return {
        ok: true,
        bundlePath: resolvedBundlePath,
        entryCount: loaded.entriesByKey.size,
        uniqueBlobCount: loaded.blobSizes.size,
        totalRawBytes: loaded.manifest.totalRawBytes,
        sha256Index: loaded.manifest.sha256Index,
        manifestPresent: loaded.manifestPresent,
      };
    },
    restore(): void {
      if (!active) return;
      active = false;
      if (mode === "record" && dirty) {
        try {
          flush();
        } catch {
          // Best-effort flush on restore; always restore globalThis.fetch.
        }
      }
      if (globalThis.fetch === wrappedFetch) {
        globalThis.fetch = previousGlobalFetch;
      }
      const scope = globalThis as typeof globalThis & {
        [ACTIVE_ENV_HANDLE_KEY]?: ReplayFetchHandle;
      };
      if (scope[ACTIVE_ENV_HANDLE_KEY] === handle) {
        Reflect.deleteProperty(scope, ACTIVE_ENV_HANDLE_KEY);
      }
      if (tempExtractDir !== null) {
        fs.rmSync(tempExtractDir, { recursive: true, force: true });
        tempExtractDir = null;
      }
    },
  };

  return handle;
}

/**
 * Automatically install record or replay fetch wrapping from environment variables:
 * - `PHEMESH_REPLAY_BUNDLE`: path to bundle directory or `.tar.gz`/`.tgz`/`.tar.zst` archive (replay mode)
 * - `PHEMESH_REPLAY_RECORD`: path to output directory (record mode)
 * - `PHEMESH_REPLAY_STRICT_OFFLINE`: `"false"` / `"0"` disables strict offline miss errors (default `"true"`)
 *
 * Idempotent across repeated calls while a handle remains active.
 */
export function maybeInstallReplayFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReplayFetchHandle | null {
  const scope = globalThis as typeof globalThis & {
    [ACTIVE_ENV_HANDLE_KEY]?: ReplayFetchHandle;
  };
  const existing = scope[ACTIVE_ENV_HANDLE_KEY];
  if (existing && existing.stats().active) {
    return existing;
  }

  const replayPath = env.PHEMESH_REPLAY_BUNDLE?.trim();
  const recordPath = env.PHEMESH_REPLAY_RECORD?.trim();
  if (replayPath && recordPath) {
    throw new Error(
      "Both PHEMESH_REPLAY_BUNDLE and PHEMESH_REPLAY_RECORD are set; configure only one mode.",
    );
  }
  if (!replayPath && !recordPath) {
    return null;
  }

  const rawStrict = env.PHEMESH_REPLAY_STRICT_OFFLINE?.trim().toLowerCase();
  const strictOffline = rawStrict !== "false" && rawStrict !== "0";

  const handle = installReplayFetch({
    mode: replayPath ? "replay" : "record",
    bundlePath: (replayPath ?? recordPath)!,
    strictOffline,
  });
  scope[ACTIVE_ENV_HANDLE_KEY] = handle;
  return handle;
}
