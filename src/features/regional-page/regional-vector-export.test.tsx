import { LOCAL_DATASET } from "@/lib/datasets";
import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RegionContext, RegionRow, RegionWindow } from "@/features/regional-page/contracts";
import { regionalImageMetadata } from "@/features/regional-page/export-metadata";
import { RegionalPlot } from "@/features/regional-page/regional-plot";
import { vectorCopyOf, withoutScatterStyles, type VectorLayers } from "@/features/regional-page/regional-vector-export";
import { VECTOR_POINT_LIMIT } from "@/features/regional-page/vector-layers";
import { renderVectorSvg } from "@/features/visualizations-next/export/svg-export";

/**
 * THE VECTOR FILE, ACTUALLY MADE.
 *
 * The plot draws its dots on a canvas, so the SVG a reader sees has axes and genes and no data in
 * it. The download writes the dots and the curve into a COPY of the drawing and hands that to the
 * shared exporter. This renders the real plot, asks it for its layers the way the explorer does,
 * and reads what the real `renderVectorSvg` returns -- because a vector file with an empty plot
 * and a correct-looking header is exactly the failure nothing else would notice.
 */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
});

const view: RegionWindow = { chrom: "11", start: 1_000_000, end: 1_400_000 };
const row = (pos: number, p: number, alt = "G"): RegionRow => [pos, "A", alt, p, 0.1, 0.01, 0.2, null, null];
const context: RegionContext = {
  window: { chrom: "11", start: 400_000, end: 2_000_000 },
  genes: { status: "ok", source: "portal", value: [] },
  recomb: { status: "ok", source: "portal", value: { pos: [900_000, 1_100_000, 1_300_000, 1_500_000], rate: [1, 60, 20, 5] } },
  catalog: { status: "unavailable", reason: "disabled" },
};

function mountPlot(rows: readonly RegionRow[], ld: ReadonlyMap<string, number> | null = null) {
  let read: VectorLayers | null = null;
  const view_ = render(
    <RegionalPlot
      genomeBuild="GRCh38"
      rows={rows}
      chrom="11"
      dataWindow={view}
      view={view}
      context={context}
      ld={ld}
      referenceKey="1200000:A:G"
      genesFilter="coding"
      labelCatalog={false}
      selectedKey={null}
      highlightGene={null}
      title="Regional association plot for a test"
      ariaLabel="plot"
      loading={false}
      exportRootId="plot"
      onVectorLayers={(layers) => { read = layers; }}
      onViewChange={vi.fn()}
      onSelect={vi.fn()}
      onOpenVariant={vi.fn()}
      onOpenGene={vi.fn()}
    />,
  );
  const svg = view_.container.querySelectorAll("svg")[0] as unknown as SVGSVGElement;
  return { svg, read: () => read, ...view_ };
}

const hooks = {
  fontsReady: Promise.resolve(),
  getComputedStyle: (element: Element) => window.getComputedStyle(element),
  measureProvenanceText: (text: string) => text.length * 6,
};

function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") return blob.text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function metadataFor(svg: SVGSVGElement) {
  const [, , width, height] = svg.getAttribute("viewBox")!.split(" ").map(Number);
  return regionalImageMetadata({ dataset: LOCAL_DATASET,
    format: "svg",
    releaseId: "release-test",
    trait: "t",
    ancestry: "bangladesh",
    window: view,
    count: 3,
    pFloorActive: false,
    reference: "11:1200000:A:G",
    population: "SAS",
    ldPanel: "1000G-FRZ09",
    geneSource: "portal",
    render: { width, height, devicePixelRatio: 1 },
  });
}

describe("vectorCopyOf", () => {
  const source = () => {
    const holder = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    holder.innerHTML = '<title>t</title><defs><clipPath id="c"/></defs><rect data-keep="1"/>';
    return holder as unknown as SVGSVGElement;
  };

  it("puts the layers under the rest of the drawing, as the canvas is, and leaves the live drawing alone", () => {
    const live = source();
    const copy = vectorCopyOf(live, '<g data-layer="regional-scatter"><circle r="3"/></g>');
    const order = [...copy.children].map((child) => child.getAttribute("data-layer") ?? child.localName);
    expect(order).toEqual(["title", "defs", "regional-scatter", "rect"]);
    expect(live.querySelector("[data-layer]")).toBeNull();
    expect(copy).not.toBe(live);
  });

  it("refuses markup that is not a layer, including nested parsererror elements", () => {
    expect(() => vectorCopyOf(source(), "<g><unclosed></g>")).toThrow(/could not be read/);
    expect(() => vectorCopyOf(source(), '<g data-layer="regional-scatter"><parsererror>bad</parsererror></g>')).toThrow(/could not be read/);
  });
});

