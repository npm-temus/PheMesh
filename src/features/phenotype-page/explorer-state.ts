import type { Locus } from "@/features/phenotype-page/locus";
import { EMPTY_FILTER, PAGE_SIZES, type PageSize, type TableFilter } from "@/features/phenotype-page/table-model";
import type { FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";

/**
 * Everything the reader can change without leaving the page.
 *
 * None of it is mirrored into the URL. `?focus=` only seeds the selection on
 * entry; the selection reaches the server through the navigations the plot's
 * filters make (see the explorer for why the address bar itself must not be
 * written). An explicit Copy current view action serializes search, sort and
 * paging only when requested. The plot's own filters live in the URL and the server (they choose
 * which artifact is built), so they are not state here.
 */
export type ExplorerState = Readonly<{
  /** The locus the reader picked, or null while the strongest one is shown by default. */
  selectedId: string | null;
  /** A plot point that is not one of the table's loci, kept until the next pick. */
  external: Locus | null;
  filter: TableFilter;
  page: number;
  pageSize: PageSize;
  /** The bottom sheet below 1100px; ignored (the rail is always shown) above it. */
  sheetOpen: boolean;
}>;

export type ExplorerAction =
  | Readonly<{ type: "select"; id: string; external: Locus | null; openDetails: boolean; page?: number }>
  | Readonly<{ type: "filter"; patch: Partial<TableFilter> }>
  | Readonly<{ type: "clearFilters" }>
  | Readonly<{ type: "page"; page: number }>
  | Readonly<{ type: "pageSize"; size: PageSize }>
  | Readonly<{ type: "sheet"; open: boolean }>
  | Readonly<{ type: "locate"; page: number }>
  | Readonly<{ type: "syncFocus"; focus: string | null }>
  | Readonly<{ type: "restore"; focus: string | null; view: Pick<ExplorerState, "filter" | "page" | "pageSize"> }>;

/** 1-based table page containing the given 0-based index, or undefined when not in the table. */
export function pageForIndex(index: number, pageSize: PageSize): number | undefined {
  return index >= 0 ? Math.floor(index / pageSize) + 1 : undefined;
}

export function initialExplorerState(focus: string | null, view?: Pick<ExplorerState, "filter" | "page" | "pageSize"> | null): ExplorerState {
  return { selectedId: focus, external: null, filter: view?.filter ?? EMPTY_FILTER, page: view?.page ?? 1, pageSize: view?.pageSize ?? PAGE_SIZES[0], sheetOpen: false };
}

export function explorerReducer(state: ExplorerState, action: ExplorerAction): ExplorerState {
  switch (action.type) {
    case "select":
      return {
        ...state,
        selectedId: action.id,
        external: action.external,
        page: action.page !== undefined ? Math.max(1, action.page) : state.page,
        sheetOpen: action.openDetails ? true : state.sheetOpen,
      };
    case "filter":
      return { ...state, filter: { ...state.filter, ...action.patch }, page: 1 };
    case "clearFilters":
      return { ...state, filter: { ...EMPTY_FILTER, sort: state.filter.sort }, page: 1 };
    case "page":
      return { ...state, page: Math.max(1, action.page) };
    case "pageSize":
      return { ...state, pageSize: action.size, page: 1 };
    case "sheet":
      return state.sheetOpen === action.open ? state : { ...state, sheetOpen: action.open };
    case "locate":
      return { ...state, page: Math.max(1, action.page), sheetOpen: false };
    case "syncFocus": {
      const external = action.focus !== null && state.external?.id === action.focus ? state.external : null;
      return state.selectedId === action.focus && state.external === external
        ? state
        : { ...state, selectedId: action.focus, external };
    }
    case "restore":
      return initialExplorerState(action.focus, action.view);
  }
}

/**
 * Why a requested id could not be shown, by the server's verdict on it:
 * `unavailable` (the stratum has no result for it), `ineligible` (it has one, but
 * the plot's current filters exclude it), or `not_a_locus` (no verdict: the server
 * was not asked, or could not build the plot).
 */
export type MissingReason = "unavailable" | "ineligible" | "not_a_locus";

export type Missing = Readonly<{ id: string; reason: MissingReason }>;

export type Resolved = Readonly<{
  /** The locus the inspector shows, or null when there is nothing to show. */
  locus: Locus | null;
  /** A requested id that matched neither a locus nor a fetched variant, and why. */
  missing: Missing | null;
}>;

/**
 * Which locus is selected. Three cases, in order: a table locus by id; a plot
 * point or server-fetched variant that is not a table locus; otherwise the
 * strongest locus, with the unmatched id reported so the page can say so rather
 * than silently showing something else.
 *
 * `focusStatus` is the server's verdict on the `?focus=` it was asked about. It
 * only ever explains an UNMATCHED id, and the only unmatched id there can be is
 * that entry parameter: every selection made in the page is a table locus or a
 * plot point, which resolve.
 */
export function resolveSelection(
  loci: readonly Locus[],
  selectedId: string | null,
  external: Locus | null,
  fetched: Locus | null,
  focusStatus: FilteredWorkspaceData["focusStatus"] | null = null,
  lociById?: ReadonlyMap<string, Locus>,
): Resolved {
  if (selectedId === null) return { locus: loci[0] ?? null, missing: null };
  const inTable = lociById ? lociById.get(selectedId) : loci.find((locus) => locus.id === selectedId);
  if (inTable) return { locus: inTable, missing: null };
  if (fetched?.id === selectedId) return { locus: fetched, missing: null };
  if (external?.id === selectedId) return { locus: external, missing: null };
  const reason: MissingReason =
    focusStatus?.status === "unavailable" || focusStatus?.status === "ineligible" ? focusStatus.status : "not_a_locus";
  return { locus: loci[0] ?? null, missing: { id: selectedId, reason } };
}
