import "server-only";

import zlib from "node:zlib";
import { TabixIndexedFile } from "@gmod/tabix";
import { RemoteFile } from "generic-filehandle2";
import { getDataset, type Dataset } from "@/lib/datasets";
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

const REMOTE_TABIX_TIMEOUT_MS = 15_000;
const MANIFEST_PATH = "/sumstats_release/phenotype_manifest.tsv.bgz";
const SUMSTATS_PREFIX = "/sumstats_flat_files/";
const MANIFEST_TTL_MS = 60 * 60 * 1000;
const REGION_TTL_MS = 60 * 60 * 1000;
/** Must exceed CORE_PAN_UKBB_STEMS.length (17) so variant() scans never thrash the reader cache. */
const MAX_REMOTE_READERS = 24;
const MAX_REMOTE_REGIONS = 64;
const REMOTE_CHUNK_CACHE_BYTES = 4 * 1024 * 1024;
const MAX_MANIFEST_COMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_MANIFEST_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_HEADER_PROBE_BYTES = 65_536;
const MAX_HEADER_UNCOMPRESSED_BYTES = 262_144;
const SAFE_BGZ_FILENAME = /^[A-Za-z0-9._-]+\.tsv\.bgz$/;
const NUMERIC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export type PanUkbbPop = "AFR" | "AMR" | "CSA" | "EAS" | "EUR" | "MID";

export interface PanUkbbManifestRow {
  readonly stem: string;
  readonly filename: string;
  readonly traitType: string;
  readonly phenocode: string;
  readonly description: string;
  readonly category: string | null;
  readonly sex: string;
  readonly pops: readonly PanUkbbPop[];
  readonly nCases: Readonly<Partial<Record<PanUkbbPop, number>>>;
  readonly nControls: Readonly<Partial<Record<PanUkbbPop, number>>>;
}

interface RemoteReaderEntry {
  readonly reader: InstanceType<typeof TabixIndexedFile>;
  readonly columns: readonly string[];
  readonly dataUrl: string;
  readonly tbiUrl: string;
  readonly headerEtag?: string;
}

interface ManifestCacheEntry {
  readonly rows: readonly PanUkbbManifestRow[];
  readonly byStem: Map<string, PanUkbbManifestRow>;
  readonly phenotypesByPop: Partial<Record<PanUkbbPop, readonly PublicAssociation[]>>;
  readonly contentDigest: string;
  readonly etag?: string;
  readonly expires: number;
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

interface RemoteTabixStore {
  manifests: Map<string, ManifestCacheEntry>;
  manifestPromises: Map<string, Promise<ManifestCacheEntry>>;
  readers: Map<string, Promise<RemoteReaderEntry>>;
  regions: Map<string, CachedRegionEntry>;
  regionPromises: Map<string, Promise<CachedRegionEntry>>;
}

const STORE_KEY = Symbol.for("pheweb.remote-tabix.v2");

function getStore(): RemoteTabixStore {
  const scope = globalThis as typeof globalThis & { [STORE_KEY]?: RemoteTabixStore };
  const existing = scope[STORE_KEY];
  if (existing && "regions" in existing && "regionPromises" in existing) {
    return existing;
  }
  return (scope[STORE_KEY] = {
    manifests: new Map(),
    manifestPromises: new Map(),
    readers: new Map(),
    regions: new Map(),
    regionPromises: new Map(),
  });
}

export function clearRemoteTabixCache(): void {
  Reflect.deleteProperty(globalThis, STORE_KEY);
}

/** Curated core clinical & biomarker traits queried when `variant()` is called without an explicit trait filter. */
export const CORE_PAN_UKBB_STEMS: readonly string[] = [
  "phecode-250.2-both_sexes",
  "phecode-401.1-both_sexes",
  "phecode-411.4-both_sexes",
  "phecode-495-both_sexes",
  "phecode-272.1-both_sexes",
  "phecode-274.1-both_sexes",
  "phecode-365-both_sexes",
  "phecode-574.1-both_sexes",
  "phecode-714.1-both_sexes",
  "phecode-185-males",
  "phecode-174.1-females",
  "biomarkers-30780-both_sexes-irnt",
  "biomarkers-30760-both_sexes-irnt",
  "biomarkers-30870-both_sexes-irnt",
  "biomarkers-30640-both_sexes-irnt",
  "biomarkers-30740-both_sexes-irnt",
  "continuous-21001-both_sexes-irnt",
];

function isSafeBgzFilename(filename: string): boolean {
  return SAFE_BGZ_FILENAME.test(filename) && !filename.includes("..");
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

function raceWithCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new PublicSourceError("unavailable", "Remote Tabix request aborted."));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new PublicSourceError("unavailable", "Remote Tabix request aborted."));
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
    throw new PublicSourceError("unavailable", `Remote Tabix payload exceeded ${maxBytes} byte cap.`);
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new PublicSourceError("unavailable", `Remote Tabix payload exceeded ${maxBytes} byte cap.`);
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
        throw new PublicSourceError("unavailable", `Remote Tabix payload exceeded ${maxBytes} byte cap.`);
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

