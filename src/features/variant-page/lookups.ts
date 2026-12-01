import "server-only";

import { NO_LINKS, MAX_LOOKUP_RSIDS, isRsid, type VariantLinks } from "@/features/variant-page/lookup-contracts";
import { GENOME_BUILD } from "@/lib/constants";
import { enabledUnlessOff } from "@/lib/env-flag";
import { PHEMESH_USER_AGENT } from "@/lib/pheweb/public-http";
import { readCapped } from "@/lib/read-capped";
import { openTargetsVariantId, type ParsedVariant } from "@/lib/variants";

/**
 * The three outside lookups the old PheWeb variant page made after it loaded -- ClinVar, PubMed and
 * Open Targets -- each of which added a link to the page if the service knew the variant.
 *
 * The old page asked from the reader's browser (ClinVar and PubMed, at NCBI) and from its server
 * (Open Targets Genetics, a service that has since been retired). This one asks from the server
 * for all three, as the regional plot asks the LocusZoom portal: the browser only ever talks to
 * this app, an answer is cached, a failure is contained, and the operator has one switch to turn
 * the egress off (`VARIANT_LOOKUPS_ENABLED=false`). NCBI allows three requests a second per
 * address and answers 429 to the fourth, and every reader now shares this server's address, which
 * is what the cache, the short memory of failures and the gate that spaces NCBI requests are for.
 * (One variant with three rsIDs is four requests at once: without the gate, one of them failed.)
 *
 * What leaves this server is what the old page sent: a chromosome and position (ClinVar), an
 * rsID (PubMed) and a GRCh38 variant id (Open Targets). Never a p-value, an effect size or
 * anything about a phenotype or a participant.
 *
 * Everything that comes back is third-party JSON and is checked before it is used. A lookup that
 * fails, or finds nothing, adds no link, as it did not before.
 */

const NCBI_ESEARCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi";
const OPEN_TARGETS_API = "https://api.platform.opentargets.org/api/v4/graphql";
const OPEN_TARGETS_QUERY = "query($id:String!){variant(variantId:$id){id}}";

/**
 * Open Targets' gateway answers 403 to the User-Agent Node's fetch sends by default (`node`) and
 * serves one that names the application, which is also what NCBI asks of a client. The honest
 * name is sent on every lookup; it identifies this app, it does not pose as a browser.
 */
const USER_AGENT = PHEMESH_USER_AGENT;

const TIMEOUT_MS = 6_000;
const MAX_BODY_BYTES = 256 * 1024;
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
/** A failure is remembered briefly, so an outage costs one wait per half minute and not one per page view. */
const FAILURE_TTL_MS = 30 * 1000;
const MAX_ENTRIES = 500;
/**
 * NCBI's limit is three requests a second per address, but measured against the service requests
 * 0.35 s apart still drew an occasional 429 and 0.4 s apart did not, so turns are 0.45 s apart.
 * One process keeps to it; several behind one address can still exceed it, and the link is then
 * simply left out for half a minute.
 */
const NCBI_SPACING_MS = 450;
/**
 * A request that would have to wait longer than this for its turn is not made: a link is not worth
 * an unbounded queue. The links arrive after the page, so a few seconds' wait costs little; it is
 * about a dozen requests, which is several readers' worth.
 */
const NCBI_MAX_WAIT_MS = 5_000;
/**
 * Spacing the turns is not enough on its own: a request that has to open a new connection arrives
 * late, and the ones behind it bunch up at NCBI (measured: a few 429s in a burst even at 0.45 s).
 * A 429 is therefore tried once more, after NCBI's one-second window has passed, through the gate.
 */
const NCBI_RETRY_DELAY_MS = 1_000;

export type LookupConfig = Readonly<{ enabled: boolean }>;

/** Read on every call, never cached, like `REGION_ANNOTATIONS_ENABLED`: ON unless turned off, and a value it does not recognise is OFF with a warning. */
export function lookupConfig(env: Readonly<Record<string, string | undefined>> = process.env): LookupConfig {
  return { enabled: enabledUnlessOff(env, "VARIANT_LOOKUPS_ENABLED", { tag: "variant", consequence: "variant lookups are OFF" }) };
}