describe("withoutScatterStyles", () => {
  /* jsdom computes next to nothing for an SVG element, so a style source that paints EVERYTHING is what tells
     "the file has no style on the dots" from "there was no style to write". */
  const painted = () => {
    const style = document.createElement("div").style;
    style.setProperty("fill", "rgb(1, 2, 3)");
    style.setProperty("font-family", "Geist");
    return style;
  };
  const none = () => document.createElement("div").style;

  it("reads anything inside the scatter layer as unstyled, and everything else as it really is", () => {
    const real = painted();
    const compute = withoutScatterStyles(() => real, none());
    const holder = document.createElement("div");
    holder.innerHTML = '<svg><g data-layer="regional-scatter"><g data-bucket="1"><circle id="dot"/></g></g><line id="axis"/></svg>';
    expect(compute(holder.querySelector("#dot")!).getPropertyValue("fill")).toBe("");
    expect(compute(holder.querySelector("[data-bucket]")!).getPropertyValue("fill")).toBe("");
    expect(compute(holder.querySelector("#axis")!).getPropertyValue("fill")).toBe("rgb(1, 2, 3)");
  });

  it("keeps the dots' computed styles out of the file, which paints them from their group's attributes, and keeps the axes'", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(1_000_000 + i * 5_000, 1e-3 / (i + 1)));
    const { svg, read } = mountPlot(rows);
    const markup = read()!()!;
    const render = async (getComputedStyle: (element: Element) => CSSStyleDeclaration) => {
      const stage = document.createElement("div");
      stage.style.cssText = "position:fixed;left:-100000px;top:0";
      stage.appendChild(vectorCopyOf(svg, markup));
      document.body.appendChild(stage);
      try {
        const blob = await renderVectorSvg({ svg: stage.firstElementChild as SVGSVGElement, metadata: metadataFor(svg), browser: { ...hooks, getComputedStyle } });
        return new DOMParser().parseFromString(await blobText(blob), "image/svg+xml");
      } finally {
        stage.remove();
      }
    };
    const dots = (doc: Document) => [...doc.querySelectorAll('[data-layer="regional-scatter"] circle')];

    const everything = await render(() => painted());
    const skipped = await render(withoutScatterStyles(() => painted(), none()));

    expect(dots(skipped).length).toBeGreaterThan(0);
    expect(dots(skipped)).toHaveLength(dots(everything).length);
    // Left alone the exporter writes a computed style onto every dot; with the skip it writes none.
    expect(dots(everything).every((dot) => dot.getAttribute("style")?.includes("fill"))).toBe(true);
    expect(dots(skipped).some((dot) => dot.hasAttribute("style"))).toBe(false);
    // The picture is unchanged: each group still carries its colour as an attribute.
    expect(skipped.querySelector("[data-bucket]")?.getAttribute("fill")).toMatch(/^#/);
    // And what is not the scatter keeps its style: text nodes keep typography styles
    // and non-scatter lines retain stroke presentation attributes without text-only CSS bloat.
    expect([...skipped.querySelectorAll("text")].some((text) => text.getAttribute("style")?.includes("font-family"))).toBe(true);
    expect([...skipped.querySelectorAll("line")].some((line) => line.hasAttribute("stroke") || line.getAttribute("style")?.includes("stroke"))).toBe(true);
    expect([...skipped.querySelectorAll("line")].some((line) => line.getAttribute("style")?.includes("font-family"))).toBe(false);
  });
});

describe("the vector download", () => {
  it("is a file with the dots in it, the curve under them, the reference as a diamond, and the plot's own legend", async () => {
    const rows = [row(1_100_000, 1e-3), row(1_200_000, 1e-9), row(1_300_000, 1e-5, "T")];
    const ld = new Map([["1100000:A:G", 0.9], ["1300000:A:T", 0.05]]);
    const { svg, read } = mountPlot(rows, ld);
    const markup = read()?.();
    expect(markup).toEqual(expect.stringContaining('data-layer="regional-scatter"'));

    const stage = document.createElement("div");
    stage.style.cssText = "position:fixed;left:-100000px;top:0";
    stage.appendChild(vectorCopyOf(svg, markup!));
    document.body.appendChild(stage);
    try {
      const blob = await renderVectorSvg({ svg: stage.firstElementChild as SVGSVGElement, metadata: metadataFor(svg), browser: hooks });
      const text = await blobText(blob);
      const doc = new DOMParser().parseFromString(text, "image/svg+xml");

      // Three dots: two circles and the reference as a path.
      const scatter = doc.querySelector('[data-layer="regional-scatter"]')!;
      expect(scatter.querySelectorAll("circle")).toHaveLength(2);
      expect(scatter.querySelectorAll("path")).toHaveLength(1);
      expect(scatter.querySelector("polyline")?.getAttribute("data-layer")).toBe("recombination");
      // The colors of LD: the crimson bin for r² 0.9, the deep navy bin for 0.05, the reference purple.
      for (const color of ["#9f1239", "#1e293b", "#9632b8"]) expect(scatter.innerHTML).toContain(color);
      // The scatter is beneath the axes, which is where the canvas sits on screen.
      const all = [...doc.querySelectorAll("svg *")];
      expect(all.indexOf(scatter)).toBeLessThan(all.findIndex((element) => element.localName === "line"));

      // The header says what the picture is, and nothing about marks it does not have.
      const legend = [...text.matchAll(/data-export-legend-entry="\d+"[^>]*>([^<]*)</gu)].map((match) => match[1]);
      expect(legend[0]).toBe("◆ Reference variant");
      expect(legend).toContain("● r² 0.8 - 1.0 with the reference");
      expect(text).not.toMatch(/Triangle/);

      // Not hidden: the exporter copies computed visibility into the file.
      expect(text).not.toMatch(/visibility:\s*hidden/);
      expect(text).not.toMatch(/clip-path=/);
    } finally {
      stage.remove();
    }
  });

  it("is a family the exporter accepts as vector", async () => {
    const { svg } = mountPlot([row(1_100_000, 1e-3)]);
    // The family is in the exporter's list, so it does not throw "SVG is available only for vector-native visualization families".
    await expect(renderVectorSvg({ svg, metadata: metadataFor(svg), browser: hooks })).resolves.toBeInstanceOf(Blob);
  });

  it("is unavailable, rather than a file nothing opens, past the point limit", () => {
    const many = Array.from({ length: VECTOR_POINT_LIMIT + 1 }, (_, i) => row(1_000_000 + i, 0.5));
    const { read } = mountPlot(many);
    expect(read()?.()).toBeNull();
  });

  it("stops offering layers when the plot unmounts", () => {
    const { read, unmount } = mountPlot([row(1_100_000, 1e-3)]);
    expect(read()).not.toBeNull();
    unmount();
    expect(read()).toBeNull();
  });
});
