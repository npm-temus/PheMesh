import { LOCAL_DATASET } from "@/lib/datasets";
import { describe, expect, it } from "vitest";
import { regionalImageMetadata, regionalVisualization } from "@/features/regional-page/export-metadata";
import { createVisualizationMetadata } from "@/features/visualizations-next/contracts";

const input = { dataset: LOCAL_DATASET,
  releaseId: "pheweb-test",
  trait: "dlab27_hba1c_percent",
  ancestry: "bangladesh" as const,
  window: { chrom: "11", start: 5026943, end: 5426943 },
  count: 697,
  pFloorActive: true,
  reference: "11:5226943:C:T",
  population: "SAS" as const,
  ldPanel: "1000G-FRZ09",
  geneSource: "LocusZoom portal (University of Michigan)",
  render: { width: 986, height: 584, devicePixelRatio: 1 },
};

describe("regionalImageMetadata", () => {
  it("states the release, series, window and what the image is of, in the shared export record", () => {
    const metadata = regionalImageMetadata(input);
    expect(metadata).toMatchObject({
      format: "png",
      releaseId: "pheweb-test",
      normalizedState: { trait: "dlab27_hba1c_percent", ancestry: "bangladesh", window: { chrom: "11", start: 5026943, end: 5426943 }, ldReference: "11:5226943:C:T", ldPopulation: "SAS" },
      visualization: { family: "regional", provenance: { ancestry: "bangladesh", cohort: "Local dataset" }, counts: { displayed: 697, aggregated: 0 } },
      content: { scope: "exact_eligible_rows", rowCount: 697, truncated: false },
      render: { width: 986, height: 584, scale: 2 },
    });
  });

  it("names its own transform, not the old region view's, because the picture is not the old one", () => {
    expect(regionalImageMetadata(input).visualization.provenance.transformVersions).toEqual({ regionalAssociation: "regional-locuszoom-v1" });
  });

  it("says what the colours are, and that there are none when LD was unavailable", () => {
    expect(regionalImageMetadata(input).scientificParameters.ldColouring).toBe("r2 against 11:5226943:C:T in 1000G-FRZ09 South Asian (SAS)");
    expect(regionalImageMetadata({ ...input, ldPanel: null }).scientificParameters.ldColouring).toBe("none");
  });

  it("carries its own legend: the reference, each LD bin in its colour, and what is gray", () => {
    const rows = regionalImageMetadata(input).scientificParameters.legendRows as Array<{ symbol: string; text: string; color: string }>;
    expect(rows[0]).toEqual({ symbol: "◆", color: "#9632b8", text: "Reference variant" });
    expect(rows.slice(1, 6).map((row) => row.color)).toEqual(["#9f1239", "#d95f02", "#0284c7", "#1d4ed8", "#1e293b"]);
    expect(rows[1].text).toBe("r² 0.8 - 1.0 with the reference");
    expect(rows.at(-1)).toEqual({ symbol: "●", color: "#6b7280", text: "No r² in the panel" });
  });

  it("does not describe LD colours the image does not have, and omits Reference variant when reference is null", () => {
    const rows = regionalImageMetadata({ ...input, ldPanel: null }).scientificParameters.legendRows as Array<{ text: string }>;
    expect(rows.map((row) => row.text)).toEqual(["Reference variant", "Association (no linkage disequilibrium colouring in this image)"]);
    const noRef = regionalImageMetadata({ ...input, ldPanel: null, reference: null }).scientificParameters.legendRows as Array<{ text: string }>;
    expect(noRef.map((row) => row.text)).toEqual(["Association (no linkage disequilibrium colouring in this image)"]);
  });

  it("omits Reference variant when referenceInView is false, and notes offscreen partial coverage", () => {
    const partial = regionalImageMetadata({
      ...input,
      referenceInView: false,
      partialLdCoverage: true,
    });
    const rows = partial.scientificParameters.legendRows as Array<{ symbol: string; text: string; color: string }>;
    expect(rows.some((row) => row.text === "Reference variant")).toBe(false);
    expect(rows.at(-1)).toEqual({
      symbol: "●",
      color: "#6b7280",
      text: "No r² in the panel or not queried (reference outside window)",
    });
    expect(partial.scientificParameters.ldColouring).toBe(
      "r2 against 11:5226943:C:T in 1000G-FRZ09 South Asian (SAS) (reference outside window; partial coverage)",
    );

    const offscreenNoLd = regionalImageMetadata({
      ...input,
      referenceInView: false,
      ldPanel: null,
    });
    expect((offscreenNoLd.scientificParameters.legendRows as Array<{ text: string }>).map((row) => row.text)).toEqual([
      "Association (no linkage disequilibrium colouring in this image)",
    ]);
    expect(offscreenNoLd.scientificParameters.ldColouring).toBe("none");
  });

  it("records where the gene models came from, and sets annotationProvider accurately", () => {
    expect(regionalImageMetadata(input).scientificParameters.annotationSource).toBe("LocusZoom portal (University of Michigan)");
    expect(regionalImageMetadata(input).scientificParameters.annotationProvider).toBe("LocusZoom portal (University of Michigan)");
    expect(regionalImageMetadata({ ...input, geneSource: null }).scientificParameters.annotationSource).toBe("none");
    expect(regionalImageMetadata({ ...input, geneSource: null, ldPanel: null }).scientificParameters.annotationProvider).toBe("none");
    expect(regionalImageMetadata({ ...input, geneSource: "Local gene list", ldPanel: null }).scientificParameters.annotationProvider).toBe("Local gene list");
  });

  it("warns that a p-value is plotted at the floor only when one is", () => {
    expect(regionalImageMetadata(input).visualization.warnings.map((warning) => warning.code)).toEqual(["p_value_floor"]);
    expect(regionalImageMetadata({ ...input, pFloorActive: false }).visualization.warnings).toEqual([]);
  });

  it("refuses an empty release, as every export record does", () => {
    expect(() => regionalImageMetadata({ ...input, releaseId: " " })).toThrow();
  });

  it("carries explicitly supplied dataset identity into image and table provenance", () => {
    const dataset = { ...LOCAL_DATASET, name: "Documented cohort R4", shortName: "Cohort R4" };
    expect(regionalImageMetadata({ ...input, dataset }).visualization.provenance.cohort).toBe(dataset.name);
    expect(regionalVisualization({ ...input, dataset, view: "rows" }).provenance.cohort).toBe(dataset.name);
  });
});