export type LookupFailure = "disabled" | "timeout" | "network" | "http" | "invalid" | "busy";

export type LookupOutcome<T> =
  | Readonly<{ status: "ok"; value: T }>
  | Readonly<{ status: "unavailable"; reason: LookupFailure }>;

export type LookupDeps = Readonly<{
  fetch?: typeof fetch;
  now?: () => number;
  /** Waits for NCBI's turn; replaced in tests so the spacing can be read off without waiting. */
  sleep?: (ms: number) => Promise<void>;
  config?: LookupConfig;
  signal?: AbortSignal;
}>;

/** `LookupDeps` with its defaults filled in. */
type Resolved = Readonly<{
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}>;

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function sleepAbortable(
  ms: number,
  sleep: (ms: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (sleep === realSleep) {
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  if (!signal) {
    return sleep(ms).then(() => true);
  }
  return new Promise<boolean>((resolve, reject) => {
    const onAbort = () => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
    sleep(ms).then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(!signal.aborted);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) resolve(false);
        else reject(error);
      },
    );
  });
}

const ok = <T>(value: T): LookupOutcome<T> => ({ status: "ok", value });
const unavailable = (reason: LookupFailure): LookupOutcome<never> => ({ status: "unavailable", reason });

/* ------------------------------------------------------------------ cache */

/**
 * A load in flight is shared via `inflight`; a settled answer is stored as a plain value in
 * `entries`. Keeping a settled Promise in a long-lived cache would retain the request's Node 22
 * AsyncLocalStorage context for the full TTL.
 */
type SettledEntry = { expires: number; value: unknown };
type CacheableResult<T> = { value: T; cacheable: boolean };
type InflightEntry = {
  promise: Promise<CacheableResult<{ status: string }>>;
  controller: AbortController;
  waiters: number;
};
type LookupCacheStore = {
  entries: Map<string, SettledEntry>;
  inflight: Map<string, InflightEntry>;
};
const PINNED = Symbol.for("pheweb.variant-lookups-cache");
type PinnedGlobal = typeof globalThis & { [PINNED]?: LookupCacheStore | Map<string, unknown> };

function cacheStore(): LookupCacheStore {
  const scope = globalThis as PinnedGlobal;
  const found = scope[PINNED];
  if (found && "entries" in found && "inflight" in found) return found;
  return (scope[PINNED] = { entries: new Map(), inflight: new Map() });
}

/** For tests: forget everything remembered, and the NCBI queue with it. */
export function clearLookupCache(): void {
  const store = cacheStore();
  store.entries.clear();
  for (const active of store.inflight.values()) active.controller.abort();
  store.inflight.clear();
  ncbiQueue().nextAt = 0;
}

/* ------------------------------------------------------------ NCBI's turn */

const GATE = Symbol.for("pheweb.variant-lookups-ncbi-gate");
type GateGlobal = typeof globalThis & { [GATE]?: { nextAt: number } };

/** Pinned on `globalThis` like the cache: every reader's requests go out through one address, so one queue. */
function ncbiQueue(): { nextAt: number } {
  const scope = globalThis as GateGlobal;
  return (scope[GATE] ??= { nextAt: 0 });
}

type TurnOutcome = "ok" | "busy" | "aborted";

/**
 * Waits for this request's turn at NCBI. Turns are handed out at once and `NCBI_SPACING_MS` apart,
 * so four lookups started together leave one after another instead of together. Already-aborted
 * requests exit before reserving a slot so cancelled callers never burn NCBI rate-limit budget.
 */
async function ncbiTurn(deps: Resolved, signal?: AbortSignal): Promise<TurnOutcome> {
  if (signal?.aborted) return "aborted";
  const queue = ncbiQueue();
  const start = Math.max(deps.now(), queue.nextAt);
  const wait = start - deps.now();
  if (wait > NCBI_MAX_WAIT_MS) return "busy";
  queue.nextAt = start + NCBI_SPACING_MS;
  if (wait > 0) {
    const completed = await sleepAbortable(wait, deps.sleep, signal);
    if (!completed) return "aborted";
  }
  return "ok";
}

