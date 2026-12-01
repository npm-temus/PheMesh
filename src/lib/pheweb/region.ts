import "server-only";

import { MAX_REGION_SPAN, type Ancestry } from "@/lib/constants";
import { spanOf } from "@/lib/genomics/region-window";

import { phenocodeFor } from "./catalog";
import { seriesRegion, SeriesRowLimitError } from "./tabix";
import { getLocalDataset } from "./local-dataset";
import { publicDatasetContext } from "./dataset-context";
import { regionalResultSnapshot } from "./result-snapshots";
import type { ReleaseKind, SourceReceipt } from "./provenance";

/**
 * The regional association source, from a tabix range read.
 *
 * The span ceiling is enforced HERE rather than in the reader, because a limit
 * is the caller's policy and does not belong in a file reader. The region view
 * (`readRegionRows` in features/regional-page/server.ts) applies the same
 * MAX_REGION_SPAN and REGION_DENSITY_LIMIT to its own read of that reader.
 * Measured on this drop, a full 500 kb window is 863 variants and reads in
 * 12 ms, so the density ceiling below is a guard against a pathological window
 * rather than a limit this cohort will meet.
 */

/** Rows one regional payload may carry before the view refuses to draw it. */
export const REGION_DENSITY_LIMIT = 200_000;

export interface PhewebRegionVariant {
  variant_id: string;
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  rsids: string | null;
  gene_name: string | null;
  consequence: string | null;
  pval: number | null;
  beta: number | null;
  se: number | null;
  af: number | null;
  maf: number | null;
}

export type PhewebRegionResult =
  | { status: "ready"; variants: readonly PhewebRegionVariant[]; exactCount: number; snapshotId?: string; releaseKind?: ReleaseKind; sources?: readonly SourceReceipt[] }
  | { status: "trait_not_in_source" | "series_missing" | "no_matching_variants" }
  | { status: "region_too_wide"; maxSpan: 500_000; requestedSpan: number }
  | { status: "density_limit_exceeded"; limit: number }
  | { status: "query_timeout" | "no_valid_release" | "source_invalid" | "unknown_failure" };

export async function regionSource(
  trait: string,
  ancestry: Ancestry,
  window: { chrom: string; start: number; end: number },
  /**
   * The export route passes the request's abort signal. A tabix range read is
   * milliseconds, so this cannot cancel mid-read the way a long SQL query could
   * -- but it still avoids doing the read at all for a client that has already
   * gone away, and it keeps the route's abort branch reachable.
   */
  options?: { signal?: AbortSignal },
): Promise<PhewebRegionResult> {
  if (options?.signal?.aborted) return { status: "unknown_failure" };
  const requestedSpan = spanOf(window);
  if (!Number.isSafeInteger(window.start) || !Number.isSafeInteger(window.end) || window.start < 1 || requestedSpan <= 0) {
    return { status: "source_invalid" };
  }
  if (requestedSpan > MAX_REGION_SPAN) {
    // The literal is the contract's, and `MAX_REGION_SPAN` is the same number;
    // asserting the pair keeps a future change to one from silently diverging.
    return { status: "region_too_wide", maxSpan: MAX_REGION_SPAN as 500_000, requestedSpan };
  }
  if (phenocodeFor(trait, ancestry) === null) {
    // Distinguish "this app has no such trait" from "this trait was not
    // analysed in this stratum" -- the second is missing data, not a bad URL.
    return { status: "series_missing" };
  }

  let rows;
  try {
    rows = await seriesRegion(
      trait,
      ancestry,
      window.chrom,
      window.start,
      window.end,
      options?.signal ? { maxRows: REGION_DENSITY_LIMIT, signal: options.signal } : { maxRows: REGION_DENSITY_LIMIT },
    );
  } catch (error) {
    if (error instanceof SeriesRowLimitError) return { status: "density_limit_exceeded", limit: REGION_DENSITY_LIMIT };
    throw error;
  }
  if (options?.signal?.aborted) return { status: "unknown_failure" };
  if (rows === null) return { status: "series_missing" };
  if (rows.length === 0) return { status: "no_matching_variants" };
  if (rows.length > REGION_DENSITY_LIMIT) {
    return { status: "density_limit_exceeded", limit: REGION_DENSITY_LIMIT };
  }

  const snapshot = regionalResultSnapshot(publicDatasetContext()?.dataset ?? getLocalDataset(), { trait, ancestry, window, rows });
  return {
    status: "ready",
    snapshotId: snapshot.snapshotId,
    releaseKind: snapshot.releaseKind,
    sources: snapshot.sources,
    exactCount: rows.length,
    variants: rows.map((row) => ({
      variant_id: row.variantId,
      chrom: row.chrom,
      pos: row.pos,
      ref: row.ref,
      alt: row.alt,
      rsids: row.rsids.length > 0 ? row.rsids.join(";") : null,
      // PheWeb's NEAREST gene, and only the first when it names several. The
      // full list is on the row for surfaces that can show more than one.
      gene_name: row.nearestGenes[0] ?? null,
      consequence: row.consequence,
      pval: row.pval,
      beta: row.beta,
      se: row.se,
      af: row.af,
      maf: row.maf,
    })),
  };
}
