import { describe, expect, it, vi } from "vitest";
import { createVisualizationMetadata } from "@/features/visualizations-next/contracts";
import { createExportMetadata } from "@/features/visualizations-next/export-metadata";
import { renderCanvasPng } from "@/features/visualizations-next/export/canvas-export";
import {
  FONT_READY_TIMEOUT_MS,
  portableSvgBlob,
  resolveSvgExportLayout,
  waitForExportFonts,
} from "@/features/visualizations-next/export/svg-export";

function makeSvg(width: number, height: number, title = "Sample chart"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const titleNode = document.createElementNS("http://www.w3.org/2000/svg", "title");
  titleNode.textContent = title;
  svg.append(titleNode);
  return svg as unknown as SVGSVGElement;
}

function makeMetadata(
  format: "png" | "svg",
  width: number,
  height: number,
  overrides: {
    family?: "filtered-manhattan" | "qq";
    exportTitle?: string;
    legendRows?: readonly { symbol: string; text: string; color?: string }[];
  } = {},
) {
  const visualization = createVisualizationMetadata({
    family: overrides.family ?? "filtered-manhattan",
    provenance: {
      releaseId: "release-test",
      sourceVersion: "v1",
      transformVersions: { test: "1" },
      genomeBuild: { value: "GRCh38", attestation: "configured_unattested" },
      ancestry: "bangladesh",
      cohort: "Test",
    },
    counts: { tested: 100, eligible: 100, included: 100, displayed: 10, aggregated: 90 },
    thresholds: [{
      id: "genome-wide",
      label: "Genome-wide significance",
      pValue: 5e-8,
      boundary: "<=",
      method: "fixed genome-wide convention",
      alpha: null,
      denominator: null,
      family: "all tested association records",
    }],
    aggregation: { kind: "binned", dimensions: ["pos"], retainedPointRule: "Top retained points" },
    pValueFloor: { negLog10: 323, wording: "at_or_below_floor" },
    warnings: [],
  });

  return createExportMetadata({
    format,
    releaseId: "release-test",
    normalizedState: { trait: "bmi", ancestry: "bangladesh" },
    visualization,
    content: {
      scope: "displayed_subset",
      rowCount: 10,
      truncated: false,
      parts: [{ name: "retained_points", scope: "displayed_subset", rowCount: 10 }],
    },
    scientificParameters: {
      ...(overrides.exportTitle ? { exportTitle: overrides.exportTitle } : {}),
      ...(overrides.legendRows ? { legendRows: overrides.legendRows as unknown as [] } : {}),
    },
    render: { width, height, scale: format === "png" ? 2 : 1, devicePixelRatio: 1 },
  });
}

function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

describe("renderCanvasPng backing-store cleanup", () => {
  it("awaits PNG encoding before releasing destination canvas dimensions", async () => {
    const sourceCanvas = document.createElement("canvas");
    sourceCanvas.width = 400;
    sourceCanvas.height = 200;
    const svg = makeSvg(400, 200);
    const metadata = makeMetadata("png", 400, 200);

    let releaseToBlob: ((blob: Blob | null) => void) | null = null;
    const destination = {
      width: 0,
      height: 0,
      getContext: () => ({
        setTransform: vi.fn(),
        fillStyle: "",
        fillRect: vi.fn(),
        drawImage: vi.fn(),
      }),
      toBlob: vi.fn((callback: (blob: Blob | null) => void) => {
        // Dimensions must still be positive when toBlob is called.
        expect(destination.width).toBeGreaterThan(0);
        expect(destination.height).toBeGreaterThan(0);
        releaseToBlob = callback;
      }),
    };
    const fakeImage = {
      src: "",
      decode: vi.fn(async () => {}),
    };

    const pending = renderCanvasPng({
      canvas: sourceCanvas,
      svgOverlay: svg,
      metadata,
      scale: 2,
      browser: {
        createCanvas: () => destination as unknown as HTMLCanvasElement,
        createImage: () => fakeImage as unknown as HTMLImageElement,
        createObjectURL: () => "blob:overlay",
        revokeObjectURL: vi.fn(),
        getComputedStyle: (el) => window.getComputedStyle(el),
        fontsReady: Promise.resolve(),
        measureProvenanceText: (text) => text.length * 6,
      },
    });

    await vi.waitFor(() => expect(releaseToBlob).not.toBeNull());
    // Still non-zero until encoding finishes.
    expect(destination.width).toBeGreaterThan(0);
    expect(destination.height).toBeGreaterThan(0);

    releaseToBlob!(new Blob(["png-bytes"], { type: "image/png" }));
    const blob = await pending;
    expect(blob.size).toBeGreaterThan(0);
    expect(destination.width).toBe(0);
    expect(destination.height).toBe(0);
  });
});

