"use client";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LdFailure,
  LdPopulation,
  RegionContext,
  RegionLdResponse,
  RegionRowsResponse,
  RegionWindow,
} from "@/features/regional-page/contracts";
import { ldLookup, toPanelVariant } from "@/features/regional-page/ld";
import { contextWindowFor, regionString, sameWindow, windowWithin } from "@/lib/genomics/region-window";
import type { Ancestry } from "@/lib/constants";

/**
 * Where a pan lands, a drag ends or a key is held, the plot moves at once and
 * these wait this long for the movement to stop before they ask the server for
 * the window it came to rest on. LocusZoom does the same (it re-requests on the
 * state change, not on every pointer event).
 */
export const FETCH_DEBOUNCE_MS = 160;

const CACHE_LIMIT = 16;

type Fetcher = typeof fetch;

class RegionRequestError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
    this.name = "RegionRequestError";
  }
}

/** Whether asking again could change the answer: not for a window that is invalid, a series that is not there, a session that ended, or a window too dense to draw. */
export function isRetryable(error: unknown): boolean {
  const status = error instanceof RegionRequestError ? error.status : null;
  return status === null || ![400, 401, 403, 404, 413, 422].includes(status);
}

/** What a reader is told when a request fails. The code the server sent is not for them. */
export function describeRequestError(error: unknown): string {
  const status = error instanceof RegionRequestError ? error.status : null;
  if (status === 401 || status === 403) return "Your session has ended. Sign in again to load more of the region.";
  if (status === 404) return "This phenotype was not analysed in that ancestry.";
  if (status === 413) return "That window holds too many variants to draw. Zoom in.";
  if (status === 422) return "The supplied regional association data could not be validated.";
  if (status === 400) return "That window is not valid. Zoom in or reset the view.";
  return "The region could not be loaded. Try again.";
}

async function getJson<T>(url: string, signal: AbortSignal, fetchImpl: Fetcher): Promise<T> {
  const response = await fetchImpl(url, { signal, credentials: "same-origin", headers: { accept: "application/json" } });
  if (!response.ok) throw new RegionRequestError(response.status);
  return (await response.json()) as T;
}

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * One request for an effect to run, and the cleanup it returns: wait for movement to stop (not at
 * all for an answer already in hand), ask, and hand the answer on unless the effect was cleaned up
 * meanwhile. That last check is the effect's, not the fetch's: a fetch that ignores its abort must
 * not show a window the view has left.
 */
