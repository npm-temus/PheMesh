import { describe, expect, it } from "vitest";
import { explorerReducer, initialExplorerState, pageForIndex, resolveSelection } from "@/features/phenotype-page/explorer-state";
import { LOCI, locus } from "@/features/phenotype-page/test-fixtures";

describe("explorerReducer", () => {
  const start = initialExplorerState(null);

  it("selects a locus and opens the sheet only when asked", () => {
    expect(explorerReducer(start, { type: "select", id: LOCI[1].id, external: null, openDetails: false })).toMatchObject({ selectedId: LOCI[1].id, sheetOpen: false });
    expect(explorerReducer(start, { type: "select", id: LOCI[1].id, external: null, openDetails: true }).sheetOpen).toBe(true);
  });

  it("auto-paginates when select carries a target page and preserves page when omitted", () => {
    expect(pageForIndex(-1, 10)).toBeUndefined();
    expect(pageForIndex(0, 10)).toBe(1);
    expect(pageForIndex(10, 10)).toBe(2);
    expect(pageForIndex(25, 25)).toBe(2);

    const moved = explorerReducer(start, { type: "select", id: LOCI[1].id, external: null, openDetails: false, page: 3 });
    expect(moved).toMatchObject({ selectedId: LOCI[1].id, page: 3 });
    const kept = explorerReducer(moved, { type: "select", id: LOCI[2].id, external: null, openDetails: false });
    expect(kept).toMatchObject({ selectedId: LOCI[2].id, page: 3 });
  });

  it("keeps a plot point that is not a table locus until the next pick replaces it", () => {
    const point = locus({ id: "7:1:A:C", p: 1e-7, isLocus: false });
    const onPoint = explorerReducer(start, { type: "select", id: point.id, external: point, openDetails: true });
    expect(onPoint).toMatchObject({ selectedId: point.id, external: point, sheetOpen: true });
    expect(explorerReducer(onPoint, { type: "select", id: LOCI[1].id, external: null, openDetails: false })).toMatchObject({ selectedId: LOCI[1].id, external: null });
  });

  it("returns to page one whenever the search or sort changes, so a short result list is never an empty page", () => {
    const onPageFour = explorerReducer(start, { type: "page", page: 4 });
    expect(explorerReducer(onPageFour, { type: "filter", patch: { query: "poc" } }).page).toBe(1);
    expect(explorerReducer(onPageFour, { type: "pageSize", size: 25 }).page).toBe(1);
  });

  it("clears the search but keeps the sort order", () => {
    const state = explorerReducer(explorerReducer(start, { type: "filter", patch: { query: "poc", sort: "af" } }), { type: "clearFilters" });
    expect(state.filter).toEqual({ query: "", sort: "af" });
  });

  it("closes the sheet when the reader asks to see the row", () => {
    const open = explorerReducer(start, { type: "sheet", open: true });
    expect(explorerReducer(open, { type: "locate", page: 3 })).toMatchObject({ page: 3, sheetOpen: false });
  });

  it("returns state unchanged when sheet action keeps the same open value", () => {
    expect(explorerReducer(start, { type: "sheet", open: false })).toBe(start);
    const open = explorerReducer(start, { type: "sheet", open: true });
    expect(explorerReducer(open, { type: "sheet", open: true })).toBe(open);
  });

  it("reconciles focus changes while keeping table settings and matching external points", () => {
    const point = locus({ id: "7:1:A:C", p: 1e-7, isLocus: false });
    const filtered = explorerReducer(start, { type: "filter", patch: { query: "ADIPOQ", sort: "gene" } });
    const synced = explorerReducer(filtered, { type: "syncFocus", focus: LOCI[1].id });
    expect(synced).toMatchObject({ selectedId: LOCI[1].id, external: null, filter: { query: "ADIPOQ", sort: "gene" } });
    expect(explorerReducer(synced, { type: "syncFocus", focus: LOCI[1].id })).toBe(synced);

    const onPoint = explorerReducer(filtered, { type: "select", id: point.id, external: point, openDetails: false });
    expect(explorerReducer(onPoint, { type: "syncFocus", focus: point.id })).toBe(onPoint);
    expect(explorerReducer(onPoint, { type: "syncFocus", focus: null })).toMatchObject({ selectedId: null, external: null, filter: { query: "ADIPOQ", sort: "gene" } });
  });
});

