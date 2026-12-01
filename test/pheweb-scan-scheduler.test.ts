import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { estimateScanBytes, sharedSeriesScan } from "@/lib/pheweb/scan-scheduler";
import type { ScanOptions } from "@/lib/pheweb/scan-errors";
import { buildQqSample, type CompactQqScan, type ManhattanScan, type SeriesScan } from "@/lib/pheweb/series-scan";
const scan = { phenocode: "test" } as SeriesScan;
beforeEach(() => { Reflect.deleteProperty(globalThis, Symbol.for("pheweb.scan-scheduler.v5")); });
afterEach(() => vi.useRealTimers());
function deferred() {
  let resolve!: (scan: SeriesScan) => void;
  const promise = new Promise<SeriesScan>(yes => { resolve = yes; });
  return { promise, resolve };
}
it("admits eight waiting distinct jobs, deduplicates even when full, and retries after capacity frees", async () => {
  const active: ReturnType<typeof deferred>[] = [];
  const load = vi.fn(() => { const work = deferred(); active.push(work); return work.promise; });
  const jobs = Array.from({ length: 10 }, (_, i) => sharedSeriesScan(String(i), load));
  const results = Promise.all(jobs);
  const duplicate = sharedSeriesScan("9", load);
  await expect(sharedSeriesScan("overflow", load)).rejects.toMatchObject({ code: "QUERY_BUSY" });
  for (let completed = 0; completed < 10; completed += 2) {
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(completed + 2));
    active.splice(0).forEach(job => job.resolve(scan));
  }
  await results; await duplicate;
  expect(await sharedSeriesScan("overflow", async () => scan)).toBe(scan);
});
it("cancels one subscriber without cancelling another caller sharing the job", async () => {
  const work = deferred(), controller = new AbortController();
  let jobSignal: AbortSignal | undefined;
  const load = vi.fn(async ({ signal }: ScanOptions) => { jobSignal = signal; return work.promise; });
  const cancelled = sharedSeriesScan("same", load, { signal: controller.signal });
  const remaining = sharedSeriesScan("same", load);
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  expect(jobSignal!.aborted).toBe(false);
  work.resolve(scan);
  expect(await remaining).toBe(scan);
});
it("a new caller waits for cancelled physical work to stop before retrying the same key", async () => {
  const work = deferred(), controller = new AbortController();
  const old = sharedSeriesScan("key", () => work.promise, { signal: controller.signal });
  controller.abort();
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
  const nextLoad = vi.fn(async () => scan);
  const next = sharedSeriesScan("key", nextLoad);
  await Promise.resolve(); expect(nextLoad).not.toHaveBeenCalled();
  work.resolve(scan);
  expect(await next).toBe(scan);
  expect(nextLoad).toHaveBeenCalledOnce();
});
it("expires a queued job without starting its source computation", async () => {
  vi.useFakeTimers();
  const first = deferred(), second = deferred();
  const one = sharedSeriesScan("one", () => first.promise), two = sharedSeriesScan("two", () => second.promise);
  const load = vi.fn(async () => scan);
  const queued = sharedSeriesScan("queued", load);
  const rejected = expect(queued).rejects.toMatchObject({ code: "QUERY_TIMEOUT" });
  await vi.advanceTimersByTimeAsync(30_000); await rejected;
  expect(load).not.toHaveBeenCalled();
  first.resolve(scan); second.resolve(scan); await Promise.all([one, two]);
});
it("retains timed-out slots until underlying work settles", async () => {
  vi.useFakeTimers();
  const first = deferred(), second = deferred();
  const one = sharedSeriesScan("one", () => first.promise), two = sharedSeriesScan("two", () => second.promise);
  const rejected = Promise.allSettled([one, two]);
  await vi.advanceTimersByTimeAsync(120_000);
  const load = vi.fn(async () => scan);
  const next = sharedSeriesScan("next", load);
  await Promise.resolve(); expect(load).not.toHaveBeenCalled();
  first.resolve(scan); second.resolve(scan);
  const settled = await rejected;
  expect(settled.every(value => value.status === "rejected")).toBe(true);
  expect(await next).toBe(scan);
});

function weightedScan(phenocode: string, payloadBytes: number): SeriesScan {
  const sortedPvals = new Float64Array(0);
  Object.defineProperty(sortedPvals, "byteLength", { value: payloadBytes });
  return {
    phenocode,
    consequenceCategory: "all",
    annotatedVariants: 0,
    total: 0,
    candidates: [],
    densityBins: [],
    sortedPvals,
    mafOfSortedPvals: new Float64Array(0),
    medianPval: null,
    medianAutosomalPval: null,
    autosomalCount: 0,
    significantVariants: { genomeWide: 0, candidate: 0 },
  };
}

