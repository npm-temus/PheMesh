import { describe, expect, it } from "vitest";
import { getDataset } from "@/lib/datasets";
import { comparisonHref, comparisonParams, comparisonViewHref, parseComparisonQuery, parseComparisonView } from "./state";
import { COMPARISON_WINDOW } from "./test-fixtures";
const dataset = getDataset("clsa")!;
describe("comparison state", () => {
  it("round-trips ordered groups, window, independent selection/reference/populations and snapshot", () => {
    const query = { mode: "region" as const, trait: "t", groups: ["group-b", "group-a"] as const, window: COMPARISON_WINDOW };
    const view = { selected: "1:1100:A:G", reference: "1:1500:C:T", populations: ["SAS", "EUR"] as const, page: 3, order: "p" as const };
    const url = new URL(comparisonViewHref(dataset, query, view, "snapshot-pair"), "https://example.test");
    expect(url.pathname).toBe("/datasets/clsa/compare/t/1%3A1000-2000");
    expect(parseComparisonQuery(comparisonParams(query), dataset)).toEqual(query);
    expect(parseComparisonView(url.searchParams, "1")).toEqual({ view, expectedSnapshot: "snapshot-pair", invalid: false });
    expect(comparisonHref(dataset, { ...query, mode: "miami", window: null })).toBe("/datasets/clsa/compare/t?left=group-b&right=group-a");
  });
  it("rejects repeated/same groups, unconfirmed builds, over-wide regions and malformed settings", () => {
    const params = new URLSearchParams({ mode: "region", trait: "t", left: "group-a", right: "group-a", region: "1:1-1000" });
    expect(parseComparisonQuery(params, dataset)).toBeNull();
    params.set("right", "group-b"); params.append("left", "group-b");
    expect(parseComparisonQuery(params, dataset)).toBeNull();
    params.delete("left"); params.set("left", "group-a");
    expect(parseComparisonQuery(params, { ...dataset, genomeBuild: null })).toBeNull();
    params.set("region", "1:1-1000000");
    expect(parseComparisonQuery(params, dataset)).toBeNull();
    expect(parseComparisonView(new URLSearchParams({ view: "1", selected: "2:1200:A:G", popA: "invalid", page: "-1" }), "1").invalid).toBe(true);
  });

  it("rejects unsupported view versions, duplicate params, and empty population params cleanly", () => {
    // Unsupported view version resets all settings and snapshot rather than applying them.
    const unsupported = parseComparisonView(
      new URLSearchParams({ view: "2", selected: "1:1100:A:G", ldRef: "1:1500:C:T", popA: "EUR", popB: "SAS", page: "3", sort: "p", snapshot: "snap-1" }),
      "1",
    );
    expect(unsupported).toEqual({
      view: { selected: null, reference: null, populations: ["ALL", "ALL"], page: 1, order: "position" },
      expectedSnapshot: null,
      invalid: true,
    });

    // Duplicate params reject the duplicated field instead of applying the first copy.
    const dupPage = new URLSearchParams([["view", "1"], ["page", "2"], ["page", "3"], ["sort", "p"]]);
    expect(parseComparisonView(dupPage, "1")).toEqual({
      view: { selected: null, reference: null, populations: ["ALL", "ALL"], page: 1, order: "p" },
      expectedSnapshot: null,
      invalid: true,
    });

    // Duplicate view version resets everything.
    const dupView = new URLSearchParams([["view", "1"], ["view", "1"], ["sort", "p"]]);
    expect(parseComparisonView(dupView, "1")).toEqual({
      view: { selected: null, reference: null, populations: ["ALL", "ALL"], page: 1, order: "position" },
      expectedSnapshot: null,
      invalid: true,
    });

    // Empty popA / popB strings are caught as invalid instead of silently passing.
    expect(parseComparisonView(new URLSearchParams({ view: "1", popA: "", popB: "EUR" }), "1")).toEqual({
      view: { selected: null, reference: null, populations: ["ALL", "EUR"], page: 1, order: "position" },
      expectedSnapshot: null,
      invalid: true,
    });
    expect(parseComparisonView(new URLSearchParams({ view: "1", popA: "EUR", popB: "" }), "1")).toEqual({
      view: { selected: null, reference: null, populations: ["EUR", "ALL"], page: 1, order: "position" },
      expectedSnapshot: null,
      invalid: true,
    });
  });
});
