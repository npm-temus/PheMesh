import "server-only";
import type { CompactQqScan, ManhattanScan, SeriesScan } from "./series-scan";
import { knownScanBytes } from "./scan-cache";
import { checkScanAbort, ScanBusyError, ScanTimeoutError, type ScanOptions } from "./scan-errors";
import { afterStopped, rememberWithin, subscribeShared, touch } from "./shared-jobs";
export const SCAN_LIMITS = Object.freeze({
  active: 2,
  queued: 8,
  queueMs: 30_000,
  executionMs: 120_000,
  readyEntries: 4,
  readyBytes: 256 * 1024 * 1024
});
type Job = {
  key: string;
  load: (options: ScanOptions) => Promise<ManhattanScan>;
  controller: AbortController;
  promise: Promise<ManhattanScan>;
  resolve: (scan: ManhattanScan) => void;
  reject: (error: unknown) => void;
  stopped: Promise<void>;
  stop: () => void;
  subscribers: number;
  started: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
type Scheduler = {
  active: number;
  queue: Job[];
  pending: Map<string, Job>;
  ready: Map<string, {
    scan: ManhattanScan;
    bytes: number;
  }>;
  bytes: number;
};
const KEY = Symbol.for("pheweb.scan-scheduler.v5");
function store(): Scheduler {
  const scope = globalThis as typeof globalThis & {
    [KEY]?: Scheduler;
  };
  return scope[KEY] ??= {
    active: 0, queue: [], pending: new Map(), ready: new Map(), bytes: 0
  };
}
/**
 * Analytical memory estimate when `knownScanBytes(scan)` is absent (e.g. custom
 * AF scans that bypass disk snapshots), avoiding a synchronous throwaway
 * `v8.serialize(scan)` copy (~20 ms + 11+ MB allocation per scan).
 */
export function estimateScanBytes(scan: ManhattanScan): number {
  let bytes = 512;
  if (Array.isArray(scan.densityBins)) {
    bytes += scan.densityBins.length * 128;
  }
  if (Array.isArray(scan.candidates)) {
    bytes += scan.candidates.length * 280;
  }
  const withQq = scan as Partial<SeriesScan & CompactQqScan>;
  if (withQq.sortedPvals instanceof Float64Array) {
    bytes += withQq.sortedPvals.byteLength;
  }
  if (withQq.mafOfSortedPvals instanceof Float64Array) {
    bytes += withQq.mafOfSortedPvals.byteLength;
  }
  if (withQq.qqSample) {
    let points = withQq.qqSample.overall?.points?.length ?? 0;
    for (const stratum of withQq.qqSample.strata ?? []) {
      points += stratum.points?.length ?? 0;
    }
    bytes += points * 96;
  }
  return bytes;
}

function remember(scheduler: Scheduler, key: string, scan: ManhattanScan) {
  rememberWithin(scheduler, scheduler.ready, key, { scan, bytes: knownScanBytes(scan) ?? estimateScanBytes(scan) },
    SCAN_LIMITS.readyEntries, SCAN_LIMITS.readyBytes);
}
function removeQueued(scheduler: Scheduler, job: Job, error: unknown) {
  const index = scheduler.queue.indexOf(job);
  if (index !== -1)
    scheduler.queue.splice(index, 1);
  clearTimeout(job.timer);
  if (scheduler.pending.get(job.key) === job)
    scheduler.pending.delete(job.key);
  job.reject(error);
  job.stop();
}
function start(scheduler: Scheduler, job: Job) {
  job.started = true;
  scheduler.active += 1;
  clearTimeout(job.timer);
  const deadlineAt = Date.now() + SCAN_LIMITS.executionMs;
  job.timer = setTimeout(() => job.controller.abort(new ScanTimeoutError()), SCAN_LIMITS.executionMs);
  job.timer.unref?.();
  const options = { signal: job.controller.signal, deadlineAt };
  void Promise.resolve().then(() => job.load(options)).then(scan => {
    checkScanAbort(options);
    remember(scheduler, job.key, scan);
    checkScanAbort(options);
    job.resolve(scan);
  }).catch(error => job.reject(job.controller.signal.aborted ? job.controller.signal.reason : error)).finally(() => {
    clearTimeout(job.timer);
    if (scheduler.pending.get(job.key) === job)
      scheduler.pending.delete(job.key);
    scheduler.active -= 1;
    job.stop();
    // Slots are released only after computation and cache work physically settle.
    const next = scheduler.queue.shift();
    if (next)
      start(scheduler, next);
  });
}
function subscribe(scheduler: Scheduler, job: Job, signal?: AbortSignal): Promise<ManhattanScan> {
  return subscribeShared(job, signal, (reason) => {
    job.controller.abort(reason);
    if (!job.started) removeQueued(scheduler, job, reason);
  });
}
function sharedScan(key: string, load: Job["load"], options: Pick<ScanOptions, "signal"> = {}): Promise<ManhattanScan> {
  options.signal?.throwIfAborted();
  const scheduler = store(), ready = touch(scheduler.ready, key);
  if (ready) return Promise.resolve(ready.scan);
  const existing = scheduler.pending.get(key);
  if (existing) {
    if (!existing.controller.signal.aborted)
      return subscribe(scheduler, existing, options.signal);
    // A new caller must not inherit the previous caller's cancellation.
    return afterStopped(existing.stopped, options.signal).then(() => sharedScan(key, load, options));
  }
  if (scheduler.active >= SCAN_LIMITS.active && scheduler.queue.length >= SCAN_LIMITS.queued)
    return Promise.reject(new ScanBusyError());
  let resolve!: Job["resolve"], reject!: Job["reject"];
  const promise = new Promise<ManhattanScan>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A last-subscriber cancellation may leave nobody observing the shared promise.
  void promise.catch(() => {
  });
  let stop!: () => void;
  const stopped = new Promise<void>(resolve => {
    stop = resolve;
  });
  const job: Job = {
    stopped, stop, key, load, controller: new AbortController(), promise, resolve, reject, subscribers: 0, started: false
  };
  scheduler.pending.set(key, job);
  const result = subscribe(scheduler, job, options.signal);
  if (job.controller.signal.aborted)
    return result;
  if (scheduler.active < SCAN_LIMITS.active)
    start(scheduler, job);
  else {
    scheduler.queue.push(job);
    job.timer = setTimeout(() => removeQueued(scheduler, job, new ScanTimeoutError()), SCAN_LIMITS.queueMs);
    job.timer.unref?.();
  }
  return result;
}

/** Callers namespace keys by snapshot format; full and compact loads share one admission budget. */
export function sharedSeriesScan<T extends ManhattanScan>(
  key: string, load: (options: ScanOptions) => Promise<T>, options: Pick<ScanOptions, "signal"> = {},
): Promise<T> {
  return sharedScan(key, load, options) as Promise<T>;
}