/**
 * The provenance block the data files (CSV, TSV, JSON) and the images share. The block below was
 * checked byte-for-byte against the two hand-written copies it replaced, so a change to it is a change
 * to what every regional download states about itself.
 */
describe("regionalVisualization", () => {
  const block = { releaseId: "pheweb-test", ancestry: "bangladesh" as const, count: 697, pFloorActive: true };

  it("states the release, the series, the count, the threshold and the p-value floor", () => {
    const expected = {
      family: "regional",
      provenance: {
        datasetId: "local",
        releaseId: "pheweb-test",
        sourceVersion: "pheweb-series-row-v1",
        transformVersions: { regionalAssociation: "exact-linear-region-v1" },
        genomeBuild: { value: "GRCh38", attestation: "configured_unattested" },
        ancestry: "bangladesh",
        cohort: "Local dataset",
      },
      counts: { tested: 697, eligible: 697, included: 697, displayed: 697, aggregated: 0 },
      thresholds: [{
        id: "genome-wide",
        label: "Genome-wide significance",
        pValue: 5e-8,
        boundary: "<=",
        method: "fixed genome-wide convention",
        alpha: null,
        denominator: null,
        family: "all exact association variants in the requested region",
      }],
      aggregation: { kind: "none", dimensions: [], retainedPointRule: null },
      pValueFloor: { negLog10: 323, wording: "at_or_below_floor" },
      warnings: [{ code: "p_value_floor", message: "At least one supplied p-value is plotted at or below the representable floor." }],
    };
    expect(regionalVisualization({ dataset: LOCAL_DATASET, ...block, view: "rows" })).toEqual(expected);
    // and it is a record the shared validator accepts unchanged
    expect(createVisualizationMetadata(regionalVisualization({ dataset: LOCAL_DATASET, ...block, view: "rows" }))).toEqual(expected);
  });

  it("differs between the picture and the data files in the transform version and nothing else", () => {
    const image = regionalVisualization({ dataset: LOCAL_DATASET, ...block, view: "image" });
    const rows = regionalVisualization({ dataset: LOCAL_DATASET, ...block, view: "rows" });
    expect(image.provenance.transformVersions).toEqual({ regionalAssociation: "regional-locuszoom-v1" });
    expect(rows.provenance.transformVersions).toEqual({ regionalAssociation: "exact-linear-region-v1" });
    const withoutTransform = (v: typeof image) => ({ ...v, provenance: { ...v.provenance, transformVersions: {} } });
    expect(withoutTransform(image)).toEqual(withoutTransform(rows));
  });

  it("warns about the floor only when a p-value is at it", () => {
    expect(regionalVisualization({ dataset: LOCAL_DATASET, ...block, pFloorActive: false, view: "rows" }).warnings).toEqual([]);
  });
});