function assertAllowedRemoteTabixDataset(dataset: Dataset): { baseUrl: string; pop: PanUkbbPop } {
  if (dataset.source !== "public" || dataset.publicApi !== "remote_tabix") {
    throw new Error("A remote Tabix reader requires a registered remote_tabix public dataset.");
  }
  const registered = getDataset(dataset.id);
  if (!registered || registered.source !== "public" || registered.url !== dataset.url) {
    throw new Error("Remote Tabix source must match the static dataset allowlist.");
  }
  const parsed = new URL(registered.url);
  if (parsed.protocol !== "https:") {
    throw new Error("Remote Tabix sources must use HTTPS.");
  }
  const pop = dataset.remoteTabixPop as PanUkbbPop | undefined;
  if (!pop || !["AFR", "AMR", "CSA", "EAS", "EUR", "MID"].includes(pop)) {
    throw new Error(`Remote Tabix dataset ${dataset.id} is missing a valid remoteTabixPop.`);
  }
  return { baseUrl: registered.url.replace(/\/+$/, ""), pop };
}

function makeBoundedFetch(allowedOrigin: string, callerSignal?: AbortSignal): typeof fetch {
  return async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const target = new URL(rawUrl);
    if (target.protocol !== "https:" || target.origin !== allowedOrigin) {
      throw new PublicSourceError("unavailable", "Blocked cross-origin remote Tabix request.");
    }
    const timeoutSignal = AbortSignal.timeout(REMOTE_TABIX_TIMEOUT_MS);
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
        err instanceof Error ? err.message : "Remote Tabix HTTP request failed.",
      );
    }
  };
}

/**
 * Parse the header line (`chr\tpos\tref\talt\t...`) from one or more leading BGZF blocks
 * so files lacking `#` header prefixes—or whose header spans multiple BGZF blocks—expose
 * complete column names while failing closed on malformed or truncated streams.
 */
export function parseBgzfFirstLine(buf: Uint8Array): readonly string[] {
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
    if (!trimmed) continue;
    // Skip ## metadata lines while allowing standard #chr header lines.
    if (trimmed.startsWith("##")) continue;
    headerLine = trimmed.replace(/^#/, "");
    break;
  }
  const cols = headerLine.split("\t").map((c) => c.trim());
  if (cols.length < 4 || cols[0] !== "chr" || cols[1] !== "pos") {
    throw new InvalidPublicData();
  }
  return cols;
}

