import "server-only";
import type { Dataset } from "@/lib/datasets";
import { requireGenomeBuild } from "@/features/visualizations-next/contracts";
import { withDatasetData, publicDatasetContext } from "@/lib/pheweb/dataset-context";
import { getAncestries, getTraitSeries } from "@/lib/pheweb/queries";
import { filteredManhattanSource } from "@/lib/pheweb/plots";
import { datasetIdentity, filteredResultSnapshot } from "@/lib/pheweb/result-snapshots";
import { buildResultSnapshot, captureProvenance, type ResultSnapshot } from "@/lib/pheweb/provenance";
import { isNoValidRelease } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { loadRegionAssociationSource } from "@/features/regional-page/server";
import { sameWindow } from "@/lib/genomics/region-window";
import { isAncestrySlug } from "@/lib/ancestry";
import type { FilteredManhattanSourceDto, ManhattanSourcePoint } from "@/lib/plots/source-contracts";
import type { SeriesRow } from "@/lib/pheweb/tabix";
import { assertDistinctVariants, buildMiami, joinAssociations, type JoinInput } from "./model";
import type { AdditiveSeriesIdentity, ComparisonPanel, ComparisonQuery, ComparisonResult } from "./contracts";
import type { RegionRowsResponse } from "@/features/regional-page/contracts";
import { datasetCapabilities } from "@/lib/dataset-capabilities";

export function validPair(groups: readonly string[]): groups is readonly [string, string] {
  return groups.length === 2 && groups[0] !== groups[1] && groups.every(isAncestrySlug);
}
export function readComparisonChoices(trait: string) {
  return { groups: getAncestries().list, label: getTraitSeries(trait)[0]?.traitLabel ?? trait };
}

export type ComparisonDependencies = { region: typeof loadRegionAssociationSource; manhattan: typeof filteredManhattanSource };
const dependencies: ComparisonDependencies = { region: loadRegionAssociationSource, manhattan: filteredManhattanSource };

type SuppliedRow = SeriesRow | ManhattanSourcePoint;
const sourceTestsOf = (rows: readonly SuppliedRow[]) => [...new Set(rows.flatMap((row) => row.sourceTest ? [row.sourceTest] : []))].sort();
const toJoinInputs = (rows: readonly SuppliedRow[]): JoinInput[] => rows.map((row) => ({ ...row, stat: { p: row.pval, beta: row.beta, se: row.se, af: row.af, maf: row.maf, n: row.numSamples ?? ("nSamples" in row ? row.nSamples ?? null : null), test: row.sourceTest ?? null, genes: row.nearestGenes.join(", "), consequence: row.consequence } }));

function validateComparisonRequest(dataset: Dataset, query: ComparisonQuery) {
  if (!datasetCapabilities(dataset).comparisons.additive) throw new TypeError("Additive comparisons are not configured for this source");
  if (!validPair(query.groups) || (query.mode === "region") !== (query.window !== null)) throw new TypeError("A comparison needs two distinct groups and a matching window");
  return requireGenomeBuild(dataset.genomeBuild);
}

