import { describe, expect, it, vi } from "vitest";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { upstreamStatisticsLink } from "@/lib/pheweb/upstream-download";
const context = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("@/lib/pheweb/dataset-context", () => ({ publicDatasetContext: () => context.value }));

describe("upstream complete-association entry points", () => {
  it("uses the exact declared CLSA group, without translating source AF filters to MAF", () => {
    const dataset = getDataset("clsa")!;
    context.value = { dataset, stratifications: new Map([["all-female", "all.female"]]) };
    const link = upstreamStatisticsLink(dataset, "BLD_LDL_COM", "all-female");
    const url = new URL(link!.href);
    expect(url.pathname).toBe("/api/v1/phenotypes/BLD_LDL_COM/.all.female/download");
    expect(Object.fromEntries(url.searchParams)).toEqual({ min_maf: "0", max_maf: "0.5", indel: "both" });
    expect(upstreamStatisticsLink(dataset, "BLD_LDL_COM", "unknown-group")).toBeNull();
  });

  it("offers the precise PheWeb 1 source page without claiming a full-file API", () => {
    const dataset = getDataset("ukb-topmed")!;
    context.value = { dataset };
    expect(upstreamStatisticsLink(dataset, "250.2", "study-cohort")).toEqual({ href: `${dataset.url}/pheno/250.2`, label: "Study download options" });
  });

  it("refuses unregistered origins, cross-dataset context and unsafe identities", () => {
    const dataset = getDataset("clsa")!;
    context.value = { dataset: getDataset("ukb-topmed")! };
    expect(upstreamStatisticsLink(dataset, "LDL", "all-combined")).toBeNull();
    context.value = { dataset, stratifications: new Map([["all-combined", "all.combined"]]) };
    expect(upstreamStatisticsLink({ ...dataset, url: "https://outside.test" }, "LDL", "all-combined")).toBeNull();
    expect(upstreamStatisticsLink(dataset, "../private", "all-combined")).toBeNull();
    expect(upstreamStatisticsLink(LOCAL_DATASET, "LDL", "group")).toBeNull();
  });
});
