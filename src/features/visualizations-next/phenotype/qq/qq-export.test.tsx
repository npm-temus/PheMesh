import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { createVisualizationMetadata } from "@/features/visualizations-next/contracts";
import { createExportMetadata } from "@/features/visualizations-next/export-metadata";
import {
  VECTOR_EXPORT_FAMILIES,
  preflightSvgExport,
  renderVectorSvg,
} from "@/features/visualizations-next/export/svg-export";
import { QqChart } from "@/features/visualizations-next/phenotype/qq/qq-chart";
import { buildQqModel } from "@/features/visualizations-next/phenotype/qq/qq-model";
import { qqFixtureSource } from "@/features/visualizations-next/phenotype/qq/qq-fixture";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

/**
 * THE DOWNLOAD, ACTUALLY RUN.
 *
 * `qq-chart.test.tsx` asserts the DOM SHAPE the exporter requires -- first svg,
 * viewBox, nested-svg extents, no canvas, one `data-export-exclude`. None of
 * that calls the exporter, and this redesign moved three things on that path at
 * once: the frame from 600×560 to 1200×680, `qqMetadata.thresholds` from empty
 * to one entry (which changes the export header height), and the `strata` array
 * from four elements to at most one (which is what the exported legend names).
 * So this renders the real chart, hands its first svg to the real
 * `renderVectorSvg`, and reads the bytes that come back.
 *
 * jsdom has no layout and no font loading, so the three browser hooks
 * `renderVectorSvg` already accepts for testing are supplied: a resolved
 * `fontsReady`, a `getComputedStyle` that returns real (empty) declarations,
 * and a monospace text measurer.
 */

const model = buildQqModel(qqFixtureSource(), SAMPLE_LOOKUP);
const allMaf = model.series[0];
const subThreshold = model.series[1];
const stratum = model.series[4];

const visualization = createVisualizationMetadata({
  family: "qq",
  provenance: {
    releaseId: "release-test",
    sourceVersion: "association-record-v2",
    transformVersions: { qq: "qq-test-1" },
    genomeBuild: { value: "GRCh38", attestation: "configured_unattested" },
    ancestry: "chinese",
    cohort: "Local dataset",
  },
  counts: {
    tested: 100_000, eligible: 100_000, included: 100_000,
    displayed: model.displayedRankCount, aggregated: 100_000 - model.displayedRankCount,
  },
  thresholds: [{
    id: "genome-wide", label: "Genome-wide significance", pValue: 5e-8, boundary: "<=",
    method: "fixed genome-wide convention", alpha: null, denominator: null,
    family: "all tested association records",
  }],
  aggregation: {
    kind: "binned", dimensions: ["rank"],
    retainedPointRule: "Retain only deterministic ranks supplied by the validated QQ artifact.",
  },
  pValueFloor: { negLog10: 323, wording: "at_or_below_floor" },
  warnings: [],
});

/* The same `scientificParameters` shape `qq-workspace.tsx` builds. Restated
   here rather than imported because the workspace builds it inside a closure
   over its own state; `qq-workspace.test.tsx` is what asserts the workspace
   actually produces it. */
function exportMetadata(
  format: "png" | "svg",
  series: typeof allMaf,
  projection: "quantile" | "deviation",
) {
  return createExportMetadata({
    format,
    releaseId: "release-test",
    normalizedState: { trait: model.trait, ancestry: model.ancestry, focus: series.points[0].id },
    visualization,
    content: {
      scope: "displayed_subset",
      rowCount: series.points.length,
      truncated: false,
      parts: [{ name: "supplied_rank_rows", scope: "displayed_subset", rowCount: series.points.length }],
    },
    scientificParameters: {
      confidence: model.parameters.confidence,
      algorithmVersion: model.parameters.algorithmVersion,
      overallCount: model.parameters.overallCount,
      strata: series.kind === "stratum"
        ? [{
            ...model.parameters.strata[model.series.indexOf(series) - 1],
            label: series.label, color: series.color, drawn: true,
          }]
        : [],
      lambda: { ...model.parameters.lambda },
      visibleWindow: "full range · observed view",
      projection,
      selectedSeries: {
        id: series.id, label: series.label, kind: series.kind,
        count: series.count, color: series.color, drawnRanks: series.stats.drawnRanks,
        curve: series.curve,
      },
      thresholdDrawn: series.curve && series.domain.y >= 7.30103,
      materialExcessThreshold: 0.3,
      materialAbove: series.stats.aboveMaterial,
      materialBelow: series.stats.belowMaterial,
      offRange: { above: 0, below: 0, left: 0, right: 0 },
      perSeriesNullVerified: model.perSeriesNullVerified,
      displayedRankCount: model.displayedRankCount,
      selection: { id: series.points[0].id, rowKind: "qq-rank" },
      suppliedRankRule: "Retain only deterministic ranks supplied by the validated QQ artifact.",
    },
    render: {
      width: model.frame.width, height: model.frame.height,
      scale: format === "png" ? 2 : 1, devicePixelRatio: 1,
    },
  });
}

