import { LOCAL_DATASET } from "@/lib/datasets";
import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RegionContext, RegionGene, RegionRow, RegionWindow } from "@/features/regional-page/contracts";
import { regionalImageMetadata } from "@/features/regional-page/export-metadata";
import { regionDims } from "@/features/regional-page/geometry";
import { RegionalPlot } from "@/features/regional-page/regional-plot";
import { portableSvgBlob } from "@/features/visualizations-next/export/svg-export";

/**
 * THE IMAGE, ACTUALLY MADE.
 *
 * `regional-plot.test.tsx` asserts the live drawing. The downloaded picture is a
 * different artefact: the exporter clones the plot's svg, strips what it cannot
 * trust (it drops every `clip-path` attribute, so nothing may depend on one), and
 * prints a header from the metadata record. So this renders the real plot, hands
 * its first svg to the real `portableSvgBlob`, and reads what comes back.
 *
 * jsdom has no layout or font loading, so the exporter's own browser hooks are
 * supplied: `getComputedStyle` as jsdom has it, and a monospace text measurer.
 */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
});

const view: RegionWindow = { chrom: "11", start: 1_000_000, end: 1_400_000 };
const row = (pos: number, p: number): RegionRow => [pos, "A", "G", p, 0.1, 0.01, 0.2, null, null];
const gene = (name: string, start: number, end: number, exons: Array<[number, number]>): RegionGene => ({
  id: null, name, type: "protein_coding", start, end, strand: "+", exons, transcriptId: null, linked: true,
});
/* One gene runs off the left edge of the view, one off the right, with an exon past each edge. */
const context: RegionContext = {
  window: { chrom: "11", start: 400_000, end: 2_000_000 },
  genes: {
    status: "ok",
    source: "portal",
    value: [
      gene("LEFTGENE", 900_000, 1_050_000, [[900_000, 960_000], [1_010_000, 1_030_000]]),
      gene("MIDGENE", 1_150_000, 1_160_000, [[1_150_000, 1_152_000]]),
      gene("RIGHTGENE", 1_350_000, 1_500_000, [[1_380_000, 1_395_000], [1_450_000, 1_480_000]]),
    ],
  },
  recomb: { status: "unavailable", reason: "disabled" },
  catalog: { status: "unavailable", reason: "disabled" },
};

function exportedSvg(ldPanel: string | null) {
  const { container } = render(
    <RegionalPlot
      genomeBuild="GRCh38"
      rows={[row(1_100_000, 1e-3), row(1_200_000, 1e-9)]}
      chrom="11"
      dataWindow={view}
      view={view}
      context={context}
      ld={null}
      referenceKey={null}
      genesFilter="coding"
      labelCatalog={false}
      selectedKey={null}
      highlightGene={null}
      title="Regional association plot for a test"
      ariaLabel="plot"
      loading={false}
      exportRootId="plot"
      onViewChange={vi.fn()}
      onSelect={vi.fn()}
      onOpenVariant={vi.fn()}
      onOpenGene={vi.fn()}
    />,
  );
  const svg = container.querySelectorAll("svg")[0] as unknown as SVGSVGElement;
  const [, , width, height] = svg.getAttribute("viewBox")!.split(" ").map(Number);
  const metadata = regionalImageMetadata({ dataset: LOCAL_DATASET,
    releaseId: "release-test",
    trait: "t",
    ancestry: "bangladesh",
    window: view,
    count: 2,
    pFloorActive: false,
    reference: "11:1200000:A:G",
    population: "SAS",
    ldPanel,
    geneSource: "portal",
    render: { width, height, devicePixelRatio: 1 },
  });
  const blob = portableSvgBlob({
    svg,
    metadata,
    getComputedStyle: (element) => window.getComputedStyle(element),
    measureProvenanceText: (text) => text.length * 6,
  });
  return { blob, width, height };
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

/** The legend rows the exported header actually paints, as text; the file also embeds the metadata as JSON. */
const legendRows = (text: string): string[] => [...text.matchAll(/data-export-legend-entry="\d+"[^>]*>([^<]*)</gu)].map((match) => match[1]);

describe("the exported regional image", () => {
  it("prints the plot's own legend: the reference, each LD bin, what is grey, and the threshold", async () => {
    const text = await blobText(exportedSvg("1000G-FRZ09").blob);
    expect(legendRows(text)).toEqual([
      "◆ Reference variant",
      "● r² 0.8 - 1.0 with the reference",
      "● r² 0.6 - 0.8 with the reference",
      "● r² 0.4 - 0.6 with the reference",
      "● r² 0.2 - 0.4 with the reference",
      "● r² 0.0 - 0.2 with the reference",
      "● No r² in the panel",
      "— Genome-wide significance: p &lt;= 5e-8",
    ]);
    // Not the old plot's key, which named triangles and diamonds this plot does not draw.
    expect(text).not.toMatch(/Triangle/);
  });

  it("does not describe LD colours when there were none", async () => {
    const text = await blobText(exportedSvg(null).blob);
    expect(legendRows(text)).toEqual([
      "◆ Reference variant",
      "● Association (no linkage disequilibrium colouring in this image)",
      "— Genome-wide significance: p &lt;= 5e-8",
    ]);
  });

  it("carries the LD colours as colours, so the key can be read off the picture", async () => {
    const text = await blobText(exportedSvg("1000G-FRZ09").blob);
    for (const color of ["#9f1239", "#d95f02", "#0284c7", "#1d4ed8", "#1e293b", "#9632b8"]) expect(text).toContain(color);
  });

  it("states what it is of, in its header and its record", async () => {
    const text = await blobText(exportedSvg("1000G-FRZ09").blob);
    expect(text).toContain("Regional association plot for a test");
    expect(text).toContain("regional-locuszoom-v1");
  });

  it("holds every gene mark inside the plot area, because the exporter drops clip-path", async () => {
    const { blob, width } = exportedSvg("1000G-FRZ09");
    const text = await blobText(blob);
    expect(text).not.toMatch(/clip-path=/);
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const { left, right } = regionDims(width, { catalog: false, geneRows: 3 });
    const marks = [...doc.querySelectorAll("[data-gene] rect, [data-gene] line, [data-gene] polyline")];
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) {
      if (mark.localName === "rect") {
        const x = Number(mark.getAttribute("x"));
        expect(x).toBeGreaterThanOrEqual(left - 0.01);
        expect(x + Number(mark.getAttribute("width"))).toBeLessThanOrEqual(right + 0.01);
      } else if (mark.localName === "line") {
        expect(Number(mark.getAttribute("x1"))).toBeGreaterThanOrEqual(left - 0.01);
        expect(Number(mark.getAttribute("x2"))).toBeLessThanOrEqual(right + 0.01);
      }
    }
    // The genes that run off the edges are still there, cut at the edge.
    expect(doc.querySelector('[data-gene="LEFTGENE"]')).not.toBeNull();
    expect(doc.querySelector('[data-gene="RIGHTGENE"]')).not.toBeNull();
  });
});
