import "server-only";

import {
  GENOME_WIDE_LOGP,
  type AnnotationFailure,
  type CatalogEntry,
  type LdPopulation,
  type RecombSeries,
  type RegionGene,
  type RegionWindow,
} from "@/features/regional-page/contracts";
import type { LdColumns, LdCorrelationMetric } from "@/features/regional-page/ld";
import { snapOut, startsPastChromosome } from "@/lib/genomics/region-window";
import { GENOME_BUILD } from "@/lib/constants";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import { readCapped } from "@/lib/read-capped";
import { enabledUnlessOff } from "@/lib/env-flag";

/**
 * The annotation layers of a LocusZoom regional plot -- gene models,
 * recombination rate, GWAS Catalog hits and linkage disequilibrium -- come from
 * the University of Michigan's LocusZoom portal, exactly as they did in the old
 * PheWeb page (`region.js` pointed its data sources at the same two hosts). The
 * difference is WHO asks: that page asked from the reader's browser; this one
 * asks from the server, so the browser only ever talks to this app, a failure or
 * a slow answer is contained and cached here, and the operator has one switch
 * to turn the egress off (`REGION_ANNOTATIONS_ENABLED=false`).
 *
 * What leaves this server is a genome build, a chromosome, a window and, for LD,
 * one reference variant: public coordinates, never a p-value, an effect size or
 * anything about a phenotype or a participant.
 *
 * Everything that comes back is third-party JSON and is validated before it is
 * used; a layer that fails any check is "unavailable", never a partial guess.
 */

const DEFAULT_API = "https://portaldev.sph.umich.edu/api/v1/";
const DEFAULT_LD = "https://portaldev.sph.umich.edu/ld/";
/** The reference panel LocusZoom itself upgrades `1000G` to for GRCh38: the one with whole-genome data. */
export const LD_PANEL = "1000G-FRZ09";
/** Provider-supported reference names, verified separately for each assembly. */
export const ldPanelForBuild = (build: GenomeBuild): string => build === "GRCh37" ? "1000G" : LD_PANEL;

const TIMEOUT_MS = 8_000;
const LD_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_LD_PAGES = 8;
const MAX_LD_ROWS = 500_000;
const MAX_LD_TOTAL_BYTES = 32 * 1024 * 1024;
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
/** A failure is remembered briefly, so an outage costs one wait per half minute and not one per pan. */
const FAILURE_TTL_MS = 30 * 1000;

export type PortalConfig = Readonly<{ enabled: boolean; api: string; ld: string }>;

function baseUrl(raw: string | undefined, fallback: string): string {
  const value = raw?.trim();
  if (!value) return fallback;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return fallback;
    return url.href.endsWith("/") ? url.href : `${url.href}/`;
  } catch {
    return fallback;
  }
}

/**
 * Read on every call, never cached, like `EXPORTS_ENABLED`: the Docker image is
 * built once and handed its environment at run time. ON unless turned off, since
 * that is what the old page did; an unrecognised value is OFF with a warning
 * (`enabledUnlessOff`), because this is a data-egress control.
 */
export function portalConfig(env: Readonly<Record<string, string | undefined>> = process.env): PortalConfig {
  return {
    enabled: enabledUnlessOff(env, "REGION_ANNOTATIONS_ENABLED", { tag: "region", consequence: "portal annotations are OFF" }),
    api: baseUrl(env.LOCUSZOOM_API_URL, DEFAULT_API),
    ld: baseUrl(env.LOCUSZOOM_LD_URL, DEFAULT_LD),
  };
}

/* ------------------------------------------------------------------ cache */

/**
 * A load in flight is shared as its promise; a settled answer is kept as a plain value. A cached
 * promise would also keep alive the request context it was created in (on Node 22's async_hooks
 * AsyncLocalStorage), and with it that request's dataset catalog, for as long as the entry lives.
 */
type Entry = { expires: number; pending: Promise<unknown> | null; value?: unknown };
type Stores = { annotation: Map<string, Entry>; ld: Map<string, Entry> };
type CacheScope = keyof Stores;
const PINNED = Symbol.for("pheweb.region-portal-cache");
type PinnedGlobal = typeof globalThis & { [PINNED]?: Stores };
/** Genes, recombination and catalog answers are small: a few kilobytes each. */
const MAX_ENTRIES = 400;
/**
 * An LD answer is every variant of the panel in its window -- about 0.5 MB for SAS and 1.6 MB for
 * ALL over 500 kb -- so it has a count of its own. Sharing the 400 above, a busy day of panning
 * could have held 180 MB (SAS) to 630 MB (ALL) of it.
 */
