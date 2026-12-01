import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegionContext, RegionLdResponse, RegionRowsResponse, RegionWindow } from "@/features/regional-page/contracts";
import {
  FETCH_DEBOUNCE_MS,
  describeRequestError,
  seriesWindowKey,
  useRegionContext,
  useRegionLd,
  useRegionRows,
} from "@/features/regional-page/use-region-data";

const w = (start: number, end: number): RegionWindow => ({ chrom: "11", start, end });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function rowsFor(window: RegionWindow, count = 1, trait = "t", ancestry: "bangladesh" | "pakistan" = "bangladesh"): RegionRowsResponse {
  return {
    status: "ready", trait, ancestry, window, count,
    rows: Array.from({ length: count }, (_, i) => [window.start + i, "A", "G", 1e-5, null, null, null, null, null] as const),
    releaseId: "r",
  };
}

const settle = (ms = FETCH_DEBOUNCE_MS + 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useRegionRows", () => {
  const props = (view: RegionWindow, initial: RegionRowsResponse | null, fetchImpl: typeof fetch, ancestry: "bangladesh" | "pakistan" = "bangladesh") =>
    ({ trait: "t", ancestry, view, initial, fetchImpl, scopeKey: "local" });

  it("shows the rows it was given and asks for nothing while the view stays on their window", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const initial = rowsFor(w(100, 200));
    const { result } = renderHook(() => useRegionRows(props(w(100, 200), initial, fetchImpl)));
    await settle();
    expect(result.current).toMatchObject({ response: initial, loading: false, error: null });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps the old rows up while the next window loads, then swaps them", async () => {
    const next = rowsFor(w(150, 250), 2);
    const fetchImpl = vi.fn(async () => json(next)) as unknown as typeof fetch;
    const initial = rowsFor(w(100, 200));
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, initial, fetchImpl)), { initialProps: { view: w(100, 200) } });
    rerender({ view: w(150, 250) });
    expect(result.current.loading).toBe(true);
    expect(result.current.response).toBe(initial);
    await settle();
    expect(result.current).toMatchObject({ response: next, loading: false, error: null });
    const url = new URL(String((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]), "http://x");
    expect(url.pathname).toBe("/api/region/association");
    expect(Object.fromEntries(url.searchParams)).toEqual({ trait: "t", ancestry: "bangladesh", region: "11:150-250" });
  });

  it("answers a return to the window it arrived with from memory, without asking again", async () => {
    const fetchImpl = vi.fn(async () => json(rowsFor(w(150, 250), 2))) as unknown as typeof fetch;
    const initial = rowsFor(w(100, 200));
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, initial, fetchImpl)), { initialProps: { view: w(100, 200) } });
    rerender({ view: w(150, 250) });
    await settle();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    rerender({ view: w(100, 200) });
    await settle(5); // far short of the debounce: nothing is being waited for
    expect(result.current).toMatchObject({ response: initial, loading: false, error: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("waits for movement to stop: a burst of views makes one request, for the last", async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      return json(rowsFor(w(start, end)));
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, null, fetchImpl)), { initialProps: { view: w(100, 200) } });
    for (const start of [110, 120, 130, 140]) {
      rerender({ view: w(start, start + 100) });
      await act(async () => { await vi.advanceTimersByTimeAsync(40); });
    }
    await settle();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.current.response?.window).toEqual(w(140, 240));
  });

  it("answers a window it has seen from memory", async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      return json(rowsFor(w(start, end)));
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, null, fetchImpl)), { initialProps: { view: w(100, 200) } });
    await settle();
    rerender({ view: w(300, 400) });
    await settle();
    rerender({ view: w(100, 200) });
    await settle(5);
    expect(result.current.response?.window).toEqual(w(100, 200));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reports a failure in words and leaves the rows that were there", async () => {
    const fetchImpl = vi.fn(async () => json({ error: "region_too_wide" }, 400)) as unknown as typeof fetch;
    const initial = rowsFor(w(100, 200));
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, initial, fetchImpl)), { initialProps: { view: w(100, 200) } });
    rerender({ view: w(150, 250) });
    await settle();
    expect(result.current.response).toBe(initial);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("That window is not valid. Zoom in or reset the view.");
  });

  it("asks again for the same window after a failure when the view moves away and back", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => (++calls === 1 ? json({}, 500) : json(rowsFor(w(150, 250))))) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, null, fetchImpl)), { initialProps: { view: w(150, 250) } });
    await settle();
    expect(result.current.error).not.toBeNull();
    rerender({ view: w(160, 260) });
    await settle();
    rerender({ view: w(150, 250) });
    await settle();
    expect(result.current.error).toBeNull();
  });

  it("asks again for the window that failed, only when the reader says to", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => (++calls === 1 ? json({}, 500) : json(rowsFor(w(150, 250))))) as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionRows(props(w(150, 250), null, fetchImpl)));
    await settle();
    expect(result.current.error).toMatch(/Try again/);
    // Nothing asks again on its own: the view has not moved and the failure was handled.
    await settle(5_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(true);
    await settle();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.current.response?.window).toEqual(w(150, 250));
    expect(result.current.error).toBeNull();
  });

  it("aborts the request for a window the view has left, and never applies its late answer", async () => {
    const pending: Array<{ window: RegionWindow; signal: AbortSignal; resolve: (response: Response) => void }> = [];
    const fetchImpl = vi.fn((url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      pending.push({ window: w(start, end), signal: init!.signal!, resolve });
    })) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, null, fetchImpl)), { initialProps: { view: w(100, 200) } });
    await settle();
    rerender({ view: w(300, 400) });
    await settle();
    expect(pending).toHaveLength(2);
    expect(pending[0].signal.aborted).toBe(true);
    expect(pending[1].signal.aborted).toBe(false);
    // The slow answer for the window the reader has already left arrives after the one they are on.
    await act(async () => { pending[1].resolve(json(rowsFor(w(300, 400), 2))); });
    await act(async () => { pending[0].resolve(json(rowsFor(w(100, 200), 9))); });
    expect(result.current.response?.window).toEqual(w(300, 400));
    expect(result.current.response?.count).toBe(2);
  });

  it("does not count the abort of a request it abandoned as that window's failure", async () => {
    // A request that never answers, and rejects the way a real fetch does when it is aborted.
    const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
    })) as unknown as typeof fetch;
    const initial = rowsFor(w(100, 200));
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, initial, fetchImpl)), { initialProps: { view: w(100, 200) } });
    rerender({ view: w(150, 250) });
    await settle(); // the request for 150-250 is out
    rerender({ view: w(100, 200) }); // the reader leaves: it is aborted, and its rejection arrives
    await settle(5);
    rerender({ view: w(150, 250) }); // and comes back
    // Back on a window nothing is known about: loading, not an error left behind by the abandoned request.
    expect(result.current).toMatchObject({ loading: true, error: null });
  });

  it("clears stale row failure state immediately when returning to the already-shown window and revisiting the failed window", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => (++calls === 1 ? json({}, 500) : json(rowsFor(w(150, 250))))) as unknown as typeof fetch;
    const initial = rowsFor(w(100, 200));
    const { result, rerender } = renderHook(({ view }) => useRegionRows(props(view, initial, fetchImpl)), { initialProps: { view: w(100, 200) } });
    rerender({ view: w(150, 250) });
    await settle();
    expect(result.current.error).not.toBeNull();
    expect(result.current.loading).toBe(false);
    // Return to the already-shown opening window, then revisit 150-250.
    rerender({ view: w(100, 200) });
    expect(result.current.error).toBeNull();
    rerender({ view: w(150, 250) });
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(true);
    await settle();
    expect(result.current.response?.window).toEqual(w(150, 250));
    expect(result.current.error).toBeNull();
  });

  it("treats a change of series as a new request for the same window", async () => {
    const fetchImpl = vi.fn(async () => json(rowsFor(w(100, 200), 3, "t", "pakistan"))) as unknown as typeof fetch;
    const initial = rowsFor(w(100, 200));
    const { result, rerender } = renderHook(({ ancestry }) => useRegionRows(props(w(100, 200), initial, fetchImpl, ancestry)), { initialProps: { ancestry: "bangladesh" as "bangladesh" | "pakistan" } });
    rerender({ ancestry: "pakistan" });
    expect(result.current.loading).toBe(true);
    await settle();
    expect(result.current.response?.ancestry).toBe("pakistan");
    expect(seriesWindowKey("t", "pakistan", w(100, 200))).toBe("t|pakistan|11:100-200");
  });
});