export function parsePanUkbbManifestText(tsvText: string): readonly PanUkbbManifestRow[] {
  const lines = tsvText.split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0].split("\t").map((h) => h.trim());
  const col = (name: string) => header.indexOf(name);

  const iType = col("trait_type");
  const iCode = col("phenocode");
  const iSex = col("pheno_sex");
  const iDesc = col("description");
  const iCat = col("category");
  const iPops = col("pops");
  const iFile = col("filename");
  if (iType < 0 || iCode < 0 || iPops < 0 || iFile < 0) {
    throw new InvalidPublicData();
  }

  const allPops: readonly PanUkbbPop[] = ["AFR", "AMR", "CSA", "EAS", "EUR", "MID"];
  const caseCols = Object.fromEntries(allPops.map((p) => [p, col(`n_cases_${p}`)])) as Record<PanUkbbPop, number>;
  const ctrlCols = Object.fromEntries(allPops.map((p) => [p, col(`n_controls_${p}`)])) as Record<PanUkbbPop, number>;

  const rows: PanUkbbManifestRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const parts = line.split("\t");
    const filename = parts[iFile]?.trim() ?? "";
    if (!isSafeBgzFilename(filename)) continue;
    const stem = filename.slice(0, -".tsv.bgz".length);
    const rawPops = (parts[iPops] ?? "")
      .split(",")
      .map((p) => p.trim().toUpperCase())
      .filter((p): p is PanUkbbPop => (allPops as readonly string[]).includes(p));
    if (rawPops.length === 0) continue;

    const nCases: Partial<Record<PanUkbbPop, number>> = {};
    const nControls: Partial<Record<PanUkbbPop, number>> = {};
    for (const p of rawPops) {
      const nc = caseCols[p] >= 0 ? parsePositiveInt(parts[caseCols[p]]) : null;
      const nctrl = ctrlCols[p] >= 0 ? parsePositiveInt(parts[ctrlCols[p]]) : null;
      if (nc !== null) nCases[p] = nc;
      if (nctrl !== null) nControls[p] = nctrl;
    }

    rows.push({
      stem,
      filename,
      traitType: parts[iType]?.trim() ?? "",
      phenocode: parts[iCode]?.trim() ?? stem,
      description: (iDesc >= 0 ? parts[iDesc]?.trim() : "") || stem,
      category: iCat >= 0 && parts[iCat]?.trim() ? parts[iCat].trim() : null,
      sex: iSex >= 0 ? parts[iSex]?.trim() || "both_sexes" : "both_sexes",
      pops: rawPops,
      nCases,
      nControls,
    });
  }
  return rows;
}

async function loadManifest(baseUrl: string, signal?: AbortSignal): Promise<ManifestCacheEntry> {
  const store = getStore();
  const manifestUrl = `${baseUrl}${MANIFEST_PATH}`;
  const now = Date.now();
  const cached = store.manifests.get(manifestUrl);
  if (cached && cached.expires > now) {
    recordSourceReceipt({
      sourceId: `remote-tabix:${manifestUrl}`,
      contentDigest: cached.contentDigest,
      identityKind: "content",
      retrievedAt: new Date().toISOString(),
      ...(cached.etag ? { etag: cached.etag } : {}),
    });
    return cached;
  }

  let pending = store.manifestPromises.get(manifestUrl);
  if (!pending) {
    const allowedOrigin = new URL(baseUrl).origin;
    // Never bind Caller 1's AbortSignal into the shared in-flight promise.
    const boundedFetch = makeBoundedFetch(allowedOrigin);
    pending = (async (): Promise<ManifestCacheEntry> => {
      const res = await boundedFetch(manifestUrl);
      if (!res.ok) {
        throw new PublicSourceError("unavailable", `Pan-UKBB manifest returned HTTP ${res.status}.`);
      }
      const gz = await readBoundedBytes(res, MAX_MANIFEST_COMPRESSED_BYTES);
      let tsv: string;
      try {
        tsv = zlib
          .gunzipSync(Buffer.from(gz), { maxOutputLength: MAX_MANIFEST_UNCOMPRESSED_BYTES })
          .toString("utf8");
      } catch {
        throw new InvalidPublicData();
      }
      const rows = parsePanUkbbManifestText(tsv);
      const byStem = new Map<string, PanUkbbManifestRow>();
      for (const row of rows) byStem.set(row.stem, row);
      const etag = res.headers.get("etag") ?? undefined;
      const contentDigest = scientificDigest({ url: manifestUrl, etag: etag ?? null, bytes: gz.byteLength, rows: rows.length });
      const entry: ManifestCacheEntry = {
        rows,
        byStem,
        phenotypesByPop: {},
        contentDigest,
        etag,
        expires: Date.now() + MANIFEST_TTL_MS,
      };
      store.manifests.set(manifestUrl, entry);
      return entry;
    })().finally(() => {
      store.manifestPromises.delete(manifestUrl);
    });
    store.manifestPromises.set(manifestUrl, pending);
  }

  const entry = await raceWithCallerSignal(pending, signal);
  recordSourceReceipt({
    sourceId: `remote-tabix:${manifestUrl}`,
    contentDigest: entry.contentDigest,
    identityKind: "content",
    retrievedAt: new Date().toISOString(),
    ...(entry.etag ? { etag: entry.etag } : {}),
  });
  return entry;
}