const MAX_LD_ENTRIES = 32;

function cacheStores(): Stores {
  const scope = globalThis as PinnedGlobal;
  const found = scope[PINNED];
  // A module instance from before the two budgets (a hot reload) pinned a bare Map; start clean rather than misread it.
  if (found && "annotation" in found && "ld" in found) return found;
  return (scope[PINNED] = { annotation: new Map(), ld: new Map() });
}

/** For tests: forget everything remembered. */
export function clearPortalCache(): void {
  const stores = cacheStores();
  stores.annotation.clear();
  stores.ld.clear();
}

/**
 * One load per key at a time and a short memory of the answer. The cache holds
 * the PROMISE, so two panes asking for the same window while the first is in
 * flight share one request, however long it takes: a load in flight does not
 * expire, only an answer does. Oldest-first eviction, and a hit is re-inserted
 * so what is in use stays; a key that is asked again after it expired goes to
 * the back of the queue as well, not back to its old slot, which was the next to go.
 */
async function remembered<T extends { status: string }>(
  key: string,
  load: () => Promise<T>,
  now: () => number,
  /** An answer worth keeping for hours: every `ok`, and for LD also "the panel has no such variant". */
  keep: (value: T) => boolean = (value) => value.status === "ok",
  scope: CacheScope = "annotation",
): Promise<T> {
  const store = cacheStores()[scope];
  const limit = scope === "ld" ? MAX_LD_ENTRIES : MAX_ENTRIES;
  const hit = store.get(key);
  if (hit && hit.expires > now()) {
    store.delete(key);
    store.set(key, hit);
    return (hit.pending ?? Promise.resolve(hit.value)) as Promise<T>;
  }
  const pending = load();
  const entry: Entry = { expires: Number.POSITIVE_INFINITY, pending };
  store.delete(key);
  store.set(key, entry);
  while (store.size > limit) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
  const settled = await pending.catch(() => null);
  if (settled === null) {
    if (store.get(key) === entry) store.delete(key);
  } else {
    entry.value = settled;
    entry.pending = null;
    entry.expires = now() + (keep(settled) ? SUCCESS_TTL_MS : FAILURE_TTL_MS);
  }
  return pending;
}

/* ------------------------------------------------------------------- http */

export type PortalDeps = Readonly<{
  fetch?: typeof fetch;
  now?: () => number;
  config?: PortalConfig;
  build?: GenomeBuild | null;
}>;

type Fetched =
  | { ok: true; json: unknown; bytes: number }
  | { ok: false; reason: AnnotationFailure; httpStatus?: number };

/** A portal that cannot be had is worth a line in the server's log, once per answer the cache keeps, not per pan. */
function failed(url: string, reason: AnnotationFailure, httpStatus?: number): Fetched {
  console.warn(`[region] portal ${reason}: ${url.split("?")[0]}`);
  return httpStatus === undefined ? { ok: false, reason } : { ok: false, reason, httpStatus };
}

function errorName(error: unknown): string {
  return error !== null && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
}