/**
 * One load per key at a time and a short memory of the settled answer. Concurrent callers share a
 * single `inflight` request; once settled, only the plain value is kept in `entries` (LRU up to
 * `MAX_ENTRIES`). If all waiters for an in-flight load abort, the shared upstream request is
 * aborted and its cancellation is not cached.
 */
async function remembered<T extends { status: string }>(
  key: string,
  load: (signal: AbortSignal) => Promise<CacheableResult<T>>,
  now: () => number,
  signal: AbortSignal | undefined,
  onAbort: () => T,
): Promise<T> {
  if (signal?.aborted) return onAbort();
  const store = cacheStore();
  const hit = store.entries.get(key);
  if (hit && hit.expires > now()) {
    store.entries.delete(key);
    store.entries.set(key, hit);
    return hit.value as T;
  }
  let active = store.inflight.get(key);
  if (active?.controller.signal.aborted) {
    store.inflight.delete(key);
    active = undefined;
  }
  if (!active) {
    const controller = new AbortController();
    const promise = load(controller.signal).then((result) => {
      if (result.cacheable) {
        const entry: SettledEntry = {
          expires: now() + (result.value.status === "ok" ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
          value: result.value,
        };
        store.entries.delete(key);
        store.entries.set(key, entry);
        while (store.entries.size > MAX_ENTRIES) {
          const oldest = store.entries.keys().next().value;
          if (oldest === undefined) break;
          store.entries.delete(oldest);
        }
      }
      return result;
    });
    const entry: InflightEntry = { promise, controller, waiters: 0 };
    store.inflight.set(key, entry);
    const cleanup = () => {
      if (store.inflight.get(key) === entry) store.inflight.delete(key);
    };
    promise.then(cleanup, cleanup);
    active = entry;
  }

  active.waiters += 1;
  let released = false;
  const release = (abortIfIdle: boolean) => {
    if (released) return;
    released = true;
    active.waiters -= 1;
    if (abortIfIdle && active.waiters === 0) {
      if (store.inflight.get(key) === active) store.inflight.delete(key);
      active.controller.abort();
    }
  };

  if (!signal) {
    try {
      return (await active.promise).value as T;
    } finally {
      release(false);
    }
  }

  return new Promise<T>((resolve, reject) => {
    const onCallerAbort = () => {
      release(true);
      resolve(onAbort());
    };
    if (signal.aborted) {
      onCallerAbort();
      return;
    }
    signal.addEventListener("abort", onCallerAbort, { once: true });
    active.promise.then(
      (result) => {
        signal.removeEventListener("abort", onCallerAbort);
        release(false);
        resolve(signal.aborted ? onAbort() : (result.value as T));
      },
      (error) => {
        signal.removeEventListener("abort", onCallerAbort);
        release(false);
        if (signal.aborted) resolve(onAbort());
        else reject(error);
      },
    );
  });
}

/* ------------------------------------------------------------------- http */

type Fetched =
  | { ok: true; json: unknown }
  | { ok: false; reason: LookupFailure; status?: number; aborted?: boolean };

/** A lookup that cannot be had is worth a line in the server's log, once per answer the cache keeps. The query is left out: it names the variant. */
function failed(url: string, reason: LookupFailure, status?: number): { ok: false; reason: LookupFailure; status?: number } {
  console.warn(`[variant] lookup ${reason}${status === undefined ? "" : ` ${status}`}: ${url.split("?")[0]}`);
  return status === undefined ? { ok: false, reason } : { ok: false, reason, status };
}

function errorName(error: unknown): string {
  return error !== null && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
}

async function getJson(
  url: string,
  init: RequestInit,
  doFetch: typeof fetch,
  signal?: AbortSignal,
): Promise<Fetched> {
  if (signal?.aborted) return { ok: false, reason: "timeout", aborted: true };
  const headers = new Headers(init.headers);
  headers.set("user-agent", USER_AGENT);
  const timeoutSignal = AbortSignal.timeout(TIMEOUT_MS);
  const fetchSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  let response: Response;
  try {
    response = await doFetch(url, {
      ...init,
      headers,
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: fetchSignal,
    });
  } catch (error) {
    if (signal?.aborted) return { ok: false, reason: "timeout", aborted: true };
    const name = errorName(error);
    return failed(url, name === "TimeoutError" || name === "AbortError" ? "timeout" : "network");
  }
  if (!response.ok) return failed(url, "http", response.status);
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return failed(url, "invalid");
  try {
    const body = await readCapped(response, MAX_BODY_BYTES);
    if (signal?.aborted) return { ok: false, reason: "timeout", aborted: true };
    if (body === null) return failed(url, "invalid");
    return { ok: true, json: JSON.parse(body.text) };
  } catch (error) {
    if (signal?.aborted) return { ok: false, reason: "timeout", aborted: true };
    const name = errorName(error);
    if (name === "TimeoutError" || name === "AbortError") return failed(url, "timeout");
    return failed(url, "invalid");
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/* ------------------------------------------------------------------- NCBI */

/** `esearchresult.count`, which NCBI sends as a string of digits; null for anything else, an `ERROR` answer included. */
export function parseEsearchCount(json: unknown): number | null {
  if (!isRecord(json) || !isRecord(json.esearchresult)) return null;
  const { count } = json.esearchresult;
  return typeof count === "string" && /^\d{1,9}$/.test(count) ? Number(count) : null;
}

async function esearch(db: "clinvar" | "pubmed", term: string, deps: Resolved): Promise<LookupOutcome<number>> {
  const url = `${NCBI_ESEARCH}?db=${db}&retmax=1&retmode=json&tool=phemesh&term=${encodeURIComponent(term)}`;
  return remembered<LookupOutcome<number>>(`ncbi:${url}`, async (inflightSignal) => {
    for (let attempt = 0; ; attempt += 1) {
      const turn = await ncbiTurn(deps, inflightSignal);
      if (turn === "aborted") {
        return { value: unavailable("timeout"), cacheable: false };
      }
      if (turn === "busy") {
        console.warn(`[variant] lookup busy: ${url.split("?")[0]}`);
        return { value: unavailable("busy"), cacheable: true };
      }
      const fetched = await getJson(url, { headers: { accept: "application/json" } }, deps.fetch, inflightSignal);
      if (!fetched.ok) {
        if (fetched.aborted) {
          return { value: unavailable("timeout"), cacheable: false };
        }
        if (fetched.status === 429 && attempt === 0) {
          const waited = await sleepAbortable(NCBI_RETRY_DELAY_MS, deps.sleep, inflightSignal);
          if (!waited) return { value: unavailable("timeout"), cacheable: false };
          continue;
        }
        return { value: unavailable(fetched.reason), cacheable: true };
      }
      const count = parseEsearchCount(fetched.json);
      if (count === null) {
        failed(url, "invalid");
        return { value: unavailable("invalid"), cacheable: true };
      }
      return { value: ok(count), cacheable: true };
    }
  }, deps.now, deps.signal, () => unavailable("timeout"));
}

const CLINVAR_CHROM = /^(?:[1-9]|1[0-9]|2[0-2]|X|Y|MT)$/;

/** How many ClinVar records sit at the variant's position, any allele, as the old page counted them. */
export function clinvarCount(variant: Pick<ParsedVariant, "chrom" | "pos">, deps: Resolved): Promise<LookupOutcome<number>> {
  if (!CLINVAR_CHROM.test(variant.chrom) || !Number.isSafeInteger(variant.pos) || variant.pos <= 0) return Promise.resolve(unavailable("invalid"));
  return esearch("clinvar", `${variant.chrom}[Chromosome] AND ${variant.pos}[Base Position for Assembly ${GENOME_BUILD}]`, deps);
}

/** How many PubMed articles name an rsID. */
export function pubmedCount(rsid: string, deps: Resolved): Promise<LookupOutcome<number>> {
  if (!isRsid(rsid)) return Promise.resolve(unavailable("invalid"));
  return esearch("pubmed", rsid, deps);
}

/* ----------------------------------------------------------- Open Targets */

/**
 * `data.variant` of the GraphQL answer: an object naming the id that was asked for (the platform
 * has the variant), or null (it does not). Anything else, a GraphQL `errors` answer included, is null.
 */
export function parseOpenTargetsVariant(json: unknown, id: string): boolean | null {
  if (!isRecord(json) || !isRecord(json.data) || !("variant" in json.data)) return null;
  const { variant } = json.data;
  if (variant === null) return false;
  return isRecord(variant) && variant.id === id ? true : null;
}

const OPEN_TARGETS_ID = /^(?:[1-9]|1[0-9]|2[0-2]|X|Y)_\d{1,10}_[ACGT]+_[ACGT]+$/;
/** The platform holds short variants under their plain id; an id longer than this is not worth a request. */
const OPEN_TARGETS_MAX_ID = 200;

/** The platform's id for the variant if it has a page for it, null if it has none or the variant is not one it could hold. */
export async function openTargetsPage(variant: ParsedVariant, deps: Resolved): Promise<LookupOutcome<string | null>> {
  const id = openTargetsVariantId(variant);
  if (id.length > OPEN_TARGETS_MAX_ID || !OPEN_TARGETS_ID.test(id)) return ok(null);
  return remembered<LookupOutcome<string | null>>(`opentargets:${id}`, async (inflightSignal) => {
    const fetched = await getJson(
      OPEN_TARGETS_API,
      {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ query: OPEN_TARGETS_QUERY, variables: { id } }),
      },
      deps.fetch,
      inflightSignal,
    );
    if (!fetched.ok) {
      if (fetched.aborted) return { value: unavailable("timeout"), cacheable: false };
      return { value: unavailable(fetched.reason), cacheable: true };
    }
    const found = parseOpenTargetsVariant(fetched.json, id);
    if (found === null) {
      failed(OPEN_TARGETS_API, "invalid");
      return { value: unavailable("invalid"), cacheable: true };
    }
    return { value: ok(found ? id : null), cacheable: true };
  }, deps.now, deps.signal, () => unavailable("timeout"));
}

/* -------------------------------------------------------------------- all */

/**
 * The links worth showing for one variant. The three lookups run together; each that fails or finds
 * nothing is left out of the answer. With the switch off nothing is asked at all.
 */
export async function loadVariantLinks(
  input: Readonly<{ variant: ParsedVariant; rsids: readonly string[] }>,
  deps: LookupDeps = {},
): Promise<VariantLinks> {
  const config = deps.config ?? lookupConfig();
  if (!config.enabled || deps.signal?.aborted) return NO_LINKS;
  const resolved: Resolved = {
    fetch: deps.fetch ?? fetch,
    now: deps.now ?? Date.now,
    sleep: deps.sleep ?? realSleep,
    signal: deps.signal,
  };
  const rsids = [...new Set(input.rsids)].filter(isRsid).slice(0, MAX_LOOKUP_RSIDS);
  const [clinvar, pubmed, openTargets] = await Promise.all([
    clinvarCount(input.variant, resolved),
    Promise.all(rsids.map(async (rsid) => ({ rsid, outcome: await pubmedCount(rsid, resolved) }))),
    openTargetsPage(input.variant, resolved),
  ]);
  return {
    clinvar: clinvar.status === "ok" && clinvar.value > 0 ? { count: clinvar.value } : null,
    pubmed: pubmed.flatMap(({ rsid, outcome }) => (outcome.status === "ok" && outcome.value > 0 ? [{ rsid, count: outcome.value }] : [])),
    openTargets: openTargets.status === "ok" && openTargets.value !== null ? { id: openTargets.value } : null,
  };
}
