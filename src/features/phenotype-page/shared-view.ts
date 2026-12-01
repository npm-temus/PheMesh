import type { TableFilter, PageSize } from "./table-model";
import { EMPTY_FILTER, PAGE_SIZES, isPageSize, isSortKey } from "./table-model";
import type { AfFilterPresetId } from "@/lib/association-filters/presets";
import { parseConsequenceCategory, type ConsequenceCategory } from "@/lib/consequences";
import { datasetHref, type Dataset } from "@/lib/datasets";
import { INVALID_VIEW_NOTICE, SHARED_VIEW_VERSION, UNSUPPORTED_VIEW_NOTICE, readViewFields, sharedPage, sharedSnapshot, sharedVariant, type ViewSearchParams } from "@/features/sharing/view-state";

export type PhenotypeSharedView = Readonly<{ filter: TableFilter; page: number; pageSize: PageSize }>;
export const DEFAULT_PHENOTYPE_VIEW: PhenotypeSharedView = { filter: EMPTY_FILTER, page: 1, pageSize: PAGE_SIZES[0] };

export function parsePhenotypeSharedView(input: ViewSearchParams): {
  state: PhenotypeSharedView | null; focus: string | null; expectedSnapshot: string | null; notice: string | null; requested: boolean;
} {
  const read = readViewFields(input, ["ancestry", "focus", "csq", "plot", "qqRank", "q", "sort", "page", "pageSize", "snapshot"]);
  if (!read.requested) return { state: null, focus: null, expectedSnapshot: null, notice: null, requested: false };
  if (!read.supported) return { state: DEFAULT_PHENOTYPE_VIEW, focus: null, expectedSnapshot: null, notice: UNSUPPORTED_VIEW_NOTICE, requested: true };
  const { values } = read;
  let invalid = read.invalid;
  const focus = sharedVariant(values.get("focus"));
  if (values.has("focus") && focus === null) invalid = true;
  if (values.has("csq") && parseConsequenceCategory(values.get("csq")) === null) invalid = true;
  const rawPlot = values.get("plot");
  if (rawPlot !== null && rawPlot !== "manhattan" && rawPlot !== "qq") invalid = true;
  const rawQuery = values.get("q");
  const query = rawQuery !== null && rawQuery.length <= 200 && !/[\u0000-\u001f]/.test(rawQuery) ? rawQuery : "";
  if (rawQuery !== null && query !== rawQuery) invalid = true;
  const rawSort = values.get("sort");
  const sort = rawSort !== null && isSortKey(rawSort) ? rawSort : EMPTY_FILTER.sort;
  if (rawSort !== null && !isSortKey(rawSort)) invalid = true;
  const page = sharedPage(values.get("page")) ?? 1;
  if (values.has("page") && sharedPage(values.get("page")) === null) invalid = true;
  const size = Number(values.get("pageSize"));
  const pageSize = isPageSize(size) ? size : PAGE_SIZES[0];
  if (values.has("pageSize") && !isPageSize(size)) invalid = true;
  const expectedSnapshot = sharedSnapshot(values.get("snapshot"));
  if (values.has("snapshot") && expectedSnapshot === null) invalid = true;
  return { state: { filter: { query, sort }, page, pageSize }, focus, expectedSnapshot, notice: invalid ? INVALID_VIEW_NOTICE : null, requested: true };
}

export function phenotypeViewHref(input: Readonly<{
  dataset: Dataset; trait: string; ancestry: string; selected: string | null; preset: AfFilterPresetId; consequence: ConsequenceCategory;
  table: PhenotypeSharedView; snapshotId?: string | null; plot?: "manhattan" | "qq"; qqRank?: string | null;
}>): string {
  const params = new URLSearchParams({ view: SHARED_VIEW_VERSION, ancestry: input.ancestry, afFilterPreset: input.preset });
  const selected = sharedVariant(input.selected);
  if (selected) params.set("focus", selected);
  if (input.consequence !== "all") params.set("csq", input.consequence);
  if (input.plot === "qq") {
    params.set("plot", "qq");
    if (input.qqRank?.trim()) params.set("qqRank", input.qqRank.trim());
  }
  if (input.table.filter.query) params.set("q", input.table.filter.query);
  params.set("sort", input.table.filter.sort);
  params.set("page", String(input.table.page));
  params.set("pageSize", String(input.table.pageSize));
  if (input.snapshotId) params.set("snapshot", input.snapshotId);
  return `${datasetHref(input.dataset, "pheno", input.trait)}?${params}`;
}
