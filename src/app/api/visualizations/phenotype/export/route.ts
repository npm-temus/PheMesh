import { captureProvenance } from "@/lib/pheweb/provenance";
import { type Dataset } from "@/lib/datasets";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { filteredResultSnapshot } from "@/lib/pheweb/result-snapshots";
import type { NextRequest } from "next/server";
import { createExportMetadata, type ExportMetadata } from "@/features/visualizations-next/export-metadata";
import {
  EXPORT_LIMITS,
  parsePhenotypeExportRequest,
  type PhenotypeExportRequest,
} from "@/features/visualizations-next/export/contracts";
import {
  SCIENTIFIC_EXPORT_METADATA_COLUMNS,
  buildDataExportResponse,
  exportErrorResponse,
  exportFilenamePart,
  snapshotConflict,
} from "@/features/visualizations-next/export/server-response";
import {
  MANHATTAN_POINT_EXPORT_COLUMNS,
  buildDensityBinExportRowSet,
  buildManhattanPointExportRowSet,
  buildQqExportRowSet,
  type ManhattanPointExportInput,
} from "@/features/visualizations-next/export/payload-row-sets";
import { summarizeManhattanSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import {
  filteredMetadata,
  classifyPhenotypeSourceError,
  manhattanMetadata,
  qqMetadata,
} from "@/features/visualizations-next/phenotype/server";
import { PEAK_PVAL_THRESHOLD, PEAK_SPRAWL_DIST } from "@/lib/constants";
import { exportsEnabled } from "@/lib/exports-enabled";
import { filteredManhattanSource, qqSource } from "@/lib/pheweb/plots";
import { getReleaseId } from "@/lib/pheweb/queries";
import type { DensityBin, QqPoint, QqStratum } from "@/lib/plots/types";
import { P_VALUE_FLOOR_Q, type ManhattanSourceDto } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import type { QqSourceDto, QqSourcePoint } from "@/features/visualizations-next/phenotype/qq/contracts";
import { isAtPValueFloor } from "@/lib/pvalues";

type ExportPayload = Readonly<{
  metadata: ExportMetadata;
  columns: readonly string[];
  rows: readonly Readonly<Record<string, string | number | boolean | null>>[];
  rowPrefix: Readonly<Record<string, string | number | boolean | null>>;
  filenameStem: string;
  rowLimit: number;
  byteLimit: number;
}>;

function commonMetadataColumns(columns: readonly string[]): readonly string[] {
  return [...SCIENTIFIC_EXPORT_METADATA_COLUMNS, ...columns];
}

/**
 * The export row builders speak the ARTIFACT vocabulary (snake_case), while the
 * scan-backed sources speak the DTO's (camelCase). These three adapters are the
 * only place the two meet, so the export payload's column names stay exactly
 * what they were when the artifacts existed.
 */
function* retainedManhattanPoints(
  source: ManhattanSourceDto,
): Generator<ManhattanPointExportInput, void, void> {
  for (const list of [source.peaks, source.unbinned]) {
    for (const point of list) {
      yield {
        variant_id: point.variantId,
        chrom: point.chrom,
        pos: point.pos,
        ref: point.ref,
        alt: point.alt,
        pval: point.pval,
        neg_log10_p: point.q,
        pval_at_floor: isAtPValueFloor(point.pval, point.q, P_VALUE_FLOOR_Q),
        beta: point.beta,
        se: point.se,
        af: point.af,
        maf: point.maf,
        rsids: point.rsids.join(";"),
        gene_name: point.geneName,
        nearest_genes: point.nearestGenes.join(";"),
        consequence: point.consequence,
        is_peak: point.isPeak,
        num_significant_in_peak: point.significantInPeak,
      };
    }
  }
}

function* densityBinsForExport(source: ManhattanSourceDto): Generator<DensityBin, void, void> {
  for (let i = 0; i < source.densityBins.length; i += 1) {
    const bin = source.densityBins[i];
    yield {
      chrom: bin.chrom,
      start: bin.start,
      end: bin.end,
      q_min: bin.qMin,
      q_max: bin.qMax,
      count: bin.count,
    };
  }
}

function qqSeriesForExport(source: QqSourceDto): { overall: readonly QqPoint[]; strata: readonly QqStratum[] } {
  const points = (list: readonly QqSourcePoint[]): QqPoint[] => list.map((p) => ({
    association_id: p.associationId,
    rank: p.rank,
    pval: p.pval,
    expected_q: p.expectedQ,
    observed_q: p.observedQ,
    lower_q: p.lowerQ,
    upper_q: p.upperQ,
  }));
  return {
    overall: points(source.overall.points),
    strata: source.strata.map((stratum) => ({
      min: stratum.min,
      max: stratum.max,
      include_max: stratum.includeMax,
      count: stratum.count,
      points: points(stratum.points),
    })),
  };
}

async function manhattanPayload(
  state: PhenotypeExportRequest,
  releaseId: string,
  dataset: Dataset,
  signal?: AbortSignal,
): Promise<ExportPayload | null> {
  if (!state.ancestry) return null;
  /* The unfiltered Manhattan IS the `all:all` preset -- the two artifacts were
     byte-identical, and they are now literally the same call. */
  const filtered = await filteredManhattanSource(state.trait, state.ancestry, "all:all", "all", { signal });
  if (!filtered || filtered.manhattan.releaseId !== releaseId) return null;
  const source = filtered.manhattan;
  const summary = summarizeManhattanSource(source);
  const baseVisualization = manhattanMetadata(source, summary.pointCount, summary.pValueFloorActive, dataset);
  const snapshot = filteredResultSnapshot(dataset, filtered);
  const visualization = { ...baseVisualization, provenance: { ...baseVisualization.provenance, datasetId: dataset.id, snapshotId: snapshot.snapshotId, releaseKind: snapshot.releaseKind, sources: snapshot.sources } };
  const rowSet = state.scope === "displayed_subset"
    ? buildManhattanPointExportRowSet(
        retainedManhattanPoints(source),
        releaseId,
        "displayed_subset",
      )
    : buildDensityBinExportRowSet(densityBinsForExport(source), releaseId, "aggregate_bins");
  const partName = state.scope === "displayed_subset" ? "retained_points" : "density_bins";
  const metadata = createExportMetadata({
    format: state.format,
    releaseId,
    normalizedState: { trait: state.trait, ancestry: state.ancestry },
    visualization,
    content: {
      scope: state.scope,
      rowCount: rowSet.rows.length,
      truncated: false,
      rowLimit: EXPORT_LIMITS.phenotype.rows,
      byteLimit: EXPORT_LIMITS.phenotype.bytes,
      parts: [{ name: partName, scope: state.scope, rowCount: rowSet.rows.length }],
    },
    scientificParameters: {
      positionBinBp: source.parameters.positionBinBp,
      qBuckets: source.parameters.qBuckets.map((bucket) => ({ ...bucket })),
      peakAlgorithmVersion: source.parameters.peakAlgorithmVersion,
      peakCandidatePValue: PEAK_PVAL_THRESHOLD,
      candidateJoinDistanceBp: PEAK_SPRAWL_DIST,
      nullPValuePolicy: "not present in the validated artifact population",
      retainedPointRule: visualization.aggregation.retainedPointRule,
    },
  });
  const columns = state.scope === "displayed_subset"
    ? MANHATTAN_POINT_EXPORT_COLUMNS
    : ["chrom", "start", "end", "q_min", "q_max", "count"];
  return {
    metadata,
    columns: commonMetadataColumns(["trait", "ancestry", ...columns]),
    rows: rowSet.rows,
    rowPrefix: { ...rowSet.rowPrefix, trait: state.trait, ancestry: state.ancestry },
    filenameStem: `${exportFilenamePart(state.trait)}-${exportFilenamePart(state.ancestry)}-manhattan-${state.scope}`,
    rowLimit: EXPORT_LIMITS.phenotype.rows,
    byteLimit: EXPORT_LIMITS.phenotype.bytes,
  };
}

async function filteredPayload(
  state: PhenotypeExportRequest,
  releaseId: string,
  dataset: Dataset,
  signal?: AbortSignal,
): Promise<ExportPayload | null> {
  if (!state.ancestry || !state.filterPreset) return null;
  const consequenceCategory = state.consequenceCategory ?? "all";
  let source;
  try {
    source = await filteredManhattanSource(state.trait, state.ancestry, state.filterPreset, consequenceCategory, { signal });
  } catch (error) {
    if (classifyPhenotypeSourceError(error) === "source_not_supplied") return null;
    throw error;
  }
  if (!source || source.manhattan.releaseId !== releaseId) return null;
  if (consequenceCategory !== "all" && !source.filter.consequenceAvailable) return null;
  if (source.filter.consequenceCategory !== consequenceCategory || source.filter.preset !== state.filterPreset) {
    throw new TypeError("Filtered export source does not match the requested filters");
  }
  const summary = summarizeManhattanSource(source.manhattan);
  const visualization = filteredMetadata(source, summary.pointCount, summary.pValueFloorActive, dataset);
  const rowSet = state.scope === "displayed_subset"
    ? buildManhattanPointExportRowSet(
        retainedManhattanPoints(source.manhattan),
        releaseId,
        "displayed_subset",
      )
    : buildDensityBinExportRowSet(densityBinsForExport(source.manhattan), releaseId, "aggregate_bins");
  const metadata = createExportMetadata({
    format: state.format,
    releaseId,
    normalizedState: { trait: state.trait, ancestry: state.ancestry, afFilterPreset: state.filterPreset, csq: consequenceCategory },
    visualization,
    content: {
      scope: state.scope,
      rowCount: rowSet.rows.length,
      truncated: false,
      rowLimit: EXPORT_LIMITS.phenotype.rows,
      byteLimit: EXPORT_LIMITS.phenotype.bytes,
      parts: [{
        name: state.scope === "displayed_subset" ? "retained_points" : "density_bins",
        scope: state.scope,
        rowCount: rowSet.rows.length,
      }],
    },
    scientificParameters: {
      frequencyBasis: "source_af",
      preset: source.filter.preset,
      consequenceCategory,
      consequenceAvailable: source.filter.consequenceAvailable,
      variantClass: source.filter.variantClass,
      afBand: { ...source.filter.afBand },
      nullAfPolicy: source.filter.nullAfPolicy,
      counts: { ...source.filter.counts },
      positionBinBp: source.manhattan.parameters.positionBinBp,
      qBuckets: source.manhattan.parameters.qBuckets.map((bucket) => ({ ...bucket })),
      peakCandidatePValue: PEAK_PVAL_THRESHOLD,
      candidateJoinDistanceBp: PEAK_SPRAWL_DIST,
      retainedPointRule: visualization.aggregation.retainedPointRule,
    },
  });
  const columns = state.scope === "displayed_subset"
    ? MANHATTAN_POINT_EXPORT_COLUMNS
    : ["chrom", "start", "end", "q_min", "q_max", "count"];
  return {
    metadata,
    columns: commonMetadataColumns(["trait", "ancestry", ...columns]),
    rows: rowSet.rows,
    rowPrefix: { ...rowSet.rowPrefix, trait: state.trait, ancestry: state.ancestry },
    filenameStem: `${exportFilenamePart(state.trait)}-${exportFilenamePart(state.ancestry)}-filtered-${exportFilenamePart(state.filterPreset)}${consequenceCategory === "all" ? "" : `-${consequenceCategory}`}-${state.scope}`,
    rowLimit: EXPORT_LIMITS.phenotype.rows,
    byteLimit: EXPORT_LIMITS.phenotype.bytes,
  };
}

async function qqPayload(
  state: PhenotypeExportRequest,
  releaseId: string,
  dataset: Dataset,
  signal?: AbortSignal,
): Promise<ExportPayload | null> {
  if (!state.ancestry) return null;
  const source = await qqSource(state.trait, state.ancestry, { signal });
  if (!source || source.releaseId !== releaseId) return null;
  if (source.overall.points.length === 0) throw new TypeError("QQ source must supply all-MAF points");
  const visualization = qqMetadata(source, dataset);
  const qqExport = qqSeriesForExport(source);
  const rowSet = buildQqExportRowSet(qqExport.overall, qqExport.strata, releaseId);
  const metadata = createExportMetadata({
    format: state.format,
    releaseId,
    normalizedState: { trait: state.trait, ancestry: state.ancestry },
    visualization,
    content: {
      scope: "displayed_subset",
      rowCount: rowSet.rows.length,
      truncated: false,
      rowLimit: EXPORT_LIMITS.phenotype.rows,
      byteLimit: EXPORT_LIMITS.phenotype.bytes,
      parts: [{ name: "supplied_rank_rows", scope: "displayed_subset", rowCount: rowSet.rows.length }],
    },
    scientificParameters: {
      confidence: source.confidence,
      algorithmVersion: source.algorithmVersion,
      overallCount: source.overall.count,
      strata: source.strata.map((stratum) => ({
        min: stratum.min, max: stratum.max, includeMax: stratum.includeMax, count: stratum.count,
      })),
      lambda: { ...source.lambda },
      suppliedRankRule: visualization.aggregation.retainedPointRule,
    },
  });
  return {
    metadata,
    columns: commonMetadataColumns(["trait", "ancestry", "stratum", "rank", "pval", "expected_q", "observed_q", "lower_q", "upper_q"]),
    rows: rowSet.rows,
    rowPrefix: { ...rowSet.rowPrefix, trait: state.trait, ancestry: state.ancestry },
    filenameStem: `${exportFilenamePart(state.trait)}-${exportFilenamePart(state.ancestry)}-qq-displayed-subset`,
    rowLimit: EXPORT_LIMITS.phenotype.rows,
    byteLimit: EXPORT_LIMITS.phenotype.bytes,
  };
}

async function payloadFor(
  state: PhenotypeExportRequest,
  releaseId: string,
  dataset: Dataset,
  signal?: AbortSignal,
): Promise<ExportPayload | null> {
  switch (state.family) {
    case "manhattan": return manhattanPayload(state, releaseId, dataset, signal);
    case "filtered-manhattan": return filteredPayload(state, releaseId, dataset, signal);
    case "qq": return qqPayload(state, releaseId, dataset, signal);
    /* Not supplied, and a PheWeb output tree cannot supply them: a trait-value
       distribution is a histogram of participant-level phenotype values, and a
       genetic-correlation (rg) matrix comes from a separate LDSC or HDL analysis.
       Both families stay in the export contract on purpose -- "we do not have
       this" is a different answer from "this endpoint does not exist" -- so a
       valid request for either is answered 422 `source_unavailable` below. */
    case "distribution":
    case "genetic-correlations":
      return null;
  }
}

async function loadPhenotypeExportResponse(request: Request): Promise<Response> {
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  const parsed = parsePhenotypeExportRequest(new URL(request.url));
  if (!parsed.ok) return exportErrorResponse("invalid_request", 400);
  if ((parsed.value.family === "manhattan" || parsed.value.family === "filtered-manhattan") && parsed.value.scope === "source_rows") return exportErrorResponse("invalid_request", 400);
  let releaseId: string;
  try {
    releaseId = getReleaseId();
  } catch {
    return exportErrorResponse("source_unavailable", 503);
  }
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  if (releaseId !== parsed.value.releaseId) return exportErrorResponse("release_mismatch", 409);
  let payload: ExportPayload | null;
  try {
    const dataset = getLocalDataset();
    payload = await payloadFor(parsed.value, releaseId, dataset, request.signal);
  } catch (error) {
    if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
    const code = classifyPhenotypeSourceError(error);
    if (code === "query_busy") return exportErrorResponse("query_busy", 503);
    if (code === "query_timeout") return exportErrorResponse("query_timeout", 504);
    if (code === "source_invalid") return exportErrorResponse("source_invalid", 422);
    if (code === "no_valid_release") return exportErrorResponse("source_unavailable", 503);
    if (code === "release_object_missing") return exportErrorResponse("source_unavailable", 404);
    if (code === "series_missing" || code === "source_not_supplied") return exportErrorResponse("source_unavailable", 422);
    return request.signal.aborted
      ? exportErrorResponse("cancelled", 499)
      : exportErrorResponse("unknown_failure", 500);
  }
  if (request.signal.aborted) return exportErrorResponse("cancelled", 499);
  if (!payload) return exportErrorResponse("source_unavailable", 422);
  if (parsed.value.family === "manhattan" || parsed.value.family === "filtered-manhattan") {
    const conflict = snapshotConflict(parsed.value.snapshotId, payload.metadata.visualization.provenance.snapshotId);
    if (conflict) return conflict;
  } else if (parsed.value.family === "qq" && parsed.value.snapshotId !== undefined) {
    const conflict = snapshotConflict(parsed.value.snapshotId, payload.metadata.visualization.provenance.snapshotId);
    if (conflict) return conflict;
  }
  return buildDataExportResponse({
    format: parsed.value.format,
    filename: `${payload.filenameStem}.${parsed.value.format}`,
    metadata: payload.metadata,
    columns: payload.columns,
    rows: payload.rows,
    rowPrefix: payload.rowPrefix,
    rowLimit: payload.rowLimit,
    byteLimit: payload.byteLimit,
    signal: request.signal,
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  // First, ahead of every read: with EXPORTS_ENABLED=false the buttons
  // are gone and this must not be a way around that.
  if (!exportsEnabled()) return exportErrorResponse("exports_disabled", 404);
  return captureProvenance(() => loadPhenotypeExportResponse(request));
}