/** Runs inside an existing `withDatasetData` scope so pages can share one catalog load across choices and results. */
export async function loadComparisonInScope(
  dataset: Dataset,
  query: ComparisonQuery,
  deps: ComparisonDependencies = dependencies,
  options?: { signal?: AbortSignal },
): Promise<ComparisonResult> {
  const genomeBuild = validateComparisonRequest(dataset, query);
  const registry = getAncestries();
  const series = getTraitSeries(query.trait);
  const signal = options?.signal;
  type Slot = { panel: ComparisonPanel; join: JoinInput[]; source: FilteredManhattanSourceDto | null };
  const slots = await Promise.all(query.groups.map((group) => captureProvenance(async (): Promise<Slot> => {
    const definition = registry.list.find((entry) => entry.id === group);
    let identity: AdditiveSeriesIdentity = { datasetId: dataset.id, genomeBuild, trait: query.trait, groupId: group, sourceGroup: publicDatasetContext()?.stratifications?.get(group) ?? null, effectKind: "additive", sourceTests: [], pooled: definition?.pooled ?? null };
    const base = { group, label: definition?.label ?? group, declared: definition !== undefined };
    const unavailable = (code: string): Slot => ({ panel: { ...base, identity, status: "unavailable", code }, join: [], source: null });
    if (!definition || !series.some((row) => row.ancestry === group)) return unavailable("series_missing");
    try {
      let snapshot: ResultSnapshot;
      let region: RegionRowsResponse | null = null;
      let source: FilteredManhattanSourceDto | null = null;
      let join: JoinInput[];
      if (query.mode === "region") {
        const result = signal
          ? await deps.region(query.trait, group, query.window!, undefined, { signal })
          : await deps.region(query.trait, group, query.window!);
        if (result.status === "failed") return unavailable(result.code);
        if (result.response.trait !== query.trait || result.response.ancestry !== group || !sameWindow(result.response.window, query.window!)) throw new TypeError("Comparison result identity differs from its request");
        identity = { ...identity, sourceTests: sourceTestsOf(result.seriesRows) };
        join = toJoinInputs(result.seriesRows);
        region = result.response;
        // The regional page's snapshot of these same rows: a result's identity does not depend on the page around it.
        snapshot = result.snapshot;
      } else {
        source = signal
          ? await deps.manhattan(query.trait, group, "all:all", "all", { signal })
          : await deps.manhattan(query.trait, group, "all:all", "all");
        if (!source) return unavailable("series_missing");
        if (source.manhattan.trait !== query.trait || source.manhattan.ancestry !== group || source.manhattan.genomeBuild !== genomeBuild) throw new TypeError("Comparison result identity differs from its request");
        const points = [...source.manhattan.peaks, ...source.manhattan.unbinned];
        identity = { ...identity, sourceTests: sourceTestsOf(points) };
        join = toJoinInputs(points);
        snapshot = filteredResultSnapshot(dataset, source);
      }
      assertDistinctVariants(join);
      return { panel: { ...base, identity, status: join.length ? "ready" : "empty", snapshot, scope: dataset.source === "public" ? "source_rows" : query.mode === "region" ? "exact_eligible_rows" : "displayed_subset", region, miami: null }, join, source };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (isNoValidRelease(error)) throw error;
      if (error instanceof PublicSourceError && error.reason === "not_found") return unavailable("series_missing");
      if (
        error instanceof TypeError ||
        error instanceof InvalidPublicData ||
        (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "SOURCE_INVALID")
      ) {
        return unavailable("source_invalid");
      }
      return unavailable("source_unavailable");
    }
  })));
  const miami = query.mode === "miami" ? buildMiami([slots[0].source, slots[1].source]) : null;
  const pair = slots.map(({ panel }, slot) => panel.status === "unavailable" ? panel : { ...panel, miami: miami?.layers[slot] ?? null }) as [ComparisonPanel, ComparisonPanel];
  const rows = joinAssociations(slots[0].join, slots[1].join);
  const snapshot = buildResultSnapshot({ dataset: datasetIdentity(dataset), query, transformVersions: { comparison: "same-study-additive-v1" }, payload: { panels: pair.map((panel) => ({ identity: panel.identity, status: panel.status, ...(panel.status === "unavailable" ? { code: panel.code } : { snapshot: panel.snapshot.snapshotId, scope: panel.scope }) })), rows } });
  return { query, datasetId: dataset.id, genomeBuild, traitLabel: series[0]?.traitLabel ?? query.trait, panels: pair, rows, geometry: miami?.geometry ?? null, snapshot, coverage: query.mode === "region" ? "supplied_regional_rows" as const : "retained_manhattan_points" as const };
}

export async function loadComparison(
  dataset: Dataset,
  query: ComparisonQuery,
  deps: ComparisonDependencies = dependencies,
  options?: { signal?: AbortSignal },
): Promise<ComparisonResult> {
  validateComparisonRequest(dataset, query);
  return withDatasetData(dataset, ["region", query.trait], () => loadComparisonInScope(dataset, query, deps, options), options);
}
