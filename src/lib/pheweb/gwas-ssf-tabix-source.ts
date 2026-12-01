import "server-only";

import zlib from "node:zlib";
import { TabixIndexedFile } from "@gmod/tabix";
import { RemoteFile } from "generic-filehandle2";
import { getDataset, type Dataset } from "@/lib/datasets";
import { mlogpFromZ } from "@/lib/genomics/normal-math";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import { checkedPublicRegion, PHEMESH_USER_AGENT, PublicSourceError } from "./public-http";
import {
  association,
  InvalidPublicData,
  outsideWindow,
  type PublicAssociation,
  type PublicRegion,
} from "./public-model";
import { recordSourceReceipt, scientificDigest } from "./provenance";

const GWAS_SSF_TIMEOUT_MS = 15_000;
/** EBI FTP can serve ~1.5 MB `.tbi` index downloads slowly (~40 KB/s); allow a dedicated one-time index budget. */
const GWAS_SSF_TBI_TIMEOUT_MS = 90_000;
/** EBI GWAS Catalog REST v2 publication queries can take 20–30 s on 100+ studies; cached for 1 h once loaded. */
const GWAS_CATALOG_API_TIMEOUT_MS = 45_000;
const GWAS_CATALOG_PAGE_SIZE = 50;
const MAX_GWAS_CATALOG_PAGES = 100;
const MANIFEST_TTL_MS = 60 * 60 * 1000;
const REGION_TTL_MS = 60 * 60 * 1000;
const MAX_REMOTE_READERS = 24;
const MAX_REMOTE_REGIONS = 64;
const MAX_VARIANT_SCAN_STUDIES = 12;
const REMOTE_CHUNK_CACHE_BYTES = 4 * 1024 * 1024;
const MAX_API_PAGE_BYTES = 8 * 1024 * 1024;
const MAX_META_YAML_BYTES = 65_536;
const MAX_HEADER_PROBE_BYTES = 65_536;
const MAX_HEADER_UNCOMPRESSED_BYTES = 262_144;
const SAFE_GCST_ACCESSION = /^GCST\d{6,10}$/;
const NUMERIC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const SCI_POSITIVE_RE = /^([+]?(?:\d+(?:\.\d*)?|\.\d+))e([+-]?\d+)$/i;

const EBI_FTP_ORIGIN = "https://ftp.ebi.ac.uk";
const EBI_API_ORIGIN = "https://www.ebi.ac.uk";
const EBI_SUMSTATS_PREFIX = "/pub/databases/gwas/summary_statistics";

export interface GwasSsfStudyEntry {
  readonly accession: string;
  readonly label: string;
  readonly category: string | null;
  readonly samples: number | null;
  readonly caseControl?: boolean;
  readonly genomeAssembly?: string | null;
  readonly isHarmonised?: boolean | null;
  readonly dataFileMd5sum?: string | null;
}

export interface GwasSsfSidecarMetadata {
  readonly gwasId: string | null;
  readonly traitDescription: string | null;
  readonly ontologyMapping: string | null;
  readonly sampleSize: number | null;
  readonly caseControlStudy: boolean | null;
  readonly genomeAssembly: string | null;
  readonly isHarmonised: boolean | null;
  readonly dataFileMd5sum: string | null;
}

interface GwasSsfManifestCacheEntry {
  readonly rows: readonly GwasSsfStudyEntry[];
  readonly byAccession: Map<string, GwasSsfStudyEntry>;
  readonly contentDigest: string;
  readonly expires: number;
}

interface GwasSsfReaderEntry {
  readonly reader: InstanceType<typeof TabixIndexedFile>;
  readonly columns: readonly string[];
  readonly meta: GwasSsfSidecarMetadata | null;
  readonly dataUrl: string;
  readonly tbiUrl: string;
  readonly metaUrl: string;
  readonly headerEtag?: string;
}

interface CachedRegionEntry {
  readonly rows: readonly PublicAssociation[];
  readonly receipt: Readonly<{
    sourceId: string;
    contentDigest: string;
    identityKind: "content";
    retrievedAt: string;
    etag?: string;
  }>;
  readonly expires: number;
}

interface GwasSsfTabixStore {
  manifests: Map<string, GwasSsfManifestCacheEntry>;
  manifestPromises: Map<string, Promise<GwasSsfManifestCacheEntry>>;
  readers: Map<string, Promise<GwasSsfReaderEntry>>;
  resolvedReaders: Map<string, InstanceType<typeof TabixIndexedFile>>;
  regions: Map<string, CachedRegionEntry>;
  regionPromises: Map<string, Promise<CachedRegionEntry>>;
}

const STORE_KEY = Symbol.for("pheweb.gwas-ssf-tabix.v2");

function getStore(): GwasSsfTabixStore {
  const scope = globalThis as typeof globalThis & { [STORE_KEY]?: GwasSsfTabixStore };
  const existing = scope[STORE_KEY];
  if (
    existing &&
    "manifests" in existing &&
    "manifestPromises" in existing &&
    "resolvedReaders" in existing &&
    "regions" in existing &&
    "regionPromises" in existing
  ) {
    return existing;
  }
  return (scope[STORE_KEY] = {
    manifests: new Map(),
    manifestPromises: new Map(),
    readers: new Map(),
    resolvedReaders: new Map(),
    regions: new Map(),
    regionPromises: new Map(),
  });
}

export function clearGwasSsfTabixCache(): void {
  Reflect.deleteProperty(globalThis, STORE_KEY);
}

