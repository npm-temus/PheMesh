import { saveFile } from "@/features/phenotype-page/loci-export";
import {
  getSeUnavailableReason,
  isValidSe,
  type SeUnavailableReason,
} from "@/features/top-hits/model";
import {
  assertDelimitedColumns,
  formatDelimitedRecord,
  sanitizeDelimitedRecord,
  type DelimitedCell,
} from "@/features/visualizations-next/export/delimited";
import { safeFilenameSegment } from "@/features/visualizations-next/export/filename";
import { GENOME_WIDE_SIG, TOP_HITS_PVAL_CUTOFF } from "@/lib/constants";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { PhewebTopHit } from "@/lib/pheweb/catalog";
import type { ReleaseKind } from "@/lib/pheweb/provenance";
import { isPValueUnderflow } from "@/lib/pvalues";

export { saveFile };

export type TopHitsExportFormat = "tsv" | "csv" | "json";
export type TopHitsExportScope = "filtered" | "all";
export type TopHitsExportCompleteness =
  | "complete_supplied_list"
  | "capped"
  | "filtered_subset"
  | "filtered_from_capped";

export type TopHitsExportContext = Readonly<{
  datasetId: string;
  releaseId: string;
  releaseKind: ReleaseKind;
  genomeBuild: GenomeBuild | null;
  rowsLoaded: number;
  totalLoci: number;
  scope: TopHitsExportScope;
  filterSummary: string | null;
  /**
   * Whether the full loaded dataset supplies valid standard errors (`summary.hasValidSe`).
   * Defaults to checking `hits` directly so filtered subsets of underflow rows keep accurate classification.
   */
  hasValidSe?: boolean;
}>;

export type TopHitsExportMetadataFile = Readonly<{
  filename: string;
  mime: string;
  text: string;
}>;

export type TopHitsExportFile = Readonly<{
  filename: string;
  mime: string;
  text: string;
  metadataFile?: TopHitsExportMetadataFile;
}>;

export const TOP_HITS_EXPORT_COLUMNS = [
  "variant_id",
  "chrom",
  "pos",
  "ref",
  "alt",
  "rsids",
  "nearest_genes",
  "trait",
  "trait_label",
  "category",
  "ancestry",
  "pval",
  "pval_at_floor",
  "beta",
  "se",
  "se_unavailable_reason",
  "af",
  "maf",
  "sig_in_locus",
] as const;

export type TopHitsExportColumn = (typeof TOP_HITS_EXPORT_COLUMNS)[number];

/** The encoder throws on NaN/Infinity; non-finite numbers become blank/null cells. */
const finite = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null;

function rowOf(hit: PhewebTopHit, expectSe: boolean): Record<TopHitsExportColumn, DelimitedCell> {
  const pvalAtFloor = Number.isFinite(hit.pval) && isPValueUnderflow(hit.pval);
  const seUnavailableReason: SeUnavailableReason = getSeUnavailableReason(hit.se, hit.pval, {
    expectSe,
    beta: hit.beta,
  });
  return {
    variant_id: hit.variantId,
    chrom: hit.chrom,
    pos: finite(hit.pos),
    ref: hit.ref,
    alt: hit.alt,
    rsids: hit.rsids.join(";"),
    nearest_genes: hit.nearestGenes.join(";"),
    trait: hit.trait,
    trait_label: hit.traitLabel,
    category: hit.category,
    ancestry: hit.ancestry,
    pval: finite(hit.pval),
    pval_at_floor: pvalAtFloor,
    beta: finite(hit.beta),
    // Statistically impossible SE <= 0 (e.g. SAIGE underflow) is never exported as 0.
    se: isValidSe(hit.se) ? hit.se : null,
    se_unavailable_reason: seUnavailableReason,
    af: finite(hit.af),
    maf: finite(hit.maf),
    sig_in_locus: finite(hit.numSignificantInPeak),
  };
}

