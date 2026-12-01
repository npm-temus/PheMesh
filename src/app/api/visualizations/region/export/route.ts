import { captureProvenance } from "@/lib/pheweb/provenance";
import type { NextRequest } from "next/server";
import { regionalVisualization } from "@/features/regional-page/export-metadata";
import { createExportMetadata } from "@/features/visualizations-next/export-metadata";
import { EXPORT_LIMITS, parseRegionExportRequest } from "@/features/visualizations-next/export/contracts";
import {
  SCIENTIFIC_EXPORT_METADATA_COLUMNS as EXPORT_METADATA_COLUMNS,
  buildDataExportResponse,
  exportErrorResponse,
  exportFilenamePart,
  snapshotConflict,
} from "@/features/visualizations-next/export/server-response";
import {
  compareRegionalSourceRows,
  regionalPValueAtFloor,
  validateRegionalSourceRows,
} from "@/features/visualizations-next/region/view-model";
import { MAX_REGION_SPAN } from "@/lib/constants";
import { exportsEnabled } from "@/lib/exports-enabled";
import { regionSource } from "@/lib/pheweb/region";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { getReleaseId } from "@/lib/pheweb/queries";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";

async function loadRegionExportResponse(request: Request): Promise<Response> {
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  const parsed = parseRegionExportRequest(new URL(request.url));
  if (!parsed.ok) return exportErrorResponse("invalid_request", 400);
  if (parsed.value.scope !== "exact_eligible_rows") return exportErrorResponse("invalid_request", 400);

  let releaseId: string;
  try {
    releaseId = getReleaseId();
  } catch {
    return exportErrorResponse("source_unavailable", 503);
  }
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  if (releaseId !== parsed.value.releaseId) return exportErrorResponse("release_mismatch", 409);

  const state = {
    trait: parsed.value.trait,
    ancestry: parsed.value.ancestry,
    window: parsed.value.window,
    focus: parsed.value.focus,
    sort: parsed.value.sort,
  } as const;
  let source;
  try {
    source = await regionSource(
      state.trait,
      state.ancestry,
      state.window,
      { signal: request.signal },
    );
  } catch (error) {
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    if (isNoValidRelease(error)) {
      return exportErrorResponse("source_unavailable", 503);
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "SOURCE_INVALID") {
      return exportErrorResponse("source_invalid", 422);
    }
    return exportErrorResponse("unknown_failure", 500);
  }
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  if (source.status === "density_limit_exceeded") {
    return exportErrorResponse("result_limit_exceeded", 413);
  }
  if (source.status === "source_invalid") {
    return exportErrorResponse("source_invalid", 422);
  }
  if (source.status === "no_valid_release") {
    return exportErrorResponse("source_unavailable", 503);
  }
  if (source.status !== "ready" || source.exactCount !== source.variants.length) {
    return exportErrorResponse("source_unavailable", 422);
  }
  if (source.exactCount > EXPORT_LIMITS.region.rows) {
    return exportErrorResponse("result_limit_exceeded", 413);
  }
  try {
    validateRegionalSourceRows(source.variants, state);
  } catch {
    return exportErrorResponse("source_unavailable", 422);
  }
  const conflict = snapshotConflict(parsed.value.snapshotId, source.snapshotId);
  if (conflict) return conflict;
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  const rows = Object.freeze(
    [...source.variants].sort((left, right) => compareRegionalSourceRows(left, right, state.sort)),
  );
  const visualization = regionalVisualization({
    dataset: getLocalDataset(),
    releaseId,
    snapshotId: source.snapshotId,
    releaseKind: source.releaseKind,
    sources: source.sources,
    ancestry: state.ancestry,
    count: source.exactCount,
    pFloorActive: source.variants.some((row) => regionalPValueAtFloor(row.pval)),
    view: "rows",
  });
  const metadata = createExportMetadata({
    format: parsed.value.format,
    releaseId,
    normalizedState: {
      trait: state.trait,
      ancestry: state.ancestry,
      window: { ...state.window },
      focus: state.focus,
      sort: state.sort,
    },
    visualization,
    content: {
      scope: "exact_eligible_rows",
      rowCount: source.exactCount,
      truncated: false,
      rowLimit: EXPORT_LIMITS.region.rows,
      byteLimit: EXPORT_LIMITS.region.bytes,
      parts: [{ name: "exact_window_rows", scope: "exact_eligible_rows", rowCount: source.exactCount }],
    },
    scientificParameters: {
      maximumRegionSpanBp: MAX_REGION_SPAN,
      requestedWindow: { ...state.window },
      tableSort: state.sort,
      pValueNullPolicy: "null p-values are excluded by the validated regional source",
      aggregation: "none",
    },
  });
  const columns = [
    ...EXPORT_METADATA_COLUMNS,
    "trait", "ancestry",
    /* The four source-record columns are gone with the model that produced
       them: PheWeb has one row per (variant, series), so `variant_id` is the
       whole identity. `consequence` stays as a declared-but-empty column
       because the export schema is a contract with downstream readers and
       silently dropping a column breaks a parser more quietly than an empty
       one does. */
    "variant_id", "chrom", "pos", "ref", "alt", "gene_name", "rsids", "consequence",
    "pval", "beta", "se", "af", "maf",
  ];
  return buildDataExportResponse({
    format: parsed.value.format,
    filename: `${exportFilenamePart(state.trait)}-${exportFilenamePart(state.ancestry)}-${state.window.chrom}-${state.window.start}-${state.window.end}-region.${parsed.value.format}`,
    metadata,
    columns,
    rows,
    rowPrefix: { release_id: releaseId, export_scope: metadata.content.scope, trait: state.trait, ancestry: state.ancestry },
    rowLimit: EXPORT_LIMITS.region.rows,
    byteLimit: EXPORT_LIMITS.region.bytes,
    signal: request.signal,
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  // First, ahead of every read: with EXPORTS_ENABLED=false the buttons
  // are gone and this must not be a way around that.
  if (!exportsEnabled()) return exportErrorResponse("exports_disabled", 404);
  return captureProvenance(() => loadRegionExportResponse(request));
}