function chartSvg(seriesId: string, projection: "quantile" | "deviation") {
  const { container } = render(
    <QqChart
      model={model}
      trait={model.trait}
      ancestryLabel="Chinese"
      seriesId={seriesId}
      projection={projection}
      selectedId={null}
      onSeriesChange={() => {}}
      onProjectionChange={() => {}}
    />,
  );
  return container.querySelectorAll("svg")[0] as unknown as SVGSVGElement;
}

/** jsdom's `Blob` implements neither `text()` nor `arrayBuffer()`, so the bytes
 *  come back through `FileReader`, which it does implement. */
/** The legend rows the exported header actually paints, as text. The whole
 *  file also embeds a `<metadata>` JSON block, so a bare `toContain` on the
 *  serialised bytes matches the metadata rather than the picture's caption. */
function legendRows(text: string): string[] {
  return [...text.matchAll(/data-export-legend-entry="\d+"[^>]*>([^<]*)</gu)].map((match) => match[1]);
}

function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") return blob.text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

const browser = {
  fontsReady: Promise.resolve(),
  getComputedStyle: (element: Element) => window.getComputedStyle(element),
  /* A monospace advance at the footer's own 10px size, which is what the
     provenance strip is set in. jsdom lays nothing out, so the real
     `getComputedTextLength` path returns 0 and the exporter -- correctly --
     refuses to lay out text it could not measure. */
  measureProvenanceText: (text: string) => text.length * 6,
};

