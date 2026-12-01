import axe from "axe-core";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RegionContext, RegionGene, RegionRow, RegionWindow } from "@/features/regional-page/contracts";
import { bpAt, regionDims } from "@/features/regional-page/geometry";
import { RegionalPlot, type RegionalPlotProps } from "@/features/regional-page/regional-plot";
import { panWindow, spanOf, zoomWindow } from "@/lib/genomics/region-window";
import type { RecordingCanvasContext } from "../../../test/setup-vitest";

/* jsdom lays nothing out: no width, and a zero box for every element. The plot measures its root and reads the
   pointer against its box, so give the root the width a desktop card has; a zero box at the origin makes
   `clientX/clientY` the plot's own coordinates. */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
});

const view: RegionWindow = { chrom: "11", start: 1_000_000, end: 1_400_000 };
const row = (pos: number, p: number, ref = "A", alt = "G"): RegionRow => [pos, ref, alt, p, 0.1, 0.01, 0.2, "GENE1", `rs${pos}`];
const rows = [row(1_100_000, 1e-3), row(1_200_000, 1e-9), row(1_300_000, 1e-5, "C", "T")];

const gene = (name: string, start: number, end: number, extra: Partial<RegionGene> = {}): RegionGene => ({
  id: `ENSG-${name}`, name, type: "protein_coding", start, end, strand: "+", exons: [[start, start + 1000]], transcriptId: `ENST-${name}`, linked: true, ...extra,
});

const context = (overrides: Partial<RegionContext> = {}): RegionContext => ({
  window: { chrom: "11", start: 400_000, end: 2_000_000 },
  genes: { status: "ok", source: "portal", value: [gene("HBB", 1_150_000, 1_160_000), gene("LNCX", 1_250_000, 1_260_000, { type: "lncRNA", linked: false })] },
  recomb: { status: "ok", source: "portal", value: { pos: [1_000_000, 1_200_000, 1_400_000], rate: [1, 40, 2] } },
  catalog: { status: "ok", source: "portal", value: [{ pos: 1_200_000, rsid: "rs1200000", trait: "Hemoglobin concentration", logP: 33.4, count: 6 }, { pos: 1_350_000, rsid: "rs1350000", trait: "Untested", logP: 9, count: 1 }] },
  ...overrides,
});

function props(overrides: Partial<RegionalPlotProps> = {}): RegionalPlotProps {
  return {
    genomeBuild: "GRCh38",
    rows,
    chrom: "11",
    dataWindow: view,
    view,
    context: context(),
    ld: null,
    referenceKey: null,
    genesFilter: "coding",
    labelCatalog: false,
    selectedKey: null,
    highlightGene: null,
    title: "Regional association plot",
    ariaLabel: "Regional association plot for a test",
    loading: false,
    exportRootId: "plot-root",
    onViewChange: vi.fn(),
    onSelect: vi.fn(),
    onOpenVariant: vi.fn(),
    onOpenGene: vi.fn(),
    ...overrides,
  };
}