/**
 * Clear only cached region payloads (leaving loaded study manifests and `.tbi` readers warm)
 * so repeated live seeks hit remote HTTP byte-range reads rather than in-memory region cache.
 */
export function clearGwasSsfRegionCache(): void {
  const store = getStore();
  store.regions.clear();
  store.regionPromises.clear();
  for (const reader of store.resolvedReaders.values()) {
    reader.clearChunkCache();
  }
}

/** Validate an NHGRI-EBI GWAS Catalog study accession (`GCST` + 6–10 digits). */
export function isSafeGcstAccession(accession: string): boolean {
  return SAFE_GCST_ACCESSION.test(accession);
}

function accessionNumericValue(accession: string): number | null {
  const clean = accession.trim().toUpperCase();
  if (!isSafeGcstAccession(clean)) return null;
  const num = Number(clean.slice(4));
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export function isAccessionWithinRange(
  accession: string,
  range: readonly [string, string],
): boolean {
  const value = accessionNumericValue(accession);
  const min = accessionNumericValue(range[0]);
  const max = accessionNumericValue(range[1]);
  if (value === null || min === null || max === null) return false;
  return value >= min && value <= max;
}

/**
 * Compute the NHGRI-EBI FTP 1,000-study directory bucket for a GWAS Catalog accession.
 * Example: `GCST90557816` -> `GCST90557001-GCST90558000`; `GCST90001000` -> `GCST90000001-GCST90001000`.
 */
export function gwasCatalogRangeBucket(accession: string): string {
  const clean = accession.trim().toUpperCase();
  if (!isSafeGcstAccession(clean)) {
    throw new PublicSourceError("not_found", `Invalid GWAS Catalog accession: ${accession}`);
  }
  const digits = clean.slice(4);
  const width = digits.length;
  const num = Number(digits);
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new PublicSourceError("not_found", `Invalid GWAS Catalog accession number: ${accession}`);
  }
  const start = Math.floor((num - 1) / 1000) * 1000 + 1;
  const end = start + 999;
  const pad = (n: number) => String(n).padStart(width, "0");
  return `GCST${pad(start)}-GCST${pad(end)}`;
}

/** Build the harmonised GWAS-SSF v1.0 BGZF, Tabix index, and YAML sidecar URLs on `https://ftp.ebi.ac.uk`. */
export function buildGwasSsfHarmonisedUrls(
  baseUrl: string,
  accession: string,
): { readonly dataUrl: string; readonly tbiUrl: string; readonly metaUrl: string } {
  const clean = accession.trim().toUpperCase();
  const bucket = gwasCatalogRangeBucket(clean);
  const root = baseUrl.replace(/\/+$/, "");
  const prefix = `${root}${EBI_SUMSTATS_PREFIX}/${bucket}/${clean}/harmonised/${clean}.h.tsv.gz`;
  return {
    dataUrl: prefix,
    tbiUrl: `${prefix}.tbi`,
    metaUrl: `${prefix}-meta.yaml`,
  };
}

function assertAllowedGwasSsfDataset(dataset: Dataset): { baseUrl: string; pubmedId: string } {
  if (
    dataset.source !== "public" ||
    dataset.publicApi !== "remote_tabix" ||
    dataset.remoteTabixFormat !== "gwas_ssf"
  ) {
    throw new Error("A GWAS-SSF Tabix reader requires a registered gwas_ssf remote_tabix public dataset.");
  }
  const registered = getDataset(dataset.id);
  if (!registered || registered.source !== "public" || registered.url !== dataset.url) {
    throw new Error("GWAS-SSF Tabix source must match the static dataset allowlist.");
  }
  const parsed = new URL(registered.url);
  if (parsed.protocol !== "https:") {
    throw new Error("GWAS-SSF Tabix sources must use HTTPS.");
  }
  const pubmedId = dataset.gwasCatalogPubmedId?.trim() ?? "";
  if (!/^\d{5,12}$/.test(pubmedId)) {
    throw new Error(`GWAS-SSF dataset ${dataset.id} is missing a valid gwasCatalogPubmedId.`);
  }
  return { baseUrl: registered.url.replace(/\/+$/, ""), pubmedId };
}