function resolveManifestEntry(
  manifest: { rows: readonly PanUkbbManifestRow[]; byStem: Map<string, PanUkbbManifestRow> },
  requestedCode: string,
  pop: PanUkbbPop,
): PanUkbbManifestRow | null {
  const trimmed = requestedCode.trim().replace(/\.tsv\.bgz$/i, "");
  const exact = manifest.byStem.get(trimmed);
  if (exact && exact.pops.includes(pop)) return exact;
  // Fallback: match by short phenocode (prefer both_sexes, then biomarkers/phecode/continuous).
  const matches = manifest.rows.filter((r) => r.phenocode === trimmed && r.pops.includes(pop));
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    const sexScore = (s: string) => (s === "both_sexes" ? 0 : 1);
    const typeScore = (t: string) => (t === "phecode" ? 0 : t === "biomarkers" ? 1 : t === "continuous" ? 2 : 3);
    return sexScore(a.sex) - sexScore(b.sex) || typeScore(a.traitType) - typeScore(b.traitType);
  });
  return matches[0];
}

async function openRemoteReader(
  baseUrl: string,
  filename: string,
  signal?: AbortSignal,
): Promise<RemoteReaderEntry> {
  if (!isSafeBgzFilename(filename)) {
    throw new PublicSourceError("not_found", "Unsupported remote Tabix filename.");
  }
  const store = getStore();
  const dataUrl = `${baseUrl}${SUMSTATS_PREFIX}${filename}`;
  const tbiUrl = `${dataUrl}.tbi`;
  const existing = store.readers.get(dataUrl);
  if (existing) {
    // Refresh LRU order.
    store.readers.delete(dataUrl);
    store.readers.set(dataUrl, existing);
    return raceWithCallerSignal(existing, signal);
  }

  const allowedOrigin = new URL(baseUrl).origin;
  // Never bind Caller 1's AbortSignal into the shared reader cache promise.
  const loadPromise = (async (): Promise<RemoteReaderEntry> => {
    const boundedFetch = makeBoundedFetch(allowedOrigin);
    const readerFetch = makeBoundedFetch(allowedOrigin);
    const reader = new TabixIndexedFile({
      filehandle: new RemoteFile(dataUrl, { fetch: readerFetch }),
      tbiFilehandle: new RemoteFile(tbiUrl, { fetch: readerFetch }),
      chunkCacheSize: REMOTE_CHUNK_CACHE_BYTES,
    });
    // Overlap the 64 KB BGZF header probe with the `.tbi` index fetch so cold-start
    // reader initialization pays one GCS/S3 round-trip instead of two serial hops.
    const [headerRes] = await Promise.all([
      boundedFetch(dataUrl, {
        headers: { Range: `bytes=0-${MAX_HEADER_PROBE_BYTES - 1}` },
      }),
      reader.getMetadata().catch(() => null),
    ]);
    if (headerRes.status !== 206 && headerRes.status !== 200) {
      throw new PublicSourceError(
        headerRes.status === 404 ? "not_found" : "unavailable",
        `Remote Tabix header probe returned HTTP ${headerRes.status}.`,
      );
    }
    const headerBuf = await readBoundedBytes(headerRes, MAX_HEADER_PROBE_BYTES);
    const columns = parseBgzfFirstLine(headerBuf);
    const headerEtag = headerRes.headers.get("etag") ?? undefined;
    return { reader, columns, dataUrl, tbiUrl, headerEtag };
  })();

  if (store.readers.size >= MAX_REMOTE_READERS) {
    const oldestKey = store.readers.keys().next().value;
    if (oldestKey) store.readers.delete(oldestKey);
  }
  store.readers.set(dataUrl, loadPromise);
  loadPromise.catch(() => {
    if (store.readers.get(dataUrl) === loadPromise) {
      store.readers.delete(dataUrl);
    }
  });
  return raceWithCallerSignal(loadPromise, signal);
}