function requestWhenSettled<T>(input: Readonly<{
  cache: Map<string, T>;
  key: string;
  url: string;
  fetchImpl: Fetcher;
  debounceMs?: number;
  onStart?: () => void;
  onData: (body: T) => void;
  onError: (error: unknown) => void;
  shouldCache?: (body: T) => boolean;
}>): () => void {
  const { cache, key, url, fetchImpl, debounceMs = FETCH_DEBOUNCE_MS, onStart, onData, onError, shouldCache } = input;
  const controller = new AbortController();
  const cached = cache.get(key);
  const timer = setTimeout(async () => {
    if (cached !== undefined) {
      remember(cache, key, cached);
      onData(cached);
      return;
    }
    onStart?.();
    try {
      const body = await getJson<T>(url, controller.signal, fetchImpl);
      if (controller.signal.aborted) return;
      if (!shouldCache || shouldCache(body)) remember(cache, key, body);
      onData(body);
    } catch (error) {
      if (controller.signal.aborted) return;
      onError(error);
    }
  }, cached !== undefined ? 0 : debounceMs);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

/* --------------------------------------------------------------------- rows */

export const seriesWindowKey = (trait: string, ancestry: Ancestry, window: RegionWindow): string =>
  `${trait}|${ancestry}|${regionString(window)}`;

export type RowsState = Readonly<{
  /** The rows on screen. They belong to `key`, which is not always the window asked for: the old ones stay up while the next load. */
  response: RegionRowsResponse | null;
  loading: boolean;
  error: string | null;
  /** Asking again could change the answer (a dropped connection, a server error); for an invalid window it could not. */
  retryable: boolean;
  /** Ask again for the window that failed. */
  retry: () => void;
}>;

/**
 * The association rows for a series and a view. The rows on screen are left in
 * place until the next window's arrive, so a pan never blanks the plot; a
 * response for a window already seen is answered from memory.
 */
export function useRegionRows(
  input: Readonly<{ trait: string; ancestry: Ancestry; view: RegionWindow; initial: RegionRowsResponse | null; initialVisibleWindow?: RegionWindow; fetchImpl: Fetcher; scopeKey: string }>,
): RowsState {
  const { trait, ancestry, view, initial, fetchImpl, scopeKey } = input;
  const scopedWindowKey = (trait: string, ancestry: Ancestry, window: RegionWindow) => `${scopeKey}|${seriesWindowKey(trait, ancestry, window)}`;
  // A copied zoomed view can explicitly retain the wider table window it was
  // showing. Keep that source query until the reader moves the view or group.
  const requestedWindow = input.initialVisibleWindow && sameWindow(view, input.initialVisibleWindow) && initial?.trait === trait && initial.ancestry === ancestry
    ? initial.window : view;
  const wantedKey = scopedWindowKey(trait, ancestry, requestedWindow);
  const [shown, setShown] = useState<{ scopeKey: string; response: RegionRowsResponse | null; key: string | null; failure: { key: string; message: string; retryable: boolean } | null }>(() => ({
    scopeKey,
    response: initial,
    key: initial ? scopedWindowKey(initial.trait, initial.ancestry, initial.window) : null,
    failure: null,
  }));
  // Seeded with the rows the page arrived with, so coming back to the opening window (Reset view) is answered from memory.
  const [cache] = useState(() => new Map<string, RegionRowsResponse>(initial ? [[scopedWindowKey(initial.trait, initial.ancestry, initial.window), initial]] : []));
  const { chrom, start, end } = requestedWindow;
  /* A failed window is not asked for again by itself: it has been handled, and the view has not changed. Asking again is the reader's
     choice, and this is the number that makes the effect below run for the same window a second time. */
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setShown((current) => ({ ...current, failure: null }));
    setAttempt((count) => count + 1);
  }, []);

  /* Moving away from a window that failed clears that failure immediately so revisiting it
     later starts a fresh fetch cleanly instead of flashing the stale error from an earlier visit. */
  if (shown.failure !== null && shown.failure.key !== wantedKey) {
    setShown((current) => (current.failure !== null && current.failure.key !== wantedKey ? { ...current, failure: null } : current));
  }

  useEffect(() => {
    if (shown.key === wantedKey) return;
    const params = new URLSearchParams({ trait, ancestry, region: `${chrom}:${start}-${end}` });
    return requestWhenSettled({
      cache,
      key: wantedKey,
      url: `/api/region/association?${params}`,
      fetchImpl,
      onData: (body) => setShown({ scopeKey, response: body, key: wantedKey, failure: null }),
      onError: (error) =>
        setShown((current) => ({ ...current, failure: { key: wantedKey, message: describeRequestError(error), retryable: isRetryable(error) } })),
    });
  }, [shown.key, wantedKey, trait, ancestry, chrom, start, end, fetchImpl, attempt, cache, scopeKey]);

  const failed = shown.failure !== null && shown.failure.key === wantedKey;
  return {
    response: shown.scopeKey === scopeKey ? shown.response : null,
    loading: shown.key !== wantedKey && !failed,
    error: failed ? shown.failure!.message : null,
    retryable: failed ? shown.failure!.retryable : false,
    retry,
  };
}

/* ----------------------------------------------------------------- context */

export type ContextState = Readonly<{
  context: RegionContext | null;
  loading: boolean;
  /** The last ask for what the view needs failed, so the layers are missing for a reason the reader can act on. */
  failed: boolean;
  /** True when the failure was HTTP 401/403 (session expired or unauthorized). */
  authExpired: boolean;
  retry: () => void;
}>;

const TRANSIENT_CONTEXT_REASONS: ReadonlySet<string> = new Set(["timeout", "network", "http"]);

function isContextLayerTransientlyDegraded(layer: RegionContext["genes"] | RegionContext["recomb"] | RegionContext["catalog"]): boolean {
  if (layer.status === "unavailable") return TRANSIENT_CONTEXT_REASONS.has(layer.reason);
  if (layer.status === "fallback") return !layer.note.includes("switched off");
  return false;
}

function isContextCacheable(context: RegionContext): boolean {
  return (
    !isContextLayerTransientlyDegraded(context.genes) &&
    !isContextLayerTransientlyDegraded(context.recomb) &&
    !isContextLayerTransientlyDegraded(context.catalog)
  );
}

