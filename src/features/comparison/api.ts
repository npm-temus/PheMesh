import "server-only";
import { NextRequest, NextResponse } from "next/server";
import type { Dataset } from "@/lib/datasets";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { exportsEnabled } from "@/lib/exports-enabled";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { exactKeys } from "@/features/visualizations-next/export/contracts";
import { exportErrorResponse, snapshotConflict } from "@/features/visualizations-next/export/server-response";
import { encodeDelimitedRecord, type DelimitedRow } from "@/features/visualizations-next/export/delimited";
import { comparisonExportFilename, parseComparisonQuery } from "./state";
import { loadComparison } from "./server";
import type { ComparisonResult } from "./contracts";

const HEADERS = PRIVATE_NO_STORE;

export class ComparisonValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ComparisonValidationError";
  }
}

function baseQueryKeys(params: URLSearchParams): readonly string[] | null {
  const mode = params.get("mode");
  if (mode === "region") return ["mode", "trait", "left", "right", "region"];
  if (mode === "miami") return ["mode", "trait", "left", "right"];
  return null;
}

function safeFilename(filename: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u.test(filename) || filename.includes("..")) {
    throw new ComparisonValidationError("Export filename is unsafe");
  }
  return filename;
}

function comparisonErrorResponse(error: unknown, request: NextRequest): Response {
  if (request.signal.aborted) {
    return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
  }
  if (isNoValidRelease(error)) {
    return NextResponse.json(
      { error: "source_unavailable", code: "source_unavailable", message: "The dataset release is unavailable." },
      { status: 503, headers: HEADERS },
    );
  }
  if (error instanceof PublicSourceError) {
    const notFound = error.reason === "not_found";
    const code = notFound ? "source_not_found" : "source_unavailable";
    return NextResponse.json({ error: code, code, message: error.message }, { status: notFound ? 404 : 503, headers: HEADERS });
  }
  if (error instanceof InvalidPublicData) {
    return NextResponse.json({ error: "source_invalid", code: "source_invalid", message: error.message }, { status: 422, headers: HEADERS });
  }
  if (error instanceof ComparisonValidationError) {
    return NextResponse.json({ error: "source_invalid", code: "source_invalid", message: error.message }, { status: 422, headers: HEADERS });
  }
  console.error("[comparison] request failed", error);
  return NextResponse.json({ error: "unknown_failure", code: "unknown_failure" }, { status: 500, headers: HEADERS });
}