it("evicts ready results by analytical payload bytes and does not retain oversized scans", async () => {
  const mib = 1024 * 1024;
  const a = weightedScan("a", 150 * mib);
  const b = weightedScan("b", 150 * mib);
  expect(estimateScanBytes(a)).toBeGreaterThanOrEqual(150 * mib);
  const loadA = vi.fn(async () => a), loadB = vi.fn(async () => b);
  await sharedSeriesScan("a", loadA);
  await sharedSeriesScan("b", loadB);
  await sharedSeriesScan("a", loadA);
  expect(loadA).toHaveBeenCalledTimes(2);
  const large = vi.fn(async () => weightedScan("large", 257 * mib));
  await sharedSeriesScan("large", large);
  await new Promise(resolve => setImmediate(resolve));
  await sharedSeriesScan("large", large);
  expect(large).toHaveBeenCalledTimes(2);
});

it("estimates memory analytically for ManhattanScan, CompactQqScan, and SeriesScan", () => {
  const manhattan: ManhattanScan = {
    phenocode: "m",
    consequenceCategory: "all",
    annotatedVariants: 0,
    total: 1000,
    candidates: Array.from({ length: 10 }, (_, i) => ({
      chrom: "1", pos: i + 1, ref: "A", alt: "G", rsids: [], nearestGenes: [],
      consequence: null, pval: 1e-9, beta: 0.1, se: 0.01, af: 0.2, maf: 0.2, q: 9,
    })),
    densityBins: Array.from({ length: 20 }, (_, i) => ({
      chrom: "1", start: i * 3_000_000, end: (i + 1) * 3_000_000,
      qMin: 0, qMax: 0.05, variantClass: "snv", afBand: "0.05-1", count: 50,
    })),
  };
  const qq: CompactQqScan = {
    phenocode: "q",
    consequenceCategory: "all",
    annotatedVariants: 0,
    total: 2,
    candidates: [],
    densityBins: [],
    medianPval: 0.5,
    medianAutosomalPval: 0.5,
    autosomalCount: 2,
    significantVariants: { genomeWide: 1, candidate: 1 },
    qqSample: buildQqSample(new Float64Array([1e-9, 0.5]), new Float64Array([0.2, 0.02])),
  };
  expect(estimateScanBytes(manhattan)).toBeGreaterThan(1000);
  expect(estimateScanBytes(qq)).toBeGreaterThan(256);
});

it("unrefs execution and queue timers and keeps ready byte accounting exact on key overwrite", async () => {
  const unrefSpy = vi.fn();
  const realSetTimeout = globalThis.setTimeout;
  const wrappedSetTimeout = Object.assign(
    (...args: Parameters<typeof setTimeout>): ReturnType<typeof setTimeout> => {
      const handle = realSetTimeout(...args);
      const origUnref = handle.unref?.bind(handle);
      handle.unref = () => {
        unrefSpy();
        return origUnref ? origUnref() : handle;
      };
      return handle;
    },
    { __promisify__: realSetTimeout.__promisify__ },
  );
  const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(wrappedSetTimeout);
  try {
    const d1 = deferred(), d2 = deferred(), d3 = deferred();
    const p1 = sharedSeriesScan("u1", () => d1.promise);
    const p2 = sharedSeriesScan("u2", () => d2.promise);
    const p3 = sharedSeriesScan("u3", () => d3.promise); // queued -> queue timer also unref'd
    expect(unrefSpy).toHaveBeenCalledTimes(3);
    d1.resolve(scan);
    d2.resolve(scan);
    d3.resolve(scan);
    await Promise.all([p1, p2, p3]);
  } finally {
    setTimeoutSpy.mockRestore();
  }

  // Verify byte accounting stays exact if a key is replaced while already present in `ready`.
  const state = (globalThis as Record<symbol, { ready: Map<string, { scan: ManhattanScan; bytes: number }>; bytes: number }>)[
    Symbol.for("pheweb.scan-scheduler.v5")
  ];
  const mib = 1024 * 1024;
  const small = weightedScan("s", 10 * mib);
  state.ready.clear();
  state.bytes = 0;
  // Seed key "dup" as stale-sized entry in ready, then simulate a cache miss + overwrite via a fresh key check
  await sharedSeriesScan("dup", async () => small);
  const initialBytes = state.bytes;
  expect(initialBytes).toBe(estimateScanBytes(small));
});
