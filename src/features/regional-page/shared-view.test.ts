import { describe, expect, it } from "vitest";
import { getDataset } from "@/lib/datasets";
import { INVALID_VIEW_NOTICE } from "@/features/sharing/view-state";
import { DEFAULT_REGION_VIEW, parseRegionSharedView, regionViewHref } from "./shared-view";

const window = { chrom: "1", start: 100_000, end: 200_000 };
const sourceWindow = { chrom: "1", start: 50_000, end: 250_000 };

describe("regional shared views", () => {
  it("keeps visible window, table window, selection and LD reference independent", () => {
    const state = { selected: "1:140000:A:G", reference: "1:90000:C:T", population: "SAS" as const, genesFilter: "all" as const, labelCatalog: true, legendShown: false, order: "position" as const, page: 2, pageSize: 25 as const };
    const href = regionViewHref({ dataset: getDataset("clsa")!, trait: "t", ancestry: "all-female", window, sourceWindow, state, snapshotId: "snapshot-source" });
    const url = new URL(href, "https://example.test");
    expect(decodeURIComponent(url.pathname)).toBe("/datasets/clsa/region/t/1:100000-200000");
    expect(url.searchParams.get("focus")).toBeNull();
    expect(parseRegionSharedView(url.searchParams, window, "GRCh38")).toEqual({ state, sourceWindow, expectedSnapshot: "snapshot-source", notice: null, requested: true });
  });

  it("preserves an explicit cleared selection and no LD reference", () => {
    const href = regionViewHref({ dataset: getDataset("clsa")!, trait: "t", ancestry: "all-female", window, sourceWindow: window, state: DEFAULT_REGION_VIEW });
    const parsed = parseRegionSharedView(new URL(href, "https://example.test").searchParams, window, "GRCh38");
    expect(parsed.state?.selected).toBeNull();
    expect(parsed.state?.reference).toBeNull();
  });

  it("leaves legacy focus links unchanged and maps the legacy pvalue sort vocabulary", () => {
    expect(parseRegionSharedView({ focus: "1:100000:A:G", pop: "SAS" }, window, "GRCh38").state).toBeNull();
    expect(parseRegionSharedView({ view: "1", sort: "pvalue" }, window, "GRCh38").state?.order).toBe("p");
  });

  it.each(["1:1-900000", "2:50000-250000", "1:150000-250000", "1:1000000000-1000100000"])("refuses a source window that cannot cover this view (%s)", (rows) => {
    const parsed = parseRegionSharedView({ view: "1", rows }, window, "GRCh38");
    expect(parsed.sourceWindow).toEqual(window);
    expect(parsed.notice).toBe(INVALID_VIEW_NOTICE);
  });

  it("does not attach a stale loaded-window snapshot after panning outside its coverage", () => {
    const href = regionViewHref({ dataset: getDataset("clsa")!, trait: "t", ancestry: "all-female", window: { ...window, start: 500_000, end: 600_000 }, sourceWindow, state: DEFAULT_REGION_VIEW, snapshotId: "stale-snapshot" });
    const params = new URL(href, "https://example.test").searchParams;
    expect(params.has("snapshot")).toBe(false);
    expect(params.has("rows")).toBe(false);
  });

  it("rejects wrong-chromosome variants, invalid enums, unbounded pages and duplicate values", () => {
    const parsed = parseRegionSharedView({ view: "1", selected: "2:100000:A:G", ldRef: "%", pop: "UNKNOWN", genes: "unknown", catalog: "true", page: "999999999", pageSize: "999", sort: ["p", "position"] }, window, "GRCh38");
    expect(parsed.state).toEqual(DEFAULT_REGION_VIEW);
    expect(parsed.notice).toBe(INVALID_VIEW_NOTICE);
  });
});
