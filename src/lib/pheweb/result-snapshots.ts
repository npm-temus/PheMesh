import "server-only";
import type { AncestryInfo } from "@/lib/ancestry";
import type { Dataset } from "@/lib/datasets";
import type { FilteredManhattanSourceDto } from "@/lib/plots/source-contracts";
import type { PhewasSourceResult } from "./phewas";
import type { RegionWindow } from "@/lib/genomics/region-window";
import type { SeriesRow } from "./tabix";
import { buildResultSnapshot, type DatasetProvenance } from "./provenance";
import { publicDatasetContext } from "./dataset-context";
import { getCatalog } from "./catalog";
import * as queries from "./queries";

function isNoValidReleaseError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "NO_VALID_RELEASE";
}

function releaseKindFor(releaseId: string): "manifest" | "live_fingerprint" {
  return releaseId.startsWith("pheweb-manifest-") ? "manifest" : "live_fingerprint";
}

function localGroups(allowMissingCatalog: boolean): readonly AncestryInfo[] {
  try {
    return getCatalog().ancestries;
  } catch (error) {
    if (!isNoValidReleaseError(error)) throw error;
    try {
      if ("getAncestries" in queries && typeof queries.getAncestries === "function") {
        return queries.getAncestries().list;
      }
      throw error;
    } catch (fallbackError) {
      if (!isNoValidReleaseError(fallbackError) || !allowMissingCatalog) throw fallbackError;
      return [];
    }
  }
}

function groupIdentity(dataset: Dataset, ancestry: string, allowMissingCatalog = false) {
  const context = publicDatasetContext();
  const groups = dataset.source === "public" ? context?.catalog.ancestries ?? [] : localGroups(allowMissingCatalog);
  const group = groups.find((entry) => entry.id === ancestry);
  return { id: ancestry, pooled: group?.pooled ?? null, sourceCode: context?.stratifications?.get(ancestry) ?? null,
    contract: dataset.source === "public" ? dataset.publicApi : "local-series" };
}

/** The release identity of the catalog in scope, for any result snapshot taken from it. */
export function datasetIdentity(dataset: Dataset, fallbackReleaseId?: string): Dataset | DatasetProvenance {
  if (dataset.source === "public") return dataset;
  // Name the catalog version that supplied these rows, rather than taking a
  // second live filesystem fingerprint while an export is being encoded.
  try {
    const catalog = getCatalog();
    return { datasetId: dataset.id, releaseId: catalog.releaseId, releaseKind: catalog.releaseKind ?? releaseKindFor(catalog.releaseId) };
  } catch (error) {
    if (!isNoValidReleaseError(error)) throw error;
    try {
      if ("getReleaseId" in queries && typeof queries.getReleaseId === "function") {
        const releaseId = queries.getReleaseId();
        return { datasetId: dataset.id, releaseId, releaseKind: releaseKindFor(releaseId) };
      }
      throw error;
    } catch (fallbackError) {
      if (!isNoValidReleaseError(fallbackError) || !fallbackReleaseId?.trim()) throw fallbackError;
      return { datasetId: dataset.id, releaseId: fallbackReleaseId, releaseKind: releaseKindFor(fallbackReleaseId) };
    }
  }
}

/** Scientific DTOs, shared by pages and exports; export format/table order are not evidence. */
export function filteredResultSnapshot(dataset: Dataset, source: FilteredManhattanSourceDto) {
  const fallbackReleaseId = source.manhattan.releaseId;
  return buildResultSnapshot({ dataset: datasetIdentity(dataset, fallbackReleaseId), query: {
    family: "filtered-manhattan", trait: source.manhattan.trait, ancestry: source.manhattan.ancestry,
    preset: source.filter.preset, consequence: source.filter.consequenceCategory, effectKind: "additive",
    group: groupIdentity(dataset, source.manhattan.ancestry, Boolean(fallbackReleaseId.trim())),
  }, transformVersions: { filtered: source.algorithmVersion }, payload: source });
}

export function phewasResultSnapshot(dataset: Dataset, source: Extract<PhewasSourceResult, { status: "ready" }> & { releaseId?: string }) {
  return buildResultSnapshot({ dataset: datasetIdentity(dataset, source.releaseId), query: { family: "phewas", variant: source.variant.variant_id, effectKind: "additive" },
    transformVersions: { phewas: "ancestry-hypothesis-family-v2" }, payload: source });
}

export function regionalResultSnapshot(dataset: Dataset, input: { trait: string; ancestry: string; window: RegionWindow; rows: readonly SeriesRow[]; releaseId?: string }) {
  return buildResultSnapshot({ dataset: datasetIdentity(dataset, input.releaseId), query: { family: "regional", trait: input.trait, ancestry: input.ancestry, window: input.window, effectKind: "additive", group: groupIdentity(dataset, input.ancestry, Boolean(input.releaseId?.trim())) },
    transformVersions: { regional: "regional-supplied-rows-v1" }, payload: input.rows });
}
