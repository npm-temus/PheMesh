import type { CapabilityResult } from "@/features/visualizations-next/contracts";
import { createExportMetadata } from "@/features/visualizations-next/export-metadata";
import {
  canvasPngExportAction,
  phenotypeDataExportDefinitions,
  routeExportActions,
  type ToolbarExportAction,
} from "@/features/visualizations-next/export/toolbar-actions";
import { boundExportFilenameStem, exportFilenamePart } from "@/features/visualizations-next/export/filename";
import type { FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { afFilterPresetById } from "@/lib/association-filters/presets";
import { CONSEQUENCE_CATEGORY_LABELS } from "@/lib/consequences";
import { PEAK_PVAL_THRESHOLD, PEAK_SPRAWL_DIST, type Ancestry } from "@/lib/constants";
import type { Dataset } from "@/lib/datasets";

/** The preset as a reader reads it: "SNVs · All consequences · 0.01 ≤ AF < 0.05". */
export function filteredPresetLabel(filter: FilteredWorkspaceData["filter"]): string {
  const preset = afFilterPresetById(filter.preset);
  return `${preset.variantClass === "all" ? "All variant classes" : preset.variantClass === "snv" ? "SNVs" : "Indels"} · ${filter.consequenceCategory === "all" ? "All consequences" : CONSEQUENCE_CATEGORY_LABELS[filter.consequenceCategory]} · ${preset.afBand === "all" ? "all allele frequencies" : preset.afLabel}`;
}

/**
 * The filtered Manhattan's downloads: a 2x PNG of the chart plus the data files.
 *
 * Shared by every surface that offers them, so the PNG's provenance (preset,
 * consequence, AF band, counts, visible window) is described the same way
 * wherever it is exported from.
 *
 * `visibleWindow` is what the canvas currently shows: the PNG rasterises
 * whatever the canvas and its overlay display, so without it the image of a
 * single locus would carry provenance claiming the whole genome.
 */
export function filteredExportActions(input: {
  dataset?: Dataset;
  result: Extract<CapabilityResult<FilteredWorkspaceData>, { status: "ready" }>;
  ancestryLabel: string;
  exportRootId: string;
  selectedId: string | null;
  visibleWindow: string;
  /**
   * The size of the drawing the PNG captures, when it is not the model's own
   * 1200 x 520 frame. The SVG's viewBox must equal this exactly, or the export
   * is refused: a plot that lays itself out to its container states its real size.
   */
  render?: Readonly<{ width: number; height: number }>;
}): readonly ToolbarExportAction[] {
  const { result, ancestryLabel, exportRootId, selectedId, visibleWindow } = input;
  const { model, filter } = result.data;
  const filterLabel = filteredPresetLabel(filter);
  const counts = filter.counts;
  const imageMetadata = createExportMetadata({
    format: "png",
    releaseId: result.metadata.provenance.releaseId,
    normalizedState: {
      trait: model.trait,
      ancestry: model.ancestry,
      afFilterPreset: filter.preset,
      csq: filter.consequenceCategory,
      focus: selectedId,
    },
    visualization: result.metadata,
    content: {
      scope: "displayed_subset",
      rowCount: model.points.length,
      truncated: false,
      parts: [
        { name: "retained_points", scope: "displayed_subset", rowCount: model.points.length },
        /* `densityCellCount`, not `densityCells.length`: `buildManhattanModel` leaves that
           array empty (the layer travels only as `densityPacked`), so reading its
           length here would report 0 aggregated bins over a plot showing tens of
           thousands. Not `countReconciliation.density` either -- that is the
           summed record total, roughly two orders of magnitude larger than the
           bin count, and substituting it would overstate the provenance. */
        { name: filter.publicSummary ? "source_summary_ranges" : "aggregate_bins", scope: filter.publicSummary ? "source_rows" : "aggregate_bins", rowCount: filter.publicSummary ? (model.summaryBins ?? []).reduce((total, bin) => total + bin.values.length + bin.extents.length, 0) : model.densityCellCount },
      ],
    },
    scientificParameters: {
      frequencyBasis: "source_af",
      preset: filter.preset,
      variantClass: filter.variantClass,
      consequenceCategory: filter.consequenceCategory,
      consequenceAvailable: filter.consequenceAvailable,
      afBand: { ...filter.afBand },
      nullAfPolicy: filter.nullAfPolicy,
      counts: { ...counts },
      visibleWindow,
      positionBinBp: filter.publicSummary ? null : model.parameters.positionBinBp,
      qBuckets: filter.publicSummary ? null : model.parameters.qBuckets.map((bucket) => ({ ...bucket })),
      peakAlgorithmVersion: model.parameters.peakAlgorithmVersion,
      peakCandidatePValue: PEAK_PVAL_THRESHOLD,
      candidateJoinDistanceBp: filter.publicSummary ? null : PEAK_SPRAWL_DIST,
      exportTitle: filter.publicSummary ? `Public Manhattan summary for ${model.trait}, ${ancestryLabel}` : `Exact filtered Manhattan for ${model.trait}, ${ancestryLabel} · ${filterLabel}`,
      legendRows: filter.publicSummary
        ? [
            { symbol: "●", text: "Circle: individually reported association variant" },
            { symbol: "│", text: "Vertical ranges and dots: source-reported precomputed summary bins (counts not supplied)" },
          ]
        : [
            { symbol: "●", text: "Circle: exact retained filtered association variant" },
            { symbol: "■", text: "Shaded tiles: position × significance aggregate density bins" },
          ],
      coverage: filter.publicSummary ? "reported points and summary ranges; total tested count not supplied" : "full supplied association series",
      retainedPointRule: result.metadata.aggregation.retainedPointRule,
    },
    render: { width: input.render?.width ?? model.frame.width, height: input.render?.height ?? model.frame.height, scale: 2, devicePixelRatio: 1 },
  });
  const traitPart = exportFilenamePart(model.trait);
  const ancestryPart = exportFilenamePart(model.ancestry);
  const pngStem = filter.publicSummary
    ? boundExportFilenameStem(`${traitPart}-${ancestryPart}-public-summary-2x`)
    : boundExportFilenameStem(
        `${traitPart}-${ancestryPart}-filtered-${exportFilenamePart(filter.preset)}${filter.consequenceCategory === "all" ? "" : `-${filter.consequenceCategory}`}-2x`,
      );
  return [
    canvasPngExportAction({
      label: "Chart PNG (2×)", rootId: exportRootId,
      metadata: imageMetadata,
      filename: `${pngStem}.png`,
      scale: 2,
    }),
    ...routeExportActions(phenotypeDataExportDefinitions({
      dataset: input.dataset,
      snapshotId: result.metadata.provenance.snapshotId,
      family: "filtered-manhattan",
      releaseId: result.metadata.provenance.releaseId,
      trait: model.trait,
      ancestry: model.ancestry as Ancestry,
      afFilterPreset: filter.preset,
      consequenceCategory: filter.consequenceCategory,
    })),
  ];
}