function completenessOf(
  rowsExported: number,
  context: TopHitsExportContext,
): TopHitsExportCompleteness {
  const capped = context.rowsLoaded < context.totalLoci;
  const isFiltered =
    context.scope === "filtered" &&
    (context.filterSummary !== null || rowsExported < context.rowsLoaded);
  if (isFiltered) {
    return capped ? "filtered_from_capped" : "filtered_subset";
  }
  return capped ? "capped" : "complete_supplied_list";
}

function topHitsExportMeta(hits: readonly PhewebTopHit[], context: TopHitsExportContext) {
  const datasetPart = safeFilenameSegment(context.datasetId, "dataset", 64);
  const stem =
    context.scope === "filtered"
      ? `${datasetPart}-top-hits-filtered`
      : `${datasetPart}-top-hits`;
  const completeness = completenessOf(hits.length, context);
  const provenance = {
    dataset_id: context.datasetId,
    release_id: context.releaseId,
    release_kind: context.releaseKind,
    genome_build: context.genomeBuild,
    completeness,
    export_scope: context.scope,
    rows_exported: hits.length,
    rows_loaded: context.rowsLoaded,
    total_loci: context.totalLoci,
    filter_summary: context.filterSummary,
  };
  const manifest = {
    schema_version: "top-hits-export-v1",
    ...provenance,
    thresholds: {
      genome_wide: GENOME_WIDE_SIG,
      top_hits: TOP_HITS_PVAL_CUTOFF,
    },
  };
  return { stem, provenance, manifest };
}

/** Standalone JSON provenance manifest for delimited Top Hits exports. */
export function buildTopHitsProvenanceExport(
  hits: readonly PhewebTopHit[],
  context: TopHitsExportContext,
): TopHitsExportMetadataFile {
  const { stem, manifest } = topHitsExportMeta(hits, context);
  return {
    filename: `${stem}.metadata.json`,
    mime: "application/json",
    text: JSON.stringify(manifest, null, 2),
  };
}

/**
 * Build a downloadable TSV, CSV, or JSON export of Top Hits with provenance metadata.
 *
 * Delimited formats use the shared formula-injection-safe RFC 4180 encoder with
 * CRLF line endings and leading BOM stripping, plus a matching `.metadata.json` manifest.
 */
export function buildTopHitsExport(
  format: TopHitsExportFormat,
  hits: readonly PhewebTopHit[],
  context: TopHitsExportContext,
): TopHitsExportFile {
  const { stem, provenance, manifest } = topHitsExportMeta(hits, context);
  const expectSe = context.hasValidSe ?? hits.some((hit) => isValidSe(hit.se));
  if (format === "json") {
    const body = {
      ...manifest,
      note: "A pval of 0 indicates p-value underflow (< 1e-300), marked by pval_at_floor. Standard errors <= 0 or omitted on underflowed p-values are exported as null with se_unavailable_reason.",
      rows: hits.map((hit) => {
        const row = rowOf(hit, expectSe);
        return Object.fromEntries(TOP_HITS_EXPORT_COLUMNS.map((key) => [key, row[key]]));
      }),
    };
    return {
      filename: `${stem}.json`,
      mime: "application/json",
      text: JSON.stringify(body, null, 1),
    };
  }

  const delimiter = format === "csv" ? "," : "\t";
  const columns = [...TOP_HITS_EXPORT_COLUMNS, ...Object.keys(provenance)];
  assertDelimitedColumns(columns);
  const records = [
    formatDelimitedRecord(columns, null, delimiter),
    ...hits.map((hit) =>
      formatDelimitedRecord(
        columns,
        sanitizeDelimitedRecord({ ...rowOf(hit, expectSe), ...provenance }),
        delimiter,
      ),
    ),
  ];
  return {
    filename: `${stem}.${format}`,
    mime: format === "csv" ? "text/csv" : "text/tab-separated-values",
    text: records.join(""),
    metadataFile: buildTopHitsProvenanceExport(hits, context),
  };
}
