import "server-only";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { deserialize, serialize } from "node:v8";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import type { CompactQqScan, ManhattanScan, QqCapableScan, QqSample, SeriesScan } from "./series-scan";
import plotContract from "@/lib/plots/contracts/plot-contract.json";
import type { AfBounds } from "@/lib/association-filters/frequency";
import { parseConsequenceCategory, type ConsequenceCategory } from "@/lib/consequences";
import { checkScanAbort, type ScanOptions } from "./scan-errors";
const compress = promisify(gzip), decompress = promisify(gunzip);
export const SCAN_VERSION = 5;
export const DISK_SCAN_LIMITS = Object.freeze({
  compressedBytes: 64 * 1024 * 1024,
  expandedBytes: 256 * 1024 * 1024,
  bytes: 2 * 1024 * 1024 * 1024,
  entries: 128,
  ttlMs: 7 * 24 * 60 * 60 * 1000
});
type DiskLimits = Readonly<{
  compressedBytes: number;
  expandedBytes: number;
  bytes: number;
  entries: number;
  ttlMs: number;
}>;
/** Resolve effective disk cache limits, honoring `PHEWEB_SCAN_CACHE_MAX_ENTRIES` and `PHEWEB_SCAN_CACHE_TTL_DAYS` (`0` = no expiry) when set. */
export function configuredDiskScanLimits(): DiskLimits {
  let entries: number = DISK_SCAN_LIMITS.entries;
  let ttlMs: number = DISK_SCAN_LIMITS.ttlMs;
  const rawEntries = process.env.PHEWEB_SCAN_CACHE_MAX_ENTRIES?.trim();
  if (rawEntries) {
    const parsed = Number(rawEntries);
    if (Number.isSafeInteger(parsed) && parsed >= 1) entries = parsed;
  }
  const rawTtlDays = process.env.PHEWEB_SCAN_CACHE_TTL_DAYS?.trim();
  if (rawTtlDays !== undefined && rawTtlDays !== "") {
    const parsed = Number(rawTtlDays);
    if (parsed === 0) {
      ttlMs = Number.POSITIVE_INFINITY;
    } else if (Number.isFinite(parsed) && parsed > 0) {
      ttlMs = Math.round(parsed * 24 * 60 * 60 * 1000);
    }
  }
  if (entries === DISK_SCAN_LIMITS.entries && ttlMs === DISK_SCAN_LIMITS.ttlMs) return DISK_SCAN_LIMITS;
  return { ...DISK_SCAN_LIMITS, entries, ttlMs };
}
type SnapshotOptions = ScanOptions & {
  expected?: Pick<ManhattanScan, "consequenceCategory" | "afBounds">;
};
export async function scanCacheKey(source: string, releaseId: string, bounds?: AfBounds, category: ConsequenceCategory = "all"): Promise<string> {
  const stat = await fs.stat(source);
  return createHash("sha256").update(JSON.stringify([SCAN_VERSION, "source_af", process.versions.v8, source, releaseId, stat.size, stat.mtimeMs, stat.ctimeMs, category, ...(bounds ? [bounds.min, bounds.max] : [])])).digest("hex");
}
/** Distinct from full-scan keys even when all source inputs agree. */
export async function manhattanCacheKey(source: string, releaseId: string, bounds?: AfBounds, category: ConsequenceCategory = "all"): Promise<string> {
  const sourceKey = await scanCacheKey(source, releaseId, bounds, category);
  return createHash("sha256").update(`manhattan-v1:${sourceKey}`).digest("hex");
}
/** Compact pre-sampled QQ snapshot key (drops raw length-N Float64Arrays, shrinking snapshots from up to 186 MB to <2 MB). */
export async function qqCacheKey(source: string, releaseId: string, bounds?: AfBounds, category: ConsequenceCategory = "all"): Promise<string> {
  const sourceKey = await scanCacheKey(source, releaseId, bounds, category);
  return createHash("sha256").update(`qq-v1:${plotContract.qq_algorithm_version}:${sourceKey}`).digest("hex");
}
function validQqSample(value: unknown, total: number): value is QqSample {
  if (!value || typeof value !== "object") return false;
  const sample = value as QqSample;
  if (sample.confidence !== plotContract.qq.confidence
    || sample.maxPoints !== plotContract.qq.max_points
    || sample.algorithmVersion !== plotContract.qq_algorithm_version
    || sample.overall?.count !== total
    || !Array.isArray(sample.overall?.points)
    || !Array.isArray(sample.strata)
    || sample.strata.length !== plotContract.qq.maf_strata.length) {
    return false;
  }
  return sample.strata.every((stratum, index) => {
    const expected = plotContract.qq.maf_strata[index];
    return Boolean(stratum)
      && stratum.min === expected.min
      && stratum.max === expected.max
      && stratum.includeMax === expected.include_max
      && Number.isSafeInteger(stratum.count) && stratum.count >= 0 && stratum.count <= total
      && Array.isArray(stratum.points);
  });
}
/** The fields every snapshot format carries; each format's predicate below adds its own. */
function validScanBase(value: unknown, phenocode: string): value is ManhattanScan {
  if (!value || typeof value !== "object") return false;
  const scan = value as ManhattanScan;
  return scan.phenocode === phenocode && Number.isSafeInteger(scan.total) && scan.total >= 0
    && parseConsequenceCategory(scan.consequenceCategory) !== null
    && Number.isSafeInteger(scan.annotatedVariants) && scan.annotatedVariants >= 0
    && Array.isArray(scan.candidates) && Array.isArray(scan.densityBins);
}
/** The whole-series QQ summary that compact QQ and full scans both carry. */
function validQqSummary(scan: QqCapableScan): boolean {
  return Number.isSafeInteger(scan.autosomalCount) && scan.autosomalCount >= 0 && scan.autosomalCount <= scan.total
    && (scan.autosomalCount === 0 ? scan.medianAutosomalPval === null : typeof scan.medianAutosomalPval === "number" && Number.isFinite(scan.medianAutosomalPval) && scan.medianAutosomalPval >= 0 && scan.medianAutosomalPval <= 1)
    && Number.isSafeInteger(scan.significantVariants?.genomeWide) && Number.isSafeInteger(scan.significantVariants?.candidate);
}
function validManhattanScan(value: unknown, phenocode: string): value is ManhattanScan {
  return validScanBase(value, phenocode)
    && !("sortedPvals" in value) && !("mafOfSortedPvals" in value) && !("qqSample" in value);
}
function validQqScan(value: unknown, phenocode: string): value is CompactQqScan {
  if (!validScanBase(value, phenocode)) return false;
  const scan = value as CompactQqScan;
  return !("sortedPvals" in scan) && !("mafOfSortedPvals" in scan)
    && validQqSample(scan.qqSample, scan.total) && validQqSummary(scan);
}
function validScan(value: unknown, phenocode: string): value is SeriesScan {
  if (!validScanBase(value, phenocode)) return false;
  const scan = value as SeriesScan;
  return scan.sortedPvals instanceof Float64Array && scan.sortedPvals.length === scan.total
    && scan.mafOfSortedPvals instanceof Float64Array && scan.mafOfSortedPvals.length === scan.total
    && (scan.qqSample === undefined || validQqSample(scan.qqSample, scan.total))
    && validQqSummary(scan);
}
async function boundedRead(file: string, options: ScanOptions, maximum: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of createReadStream(file, { highWaterMark: 64 * 1024, signal: options.signal })) {
    checkScanAbort(options);
    total += chunk.length;
    if (total > maximum)
      throw new Error("Oversized scan snapshot");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
/** Reclaim an abandoned `.scan-cache.lock` left behind by a crashed writer after 60 s. */
const STALE_LOCK_MS = 60_000;
const ORPHAN_TMP_RE = /^[a-f0-9]{64}\.bin\.gz\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.tmp$/;
const SNAPSHOT_FILE_RE = /^[a-f0-9]{64}\.bin\.gz$/;

async function acquireCommitLock(lockPath: string): Promise<fs.FileHandle | null> {
  try {
    return await fs.open(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = await fs.stat(lockPath).catch(() => null);
    if (!stat || Date.now() - stat.mtimeMs <= STALE_LOCK_MS) {
      return null; // An active competing process owns the transaction; serving results does not wait.
    }
    // Atomically move the stale lock aside before unlinking so two concurrent
    // reclaimers cannot unlink each other's freshly created lockfile.
    const staleCopy = `${lockPath}.${randomUUID()}.stale`;
    try {
      await fs.rename(lockPath, staleCopy);
    } catch {
      return null;
    }
    await fs.unlink(staleCopy).catch(() => undefined);
    try {
      return await fs.open(lockPath, "wx", 0o600);
    } catch (retryError) {
      if ((retryError as NodeJS.ErrnoException).code === "EEXIST") return null;
      throw retryError;
    }
  }
}

const MAX_LOCK_WAIT_MS = 60_000;

function configuredLockWaitMs(): number {
  const raw = process.env.PHEWEB_SCAN_CACHE_WAIT_LOCK_MS?.trim();
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(MAX_LOCK_WAIT_MS, Math.round(parsed));
}

async function acquireCommitLockWithWait(
  lockPath: string,
  options: ScanOptions,
): Promise<fs.FileHandle | null> {
  const first = await acquireCommitLock(lockPath);
  if (first) return first;
  const waitMs = configuredLockWaitMs();
  if (waitMs <= 0) return null;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    checkScanAbort(options);
    const delay = Math.min(50, Math.max(10, deadline - Date.now()));
    await new Promise((resolve) => setTimeout(resolve, delay));
    checkScanAbort(options);
    const handle = await acquireCommitLock(lockPath);
    if (handle) return handle;
  }
  return null;
}

async function commit(directory: string, file: string, bytes: Buffer, options: ScanOptions, limits: DiskLimits) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const lockPath = path.join(directory, ".scan-cache.lock");
  const lock = await acquireCommitLockWithWait(lockPath, options);
  if (!lock) return;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    checkScanAbort(options);
    const names = await fs.readdir(directory);
    const orphanTemps: string[] = [];
    const snapshotFiles: string[] = [];
    for (const name of names) {
      if (ORPHAN_TMP_RE.test(name)) {
        orphanTemps.push(path.join(directory, name));
      } else if (SNAPSHOT_FILE_RE.test(name)) {
        snapshotFiles.push(path.join(directory, name));
      }
    }
    // Temps are created only inside this exclusive transaction. Any owned temp
    // already present belongs to an interrupted writer, regardless of age.
    const [, stats] = await Promise.all([
      orphanTemps.length > 0
        ? Promise.all(orphanTemps.map((candidate) => fs.unlink(candidate).catch(() => undefined)))
        : Promise.resolve(),
      Promise.all(
        snapshotFiles.map(async (candidate) => ({
          candidate,
          stat: await fs.stat(candidate).catch(() => null),
        })),
      ),
    ]);
    checkScanAbort(options);
    const now = Date.now();
    const expiredFiles: string[] = [];
    const entries: {
      file: string;
      bytes: number;
      accessed: number;
    }[] = [];
    for (const { candidate, stat } of stats) {
      if (!stat?.isFile()) continue;
      if (now - stat.mtimeMs > limits.ttlMs) {
        expiredFiles.push(candidate);
        continue;
      }
      if (candidate !== file) {
        entries.push({ file: candidate, bytes: stat.size, accessed: stat.mtimeMs });
      }
    }
    if (expiredFiles.length > 0) {
      await Promise.all(expiredFiles.map((candidate) => fs.unlink(candidate).catch(() => undefined)));
    }
    if (bytes.length > limits.bytes || limits.entries < 1)
      return;
    entries.sort((a, b) => a.accessed - b.accessed);
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    while (entries.length && (entries.length + 1 > limits.entries || total + bytes.length > limits.bytes)) {
      const oldest = entries.shift()!;
      await fs.unlink(oldest.file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      total -= oldest.bytes;
    }
    await fs.writeFile(temporary, bytes, { mode: 0o600, signal: options.signal });
    checkScanAbort(options);
    await fs.rename(temporary, file);
  }
  finally {
    await fs.unlink(temporary).catch(() => {
    });
    await lock.close();
    await fs.unlink(lockPath).catch(() => {
    });
  }
}
/** Serialized sizes of the scans this module read or wrote, so memory budgets need not serialize them again. */
const serializedBytes = new WeakMap<ManhattanScan, number>();
export function knownScanBytes(scan: ManhattanScan): number | undefined {
  return serializedBytes.get(scan);
}
/** `PHEWEB_SCAN_CACHE_DIR`, else `.next/cache/pheweb-scans` under the working directory; read on every call. */
export function defaultScanCacheDir(): string {
  return process.env.PHEWEB_SCAN_CACHE_DIR || path.join(process.cwd(), ".next/cache/pheweb-scans");
}
/** Optional acceleration. Cancellation never becomes a fresh source computation. */
export async function persistentScan(key: string, phenocode: string, compute: () => Promise<SeriesScan>, directory = defaultScanCacheDir(), options: SnapshotOptions = {}, limits: DiskLimits = configuredDiskScanLimits()): Promise<SeriesScan> {
  return persistentSnapshot(key, phenocode, compute, validScan, SCAN_VERSION, directory, options, limits);
}
/** Manhattan snapshots never contain the full sorted QQ arrays. Budgets are shared with full scans. */
export async function persistentManhattanScan(key: string, phenocode: string, compute: () => Promise<ManhattanScan>, directory = defaultScanCacheDir(), options: SnapshotOptions = {}, limits: DiskLimits = configuredDiskScanLimits()): Promise<ManhattanScan> {
  return persistentSnapshot(key, phenocode, compute, validManhattanScan, "manhattan-v1", directory, options, limits);
}
/** Compact pre-sampled QQ snapshots drop raw length-N Float64Arrays, avoiding the 64 MiB disk cache cliff. */
export async function persistentQqScan(key: string, phenocode: string, compute: () => Promise<CompactQqScan>, directory = defaultScanCacheDir(), options: SnapshotOptions = {}, limits: DiskLimits = configuredDiskScanLimits()): Promise<CompactQqScan> {
  return persistentSnapshot(key, phenocode, compute, validQqScan, "qq-v1", directory, options, limits);
}
async function persistentSnapshot<T extends ManhattanScan>(
  key: string, phenocode: string, compute: () => Promise<T>, valid: (value: unknown, phenocode: string) => value is T,
  version: number | string, directory: string, options: SnapshotOptions, limits: DiskLimits,
): Promise<T> {
  checkScanAbort(options);
  const file = path.join(directory, `${key}.bin.gz`);
  try {
    const stat = await fs.stat(file);
    if (stat.size > limits.compressedBytes || Date.now() - stat.mtimeMs > limits.ttlMs)
      throw new Error("Expired or oversized scan snapshot");
    const input = await boundedRead(file, options, limits.compressedBytes);
    const expanded = await decompress(input, { maxOutputLength: limits.expandedBytes });
    checkScanAbort(options);
    const entry = deserialize(expanded);
    if (entry.version === version && entry.key === key && valid(entry.scan, phenocode)
      && (!options.expected || (entry.scan.consequenceCategory === options.expected.consequenceCategory
        && entry.scan.afBounds?.min === options.expected.afBounds?.min
        && entry.scan.afBounds?.max === options.expected.afBounds?.max))) {
      serializedBytes.set(entry.scan, expanded.length);
      const now = new Date();
      // Best-effort LRU touch; do not block returning the deserialized scan on filesystem metadata I/O.
      void fs.utimes(file, now, now).catch(() => undefined);
      return entry.scan;
    }
  }
  catch {
    checkScanAbort(options);
  }
  const scan = await compute();
  checkScanAbort(options);
  try {
    const expanded = serialize({ version, key, scan });
    serializedBytes.set(scan, expanded.length);
    if (expanded.length > limits.expandedBytes)
      return scan;
    const bytes = await compress(expanded, { level: 1 });
    checkScanAbort(options);
    if (bytes.length <= limits.compressedBytes)
      await commit(directory, file, bytes, options, limits);
  }
  catch (error) {
    checkScanAbort(options);
    console.warn(
      `[scan-cache] Failed to write scan snapshot for ${phenocode}:`,
      error instanceof Error ? error.message : String(error),
    );
  }
  return scan;
}
