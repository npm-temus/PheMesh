import { DEFAULT_LD_POPULATION, isLdPopulation, type LdPopulation, type RegionWindow } from "./contracts";
import { PAGE_SIZES, type PageSize, type TableOrder } from "./model";
import type { GenesFilter } from "./region-toolbar";
import { INVALID_VIEW_NOTICE, SHARED_VIEW_VERSION, UNSUPPORTED_VIEW_NOTICE, readViewFields, sharedPage, sharedSnapshot, sharedVariant, type ViewSearchParams } from "@/features/sharing/view-state";
import { datasetHref, type Dataset } from "@/lib/datasets";
import { chromosomeLengths, type GenomeBuild } from "@/lib/genomics/genome-build";
import { MAX_REGION_SPAN } from "@/lib/constants";
import { parseRegionLoose, regionString, sameWindow, spanOf, windowWithin } from "@/lib/genomics/region-window";

export type RegionSharedView = Readonly<{
  selected: string | null; reference: string | null; population: LdPopulation; genesFilter: GenesFilter;
  labelCatalog: boolean; legendShown: boolean; order: TableOrder; page: number; pageSize: PageSize;
}>;
export const DEFAULT_REGION_VIEW: RegionSharedView = { selected: null, reference: null, population: DEFAULT_LD_POPULATION, genesFilter: "coding", labelCatalog: false, legendShown: true, order: "p", page: 1, pageSize: PAGE_SIZES[0] };

/** `rows` restores the loaded table without replacing the actual visible window in the path. */
export function parseRegionSharedView(input: ViewSearchParams, window: RegionWindow, build: GenomeBuild): {
  state: RegionSharedView | null; sourceWindow: RegionWindow; expectedSnapshot: string | null; notice: string | null; requested: boolean;
} {
  const read = readViewFields(input, ["ancestry", "selected", "ldRef", "pop", "genes", "catalog", "legend", "sort", "page", "pageSize", "rows", "snapshot"]);
  if (!read.requested) return { state: null, sourceWindow: window, expectedSnapshot: null, notice: null, requested: false };
  if (!read.supported) return { state: null, sourceWindow: window, expectedSnapshot: null, notice: UNSUPPORTED_VIEW_NOTICE, requested: true };
  const { values } = read;
  let invalid = read.invalid;
  const variant = (key: string) => {
    const raw = values.get(key);
    if (raw === null || raw === "none") return null;
    const parsed = sharedVariant(raw, window.chrom);
    if (parsed === null || Number(parsed.split(":")[1]) > chromosomeLengths(build)[window.chrom]) { invalid = true; return null; }
    return parsed;
  };
  const selected = variant("selected"), reference = variant("ldRef");
  const pop = values.get("pop");
  const population = pop !== null && isLdPopulation(pop) ? pop : DEFAULT_LD_POPULATION;
  if (pop !== null && !isLdPopulation(pop)) invalid = true;
  const genes = values.get("genes");
  const genesFilter = genes === "all" ? "all" : "coding";
  if (genes !== null && genes !== "all" && genes !== "coding") invalid = true;
  const boolean = (key: string, fallback: boolean) => {
    const value = values.get(key);
    if (value === null) return fallback;
    if (value !== "0" && value !== "1") { invalid = true; return fallback; }
    return value === "1";
  };
  const labelCatalog = boolean("catalog", false), legendShown = boolean("legend", true);
  const sort = values.get("sort");
  const order = sort === "position" ? "position" : "p";
  if (sort !== null && sort !== "position" && sort !== "p" && sort !== "pvalue") invalid = true;
  const page = sharedPage(values.get("page")) ?? 1;
  if (values.has("page") && sharedPage(values.get("page")) === null) invalid = true;
  const size = Number(values.get("pageSize"));
  const pageSize = (PAGE_SIZES as readonly number[]).includes(size) ? size as PageSize : PAGE_SIZES[0];
  if (values.has("pageSize") && !(PAGE_SIZES as readonly number[]).includes(size)) invalid = true;
  let sourceWindow = window;
  if (values.has("rows")) {
    const parsed = parseRegionLoose(values.get("rows")!);
    const max = chromosomeLengths(build)[window.chrom];
    if (parsed && windowWithin(window, parsed) && spanOf(parsed) <= MAX_REGION_SPAN && parsed.end <= max) sourceWindow = parsed;
    else invalid = true;
  }
  const expectedSnapshot = sharedSnapshot(values.get("snapshot"));
  if (values.has("snapshot") && expectedSnapshot === null) invalid = true;
  return { state: { selected, reference, population, genesFilter, labelCatalog, legendShown, order, page, pageSize }, sourceWindow, expectedSnapshot, notice: invalid ? INVALID_VIEW_NOTICE : null, requested: true };
}

export function regionViewHref(input: Readonly<{
  dataset: Dataset; trait: string; ancestry: string; window: RegionWindow; state: RegionSharedView; sourceWindow?: RegionWindow | null; snapshotId?: string | null;
}>): string {
  const { state } = input;
  const params = new URLSearchParams({ view: SHARED_VIEW_VERSION, ancestry: input.ancestry, selected: state.selected ?? "none", ldRef: state.reference ?? "none", pop: state.population, genes: state.genesFilter, catalog: state.labelCatalog ? "1" : "0", legend: state.legendShown ? "1" : "0", sort: state.order === "p" ? "pvalue" : "position", page: String(state.page), pageSize: String(state.pageSize) });
  if (input.sourceWindow && windowWithin(input.window, input.sourceWindow)) {
    if (!sameWindow(input.window, input.sourceWindow)) params.set("rows", regionString(input.sourceWindow));
    if (input.snapshotId) params.set("snapshot", input.snapshotId);
  }
  return `${datasetHref(input.dataset, "region", input.trait, regionString(input.window))}?${params}`;
}
