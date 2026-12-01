import "server-only";

/**
 * In-process sharing for the scan scheduler, the PheWeb2 API file caches and the public response
 * cache. Each owner keeps its own keys, budgets and pinned state. The scan scheduler and the PheWeb2
 * caches take the subscription and LRU mechanics from here. The public response cache takes only the
 * byte-budgeted LRU (`rememberWithin`): its own `subscribePending` rejects a cancelled caller with a
 * `PublicSourceError`, and never counts or abandons work for a caller that arrives already cancelled.
 */

/** Work that concurrent callers share; `subscribers` counts the callers still waiting on it. */
export type SharedJob<T> = { readonly promise: Promise<T>; subscribers: number };

/**
 * One caller's view of a shared job. A caller that leaves early (its signal aborts) is rejected with
 * the signal's reason; when it was the last caller waiting, `onAbandoned(reason)` stops the work.
 */
export function subscribeShared<T>(
  job: SharedJob<T>, signal: AbortSignal | undefined, onAbandoned: (reason: unknown) => void,
): Promise<T> {
  job.subscribers += 1;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      job.subscribers -= 1;
      callback();
    };
    const abort = () => finish(() => {
      const reason = signal!.reason;
      reject(reason);
      if (job.subscribers === 0) onAbandoned(reason);
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    job.promise.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
  });
}

/**
 * Settles once cancelled work has physically stopped, so a new caller neither inherits the previous
 * caller's cancellation nor runs alongside the stopping work. Rejects early with the caller's own
 * abort reason.
 */
export function afterStopped(stopped: Promise<void>, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal!.reason);
    signal?.addEventListener("abort", abort, { once: true });
    stopped.then(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    });
    if (signal?.aborted) abort();
  });
}

/** An LRU hit: the entry becomes the most recently used one. */
export function touch<V>(entries: Map<string, V>, key: string): V | undefined {
  const entry = entries.get(key);
  if (entry !== undefined) {
    entries.delete(key);
    entries.set(key, entry);
  }
  return entry;
}

/**
 * Insert into an LRU bounded by entry count and bytes, evicting the oldest entries first.
 * `owner.bytes` is the running byte total of `entries`. An entry larger than the whole byte
 * budget is not kept and evicts nothing.
 */
export function rememberWithin<V extends { readonly bytes: number }>(
  owner: { bytes: number }, entries: Map<string, V>, key: string, entry: V, maxEntries: number, maxBytes: number,
): void {
  if (entry.bytes > maxBytes) return;
  const previous = entries.get(key);
  if (previous) {
    owner.bytes -= previous.bytes;
    entries.delete(key);
  }
  while (entries.size && (entries.size >= maxEntries || owner.bytes + entry.bytes > maxBytes)) {
    const oldest = entries.keys().next().value!;
    owner.bytes -= entries.get(oldest)!.bytes;
    entries.delete(oldest);
  }
  entries.set(key, entry);
  owner.bytes += entry.bytes;
}