describe("svg-export convergence and narrow header wrapping", () => {
  it("terminates within the iteration cap even when text measurement oscillates across export heights", () => {
    const svg = makeSvg(400, 300);
    const metadata = makeMetadata("svg", 400, 300);
    let calls = 0;
    // Oscillate width based on the exportHeight parity so 1-line height measures too wide
    // (wrapping to 2 lines) while 2-line height measures narrow (wrapping back to 1 line).
    const oscillatingMeasure = (text: string): number => {
      calls += 1;
      const heightMatch = /400 × (\d+) logical export px/.exec(text);
      const exportHeight = heightMatch ? Number(heightMatch[1]) : 0;
      const singleLineFooter = 28;
      // If text is for 1-line footer, report wider than availableWidth (384); for 2-line footer, report narrow.
      if (exportHeight > 0 && (exportHeight - 300 - singleLineFooter) % 28 !== 0) {
        return text.length * 1.5;
      }
      return text.length * 10;
    };

    const layout = resolveSvgExportLayout(svg, metadata, oscillatingMeasure);
    expect(layout.footerHeight).toBeGreaterThan(0);
    expect(layout.provenanceLines.length).toBeGreaterThan(0);
    expect(calls).toBeLessThan(20_000);
  });

  it("wraps and truncates long header titles and legend entries on narrow SVGs without clipping", async () => {
    const longTitle = "Exact filtered Manhattan for a very long cardiovascular biomarker trait name across a narrow mobile viewport";
    const longLegend = "Very long explanatory legend entry describing exact retained association markers and shaded density bins for narrow exports";
    const narrowSvg = makeSvg(320, 240);
    const wideSvg = makeSvg(1200, 240);
    const narrowMeta = makeMetadata("svg", 320, 240, {
      exportTitle: longTitle,
      legendRows: [
        { symbol: "●", text: "Circle: exact retained filtered association variant" },
        { symbol: "■", text: longLegend },
      ],
    });
    const wideMeta = makeMetadata("svg", 1200, 240, {
      exportTitle: longTitle,
      legendRows: [
        { symbol: "●", text: "Circle: exact retained filtered association variant" },
        { symbol: "■", text: longLegend },
      ],
    });

    const narrowLayout = resolveSvgExportLayout(narrowSvg, narrowMeta, (t) => t.length * 6);
    const wideLayout = resolveSvgExportLayout(wideSvg, wideMeta, (t) => t.length * 6);
    expect(narrowLayout.headerHeight).toBeGreaterThan(wideLayout.headerHeight);

    const blob = portableSvgBlob({
      svg: narrowSvg,
      metadata: narrowMeta,
      measureProvenanceText: (t) => t.length * 6,
    });
    const text = await blobText(blob);
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    // Programmatic title preserves the complete untruncated title.
    expect(doc.querySelector("svg > title")?.textContent).toBe(longTitle);
    const visibleTitleSpans = [...doc.querySelectorAll('[data-export-only="visible-title"] tspan')];
    expect(visibleTitleSpans.length).toBe(2);
    expect(visibleTitleSpans[1].textContent).toMatch(/…$/u);

    const legendSpans = [...doc.querySelectorAll('[data-export-legend-entry="1"] tspan')];
    expect(legendSpans.length).toBe(2);
    expect(legendSpans[1].textContent).toMatch(/…$/u);
    expect(text).not.toContain("Diamond: exact retained");
  });

  it("omits display:none SVG elements (inline, attribute, and computed) from portable SVG exports", async () => {
    const svg = makeSvg(400, 200);
    const visible = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    visible.setAttribute("data-testid", "visible-mark");
    visible.setAttribute("width", "10");
    visible.setAttribute("height", "10");

    const hiddenInline = document.createElementNS("http://www.w3.org/2000/svg", "g");
    hiddenInline.setAttribute("data-testid", "hidden-inline");
    hiddenInline.setAttribute("style", "display: none");
    const hiddenInlineChild = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    hiddenInline.append(hiddenInlineChild);

    const hiddenAttr = document.createElementNS("http://www.w3.org/2000/svg", "text");
    hiddenAttr.setAttribute("data-testid", "hidden-attr");
    hiddenAttr.setAttribute("display", "none");
    hiddenAttr.textContent = "Should not appear";

    const hiddenCss = document.createElementNS("http://www.w3.org/2000/svg", "g");
    hiddenCss.setAttribute("data-testid", "hidden-css");
    hiddenCss.setAttribute("class", "hidden");

    svg.append(visible, hiddenInline, hiddenAttr, hiddenCss);

    const blob = portableSvgBlob({
      svg,
      metadata: makeMetadata("svg", 400, 200),
      getComputedStyle: (element) => ({
        getPropertyValue: (property: string) =>
          property === "display" && element.getAttribute("class") === "hidden" ? "none" : "",
      }) as CSSStyleDeclaration,
      measureProvenanceText: (t) => t.length * 6,
    });
    const text = await blobText(blob);
    expect(text).toContain('data-testid="visible-mark"');
    expect(text).toContain("<title>Sample chart</title>");
    expect(text).not.toContain("hidden-inline");
    expect(text).not.toContain("hidden-attr");
    expect(text).not.toContain("Should not appear");
    expect(text).not.toContain("hidden-css");
  });

  it("resolves waitForExportFonts gracefully after the 3s timeout instead of rejecting", async () => {
    vi.useFakeTimers();
    try {
      const stalledDocument = {
        fonts: { ready: new Promise<void>(() => {}) },
      } as unknown as Document;
      let resolved = false;
      const pending = waitForExportFonts(stalledDocument).then(() => {
        resolved = true;
      });
      await vi.advanceTimersByTimeAsync(FONT_READY_TIMEOUT_MS - 1);
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(resolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("filters typography properties off non-text SVG tags, skips getComputedStyle on attributed leaf primitives, and binary-searches provenance text", async () => {
    const svg = makeSvg(360, 240);
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "40");
    circle.setAttribute("cy", "40");
    circle.setAttribute("r", "3");
    circle.setAttribute("fill", "#54569e");

    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", "0");
    line.setAttribute("x2", "360");
    line.setAttribute("y1", "50");
    line.setAttribute("y2", "50");
    line.setAttribute("stroke", "#efedf2");

    const unstyledCircle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    unstyledCircle.setAttribute("data-testid", "inherited-circle");
    unstyledCircle.setAttribute("cx", "80");
    unstyledCircle.setAttribute("cy", "40");
    unstyledCircle.setAttribute("r", "3");

    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.setAttribute("x", "12");
    label.setAttribute("y", "20");
    label.textContent = "GENE1";

    svg.append(circle, line, unstyledCircle, label);

    const computedTags: string[] = [];
    let measureCalls = 0;
    const blob = portableSvgBlob({
      svg,
      metadata: makeMetadata("svg", 360, 240),
      getComputedStyle: (el) => {
        computedTags.push(el.localName.toLowerCase());
        return {
          getPropertyValue: (prop: string) =>
            prop === "font-family" ? "Geist"
              : prop === "fill" ? "rgb(10, 20, 30)"
                : "",
        } as CSSStyleDeclaration;
      },
      measureProvenanceText: (t) => {
        measureCalls += 1;
        return t.length * 6;
      },
    });

    const text = await blobText(blob);
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");

    // Attributed leaf <circle> and <line> skipped getComputedStyle entirely.
    expect(computedTags).toContain("svg");
    expect(computedTags).toContain("text");
    // Only the unstyled circle triggered getComputedStyle.
    expect(computedTags.filter((t) => t === "circle")).toHaveLength(1);
    expect(computedTags).not.toContain("line");

    // Unstyled circle kept geometric `fill` without text-only `font-family`.
    const inheritedCircle = doc.querySelector('[data-testid="inherited-circle"]')!;
    expect(inheritedCircle.getAttribute("style")).toContain("fill: rgb(10, 20, 30)");
    expect(inheritedCircle.getAttribute("style")).not.toContain("font-family");

    // Text label kept `font-family`.
    const exportedLabel = [...doc.querySelectorAll("text")].find((el) => el.textContent === "GENE1")!;
    expect(exportedLabel.getAttribute("style")).toContain("font-family: Geist");

    // Binary search + convergence cache keeps narrow 360px provenance wrapping well under 40 measurements (was ~330).
    expect(measureCalls).toBeLessThan(40);

    // Desktop 1200px single-line provenance resolves in a single measurement (was ~161).
    let desktopMeasureCalls = 0;
    const wideSvg = makeSvg(1200, 380);
    resolveSvgExportLayout(wideSvg, makeMetadata("svg", 1200, 380), (t) => {
      desktopMeasureCalls += 1;
      return t.length * 6;
    });
    expect(desktopMeasureCalls).toBe(1);
  });
});