/**
 * Genes, recombination and catalog hits for the view. They are fetched for a
 * window wider than the view (`contextWindowFor`), so a pan or a zoom-out
 * usually lands inside what is loaded and asks for nothing.
 */
export function useRegionContext(view: RegionWindow, build: GenomeBuild, { fetchImpl, scopeKey }: { fetchImpl: Fetcher; scopeKey: string }): ContextState {
  const contextScope = `${scopeKey}|${build}`;
  const [shown, setShown] = useState<{ scope: string; context: RegionContext } | null>(null);
  const context = shown?.scope === contextScope ? shown.context : null;
  const cache = useRef(new Map<string, RegionContext>());
  const hasRequested = useRef(false);
  const covered = context !== null && windowWithin(view, context.window);
  const wanted = contextWindowFor(view, build);
  const { chrom, start, end } = wanted;
  const region = `${chrom}:${start}-${end}`;
  const wantedKey = `${scopeKey}|${build}|${region}`;
  /* The window whose request last failed, and a number that asks again. A failure is remembered against the window it was
     for, and cleared as soon as the view leaves that window or is covered so revisiting it starts fresh cleanly. */
  const [failure, setFailure] = useState<{ key: string; authExpired: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    cache.current.delete(wantedKey);
    setFailure(null);
    setAttempt((count) => count + 1);
  }, [wantedKey]);

  if (failure !== null && (covered || failure.key !== wantedKey)) {
    setFailure(null);
  }

  useEffect(() => {
    if (covered) return;
    return requestWhenSettled({
      cache: cache.current,
      key: wantedKey,
      url: `/api/region/context?region=${region}`,
      fetchImpl,
      // Fire the initial context fetch immediately on mount; debounce subsequent pans/zooms.
      debounceMs: hasRequested.current ? FETCH_DEBOUNCE_MS : 0,
      onStart: () => { hasRequested.current = true; },
      shouldCache: isContextCacheable,
      onData: (body) => {
        setShown({ scope: contextScope, context: body });
        setFailure(null);
      },
      onError: (error) => {
        const status = error instanceof RegionRequestError ? error.status : null;
        setFailure({ key: wantedKey, authExpired: status === 401 || status === 403 });
      },
    });
  }, [covered, wantedKey, fetchImpl, attempt, contextScope, region]);

  const failed = !covered && failure !== null && failure.key === wantedKey;
  return { context, loading: !covered && !failed, failed, authExpired: failed && failure.authExpired, retry };
}

/* ---------------------------------------------------------------------- LD */

export type LdStatus =
  | Readonly<{ state: "idle" }>
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "ready"; panel: string; matched: number; total: number }>
  | Readonly<{ state: "unavailable"; reason: LdFailure | "error" | "auth_expired" | "invalid_request" }>;

export type LdState = Readonly<{
  /** r² by `rowKey` for the current reference and population, or null while there is none. */
  ld: ReadonlyMap<string, number> | null;
  /** The panel the colours on screen came from: the last answer for this reference, which outlives a request still in flight. */
  panel: string | null;
  status: LdStatus;
  /** The reference is not in the rows' window, so there is nothing to ask. */
  offscreen: boolean;
  /** Ask again for the current window's LD after a transient error or outage. */
  retry: () => void;
}>;

/**
 * r² for the reference variant, accumulated as the window moves. The r² of a
 * variant against the reference does not change when the window does, so a pan
 * keeps what it has and asks only for what it lacks (its new rows plot grey for a
 * moment, then colour); a new reference or population starts from nothing.
 */
