import "server-only";
import type { VisualizationMetadata, ProvenanceMetadata } from "@/features/visualizations-next/contracts";
import { P_VALUE_FLOOR, createVisualizationMetadata, datasetSourceVersion, requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { PHEWAS_ALPHA, type PhewasFamily } from "@/features/visualizations-next/phewas/contracts";
import type { AncestryLookup } from "@/lib/ancestry";
import { getReleaseId } from "@/lib/pheweb/queries";
import type { Dataset } from "@/lib/datasets";

export type PhewasReleaseMetadata = Readonly<{
  releaseId: string;
  snapshotId?: string;
  releaseKind?: ProvenanceMetadata["releaseKind"];
  sources?: ProvenanceMetadata["sources"];
  sourceVersion: string | null;
}>;

export async function getPhewasReleaseMetadata(dataset: Dataset): Promise<PhewasReleaseMetadata> {
  const releaseId = getReleaseId();
  if (!releaseId.trim()) throw new TypeError("PheWeb release stamp is empty");
  return Object.freeze({
    releaseId,
    sourceVersion: datasetSourceVersion(dataset),
  });
}

/**
 * What an export of the family says about itself. The file holds every result, so
 * every result is counted as included and displayed, and nothing is aggregated.
 */
export function buildPhewasMetadata(
  family: PhewasFamily,
  release: PhewasReleaseMetadata,
  ancestries: AncestryLookup,
  dataset: Dataset,
): VisualizationMetadata {
  const exact = family.hypotheses.length;
  return createVisualizationMetadata({
    family: "phewas",
    provenance: {
      releaseId: release.releaseId,
      datasetId: dataset.id,
      snapshotId: release.snapshotId,
      releaseKind: release.releaseKind,
      sources: release.sources,
      sourceVersion: release.sourceVersion,
      transformVersions: { phewas: "ancestry-hypothesis-family-v2" },
      genomeBuild: { value: requireGenomeBuild(dataset.genomeBuild), attestation: "configured_unattested" },
      ancestry: "multiple (unpooled panels)",
      cohort: dataset.name,
    },
    counts: {
      tested: dataset.source === "public" ? null : exact,
      eligible: dataset.source === "public" ? null : exact,
      included: exact,
      displayed: exact,
      aggregated: 0,
    },
    thresholds: family.panels.flatMap((panel) => panel.threshold === null ? [] : [{
      id: `bonferroni-${panel.ancestry}`,
      label: `${ancestries.label(panel.ancestry)} supplied family Bonferroni threshold`,
      pValue: panel.threshold,
      boundary: "<" as const,
      method: "Bonferroni correction",
      alpha: PHEWAS_ALPHA,
      denominator: panel.denominator,
      family: `all supplied non-null trait results for ${ancestries.label(panel.ancestry)} ancestry`,
    }]),
    aggregation: { kind: "none", dimensions: [], retainedPointRule: null },
    pValueFloor: P_VALUE_FLOOR,
    warnings: family.hypotheses.some((hypothesis) => hypothesis.atPValueFloor) ? [{
      code: "p_value_floor",
      message: "At least one supplied p-value is plotted at or below the representable floor.",
    }] : [],
  });
}
