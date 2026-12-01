import {
  datasetApiLabel,
  datasetSwitchHref,
  type Dataset,
  type DatasetAncestryGroup,
  type DatasetModality,
} from "@/lib/datasets";
import type { GenomeBuild } from "@/lib/genomics/genome-build";

export interface DirectoryCoverage {
  phenotypes: string;
  variants: string;
  participants: string;
}

/**
 * Serializable directory row passed across the Server -> Client boundary.
 */
export interface DirectoryItem {
  id: string;
  name: string;
  shortName: string;
  href: string;
  source: "local" | "public";
  sourceUrl: string | null;
  sourceLabel: string;
  sourceFacts: string;
  apiLabel: string;
  ancestryGroup: DatasetAncestryGroup;
  modality: DatasetModality;
  genomeBuild: GenomeBuild | null;
  description: string;
  coverage: DirectoryCoverage;
}

/**
 * Public datasets come first (preserving relative order), with the local study placed after them
 * so the 15 always-available public biobanks lead directory and search views.
 */
export function orderDatasets(datasets: readonly Dataset[]): Dataset[] {
  return [
    ...datasets.filter((dataset) => dataset.source === "public"),
    ...datasets.filter((dataset) => dataset.source !== "public"),
  ];
}

/** Where a dataset's rows are read from, as a reader would name it. */
export function sourceLabel(dataset: Pick<Dataset, "source" | "url">): string {
  if (dataset.source === "local") return "Mounted on this server";
  const url = new URL(dataset.url);
  return `${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/** Concise source provenance facts shown beneath the source label. */
export function sourceFacts(dataset: Pick<Dataset, "source" | "publicApi">): string {
  const apiLabel = datasetApiLabel(dataset);
  if (dataset.source === "public") {
    return ["Live", apiLabel, "Public"].join(" · ");
  }
  return apiLabel;
}

/** Split a host/path label on dots and slashes so long hosts can wrap cleanly with <wbr />. */
export function splitSourceLabel(label: string): string[] {
  return label.split(/(?<=[./])/);
}

/** Whether a coverage value is a concrete figure (e.g. "~1,400", "57 million", "12,345") rather than a qualitative note. */
export function isNumericFigure(value: string): boolean {
  return /^[~\d]/.test(value);
}

/** Project datasets to serializable directory items on the server before handing them to the client filter table. */
export function toDirectoryItems(datasets: readonly Dataset[]): DirectoryItem[] {
  return datasets.map((dataset) => ({
    id: dataset.id,
    name: dataset.name,
    shortName: dataset.shortName,
    href: datasetSwitchHref(dataset),
    source: dataset.source,
    sourceUrl: dataset.source === "public" ? dataset.url : null,
    sourceLabel: sourceLabel(dataset),
    sourceFacts: sourceFacts(dataset),
    apiLabel: datasetApiLabel(dataset),
    ancestryGroup: dataset.ancestryGroup,
    modality: dataset.modality,
    genomeBuild: dataset.genomeBuild,
    description: dataset.description,
    coverage: {
      phenotypes: dataset.phenotypes,
      variants: dataset.variants,
      participants: dataset.participants,
    },
  }));
}