describe("resolveSelection", () => {
  it("defaults to the strongest locus", () => {
    expect(resolveSelection(LOCI, null, null, null)).toEqual({ locus: LOCI[0], missing: null });
  });

  it("finds a table locus by id", () => {
    expect(resolveSelection(LOCI, LOCI[2].id, null, null).locus).toBe(LOCI[2]);
    const lociById = new Map(LOCI.map((entry) => [entry.id, entry]));
    expect(resolveSelection(LOCI, LOCI[2].id, null, null, null, lociById)).toEqual({ locus: LOCI[2], missing: null });
    expect(resolveSelection(LOCI, "9:9:A:C", null, null, null, lociById)).toEqual({
      locus: LOCI[0],
      missing: { id: "9:9:A:C", reason: "not_a_locus" },
    });
  });

  it("shows the exact row the server fetched for an id that is not a table locus", () => {
    const fetched = locus({ id: "7:1:A:C", p: 1e-7, isLocus: false, beta: 0.5 });
    expect(resolveSelection(LOCI, fetched.id, null, fetched)).toEqual({ locus: fetched, missing: null });
  });

  it("shows a plot point that is not a table locus, without a missing note", () => {
    const point = locus({ id: "7:1:A:C", p: 1e-7, isLocus: false });
    expect(resolveSelection(LOCI, point.id, point, null)).toEqual({ locus: point, missing: null });
  });

  it("lets a table locus win over a plot point of the same id, as the hover card does", () => {
    const point = locus({ id: LOCI[1].id, p: LOCI[1].p, isLocus: false, sig: 99 });
    expect(resolveSelection(LOCI, LOCI[1].id, point, null).locus).toBe(LOCI[1]);
  });

  it("prefers the row the server fetched over a point clicked earlier, which was taken from an older plot", () => {
    const point = locus({ id: "7:1:A:C", p: 1e-7, isLocus: false, beta: 0.4 });
    const fetched = locus({ id: "7:1:A:C", p: 1e-7, isLocus: false, beta: 0.5 });
    expect(resolveSelection(LOCI, point.id, point, fetched).locus).toBe(fetched);
  });

  it("ignores a plot point left over from an earlier pick", () => {
    const stale = locus({ id: "7:1:A:C", p: 1e-7, isLocus: false });
    expect(resolveSelection(LOCI, "9:9:A:C", stale, null)).toEqual({ locus: LOCI[0], missing: { id: "9:9:A:C", reason: "not_a_locus" } });
  });

  it("falls back to the strongest locus and reports the id it could not find", () => {
    expect(resolveSelection(LOCI, "9:9:A:C", null, null)).toEqual({ locus: LOCI[0], missing: { id: "9:9:A:C", reason: "not_a_locus" } });
  });

  it("has nothing to show for a stratum with no loci", () => {
    expect(resolveSelection([], null, null, null)).toEqual({ locus: null, missing: null });
  });

  describe("why an id was not found, by the server's verdict on it", () => {
    const id = "9:9:A:C";
    const reasonFor = (focusStatus: Parameters<typeof resolveSelection>[4]) => resolveSelection(LOCI, id, null, null, focusStatus).missing?.reason;

    it("says the stratum has no result for it when the server found none", () => {
      expect(reasonFor({ status: "unavailable", code: "variant_not_found", requestedVariantId: id })).toBe("unavailable");
    });

    it("says the plot's filters exclude it when the server found it but filtered it out", () => {
      expect(reasonFor({ status: "ineligible", requestedVariantId: id })).toBe("ineligible");
    });

    it("keeps the general reason when the server gave no verdict on it", () => {
      expect(reasonFor({ status: "not_requested" })).toBe("not_a_locus");
      expect(reasonFor(null)).toBe("not_a_locus");
      expect(reasonFor(undefined)).toBe("not_a_locus");
    });

    it("has no reason to give once the id resolves, whatever the status says", () => {
      const status = { status: "unavailable", code: "variant_not_found", requestedVariantId: LOCI[1].id } as const;
      expect(resolveSelection(LOCI, LOCI[1].id, null, null, status)).toEqual({ locus: LOCI[1], missing: null });
    });
  });
});
