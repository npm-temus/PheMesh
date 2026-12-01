import { describe, expect, it } from "vitest";
import { explorerReducer, initialExplorerState, type ExplorerAction, type ExplorerState } from "@/features/variant-page/explorer-state";
import { EMPTY_FILTER, PAGE_SIZES } from "@/features/variant-page/table-model";

const start = () => initialExplorerState(null);
const reduce = (state: ExplorerState, ...actions: ExplorerAction[]) => actions.reduce(explorerReducer, state);

describe("explorer state", () => {
  it("starts on the strongest result, unfiltered, on the first page, with the landscape showing", () => {
    expect(start()).toEqual({
      focus: null, filter: EMPTY_FILTER, page: 1, pageSize: PAGE_SIZES[0],
      sheetOpen: false, notesOpen: false, landscapeOpen: true,
    });
  });

  it("starts on a phenotype the URL asked for", () => {
    expect(initialExplorerState("bmi").focus).toBe("bmi");
  });

  it("selects a phenotype, and only a click (not stepping with the keyboard) opens the sheet", () => {
    expect(reduce(start(), { type: "select", code: "bmi", openDetails: true })).toMatchObject({ focus: "bmi", sheetOpen: true });
    expect(reduce(start(), { type: "select", code: "bmi", openDetails: false })).toMatchObject({ focus: "bmi", sheetOpen: false });
  });

  it("keeps the sheet open when the selection changes without asking to open it", () => {
    const open = reduce(start(), { type: "select", code: "a", openDetails: true });
    expect(reduce(open, { type: "select", code: "b", openDetails: false })).toMatchObject({ focus: "b", sheetOpen: true });
  });

  it("jumps to a found phenotype, moving to its page only when it is in the filtered table", () => {
    const onPage3 = reduce(start(), { type: "page", page: 5 });
    expect(reduce(onPage3, { type: "find", code: "x", page: 2 })).toMatchObject({ focus: "x", page: 2 });
    // Filtered out of the table: the page stays where the reader was.
    expect(reduce(onPage3, { type: "find", code: "x", page: null })).toMatchObject({ focus: "x", page: 5 });
  });

  it("does not open the sheet on its own when a phenotype is found", () => {
    expect(reduce(start(), { type: "find", code: "x", page: 1 }).sheetOpen).toBe(false);
  });

  it("returns to page 1 whenever a filter changes", () => {
    const state = reduce(start(), { type: "page", page: 4 }, { type: "filter", patch: { query: "bmi" } });
    expect(state).toMatchObject({ page: 1, filter: { query: "bmi" } });
    expect(reduce(state, { type: "page", page: 3 }, { type: "filter", patch: { significantOnly: true } }).page).toBe(1);
  });

  it("merges a filter patch instead of replacing the filter", () => {
    const state = reduce(start(), { type: "filter", patch: { query: "a" } }, { type: "filter", patch: { category: "Lipids" } });
    expect(state.filter).toEqual({ ...EMPTY_FILTER, query: "a", category: "Lipids" });
  });

  it("sorts by an ancestry, and sorting by it again puts the strongest-anywhere order back", () => {
    const sorted = reduce(start(), { type: "page", page: 3 }, { type: "sortByAncestry", ancestry: "bangladesh" });
    expect(sorted).toMatchObject({ filter: { sort: "anc:bangladesh" }, page: 1 });
    expect(reduce(sorted, { type: "sortByAncestry", ancestry: "bangladesh" }).filter.sort).toBe("p");
    // A different ancestry replaces it rather than toggling off.
    expect(reduce(sorted, { type: "sortByAncestry", ancestry: "srilanka" }).filter.sort).toBe("anc:srilanka");
  });

  it("clears the filters but keeps how the reader is sorting", () => {
    const state = reduce(
      start(),
      { type: "filter", patch: { query: "q", category: "Lipids", significantOnly: true, sort: "effect" } },
      { type: "page", page: 2 },
      { type: "clearFilters" },
    );
    expect(state.filter).toEqual({ ...EMPTY_FILTER, sort: "effect" });
    expect(state.page).toBe(1);
  });

  it("never goes below page 1, and changing the page size returns to page 1", () => {
    expect(reduce(start(), { type: "page", page: -3 }).page).toBe(1);
    expect(reduce(start(), { type: "page", page: 4 }, { type: "pageSize", size: 100 })).toMatchObject({ page: 1, pageSize: 100 });
  });

  it("opens and closes the sheet, the notes and the landscape independently", () => {
    expect(reduce(start(), { type: "sheet", open: true }).sheetOpen).toBe(true);
    expect(reduce(start(), { type: "sheet", open: true }, { type: "sheet", open: false }).sheetOpen).toBe(false);
    expect(reduce(start(), { type: "toggleNotes" }).notesOpen).toBe(true);
    expect(reduce(start(), { type: "toggleNotes" }, { type: "toggleNotes" }).notesOpen).toBe(false);
    const hidden = reduce(start(), { type: "toggleLandscape" });
    expect(hidden).toMatchObject({ landscapeOpen: false, notesOpen: false, sheetOpen: false });
    expect(reduce(hidden, { type: "toggleLandscape" }).landscapeOpen).toBe(true);
  });

  it("does not mutate the state it was given", () => {
    const before = start();
    const frozen = JSON.stringify(before);
    reduce(before, { type: "filter", patch: { query: "x" } }, { type: "sortByAncestry", ancestry: "pakistan" }, { type: "clearFilters" });
    expect(JSON.stringify(before)).toBe(frozen);
  });
});
