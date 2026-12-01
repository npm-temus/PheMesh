import type { NextRequest } from "next/server";
import { getDataset } from "@/lib/datasets";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { exportsEnabled } from "@/lib/exports-enabled";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { interactionSummaryExportFilename } from "@/features/interaction-page/contracts";
import { loadInteractionPage } from "@/features/interaction-page/server";
import { exactKeys } from "@/features/visualizations-next/export/contracts";

const QUERY_KEYS = ["term", "group", "snapshot"] as const;

const error = (code: string, status: number) => Response.json({ schemaVersion: "interaction-summary-export-v1", status: "error", code,
  ...(code === "snapshot_mismatch" || code === "stale_link" ? { message: "The source evidence or download identity changed. Refresh the interaction view before downloading." } : {}),
}, { status, headers: PRIVATE_NO_STORE });

export async function GET(request: NextRequest, context: { params: Promise<{ dataset: string; trait: string }> }): Promise<Response> {
  if (!exportsEnabled()) return error("exports_disabled", 404);
  const raw = await context.params;
  const candidate = getDataset(raw.dataset);
  const dataset = candidate?.source === "public" ? candidate : null;
  if (!dataset) return error("source_not_supplied", 404);
  const url = new URL(request.url);
  if (!exactKeys(url, new Set(QUERY_KEYS), QUERY_KEYS)) return error("invalid_request", 400);
  const query = url.searchParams;
  if (!/^snapshot-v1-[a-f0-9]{64}$/.test(query.get("snapshot") ?? "")) return error("stale_link", 409);
  const trait = raw.trait;
  if (request.signal.aborted) return error("cancelled", 499);
  try {
    const result = await loadInteractionPage(dataset, trait, Object.fromEntries(query));
    if (result.status !== "ready") return error(result.status, result.status === "invalid_selection" ? 400 : 422);
    const data = result.data;
    if (data.expectedSourceChanged) return error("snapshot_mismatch", 409);
    if (request.signal.aborted) return error("cancelled", 499);
    const body = JSON.stringify({
      schemaVersion: "interaction-summary-export-v1",
      dataset: { id: data.datasetId, name: data.datasetName, genomeBuild: data.genomeBuild },
      analysis: { effectKind: "interaction", trait: data.trait, label: data.label, interaction: data.interaction, group: data.groupCode, groupLabel: data.groupLabel, sourceTest: data.sourceTest, samples: data.samples },
      provenance: { releaseId: data.releaseId, releaseKind: data.releaseKind, snapshotId: data.snapshotId, sources: data.sources },
      coverage: { scope: "source_rows_and_ranges", individuallyReportedRows: data.points.length, suppliedPositionBins: data.ranges.length, testedVariants: null, rangeVariantCounts: null, completeGwas: false, truncatedByBrowser: false },
      pValueFloor: { plottedNegLog10: 323, zeroMeans: "at_or_below_numeric_floor" },
      rows: data.points,
      ranges: data.ranges,
    });
    if (Buffer.byteLength(body) > 16 * 1024 * 1024) return error("result_limit_exceeded", 413);
    return new Response(body, { headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="${interactionSummaryExportFilename(data)}"`, ...PRIVATE_NO_STORE } });
  } catch (cause) {
    if (cause instanceof InvalidPublicData) return error("source_invalid", 422);
    if (cause instanceof PublicSourceError) return error(cause.reason === "not_found" ? "source_not_supplied" : "source_unavailable", cause.reason === "not_found" ? 422 : 503);
    console.error("[api/datasets/interactions/export] request failed", cause);
    return error("unknown_failure", 500);
  }
}