const root = () => document.querySelector<HTMLElement>("[data-regional-plot]")!;
const down = (x: number, y: number) => fireEvent.pointerDown(root(), { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 });
const move = (x: number, y: number, buttons = 0) => fireEvent.pointerMove(root(), { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", buttons });
const up = (x: number, y: number, extra: Record<string, unknown> = {}) => fireEvent.pointerUp(root(), { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, ...extra });
const click = (x: number, y: number, extra: Record<string, unknown> = {}) => { down(x, y); up(x, y, extra); };

/** Where a row's dot is on screen, read back from the plot itself by selecting it: the selection ring is drawn on the dot. */
function dotAt(index: number, rest: Partial<RegionalPlotProps> = {}) {
  const { unmount } = render(<RegionalPlot {...props({ selectedKey: `${rows[index][0]}:${rows[index][1]}:${rows[index][2]}`, ...rest })} />);
  const ring = document.querySelector('[data-testid="selected-mark"] circle')!;
  const at = { x: Number(ring.getAttribute("cx")), y: Number(ring.getAttribute("cy")) };
  unmount();
  return at;
}

afterEach(() => vi.restoreAllMocks());

describe("RegionalPlot drawing", () => {
  it("draws the axes, the threshold pill, and the genes of the window, with pointer-events-none on the export svg", () => {
    render(<RegionalPlot {...props()} />);
    const svg = root().querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toMatch(/^0 0 1000 \d+$/);
    expect(svg.classList.contains("pointer-events-none")).toBe(true);
    expect(svg.querySelector("title")?.textContent).toBe("Regional association plot");
    expect(screen.getByText("Chromosome 11 (Mb)")).toBeInTheDocument();
    expect(screen.getByText("−log₁₀(p)")).toBeInTheDocument();
    expect(screen.getByText("5×10⁻⁸")).toBeInTheDocument();
    const pill = root().querySelector('[data-testid="threshold-label"] rect')!;
    expect(pill).not.toBeNull();
    expect(pill.getAttribute("rx")).toBe("3");
    expect(pill.getAttribute("fill")).toBe("rgba(255,255,255,0.92)");
    expect(pill.getAttribute("stroke")).toBe("rgba(196,97,103,0.35)");
    expect(screen.getByText("Recombination rate (cM/Mb)")).toBeInTheDocument();
    expect(root().querySelector('[data-gene="HBB"]')).not.toBeNull();
  });

  it("puts the canvas first and the export svg first in its root, which is what the image export looks for", () => {
    render(<RegionalPlot {...props()} />);
    expect(root().id).toBe("plot-root");
    expect(root().firstElementChild?.tagName).toBe("CANVAS");
    expect(root().querySelectorAll("svg")[0].querySelector("title")).not.toBeNull();
    expect(root().querySelectorAll("svg")).toHaveLength(2);
  });

  it("shows only coding genes by default, and every feature on request", () => {
    const { rerender } = render(<RegionalPlot {...props()} />);
    expect(root().querySelector('[data-gene="LNCX"]')).toBeNull();
    rerender(<RegionalPlot {...props({ genesFilter: "all" })} />);
    expect(root().querySelector('[data-gene="LNCX"]')).not.toBeNull();
  });

  const heightOf = () => Number(root().querySelector("svg")!.getAttribute("viewBox")!.split(" ")[3]);
  const withGenes = (value: RegionGene[]) => context({ genes: { status: "ok", source: "portal", value } });

  it("draws every gene row the genes need, with no cap of ten and no 'more genes' note, as LocusZoom's gene panel does", () => {
    const stacked = Array.from({ length: 14 }, (_, i) => gene(`STACK${i}`, 1_100_000, 1_300_000));
    render(<RegionalPlot {...props({ context: withGenes(stacked) })} />);
    for (let i = 0; i < 14; i += 1) expect(root().querySelector(`[data-gene="STACK${i}"]`)).not.toBeNull();
    expect(screen.queryByText(/not shown/)).toBeNull();
    expect(heightOf()).toBe(regionDims(1000, { catalog: true, geneRows: 14 }).height);
  });

  it("sizes the track by the genes in view, not by a dense neighbour just off the edge of it", () => {
    const offTheEdge = Array.from({ length: 14 }, (_, i) => gene(`EDGE${i}`, 1_410_000, 1_450_000));
    render(<RegionalPlot {...props({ context: withGenes([gene("HBB", 1_150_000, 1_160_000), ...offTheEdge]) })} />);
    expect(root().querySelector('[data-gene="HBB"]')).not.toBeNull();
    expect(root().querySelector('[data-gene="EDGE0"]')).toBeNull();
    expect(heightOf()).toBe(regionDims(1000, { catalog: true, geneRows: 1 }).height);
  });

  it("does not leak tiny off-screen left-margin genes into the SVG or inflate blank top rows", () => {
    // Gene ends 500bp (~1px) left of view.start: its minWidthPx=5 fallback used to push x1 past dims.left.
    const tinyLeft = gene("TINYLEFT", 999_000, 999_500, { exons: [] });
    const leftCluster = Array.from({ length: 5 }, (_, i) => gene(`LONGLEFTGENE_${i}`, 990_000, 999_000));
    const visible = gene("HBB", 1_002_000, 1_012_000);
    render(<RegionalPlot {...props({ context: withGenes([tinyLeft, ...leftCluster, visible]) })} />);
    expect(root().querySelector('[data-gene="TINYLEFT"]')).toBeNull();
    expect(root().querySelector('[data-gene="LONGLEFTGENE_0"]')).toBeNull();
    expect(root().querySelector('[data-gene="HBB"]')).not.toBeNull();
    expect(heightOf()).toBe(regionDims(1000, { catalog: true, geneRows: 1 }).height);
  });

  it("formats subnormal p-values in the hover tooltip as underflow bounds and explains missing/zero SE underflow", () => {
    for (const underflowRow of [
      [1_200_000, "A", "G", 1e-320, 0.42, 0, 0.2, "HLA-B", "rs1200000"] as RegionRow,
      [1_200_000, "T", "C", 0, 2.2, null, 0.15, "HLA-B", "rs1200001"] as RegionRow,
    ]) {
      const subnormal = [underflowRow];
      const key = `${underflowRow[0]}:${underflowRow[1]}:${underflowRow[2]}`;
      const first = render(<RegionalPlot {...props({ rows: subnormal, selectedKey: key })} />);
      const ring = document.querySelector('[data-testid="selected-mark"] circle')!;
      const at = { x: Number(ring.getAttribute("cx")), y: Number(ring.getAttribute("cy")) };
      first.unmount();
      const second = render(<RegionalPlot {...props({ rows: subnormal })} />);
      move(at.x, at.y);
      const tip = screen.getByTestId("region-tooltip");
      expect(tip).toHaveTextContent("p < 1e−308");
      expect(tip).toHaveTextContent("SE — (p underflow)");
      second.unmount();
    }
  });

  it("does not annotate SE as underflow when p is not at the underflow floor, SE is non-zero, or beta is missing", () => {
    const at = dotAt(1);
    const first = render(<RegionalPlot {...props()} />);
    move(at.x, at.y);
    const tip = screen.getByTestId("region-tooltip");
    expect(tip).toHaveTextContent("SE 0.0100");
    expect(tip).not.toHaveTextContent("(p underflow)");
    first.unmount();

    const noBeta: RegionRow[] = [[1_200_000, "A", "G", 0, null, null, 0.2, "HLA-B", "rs1200000"]];
    const probe = render(<RegionalPlot {...props({ rows: noBeta, selectedKey: "1200000:A:G" })} />);
    const ring = document.querySelector('[data-testid="selected-mark"] circle')!;
    const floorPos = { x: Number(ring.getAttribute("cx")), y: Number(ring.getAttribute("cy")) };
    probe.unmount();
    render(<RegionalPlot {...props({ rows: noBeta })} />);
    move(floorPos.x, floorPos.y);
    expect(screen.getByTestId("region-tooltip")).not.toHaveTextContent("(p underflow)");
  });

  it("marks a catalog hit only where a tested variant sits", () => {
    render(<RegionalPlot {...props()} />);
    const marks = root().querySelectorAll('[data-testid="catalog-track"] line[stroke="#2a3fb5"]');
    // 1,200,000 is a tested row; 1,350,000 is a catalog hit at a position this series never tested.
    expect(marks).toHaveLength(1);
  });

  it("says so when no catalog hit lands on a tested variant, and omits the track when there is no catalog", () => {
    const { rerender } = render(<RegionalPlot {...props({ rows: [row(1_100_000, 1e-3)] })} />);
    expect(screen.getByText("No catalog hits at tested variants in this window")).toBeInTheDocument();
    rerender(<RegionalPlot {...props({ context: context({ catalog: { status: "unavailable", reason: "http" } }) })} />);
    expect(root().querySelector('[data-testid="catalog-track"]')).toBeNull();
  });

  it("omits the recombination axis when there is no curve", () => {
    const { rerender } = render(<RegionalPlot {...props({ context: context({ recomb: { status: "unavailable", reason: "timeout" } }) })} />);
    expect(root().querySelector('[data-testid="recomb-axis"]')).toBeNull();
    rerender(<RegionalPlot {...props({ context: context({ recomb: { status: "ok", source: "portal", value: { pos: [], rate: [] } } }) })} />);
    expect(root().querySelector('[data-testid="recomb-axis"]')).toBeNull();
    rerender(<RegionalPlot {...props({ context: context({ recomb: { status: "ok", source: "portal", value: { pos: [1_200_000], rate: [12] } } }) })} />);
    expect(root().querySelector('[data-testid="recomb-axis"]')).toBeNull();
  });

  it("says why a gene track is empty", () => {
    const { rerender } = render(<RegionalPlot {...props({ context: null })} />);
    expect(screen.getByText("Loading genes…")).toBeInTheDocument();
    rerender(<RegionalPlot {...props({ context: context({ genes: { status: "unavailable", reason: "network" } }) })} />);
    expect(screen.getByText("Genes are unavailable for this window.")).toBeInTheDocument();
    rerender(<RegionalPlot {...props({ context: context({ genes: { status: "ok", source: "portal", value: [] } }) })} />);
    expect(screen.getByText("No genes in this window.")).toBeInTheDocument();
  });

  it("breaks the y axis with a shaded band, dashed guide, round upper ticks, >308 floor tick, and confined recombination axis when p=0 forces it", () => {
    const { unmount } = render(<RegionalPlot {...props({ rows: [row(1_100_000, 0), row(1_200_000, 1e-5)] })} />);
    const leftYTicks = [...root().querySelectorAll('svg:first-of-type > g:not([data-testid]) > text[text-anchor="end"]')].map((node) => node.textContent);
    expect(leftYTicks).toEqual(["0", "5", "10", "15", "20", "100", "200", ">308"]);
    expect(screen.queryByText("323")).toBeNull();
    expect(root().querySelector("polyline[stroke='#8b8494']")).not.toBeNull();
    const breakBand = root().querySelector('[data-testid="axis-break-band"]')!;
    expect(breakBand).not.toBeNull();
    const breakGuide = root().querySelector('[data-testid="axis-break-guide"]')!;
    expect(breakGuide).not.toBeNull();
    expect(breakGuide.getAttribute("stroke")).toBe("#d5d0df");
    expect(breakGuide.getAttribute("stroke-dasharray")).toBe("3 4");
    const ceiling = root().querySelector('[data-testid="underflow-ceiling"]')!;
    expect(ceiling).not.toBeNull();
    const ceilingLine = ceiling.querySelector("line")!;
    const ceilingText = ceiling.querySelector("text")!;
    expect(ceilingLine.getAttribute("stroke-dasharray")).toBe("2 3");
    expect(Number(ceilingText.getAttribute("y"))).toBe(Number(ceilingLine.getAttribute("y1")) - 7);
    expect(ceilingText.getAttribute("text-anchor")).toBe("start");
    expect(ceilingText.getAttribute("stroke-width")).toBe("3");
    expect(ceiling).toHaveTextContent("p < 2.2×10⁻³⁰⁸ floor");
    // Recombination right-axis ticks stay strictly below the axis break.
    const recombAxis = root().querySelector('[data-testid="recomb-axis"]')!;
    const recombRail = recombAxis.querySelector('[data-testid="recomb-axis-rail"]')!;
    expect(recombRail).not.toBeNull();
    expect(Number(recombRail.getAttribute("y1"))).toBeGreaterThan(Number(breakGuide.getAttribute("y1")));
    const topRecombTick = [...recombAxis.querySelectorAll("text")].find((node) => node.textContent === "100")!;
    expect(Number(topRecombTick.getAttribute("y"))).toBeGreaterThan(Number(breakGuide.getAttribute("y1")));
    unmount();

    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
    try {
      render(<RegionalPlot {...props({ rows: [row(1_100_000, 0), row(1_200_000, 1e-5)] })} />);
      const compactCeiling = root().querySelector('[data-testid="underflow-ceiling"]')!;
      expect(compactCeiling.querySelector("line")).not.toBeNull();
      expect(compactCeiling.querySelector("text")).toBeNull();
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
    }
  });

  it("keeps the top ceiling tick label for extreme continuous peaks without showing the underflow floor cue", () => {
    render(<RegionalPlot {...props({ rows: [row(1_100_000, 1.5e-261), row(1_200_000, 1e-5)] })} />);
    expect(screen.getByText("261")).toBeInTheDocument();
    expect(root().querySelector('[data-testid="axis-break-guide"]')).not.toBeNull();
    expect(root().querySelector('[data-testid="underflow-ceiling"]')).toBeNull();
  });

  it("computes y-axis scale and underflow floor cue over visible [view.start, view.end] rather than off-screen dataWindow rows", () => {
    const widerDataWindow: RegionWindow = { chrom: "11", start: 900_000, end: 1_500_000 };
    const zoomedView: RegionWindow = { chrom: "11", start: 1_100_000, end: 1_300_000 };
    render(
      <RegionalPlot
        {...props({
          dataWindow: widerDataWindow,
          view: zoomedView,
          rows: [row(950_000, 0), row(1_150_000, 1e-5), row(1_250_000, 1e-7), row(1_450_000, 1e-320)],
        })}
      />,
    );
    expect(root().querySelector('[data-testid="axis-break-guide"]')).toBeNull();
    expect(root().querySelector('[data-testid="underflow-ceiling"]')).toBeNull();
    expect(screen.queryByText(">308")).toBeNull();
  });

  it("does not let a clipped off-edge row shadow a visible row inside the hit radius", () => {
    const widerDataWindow: RegionWindow = { chrom: "11", start: 900_000, end: 1_500_000 };
    const clippedLeft = row(998_000, 1e-6); // ~4.5px left of assoc.left (clipped)
    const visibleEdge = row(1_002_000, 1e-6); // ~4.5px right of assoc.left (visible)
    const onSelect = vi.fn();
    render(
      <RegionalPlot
        {...props({
          dataWindow: widerDataWindow,
          rows: [clippedLeft, visibleEdge],
          onSelect,
        })}
      />,
    );
    const dims = regionDims(1000, { catalog: true, geneRows: 1 });
    // Pointer 1px inside the left edge: closer to clippedLeft (5.5px) than visibleEdge (3.5px? or at left edge: 4.5px vs 4.5px)
    const probe = render(
      <RegionalPlot
        {...props({
          dataWindow: widerDataWindow,
          rows: [clippedLeft, visibleEdge],
          selectedKey: "1002000:A:G",
        })}
      />,
    );
    const ring = probe.container.querySelector('[data-testid="selected-mark"] circle')!;
    const visY = Number(ring.getAttribute("cy"));
    probe.unmount();

    click(dims.left + 0.5, visY);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("says there are no variants, rather than drawing an empty frame in silence", () => {
    const { rerender } = render(<RegionalPlot {...props({ rows: [] })} />);
    expect(screen.getByText("No variants were tested in this window.")).toBeInTheDocument();
    rerender(<RegionalPlot {...props({ rows: [], loading: true })} />);
    expect(screen.queryByText("No variants were tested in this window.")).toBeNull();
    expect(screen.getByTestId("region-loading")).toHaveTextContent("Loading region…");
  });

  it("says the variants could not be loaded, not that none were tested, and keeps the shading of what is not loaded", () => {
    const elsewhere: RegionWindow = { chrom: "11", start: 2_000_000, end: 2_100_000 };
    render(<RegionalPlot {...props({ rows: [], rowsFailed: true, dataWindow: elsewhere })} />);
    expect(screen.getByText("The variants of this window could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByText("No variants were tested in this window.")).toBeNull();
    expect(root().querySelectorAll('rect[fill="#f3f2f7"]').length).toBeGreaterThan(0);
  });

  it("says the gene models could not be loaded, rather than loading for ever", () => {
    render(<RegionalPlot {...props({ context: null, contextFailed: true })} />);
    expect(screen.getByText("Gene models could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByText("Loading genes…")).toBeNull();
  });

  it("draws the recombination fill behind LD dots, and the white halo and curve over LD dots before the reference diamond", () => {
    // A 1 kb view, and a curve whose only points are 100 kb either side: nothing of it is "near" the panel, and all of it crosses.
    const narrow: RegionWindow = { chrom: "11", start: 1_200_000, end: 1_201_000 };
    const crossing = context({ recomb: { status: "ok", source: "portal", value: { pos: [1_100_000, 1_300_000], rate: [10, 50] } } });
    const narrowRows = [row(1_200_200, 1e-4), row(1_200_800, 1e-9)];
    const ld = new Map([["1200200:A:G", 0.1]]);
    render(<RegionalPlot {...props({ view: narrow, dataWindow: narrow, rows: narrowRows, ld, referenceKey: "1200800:A:G", context: crossing })} />);
    const canvas = document.querySelector("canvas")!;
    const calls = (canvas.getContext("2d") as unknown as RecordingCanvasContext).calls;
    const fillIdx = calls.findIndex((call) => call.method === "fill" && call.fillStyle === "rgba(15,118,110,.075)");
    const dotIdx = calls.findIndex((call) => call.method === "arc");
    const halo = calls.filter((call) => (call.method === "moveTo" || call.method === "lineTo") && call.strokeStyle === "rgba(255,255,255,.88)" && call.lineWidth === 3.6);
    const curve = calls.filter((call) => (call.method === "moveTo" || call.method === "lineTo") && call.strokeStyle === "rgba(15,118,110,.88)" && call.lineWidth === 1.8);
    const curveStrokeIdx = calls.findIndex((call) => call.method === "stroke" && call.strokeStyle === "rgba(15,118,110,.88)");
    const refFillIdx = calls.findIndex((call) => call.method === "fill" && call.fillStyle === "#9632b8");
    const dims = regionDims(1000, { catalog: true, geneRows: 1 });
    expect(fillIdx).toBeGreaterThan(-1);
    expect(fillIdx).toBeLessThan(dotIdx);
    expect(dotIdx).toBeLessThan(curveStrokeIdx);
    expect(curveStrokeIdx).toBeLessThan(refFillIdx);
    expect(halo.map((call) => Math.round(call.args[0]))).toEqual([Math.round(dims.left), Math.round(dims.right)]);
    expect(curve.map((call) => Math.round(call.args[0]))).toEqual([Math.round(dims.left), Math.round(dims.right)]);
  });

  it("marks the gene the page is about across the panels", () => {
    render(<RegionalPlot {...props({ highlightGene: { name: "HBB", start: 1_150_000, end: 1_160_000 } })} />);
    expect(screen.getByTestId("gene-highlight")).toBeInTheDocument();
  });

  it("marks the selected variant with aligned crosshair guides across catalog, association, and gene tracks", () => {
    render(<RegionalPlot {...props({ selectedKey: "1200000:A:G" })} />);
    const mark = screen.getByTestId("selected-mark");
    expect(mark).toBeInTheDocument();
    expect(mark.querySelector('line[data-guide="catalog"]')).not.toBeNull();
    expect(mark.querySelector('line[data-guide="assoc"]')).not.toBeNull();
    expect(mark.querySelector('line[data-guide="genes"]')).not.toBeNull();
  });

  it("shows empty messages when genes or catalog marks only exist outside the visible window", () => {
    const offViewContext = context({
      genes: { status: "ok", source: "portal", value: [gene("FAR", 1_550_000, 1_560_000)] },
      catalog: { status: "ok", source: "portal", value: [{ pos: 1_550_000, rsid: "rs1550000", trait: "Far trait", logP: 10, count: 1 }] },
    });
    render(<RegionalPlot {...props({ rows: [row(1_550_000, 1e-8)], context: offViewContext })} />);
    expect(screen.getByText("No genes in this window.")).toBeInTheDocument();
    expect(screen.getByText("No catalog hits at tested variants in this window")).toBeInTheDocument();
  });

  it("clamps fallback gene bars to dims.right, keys duplicate exons cleanly, and uses fewer x-ticks on compact viewports", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const dims = regionDims(1000, { catalog: true, geneRows: 2 });
    const edgeFallback = gene("EDGE", 1_399_990, 1_400_000, { exons: [], strand: null, type: null });
    const dupExons = gene("DUP", 1_150_000, 1_160_000, { exons: [[1_150_000, 1_152_000], [1_150_000, 1_154_000]] });
    const { unmount } = render(<RegionalPlot {...props({ context: withGenes([edgeFallback, dupExons]) })} />);
    const bar = root().querySelector('[data-gene="EDGE"] rect')!;
    expect(Number(bar.getAttribute("x")) + Number(bar.getAttribute("width"))).toBeLessThanOrEqual(dims.right + 0.01);
    expect(root().querySelectorAll('[data-gene="DUP"] rect')).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    const wideTicks = root().querySelectorAll('line[stroke="#b9b4c4"]').length;
    unmount();

    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
    try {
      render(<RegionalPlot {...props()} />);
      const compactTicks = root().querySelectorAll('line[stroke="#b9b4c4"]').length;
      expect(compactTicks).toBeLessThanOrEqual(wideTicks);
      expect(compactTicks).toBeLessThanOrEqual(5);
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
    }
  });
});

describe("RegionalPlot catalog labels", () => {
  /* The catalog hit at 1,200,000 is a tested row (row 1). */
  const inLd = new Map([["1200000:A:G", 0.9]]);
  const labels = () => root().querySelector('[data-testid="catalog-labels"]');

  it("names the catalogued variants in LD with the reference, when asked", () => {
    render(<RegionalPlot {...props({ labelCatalog: true, ld: inLd, referenceKey: "1100000:A:G" })} />);
    expect(labels()).not.toBeNull();
    expect(labels()).toHaveTextContent("Hemoglobin concentration");
  });

  it("names every catalogued variant in LD that has room, with no cap of eight", () => {
    const many = Array.from({ length: 12 }, (_, i) => row(1_040_000 + i * 30_000, 10 ** -(3 + i)));
    const catalog = many.map((r, i) => ({ pos: r[0], rsid: `rs${r[0]}`, trait: `Trait ${i}`, logP: 9, count: 1 }));
    const ld = new Map(many.map((r) => [`${r[0]}:A:G`, 0.9] as [string, number]));
    render(<RegionalPlot {...props({ rows: many, labelCatalog: true, ld, referenceKey: `${many[0][0]}:A:G`, context: context({ catalog: { status: "ok", source: "portal", value: catalog } }) })} />);
    expect(labels()!.querySelectorAll("text").length).toBeGreaterThan(8);
  });

  it("draws none by default, which is LocusZoom's \"No catalog labels\"", () => {
    render(<RegionalPlot {...props({ labelCatalog: false, ld: inLd, referenceKey: "1100000:A:G" })} />);
    expect(labels()).toBeNull();
  });

  it("draws none without LD, or when the variant is not in LD with the reference", () => {
    const { rerender } = render(<RegionalPlot {...props({ labelCatalog: true, ld: null })} />);
    expect(labels()).toBeNull();
    rerender(<RegionalPlot {...props({ labelCatalog: true, ld: new Map([["1200000:A:G", 0.1]]), referenceKey: "1100000:A:G" })} />);
    expect(labels()).toBeNull();
  });

  it("draws none when the catalog is unavailable", () => {
    render(<RegionalPlot {...props({ labelCatalog: true, ld: inLd, context: context({ catalog: { status: "unavailable", reason: "http" } }) })} />);
    expect(labels()).toBeNull();
  });

  it("leaves them off a phone-width plot, where there is no room beside a dot", () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
    try {
      render(<RegionalPlot {...props({ labelCatalog: true, ld: inLd, referenceKey: "1100000:A:G" })} />);
      expect(labels()).toBeNull();
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
    }
  });
});

describe("RegionalPlot pointer", () => {
  it("shows a tooltip for the variant under the pointer, with its r² against the reference", () => {
    const at = dotAt(1);
    const ld = new Map([["1200000:A:G", 0.91], ["1100000:A:G", 0.12]]);
    render(<RegionalPlot {...props({ ld, referenceKey: "1100000:A:G" })} />);
    move(at.x, at.y);
    const tip = screen.getByTestId("region-tooltip");
    expect(tip).toHaveTextContent("11:1,200,000 A/G");
    expect(tip).toHaveTextContent("rs1200000 · GENE1");
    expect(tip).toHaveTextContent("p = 1.00e−9");
    expect(tip).toHaveTextContent("r² 0.910 with the reference");
    move(5, 5);
    expect(screen.queryByTestId("region-tooltip")).toBeNull();
  });

  it("names the reference variant as such, and a variant the panel lacks as having no r²", () => {
    const ld = new Map([["1100000:A:G", 1]]);
    const reference = dotAt(0);
    render(<RegionalPlot {...props({ ld, referenceKey: "1100000:A:G" })} />);
    move(reference.x, reference.y);
    expect(screen.getByTestId("region-tooltip")).toHaveTextContent("LD reference variant");
    const other = dotAt(1);
    move(other.x, other.y);
    expect(screen.getByTestId("region-tooltip")).toHaveTextContent("r² not available");
  });

  it("does not index into rows it no longer has: the hover of one series must not outlive its rows", () => {
    // The crash this pins: switching ancestry replaced the rows while a hover index from the old rows was kept,
    // and the next render read `rows[index][0]` of an array with nothing at that index.
    const at = dotAt(2);
    const { rerender } = render(<RegionalPlot {...props()} />);
    move(at.x, at.y);
    expect(screen.getByTestId("region-tooltip")).toBeInTheDocument();
    expect(() => rerender(<RegionalPlot {...props({ rows: [] })} />)).not.toThrow();
    expect(screen.queryByTestId("region-tooltip")).toBeNull();
    expect(screen.queryByTestId("hover-mark")).toBeNull();
    // And a different set of rows does not reuse the old index for a different variant.
    rerender(<RegionalPlot {...props({ rows: [row(1_100_000, 1e-3)] })} />);
    expect(screen.queryByTestId("region-tooltip")).toBeNull();
  });

  it("selects on a click, and clears on a click on nothing", () => {
    const onSelect = vi.fn();
    const at = dotAt(1);
    render(<RegionalPlot {...props({ onSelect })} />);
    click(at.x, at.y);
    expect(onSelect).toHaveBeenLastCalledWith(1);
    click(900, 250);
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("opens the variant on a double click and on ctrl- or cmd-click, as the old page did", () => {
    const onOpenVariant = vi.fn();
    const onSelect = vi.fn();
    const at = dotAt(1);
    render(<RegionalPlot {...props({ onOpenVariant, onSelect })} />);
    click(at.x, at.y);
    click(at.x, at.y);
    expect(onOpenVariant).toHaveBeenCalledTimes(1);
    expect(onOpenVariant).toHaveBeenCalledWith(1);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
    click(at.x, at.y, { metaKey: true });
    expect(onOpenVariant).toHaveBeenCalledTimes(2);
  });

  it("pans on a drag, reports the new view once on release, and does not select", () => {
    const onViewChange = vi.fn();
    const onSelect = vi.fn();
    render(<RegionalPlot {...props({ onViewChange, onSelect })} />);
    down(500, 200);
    move(400, 200, 1);
    expect(onViewChange).not.toHaveBeenCalled();
    up(400, 200);
    expect(onViewChange).toHaveBeenCalledTimes(1);
    const next = onViewChange.mock.calls[0][0] as RegionWindow;
    // Dragging left reveals what is to the right of the view.
    expect(next.start).toBeGreaterThan(view.start);
    expect(next.end - next.start).toBe(view.end - view.start);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("captures the pointer from the press, so a release anywhere is heard", () => {
    const capture = vi.spyOn(Element.prototype, "setPointerCapture");
    render(<RegionalPlot {...props()} />);
    down(500, 200);
    expect(capture).toHaveBeenCalledWith(1);
  });

  it("ends a drag that was armed when no button is down any more, instead of panning the view under a mouse that is only moving", () => {
    const onViewChange = vi.fn();
    render(<RegionalPlot {...props({ onViewChange })} />);
    // Pressed on the plot, moved off it without travelling sideways, and released outside, where the plot heard nothing.
    down(500, 200);
    move(500, 400, 0);
    // Back over the plot with no button held: this used to start a drag from the old press.
    move(300, 400, 0);
    move(250, 400, 0);
    up(250, 400);
    expect(onViewChange).not.toHaveBeenCalled();
    expect(root()).toHaveStyle({ cursor: "grab" });
  });

  it("still pans on a drag with the button held all the way", () => {
    const onViewChange = vi.fn();
    render(<RegionalPlot {...props({ onViewChange })} />);
    down(500, 200);
    move(450, 200, 1);
    move(400, 200, 1);
    up(400, 200);
    expect(onViewChange).toHaveBeenCalledTimes(1);
  });

  it("treats a press that barely moves as a click, not a drag", () => {
    const onViewChange = vi.fn();
    const onSelect = vi.fn();
    render(<RegionalPlot {...props({ onViewChange, onSelect })} />);
    down(900, 250);
    move(902, 250, 1);
    up(902, 250);
    expect(onViewChange).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("opens the gene page from a linked gene, and does nothing for one the app has no page for", () => {
    const onOpenGene = vi.fn();
    const { rerender } = render(<RegionalPlot {...props({ onOpenGene })} />);
    const hbb = root().querySelector('[data-gene="HBB"] text')!;
    const x = Number(hbb.getAttribute("x"));
    const y = Number(hbb.getAttribute("y")) - 8;
    click(x, y);
    expect(onOpenGene).toHaveBeenCalledWith("HBB");
    rerender(<RegionalPlot {...props({ onOpenGene, genesFilter: "all" })} />);
    onOpenGene.mockClear();
    const lnc = root().querySelector('[data-gene="LNCX"] text')!;
    click(Number(lnc.getAttribute("x")), Number(lnc.getAttribute("y")) - 8);
    expect(onOpenGene).not.toHaveBeenCalled();
  });

  it("selects the tested variant under a catalog mark when the mark is clicked, the strongest where a position has several", () => {
    const onSelect = vi.fn();
    // Two alleles at 1,200,000: the catalog mark is for the position, and the stronger allele is the one selected.
    const two: RegionRow[] = [row(1_100_000, 1e-3), [1_200_000, "A", "T", 1e-4, 0.1, 0.01, 0.2, null, null], row(1_200_000, 1e-9)];
    render(<RegionalPlot {...props({ rows: two, onSelect })} />);
    const mark = root().querySelector('[data-testid="catalog-track"] line[stroke="#2a3fb5"]')!;
    const x = Number(mark.getAttribute("x1"));
    const y = Number(mark.getAttribute("y2")) + 4;
    click(x, y);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it("drops a hover when the scale under a still pointer changes, since its position was found on the old one", () => {
    const { x, y } = (() => {
      const at = dotAt(1);
      return at;
    })();
    const { rerender } = render(<RegionalPlot {...props()} />);
    move(x, y);
    expect(screen.getByTestId("region-tooltip")).toBeInTheDocument();
    // Same rows, a view shifted a tenth: the dot is no longer where the pointer is.
    rerender(<RegionalPlot {...props({ view: panWindow(view, 0.1, "GRCh38") })} />);
    expect(screen.queryByTestId("region-tooltip")).toBeNull();
  });

  it("describes a catalog hit under the pointer, and says clicking selects its variant", () => {
    render(<RegionalPlot {...props()} />);
    const mark = root().querySelector('[data-testid="catalog-track"] line[stroke="#2a3fb5"]')!;
    move(Number(mark.getAttribute("x1")), Number(mark.getAttribute("y2")) + 4);
    const tip = screen.getByTestId("region-tooltip");
    expect(tip).toHaveTextContent("rs1200000");
    expect(tip).toHaveTextContent("Hemoglobin concentration");
    expect(tip).toHaveTextContent("p = 3.98e−34");
    expect(tip).toHaveTextContent("6 GWAS Catalog entries at this position");
    expect(tip).toHaveTextContent("Click to select this variant");
  });

  it("formats extreme catalog -log10(p) values in the tooltip without underflowing to 0.00e+0", () => {
    const extremeCatalog = context({
      catalog: {
        status: "ok",
        source: "portal",
        value: [{ pos: 1_200_000, rsid: "rs1200000", trait: "Hemoglobin concentration", logP: 400, count: 1 }],
      },
    });
    render(<RegionalPlot {...props({ context: extremeCatalog })} />);
    const mark = root().querySelector('[data-testid="catalog-track"] line[stroke="#2a3fb5"]')!;
    move(Number(mark.getAttribute("x1")), Number(mark.getAttribute("y2")) + 4);
    const tip = screen.getByTestId("region-tooltip");
    expect(tip).toHaveTextContent("p = 1.00e−400");
    expect(tip).not.toHaveTextContent("0.00e+0");
  });

  it("describes a gene under the pointer", () => {
    render(<RegionalPlot {...props()} />);
    const hbb = root().querySelector('[data-gene="HBB"] text')!;
    move(Number(hbb.getAttribute("x")), Number(hbb.getAttribute("y")) - 8);
    const tip = screen.getByTestId("region-tooltip");
    expect(tip).toHaveTextContent("HBB");
    expect(tip).toHaveTextContent("protein coding");
    expect(tip).toHaveTextContent("ENSG-HBB");
    expect(tip).toHaveTextContent("Click to open the gene page");
  });

  it("does not hit variants, catalog marks, or genes when hovering in the left or right axis gutters", () => {
    const edgeRow = row(1_000_000, 1e-8);
    const edgeContext = context({
      genes: { status: "ok", source: "portal", value: [gene("LEFTG", 990_000, 1_010_000)] },
      catalog: { status: "ok", source: "portal", value: [{ pos: 1_000_000, rsid: "rs1", trait: "Edge trait", logP: 10, count: 1 }] },
    });
    const dims = regionDims(1000, { catalog: true, geneRows: 1 });
    render(<RegionalPlot {...props({ rows: [edgeRow], context: edgeContext })} />);
    // Hover 4px left of dims.left across assoc, catalog, and gene tracks.
    move(dims.left - 4, dims.assoc.top + 20);
    expect(screen.queryByTestId("region-tooltip")).toBeNull();
    move(dims.left - 4, dims.catalog!.bottom - 8);
    expect(screen.queryByTestId("region-tooltip")).toBeNull();
    move(dims.left - 4, dims.genes.top + 18);
    expect(screen.queryByTestId("region-tooltip")).toBeNull();
  });

  it("tracks drag pointerId so a second pointer does not hijack or cancel the drag, and guards releasePointerCapture", () => {
    const onViewChange = vi.fn();
    const hasCapture = vi.fn(() => false);
    const releaseCapture = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { configurable: true, value: hasCapture });
    Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { configurable: true, value: releaseCapture });
    try {
      render(<RegionalPlot {...props({ onViewChange })} />);
      down(500, 200);
      // Secondary pointer should be ignored completely.
      fireEvent.pointerDown(root(), { clientX: 600, clientY: 200, pointerId: 2, pointerType: "touch", button: 0, buttons: 1 });
      fireEvent.pointerMove(root(), { clientX: 700, clientY: 200, pointerId: 2, pointerType: "touch", buttons: 1 });
      fireEvent.pointerUp(root(), { clientX: 700, clientY: 200, pointerId: 2, pointerType: "touch", button: 0 });
      expect(onViewChange).not.toHaveBeenCalled();

      // Primary pointer completes the drag.
      move(400, 200, 1);
      up(400, 200);
      expect(onViewChange).toHaveBeenCalledTimes(1);
      expect(hasCapture).toHaveBeenCalledWith(1);
      expect(releaseCapture).not.toHaveBeenCalled();
    } finally {
      delete (HTMLElement.prototype as { hasPointerCapture?: unknown }).hasPointerCapture;
      delete (HTMLElement.prototype as { releasePointerCapture?: unknown }).releasePointerCapture;
    }
  });
});

describe("RegionalPlot keyboard and wheel", () => {
  it("pans with the arrow keys and zooms with plus and minus", () => {
    const onViewChange = vi.fn();
    render(<RegionalPlot {...props({ onViewChange })} />);
    fireEvent.keyDown(root(), { key: "ArrowRight" });
    expect(onViewChange).toHaveBeenLastCalledWith(panWindow(view, 0.25, "GRCh38"));
    fireEvent.keyDown(root(), { key: "ArrowLeft" });
    expect(onViewChange).toHaveBeenLastCalledWith(panWindow(view, -0.25, "GRCh38"));
    fireEvent.keyDown(root(), { key: "+" });
    expect(onViewChange).toHaveBeenLastCalledWith(zoomWindow(view, 0.5, "GRCh38"));
    fireEvent.keyDown(root(), { key: "-" });
    expect(onViewChange).toHaveBeenLastCalledWith(zoomWindow(view, 2, "GRCh38"));
  });

  it("leaves the browser's own shortcuts to the browser: Back is Alt+Left or Cmd+Left, and the page zoom is Ctrl or Cmd with + and -", () => {
    const onViewChange = vi.fn();
    render(<RegionalPlot {...props({ onViewChange })} />);
    for (const chord of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }]) {
      for (const key of ["ArrowLeft", "ArrowRight", "+", "=", "-", "_"]) {
        // fireEvent answers false when the default was prevented: the browser must still get these.
        expect(fireEvent.keyDown(root(), { key, ...chord })).toBe(true);
      }
    }
    expect(onViewChange).not.toHaveBeenCalled();
    // Shift is not a chord: plus is Shift+= on most keyboards.
    expect(fireEvent.keyDown(root(), { key: "+", shiftKey: true })).toBe(false);
    expect(onViewChange).toHaveBeenCalledTimes(1);
  });

  it("clears the selection on Escape, and only then", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<RegionalPlot {...props({ onSelect })} />);
    fireEvent.keyDown(root(), { key: "Escape" });
    expect(onSelect).not.toHaveBeenCalled();
    rerender(<RegionalPlot {...props({ onSelect, selectedKey: "1200000:A:G" })} />);
    fireEvent.keyDown(root(), { key: "Escape" });
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("zooms about the pointer on ctrl+wheel, and leaves a plain wheel to scroll the page", () => {
    const onViewChange = vi.fn();
    render(<RegionalPlot {...props({ onViewChange })} />);
    const plain = new WheelEvent("wheel", { deltaY: -120, clientX: 500, clientY: 200, bubbles: true, cancelable: true });
    root().dispatchEvent(plain);
    expect(onViewChange).not.toHaveBeenCalled();
    expect(plain.defaultPrevented).toBe(false);
    const zoom = new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, clientX: 500, clientY: 200, bubbles: true, cancelable: true });
    root().dispatchEvent(zoom);
    expect(zoom.defaultPrevented).toBe(true);
    expect(onViewChange).toHaveBeenCalledTimes(1);
    const next = onViewChange.mock.calls[0][0] as RegionWindow;
    expect(next.end - next.start).toBeLessThan(view.end - view.start);
  });

  it("keeps the base under the pointer where it was when it zooms", () => {
    const onViewChange = vi.fn();
    render(<RegionalPlot {...props({ onViewChange })} />);
    const dims = regionDims(1000, { catalog: true, geneRows: 1 });
    const pointerX = 300;
    root().dispatchEvent(new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, clientX: pointerX, clientY: 200, bubbles: true, cancelable: true }));
    const next = onViewChange.mock.calls[0][0] as RegionWindow;
    const anchor = bpAt(view, dims.left, dims.right, pointerX);
    // The anchor sits at the same fraction of the window before and after; zooming about the centre would move it.
    const before = (anchor - view.start) / (view.end - view.start);
    const after = (anchor - next.start) / (next.end - next.start);
    expect(after).toBeCloseTo(before, 3);
    expect(Math.abs(before - 0.5)).toBeGreaterThan(0.1);
  });

  it("zooms by the same amount for a notch whatever unit the device reports it in, and bounds a page or a huge delta", () => {
    const factorFor = (init: WheelEventInit) => {
      const onViewChange = vi.fn();
      const { unmount } = render(<RegionalPlot {...props({ onViewChange })} />);
      root().dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, clientX: 500, clientY: 200, bubbles: true, cancelable: true, ...init }));
      const next = onViewChange.mock.calls[0]?.[0] as RegionWindow | undefined;
      unmount();
      return next ? spanOf(next) / spanOf(view) : 1;
    };
    const pixelNotch = factorFor({ deltaY: -100, deltaMode: 0 });
    expect(pixelNotch).toBeLessThan(0.7);
    // Firefox reports the same notch as three LINES, which read as pixels was a 1% zoom and no zoom at all.
    expect(factorFor({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(pixelNotch, 1);
    expect(factorFor({ deltaY: -1, deltaMode: 2 })).toBeCloseTo(Math.exp(-1.2), 1);
    expect(factorFor({ deltaY: -5000, deltaMode: 0 })).toBeCloseTo(Math.exp(-1.2), 1);
  });

  it("is a focusable interactive region with a label that says how to use it, keeps region-loading outside the plot container, and passes axe", async () => {
    const { container } = render(<RegionalPlot {...props({ loading: true })} />);
    expect(root()).toHaveAttribute("tabindex", "0");
    expect(root()).toHaveAttribute("role", "region");
    expect(root()).toHaveAttribute("aria-roledescription", "interactive regional association plot");
    expect(root()).toHaveAttribute("aria-label", "Regional association plot for a test");
    const status = screen.getByTestId("region-loading");
    expect(status).toHaveAttribute("role", "status");
    expect(root()).not.toContainElement(status);
    const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations).toEqual([]);
  });
});