describe("describeRequestError", () => {
  /* One request at a time: overlapping `act` scopes leave React's test environment unusable for every test after. */
  async function errorFor(code: number): Promise<string | null> {
    const fetchImpl = (async () => json({}, code)) as unknown as typeof fetch;
    const { result, rerender, unmount } = renderHook(({ view }) => useRegionRows({ trait: "t", ancestry: "bangladesh", view, initial: null, fetchImpl, scopeKey: "local" }), { initialProps: { view: w(1, 10) } });
    rerender({ view: w(2, 11) });
    await settle();
    const { error } = result.current;
    unmount();
    return error;
  }

  it("says something a reader can act on for each status", async () => {
    expect(await errorFor(401)).toMatch(/Sign in again/);
    expect(await errorFor(404)).toMatch(/not analysed/);
    expect(await errorFor(413)).toMatch(/Zoom in/);
    expect(await errorFor(422)).toMatch(/could not be validated/);
    expect(await errorFor(500)).toMatch(/Try again/);
    expect(describeRequestError(new TypeError("fetch failed"))).toMatch(/Try again/);
  });
});

describe("useRegionContext", () => {
  const contextFor = (window: RegionWindow): RegionContext => ({
    window,
    genes: { status: "unavailable", reason: "disabled" },
    recomb: { status: "unavailable", reason: "disabled" },
    catalog: { status: "unavailable", reason: "disabled" },
  });
  const server = () => vi.fn(async (url: RequestInfo | URL) => {
    const region = new URL(String(url), "http://x").searchParams.get("region")!;
    const [start, end] = region.split(":")[1].split("-").map(Number);
    return json(contextFor(w(start, end)));
  }) as unknown as typeof fetch;

  it("fetches immediately on initial mount without the 160 ms pan debounce, then debounces subsequent moves", async () => {
    const fetchImpl = server();
    const { rerender } = renderHook(({ view }) => useRegionContext(view, "GRCh38", { fetchImpl, scopeKey: "local" }), {
      initialProps: { view: w(5_026_943, 5_426_943) },
    });
    // Initial mount fires at 0 ms (well before FETCH_DEBOUNCE_MS = 160 ms).
    await settle(5);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // Subsequent pan outside the context window still debounces.
    rerender({ view: w(9_000_000, 9_400_000) });
    await settle(40);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await settle(FETCH_DEBOUNCE_MS);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("fetches a window wider than the view, once the view has stopped moving", async () => {
    const fetchImpl = server();
    const { result } = renderHook(() => useRegionContext(w(5_026_943, 5_426_943), "GRCh38", { fetchImpl, scopeKey: "local" }));
    expect(result.current).toMatchObject({ context: null, loading: true, failed: false });
    await settle();
    expect(result.current.loading).toBe(false);
    expect(result.current.context!.window.start).toBeLessThan(5_026_943);
    expect(result.current.context!.window.end).toBeGreaterThan(5_426_943);
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it("asks for nothing while the view stays inside what it has, and for more when it leaves", async () => {
    const fetchImpl = server();
    const { result, rerender } = renderHook(({ view }) => useRegionContext(view, "GRCh38", { fetchImpl, scopeKey: "local" }), { initialProps: { view: w(5_026_943, 5_426_943) } });
    await settle();
    rerender({ view: w(5_100_000, 5_500_000) });
    await settle();
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    expect(result.current.loading).toBe(false);
    rerender({ view: w(9_000_000, 9_400_000) });
    expect(result.current.loading).toBe(true);
    expect(result.current.context).not.toBeNull();
    await settle();
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
  });

  it("stays without context, and says the request failed, so the gene track does not say it is loading for ever", async () => {
    const fetchImpl = (async () => json({}, 500)) as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionContext(w(1_000_000, 1_400_000), "GRCh38", { fetchImpl, scopeKey: "local" }));
    expect(result.current.failed).toBe(false);
    await settle();
    expect(result.current.context).toBeNull();
    expect(result.current.failed).toBe(true);
  });

  it("asks again, once, when told to, and clears the failure when the answer comes", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (++calls === 1) return json({}, 500);
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      return json(contextFor(w(start, end)));
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionContext(w(1_000_000, 1_400_000), "GRCh38", { fetchImpl, scopeKey: "local" }));
    await settle();
    expect(result.current.failed).toBe(true);
    await settle(5_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    expect(result.current.failed).toBe(false);
    await settle();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.current.context).not.toBeNull();
    expect(result.current.failed).toBe(false);
  });

  it("does not hold a failure against the next window the view moves to", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (++calls === 1) return json({}, 500);
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      return json(contextFor(w(start, end)));
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ view }) => useRegionContext(view, "GRCh38", { fetchImpl, scopeKey: "local" }), { initialProps: { view: w(1_000_000, 1_400_000) } });
    await settle();
    expect(result.current.failed).toBe(true);
    expect(result.current.loading).toBe(false);
    rerender({ view: w(8_000_000, 8_400_000) });
    expect(result.current.failed).toBe(false);
    expect(result.current.loading).toBe(true);
    await settle();
    expect(result.current.context).not.toBeNull();
  });

  it("clears stale context failure on return to a covered window and distinguishes 401/403 auth expiry", async () => {
    let farCalls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      if (start > 5_000_000) {
        farCalls += 1;
        return farCalls === 1 ? json({}, 401) : json(contextFor(w(start, end)));
      }
      return json(contextFor(w(start, end)));
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ view }) => useRegionContext(view, "GRCh38", { fetchImpl, scopeKey: "local" }), { initialProps: { view: w(1_000_000, 1_400_000) } });
    await settle();
    expect(result.current.context).not.toBeNull();
    // Move to far window -> fails with 401.
    rerender({ view: w(9_000_000, 9_400_000) });
    await settle();
    expect(result.current.failed).toBe(true);
    expect(result.current.authExpired).toBe(true);
    // Return to covered window, then revisit far window -> stale failure must be cleared immediately.
    rerender({ view: w(1_000_000, 1_400_000) });
    expect(result.current.failed).toBe(false);
    expect(result.current.authExpired).toBe(false);
    rerender({ view: w(9_000_000, 9_400_000) });
    expect(result.current.failed).toBe(false);
    expect(result.current.loading).toBe(true);
    await settle();
    expect(farCalls).toBe(2);
    expect(result.current.failed).toBe(false);
    expect(result.current.context?.window.start).toBeGreaterThan(5_000_000);
  });

  it("does not permanently cache degraded context responses with transient failures", async () => {
    let firstWindowCalls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      if (start < 2_000_000) {
        firstWindowCalls += 1;
        return json({
          window: w(start, end),
          genes: firstWindowCalls === 1
            ? { status: "fallback", source: "Local gene list", note: "The LocusZoom portal could not be reached, so genes are drawn from the local list.", value: [] }
            : { status: "ok", source: "LocusZoom portal (University of Michigan)", value: [] },
          recomb: firstWindowCalls === 1 ? { status: "unavailable", reason: "timeout" } : { status: "ok", source: "portal", value: { pos: [], rate: [] } },
          catalog: { status: "unavailable", reason: "disabled" },
        });
      }
      return json(contextFor(w(start, end)));
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ view }) => useRegionContext(view, "GRCh38", { fetchImpl, scopeKey: "local" }), { initialProps: { view: w(1_000_000, 1_400_000) } });
    await settle();
    expect(result.current.context?.recomb).toEqual({ status: "unavailable", reason: "timeout" });
    rerender({ view: w(9_000_000, 9_400_000) });
    await settle();
    rerender({ view: w(1_000_000, 1_400_000) });
    await settle();
    expect(firstWindowCalls).toBe(2);
    expect(result.current.context?.recomb.status).toBe("ok");
  });

  it("refreshes LRU recency on cache hit so revisited windows stay cached", async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      const [start, end] = region.split(":")[1].split("-").map(Number);
      return json(rowsFor(w(start, end)));
    }) as unknown as typeof fetch;
    const { rerender } = renderHook(
      ({ view }) => useRegionRows({ trait: "t", ancestry: "bangladesh", view, initial: null, fetchImpl, scopeKey: "local" }),
      { initialProps: { view: w(100, 200) } },
    );
    await settle(); // caches key 0 (100-200)
    for (let i = 1; i < 16; i += 1) {
      rerender({ view: w(100 + i * 1000, 200 + i * 1000) });
      await settle();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(16);
    // Revisit key 0: cache hit refreshes its LRU position ahead of key 1.
    rerender({ view: w(100, 200) });
    await settle(5);
    expect(fetchImpl).toHaveBeenCalledTimes(16);
    // Insert a 17th distinct window: key 1 (oldest) should be evicted, not key 0.
    rerender({ view: w(99_100, 99_200) });
    await settle();
    expect(fetchImpl).toHaveBeenCalledTimes(17);
    rerender({ view: w(100, 200) });
    await settle(5);
    expect(fetchImpl).toHaveBeenCalledTimes(17);
  });
});

