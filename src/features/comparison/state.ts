import type { Dataset } from "@/lib/datasets";
import { datasetHref, scopeDatasetHref } from "@/lib/datasets";
import { isAncestrySlug } from "@/lib/ancestry";
import { parseRegionLoose, regionString, spanOf, startsPastChromosome } from "@/lib/genomics/region-window";
import { MAX_REGION_SPAN } from "@/lib/constants";
import { SHARED_VIEW_VERSION, readViewFields, sharedPage, sharedSnapshot, sharedVariant } from "@/features/sharing/view-state";
import { DEFAULT_LD_POPULATION, isLdPopulation, type LdPopulation } from "@/features/regional-page/contracts";
import { exportFilenamePart } from "@/features/visualizations-next/export/filename";
import type { ComparisonQuery } from "./contracts";

export function parseComparisonQuery(params: URLSearchParams, dataset: Dataset): ComparisonQuery | null {
  for (const key of ["mode", "trait", "left", "right", "region"]) if (params.getAll(key).length > 1) return null;
  const mode = params.get("mode"), trait = params.get("trait") ?? "", left = params.get("left") ?? "", right = params.get("right") ?? "";
  if ((mode !== "region" && mode !== "miami") || trait.length < 1 || trait.length > 200 || /[\u0000-\u001f\u007f]/.test(trait) || left === right || !isAncestrySlug(left) || !isAncestrySlug(right) || !dataset.genomeBuild) return null;
  const window = mode === "region" ? parseRegionLoose(params.get("region") ?? "") : null;
  if (mode === "region" && (!window || spanOf(window) > MAX_REGION_SPAN || startsPastChromosome(window, dataset.genomeBuild))) return null;
  return { mode, trait, groups: [left, right], window };
}
export function comparisonParams(query: ComparisonQuery): URLSearchParams {
  const params = new URLSearchParams({ mode: query.mode, trait: query.trait, left: query.groups[0], right: query.groups[1] });
  if (query.window) params.set("region", regionString(query.window));
  return params;
}
function comparisonPath(dataset: Dataset, query: ComparisonQuery): string {
  return query.window ? datasetHref(dataset, "compare", query.trait, regionString(query.window)) : datasetHref(dataset, "compare", query.trait);
}
export function comparisonHref(dataset: Dataset, query: ComparisonQuery): string {
  return `${comparisonPath(dataset, query)}?${new URLSearchParams({ left: query.groups[0], right: query.groups[1] })}`;
}
export function comparisonApiHref(dataset: Dataset, query: ComparisonQuery): string { return `${scopeDatasetHref(dataset, "/api/comparison")}?${comparisonParams(query)}`; }
export type ComparisonView = { selected: string | null; reference: string | null; populations: readonly [LdPopulation, LdPopulation]; page: number; order: "position" | "p" };
const COMPARISON_VIEW_FIELDS = ["selected", "ldRef", "popA", "popB", "page", "sort", "snapshot"] as const;
const defaultComparisonView = (): ComparisonView => ({
  selected: null,
  reference: null,
  populations: [DEFAULT_LD_POPULATION, DEFAULT_LD_POPULATION],
  page: 1,
  order: "position",
});
export function parseComparisonView(params: URLSearchParams, chrom?: string): { view: ComparisonView; expectedSnapshot: string | null; invalid: boolean } {
  const read = readViewFields(params, COMPARISON_VIEW_FIELDS);
  if (read.requested && !read.supported) {
    return { view: defaultComparisonView(), expectedSnapshot: null, invalid: true };
  }
  const { values } = read;
  let invalid = read.invalid;
  const variant = (key: string) => { const value = values.get(key); const result = sharedVariant(value, chrom); if (value !== null && value !== "none" && result === null) invalid = true; return result; };
  const pop = (key: string): LdPopulation => { const value = values.get(key); if (value !== null && isLdPopulation(value)) return value; if (value !== null) invalid = true; return DEFAULT_LD_POPULATION; };
  const suppliedPage = sharedPage(values.get("page"));
  const page = suppliedPage ?? 1;
  if (values.has("page") && suppliedPage === null) invalid = true;
  const sort = values.get("sort");
  if (sort !== null && sort !== "p" && sort !== "position") invalid = true;
  const expectedSnapshot = sharedSnapshot(values.get("snapshot"));
  if (values.has("snapshot") && !expectedSnapshot) invalid = true;
  return { view: { selected: variant("selected"), reference: variant("ldRef"), populations: [pop("popA"), pop("popB")], page, order: sort === "p" ? "p" : "position" }, expectedSnapshot, invalid };
}
export function comparisonViewHref(dataset: Dataset, query: ComparisonQuery, view: ComparisonView, snapshot?: string): string {
  const params = new URLSearchParams({
    left: query.groups[0], right: query.groups[1], view: SHARED_VIEW_VERSION, selected: view.selected ?? "none", ldRef: view.reference ?? "none",
    popA: view.populations[0], popB: view.populations[1], page: String(view.page), sort: view.order,
  });
  if (snapshot) params.set("snapshot", snapshot);
  return `${comparisonPath(dataset, query)}?${params}`;
}
/**
 * The comparison export's filename: the explorer's download attribute and the
 * export route's Content-Disposition both use it. exportFilenamePart already
 * returns a safe part of at most 80 characters, so nothing else needs cleaning.
 */
export function comparisonExportFilename(trait: string, mode: ComparisonQuery["mode"], format: "csv" | "tsv" | "json"): string {
  return `${exportFilenamePart(trait)}-${mode}-comparison.${format}`;
}