async function getJson(url: string, timeoutMs: number, doFetch: typeof fetch, signal?: AbortSignal): Promise<Fetched> {
  let response: Response;
  try {
    response = await doFetch(url, {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = errorName(error);
    return failed(url, name === "TimeoutError" || name === "AbortError" ? "timeout" : "network");
  }
  if (!response.ok) return failed(url, "http", response.status);
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return failed(url, "invalid");
  try {
    const body = await readCapped(response, MAX_BODY_BYTES);
    if (body === null) return failed(url, "invalid");
    return { ok: true, json: JSON.parse(body.text), bytes: body.bytes };
  } catch (error) {
    const name = errorName(error);
    if (name === "TimeoutError" || name === "AbortError") return failed(url, "timeout");
    return failed(url, "invalid");
  }
}

export type PortalOutcome<T> =
  | Readonly<{ status: "ok"; value: T }>
  | Readonly<{ status: "unavailable"; reason: AnnotationFailure }>;

const unavailable = (reason: AnnotationFailure): PortalOutcome<never> => ({ status: "unavailable", reason });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function validChrom(chrom: string): boolean {
  return /^(?:[1-9]|1[0-9]|2[0-2]|X|Y)$/.test(chrom);
}

function validWindow(window: RegionWindow, build: GenomeBuild): boolean {
  return validChrom(window.chrom) && Number.isSafeInteger(window.start) && Number.isSafeInteger(window.end) &&
    window.start >= 1 && window.end >= window.start && (build === "GRCh37" || build === "GRCh38") && !startsPastChromosome(window, build);
}

/* ------------------------------------------------------------------ genes */

/**
 * One transcript stands for a gene: the first the portal lists, whatever its
 * exon count, because that is the one LocusZoom's gene track draws
 * (`transcripts[0]`), so the exon boxes are the ones the old page showed. The
 * gene-level `exons` the portal also sends are the UNION of every transcript's
 * (HBB's six transcripts make fifteen overlapping boxes, which reads as noise),
 * so they are used only for a gene that lists no transcript at all. A first
 * transcript with no exons draws the gene's span alone, as it did there.
 */
export function parseGenes(json: unknown): RegionGene[] | null {
  if (!isRecord(json) || !Array.isArray(json.data)) return null;
  const genes: RegionGene[] = [];
  for (const raw of json.data) {
    if (!isRecord(raw)) continue;
    const { gene_name: name, gene_id: id, gene_type: type, start, end, strand } = raw;
    if (typeof name !== "string" || name.length === 0 || name.length > 64 || !finite(start) || !finite(end) || end < start) continue;
    const exonsOf = (source: unknown): Array<[number, number]> => {
      if (!Array.isArray(source)) return [];
      const exons: Array<[number, number]> = [];
      for (const exon of source) {
        if (isRecord(exon) && finite(exon.start) && finite(exon.end) && exon.end >= exon.start) exons.push([exon.start, exon.end]);
      }
      return exons.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    };
    const first = Array.isArray(raw.transcripts) ? raw.transcripts.find(isRecord) : undefined;
    const exons = exonsOf(first !== undefined ? first.exons : raw.exons);
    const transcriptId = first !== undefined && typeof first.transcript_id === "string" ? first.transcript_id : null;
    genes.push({
      id: typeof id === "string" && id.length > 0 ? id : null,
      name,
      type: typeof type === "string" && type.length > 0 ? type : null,
      start,
      end,
      strand: strand === "+" || strand === "-" ? strand : null,
      exons,
      transcriptId,
      // The portal knows nothing of this app's pages; `loadRegionContext` sets it from the local gene list.
      linked: false,
    });
  }
  return genes;
}

/**
 * One annotation layer. The layers differ only in the URL they ask for, the parser that decides
 * whether the answer is trusted, and the name their cache entry carries; the flow is the same: a
 * switched-off portal or an impossible window answers without a request, anything else is one
 * remembered, validated fetch.
 */
async function portalLayer<T>(
  layer: "genes" | "recomb" | "catalog",
  window: RegionWindow,
  deps: PortalDeps,
  urlFor: (api: string) => string,
  parse: (json: unknown) => T | null,
): Promise<PortalOutcome<T>> {
  const config = deps.config ?? portalConfig();
  if (!config.enabled) return unavailable("disabled");
  if (deps.build === null) return unavailable("disabled");
  const build = deps.build ?? GENOME_BUILD;
  if (!validWindow(window, build)) return unavailable("invalid");
  const url = `${urlFor(config.api)}&build=${build}`;
  return remembered<PortalOutcome<T>>(`${layer}:${url}`, async () => {
    const fetched = await getJson(url, TIMEOUT_MS, deps.fetch ?? fetch);
    if (!fetched.ok) return unavailable(fetched.reason);
    const value = parse(fetched.json);
    return value === null ? unavailable("invalid") : { status: "ok" as const, value };
  }, deps.now ?? Date.now);
}

export async function portalGenes(window: RegionWindow, deps: PortalDeps = {}): Promise<PortalOutcome<RegionGene[]>> {
  const filter = `chrom eq '${window.chrom}' and start le ${window.end} and end ge ${window.start}`;
  return portalLayer("genes", window, deps, (api) => `${api}annotation/genes/?filter=${encodeURIComponent(filter)}`, parseGenes);
}

/* ------------------------------------------------------------ recombination */

export function parseRecomb(json: unknown): RecombSeries | null {
  if (!isRecord(json)) return null;
  const data = json.data;
  const points: Array<[number, number]> = [];
  if (isRecord(data) && Array.isArray(data.position) && Array.isArray(data.recomb_rate)) {
    const length = Math.min(data.position.length, data.recomb_rate.length);
    for (let i = 0; i < length; i += 1) {
      const position = data.position[i];
      const rate = data.recomb_rate[i];
      if (finite(position) && finite(rate) && rate >= 0) points.push([position, rate]);
    }
  } else if (Array.isArray(data)) {
    for (const row of data) {
      if (isRecord(row) && finite(row.position) && finite(row.recomb_rate) && row.recomb_rate >= 0) points.push([row.position, row.recomb_rate]);
    }
  } else {
    return null;
  }
  points.sort((a, b) => a[0] - b[0]);
  return { pos: points.map((point) => point[0]), rate: points.map((point) => point[1]) };
}

export async function portalRecomb(window: RegionWindow, deps: PortalDeps = {}): Promise<PortalOutcome<RecombSeries>> {
  const filter = `chromosome eq '${window.chrom}' and position le ${window.end} and position ge ${window.start}`;
  return portalLayer("recomb", window, deps, (api) => `${api}annotation/recomb/results/?filter=${encodeURIComponent(filter)}`, parseRecomb);
}

/* ------------------------------------------------------------------ catalog */

/**
 * The best claim at each position, kept only where it is genome-wide
 * significant, which is the filter LocusZoom's catalog track applies. `count`
 * is every entry at the position, as its tooltip's "Catalog entries" is.
 */
export function parseCatalog(json: unknown): CatalogEntry[] | null {
  if (!isRecord(json) || !Array.isArray(json.data)) return null;
  const byPosition = new Map<number, { best: CatalogEntry; count: number }>();
  for (const raw of json.data) {
    if (!isRecord(raw) || !finite(raw.pos) || !finite(raw.log_pvalue) || typeof raw.trait !== "string" || raw.trait.length === 0) continue;
    const found = byPosition.get(raw.pos);
    const candidate: CatalogEntry = {
      pos: raw.pos,
      rsid: typeof raw.rsid === "string" && /^rs\d+$/.test(raw.rsid) ? raw.rsid : null,
      trait: raw.trait.slice(0, 160),
      logP: raw.log_pvalue,
      count: 1,
    };
    if (!found) byPosition.set(raw.pos, { best: candidate, count: 1 });
    else {
      found.count += 1;
      if (candidate.logP > found.best.logP) found.best = candidate;
    }
  }
  return [...byPosition.values()]
    .filter(({ best }) => best.logP >= GENOME_WIDE_LOGP)
    .map(({ best, count }) => ({ ...best, count }))
    .sort((a, b) => a.pos - b.pos);
}

export async function portalCatalog(window: RegionWindow, deps: PortalDeps = {}): Promise<PortalOutcome<CatalogEntry[]>> {
  const filter = `chrom eq '${window.chrom}' and pos ge ${window.start} and pos le ${window.end}`;
  return portalLayer("catalog", window, deps, (api) => `${api}annotation/gwascatalog/results/?format=objects&sort=pos&filter=${encodeURIComponent(filter)}`, parseCatalog);
}

/* ----------------------------------------------------------------------- LD */

export type PortalLd =
  | Readonly<{ status: "ok"; value: Readonly<{ columns: LdColumns; panel: string }> }>
  /** The server answered, and has no such variant: it is not in the panel. */
  | Readonly<{ status: "empty" }>
  | Readonly<{ status: "unavailable"; reason: AnnotationFailure }>;

interface ParsedLdPage {
  readonly variant1: string | null;
  readonly variant2: string[];
  readonly position2: number[];
  readonly correlation: Array<number | null>;
  readonly signedR: Array<number | null> | null;
  readonly metric: LdCorrelationMetric;
  readonly next: string | null;
}

function parseLdPage(json: unknown, requestedMetric: LdCorrelationMetric): ParsedLdPage | null {
  if (!isRecord(json) || !isRecord(json.data)) return null;
  const { variant1, variant2, position2, correlation, rsquare } = json.data;
  if (!Array.isArray(variant2) || !Array.isArray(position2)) return null;

  let rawValues: unknown[];
  let effectiveMetric: LdCorrelationMetric;
  if (Array.isArray(correlation)) {
    rawValues = correlation;
    effectiveMetric = requestedMetric;
  } else if (Array.isArray(rsquare)) {
    rawValues = rsquare;
    effectiveMetric = "rsquare";
  } else {
    return null;
  }

  const len = variant2.length;
  if (len !== position2.length || len !== rawValues.length) return null;

  let matchedVariant1: string | null = null;
  if (Array.isArray(variant1)) {
    const first = variant1.find((v): v is string => typeof v === "string" && v.length > 0);
    if (first) matchedVariant1 = first;
  }

  const next = typeof json.next === "string" ? json.next : null;
  if (effectiveMetric === "rsquare") {
    for (let i = 0; i < len; i += 1) {
      const raw = rawValues[i];
      if (typeof variant2[i] !== "string" || !finite(position2[i]) || (raw !== null && !finite(raw))) {
        return null;
      }
    }
    return {
      variant1: matchedVariant1,
      variant2: variant2 as string[],
      position2: position2 as number[],
      correlation: rawValues as Array<number | null>,
      signedR: null,
      metric: "rsquare",
      next,
    };
  }

  const r2Out = new Array<number | null>(len);
  const signedROut = new Array<number | null>(len);
  for (let i = 0; i < len; i += 1) {
    const raw = rawValues[i];
    if (typeof variant2[i] !== "string" || !finite(position2[i]) || (raw !== null && !finite(raw))) {
      return null;
    }
    if (raw === null) {
      signedROut[i] = null;
      r2Out[i] = null;
    } else if (Math.abs(raw) <= 1 + 1e-6) {
      const clamped = Math.max(-1, Math.min(1, raw));
      signedROut[i] = Object.is(clamped, -0) ? 0 : clamped;
      r2Out[i] = Math.min(1, clamped * clamped);
    } else {
      signedROut[i] = null;
      r2Out[i] = null;
    }
  }
  return {
    variant1: matchedVariant1,
    variant2: variant2 as string[],
    position2: position2 as number[],
    correlation: r2Out,
    signedR: signedROut,
    metric: "r",
    next,
  };
}

/**
 * The grid LD windows are asked for on. The reader's view is exact, and every pan that settles
 * is a new one; asked for as it is, each would be its own upstream request and its own
 * half-megabyte cache entry. Snapped outward, the views inside one cell share one answer. The
 * join to the series' rows is still made against the view's own rows, so nothing else changes.
 */
const LD_GRID = 100_000;

export const snapLdWindow = (window: RegionWindow, build: GenomeBuild = GENOME_BUILD): RegionWindow => snapOut(window, LD_GRID, build);

/**
 * The server's own link to the next page, rebuilt on the configured origin, or null when it is
 * not one this server may follow. The link comes from the response, so it must not be able to
 * send us anywhere else: same host, and under the configured path. The SCHEME is the
 * configuration's, not the link's, because the real server writes its absolute links as `http://`
 * behind an `https://` front, and following that literally is both a downgrade and, with an origin
 * check that includes the scheme, a link that is never followed.
 */
export function ldNextLink(next: string, base: URL): string | null {
  try {
    const candidate = new URL(next, base);
    if (candidate.hostname !== base.hostname || candidate.port !== base.port) return null;
    if (!candidate.pathname.startsWith(base.pathname)) return null;
    return `${base.origin}${candidate.pathname}${candidate.search}`;
  } catch {
    return null;
  }
}

/**
 * Signed Pearson `r` (and derived `r² = r * r`) between one reference variant and every variant
 * of the window, from the LocusZoom LD server (`correlation=r`, with clean fallback if an upstream
 * or mock endpoint only supports `correlation=rsquare`). The reference is tried as given and then,
 * for an equal-length variant, with alleles swapped, because the server matches the panel's own
 * ref/alt order exactly and answers a mismatch with an empty 200, not an error. The server pages
 * its answer: the next page is followed (`ldNextLink`), and an answer that cannot be had whole --
 * a link it may not follow, or more pages than a window can need -- is unavailable, never a part
 * of the panel passed off as the panel.
 */
export async function portalLd(
  input: Readonly<{ window: RegionWindow; pop: LdPopulation; panelVariants: readonly string[]; build?: GenomeBuild | null }>,
  deps: PortalDeps = {},
): Promise<PortalLd> {
  const config = deps.config ?? portalConfig();
  if (!config.enabled) return { status: "unavailable", reason: "disabled" };
  const { pop } = input;
  if (input.build === null || deps.build === null) return { status: "unavailable", reason: "disabled" };
  const build = input.build ?? deps.build ?? GENOME_BUILD;
  if (!validWindow(input.window, build)) return { status: "unavailable", reason: "invalid" };
  const window = snapLdWindow(input.window, build);
  const panel = ldPanelForBuild(build);
  const base = new URL(config.ld);
  const doFetch = deps.fetch ?? fetch;
  const canonicalVariantsKey =
    input.panelVariants.length > 1
      ? [...input.panelVariants].sort().join(",")
      : (input.panelVariants[0] ?? "");
  const key = `ld:${config.ld}:${build}:${panel}:${pop}:${window.chrom}:${window.start}-${window.end}:${canonicalVariantsKey}`;
  return remembered<PortalLd>(key, async (): Promise<PortalLd> => {
    const deadline = AbortSignal.timeout(LD_TIMEOUT_MS);
    let totalBytes = 0;
    const ldUrlFor = (variant: string, metric: LdCorrelationMetric) =>
      `${config.ld}genome_builds/${build}/references/${panel}/populations/${pop}/variants?correlation=${metric}&variant=${encodeURIComponent(variant)}&chrom=${encodeURIComponent(window.chrom)}&start=${window.start}&stop=${window.end}`;

    for (const variant of input.panelVariants) {
      let activeMetric: LdCorrelationMetric = "r";
      let url: string | null = ldUrlFor(variant, activeMetric);
      let variant2: string[] | null = null;
      let position2: number[] | null = null;
      let correlation: Array<number | null> | null = null;
      let signedR: Array<number | null> | null = null;
      let matchedVariant1: string | null = null;
      let finalMetric: LdCorrelationMetric = "r";

      for (let page = 0; url !== null; page += 1) {
        if (page >= MAX_LD_PAGES) {
          console.warn(`[region] portal LD answer is longer than ${MAX_LD_PAGES} pages; not using a part of it`);
          return { status: "unavailable", reason: "invalid" };
        }
        const fetched = await getJson(url, LD_TIMEOUT_MS, doFetch, deadline);
        if (!fetched.ok) {
          if (
            page === 0 &&
            activeMetric === "r" &&
            fetched.reason === "http" &&
            (fetched.httpStatus === 400 || fetched.httpStatus === 422)
          ) {
            activeMetric = "rsquare";
            finalMetric = "rsquare";
            signedR = null;
            url = ldUrlFor(variant, activeMetric);
            page = -1;
            continue;
          }
          return { status: "unavailable", reason: fetched.reason };
        }
        totalBytes += fetched.bytes;
        if (totalBytes > MAX_LD_TOTAL_BYTES) return { status: "unavailable", reason: "invalid" };
        const parsed = parseLdPage(fetched.json, activeMetric);
        if (parsed === null) return { status: "unavailable", reason: "invalid" };
        const existingLen = variant2 ? variant2.length : 0;
        if (existingLen + parsed.variant2.length > MAX_LD_ROWS) return { status: "unavailable", reason: "invalid" };
        if (matchedVariant1 === null && parsed.variant1 !== null) {
          matchedVariant1 = parsed.variant1;
        }
        if (parsed.metric !== "r" || parsed.signedR === null) {
          finalMetric = "rsquare";
          signedR = null;
        }
        if (variant2 === null) {
          // Zero-copy fast path for single-page LD responses (avoids cloning 10k-50k entries).
          variant2 = parsed.variant2;
          position2 = parsed.position2;
          correlation = parsed.correlation;
          signedR = finalMetric === "r" ? parsed.signedR : null;
        } else {
          for (let index = 0; index < parsed.variant2.length; index += 1) {
            variant2.push(parsed.variant2[index]);
            position2!.push(parsed.position2[index]);
            correlation!.push(parsed.correlation[index]);
            if (signedR !== null && parsed.signedR !== null) {
              signedR.push(parsed.signedR[index]);
            }
          }
        }
        if (parsed.next === null) {
          url = null;
        } else {
          url = ldNextLink(parsed.next, base);
          if (url === null) {
            console.warn("[region] portal LD answer names a next page this server may not follow; not using a part of it");
            return { status: "unavailable", reason: "invalid" };
          }
        }
      }
      if (position2 && position2.length > 0) {
        return {
          status: "ok",
          value: {
            columns: {
              variant2: variant2!,
              position2,
              correlation: correlation!,
              ...(signedR !== null ? { signedR } : {}),
              variant1: matchedVariant1 ?? variant,
              metric: finalMetric,
            },
            panel,
          },
        };
      }
    }
    return { status: "empty" };
  }, deps.now ?? Date.now, (value) => value.status !== "unavailable", "ld");
}
