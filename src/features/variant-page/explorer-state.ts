import { EMPTY_FILTER, PAGE_SIZES, type SortKey, type TableFilter } from "@/features/variant-page/table-model";
import type { Ancestry } from "@/lib/ancestry";

/**
 * Everything the reader can change on the page.
 *
 * Only `focus` is mirrored into the URL (it is the shareable part, and the only
 * param the server canonicalises). Search text, sort order, category and paging
 * are deliberately session-local: putting them in the URL would mean each
 * keystroke rewrites history and every shared link carries a half-typed query.
 */
export type ExplorerState = Readonly<{
  /** The phenotype the reader chose, or null while the strongest result is shown by default. */
  focus: string | null;
  filter: TableFilter;
  page: number;
  pageSize: number;
  /** The bottom sheet below 1100px. Above it the rail is always shown, and the explorer never sets this there. */
  sheetOpen: boolean;
  notesOpen: boolean;
  landscapeOpen: boolean;
}>;

export type ExplorerAction =
  | Readonly<{ type: "select"; code: string; openDetails: boolean }>
  /** Reconcile the focus carried in from the URL / parent after mount. */
  | Readonly<{ type: "syncFocus"; focus: string | null }>
  /** Jump to a phenotype found by name. `page` is the table page it is on, or null when it is filtered out. */
  | Readonly<{ type: "find"; code: string; page: number | null }>
  | Readonly<{ type: "filter"; patch: Partial<TableFilter> }>
  | Readonly<{ type: "sortByAncestry"; ancestry: Ancestry }>
  | Readonly<{ type: "clearFilters" }>
  | Readonly<{ type: "page"; page: number }>
  | Readonly<{ type: "pageSize"; size: number }>
  | Readonly<{ type: "sheet"; open: boolean }>
  | Readonly<{ type: "toggleNotes" }>
  | Readonly<{ type: "toggleLandscape" }>;

export function initialExplorerState(focus: string | null): ExplorerState {
  return {
    focus,
    filter: EMPTY_FILTER,
    page: 1,
    pageSize: PAGE_SIZES[0],
    sheetOpen: false,
    notesOpen: false,
    landscapeOpen: true,
  };
}

export function explorerReducer(state: ExplorerState, action: ExplorerAction): ExplorerState {
  switch (action.type) {
    case "select":
      return { ...state, focus: action.code, sheetOpen: action.openDetails ? true : state.sheetOpen };
    case "syncFocus":
      return state.focus === action.focus ? state : { ...state, focus: action.focus };
    case "find":
      return { ...state, focus: action.code, page: action.page ?? state.page };
    case "filter":
      return { ...state, filter: { ...state.filter, ...action.patch }, page: 1 };
    case "sortByAncestry": {
      // Clicking the column that is already the sort puts the strongest-anywhere order back.
      const key: SortKey = `anc:${action.ancestry}`;
      return { ...state, filter: { ...state.filter, sort: state.filter.sort === key ? "p" : key }, page: 1 };
    }
    case "clearFilters":
      // The sort is how the reader is reading the table, not a filter on it.
      return { ...state, filter: { ...EMPTY_FILTER, sort: state.filter.sort }, page: 1 };
    case "page":
      return { ...state, page: Math.max(1, action.page) };
    case "pageSize":
      return { ...state, pageSize: action.size, page: 1 };
    case "sheet":
      return state.sheetOpen === action.open ? state : { ...state, sheetOpen: action.open };
    case "toggleNotes":
      return { ...state, notesOpen: !state.notesOpen };
    case "toggleLandscape":
      return { ...state, landscapeOpen: !state.landscapeOpen };
  }
}