export async function handleComparisonRequest(request: NextRequest, dataset: Dataset) {
  if (request.signal.aborted) return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
  const keys = baseQueryKeys(request.nextUrl.searchParams);
  if (!keys || !exactKeys(request.nextUrl, new Set(keys), keys)) {
    return NextResponse.json({ error: "invalid_comparison" }, { status: 400, headers: HEADERS });
  }
  const query = parseComparisonQuery(request.nextUrl.searchParams, dataset);
  if (!query) return NextResponse.json({ error: "invalid_comparison" }, { status: 400, headers: HEADERS });
  try {
    const result = await loadComparison(dataset, query);
    if (request.signal.aborted) return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
    return NextResponse.json(result, { headers: HEADERS });
  } catch (error) {
    return comparisonErrorResponse(error, request);
  }
}
export function comparisonExportRows(result: ComparisonResult): DelimitedRow[] {
  return result.rows.map((row) => {
    const prefix: DelimitedRow = { dataset_id: result.datasetId, genome_build: result.genomeBuild, release_id: result.snapshot.releaseId, release_kind: result.snapshot.releaseKind, snapshot_id: result.snapshot.snapshotId, phenotype: result.query.trait, coverage: result.coverage, left_group: result.query.groups[0], right_group: result.query.groups[1], left_snapshot: result.panels[0].status === "unavailable" ? null : result.panels[0].snapshot.snapshotId, right_snapshot: result.panels[1].status === "unavailable" ? null : result.panels[1].snapshot.snapshotId, variant_id: row.id, chrom: row.chrom, pos: row.pos, ref: row.ref, alt: row.alt };
    const panelMetadata = Object.fromEntries(result.panels.flatMap((panel, side) => Object.entries({ status: panel.status, error: panel.status === "unavailable" ? panel.code : null, source_group: panel.identity.sourceGroup, source_tests: panel.identity.sourceTests.join("; "), effect_kind: panel.identity.effectKind, pooled: panel.identity.pooled, scope: panel.status === "unavailable" ? null : panel.scope }).map(([key, value]) => [`${side === 0 ? "left" : "right"}_${key}`, value])));
    const stats = Object.fromEntries(row.stats.flatMap((stat, side) => Object.entries({ supplied: stat !== null, p: stat?.p ?? null, beta: stat?.beta ?? null, se: stat?.se ?? null, af: stat?.af ?? null, maf: stat?.maf ?? null, n: stat?.n ?? null, test: stat?.test ?? null, genes: stat?.genes ?? null, consequence: stat?.consequence ?? null }).map(([key, value]) => [`${side === 0 ? "left" : "right"}_${key}`, value])));
    return { ...prefix, ...panelMetadata, ...stats };
  });
}
export async function handleComparisonExport(request: NextRequest, dataset: Dataset) {
  if (!exportsEnabled()) return exportErrorResponse("exports_disabled", 404);
  if (request.signal.aborted) return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
  const params = request.nextUrl.searchParams;
  const keys = baseQueryKeys(params);
  if (!keys || !exactKeys(request.nextUrl, new Set([...keys, "format", "snapshot"]), [...keys, "format"])) {
    return exportErrorResponse("invalid_request", 400);
  }
  const query = parseComparisonQuery(params, dataset);
  const format = params.get("format");
  if (!query || (format !== "csv" && format !== "tsv" && format !== "json")) {
    return exportErrorResponse("invalid_request", 400);
  }
  if (!params.get("snapshot")) return exportErrorResponse("snapshot_required", 409);
  try {
    const result = await loadComparison(dataset, query);
    if (request.signal.aborted) return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
    const conflict = snapshotConflict(params.get("snapshot"), result.snapshot.snapshotId);
    if (conflict) return conflict;
    const rows = comparisonExportRows(result);
    if (format !== "json" && rows.length === 0) return NextResponse.json({ error: "no_comparison_rows", message: "No supplied rows are available. Download JSON for panel availability and provenance." }, { status: 422, headers: HEADERS });
    const filename = safeFilename(comparisonExportFilename(query.trait, query.mode, format));
    if (format === "json") {
      const body = JSON.stringify({ schemaVersion: "pheweb-comparison-v1", metadata: { ...result, rows: undefined, geometry: undefined, panels: result.panels.map((panel) => panel.status === "unavailable" ? panel : { ...panel, region: undefined, miami: panel.miami ? { ...panel.miami, points: undefined, densityPacked: undefined } : null }) }, rows });
      if (Buffer.byteLength(body) > 32 * 1024 * 1024) return exportErrorResponse("result_limit_exceeded", 413);
      if (request.signal.aborted) return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
      return new Response(body, { headers: { ...HEADERS, "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` } });
    }
    // Delimited exports always have a row: an empty one was refused above.
    const columns = Object.keys(rows[0]);
    const delimiter = format === "csv" ? "," : "\t";
    // Encoded once and kept for the stream; the byte limit bounds what is held.
    const records = [encodeDelimitedRecord(columns, null, delimiter)];
    let bytes = records[0].length;
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      if ((rowIndex & 1023) === 0 && request.signal.aborted) {
        return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
      }
      const record = encodeDelimitedRecord(columns, rows[rowIndex], delimiter);
      bytes += record.length;
      if (bytes > 32 * 1024 * 1024) return exportErrorResponse("result_limit_exceeded", 413);
      records.push(record);
    }
    if (request.signal.aborted) return NextResponse.json({ error: "cancelled", code: "cancelled" }, { status: 499, headers: HEADERS });
    let index = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (request.signal.aborted) {
          controller.error(new DOMException("Export stream cancelled", "AbortError"));
          return;
        }
        if (index < records.length) controller.enqueue(records[index++]);
        else controller.close();
      },
    }, { highWaterMark: 0 });
    return new Response(body, { headers: { ...HEADERS, "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "text/tab-separated-values; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Content-Length": String(bytes) } });
  } catch (error) {
    return comparisonErrorResponse(error, request);
  }
}