function parseFiniteNum(raw: string | undefined): number | null {
  if (!raw) return null;
  const t = raw.trim();
  if (!t || t === "NA" || t === "NaN" || t === ".") return null;
  if (!NUMERIC_RE.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function parsePositiveInt(raw: string | undefined): number | null {
  const n = parseFiniteNum(raw);
  if (n === null || !(n > 0)) return null;
  return Math.round(n);
}

/** Extract the total discovery sample size from a GWAS Catalog `initial_sample_size` string (e.g. `"8,234 East Asian..."`). */
export function parseGwasCatalogSampleSize(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const matches = raw.match(/\b\d{1,3}(?:,\d{3})+(?:\b|$)|\b\d+\b/g);
  if (!matches || matches.length === 0) return null;
  let total = 0;
  for (const token of matches) {
    const num = Number(token.replace(/,/g, ""));
    if (Number.isSafeInteger(num) && num > 0) total += num;
  }
  return total > 0 ? total : null;
}

/**
 * Parse key fields from an EBI GWAS-SSF v1.0 `-meta.yaml` sidecar without needing a full YAML parser.
 * Handles both scalar lines (`sample_size: 8234`) and single-item block sequences (`trait_description:\n- ...`).
 */
export function parseGwasSsfMetaYaml(yamlText: string): GwasSsfSidecarMetadata {
  const lines = yamlText.split(/\r?\n/);
  const stripQuotes = (s: string) => s.trim().replace(/^['"]|['"]$/g, "").trim();

  let gwasId: string | null = null;
  let traitDescription: string | null = null;
  let ontologyMapping: string | null = null;
  let sampleSize: number | null = null;
  let caseControlStudy: boolean | null = null;
  let genomeAssembly: string | null = null;
  let isHarmonised: boolean | null = null;
  let dataFileMd5sum: string | null = null;

  let activeSection: "trait_description" | "ontology_mapping" | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (activeSection && trimmed.startsWith("- ")) {
      const item = stripQuotes(trimmed.slice(2));
      if (item && !/^[A-Za-z0-9_]+\s*:/.test(item)) {
        if (activeSection === "trait_description" && traitDescription === null) {
          traitDescription = item;
        } else if (activeSection === "ontology_mapping" && ontologyMapping === null) {
          ontologyMapping = item;
        }
        continue;
      }
    }

    const kvLine = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
    const kv = /^([A-Za-z0-9_]+)\s*:\s*(.*)$/.exec(kvLine);
    if (!kv) {
      activeSection = null;
      continue;
    }
    const key = kv[1];
    const val = stripQuotes(kv[2]);
    activeSection = null;

    if (key === "trait_description") {
      if (val) traitDescription = val;
      else activeSection = "trait_description";
    } else if (key === "ontology_mapping") {
      if (val) ontologyMapping = val;
      else activeSection = "ontology_mapping";
    } else if (key === "gwas_id" && val) {
      gwasId = val.toUpperCase();
    } else if (key === "genome_assembly" && val) {
      genomeAssembly = val;
    } else if (key === "data_file_md5sum" && val) {
      dataFileMd5sum = val;
    } else if (key === "is_harmonised" && (val === "true" || val === "false")) {
      isHarmonised = val === "true";
    } else if (key === "case_control_study" && (val === "true" || val === "false")) {
      caseControlStudy = val === "true";
    } else if (key === "sample_size") {
      const n = parsePositiveInt(val);
      if (n !== null) sampleSize = (sampleSize ?? 0) + n;
    }
  }

  return {
    gwasId,
    traitDescription,
    ontologyMapping,
    sampleSize,
    caseControlStudy,
    genomeAssembly,
    isHarmonised,
    dataFileMd5sum,
  };
}

/**
 * Parse a GWAS-SSF `p_value` string into `{ pval, mlogp }` without losing precision on
 * extreme scientific-notation strings (e.g. `"7e-218"`, `"1.2e-450"` that underflow IEEE 754).
 */
export function parseGwasSsfPvalAndMlogp(
  rawPval: string | undefined,
  beta: number,
  se: number,
): { readonly pval: number; readonly mlogp: number } | null {
  if (!rawPval) return null;
  const t = rawPval.trim();
  if (!t || t === "NA" || t === "NaN" || t === ".") return null;
  if (!NUMERIC_RE.test(t)) return null;

  const sci = SCI_POSITIVE_RE.exec(t);
  if (sci) {
    const mantissa = Number(sci[1]);
    const exponent = Number(sci[2]);
    if (Number.isFinite(mantissa) && mantissa > 0 && Number.isFinite(exponent)) {
      const mlogp = -(exponent + Math.log10(mantissa));
      if (Number.isFinite(mlogp) && mlogp >= 0) {
        const pval = mlogp >= 323 ? 0 : Math.pow(10, -mlogp);
        return { pval, mlogp };
      }
    }
  }

  const num = Number(t);
  if (!Number.isFinite(num) || num < 0 || num > 1) return null;
  if (num === 0) {
    const mlogp = mlogpFromZ(Math.abs(beta / se));
    if (!Number.isFinite(mlogp) || mlogp < 0) return null;
    return { pval: 0, mlogp };
  }
  const mlogp = -Math.log10(num);
  return Number.isFinite(mlogp) && mlogp >= 0 ? { pval: num, mlogp } : null;
}

/** Parse one page of NHGRI-EBI GWAS Catalog REST v2 `/studies?pubmed_id=...` JSON into typed study entries. */
export function parseGwasCatalogStudiesPage(payload: unknown): {
  readonly studies: readonly GwasSsfStudyEntry[];
  readonly totalPages: number;
} {
  if (!payload || typeof payload !== "object") throw new InvalidPublicData();
  const root = payload as Record<string, unknown>;
  const pageObj = root.page && typeof root.page === "object" ? (root.page as Record<string, unknown>) : null;
  const totalPagesRaw = typeof pageObj?.totalPages === "number" ? pageObj.totalPages : 1;
  if (totalPagesRaw > MAX_GWAS_CATALOG_PAGES) {
    console.warn(
      `[gwas-ssf-tabix] GWAS Catalog returned ${totalPagesRaw} pages; capping at ${MAX_GWAS_CATALOG_PAGES} pages (${MAX_GWAS_CATALOG_PAGES * GWAS_CATALOG_PAGE_SIZE} studies).`,
    );
  }
  const totalPages = Math.max(1, Math.min(MAX_GWAS_CATALOG_PAGES, Math.floor(totalPagesRaw)));

  const embedded =
    root._embedded && typeof root._embedded === "object"
      ? (root._embedded as Record<string, unknown>)
      : null;
  const rawStudies = Array.isArray(embedded?.studies) ? embedded.studies : [];
  const studies: GwasSsfStudyEntry[] = [];

  for (const item of rawStudies) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.full_summary_stats_available !== true) continue;
    const rawAcc = typeof rec.accession_id === "string" ? rec.accession_id.trim().toUpperCase() : "";
    if (!isSafeGcstAccession(rawAcc)) continue;
    const label =
      typeof rec.disease_trait === "string" && rec.disease_trait.trim().length > 0
        ? rec.disease_trait.trim()
        : rawAcc;
    const efoTraits = Array.isArray(rec.efo_traits) ? rec.efo_traits : [];
    const firstEfo =
      efoTraits[0] && typeof efoTraits[0] === "object"
        ? (efoTraits[0] as Record<string, unknown>)
        : null;
    const category =
      typeof firstEfo?.efo_trait === "string" && firstEfo.efo_trait.trim().length > 0
        ? firstEfo.efo_trait.trim()
        : null;
    const samples = parseGwasCatalogSampleSize(rec.initial_sample_size);
    studies.push({
      accession: rawAcc,
      label,
      category,
      samples,
    });
  }

  return { studies, totalPages };
}

function raceWithCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new PublicSourceError("unavailable", "GWAS-SSF Tabix request aborted."));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new PublicSourceError("unavailable", "GWAS-SSF Tabix request aborted."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

async function readBoundedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredLen = Number(res.headers.get("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new PublicSourceError("unavailable", `GWAS-SSF Tabix payload exceeded ${maxBytes} byte cap.`);
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new PublicSourceError("unavailable", `GWAS-SSF Tabix payload exceeded ${maxBytes} byte cap.`);
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PublicSourceError("unavailable", `GWAS-SSF Tabix payload exceeded ${maxBytes} byte cap.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function makeBoundedFetch(
  allowedOrigin: string,
  timeoutMs = GWAS_SSF_TIMEOUT_MS,
  callerSignal?: AbortSignal,
): typeof fetch {
  return async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const target = new URL(rawUrl);
    if (target.protocol !== "https:" || target.origin !== allowedOrigin) {
      throw new PublicSourceError("unavailable", "Blocked cross-origin GWAS-SSF Tabix request.");
    }
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const mergedSignal = callerSignal
      ? AbortSignal.any([callerSignal, timeoutSignal])
      : timeoutSignal;
    const headers = new Headers(init?.headers);
    if (!headers.has("User-Agent")) {
      headers.set("User-Agent", PHEMESH_USER_AGENT);
    }
    try {
      return await fetch(rawUrl, {
        ...init,
        headers,
        credentials: "omit",
        redirect: "error",
        signal: mergedSignal,
      });
    } catch (err) {
      throw new PublicSourceError(
        "unavailable",
        err instanceof Error ? err.message : "GWAS-SSF Tabix HTTP request failed.",
      );
    }
  };
}

/**
 * Dynamically fetch and cache the complete study catalog for a GWAS Catalog PubMed ID
 * from `https://www.ebi.ac.uk/gwas/rest/api/v2/studies?pubmed_id=...` (zero hardcoded accessions).
 */
async function loadPublicationManifest(
  pubmedId: string,
  signal?: AbortSignal,
): Promise<GwasSsfManifestCacheEntry> {
  const store = getStore();
  const cacheKey = `pmid:${pubmedId}`;
  const now = Date.now();
  const cached = store.manifests.get(cacheKey);
  if (cached && cached.expires > now) {
    recordSourceReceipt({
      sourceId: `gwas-catalog-manifest:${pubmedId}`,
      contentDigest: cached.contentDigest,
      identityKind: "content",
      retrievedAt: new Date().toISOString(),
    });
    return cached;
  }

  let pending = store.manifestPromises.get(cacheKey);
  if (!pending) {
    const apiFetch = makeBoundedFetch(EBI_API_ORIGIN, GWAS_CATALOG_API_TIMEOUT_MS);
    const fetchPage = async (page: number): Promise<unknown> => {
      const url = `${EBI_API_ORIGIN}/gwas/rest/api/v2/studies?pubmed_id=${encodeURIComponent(pubmedId)}&size=${GWAS_CATALOG_PAGE_SIZE}&page=${page}`;
      const res = await apiFetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) {
        throw new PublicSourceError(
          res.status === 404 ? "not_found" : "unavailable",
          `GWAS Catalog v2 manifest returned HTTP ${res.status}.`,
        );
      }
      const bytes = await readBoundedBytes(res, MAX_API_PAGE_BYTES);
      try {
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      } catch {
        throw new InvalidPublicData();
      }
    };

    pending = (async (): Promise<GwasSsfManifestCacheEntry> => {
      const firstPage = parseGwasCatalogStudiesPage(await fetchPage(0));
      const allRows: GwasSsfStudyEntry[] = [...firstPage.studies];
      if (firstPage.totalPages > 1) {
        const restPages = await Promise.all(
          Array.from({ length: firstPage.totalPages - 1 }, (_, i) =>
            fetchPage(i + 1).then(parseGwasCatalogStudiesPage),
          ),
        );
        for (const p of restPages) allRows.push(...p.studies);
      }
      allRows.sort((a, b) => a.accession.localeCompare(b.accession));
      const byAccession = new Map<string, GwasSsfStudyEntry>();
      for (const row of allRows) byAccession.set(row.accession, row);
      const contentDigest = scientificDigest({
        pubmedId,
        count: allRows.length,
        accessions: allRows.map((r) => [r.accession, r.label, r.samples]),
      });
      const entry: GwasSsfManifestCacheEntry = {
        rows: allRows,
        byAccession,
        contentDigest,
        expires: Date.now() + MANIFEST_TTL_MS,
      };
      store.manifests.set(cacheKey, entry);
      return entry;
    })().finally(() => {
      store.manifestPromises.delete(cacheKey);
    });
    store.manifestPromises.set(cacheKey, pending);
  }

  const entry = await raceWithCallerSignal(pending, signal);
  recordSourceReceipt({
    sourceId: `gwas-catalog-manifest:${pubmedId}`,
    contentDigest: entry.contentDigest,
    identityKind: "content",
    retrievedAt: new Date().toISOString(),
  });
  return entry;
}

/**
 * Parse the GWAS-SSF v1.0 header line (`chromosome\tbase_pair_location\teffect_allele\tother_allele\t...`)
 * from one or more leading BGZF blocks, failing closed on malformed or truncated streams.
 */
export function parseGwasSsfBgzfHeader(buf: Uint8Array): readonly string[] {
  if (buf.length < 18 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
    throw new InvalidPublicData();
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const parts: string[] = [];
  let offset = 0;
  let totalDecoded = 0;
  let sawNewline = false;

  while (offset + 18 <= buf.length) {
    if (buf[offset] !== 0x1f || buf[offset + 1] !== 0x8b) break;
    const flg = buf[offset + 3];
    const isBgzf =
      (flg & 0x04) !== 0 &&
      offset + 18 <= buf.length &&
      buf[offset + 12] === 66 &&
      buf[offset + 13] === 67;
    let slice: Uint8Array;
    let nextOffset: number;
    if (isBgzf) {
      const bsize = view.getUint16(offset + 16, true) + 1;
      if (bsize <= 18 || offset + bsize > buf.length) {
        if (parts.length === 0) throw new InvalidPublicData();
        break;
      }
      slice = buf.subarray(offset, offset + bsize);
      nextOffset = offset + bsize;
    } else {
      slice = buf.subarray(offset);
      nextOffset = buf.length;
    }
    let decoded: Buffer;
    try {
      decoded = zlib.gunzipSync(Buffer.from(slice), {
        maxOutputLength: Math.max(1, MAX_HEADER_UNCOMPRESSED_BYTES - totalDecoded),
      });
    } catch {
      throw new InvalidPublicData();
    }
    totalDecoded += decoded.byteLength;
    const chunkText = decoded.toString("utf8");
    parts.push(chunkText);
    offset = nextOffset;
    if (chunkText.includes("\n")) {
      sawNewline = true;
      break;
    }
    if (!isBgzf) break;
  }

  const text = parts.join("");
  if (!sawNewline && offset < buf.length) {
    throw new InvalidPublicData();
  }
  const lines = text.split(/\r?\n/);
  let headerLine = "";
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("##")) continue;
    headerLine = trimmed.replace(/^#/, "");
    break;
  }
  const cols = headerLine.split("\t").map((c) => c.trim());
  const required = [
    "chromosome",
    "base_pair_location",
    "effect_allele",
    "other_allele",
    "beta",
    "standard_error",
    "p_value",
  ];
  if (required.some((col) => !cols.includes(col))) {
    throw new InvalidPublicData();
  }
  return cols;
}

function buildGwasSsfColIndex(columns: readonly string[]): Record<string, number> {
  const names = [
    "chromosome",
    "base_pair_location",
    "effect_allele",
    "other_allele",
    "beta",
    "standard_error",
    "effect_allele_frequency",
    "p_value",
    "rsid",
  ];
  return Object.fromEntries(names.map((n) => [n, columns.indexOf(n)]));
}

/**
 * Parse one GWAS-SSF v1.0 data row into PheMesh's canonical `PublicAssociation` contract.
 * Maps `ref = other_allele`, `alt = effect_allele` so `beta` and `af` strictly describe
 * the effect per copy of `alt` (matching PheWeb / VCF / PheMesh harmonization semantics).
 */
export function parseGwasSsfAssociationLine(
  line: string,
  colIdx: Readonly<Record<string, number>>,
  entry: GwasSsfStudyEntry,
): PublicAssociation | null {
  const parts = line.split("\t");
  const rawChrom = parts[colIdx.chromosome]?.trim().replace(/^chr/i, "");
  const chrom = rawChrom === "23" ? "X" : rawChrom;
  const pos = parsePositiveInt(parts[colIdx.base_pair_location]);
  const alt = parts[colIdx.effect_allele]?.trim().toUpperCase();
  const ref = parts[colIdx.other_allele]?.trim().toUpperCase();
  if (!chrom || pos === null || !ref || !alt) return null;

  const beta = parseFiniteNum(parts[colIdx.beta]);
  const se = parseFiniteNum(parts[colIdx.standard_error]);
  if (beta === null || se === null || !(se > 0)) return null;

  const pInfo = parseGwasSsfPvalAndMlogp(parts[colIdx.p_value], beta, se);
  if (!pInfo) return null;

  let af = colIdx.effect_allele_frequency >= 0 ? parseFiniteNum(parts[colIdx.effect_allele_frequency]) : null;
  if (af !== null && (af < 0 || af > 1)) af = null;
  const maf = af !== null ? Math.min(af, 1 - af) : null;

  const rawRsid = colIdx.rsid >= 0 ? parts[colIdx.rsid]?.trim() : "";
  const rsid = rawRsid && rawRsid !== "NA" && rawRsid !== "." ? rawRsid : undefined;

  return association(
    {
      phenocode: entry.accession,
      phenostring: entry.label,
      ...(entry.category ? { category: entry.category } : {}),
      chrom,
      pos,
      ref,
      alt,
      ...(rsid ? { rsids: rsid } : {}),
      beta,
      sebeta: se,
      pval: pInfo.pval,
      mlogp: pInfo.mlogp,
      af,
      maf,
      num_cases: null,
      num_controls: null,
      num_samples: entry.samples,
    },
    true,
  );
}

async function openGwasSsfReader(
  baseUrl: string,
  accession: string,
  expectedBuild?: string | null,
  signal?: AbortSignal,
): Promise<GwasSsfReaderEntry> {
  const clean = accession.trim().toUpperCase();
  if (!isSafeGcstAccession(clean)) {
    throw new PublicSourceError("not_found", "Unsupported GWAS-SSF accession.");
  }
  const store = getStore();
  const { dataUrl, tbiUrl, metaUrl } = buildGwasSsfHarmonisedUrls(baseUrl, clean);
  const existing = store.readers.get(dataUrl);
  if (existing) {
    store.readers.delete(dataUrl);
    store.readers.set(dataUrl, existing);
    return raceWithCallerSignal(existing, signal);
  }

  const allowedOrigin = new URL(baseUrl).origin;
  const loadPromise = (async (): Promise<GwasSsfReaderEntry> => {
    const boundedFetch = makeBoundedFetch(allowedOrigin);
    const readerFetch = makeBoundedFetch(allowedOrigin);
    const tbiFetch = makeBoundedFetch(allowedOrigin, GWAS_SSF_TBI_TIMEOUT_MS);
    const reader = new TabixIndexedFile({
      filehandle: new RemoteFile(dataUrl, { fetch: readerFetch }),
      tbiFilehandle: new RemoteFile(tbiUrl, { fetch: tbiFetch }),
      chunkCacheSize: REMOTE_CHUNK_CACHE_BYTES,
    });
    // Overlap the 64 KB BGZF header probe, 1 KB sidecar `-meta.yaml`, and `.tbi` index fetch in one round-trip.
    const [headerRes, metaRes] = await Promise.all([
      boundedFetch(dataUrl, {
        headers: { Range: `bytes=0-${MAX_HEADER_PROBE_BYTES - 1}` },
      }),
      boundedFetch(metaUrl).catch(() => null),
      reader.getMetadata().catch(() => null),
    ]);
    if (headerRes.status !== 206 && headerRes.status !== 200) {
      throw new PublicSourceError(
        headerRes.status === 404 ? "not_found" : "unavailable",
        `GWAS-SSF Tabix header probe returned HTTP ${headerRes.status}.`,
      );
    }
    const headerBuf = await readBoundedBytes(headerRes, MAX_HEADER_PROBE_BYTES);
    const columns = parseGwasSsfBgzfHeader(headerBuf);
    let meta: GwasSsfSidecarMetadata | null = null;
    if (metaRes && metaRes.ok) {
      const metaBuf = await readBoundedBytes(metaRes, MAX_META_YAML_BYTES);
      meta = parseGwasSsfMetaYaml(new TextDecoder().decode(metaBuf));
      if (meta.isHarmonised === false) {
        throw new InvalidPublicData();
      }
      if (
        expectedBuild &&
        meta.genomeAssembly &&
        meta.genomeAssembly.toUpperCase() !== expectedBuild.toUpperCase()
      ) {
        throw new InvalidPublicData();
      }
    }
    const headerEtag = headerRes.headers.get("etag") ?? undefined;
    store.resolvedReaders.set(dataUrl, reader);
    return { reader, columns, meta, dataUrl, tbiUrl, metaUrl, headerEtag };
  })();

  if (store.readers.size >= MAX_REMOTE_READERS) {
    const oldestKey = store.readers.keys().next().value;
    if (oldestKey) {
      store.readers.delete(oldestKey);
      store.resolvedReaders.delete(oldestKey);
    }
  }
  store.readers.set(dataUrl, loadPromise);
  loadPromise.catch(() => {
    if (store.readers.get(dataUrl) === loadPromise) {
      store.readers.delete(dataUrl);
    }
  });
  return raceWithCallerSignal(loadPromise, signal);
}

/**
 * Query any allowlisted EBI GWAS Catalog harmonised GWAS-SSF v1.0 Tabix archive directly by
 * accession, reading live trait metadata (`trait_description`, `sample_size`, `data_file_md5sum`)
 * from its sidecar `-meta.yaml` without any hardcoded catalog.
 */
export async function fetchEbiGwasSsfRegion(
  accession: string,
  rawRegion: PublicRegion,
  options?: {
    readonly datasetId?: string;
    readonly baseUrl?: string;
    readonly expectedBuild?: string | null;
    readonly fallbackEntry?: Partial<GwasSsfStudyEntry>;
    readonly signal?: AbortSignal;
  },
): Promise<{ readonly rows: PublicAssociation[]; readonly meta: GwasSsfSidecarMetadata | null }> {
  const clean = accession.trim().toUpperCase();
  if (!isSafeGcstAccession(clean)) {
    throw new PublicSourceError("not_found", `Invalid GWAS Catalog accession: ${accession}`);
  }
  const baseUrl = (options?.baseUrl ?? EBI_FTP_ORIGIN).replace(/\/+$/, "");
  if (new URL(baseUrl).origin !== EBI_FTP_ORIGIN) {
    throw new PublicSourceError("unavailable", "GWAS-SSF direct seeks are restricted to https://ftp.ebi.ac.uk.");
  }
  const checked = checkedPublicRegion(rawRegion);
  const datasetKey = options?.datasetId ?? "ebi-gwas-ssf";
  const store = getStore();
  const cacheKey = `${datasetKey}:${clean}:${checked.chrom}:${checked.start}-${checked.end}`;
  const now = Date.now();
  const cached = store.regions.get(cacheKey);
  if (cached && cached.expires > now) {
    store.regions.delete(cacheKey);
    store.regions.set(cacheKey, cached);
    recordSourceReceipt(cached.receipt);
    const readerPromise = store.readers.get(buildGwasSsfHarmonisedUrls(baseUrl, clean).dataUrl);
    const cachedMeta = readerPromise ? (await readerPromise.catch(() => null))?.meta ?? null : null;
    return { rows: cached.rows.slice(), meta: cachedMeta };
  }
  if (cached) {
    store.regions.delete(cacheKey);
  }

  let pending = store.regionPromises.get(cacheKey);
  let resolvedMeta: GwasSsfSidecarMetadata | null = null;
  if (!pending) {
    pending = (async (): Promise<CachedRegionEntry> => {
      const { reader, columns, meta, dataUrl, headerEtag } = await openGwasSsfReader(
        baseUrl,
        clean,
        options?.expectedBuild,
      );
      resolvedMeta = meta;
      const effectiveEntry: GwasSsfStudyEntry = {
        accession: clean,
        label: meta?.traitDescription ?? options?.fallbackEntry?.label ?? clean,
        category: options?.fallbackEntry?.category ?? meta?.ontologyMapping ?? null,
        samples: meta?.sampleSize ?? options?.fallbackEntry?.samples ?? null,
      };
      const colIdx = buildGwasSsfColIndex(columns);
      const rows: PublicAssociation[] = [];
      await reader.getLines(checked.chrom, Math.max(0, checked.start - 1), checked.end, (line) => {
        const parsed = parseGwasSsfAssociationLine(line, colIdx, effectiveEntry);
        if (parsed && !outsideWindow(parsed, checked)) {
          rows.push(parsed);
        }
      });

      const receipt = Object.freeze({
        sourceId: `gwas-ssf-tabix:${datasetKey}:${clean}:${checked.chrom}:${checked.start}-${checked.end}`,
        contentDigest: scientificDigest({
          dataUrl,
          etag: headerEtag ?? null,
          md5: meta?.dataFileMd5sum ?? null,
          window: checked,
          rows: rows.map((r) => [r.pos, r.ref, r.alt, r.beta, r.se, r.mlogp]),
        }),
        identityKind: "content" as const,
        retrievedAt: new Date().toISOString(),
        ...(headerEtag ? { etag: headerEtag } : {}),
      });
      const cachedEntry: CachedRegionEntry = {
        rows,
        receipt,
        expires: Date.now() + REGION_TTL_MS,
      };
      if (store.regions.size >= MAX_REMOTE_REGIONS) {
        const oldestKey = store.regions.keys().next().value;
        if (oldestKey !== undefined) store.regions.delete(oldestKey);
      }
      store.regions.set(cacheKey, cachedEntry);
      return cachedEntry;
    })().finally(() => {
      store.regionPromises.delete(cacheKey);
    });
    store.regionPromises.set(cacheKey, pending);
  }

  const settled = await raceWithCallerSignal(pending, options?.signal);
  recordSourceReceipt(settled.receipt);
  if (!resolvedMeta) {
    const readerPromise = store.readers.get(buildGwasSsfHarmonisedUrls(baseUrl, clean).dataUrl);
    resolvedMeta = readerPromise ? (await readerPromise.catch(() => null))?.meta ?? null : null;
  }
  return { rows: settled.rows.slice(), meta: resolvedMeta };
}

export async function phenotypes(
  dataset: Dataset,
  signal?: AbortSignal,
): Promise<PublicAssociation[]> {
  const { pubmedId } = assertAllowedGwasSsfDataset(dataset);
  const manifest = await loadPublicationManifest(pubmedId, signal);
  return manifest.rows.map((entry) =>
    association(
      {
        phenocode: entry.accession,
        phenostring: entry.label,
        ...(entry.category ? { category: entry.category } : {}),
        num_cases: null,
        num_controls: null,
        num_samples: entry.samples,
      },
      true,
    ),
  );
}

export async function region(
  dataset: Dataset,
  phenocode: string,
  rawRegion: PublicRegion,
  signal?: AbortSignal,
): Promise<PublicAssociation[]> {
  const { baseUrl, pubmedId } = assertAllowedGwasSsfDataset(dataset);
  const trimmed = phenocode.trim();
  const upper = trimmed.toUpperCase();

  let targetAccession: string | null = null;
  let fallbackEntry: Partial<GwasSsfStudyEntry> | undefined;

  if (isSafeGcstAccession(upper)) {
    if (dataset.gwasCatalogAccessionRange) {
      if (!isAccessionWithinRange(upper, dataset.gwasCatalogAccessionRange)) {
        throw new PublicSourceError(
          "not_found",
          `Accession ${upper} is outside ${dataset.shortName}'s registered publication range.`,
        );
      }
      targetAccession = upper;
      const cachedManifest = getStore().manifests.get(`pmid:${pubmedId}`);
      fallbackEntry = cachedManifest?.byAccession.get(upper);
    } else {
      const manifest = await loadPublicationManifest(pubmedId, signal);
      const entry = manifest.byAccession.get(upper);
      if (!entry) {
        throw new PublicSourceError(
          "not_found",
          `Accession ${upper} is not registered under PMID ${pubmedId} (${dataset.shortName}).`,
        );
      }
      targetAccession = entry.accession;
      fallbackEntry = entry;
    }
  } else {
    const manifest = await loadPublicationManifest(pubmedId, signal);
    const lower = trimmed.toLowerCase();
    const match = manifest.rows.find((e) => e.label.toLowerCase() === lower);
    if (!match) {
      throw new PublicSourceError(
        "not_found",
        `Phenotype ${phenocode} is not registered in ${dataset.shortName} (${dataset.id}).`,
      );
    }
    targetAccession = match.accession;
    fallbackEntry = match;
  }

  const { rows } = await fetchEbiGwasSsfRegion(targetAccession, rawRegion, {
    datasetId: dataset.id,
    baseUrl,
    expectedBuild: dataset.genomeBuild,
    fallbackEntry,
    signal,
  });
  return rows;
}

export async function variant(
  dataset: Dataset,
  id: string,
  signal?: AbortSignal,
  accessions?: readonly string[],
): Promise<{ identity: PublicAssociation; rows: PublicAssociation[] }> {
  const { baseUrl, pubmedId } = assertAllowedGwasSsfDataset(dataset);
  const parsedId = parseDecodedVariantId(id);
  if (!parsedId) {
    throw new PublicSourceError(
      "not_found",
      "GWAS-SSF Tabix variant lookups require chr-pos-ref-alt coordinates.",
    );
  }

  let targetEntries: readonly GwasSsfStudyEntry[];
  if (accessions && accessions.length > 0) {
    const cleanList = accessions
      .map((a) => a.trim().toUpperCase())
      .filter((a) => isSafeGcstAccession(a));
    targetEntries = cleanList.map((acc) => ({ accession: acc, label: acc, category: null, samples: null }));
  } else {
    const manifest = await loadPublicationManifest(pubmedId, signal);
    // Prioritize characterized (non-X-*) studies dynamically from the live manifest.
    const named = manifest.rows.filter((r) => !/^X-\d+/i.test(r.label));
    targetEntries = (named.length > 0 ? named : manifest.rows).slice(0, MAX_VARIANT_SCAN_STUDIES);
  }

  const chrom = parsedId.chrom;
  const pos = parsedId.pos;
  const wantRef = parsedId.ref.toUpperCase();
  const wantAlt = parsedId.alt.toUpperCase();

  let upstreamErrors = 0;
  const matches: (PublicAssociation | null)[] = await Promise.all(
    targetEntries.map(async (entry): Promise<PublicAssociation | null> => {
      try {
        const { reader, columns, meta } = await openGwasSsfReader(
          baseUrl,
          entry.accession,
          dataset.genomeBuild,
          signal,
        );
        const effectiveEntry: GwasSsfStudyEntry = {
          accession: entry.accession,
          label: meta?.traitDescription ?? entry.label,
          category: entry.category ?? meta?.ontologyMapping ?? null,
          samples: meta?.sampleSize ?? entry.samples,
        };
        const colIdx = buildGwasSsfColIndex(columns);
        let found: PublicAssociation | null = null;
        await raceWithCallerSignal(
          reader.getLines(chrom, Math.max(0, pos - 1), pos, (line) => {
            if (found) return;
            const row = parseGwasSsfAssociationLine(line, colIdx, effectiveEntry);
            if (!row || row.pos !== pos) return;
            const r = row.ref?.toUpperCase();
            const a = row.alt?.toUpperCase();
            if ((r === wantRef && a === wantAlt) || (r === wantAlt && a === wantRef)) {
              found = row;
            }
          }),
          signal,
        );
        return found;
      } catch {
        upstreamErrors += 1;
        return null;
      }
    }),
  );

  const rows = matches.filter((m): m is PublicAssociation => m !== null);
  if (rows.length === 0) {
    if (targetEntries.length > 0 && upstreamErrors === targetEntries.length) {
      throw new PublicSourceError(
        "unavailable",
        `All ${dataset.shortName} GWAS-SSF Cloud Tabix stems failed upstream.`,
      );
    }
    throw new PublicSourceError(
      "not_found",
      `Variant ${canonicalVariantId(parsedId)} not found in ${dataset.shortName}.`,
    );
  }
  const first = rows[0];
  const identity = association(
    {
      chrom: first.chrom,
      pos: first.pos,
      ref: first.ref,
      alt: first.alt,
      ...(first.rsids ? { rsids: first.rsids } : {}),
      af: first.af,
      maf: first.maf,
    },
    false,
  );
  recordSourceReceipt({
    sourceId: `gwas-ssf-tabix:${dataset.id}:variant:${chrom}-${pos}-${wantRef}-${wantAlt}`,
    contentDigest: scientificDigest({
      datasetId: dataset.id,
      id,
      rows: rows.map((r) => [r.phenocode, r.beta, r.se, r.mlogp]),
    }),
    identityKind: "content",
    retrievedAt: new Date().toISOString(),
  });
  return { identity, rows };
}

export async function topHits(): Promise<PublicAssociation[]> {
  throw new PublicSourceError(
    "not_found",
    "GWAS-SSF Cloud Tabix datasets do not expose a precomputed top-hits endpoint.",
  );
}