export function parsePanUkbbAssociationLine(
  line: string,
  colIdx: Readonly<Record<string, number>>,
  pop: PanUkbbPop,
  entry: PanUkbbManifestRow,
  options?: { readonly excludeLowConfidence?: boolean },
): PublicAssociation | null {
  const parts = line.split("\t");
  const chrom = parts[colIdx.chr]?.trim();
  const pos = parsePositiveInt(parts[colIdx.pos]);
  const ref = parts[colIdx.ref]?.trim().toUpperCase();
  const alt = parts[colIdx.alt]?.trim().toUpperCase();
  if (!chrom || pos === null || !ref || !alt) return null;

  const lowConfIdx = colIdx[`low_confidence_${pop}`];
  if (
    options?.excludeLowConfidence !== false &&
    lowConfIdx !== undefined &&
    lowConfIdx >= 0 &&
    parts[lowConfIdx]?.trim().toLowerCase() === "true"
  ) {
    return null;
  }

  const beta = parseFiniteNum(parts[colIdx[`beta_${pop}`]]);
  const se = parseFiniteNum(parts[colIdx[`se_${pop}`]]);
  const mlogp = parseFiniteNum(parts[colIdx[`neglog10_pval_${pop}`]]);
  if (beta === null || se === null || !(se > 0) || mlogp === null || mlogp < 0) {
    return null;
  }

  const nCases = entry.nCases[pop] ?? null;
  const nControls = entry.nControls[pop] ?? null;
  const isCaseControl = nCases !== null && nControls !== null;
  const samples = isCaseControl ? nCases + nControls : nCases;

  const afDirect = colIdx[`af_${pop}`] >= 0 ? parseFiniteNum(parts[colIdx[`af_${pop}`]]) : null;
  const afCases = colIdx[`af_cases_${pop}`] >= 0 ? parseFiniteNum(parts[colIdx[`af_cases_${pop}`]]) : null;
  const afControls = colIdx[`af_controls_${pop}`] >= 0 ? parseFiniteNum(parts[colIdx[`af_controls_${pop}`]]) : null;

  let af: number | null = afDirect;
  if (af === null && afCases !== null && afControls !== null && isCaseControl && samples && samples > 0) {
    af = (nCases * afCases + nControls * afControls) / samples;
  } else if (af === null) {
    af = afControls ?? afCases;
  }
  if (af !== null && (af < 0 || af > 1)) af = null;
  const maf = af !== null ? Math.min(af, 1 - af) : null;
  const pval = mlogp >= 323 ? 0 : Math.pow(10, -mlogp);

  return association(
    {
      phenocode: entry.stem,
      phenostring: entry.description,
      category: entry.category ?? entry.traitType,
      chrom,
      pos,
      ref,
      alt,
      beta,
      sebeta: se,
      pval,
      mlogp,
      af,
      maf,
      num_cases: isCaseControl ? nCases : null,
      num_controls: isCaseControl ? nControls : null,
      num_samples: samples,
    },
    true,
  );
}

function buildPopColIndex(columns: readonly string[], pop: PanUkbbPop): Record<string, number> {
  const names = [
    "chr",
    "pos",
    "ref",
    "alt",
    `af_${pop}`,
    `af_cases_${pop}`,
    `af_controls_${pop}`,
    `beta_${pop}`,
    `se_${pop}`,
    `neglog10_pval_${pop}`,
    `low_confidence_${pop}`,
  ];
  return Object.fromEntries(names.map((n) => [n, columns.indexOf(n)]));
}

export async function phenotypes(
  dataset: Dataset,
  signal?: AbortSignal,
): Promise<PublicAssociation[]> {
  const { baseUrl, pop } = assertAllowedRemoteTabixDataset(dataset);
  const manifest = await loadManifest(baseUrl, signal);
  const cached = manifest.phenotypesByPop[pop];
  if (cached) return cached.slice();
  const out: PublicAssociation[] = [];
  for (const row of manifest.rows) {
    if (!row.pops.includes(pop)) continue;
    const nCases = row.nCases[pop] ?? null;
    const nControls = row.nControls[pop] ?? null;
    if (nCases === null) continue;
    const isCc = nControls !== null;
    out.push(
      association(
        {
          phenocode: row.stem,
          phenostring: row.description,
          category: row.category ?? row.traitType,
          num_cases: isCc ? nCases : null,
          num_controls: isCc ? nControls : null,
          num_samples: isCc ? nCases + nControls : nCases,
        },
        true,
      ),
    );
  }
  manifest.phenotypesByPop[pop] = out;
  return out.slice();
}

