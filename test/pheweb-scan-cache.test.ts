import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serialize } from "node:v8";
import { gzipSync } from "node:zlib";
import { configuredDiskScanLimits, manhattanCacheKey, persistentManhattanScan, persistentScan, scanCacheKey } from "@/lib/pheweb/scan-cache";
import type { ManhattanScan, SeriesScan } from "@/lib/pheweb/series-scan";

const directories: string[] = [];
async function temporaryDirectory() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb-scan-cache-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});
const scan: SeriesScan = {
  consequenceCategory: "all", annotatedVariants: 0,
  phenocode: "test", total: 2, candidates: [], densityBins: [],
  sortedPvals: new Float64Array([0.00000001, 0.5]),
  mafOfSortedPvals: new Float64Array([0.01, Number.NaN]),
  medianPval: 0.5, medianAutosomalPval: 0.5, autosomalCount: 2,
  significantVariants: { genomeWide: 1, candidate: 1 },
};

describe("persistent scan cache", () => {
  it.each([3, 4])("recomputes snapshots predating the corrected candidates and autosomal median (version %i)", async (version) => {
    const directory = await temporaryDirectory();
    const previous = { ...scan };
    Reflect.deleteProperty(previous, "medianAutosomalPval");
    await fs.writeFile(path.join(directory, "key.bin.gz"), gzipSync(serialize({ version, key: "key", scan: previous })));
    const compute = vi.fn(async () => scan);
    expect(await persistentScan("key", "test", compute, directory)).toEqual(scan);
    expect(await persistentScan("key", "test", compute, directory)).toEqual(scan);
    expect(compute).toHaveBeenCalledTimes(1);
  });
  it("separates consequence categories and restores annotation metadata", async () => {
    const directory = await temporaryDirectory();
    const source = path.join(directory, "data.gz");
    await fs.writeFile(source, "annotated data");
    const all = await scanCacheKey(source, "release");
    const lof = await scanCacheKey(source, "release", undefined, "lof");
    const nonsyn = await scanCacheKey(source, "release", undefined, "nonsyn");
    expect(new Set([all, lof, nonsyn]).size).toBe(3);
    expect(await scanCacheKey(source, "release", { min: 0.002, max: 0.03 }, "lof")).not.toBe(lof);
    const annotated: SeriesScan = { ...scan, consequenceCategory: "lof", annotatedVariants: 5 };
    const compute = vi.fn(async () => annotated);
    await persistentScan(lof, "test", compute, directory);
    expect(await persistentScan(lof, "test", compute, directory)).toEqual(annotated);
    expect(compute).toHaveBeenCalledTimes(1);
  });
  it("restores typed arrays, missing MAF and exact counts without rescanning", async () => {
    const directory = await temporaryDirectory();
    const compute = vi.fn(async () => scan);
    await persistentScan("key", "test", compute, directory);
    const restored = await persistentScan("key", "test", compute, directory);
    expect(restored).toEqual(scan);
    expect(restored.sortedPvals).toBeInstanceOf(Float64Array);
    expect(Number.isNaN(restored.mafOfSortedPvals[1])).toBe(true);
    expect(compute).toHaveBeenCalledTimes(1);
  });
  it("rebuilds a corrupt snapshot and subsequently reuses the repaired file", async () => {
    const directory = await temporaryDirectory();
    await fs.writeFile(path.join(directory, "key.bin.gz"), "truncated");
    const compute = vi.fn(async () => scan);
    await persistentScan("key", "test", compute, directory);
    await persistentScan("key", "test", compute, directory);
    expect(compute).toHaveBeenCalledTimes(1);
  });
  it("invalidates for changed source data, paths, and release identity", async () => {
    const directory = await temporaryDirectory();
    const source = path.join(directory, "data.gz");
    await fs.writeFile(source, "original");
    const first = await scanCacheKey(source, "release1");
    expect(await scanCacheKey(source, "release1")).toBe(first);
    expect(await scanCacheKey(source, "release2")).not.toBe(first);
    await fs.writeFile(source, "replacement data");
    expect(await scanCacheKey(source, "release1")).not.toBe(first);
    const other = path.join(directory, "other.gz");
    await fs.copyFile(source, other);
    expect(await scanCacheKey(other, "release1")).not.toBe(await scanCacheKey(source, "release1"));
  });
  it("keeps exact custom bounds separate from other ranges and the unfiltered scan", async () => {
    const directory = await temporaryDirectory();
    const source = path.join(directory, "data.gz");
    await fs.writeFile(source, "data");
    const bounded = await scanCacheKey(source, "release", { min: 0.002, max: 0.03 });
    expect(await scanCacheKey(source, "release", { min: 0.002, max: 0.03 })).toBe(bounded);
    expect(await scanCacheKey(source, "release")).not.toBe(bounded);
    expect(await scanCacheKey(source, "release", { min: 0.003, max: 0.03 })).not.toBe(bounded);
    expect(await scanCacheKey(source, "release", { min: 0.002, max: 0.04 })).not.toBe(bounded);
    const customScan: SeriesScan = { ...scan, afBounds: { min: 0.002, max: 0.03 } };
    const compute = vi.fn(async () => customScan);
    await persistentScan(bounded, "test", compute, directory);
    expect((await persistentScan(bounded, "test", compute, directory)).afBounds).toEqual(customScan.afBounds);
    expect(compute).toHaveBeenCalledTimes(1);
  });
  it("serves source data and logs a warning when the cache location cannot be written", async () => {
    const directory = await temporaryDirectory();
    const blocker = path.join(directory, "file");
    await fs.writeFile(blocker, "not a directory");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await persistentScan("key", "test", async () => scan, blocker)).toEqual(scan);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("[scan-cache] Failed to write scan snapshot for test:"),
        expect.any(String),
      );
    } finally {
      warn.mockRestore();
    }
  });
  it("honors PHEWEB_SCAN_CACHE_MAX_ENTRIES when valid and falls back to default otherwise", () => {
    vi.stubEnv("PHEWEB_SCAN_CACHE_MAX_ENTRIES", "512");
    expect(configuredDiskScanLimits().entries).toBe(512);
    vi.stubEnv("PHEWEB_SCAN_CACHE_MAX_ENTRIES", "0");
    expect(configuredDiskScanLimits().entries).toBe(128);
    vi.stubEnv("PHEWEB_SCAN_CACHE_MAX_ENTRIES", "invalid");
    expect(configuredDiskScanLimits().entries).toBe(128);
    vi.unstubAllEnvs();
  });
  it("separates consequence categories and restores their availability counts", async () => {
    const directory = await temporaryDirectory();
    const source = path.join(directory, "data.gz");
    await fs.writeFile(source, "data");
    const keys = await Promise.all((["all", "lof", "nonsyn"] as const).map((category) =>
      scanCacheKey(source, "release", undefined, category)));
    expect(new Set(keys).size).toBe(3);
    expect(await scanCacheKey(source, "release")).toBe(keys[0]);
    const annotated: SeriesScan = { ...scan, consequenceCategory: "lof", annotatedVariants: 12 };
    const compute = vi.fn(async () => annotated);
    await persistentScan(keys[1], "test", compute, directory);
    expect(await persistentScan(keys[1], "test", compute, directory)).toEqual(annotated);
    expect(compute).toHaveBeenCalledTimes(1);
  });
  it("propagates source errors and retries on the next call", async () => {
    const directory = await temporaryDirectory();
    await expect(persistentScan("key", "test", async () => { throw new Error("source missing"); }, directory))
      .rejects.toThrow("source missing");
    expect(await persistentScan("key", "test", async () => scan, directory)).toEqual(scan);
  });
});

