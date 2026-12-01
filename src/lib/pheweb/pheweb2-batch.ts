import "server-only";

import { canonicalVariantId, parseDecodedVariantId, type ParsedVariant } from "@/lib/variants";
import { getCatalog, type PhewebSeries } from "./catalog";
import { seriesRegion, SeriesRowLimitError, type SeriesRow } from "./tabix";
import { Pheweb2ApiError, resolvePheweb2Series, serializePheweb2SeriesRow } from "./pheweb2-api";

export const PHEWEB2_BATCH_LIMITS = Object.freeze({ series: 16, variants: 128, bodyBytes: 64 * 1024, outputRows: 200_000 });

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
/** Upstream visits chromosome strings in lexical order, then indexed source rows. */
const compareCoordinates = (a: ParsedVariant, b: ParsedVariant) =>
  compareText(a.chrom, b.chrom) || a.pos - b.pos;
const coordinateKey = (series: PhewebSeries, variant: Pick<ParsedVariant, "chrom" | "pos">) =>
  JSON.stringify([series.phenocode, variant.chrom, variant.pos]);

function batchSeries(key: string): PhewebSeries {
  const catalog = getCatalog();
  const native = catalog.byPhenocode.get(key);
  if (native) return native;
  // Clients construct series names from the phenotype and declared group. The
  // mounted legacy files can instead carry an ancestry prefix (e.g. B_trait).
  for (const group of catalog.ancestries) {
    const suffix = `.${group.id}`;
    if (key.endsWith(suffix)) return resolvePheweb2Series(key.slice(0, -suffix.length), group.id);
  }
  throw new Pheweb2ApiError(404, "series_not_found", "The requested association series was not found.");
}

/** Validate the complete batch before opening any association readers. */
export async function loadPheweb2BatchVariants(payload: unknown, options: { signal?: AbortSignal } = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Pheweb2ApiError(400, "invalid_request", "Provide an object mapping series names to variant identifier arrays.");
  }
  const entries = Object.entries(payload);
  if (!entries.length || entries.length > PHEWEB2_BATCH_LIMITS.series) {
    throw new Pheweb2ApiError(400, "invalid_request", `A batch must contain 1-${PHEWEB2_BATCH_LIMITS.series} series.`);
  }
  let count = 0;
  const validated: { key: string; series: PhewebSeries; variants: ParsedVariant[] }[] = [];
  for (const [key, values] of entries) {
    if (!key || key.length > 300 || !Array.isArray(values)) {
      throw new Pheweb2ApiError(400, "invalid_request", "Each series must contain an array of variant identifiers.");
    }
    count += values.length;
    if (count > PHEWEB2_BATCH_LIMITS.variants) {
      throw new Pheweb2ApiError(413, "batch_too_large", `A batch may request at most ${PHEWEB2_BATCH_LIMITS.variants} variants.`);
    }
    const variants = values.map((id: unknown) => {
      const variant = typeof id === "string" && id.length <= 2048 ? parseDecodedVariantId(id) : null;
      if (!variant) throw new Pheweb2ApiError(400, "invalid_request", "A variant identifier is invalid.");
      return variant;
    });
    validated.push({ key, series: batchSeries(key), variants });
  }
  options.signal?.throwIfAborted();
  const data: [string, Record<string, unknown>[]][] = [];
  const requested = new Map<string, Set<string>>();
  for (const { series, variants } of validated) {
    for (const variant of variants) {
      const lookupKey = coordinateKey(series, variant);
      const ids = requested.get(lookupKey) ?? new Set<string>();
      ids.add(canonicalVariantId(variant));
      requested.set(lookupKey, ids);
    }
  }
  const lookedUp = new Map<string, SeriesRow[]>();
  let outputRows = 0;
  // A bounded batch reuses each series reader and its decoded chunks. It never
  // creates one concurrent read per supplied variant or scans a whole series.
  for (const { key, series, variants } of validated) {
    const rows: Record<string, unknown>[] = [];
    const multiplicity = new Map<string, number>();
    const coordinates = new Map<string, ParsedVariant>();
    for (const variant of variants) {
      const id = canonicalVariantId(variant);
      multiplicity.set(id, (multiplicity.get(id) ?? 0) + 1);
      coordinates.set(coordinateKey(series, variant), variant);
    }
    for (const variant of [...coordinates.values()].sort(compareCoordinates)) {
      options.signal?.throwIfAborted();
      // Reading every allele at this exact coordinate preserves source order
      // for tied positions. Aliases and duplicates share that indexed lookup.
      const lookupKey = coordinateKey(series, variant);
      if (!lookedUp.has(lookupKey)) {
        let sourceRows;
        try {
          sourceRows = await seriesRegion(series.trait, series.ancestry, variant.chrom, variant.pos, variant.pos, { maxRows: PHEWEB2_BATCH_LIMITS.outputRows });
        } catch (error) {
          if (error instanceof SeriesRowLimitError) {
            throw new Pheweb2ApiError(413, "batch_too_dense", "A batch position exceeds the association-row limit.");
          }
          throw error;
        }
        const ids = requested.get(lookupKey)!;
        lookedUp.set(lookupKey, (sourceRows ?? []).filter(row => ids.has(canonicalVariantId(row))));
      }
      options.signal?.throwIfAborted();
      const sourceMatches = lookedUp.get(lookupKey)!;
      const emittedRows = sourceMatches.reduce((total, row) => total + (multiplicity.get(canonicalVariantId(row)) ?? 0), 0);
      if (outputRows + emittedRows > PHEWEB2_BATCH_LIMITS.outputRows) {
        throw new Pheweb2ApiError(413, "batch_too_dense", "The batch exceeds the association-row limit.");
      }
      outputRows += emittedRows;
      for (const row of sourceMatches) {
        const copies = multiplicity.get(canonicalVariantId(row)) ?? 0;
        for (let i = 0; i < copies; i += 1) rows.push(serializePheweb2SeriesRow(row));
      }
    }
    data.push([key, rows]);
  }
  return { message: "success", data: Object.fromEntries(data) };
}
