import { captureProvenance } from "@/lib/pheweb/provenance";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import type { NextRequest } from "next/server";
import { createExportMetadata } from "@/features/visualizations-next/export-metadata";
import { parsePhewasExportRequest, phewasExportLimit } from "@/features/visualizations-next/export/contracts";
import {
  SCIENTIFIC_EXPORT_METADATA_COLUMNS as EXPORT_METADATA_COLUMNS,
  buildDataExportResponse,
  exportErrorResponse,
  exportFilenamePart,
  snapshotConflict,
} from "@/features/visualizations-next/export/server-response";
import { PHEWAS_EXPORT_COLUMNS, buildPhewasExportRowSet } from "@/features/visualizations-next/export/payload-row-sets";
import type { PhewasFamily } from "@/features/visualizations-next/phewas/contracts";
import {
  buildPhewasMetadata,
  getPhewasReleaseMetadata,
} from "@/features/visualizations-next/phewas/server";
import { buildPhewasExactFamily } from "@/features/visualizations-next/phewas/view-model";
import { P_VALUE_FLOOR, datasetSourceVersion, type VisualizationMetadata } from "@/features/visualizations-next/contracts";
import { createAncestryLookup } from "@/lib/ancestry";
import { exportsEnabled } from "@/lib/exports-enabled";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import { phewasResultSnapshot } from "@/lib/pheweb/result-snapshots";

const HYPOTHESIS_FAMILY =
  "every phenotype with a supplied non-null result in at least one ancestry; each ancestry's threshold uses the phenotypes supplied in that ancestry";

async function loadPhewasExportResponse(request: Request): Promise<Response> {
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  const parsed = parsePhewasExportRequest(new URL(request.url));
  if (!parsed.ok) return exportErrorResponse("invalid_request", 400);
  if (parsed.value.scope !== "exact_eligible_rows") return exportErrorResponse("invalid_request", 400);

  let releaseId: string;
  try {
    releaseId = (await getPhewasReleaseMetadata(getLocalDataset())).releaseId;
  } catch {
    return exportErrorResponse("source_unavailable", 503);
  }
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  if (releaseId !== parsed.value.releaseId) return exportErrorResponse("release_mismatch", 409);

  const identity = parsed.value.variant;
  let source;
  try {
    source = await variantPhewasSource(
      identity.chrom,
      identity.pos,
      identity.ref,
      identity.alt,
      { signal: request.signal },
    );
  } catch {
    return request.signal.aborted
      ? exportErrorResponse("cancelled", 499)
      : exportErrorResponse("unknown_failure", 500);
  }
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  if (source.status === "source_invalid") {
    return exportErrorResponse("source_invalid", 422);
  }
  if (
    source.status !== "ready" ||
    source.variant.variant_id !== identity.variantId || source.variant.chrom !== identity.chrom ||
    source.variant.pos !== identity.pos || source.variant.ref !== identity.ref || source.variant.alt !== identity.alt
  ) return exportErrorResponse("source_unavailable", 422);
  const dataset = getLocalDataset();
  const snapshot = phewasResultSnapshot(dataset, source);
  const conflict = snapshotConflict(parsed.value.snapshotId, snapshot.snapshotId);
  if (conflict) return conflict;

  const sourceVersion = datasetSourceVersion(dataset);

  let family: PhewasFamily;
  let visualization: VisualizationMetadata;
  try {
    family = buildPhewasExactFamily(source.rows, source.ancestries.map((info) => info.id));
    visualization = buildPhewasMetadata(family, { releaseId, sourceVersion, snapshotId: snapshot.snapshotId, releaseKind: snapshot.releaseKind, sources: snapshot.sources }, createAncestryLookup(source.ancestries), dataset);
  } catch {
    return exportErrorResponse("source_unavailable", 422);
  }
  const exactHypotheses = family.hypotheses;
  const limit = phewasExportLimit(source.ancestries.length);
  const metadata = createExportMetadata({
    format: parsed.value.format,
    releaseId,
    normalizedState: { variant: identity.variantId },
    visualization,
    content: {
      scope: "exact_eligible_rows",
      rowCount: exactHypotheses.length,
      truncated: false,
      rowLimit: limit.rows,
      byteLimit: limit.bytes,
      parts: [{ name: "active_hypothesis_family", scope: "exact_eligible_rows", rowCount: exactHypotheses.length }],
    },
    scientificParameters: {
      alpha: 0.05,
      hypothesisFamily: HYPOTHESIS_FAMILY,
      panels: family.panels.map((panel) => ({
        ancestry: panel.ancestry,
        denominator: panel.denominator,
        threshold: panel.threshold,
      })),
      missingResultPolicy: "no result supplied",
      pValueFloor: P_VALUE_FLOOR,
    },
  });
  const rowSet = buildPhewasExportRowSet(exactHypotheses, releaseId, "exact_eligible_rows", identity);
  const columns = [...EXPORT_METADATA_COLUMNS, ...PHEWAS_EXPORT_COLUMNS];
  return buildDataExportResponse({
    format: parsed.value.format,
    filename: `${exportFilenamePart(identity.variantId)}-phewas-all.${parsed.value.format}`,
    metadata,
    columns,
    rows: rowSet.rows,
    rowPrefix: rowSet.rowPrefix,
    rowLimit: limit.rows,
    byteLimit: limit.bytes,
    signal: request.signal,
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  // First, ahead of every read: with EXPORTS_ENABLED=false the buttons
  // are gone and this must not be a way around that.
  if (!exportsEnabled()) return exportErrorResponse("exports_disabled", 404);
  return captureProvenance(() => loadPhewasExportResponse(request));
}