it("bounds compressed and expanded snapshot reads before deserialization", async () => {
  const directory = await temporaryDirectory();
  const limits = { compressedBytes: 1024, expandedBytes: 100, bytes: 4096, entries: 2, ttlMs: 60_000 };
  const key = "a".repeat(64);
  await fs.writeFile(path.join(directory, `${key}.bin.gz`), gzipSync(Buffer.alloc(10_000)));
  const compute = vi.fn(async () => scan);
  expect(await persistentScan(key, "test", compute, directory, {}, limits)).toBe(scan);
  expect(compute).toHaveBeenCalledOnce();
  await fs.writeFile(path.join(directory, `${key}.bin.gz`), Buffer.alloc(1025));
  expect(await persistentScan(key, "test", compute, directory, {}, limits)).toBe(scan);
  expect(compute).toHaveBeenCalledTimes(2);
});
it("prunes only owned snapshots under entry and byte budgets", async () => {
  const directory = await temporaryDirectory();
  const limits = { compressedBytes: 1024 * 1024, expandedBytes: 1024 * 1024, bytes: 2 * 1024 * 1024, entries: 2, ttlMs: 60_000 };
  const [a, b, c] = ["a", "b", "c"].map(char => char.repeat(64));
  await fs.writeFile(path.join(directory, "notes.bin.gz"), "unrelated");
  for (const key of [a, b]) await persistentScan(key, "test", async () => scan, directory, {}, limits);
  const earlier = new Date(Date.now() - 10_000);
  await fs.utimes(path.join(directory, `${b}.bin.gz`), earlier, earlier);
  await persistentScan(a, "test", async () => scan, directory, {}, limits);
  await persistentScan(c, "test", async () => scan, directory, {}, limits);
  expect((await fs.readdir(directory)).sort()).toEqual([`${a}.bin.gz`, `${c}.bin.gz`, "notes.bin.gz"].sort());
  const size = (await fs.stat(path.join(directory, `${a}.bin.gz`))).size;
  await persistentScan(b, "test", async () => scan, directory, {}, { ...limits, bytes: size + 10 });
  const snapshots = (await fs.readdir(directory)).filter(name => /^[a-f0-9]{64}\.bin\.gz$/.test(name));
  expect(snapshots).toHaveLength(1);
});
it("expires old snapshots, respects active cache locks, and recovers stale cache locks", async () => {
  const directory = await temporaryDirectory();
  const key = "d".repeat(64);
  await persistentScan(key, "test", async () => scan, directory);
  const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  await fs.utimes(path.join(directory, `${key}.bin.gz`), expired, expired);
  const compute = vi.fn(async () => scan);
  await persistentScan(key, "test", compute, directory);
  expect(compute).toHaveBeenCalledOnce();

  // A fresh lock owned by an active process must be respected without overwriting or removing it.
  const lockPath = path.join(directory, ".scan-cache.lock");
  await fs.writeFile(lockPath, "another active process");
  const blockedKey = "e".repeat(64);
  expect(await persistentScan(blockedKey, "test", async () => scan, directory)).toBe(scan);
  expect(await fs.readdir(directory)).not.toContain(`${blockedKey}.bin.gz`);
  expect(await fs.readFile(lockPath, "utf8")).toBe("another active process");

  // A stale lock (>60s old, e.g. from a crashed process) is reclaimed so snapshots resume writing.
  await fs.utimes(lockPath, expired, expired);
  const recoveredCompute = vi.fn(async () => scan);
  expect(await persistentScan(blockedKey, "test", recoveredCompute, directory)).toBe(scan);
  expect(await persistentScan(blockedKey, "test", recoveredCompute, directory)).toEqual(scan);
  expect(recoveredCompute).toHaveBeenCalledOnce();
  const entries = await fs.readdir(directory);
  expect(entries).toContain(`${blockedKey}.bin.gz`);
  expect(entries).not.toContain(".scan-cache.lock");
  expect(entries.some((name) => name.includes(".stale"))).toBe(false);
});
it("propagates abort during the cache read path without recomputing", async () => {
  const directory = await temporaryDirectory();
  const key = "f".repeat(64);
  await fs.writeFile(path.join(directory, `${key}.bin.gz`), Buffer.alloc(8 * 1024 * 1024));
  const controller = new AbortController();
  const compute = vi.fn(async () => scan);
  const pending = persistentScan(key, "test", compute, directory, { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 0);
  try { await expect(pending).rejects.toMatchObject({ name: "AbortError" }); }
  finally { clearTimeout(timer); }
  expect(compute).not.toHaveBeenCalled();
});

it("removes only owned orphan temporary files while holding the cache commit lock", async () => {
  const directory = await temporaryDirectory();
  const key = "a".repeat(64);
  const owned = `${key}.bin.gz.11111111-1111-4111-8111-111111111111.tmp`;
  const unrelated = ["notes.tmp", `${key}.bin.gz.not-a-uuid.tmp`];
  for (const file of [owned, ...unrelated]) await fs.writeFile(path.join(directory, file), "orphan");
  await persistentScan(key, "test", async () => scan, directory);
  const remaining = await fs.readdir(directory);
  expect(remaining).not.toContain(owned);
  expect(remaining).toContain(`${key}.bin.gz`);
  for (const file of unrelated) expect(remaining).toContain(file);
  expect(remaining).not.toContain(".scan-cache.lock");
});

const compact: ManhattanScan = {
  phenocode: scan.phenocode, consequenceCategory: scan.consequenceCategory,
  annotatedVariants: scan.annotatedVariants, total: scan.total,
  candidates: scan.candidates, densityBins: scan.densityBins,
};

it("restores compact plots across loads without QQ arrays and invalidates their source identity", async () => {
  const directory = await temporaryDirectory();
  const source = path.join(directory, "source.gz");
  await fs.writeFile(source, "source-v1");
  const key = await manhattanCacheKey(source, "release");
  expect(key).not.toBe(await scanCacheKey(source, "release"));
  expect(key).not.toBe(await manhattanCacheKey(source, "other-release"));
  expect(key).not.toBe(await manhattanCacheKey(source, "release", undefined, "lof"));
  expect(key).not.toBe(await manhattanCacheKey(source, "release", { min: .01, max: .03 }));
  const compute = vi.fn(async () => compact);
  await persistentManhattanScan(key, "test", compute, directory);
  const restored = await persistentManhattanScan(key, "test", compute, directory);
  expect(restored).toEqual(compact);
  expect(restored).not.toHaveProperty("sortedPvals");
  expect(compute).toHaveBeenCalledOnce();
  await fs.writeFile(source, "source-v2 changed");
  expect(await manhattanCacheKey(source, "release")).not.toBe(key);
});

it("rejects a full scan in a compact entry and a compact entry in a full-scan namespace", async () => {
  const directory = await temporaryDirectory();
  const key = "a".repeat(64);
  const file = path.join(directory, `${key}.bin.gz`);
  await fs.writeFile(file, gzipSync(serialize({ version: "manhattan-v1", key, scan })));
  const compactCompute = vi.fn(async () => compact);
  expect(await persistentManhattanScan(key, "test", compactCompute, directory)).toBe(compact);
  expect(compactCompute).toHaveBeenCalledOnce();
  const fullCompute = vi.fn(async () => scan);
  expect(await persistentScan(key, "test", fullCompute, directory)).toBe(scan);
  expect(fullCompute).toHaveBeenCalledOnce();
  await persistentManhattanScan(key, "test", compactCompute, directory);
  expect(compactCompute).toHaveBeenCalledTimes(2);
});

it("shares disk pruning limits between full and compact snapshots", async () => {
  const directory = await temporaryDirectory();
  const limits = { compressedBytes: 1024 * 1024, expandedBytes: 1024 * 1024, bytes: 1024 * 1024, entries: 1, ttlMs: 60_000 };
  const fullKey = "b".repeat(64), compactKey = "c".repeat(64);
  await persistentScan(fullKey, "test", async () => scan, directory, {}, limits);
  await persistentManhattanScan(compactKey, "test", async () => compact, directory, {}, limits);
  expect(await fs.readdir(directory)).toEqual([`${compactKey}.bin.gz`]);
});

it("rejects mismatched filter identities and forged full-scan arrays in otherwise valid envelopes", async () => {
  const directory = await temporaryDirectory();
  const key = "d".repeat(64);
  const file = path.join(directory, `${key}.bin.gz`);
  const options = { expected: { consequenceCategory: "all" as const } };
  const compactCompute = vi.fn(async () => compact);
  for (const bad of [{ ...compact, consequenceCategory: "lof" }, { ...compact, afBounds: { min: .01, max: .03 } }]) {
    await fs.writeFile(file, gzipSync(serialize({ version: "manhattan-v1", key, scan: bad })));
    expect(await persistentManhattanScan(key, "test", compactCompute, directory, options)).toBe(compact);
  }
  expect(compactCompute).toHaveBeenCalledTimes(2);
  const fullCompute = vi.fn(async () => scan);
  for (const bad of [{ ...scan, consequenceCategory: "lof" }, { ...scan, sortedPvals: [1e-8, .5] }]) {
    await fs.writeFile(file, gzipSync(serialize({ version: 5, key, scan: bad })));
    expect(await persistentScan(key, "test", fullCompute, directory, options)).toBe(scan);
  }
  expect(fullCompute).toHaveBeenCalledTimes(2);
});

it("does not evict existing snapshots when an incoming snapshot exceeds disk limits", async () => {
  const directory = await temporaryDirectory();
  const baseLimits = { compressedBytes: 1024 * 1024, expandedBytes: 1024 * 1024, bytes: 1024 * 1024, entries: 4, ttlMs: 60_000 };
  const keptKey = "a".repeat(64);
  const oversizedKey = "b".repeat(64);
  await persistentScan(keptKey, "test", async () => scan, directory, {}, baseLimits);
  const keptSize = (await fs.stat(path.join(directory, `${keptKey}.bin.gz`))).size;
  expect(keptSize).toBeGreaterThan(10);

  // Incoming snapshot exceeds total byte budget -> must return without evicting keptKey.
  await persistentScan(oversizedKey, "test", async () => scan, directory, {}, { ...baseLimits, bytes: keptSize - 1 });
  expect(await fs.readdir(directory)).toEqual([`${keptKey}.bin.gz`]);

  // Zero entry limit -> must also return without evicting keptKey.
  await persistentScan(oversizedKey, "test", async () => scan, directory, {}, { ...baseLimits, entries: 0 });
  expect(await fs.readdir(directory)).toEqual([`${keptKey}.bin.gz`]);
});

it("waits for .scan-cache.lock release when PHEWEB_SCAN_CACHE_WAIT_LOCK_MS is set", async () => {
  const directory = await temporaryDirectory();
  const lockPath = path.join(directory, ".scan-cache.lock");
  await fs.writeFile(lockPath, "");
  vi.stubEnv("PHEWEB_SCAN_CACHE_WAIT_LOCK_MS", "2000");
  try {
    const key = "e".repeat(64);
    const releaseTimer = setTimeout(() => {
      void fs.unlink(lockPath).catch(() => undefined);
    }, 60);
    try {
      await persistentScan(key, "test", async () => scan, directory);
    } finally {
      clearTimeout(releaseTimer);
    }
    expect(await fs.readdir(directory)).toContain(`${key}.bin.gz`);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("honors PHEWEB_SCAN_CACHE_TTL_DAYS including 0 for no time-based expiry", () => {
  try {
    vi.stubEnv("PHEWEB_SCAN_CACHE_TTL_DAYS", "365");
    expect(configuredDiskScanLimits().ttlMs).toBe(365 * 24 * 60 * 60 * 1000);
    vi.stubEnv("PHEWEB_SCAN_CACHE_TTL_DAYS", "0");
    expect(configuredDiskScanLimits().ttlMs).toBe(Number.POSITIVE_INFINITY);
    vi.stubEnv("PHEWEB_SCAN_CACHE_TTL_DAYS", "-5");
    expect(configuredDiskScanLimits().ttlMs).toBe(7 * 24 * 60 * 60 * 1000);
  } finally {
    vi.unstubAllEnvs();
  }
});