export function useRegionLd(
  input: Readonly<{
    trait: string;
    ancestry: Ancestry;
    /** The window the rows on screen were read for. */
    window: RegionWindow | null;
    referenceId: string | null;
    pop: LdPopulation;
    fetchImpl: Fetcher;
    scopeKey: string;
  }>,
): LdState {
  const { trait, ancestry, window, referenceId, pop, fetchImpl, scopeKey } = input;
  const referenceKey = referenceId === null ? null : `${scopeKey}|${referenceId}|${pop}`;
  const referenceParts = referenceId === null ? null : referenceId.split(":");
  const referenceChrom = referenceParts !== null && referenceParts.length >= 2 ? referenceParts[0] : null;
  const referencePos = referenceParts !== null && referenceParts.length >= 2 ? Number(referenceParts[1]) : null;
  const offscreen =
    window !== null &&
    referenceId !== null &&
    (referenceChrom !== window.chrom ||
      (referencePos !== null && Number.isFinite(referencePos) && (referencePos < window.start || referencePos > window.end)));
  const unsupportedPanelReference =
    window !== null &&
    referenceId !== null &&
    !offscreen &&
    toPanelVariant(referenceId) === null;
  const askable =
    window !== null &&
    referenceId !== null &&
    referenceChrom === window.chrom &&
    !offscreen &&
    !unsupportedPanelReference;
  const requestKey = askable ? `${scopeKey}|${trait}|${ancestry}|${regionString(window)}|${referenceId}|${pop}` : null;

  const [state, setState] = useState<{
    referenceKey: string | null;
    map: ReadonlyMap<string, number>;
    panel: string | null;
    handled: string | null;
    status: LdStatus;
  }>({ referenceKey: null, map: new Map(), panel: null, handled: null, status: { state: "idle" } });
  const cache = useRef(new Map<string, RegionLdResponse>());
  const hasRequested = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    if (requestKey !== null) cache.current.delete(requestKey);
    setState((previous) => (previous.handled === requestKey ? { ...previous, handled: null } : previous));
    setAttempt((count) => count + 1);
  }, [requestKey]);
  const chrom = window?.chrom;
  const start = window?.start;
  const end = window?.end;

  if (state.status.state === "unavailable" && state.handled !== null && state.handled !== requestKey) {
    setState((previous) =>
      previous.status.state === "unavailable" && previous.handled !== null && previous.handled !== requestKey
        ? { ...previous, handled: null }
        : previous,
    );
  }

  useEffect(() => {
    if (requestKey === null || state.handled === requestKey || referenceId === null || chrom === undefined) return;
    /* No answer, or a failed one. The colours of ANOTHER reference or population must not be carried over to this one:
       `...previous` kept them under the new key, so a failed request after a switch painted the old bins as this reference's r². */
    const unavailable = (reason: LdFailure | "error" | "auth_expired" | "invalid_request") =>
      setState((previous) => {
        const same = previous.referenceKey === referenceKey;
        return { referenceKey, map: same ? previous.map : new Map<string, number>(), panel: same ? previous.panel : null, handled: requestKey, status: { state: "unavailable", reason } };
      });
    const params = new URLSearchParams({ trait, ancestry, region: `${chrom}:${start}-${end}`, ref: referenceId, pop });
    return requestWhenSettled({
      cache: cache.current,
      key: requestKey,
      url: `/api/region/ld?${params}`,
      fetchImpl,
      // Fire the initial LD lookup immediately on mount; debounce subsequent view/population changes.
      debounceMs: hasRequested.current ? FETCH_DEBOUNCE_MS : 0,
      onStart: () => { hasRequested.current = true; },
      shouldCache: (response) => response.status === "ready" || response.reason !== "service_unavailable",
      onData: (response: RegionLdResponse) => {
        if (response.status !== "ready") {
          unavailable(response.reason);
          return;
        }
        setState((previous) => {
          const merged = new Map<string, number>(previous.referenceKey === referenceKey ? previous.map : []);
          for (const [key, r2] of ldLookup(response.entries)) merged.set(key, r2);
          return { referenceKey, map: merged, panel: response.panel, handled: requestKey, status: { state: "ready", panel: response.panel, matched: response.matched, total: response.total } };
        });
      },
      onError: (error) => {
        const status = error instanceof RegionRequestError ? error.status : null;
        unavailable(
          status === 401 || status === 403
            ? "auth_expired"
            : status === 400
              ? "invalid_request"
              : "error",
        );
      },
    });
  }, [requestKey, state.handled, referenceKey, referenceId, trait, ancestry, chrom, start, end, pop, fetchImpl, attempt]);

  const current = state.referenceKey === referenceKey;
  let status: LdStatus = { state: "idle" };
  if (unsupportedPanelReference) {
    status = { state: "unavailable", reason: "ref_not_in_panel" };
  } else if (askable) {
    status = current && state.handled === requestKey ? state.status : { state: "loading" };
  } else if (offscreen && current) {
    status = state.status;
  }
  return {
    ld: !unsupportedPanelReference && current && referenceKey !== null ? state.map : null,
    panel: !unsupportedPanelReference && current && referenceKey !== null ? state.panel : null,
    status,
    offscreen,
    retry,
  };
}