describe("QQ vector export", () => {
  it("is still a vector-native family", () => {
    expect(VECTOR_EXPORT_FAMILIES).toContain("qq");
  });

  it("passes preflight at the new 1200x680 frame, in both projections", () => {
    for (const projection of ["quantile", "deviation"] as const) {
      const box = preflightSvgExport(chartSvg(allMaf.id, projection), exportMetadata("svg", allMaf, projection));
      expect(box).toMatchObject({ width: model.frame.width, height: model.frame.height });
    }
  });

  it("passes preflight for a stratum, whose metadata now names ONE series", () => {
    const metadata = exportMetadata("svg", stratum, "quantile");
    expect(metadata.scientificParameters.strata).toHaveLength(1);
    expect(preflightSvgExport(chartSvg(stratum.id, "quantile"), metadata).width).toBe(1200);
  });

  it("emits a file with the marks in it, not axes with no data", async () => {
    /* The failure this guards is SILENT: nothing else in the tree asserts the
       downloaded file has points in it, so a canvas mark layer would ship an
       empty plot with a correct-looking header. */
    const blob = await renderVectorSvg({
      svg: chartSvg(allMaf.id, "quantile"),
      metadata: exportMetadata("svg", allMaf, "quantile"),
      browser,
    });
    const text = await blobText(blob);
    expect(text).toContain('data-layer="qq-marks"');
    expect((text.match(/<circle/gu) ?? []).length).toBe(allMaf.points.length);
    expect(text).toContain('data-layer="series-confidence-envelope"');
    expect(text).toContain('data-layer="identity"');
  });

  it("carries the series and the projection into the exported legend", async () => {
    const blob = await renderVectorSvg({
      svg: chartSvg(stratum.id, "deviation"),
      metadata: exportMetadata("svg", stratum, "deviation"),
      browser,
    });
    const legend = legendRows(await blobText(blob)).join(" | ");
    /* Without this the download of one stratum in the deviation view would be
       indistinguishable, in its own legend, from the all-MAF quantile plot. */
    expect(legend).toContain(stratum.label);
    expect(legend).toContain("Zero rule");
    expect(legend).not.toContain("Dashed identity line");
  });

  it("strips the interaction layer and keeps no url(...) reference", async () => {
    const blob = await renderVectorSvg({
      svg: chartSvg(allMaf.id, "quantile"),
      metadata: exportMetadata("svg", allMaf, "quantile"),
      browser,
    });
    const text = await blobText(blob);
    expect(text).not.toContain("data-slot=\"qq-surface\"");
    /* `sanitizeSvg` deletes any attribute whose value contains `url(`, so a
       clipPath reference would vanish and the marks would paint over the axis
       labels in the file. The clip is a nested <svg> for exactly this reason. */
    expect(text).not.toContain("url(");
    expect(text).not.toContain("<clipPath");
  });

  it("promises no reference line, no band and no threshold for a series that draws none", async () => {
    /* The `[0, 0.005)` stratum is supplied on every artifact in this release
       (2-31 ranks) and its y domain is 2-3.5, so it draws no identity line, no
       envelope and no red rule -- while the legend used to caption all three. */
    const blob = await renderVectorSvg({
      svg: chartSvg(subThreshold.id, "quantile"),
      metadata: exportMetadata("svg", subThreshold, "quantile"),
      browser,
    });
    const text = await blobText(blob);
    const legend = legendRows(text).join(" | ");
    expect(legend).not.toContain("Dashed identity line");
    expect(legend).not.toContain("Genome-wide significance");
    expect(legend).toContain("Too few sampled ranks for a quantile curve");
    expect(text).not.toContain('data-layer="identity"');
    expect(text).not.toContain('data-layer="series-confidence-envelope"');
  });

  it("names a stratum exactly once in its legend", async () => {
    const blob = await renderVectorSvg({
      svg: chartSvg(stratum.id, "quantile"),
      metadata: exportMetadata("svg", stratum, "quantile"),
      browser,
    });
    const rows = legendRows(await blobText(blob));
    /* The mark row, the reference row and the stratum row. No threshold row:
       this stratum's own y domain (6.0) never reaches 7.301, so the chart draws
       no red rule and the legend must not caption one. */
    expect(rows.filter((row) => row.includes(stratum.label))).toHaveLength(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe("● Observed ranks");
  });

  it("names the genome-wide threshold the chart has always drawn", async () => {
    const blob = await renderVectorSvg({
      svg: chartSvg(allMaf.id, "quantile"),
      metadata: exportMetadata("svg", allMaf, "quantile"),
      browser,
    });
    expect(legendRows(await blobText(blob)).join(" | ")).toContain("Genome-wide significance");
  });

  it("wraps provenance text in logarithmic measurement calls rather than per-grapheme flushes", async () => {
    let singleLineCalls = 0;
    await renderVectorSvg({
      svg: chartSvg(allMaf.id, "quantile"),
      metadata: exportMetadata("svg", allMaf, "quantile"),
      browser: {
        ...browser,
        measureProvenanceText: (text: string) => {
          singleLineCalls += 1;
          return text.length * 6;
        },
      },
    });
    // Single-line 1200px footer measures the full string once instead of ~150+ per-grapheme flushes.
    expect(singleLineCalls).toBeLessThanOrEqual(2);

    let wrappedCalls = 0;
    await renderVectorSvg({
      svg: chartSvg(allMaf.id, "quantile"),
      metadata: exportMetadata("svg", allMaf, "quantile"),
      browser: {
        ...browser,
        // Wide glyph advance forces multi-line wrapping across the 1184px provenance box.
        measureProvenanceText: (text: string) => {
          wrappedCalls += 1;
          return text.length * 16;
        },
      },
    });
    // Binary search takes O(log N) measurements per line (~15-35 total across convergence), not ~300+.
    expect(wrappedCalls).toBeLessThan(60);
  });
});
