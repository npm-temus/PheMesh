import { describe, expect, it } from "vitest";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { INVALID_VIEW_NOTICE, UNSUPPORTED_VIEW_NOTICE, sourceChangedNotice } from "@/features/sharing/view-state";
import { parsePhenotypeSharedView, phenotypeViewHref } from "./shared-view";

describe("phenotype shared views", () => {
  it.each([LOCAL_DATASET, getDataset("clsa")!])("round-trips filters, selection and table settings in $id", (dataset) => {
    const href = phenotypeViewHref({ dataset, trait: "trait/with punctuation", ancestry: "european-female", selected: "chr1-100-A-G", preset: "snv:custom:0.02:0.2", consequence: "lof", table: { filter: { query: "APOA5 & rs123", sort: "gene" }, page: 3, pageSize: 25 }, snapshotId: "snapshot-123" });
    const url = new URL(href, "https://example.test");
    expect(url.pathname).toBe(`${dataset.source === "public" ? "/datasets/clsa" : ""}/pheno/trait%2Fwith%20punctuation`);
    expect(url.searchParams.get("afFilterPreset")).toBe("snv:custom:0.02:0.2");
    expect(url.searchParams.get("csq")).toBe("lof");
    expect(url.searchParams.get("ancestry")).toBe("european-female");
    expect(parsePhenotypeSharedView(url.searchParams)).toEqual({ state: { filter: { query: "APOA5 & rs123", sort: "gene" }, page: 3, pageSize: 25 }, focus: "1:100:A:G", expectedSnapshot: "snapshot-123", notice: null, requested: true });
  });

  it("leaves ordinary and legacy focus links to the existing page parser", () => {
    expect(parsePhenotypeSharedView({ focus: "chr1-100-A-G", q: "not restored" }).state).toBeNull();
    expect(parsePhenotypeSharedView({ focus: "invalid" }).notice).toBeNull();
  });

  it("resets malformed or duplicate shared fields and reports the fallback", () => {
    const parsed = parsePhenotypeSharedView(new URLSearchParams({ view: "1", focus: "%", q: "x".repeat(201), page: "-9", pageSize: "10000", sort: "injected", snapshot: "https://evil.test" }));
    expect(parsed.state).toEqual({ filter: { query: "", sort: "pval" }, page: 1, pageSize: 10 });
    expect(parsed.focus).toBeNull();
    expect(parsed.expectedSnapshot).toBeNull();
    expect(parsed.notice).toBe(INVALID_VIEW_NOTICE);
    expect(parsePhenotypeSharedView({ view: "1", sort: ["gene", "af"] }).notice).toBe(INVALID_VIEW_NOTICE);
    expect(parsePhenotypeSharedView({ view: "2", page: "2" }).notice).toBe(UNSUPPORTED_VIEW_NOTICE);
  });

  it("validates the csq parameter on shared views", () => {
    for (const valid of ["all", "lof", "nonsyn"]) {
      expect(parsePhenotypeSharedView(new URLSearchParams({ view: "1", csq: valid })).notice).toBeNull();
    }
    expect(parsePhenotypeSharedView(new URLSearchParams({ view: "1", csq: "bogus" })).notice).toBe(INVALID_VIEW_NOTICE);
    expect(parsePhenotypeSharedView(new URLSearchParams({ view: "1", csq: "" })).notice).toBe(INVALID_VIEW_NOTICE);
    expect(parsePhenotypeSharedView({ view: "1", csq: ["lof", "nonsyn"] }).notice).toBe(INVALID_VIEW_NOTICE);
  });

  it("preserves plot=qq and optional qqRank in shared links and validates the plot parameter", () => {
    const href = phenotypeViewHref({
      dataset: getDataset("clsa")!,
      trait: "BLD_MPV_COM",
      ancestry: "all-combined",
      selected: null,
      preset: "all:all",
      consequence: "all",
      plot: "qq",
      qqRank: "all-maf:1",
      table: { filter: { query: "", sort: "pval" }, page: 1, pageSize: 10 },
      snapshotId: "snapshot-qq",
    });
    const url = new URL(href, "https://example.test");
    expect(url.searchParams.get("plot")).toBe("qq");
    expect(url.searchParams.get("qqRank")).toBe("all-maf:1");
    expect(parsePhenotypeSharedView(url.searchParams).notice).toBeNull();
    expect(parsePhenotypeSharedView(new URLSearchParams({ view: "1", plot: "manhattan" })).notice).toBeNull();
    expect(parsePhenotypeSharedView(new URLSearchParams({ view: "1", plot: "bogus" })).notice).toBe(INVALID_VIEW_NOTICE);
  });

  it("compares source identity only when both identities are supplied", () => {
    expect(sourceChangedNotice("snapshot-a", "snapshot-b")).toMatch(/results have changed/);
    expect(sourceChangedNotice("snapshot-a", "snapshot-a")).toBeNull();
    expect(sourceChangedNotice("snapshot-a", null)).toBeNull();
  });
});
