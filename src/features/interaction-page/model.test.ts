import { describe, expect, it } from "vitest";
import { tooltipRows } from "@/features/phenotype-page/plot-tooltip";
import { INTERACTION_DATA as data } from "./test-fixtures";
import { interactionPresentation } from "./model";

describe("interaction chart presentation boundary", () => {
  it("preserves every supplied row without additive significance, clustering or drill-down destinations", () => {
    const { loci, model } = interactionPresentation(data);
    expect(loci.every((locus) => !locus.isLocus)).toBe(true);
    expect(model.points).toHaveLength(data.points.length);
    expect(model.points.every((point) => !point.isPeakCandidate && !point.isGenomeWideSignificant)).toBe(true);
    expect(model.points[0]).not.toHaveProperty("regionHref");
    expect(model.summaryBins).toEqual(data.ranges);
    expect(model.summaryBins?.[0]).not.toHaveProperty("count");
  });

  it("retains supplied model/N/consequence in the interaction hover card", () => {
    const { model } = interactionPresentation(data);
    const point = model.points.find((point) => point.variantId === "1:100:A:G")!;
    expect(point).toMatchObject({ sourceTest: "CUSTOM_GxSex", numSamples: 977, consequence: "intron_variant", beta: -1.5, af: 0.8 });
    const rows = tooltipRows(point, undefined, true);
    expect(rows).toEqual(expect.arrayContaining([{ label: "Samples (N)", value: "977" }, { label: "Source test", value: "CUSTOM_GxSex" }, { label: "Consequence", value: "intron_variant" }]));
    expect(rows.some((row) => row.label.includes("Significant"))).toBe(false);
  });
});
