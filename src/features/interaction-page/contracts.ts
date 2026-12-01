import type { PublicAssociation, PublicBin } from "@/lib/pheweb/public-model";
import type { SourceReceipt, ReleaseKind } from "@/lib/pheweb/provenance";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

export type InteractionPageData = {
  datasetId: string;
  datasetName: string;
  genomeBuild: GenomeBuild;
  trait: string;
  label: string;
  interaction: string;
  group: string;
  groupCode: string;
  groupLabel: string;
  sourceTest: string | null;
  samples: number | null;
  definitions: readonly { term: string; group: string; groupLabel: string; samples?: number | null; bestP?: number | null }[];
  points: readonly PublicAssociation[];
  ranges: readonly PublicBin[];
  snapshotId: string;
  releaseId: string;
  releaseKind: ReleaseKind;
  sources: readonly SourceReceipt[];
  expectedSourceChanged: boolean;
};

export type InteractionPageResult =
  | { status: "ready"; data: InteractionPageData }
  | { status: "unsupported" | "not_supplied" | "invalid_selection"; message: string };

/**
 * The interaction-summary download's filename: the explorer's download
 * attribute and the export route's Content-Disposition both use it.
 */
export function interactionSummaryExportFilename(data: Pick<InteractionPageData, "trait" | "interaction" | "group">): string {
  const stem = `${data.trait}-${data.interaction}-${data.group}`
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 120) || "interaction";
  return `${stem}-interaction-summary.json`;
}
