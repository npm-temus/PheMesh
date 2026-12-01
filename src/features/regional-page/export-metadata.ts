import { datasetSourceVersion, requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { LD_POPULATION_LABEL, type LdPopulation, type RegionWindow } from "@/features/regional-page/contracts";
import { P_VALUE_FLOOR, type VisualizationMetadata, type ProvenanceMetadata } from "@/features/visualizations-next/contracts";
import { createExportMetadata, type ExportMetadata } from "@/features/visualizations-next/export-metadata";
import { LD_BINS, LD_NO_DATA_COLOR, LD_REFERENCE_COLOR } from "@/features/regional-page/ld";
import { PORTAL_SOURCE_LABEL } from "@/features/regional-page/sources";
import { GENOME_WIDE_SIG, type Ancestry } from "@/lib/constants";
import { type Dataset } from "@/lib/datasets";
import { datasetCapabilities } from "@/lib/dataset-capabilities";

/**
 * Which view of the window a file describes, as the transform version its provenance
 * names. The picture is a different thing from the legacy region table (LD colouring, a
 * recombination curve, tracks), so a provenance string that named the table's version
 * would misdescribe it; the data files keep the version they have always stated.
 */
const TRANSFORM_VERSION = {
  image: "regional-locuszoom-v1",
  rows: "exact-linear-region-v1",
} as const;

/**
 * The provenance block every regional export states, a picture or a data file: the
 * release and series, how many variants the window holds and what the threshold and
 * the p-value floor mean. One builder, so a PNG and a CSV of the same window cannot
 * disagree about anything but the view they came from.
 */
export function regionalVisualization(input: Readonly<{
  dataset: Dataset;
  releaseId: string;
  snapshotId?: string;
  releaseKind?: ProvenanceMetadata["releaseKind"];
  sources?: ProvenanceMetadata["sources"];
  ancestry: Ancestry;
  count: number;
  pFloorActive: boolean;
  view: keyof typeof TRANSFORM_VERSION;
}>): VisualizationMetadata {
  const supplied = input.dataset.source === "public";
  return {
    family: "regional",
    provenance: {
      releaseId: input.releaseId,
      datasetId: input.dataset.id,
      // Absent snapshot fields are dropped where every export normalizes this block.
      snapshotId: input.snapshotId,
      releaseKind: input.releaseKind,
      sources: input.sources,
      sourceVersion: datasetSourceVersion(input.dataset),
      transformVersions: { regionalAssociation: TRANSFORM_VERSION[input.view] },
      genomeBuild: { value: requireGenomeBuild(input.dataset.genomeBuild), attestation: "configured_unattested" },
      ancestry: input.ancestry,
      cohort: input.dataset.name,
    },
    counts: { tested: supplied ? null : input.count, eligible: supplied ? null : input.count, included: input.count, displayed: input.count, aggregated: 0 },
    thresholds: [{
      id: "genome-wide",
      label: "Genome-wide significance",
      pValue: GENOME_WIDE_SIG,
      boundary: "<=",
      method: "fixed genome-wide convention",
      alpha: null,
      denominator: null,
      family: supplied ? "source-supplied association variants in the requested region" : "all exact association variants in the requested region",
    }],
    aggregation: { kind: "none", dimensions: [], retainedPointRule: null },
    pValueFloor: P_VALUE_FLOOR,
    warnings: input.pFloorActive
      ? [{ code: "p_value_floor", message: "At least one supplied p-value is plotted at or below the representable floor." }]
      : [],
  };
}

/**
 * The provenance an exported regional image carries: which release, series and
 * window it is, how many variants it draws, what its colours mean and where each
 * layer came from. The same metadata record every other image export carries, so
 * a PNG downloaded from here states itself the way one from the Manhattan does.
 */
export function regionalImageMetadata(input: Readonly<{
  dataset: Dataset;
  /** `png` is the 2x raster; `svg` is the vector file. */
  format?: "png" | "svg";
  releaseId: string;
  snapshotId?: string;
  releaseKind?: ProvenanceMetadata["releaseKind"];
  sources?: ProvenanceMetadata["sources"];
  trait: string;
  ancestry: Ancestry;
  window: RegionWindow;
  count: number;
  pFloorActive: boolean;
  /** `chrom:pos:ref:alt`, or null when no variant was the reference. */
  reference: string | null;
  /** Whether the reference variant falls inside `window` and is drawn as ◆. Defaults to true when `reference` is non-null. */
  referenceInView?: boolean;
  /** True when the reference is outside `window` and only a subset of visible rows have mapped r² values. */
  partialLdCoverage?: boolean;
  population: LdPopulation;
  /** The panel r² came from, or null when the image has no LD colouring. */
  ldPanel: string | null;
  geneSource: string | null;
  render: Readonly<{ width: number; height: number; devicePixelRatio: number }>;
}>): ExportMetadata {
  const format = input.format ?? "png";
  const scope = datasetCapabilities(input.dataset).coverage;
  const referenceInView = input.referenceInView ?? true;
  const partialLdCoverage = input.partialLdCoverage ?? false;
  const referenceLegend =
    input.reference === null || !referenceInView
      ? []
      : [{ symbol: "◆", color: LD_REFERENCE_COLOR, text: "Reference variant" }];
  const annotationProvider =
    input.geneSource === PORTAL_SOURCE_LABEL || input.ldPanel !== null
      ? PORTAL_SOURCE_LABEL
      : (input.geneSource ?? "none");
  const baseLdColouring = input.ldPanel === null
    ? null
    : `r2 against ${input.reference ?? "the reference"} in ${input.ldPanel} ${LD_POPULATION_LABEL[input.population]}`;
  const ldColouring = baseLdColouring === null
    ? "none"
    : partialLdCoverage
      ? `${baseLdColouring} (reference outside window; partial coverage)`
      : !referenceInView
        ? `${baseLdColouring} (reference outside window)`
        : baseLdColouring;
  const noDataLegendText = partialLdCoverage
    ? "No r² in the panel or not queried (reference outside window)"
    : "No r² in the panel";
  return createExportMetadata({
    format,
    releaseId: input.releaseId,
    normalizedState: {
      trait: input.trait,
      ancestry: input.ancestry,
      window: { chrom: input.window.chrom, start: input.window.start, end: input.window.end },
      ldReference: input.reference,
      ldPopulation: input.population,
    },
    visualization: regionalVisualization({
      dataset: input.dataset,
      releaseId: input.releaseId,
      snapshotId: input.snapshotId,
      releaseKind: input.releaseKind,
      sources: input.sources,
      ancestry: input.ancestry,
      count: input.count,
      pFloorActive: input.pFloorActive,
      view: "image",
    }),
    content: {
      scope,
      rowCount: input.count,
      truncated: false,
      parts: [{ name: scope === "source_rows" ? "supplied_window_rows" : "exact_window_rows", scope, rowCount: input.count }],
    },
    scientificParameters: {
      /* What the picture's marks mean, in the form the image export prints under its title. */
      legendRows: input.ldPanel === null
        ? [
            ...referenceLegend,
            { symbol: "●", color: LD_NO_DATA_COLOR, text: "Association (no linkage disequilibrium colouring in this image)" },
          ]
        : [
            ...referenceLegend,
            ...LD_BINS.map((bin) => ({ symbol: "●", color: bin.color, text: `r² ${bin.label} with the reference` })),
            { symbol: "●", color: LD_NO_DATA_COLOR, text: noDataLegendText },
          ],
      ldColouring,
      annotationSource: input.geneSource ?? "none",
      annotationProvider,
      aggregation: "none",
    },
    render: { width: input.render.width, height: input.render.height, scale: format === "png" ? 2 : 1, devicePixelRatio: input.render.devicePixelRatio },
  });
}