describe("useRegionLd", () => {
  const ready = (ref: string, entries: RegionLdResponse extends infer R ? R extends { entries: infer E } ? E : never : never): RegionLdResponse =>
    ({ status: "ready", ref, pop: "SAS", panel: "1000G-FRZ09", entries, matched: entries.length, total: 10 });
  const base = { scopeKey: "local", trait: "t", ancestry: "bangladesh" as const, pop: "SAS" as const };

  it("asks for r² against the reference over the window and keys the answer by row", async () => {
    const fetchImpl = vi.fn(async () => json(ready("11:150:A:G", [[100, "A", "G", 0.5], [150, "A", "G", 1]]))) as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: "11:150:A:G", fetchImpl }));
    expect(result.current.status).toEqual({ state: "loading" });
    expect(result.current.ld).toBeNull();
    await settle();
    expect(result.current.status).toEqual({ state: "ready", panel: "1000G-FRZ09", matched: 2, total: 10 });
    expect(result.current.ld?.get("100:A:G")).toBe(0.5);
    const url = new URL(String((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]), "http://x");
    expect(Object.fromEntries(url.searchParams)).toEqual({ trait: "t", ancestry: "bangladesh", region: "11:100-200", ref: "11:150:A:G", pop: "SAS" });
  });

  it("keeps what it has when the window moves under the same reference, and adds the new rows", async () => {
    const answers = [ready("11:150:A:G", [[100, "A", "G", 0.5]]), ready("11:150:A:G", [[260, "A", "G", 0.9]])];
    const fetchImpl = vi.fn(async () => json(answers.shift())) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ window }) => useRegionLd({ ...base, window, referenceId: "11:150:A:G", fetchImpl }), { initialProps: { window: w(100, 300) } });
    await settle();
    rerender({ window: w(120, 320) });
    expect(result.current.ld?.get("100:A:G")).toBe(0.5);
    await settle();
    expect(result.current.ld?.get("100:A:G")).toBe(0.5);
    expect(result.current.ld?.get("260:A:G")).toBe(0.9);
  });

  it("starts again from nothing under a new reference", async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const ref = new URL(String(url), "http://x").searchParams.get("ref")!;
      return json(ready(ref, ref === "11:150:A:G" ? [[100, "A", "G", 0.5]] : [[110, "A", "G", 0.7]]));
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ referenceId }) => useRegionLd({ ...base, window: w(100, 300), referenceId, fetchImpl }), { initialProps: { referenceId: "11:150:A:G" } });
    await settle();
    rerender({ referenceId: "11:160:A:G" });
    expect(result.current.ld).toBeNull();
    expect(result.current.status).toEqual({ state: "loading" });
    await settle();
    expect(result.current.ld?.has("100:A:G")).toBe(false);
    expect(result.current.ld?.get("110:A:G")).toBe(0.7);
  });

  it("asks nothing for a reference outside the window, and says so", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: "11:900:A:G", fetchImpl }));
    await settle();
    expect(result.current).toMatchObject({ offscreen: true, ld: null, status: { state: "idle" } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("asks nothing without a reference or rows", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const none = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: null, fetchImpl }));
    const noWindow = renderHook(() => useRegionLd({ ...base, window: null, referenceId: "11:150:A:G", fetchImpl }));
    await settle();
    expect(none.result.current.status).toEqual({ state: "idle" });
    expect(noWindow.result.current.status).toEqual({ state: "idle" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("carries the reason when the server cannot give LD", async () => {
    const fetchImpl = vi.fn(async () => json({ status: "unavailable", ref: "11:150:A:G", pop: "SAS", reason: "ref_not_in_panel" })) as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: "11:150:A:G", fetchImpl }));
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "ref_not_in_panel" });
    expect(result.current.ld?.size).toBe(0);
  });

  it("does not paint the colours of the old population or reference under the new one when the new request fails", async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const params = new URL(String(url), "http://x").searchParams;
      return params.get("pop") === "SAS" && params.get("ref") === "11:150:A:G" ? json(ready("11:150:A:G", [[100, "A", "G", 0.9]])) : json({}, 500);
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ pop, referenceId }) => useRegionLd({ ...base, pop, window: w(100, 300), referenceId, fetchImpl }), { initialProps: { pop: "SAS" as "SAS" | "EUR", referenceId: "11:150:A:G" } });
    await settle();
    expect(result.current.ld?.get("100:A:G")).toBe(0.9);
    rerender({ pop: "EUR", referenceId: "11:150:A:G" });
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "error" });
    expect(result.current.ld?.size ?? 0).toBe(0);
    expect(result.current.panel).toBeNull();
    // The same goes for a new reference under the same population.
    rerender({ pop: "EUR", referenceId: "11:160:A:G" });
    rerender({ pop: "SAS", referenceId: "11:150:A:G" });
    await settle();
    expect(result.current.ld?.get("100:A:G")).toBe(0.9);
    rerender({ pop: "SAS", referenceId: "11:170:A:G" });
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "error" });
    expect(result.current.ld?.size ?? 0).toBe(0);
  });

  it("keeps what it had under the same reference when a later request fails, and still names the panel it came from", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => (++calls === 1 ? json(ready("11:150:A:G", [[100, "A", "G", 0.5]])) : json({}, 500))) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ window }) => useRegionLd({ ...base, window, referenceId: "11:150:A:G", fetchImpl }), { initialProps: { window: w(100, 300) } });
    await settle();
    expect(result.current.panel).toBe("1000G-FRZ09");
    rerender({ window: w(120, 320) });
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "error" });
    expect(result.current.ld?.get("100:A:G")).toBe(0.5);
    expect(result.current.panel).toBe("1000G-FRZ09");
  });

  it("names the panel while the next window's colours are still on their way", async () => {
    const pending: Array<(response: Response) => void> = [];
    const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => { pending.push(resolve); })) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ window }) => useRegionLd({ ...base, window, referenceId: "11:150:A:G", fetchImpl }), { initialProps: { window: w(100, 300) } });
    await settle();
    await act(async () => { pending[0](json(ready("11:150:A:G", [[100, "A", "G", 0.5]]))); });
    rerender({ window: w(120, 320) });
    expect(result.current.status).toEqual({ state: "loading" });
    expect(result.current.panel).toBe("1000G-FRZ09");
    expect(result.current.ld?.get("100:A:G")).toBe(0.5);
  });

  it("calls a failed request an error, not a missing variant", async () => {
    const fetchImpl = vi.fn(async () => json({}, 500)) as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: "11:150:A:G", fetchImpl }));
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "error" });
  });

  it("treats a reference on another chromosome as offscreen and makes no request", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: "12:150:A:G", fetchImpl }));
    await settle();
    expect(result.current).toMatchObject({ offscreen: true, ld: null, status: { state: "idle" } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not cache HTTP-200 service_unavailable LD responses and supports retry()", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      if (region === "11:100-200") {
        calls += 1;
        return calls === 1
          ? json({ status: "unavailable", ref: "11:150:A:G", pop: "SAS", reason: "service_unavailable" })
          : json(ready("11:150:A:G", [[100, "A", "G", 0.75]]));
      }
      return json(ready("11:150:A:G", [[120, "A", "G", 0.5]]));
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ window }) => useRegionLd({ ...base, window, referenceId: "11:150:A:G", fetchImpl }), { initialProps: { window: w(100, 200) } });
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "service_unavailable" });
    // Moving away and back must re-request rather than serve the transient outage from cache.
    rerender({ window: w(120, 220) });
    await settle();
    rerender({ window: w(100, 200) });
    await settle();
    expect(calls).toBe(2);
    expect(result.current.status).toMatchObject({ state: "ready", panel: "1000G-FRZ09" });
    expect(result.current.ld?.get("100:A:G")).toBe(0.75);

    // retry() re-requests after an error too.
    let retryCalls = 0;
    const retryFetch = vi.fn(async () => (++retryCalls === 1 ? json({}, 500) : json(ready("11:150:A:G", [[100, "A", "G", 0.88]])))) as unknown as typeof fetch;
    const retried = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: "11:150:A:G", fetchImpl: retryFetch }));
    await settle();
    expect(retried.result.current.status).toEqual({ state: "unavailable", reason: "error" });
    act(() => retried.result.current.retry());
    expect(retried.result.current.status).toEqual({ state: "loading" });
    await settle();
    expect(retryCalls).toBe(2);
    expect(retried.result.current.status).toMatchObject({ state: "ready" });
    expect(retried.result.current.ld?.get("100:A:G")).toBe(0.88);
  });

  it("distinguishes 401/403 LD auth expiry and retries cleanly after leaving and revisiting a failed LD window", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const region = new URL(String(url), "http://x").searchParams.get("region")!;
      if (region === "11:100-200") {
        calls += 1;
        return calls === 1 ? json({}, 401) : json(ready("11:150:A:G", [[100, "A", "G", 0.65]]));
      }
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const { result, rerender } = renderHook(({ window }) => useRegionLd({ ...base, window, referenceId: "11:150:A:G", fetchImpl }), { initialProps: { window: w(100, 200) } });
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "auth_expired" });
    // Leave before another window settles, then revisit 100-200 -> must clear stale failure and re-fetch.
    rerender({ window: w(110, 210) });
    rerender({ window: w(100, 200) });
    expect(result.current.status).toEqual({ state: "loading" });
    await settle();
    expect(calls).toBe(2);
    expect(result.current.status).toMatchObject({ state: "ready", panel: "1000G-FRZ09" });
    expect(result.current.ld?.get("100:A:G")).toBe(0.65);
  });

  it("short-circuits non-ACGT or symbolic references to ref_not_in_panel without requesting /api/region/ld", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    for (const ref of ["11:150:A:<DEL>", "11:150:A:<DUP:TANDEM>", "11:150:A:AGGCGNCC"]) {
      const { result, unmount } = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: ref, fetchImpl }));
      await settle();
      expect(result.current.status).toEqual({ state: "unavailable", reason: "ref_not_in_panel" });
      expect(result.current.ld).toBeNull();
      expect(result.current.panel).toBeNull();
      expect(result.current.offscreen).toBe(false);
      unmount();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("maps HTTP 400 LD responses to invalid_request rather than a retryable service outage", async () => {
    const fetchImpl = vi.fn(async () => json({ error: "invalid_region" }, 400)) as unknown as typeof fetch;
    const { result } = renderHook(() => useRegionLd({ ...base, window: w(100, 200), referenceId: "11:150:A:G", fetchImpl }));
    await settle();
    expect(result.current.status).toEqual({ state: "unavailable", reason: "invalid_request" });
  });
});