export async function region(
  dataset: Dataset,
  phenocode: string,
  rawRegion: PublicRegion,
  signal?: AbortSignal,
): Promise<PublicAssociation[]> {
  const { baseUrl, pop } = assertAllowedRemoteTabixDataset(dataset);
  const checked = checkedPublicRegion(rawRegion);
  const manifest = await loadManifest(baseUrl, signal);
  const entry = resolveManifestEntry(manifest, phenocode, pop);
  if (!entry) {
    throw new PublicSourceError(
      "not_found",
      `Phenotype ${phenocode} is not available for Pan-UKBB ${pop}.`,
    );
  }
  const store = getStore();
  const cacheKey = `${dataset.id}:${entry.stem}:${checked.chrom}:${checked.start}-${checked.end}`;
  const now = Date.now();
  const cached = store.regions.get(cacheKey);
  if (cached && cached.expires > now) {
    store.regions.delete(cacheKey);
    store.regions.set(cacheKey, cached);
    recordSourceReceipt(cached.receipt);
    return cached.rows.slice();
  }
  if (cached) {
    store.regions.delete(cacheKey);
  }

  let pending = store.regionPromises.get(cacheKey);
  if (!pending) {
    // Never bind Caller 1's AbortSignal into the shared in-flight region query.
    pending = (async (): Promise<CachedRegionEntry> => {
      const { reader, columns, dataUrl, headerEtag } = await openRemoteReader(baseUrl, entry.filename);
      const colIdx = buildPopColIndex(columns, pop);
      if (colIdx[`beta_${pop}`] < 0 || colIdx[`se_${pop}`] < 0 || colIdx[`neglog10_pval_${pop}`] < 0) {
        throw new InvalidPublicData();
      }

      const rows: PublicAssociation[] = [];
      // Tabix getLines is 0-based half-open [start - 1, end).
      await reader.getLines(checked.chrom, Math.max(0, checked.start - 1), checked.end, (line) => {
        const parsed = parsePanUkbbAssociationLine(line, colIdx, pop, entry);
        if (parsed && !outsideWindow(parsed, checked)) {
          rows.push(parsed);
        }
      });

      const receipt = Object.freeze({
        sourceId: `remote-tabix:${dataset.id}:${entry.stem}:${checked.chrom}:${checked.start}-${checked.end}`,
        contentDigest: scientificDigest({
          dataUrl,
          etag: headerEtag ?? null,
          pop,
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

  const settled = await raceWithCallerSignal(pending, signal);
  recordSourceReceipt(settled.receipt);
  return settled.rows.slice();
}

export async function variant(
  dataset: Dataset,
  id: string,
  signal?: AbortSignal,
  stems?: readonly string[],
): Promise<{ identity: PublicAssociation; rows: PublicAssociation[] }> {
  const { baseUrl, pop } = assertAllowedRemoteTabixDataset(dataset);
  const parsedId = parseDecodedVariantId(id);
  if (!parsedId) {
    throw new PublicSourceError("not_found", "Remote Tabix variant lookups require chr-pos-ref-alt coordinates.");
  }
  const manifest = await loadManifest(baseUrl, signal);
  const targetStems = stems && stems.length > 0 ? stems : CORE_PAN_UKBB_STEMS;
  const entries = targetStems
    .map((stem) => resolveManifestEntry(manifest, stem, pop))
    .filter((e): e is PanUkbbManifestRow => e !== null);

  const chrom = parsedId.chrom;
  const pos = parsedId.pos;
  const wantRef = parsedId.ref.toUpperCase();
  const wantAlt = parsedId.alt.toUpperCase();

  let upstreamErrors = 0;
  const matches: (PublicAssociation | null)[] = await Promise.all(
    entries.map(async (entry): Promise<PublicAssociation | null> => {
      try {
        const { reader, columns } = await openRemoteReader(baseUrl, entry.filename, signal);
        const colIdx = buildPopColIndex(columns, pop);
        let found: PublicAssociation | null = null;
        await raceWithCallerSignal(
          reader.getLines(chrom, Math.max(0, pos - 1), pos, (line) => {
            if (found) return;
            const row = parsePanUkbbAssociationLine(line, colIdx, pop, entry);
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
    if (entries.length > 0 && upstreamErrors === entries.length) {
      throw new PublicSourceError("unavailable", `All Pan-UKBB ${pop} Cloud Tabix stems failed upstream.`);
    }
    throw new PublicSourceError("not_found", `Variant ${canonicalVariantId(parsedId)} not found in Pan-UKBB ${pop}.`);
  }
  const first = rows[0];
  const identity = association(
    {
      chrom: first.chrom,
      pos: first.pos,
      ref: first.ref,
      alt: first.alt,
      af: first.af,
      maf: first.maf,
    },
    false,
  );
  recordSourceReceipt({
    sourceId: `remote-tabix:${dataset.id}:variant:${chrom}-${pos}-${wantRef}-${wantAlt}`,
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
    "Remote Cloud Tabix datasets do not expose a precomputed top-hits endpoint.",
  );
}
