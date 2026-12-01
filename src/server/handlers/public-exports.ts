import "server-only";

import type { NextRequest } from "next/server";
import type { Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";
import { exportsEnabled } from "@/lib/exports-enabled";
import { PRIVATE_NO_STORE } from "@/lib/private-headers";
import { withDatasetData } from "@/lib/pheweb/dataset-context";
import { filteredManhattanSource } from "@/lib/pheweb/plots";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { phewasResultSnapshot } from "@/lib/pheweb/result-snapshots";
import { createAncestryLookup } from "@/lib/ancestry";
import { CHROM_ORDER, MAX_REGION_SPAN } from "@/lib/constants";
import { loadRegionAssociationSource } from "@/features/regional-page/server";
import { regionalVisualization } from "@/features/regional-page/export-metadata";
import { buildPhewasMetadata, getPhewasReleaseMetadata } from "@/features/visualizations-next/phewas/server";
import { buildPhewasExactFamily } from "@/features/visualizations-next/phewas/view-model";
import { filteredMetadata } from "@/features/visualizations-next/phenotype/server";
import { detectPartialGenomeCoverage, summarizeManhattanSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import { compareRegionalSourceRows, regionalPValueAtFloor } from "@/features/visualizations-next/region/view-model";
import { createExportMetadata, type ExportMetadata, type JsonValue } from "@/features/visualizations-next/export-metadata";
import { parsePhenotypeExportRequest, parseRegionExportRequest, parsePhewasExportRequest, EXPORT_LIMITS, phewasExportLimit } from "@/features/visualizations-next/export/contracts";
import { PHEWAS_EXPORT_COLUMNS, buildPhewasExportRowSet, buildPublicSummaryRangeRowSet } from "@/features/visualizations-next/export/payload-row-sets";
import { buildDataExportResponse, exportErrorResponse, exportFilenamePart, snapshotConflict } from "@/features/visualizations-next/export/server-response";

type Row = Readonly<Record<string, string | number | boolean | null>>;
type Family = "phenotype" | "region" | "phewas";
const PROVENANCE_COLUMNS = ["dataset_id", "release_id", "release_kind", "snapshot_id", "genome_build", "trait", "ancestry", "export_scope", "coverage"];

function respond(request: NextRequest, input: {
  format: "csv" | "tsv" | "json"; stem: string; metadata: ExportMetadata;
  columns: readonly string[]; rows: readonly Row[]; limit: { rows: number; bytes: number };
  coverage?: string;
}) {
  return buildDataExportResponse({ ...input, filename: `${input.stem}.${input.format}`,
    columns: [...new Set([...PROVENANCE_COLUMNS, ...input.columns])],
    // dataset_id, release_kind, snapshot_id and genome_build come from the metadata's provenance.
    rowPrefix: {
      release_id: input.metadata.releaseId,
      ...(typeof input.metadata.normalizedState.trait === "string" ? { trait: input.metadata.normalizedState.trait } : {}),
      // PheWAS's row-specific trait/group must not be shadowed by a prefix.
      ...(typeof input.metadata.normalizedState.ancestry === "string" ? { ancestry: input.metadata.normalizedState.ancestry } : {}),
      export_scope: input.metadata.content.scope, coverage: input.coverage ?? "complete_supplied_response",
    },
    rowLimit: input.limit.rows, byteLimit: input.limit.bytes, signal: request.signal,
  });
}

const CHROM_RANK = new Map<string, number>(CHROM_ORDER.map((chrom, index) => [chrom, index]));

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePublicManhattanPoint(
  a: Readonly<{ chrom: string; pos: number; ref: string; alt: string }>,
  b: Readonly<{ chrom: string; pos: number; ref: string; alt: string }>,
): number {
  const rankA = CHROM_RANK.get(a.chrom) ?? Number.MAX_SAFE_INTEGER;
  const rankB = CHROM_RANK.get(b.chrom) ?? Number.MAX_SAFE_INTEGER;
  return (
    rankA - rankB ||
    compareAscii(a.chrom, b.chrom) ||
    a.pos - b.pos ||
    compareAscii(a.ref, b.ref) ||
    compareAscii(a.alt, b.alt)
  );
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(new DOMException("Export cancelled", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Export cancelled", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function mismatch(expected: { releaseId: string; snapshotId?: string }, actual: { releaseId: string; snapshotId?: string }): Response | null {
  if (expected.releaseId !== actual.releaseId) return exportErrorResponse("release_mismatch", 409);
  return snapshotConflict(expected.snapshotId, actual.snapshotId);
}

async function phenotype(request: NextRequest, dataset: Dataset) {
  const parsed = parsePhenotypeExportRequest(new URL(request.url));
  if (!parsed.ok) return exportErrorResponse("invalid_request", 400);
  const state = parsed.value;
  const { exports } = datasetCapabilities(dataset);
  if (!(state.scope === "source_rows" ? exports.summaryRanges : exports.summaryPoints) || !["manhattan", "filtered-manhattan"].includes(state.family) ||
    !["displayed_subset", "source_rows"].includes(state.scope) ||
    (state.family === "filtered-manhattan" && (state.filterPreset !== "all:all" || state.consequenceCategory !== "all")) || !state.ancestry)
    return exportErrorResponse("source_unavailable", 422);
  if (!state.snapshotId) return exportErrorResponse("snapshot_required", 409);
  return withDatasetData(dataset, ["pheno", state.trait, state.ancestry, "manhattan-only"], async () => {
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    const source = await filteredManhattanSource(state.trait, state.ancestry!, "all:all", "all", { signal: request.signal });
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    if (!source || !source.filter.publicSummary) return exportErrorResponse("source_unavailable", 422);
    const summary = summarizeManhattanSource(source.manhattan);
    const partialCoverage = detectPartialGenomeCoverage(source.manhattan);
    const visualization = filteredMetadata(source, summary.pointCount, summary.pValueFloorActive, dataset, partialCoverage);
    const conflict = mismatch(state, { releaseId: source.manhattan.releaseId, snapshotId: visualization.provenance.snapshotId });
    if (conflict) return conflict;
    const ranges = state.scope === "source_rows";
    const rows: readonly Row[] = ranges
      ? buildPublicSummaryRangeRowSet(source.manhattan.summaryBins ?? [], source.manhattan.releaseId).rows
      : (() => {
          const ordered = [...source.manhattan.peaks, ...source.manhattan.unbinned].sort(comparePublicManhattanPoint);
          const out: Row[] = new Array(ordered.length);
          for (let idx = 0; idx < ordered.length; idx += 1) {
            const row = ordered[idx];
            out[idx] = Object.freeze({
              variant_id: row.variantId, chrom: row.chrom, pos: row.pos, ref: row.ref, alt: row.alt,
              pval: row.pval, neg_log10_p: row.q, gene_name: row.geneName, consequence: row.consequence,
              beta: row.beta, se: row.se, af: row.af, maf: row.maf, num_samples: row.numSamples ?? null,
              source_test: row.sourceTest ?? null, nearest_genes: row.nearestGenes.join(";"), rsids: row.rsids.join(";"),
              is_peak: row.isPeak, num_significant_in_peak: row.significantInPeak,
            });
          }
          return Object.freeze(out);
        })();
    const metadata = createExportMetadata({ format: state.format, releaseId: source.manhattan.releaseId,
      normalizedState: { trait: state.trait, ancestry: state.ancestry!, effectKind: "additive" }, visualization,
      content: {
        scope: state.scope,
        rowCount: rows.length,
        truncated: partialCoverage !== null,
        rowLimit: EXPORT_LIMITS.phenotype.rows,
        byteLimit: EXPORT_LIMITS.phenotype.bytes,
        parts: [{ name: ranges ? "source_summary_ranges" : "reported_points", scope: state.scope, rowCount: rows.length }],
      },
      scientificParameters: {
        coverage: partialCoverage ? "partial_genome_coverage" : "source-reported summary only",
        ...(partialCoverage ? {
          partialGenomeCoverage: {
            coveredAutosomes: [...partialCoverage.coveredAutosomes],
            missingAutosomes: [...partialCoverage.missingAutosomes],
            ...(partialCoverage.terminalCutoff ? { terminalCutoff: { ...partialCoverage.terminalCutoff } } : {}),
          },
        } : {}),
        testedVariantCount: null, densityCountsSupplied: false,
        peakAlgorithm: "source-reported", representation: ranges ? "reported q samples and extents; counts unknown" : "individually reported points",
      },
    });
    return respond(request, { format: state.format, stem: `${exportFilenamePart(state.trait)}-${exportFilenamePart(state.ancestry!)}-public-${ranges ? "ranges" : "points"}`, metadata, rows,
      coverage: partialCoverage ? "partial_supplied_response" : "complete_supplied_response",
      columns: ranges ? ["chrom", "pos", "representation", "q", "q_min", "q_max", "count"] : ["variant_id", "chrom", "pos", "ref", "alt", "pval", "neg_log10_p", "gene_name", "nearest_genes", "rsids", "consequence", "beta", "se", "af", "maf", "num_samples", "source_test", "is_peak", "num_significant_in_peak"], limit: EXPORT_LIMITS.phenotype });
  }, { signal: request.signal });
}

async function region(request: NextRequest, dataset: Dataset) {
  const parsed = parseRegionExportRequest(new URL(request.url));
  if (!parsed.ok) return exportErrorResponse("invalid_request", 400);
  const state = parsed.value;
  if (!datasetCapabilities(dataset).exports.regionalRows || state.scope !== "source_rows") return exportErrorResponse("source_unavailable", 422);
  if (!state.snapshotId) return exportErrorResponse("snapshot_required", 409);
  return withDatasetData(dataset, ["api", "region", "association"], async () => {
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    const loaded = await raceAbort(
      loadRegionAssociationSource(state.trait, state.ancestry, state.window),
      request.signal,
    );
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    if (loaded.status === "failed") {
      if (loaded.code === "source_invalid") return exportErrorResponse("source_invalid", 422);
      if (loaded.code === "density_limit_exceeded") return exportErrorResponse("result_limit_exceeded", 413);
      if (
        loaded.code === "source_unavailable" ||
        loaded.code === "no_valid_release" ||
        loaded.code === "unknown_failure"
      ) {
        return exportErrorResponse("source_unavailable", 503);
      }
      return exportErrorResponse("source_unavailable", 422);
    }
    const source = loaded.response;
    const conflict = mismatch(state, source);
    if (conflict) return conflict;
    const mutableRows = loaded.seriesRows.map((row) => Object.freeze({
      variant_id: row.variantId, chrom: row.chrom, pos: row.pos, ref: row.ref, alt: row.alt,
      pval: row.pval, beta: row.beta, se: row.se, af: row.af, maf: row.maf, num_samples: row.numSamples ?? null,
      gene_name: row.nearestGenes.join(";"), rsids: row.rsids.join(";"), consequence: row.consequence, source_test: row.sourceTest ?? null,
    }));
    mutableRows.sort((a, b) => compareRegionalSourceRows(a, b, state.sort));
    const rows = Object.freeze(mutableRows);
    const visualization = regionalVisualization({ dataset, releaseId: source.releaseId, snapshotId: source.snapshotId, releaseKind: source.releaseKind, sources: source.sources,
      ancestry: state.ancestry, count: rows.length, pFloorActive: rows.some((row) => regionalPValueAtFloor(row.pval)), view: "rows" });
    const metadata = createExportMetadata({ format: state.format, releaseId: source.releaseId,
      normalizedState: { trait: state.trait, ancestry: state.ancestry, window: { ...state.window }, sort: state.sort, focus: state.focus }, visualization,
      content: { scope: "source_rows", rowCount: rows.length, truncated: false, parts: [{ name: "supplied_window_rows", scope: "source_rows", rowCount: rows.length }] },
      scientificParameters: { coverage: "all validated rows supplied for this window", totalTestedVariantCount: null, aggregation: "none",
        fieldsIncluded: "all normalized association fields; source AF and MAF remain distinct", requestedWindow: { ...state.window }, maximumRegionSpanBp: MAX_REGION_SPAN },
    });
    return respond(request, { format: state.format, stem: `${exportFilenamePart(state.trait)}-${exportFilenamePart(state.ancestry)}-${state.window.chrom}-${state.window.start}-${state.window.end}-region`, metadata, rows,
      columns: ["variant_id", "chrom", "pos", "ref", "alt", "gene_name", "rsids", "consequence", "pval", "beta", "se", "af", "maf", "num_samples", "source_test"], limit: EXPORT_LIMITS.region });
  }, { signal: request.signal });
}

async function phewas(request: NextRequest, dataset: Dataset) {
  const parsed = parsePhewasExportRequest(new URL(request.url));
  if (!parsed.ok) return exportErrorResponse("invalid_request", 400);
  const state = parsed.value;
  if (!datasetCapabilities(dataset).exports.phewasRows || state.scope !== "source_rows") return exportErrorResponse("source_unavailable", 422);
  if (!state.snapshotId) return exportErrorResponse("snapshot_required", 409);
  return withDatasetData(dataset, ["variant", state.variant.variantId], async () => {
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    const identity = state.variant;
    const source = await variantPhewasSource(identity.chrom, identity.pos, identity.ref, identity.alt, { signal: request.signal });
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    if (source.status !== "ready") return exportErrorResponse(source.status === "source_invalid" ? "source_invalid" : "source_unavailable", 422);
    const snapshot = phewasResultSnapshot(dataset, source);
    const release = await getPhewasReleaseMetadata(dataset);
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    const conflict = mismatch(state, { releaseId: release.releaseId, snapshotId: snapshot.snapshotId });
    if (conflict) return conflict;
    let family;
    let visualization;
    try {
      family = buildPhewasExactFamily(source.rows, source.ancestries.map((group) => group.id));
      visualization = buildPhewasMetadata(family, { ...release, snapshotId: snapshot.snapshotId, releaseKind: snapshot.releaseKind, sources: snapshot.sources }, createAncestryLookup(source.ancestries), dataset);
    } catch {
      return exportErrorResponse("source_invalid", 422);
    }
    const rows = buildPhewasExportRowSet(family.hypotheses, release.releaseId, "source_rows", identity).rows;
    const metadata = createExportMetadata({ format: state.format, releaseId: release.releaseId, normalizedState: { variant: identity.variantId }, visualization,
      content: { scope: "source_rows", rowCount: rows.length, truncated: false, parts: [{ name: "supplied_hypothesis_family", scope: "source_rows", rowCount: rows.length }] },
      scientificParameters: { hypothesisFamily: "supplied non-null phenotype results; thresholds use each group's supplied family", missingResultPolicy: "no result supplied", groupsOverlap: dataset.publicApi === "pheweb2",
        panels: family.panels.map((panel) => ({ ancestry: panel.ancestry, denominator: panel.denominator, threshold: panel.threshold })) as JsonValue },
    });
    return respond(request, { format: state.format, stem: `${exportFilenamePart(identity.variantId)}-phewas-all`, metadata, rows,
      columns: PHEWAS_EXPORT_COLUMNS, limit: phewasExportLimit(source.ancestries.length) });
  }, { signal: request.signal });
}

/** Public-only entry point. Dataset identity is supplied by the allowlisted dispatcher. */
export async function handlePublicExport(request: NextRequest, dataset: Dataset, family: Family): Promise<Response> {
  if (!exportsEnabled()) return exportErrorResponse("exports_disabled", 404);
  if (dataset.source !== "public") return exportErrorResponse("invalid_request", 400);
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  try {
    const response = await raceAbort(({ phenotype, region, phewas }[family])(request, dataset), request.signal);
    return request.signal.aborted ? exportErrorResponse("cancelled", 499) : response;
  } catch (error) {
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    if (error instanceof InvalidPublicData) return exportErrorResponse("source_invalid", 422);
    if (error instanceof PublicSourceError && error.reason === "not_found") {
      return Response.json(
        { schemaVersion: "visualization-export-v1", status: "error", code: "result_not_found" },
        { status: 404, headers: { ...PRIVATE_NO_STORE, "X-Content-Type-Options": "nosniff" } },
      );
    }
    if (error instanceof PublicSourceError) return exportErrorResponse("source_unavailable", 503);
    console.error("[public-export] result export failed", error);
    return exportErrorResponse("unknown_failure", 500);
  }
}
