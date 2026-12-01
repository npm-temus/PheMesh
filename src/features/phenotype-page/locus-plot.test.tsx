import { readFileSync } from "node:fs";
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHROMOSOME_TONES, LocusPlot, SUMMARY_BIN_ALPHA, THRESHOLD_STYLES } from "@/features/phenotype-page/locus-plot";
import { plotDims, plotFrame, viewportFor } from "@/features/phenotype-page/plot-geometry";
import { SELECTED_ACCENT } from "@/features/phenotype-page/plot-marks";
import { locus } from "@/features/phenotype-page/test-fixtures";
import { MINUS } from "@/features/variant-page/format";
import type { ManhattanModel, ManhattanPointModel, ManhattanSourcePoint } from "@/features/visualizations-next/phenotype/manhattan/contracts";
import {
  buildDensityLayerFromPacked,
  paintDensityLayer,
} from "@/features/visualizations-next/phenotype/manhattan/manhattan-density-layer";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import { buildManhattanModel } from "@/features/visualizations-next/phenotype/manhattan/manhattan-model";
import { P_VALUE_FLOOR_TICK_LABEL } from "@/features/visualizations-next/phenotype/manhattan/manhattan-scale";
import { projectViewport } from "@/features/visualizations-next/plot-viewport";

vi.mock("@/features/visualizations-next/phenotype/manhattan/manhattan-density-layer", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/features/visualizations-next/phenotype/manhattan/manhattan-density-layer")>();
  return {
    ...original,
    buildDensityLayerFromPacked: vi.fn(original.buildDensityLayerFromPacked),
    paintDensityLayer: vi.fn(original.paintDensityLayer),
  };
});

/**
 * jsdom has no layout, so a bare render measures 0 wide and draws nothing, which is
 * how the plot came to be drawn at the wrong size without a single test noticing (F1):
 * it measured the padded wrapper, not the box it draws and hit-tests in.
 *
 * The stubs below give it a layout that behaves like a browser's where that matters:
 * the root is `rootWidth` wide and its padded wrapper reads WRAPPER_PADDING wider,
 * because `clientWidth` counts padding. A plot that measures the wrong element is
 * therefore drawn that much too wide here, as it was in the browser.
 *
 * Pointer targets are computed from `rootWidth` alone, in the box's own pixels, and
 * never read back from the drawing: a drawing at the wrong size cannot make them agree
 * with it. Canvas pixels are not asserted at all, because a jsdom canvas has no backend
 * and such an assertion could pass without anything having been painted.
 */
const ROOT_ID = "plot-root";
const WRAPPER_PADDING = 16;

let rootWidth = 700;
const resize = { callbacks: [] as Array<() => void>, targets: [] as Element[] };

beforeEach(() => {
  rootWidth = 700;
  resize.callbacks = [];
  resize.targets = [];
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    if (this.id === ROOT_ID) return rootWidth;
    return this.firstElementChild?.id === ROOT_ID ? rootWidth + WRAPPER_PADDING : 0;
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const isRoot = this.id === ROOT_ID;
    const width = isRoot ? rootWidth : 0;
    const height = isRoot ? Number.parseFloat((this as HTMLElement).style.height) || 0 : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) };
  });
  // The repo's observer never reports, so a resize is something the test has to deliver.
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) {
      resize.callbacks.push(() => callback([], this as unknown as ResizeObserver));
    }
    observe(target: Element) {
      resize.targets.push(target);
    }
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const CHROMOSOMES = [
  { name: "1", length: 248_956_422 },
  { name: "2", length: 242_193_529 },
  { name: "3", length: 198_295_559 },
  { name: "4", length: 190_214_555 },
];

/* Zooming pads the window by 4%, which is wider than the 10px gap between chromosomes,
   so a lead within a few Mb of a chromosome's end shows in its neighbour's zoomed view:
   every lead here is kept well clear of both ends. */
const lead = (chrom: string, pos: number, pval: number, geneName: string): Partial<ManhattanSourcePoint> => ({
  chrom,
  pos,
  pval,
  geneName,
  q: -Math.log10(pval),
  isPeak: true,
  significantInPeak: 1,
  variantId: `${chrom}:${pos}:A:G`,
});

const PEAKS = [
  lead("1", 12_000_000, 2e-9, "ALPHA"), // near the left edge
  lead("2", 110_000_000, 4e-8, "BETA"),
  lead("3", 120_000_000, 3e-7, "GAMMA"),
  /* Three leads at the same height packed against the right edge, 17-18 Mb apart: ~12px
     on a 700px plot. The drift F1 caused there is about 15px, so a hover that is off by
     it picks the neighbour on its left rather than the lead being pointed at. */
  lead("4", 150_000_000, 1e-7, "DELTA"),
  lead("4", 167_000_000, 1e-7, "EPSILON"),
  lead("4", 185_000_000, 1e-7, "ZETA"),
];

/** The middle bin's height is the one thing that varies, so two models can differ in their packed cells alone. */
const modelWith = (middleBinQ: number) =>
  buildManhattanModel(
    manhattanFixtureSource({
      chromosomes: CHROMOSOMES,
      peaks: PEAKS,
      densityBins: CHROMOSOMES.flatMap(({ name }) => [
        { chrom: name, start: 0, end: 3_000_000, qMin: 0, qMax: 0.05, count: 120 },
        { chrom: name, start: 60_000_000, end: 63_000_000, qMin: middleBinQ, qMax: middleBinQ + 0.05, count: 30 },
        { chrom: name, start: 120_000_000, end: 123_000_000, qMin: 2.5, qMax: 2.55, count: 8 },
      ]),
    }),
    { focus: null },
  );

const model = modelWith(1);

const leadOf = (gene: string): ManhattanPointModel => model.points.find((point) => point.geneName === gene)!;
const labelOf = (point: ManhattanPointModel) => `${point.chrom}:${point.pos.toLocaleString("en-US")} ${point.ref}/${point.alt}`;

/** Where `point` is in a root `width` px wide: the position in the box a reader points at. */
function position(point: ManhattanPointModel, width: number, zoom: string | null = null) {
  const band = model.bands.find((candidate) => candidate.chrom === zoom) ?? null;
  const projection = projectViewport(viewportFor(model.frame, band), plotFrame(plotDims(width)));
  return { x: projection.x(point.x), y: projection.y(point.y) };
}

type Props = ComponentProps<typeof LocusPlot>;

function mount(overrides: Partial<Props> = {}) {
  const handlers = { onSelect: vi.fn(), onStep: vi.fn(), onActivate: vi.fn(), onLayout: vi.fn() };
  let current: Props = {
    model,
    title: "Manhattan plot for RP_TEST, bangladesh",
    selectedId: null,
    zoom: null,
    lookup: () => undefined,
    exportRootId: ROOT_ID,
    ariaLabel: "Manhattan plot",
    ...handlers,
    ...overrides,
  };
  const view = render(<LocusPlot {...current} />);
  return {
    ...view,
    ...handlers,
    root: screen.getByRole("region", { name: "Manhattan plot" }),
    /** Render again with some props changed, as the explorer does on a selection, a zoom or a server response. */
    update(next: Partial<Props>) {
      current = { ...current, ...next };
      view.rerender(<LocusPlot {...current} />);
    },
  };
}

const pointerMove = (root: HTMLElement, at: { x: number; y: number }, pointerType = "mouse") =>
  fireEvent.pointerMove(root, { clientX: at.x, clientY: at.y, pointerType });
const tooltip = (container: HTMLElement) => container.querySelector<HTMLElement>(".z-\\[5\\]");
/** The tooltip's heading: the variant it is about. */
const tooltipLabel = (container: HTMLElement) => tooltip(container)?.firstElementChild?.textContent ?? null;
/** The drawn leads, independent of their visual size. */
const leadCircles = (root: HTMLElement) => root.querySelector("svg")!.querySelectorAll("circle[data-lead]");
/** The hover and the selection live in the second svg, one group each. */
const marks = (root: HTMLElement, kind: "hover" | "selected") => root.querySelectorAll("svg")[1].querySelectorAll(`[data-mark="${kind}"]`);
/** A spot near the bottom of a 700px plot, more than a hit radius from every dot. */
function emptySpot() {
  const bottom = plotDims(700).bottom - 10;
  for (let x = 120; x < 640; x += 5) {
    const clear = model.points.every((point) => Math.hypot(position(point, 700).x - x, position(point, 700).y - bottom) > 30);
    if (clear) return { x, y: bottom };
  }
  throw new Error("no empty spot");
}

describe("the drawing's size (F1)", () => {
  it.each([700, 375])("is the root's own width at %ipx, not the padded wrapper's", (width) => {
    rootWidth = width;
    const { root, onLayout } = mount();
    const [svg, overlay] = Array.from(root.querySelectorAll("svg"));
    const [x, y, drawnWidth, drawnHeight] = svg.getAttribute("viewBox")!.split(" ").map(Number);
    expect([x, y, drawnWidth]).toEqual([0, 0, width]);
    expect(overlay.getAttribute("viewBox")).toBe(svg.getAttribute("viewBox"));
    expect(root.style.height).toBe(`${drawnHeight}px`);
    expect(onLayout).toHaveBeenLastCalledWith({ width: drawnWidth, height: drawnHeight });
    // The canvas is sized for the same box (1 device pixel per CSS pixel in jsdom): a canvas
    // stretched to a box of another size sits off the axes. Its size, not its pixels.
    const canvas = root.querySelector("canvas")!;
    expect([canvas.width, canvas.height]).toEqual([width, drawnHeight]);
  });

  it("follows the root when it is resized, and observes the root rather than the padded wrapper", () => {
    const { root, onLayout } = mount();
    expect(resize.targets).toContain(root);
    rootWidth = 900;
    act(() => resize.callbacks.forEach((notify) => notify()));
    expect(root.querySelector("svg")!.getAttribute("viewBox")!.split(" ")[2]).toBe("900");
    expect(onLayout).toHaveBeenLastCalledWith({ width: 900, height: plotDims(900).height });
  });

  it("keeps the PNG export's first canvas and first svg: the drawing, with the title, comes first", () => {
    const { root } = mount({ selectedId: "7:55000000:C:T" });
    expect(root.querySelectorAll("canvas")).toHaveLength(1);
    expect(root.querySelector("svg title")?.textContent).toBe("Manhattan plot for RP_TEST, bangladesh");
    expect(root.querySelectorAll("svg")).toHaveLength(2);
  });

  it("neither sizes its canvas nor reports a size before the container has one, using responsive CSS height classes for 0px CLS", () => {
    rootWidth = 0;
    const { root, onLayout } = mount();
    expect(onLayout).not.toHaveBeenCalled();
    expect(root).toHaveClass("h-[296px]", "sm:h-[380px]");
    expect(root.style.height).toBe("");
    // Untouched: the paint step sets the backing store's size first, and skips it without a width.
    expect(root.querySelector("canvas")!.width).toBe(document.createElement("canvas").width);
  });
});

describe("hover and click land on the dot being pointed at (F1)", () => {
  it.each(["ALPHA", "BETA", "GAMMA", "DELTA", "EPSILON", "ZETA"])("hovering %s's own position shows its tooltip, not a neighbour's", (gene) => {
    const { root, container } = mount();
    const point = leadOf(gene);
    pointerMove(root, position(point, 700));
    expect(tooltipLabel(container)).toBe(labelOf(point));
  });

  it("does the same on a phone-width plot, where the leads are closer still", () => {
    rootWidth = 375;
    const { root, container } = mount();
    for (const gene of ["ZETA", "EPSILON", "DELTA"]) {
      const point = leadOf(gene);
      pointerMove(root, position(point, 375));
      expect(tooltipLabel(container)).toBe(labelOf(point));
    }
  });

  it("shows no tooltip where there is no point within the hit radius", () => {
    const { root, container } = mount();
    const away = emptySpot();
    pointerMove(root, position(leadOf("ZETA"), 700));
    expect(tooltip(container)).not.toBeNull();
    pointerMove(root, away);
    expect(tooltip(container)).toBeNull();
  });

  it("clears the tooltip when the pointer leaves, and ignores touch movement, which is a scroll", () => {
    const { root, container } = mount();
    pointerMove(root, position(leadOf("ZETA"), 700));
    expect(tooltip(container)).not.toBeNull();
    // React derives pointerleave from pointerout, so that is what the test has to dispatch.
    fireEvent.pointerOut(root, { relatedTarget: document.body });
    expect(tooltip(container)).toBeNull();
    fireEvent.pointerDown(root, { pointerType: "touch" });
    pointerMove(root, position(leadOf("ZETA"), 700), "touch");
    expect(tooltip(container)).toBeNull();
  });

  it("selects the lead that is clicked, even among close neighbours", () => {
    const { root, onSelect } = mount();
    fireEvent.click(root, { clientX: position(leadOf("ZETA"), 700).x, clientY: position(leadOf("ZETA"), 700).y });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBe(leadOf("ZETA"));
  });

  it("selects nothing when the click lands on empty space", () => {
    const { root, onSelect } = mount();
    const away = emptySpot();
    fireEvent.click(root, { clientX: away.x, clientY: away.y });
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("what the hover card says about a dot", () => {
  /* The old PheWeb card's own example, as a dot of its own. The plain `PEAKS` carry no estimate, frequency or rsid. */
  const oldCardModel = (overrides: Partial<ManhattanSourcePoint> = {}) =>
    buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: CHROMOSOMES,
        peaks: [
          {
            chrom: "2",
            pos: 168_907_981,
            ref: "T",
            alt: "C",
            variantId: "2:168907981:T:C",
            rsids: ["rs2232326"],
            geneName: "G6PC2",
            nearestGenes: ["G6PC2", "SPC25"],
            pval: 1.5e-138,
            q: 137.82,
            isPeak: true,
            significantInPeak: 71,
            beta: -0.25,
            se: 0.0098,
            af: 0.053,
            maf: 0.053,
            ...overrides,
          },
        ],
      }),
      { focus: null },
    );
  /** The rows under the heading, each as the reader sees it. */
  const rowsOf = (container: HTMLElement) =>
    Array.from(tooltip(container)?.lastElementChild?.children ?? []).map((row) => row.textContent);

  it("reads a dot that is not a table locus from its own fields", () => {
    const own = oldCardModel();
    const { root, container } = mount({ model: own });
    pointerMove(root, position(own.points[0], 700));
    expect(tooltipLabel(container)).toBe("2:168,907,981 T/C");
    expect(rowsOf(container)).toEqual([
      "rsID: rs2232326",
      "Nearest genes: G6PC2, SPC25",
      `P-value: 1.50e${MINUS}138`,
      `Beta: ${MINUS}0.2500 (SE: 0.0098)`,
      "AF: 0.053",
      "Significant variants in peak: 71",
    ]);
  });

  it("reads a table locus from the table, so the card and the inspector beside it agree", () => {
    const own = oldCardModel();
    const point = own.points[0];
    const lookup = (id: string) =>
      id === point.variantId ? locus({ id, p: 1.5e-138, genes: ["G6PC2"], rsids: ["rs2232326"], beta: -0.24, se: 0.01, af: 0.05, maf: 0.05, sig: 70 }) : undefined;
    const { root, container } = mount({ model: own, lookup });
    pointerMove(root, position(point, 700));
    expect(rowsOf(container)).toContain("Significant variants in peak: 70");
    expect(rowsOf(container)).toContain(`Beta: ${MINUS}0.2400 (SE: 0.0100)`);
  });

  it("keeps the old two-line fallback's information for a dot with nothing but a position and a p-value", () => {
    const own = oldCardModel({ rsids: [], nearestGenes: [], geneName: null, beta: null, se: null, af: null, maf: null, significantInPeak: null, isPeak: false });
    const { root, container } = mount({ model: own });
    pointerMove(root, position(own.points[0], 700));
    expect(rowsOf(container)).toEqual(["Nearest genes: none", `P-value: 1.50e${MINUS}138`]);
  });
});

describe("zooming onto a chromosome", () => {
  it("names the chromosome, ticks in megabases and draws only that chromosome's leads", () => {
    const whole = mount();
    expect(leadCircles(whole.root)).toHaveLength(6);
    whole.unmount();

    const { root } = mount({ zoom: "2" });
    expect(within(root).getByText("chr2")).toBeInTheDocument();
    expect(within(root).getAllByText(/^\d+ Mb$/).length).toBeGreaterThanOrEqual(3);
    expect(within(root).queryByText("chr1")).toBeNull();
    expect(leadCircles(root)).toHaveLength(1);
  });
});

/** Find an SVG `<text>` element in the export drawing by its full rendered text (including `<tspan>` children). */
const svgText = (root: HTMLElement, text: string) =>
  Array.from(root.querySelector("svg")!.querySelectorAll("text")).find((el) => el.textContent === text) ?? null;

describe("compact and desktop layouts", () => {
  it("draws gene labels and both threshold labels at desktop width", () => {
    const { root } = mount();
    expect(within(root).getByText("ALPHA")).toBeInTheDocument();
    expect(svgText(root, "10−6")).not.toBeNull();
    expect(svgText(root, "5×10−8")).not.toBeNull();
  });

  it("keeps up to 3 top gene labels and the genome-wide threshold label on a phone, dropping the candidate threshold label", () => {
    rootWidth = 375;
    const { root } = mount();
    const geneLabels = Array.from(root.querySelector("svg")!.querySelectorAll("text[paint-order='stroke']")).map((el) => el.textContent);
    expect(geneLabels.length).toBeGreaterThan(0);
    expect(geneLabels.length).toBeLessThanOrEqual(3);
    expect(geneLabels).toContain("ALPHA");
    expect(svgText(root, "10−6")).toBeNull();
    expect(svgText(root, "5×10−8")).not.toBeNull();
  });
});

describe("keyboard", () => {
  it("leaves modified navigation and activation keys to the browser", () => {
    const { root, onStep, onActivate } = mount();
    for (const modifier of ["altKey", "ctrlKey", "metaKey"]) {
      for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "]) {
        expect(fireEvent.keyDown(root, { key, [modifier]: true })).toBe(true);
      }
    }
    expect(onStep).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("steps with the arrow keys, Home and End, and activates with Enter and Space", async () => {
    const { root, onStep, onActivate } = mount();
    const user = userEvent.setup();
    root.focus();
    await user.keyboard("{ArrowRight}{ArrowLeft}{Home}{End}");
    expect(onStep.mock.calls.map(([action]) => action)).toEqual(["next", "previous", "first", "last"]);
    expect(onActivate).not.toHaveBeenCalled();
    await user.keyboard("{Enter} ");
    expect(onActivate).toHaveBeenCalledTimes(2);
    expect(onActivate).toHaveBeenLastCalledWith(root);
    expect(onStep).toHaveBeenCalledTimes(4);
  });

  it("takes the keys it uses away from the page, and leaves every other key alone", () => {
    const { root, onStep, onActivate } = mount();
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End", "Enter", " "]) {
      expect(fireEvent.keyDown(root, { key })).toBe(false);
    }
    expect(fireEvent.keyDown(root, { key: "a" })).toBe(true);
    expect(fireEvent.keyDown(root, { key: "ArrowDown" })).toBe(true);
    expect(onStep).toHaveBeenCalledTimes(4);
    expect(onActivate).toHaveBeenCalledTimes(2);
  });
});

describe("a hover is only valid for the view it was taken in (F15)", () => {
  const changes = [
    { name: "the zoom changes", width: 700, zoom: "4", change: (view: ReturnType<typeof mount>) => view.update({ zoom: "4" }) },
    {
      name: "the plot is resized",
      width: 900,
      zoom: null,
      change: () => {
        rootWidth = 900;
        act(() => resize.callbacks.forEach((notify) => notify()));
      },
    },
    { name: "a new model arrives", width: 700, zoom: null, change: (view: ReturnType<typeof mount>) => view.update({ model: structuredClone(model) }) },
  ];

  it.each(changes)("drops the tooltip and the ring when $name, and shows them again for the same lead when the pointer moves", ({ width, zoom, change }) => {
    const view = mount();
    const zeta = leadOf("ZETA");
    pointerMove(view.root, position(zeta, 700));
    expect(tooltipLabel(view.container)).toBe(labelOf(zeta));
    expect(marks(view.root, "hover")).toHaveLength(1);

    change(view);
    expect(tooltip(view.container)).toBeNull();
    expect(marks(view.root, "hover")).toHaveLength(0);

    // The same lead again, at where it is now: the stale entry must not swallow this.
    pointerMove(view.root, position(zeta, width, zoom));
    expect(tooltipLabel(view.container)).toBe(labelOf(zeta));
    expect(marks(view.root, "hover")).toHaveLength(1);
  });

  it("keeps the hover through a re-render that changes nothing about the view", () => {
    const view = mount();
    const zeta = leadOf("ZETA");
    pointerMove(view.root, position(zeta, 700));
    view.update({ selectedId: leadOf("ALPHA").variantId, lookup: () => undefined });
    expect(tooltipLabel(view.container)).toBe(labelOf(zeta));
    expect(marks(view.root, "hover")).toHaveLength(1);
    expect(marks(view.root, "selected")).toHaveLength(1);
  });
});

describe("a selected locus the plot does not draw (F16)", () => {
  const NOT_DRAWN = "Selected locus is not drawn here";
  const absent = "7:55000000:C:T";

  it("says so, with a reachable hover explanation tooltip", () => {
    mount({ selectedId: absent });
    const pill = screen.getByText(NOT_DRAWN);
    expect(pill).toHaveAttribute("title", "It is hidden by the plot's filters.");
    expect(pill).not.toHaveClass("pointer-events-none");
  });

  it("is not part of the export drawing, so it is not in the PNG", () => {
    const { root } = mount({ selectedId: absent });
    const pill = screen.getByText(NOT_DRAWN);
    expect(pill.closest("svg")).toBeNull();
    expect(root.querySelector("svg")!.contains(pill)).toBe(false);
  });

  it("is absent when nothing is selected, and when the selected lead is drawn", () => {
    const none = mount({ selectedId: null });
    expect(screen.queryByText(NOT_DRAWN)).toBeNull();
    none.update({ selectedId: leadOf("ZETA").variantId });
    expect(screen.queryByText(NOT_DRAWN)).toBeNull();
  });

  it("appears when zooming moves the selected lead off screen, and goes when it is back", () => {
    const { update } = mount({ selectedId: leadOf("ALPHA").variantId });
    expect(screen.queryByText(NOT_DRAWN)).toBeNull();
    update({ zoom: "4" });
    expect(screen.getByText(NOT_DRAWN)).toHaveAttribute("title", "It is hidden by the plot's filters or is outside the zoomed chromosome.");
    update({ zoom: "1" });
    expect(screen.queryByText(NOT_DRAWN)).toBeNull();
  });
});

describe("touch", () => {
  it("leaves pinch-zoom to the browser while the plot keeps vertical scrolling (WCAG 1.4.4)", () => {
    const { root } = mount();
    expect(root.style.touchAction).toBe("pan-y pinch-zoom");
  });
});

describe("the density layer (F19)", () => {
  const built = vi.mocked(buildDensityLayerFromPacked);

  it("is built once for an artifact via the fused packed decoder, not once per server response that carries it", () => {
    const { update } = mount();
    expect(built).toHaveBeenCalledTimes(1);
    // Not vacuous: the passthrough still returns the real layer.
    expect(built.mock.results[0].value).toMatchObject({ count: model.densityCellCount });
    // Same artifact, new object identities all the way down, as every RSC response is.
    update({ model: structuredClone(model) });
    update({ model: structuredClone(model) });
    expect(built).toHaveBeenCalledTimes(1);
  });

  it("is rebuilt when the packed cells differ", () => {
    const other = modelWith(4);
    // The premise: this model's cells really are a different string, not just different objects.
    expect(other.densityPacked).not.toBe(model.densityPacked);
    const { update } = mount();
    update({ model: other });
    expect(built).toHaveBeenCalledTimes(2);
  });

  /* The same packed cells, so only what the build reads besides them can tell the two apart. */
  const differs: ReadonlyArray<readonly [string, () => ManhattanModel]> = [
    ["the scale", () => ({ ...structuredClone(model), scale: { ...model.scale, maxQ: model.scale.maxQ + 1 } })],
    ["a band's geometry", () => ({ ...structuredClone(model), bands: model.bands.map((band, index) => (index === 0 ? { ...band, x1: band.x1 + 5 } : band)) })],
    ["the position bin", () => ({ ...structuredClone(model), parameters: { ...model.parameters, positionBinBp: model.parameters.positionBinBp * 2 } })],
  ];

  it.each(differs)("is rebuilt when %s differs", (_name, next) => {
    const { update } = mount();
    update({ model: next() });
    expect(built).toHaveBeenCalledTimes(2);
  });
});

describe("the colour scheme", () => {
  /* The old PheWeb Manhattan plot alternated two tones by chromosome and drew everything in them. So does this one: a
     dot's colour says which chromosome it is on, genome-wide significant or not. The one red on the plot is the selected
     locus, and it is in the second svg, so it is not in the drawing the PNG captures. */
  const fillAt = (root: HTMLElement, point: ManhattanPointModel) => {
    const at = position(point, 700);
    const circle = [...leadCircles(root)].find((candidate) => Math.abs(Number(candidate.getAttribute("cx")) - at.x) < 0.6 && Math.abs(Number(candidate.getAttribute("cy")) - at.y) < 0.6);
    expect(circle, `a drawn lead for ${point.geneName}`).toBeDefined();
    return circle!.getAttribute("fill");
  };

  it("uses the rebalanced PheWeb indigo/navy pair for odd and even chromosomes", () => {
    expect(CHROMOSOME_TONES).toEqual(["#54569e", "#1b2054"]);
  });

  it("draws every lead in its chromosome's tone, genome-wide significant or not, so it matches the shading under it", () => {
    const { root } = mount();
    expect(fillAt(root, leadOf("ALPHA"))).toBe("#54569e"); // chromosome 1, p 2e-9: genome-wide
    expect(fillAt(root, leadOf("BETA"))).toBe("#1b2054"); // chromosome 2, p 4e-8
    expect(fillAt(root, leadOf("GAMMA"))).toBe("#54569e"); // chromosome 3, p 3e-7
    for (const gene of ["DELTA", "EPSILON", "ZETA"]) expect(fillAt(root, leadOf(gene))).toBe("#1b2054"); // chromosome 4
  });

  it("uses no colour in the drawing circles but the two tones, and no selection accent: the PNG shows neither", () => {
    const { root } = mount({ selectedId: leadOf("ALPHA").variantId });
    const drawing = root.querySelector("svg")!;
    const fills = new Set([...drawing.querySelectorAll("circle")].map((shape) => shape.getAttribute("fill")));
    for (const gone of ["#8792a8", "#2d5da1", "#9467bd", "#e07b39", "#2ca02c", "#dc2626"]) expect(fills.has(gone)).toBe(false);
    for (const fill of fills) expect(CHROMOSOME_TONES).toContain(fill);
    expect(drawing.outerHTML.toLowerCase()).not.toContain(SELECTED_ACCENT);
  });

  it("paints the shaded tiles in the same two tones, alternating by chromosome", () => {
    const calls = vi.mocked(paintDensityLayer);
    calls.mockClear();
    // jsdom's canvas has no backend; a recording context lets the paint step run so its arguments can be read.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      new Proxy({}, { get: () => () => undefined, set: () => true }) as unknown as CanvasRenderingContext2D,
    );
    mount();
    expect(calls).toHaveBeenCalled();
    expect(calls.mock.lastCall![1].colors).toEqual(["#54569e", "#1b2054", "#54569e", "#1b2054"]);
  });
});

describe("dots without stems", () => {
  it.each([700, 375])("keeps every lead dot and draws no vertical pillars at %ipx", (width) => {
    rootWidth = width;
    const { root } = mount();
    expect(leadCircles(root)).toHaveLength(6);
    expect(root.querySelector("[data-layer='pillars'], [data-pillar]")).toBeNull();
  });

  it("keeps the lead dot when zoomed onto a chromosome without a genome-wide lead", () => {
    const { root } = mount({ zoom: "3" });
    expect(leadCircles(root)).toHaveLength(1);
    expect(root.querySelector("[data-layer='pillars'], [data-pillar]")).toBeNull();
  });
});

describe("the selected locus", () => {
  const alpha = leadOf("ALPHA");

  it("is a brand purple dot, ring and ping in the clipped second svg, with no stem", () => {
    expect(SELECTED_ACCENT).toBe("#584199");
    const { root } = mount({ selectedId: alpha.variantId });
    const overlay = root.querySelectorAll("svg")[1];
    expect(overlay.querySelector("g[clip-path]")).not.toBeNull();
    const [group] = marks(root, "selected");
    const at = position(alpha, 700);
    const dot = [...group.querySelectorAll("circle")].find((circle) => circle.getAttribute("fill") === SELECTED_ACCENT)!;
    expect([Number(dot.getAttribute("cx")), Number(dot.getAttribute("cy"))]).toEqual([at.x, at.y].map((value) => expect.closeTo(value, 5)));
    expect(group.querySelectorAll("rect, line")).toHaveLength(0);
    expect(group.querySelectorAll("circle[stroke='" + SELECTED_ACCENT + "']").length).toBeGreaterThanOrEqual(2); // the ring and the ping
    expect(group.querySelector(".mp-ping")).not.toBeNull();
  });

  it("keeps side labels at least 16px clear of the selected dot's 12px ring", () => {
    const { root } = mount({ selectedId: alpha.variantId });
    const [group] = marks(root, "selected");
    const dot = [...group.querySelectorAll("circle")].find((circle) => circle.getAttribute("fill") === SELECTED_ACCENT)!;
    const dotX = Number(dot.getAttribute("cx"));
    const label = within(root).getByText("ALPHA");
    const labelX = Number(label.getAttribute("x"));
    expect(Math.abs(labelX - dotX)).toBeGreaterThanOrEqual(16 - 0.01);
  });

  it("is brand purple whether or not it is genome-wide significant: a selection has one colour", () => {
    const { root } = mount({ selectedId: leadOf("GAMMA").variantId }); // p 3e-7, a candidate
    const [group] = marks(root, "selected");
    expect([...group.querySelectorAll("circle")].some((circle) => circle.getAttribute("fill") === SELECTED_ACCENT)).toBe(true);
    expect(root.querySelector("[data-pillar]")).toBeNull();
  });

  it("is not drawn when nothing is selected", () => {
    const { root } = mount({ selectedId: null });
    expect(marks(root, "selected")).toHaveLength(0);
    expect(root.querySelector("svg:nth-of-type(2)")!.outerHTML).not.toContain(SELECTED_ACCENT);
  });

  it("keeps terminal chr 22 and leading chr 1 dots and their 12px selection ring completely inside the plot clip", () => {
    const autosomes = [
      { name: "1", length: 248_956_422 }, { name: "2", length: 242_193_529 }, { name: "3", length: 198_295_559 },
      { name: "4", length: 190_214_555 }, { name: "5", length: 181_538_259 }, { name: "6", length: 170_805_979 },
      { name: "7", length: 159_345_973 }, { name: "8", length: 145_138_636 }, { name: "9", length: 138_394_717 },
      { name: "10", length: 133_797_422 }, { name: "11", length: 135_086_622 }, { name: "12", length: 133_275_309 },
      { name: "13", length: 114_364_328 }, { name: "14", length: 107_043_718 }, { name: "15", length: 101_991_189 },
      { name: "16", length: 90_338_345 }, { name: "17", length: 83_257_441 }, { name: "18", length: 80_373_285 },
      { name: "19", length: 58_617_616 }, { name: "20", length: 64_444_167 }, { name: "21", length: 46_709_983 },
      { name: "22", length: 50_818_468 },
    ];
    const pnpla3 = lead("22", 43_928_847, 1e-145, "PNPLA3");
    const chr22End = lead("22", 50_818_468, 1e-40, "CHR22TIP");
    const chr1Start = lead("1", 1, 1e-50, "CHR1START");
    const edgeModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: autosomes,
        peaks: [chr1Start, pnpla3, chr22End],
        densityBins: autosomes.map(({ name }) => ({
          chrom: name,
          start: 0,
          end: 3_000_000,
          qMin: 0,
          qMax: 0.05,
          count: 10,
        })),
      }),
      { focus: null },
    );

    const readClip = (svg: SVGSVGElement) => {
      const rect = svg.querySelector("clipPath rect")!;
      const left = Number(rect.getAttribute("x"));
      const top = Number(rect.getAttribute("y"));
      const right = left + Number(rect.getAttribute("width"));
      const bottom = top + Number(rect.getAttribute("height"));
      return { left, right, top, bottom };
    };

    for (const width of [850, 375]) {
      rootWidth = width;
      for (const variantId of [pnpla3.variantId!, chr22End.variantId!, chr1Start.variantId!]) {
        const { root, unmount } = mount({ model: edgeModel, selectedId: variantId });
        const [drawing, overlay] = Array.from(root.querySelectorAll("svg"));
        const drawingClip = readClip(drawing);
        const overlayClip = readClip(overlay);

        // Static lead dot (r = 2.8, strokeWidth = 0.75 -> outer radius 3.175) stays strictly inside the static clip.
        const leadDot = drawing.querySelector(`circle[data-lead='${variantId}']`)!;
        const leadCx = Number(leadDot.getAttribute("cx"));
        const leadCy = Number(leadDot.getAttribute("cy"));
        const leadOuter = Number(leadDot.getAttribute("r")) + Number(leadDot.getAttribute("stroke-width") ?? 0) / 2;
        expect(leadCx - leadOuter).toBeGreaterThan(drawingClip.left);
        expect(leadCx + leadOuter).toBeLessThan(drawingClip.right);
        expect(leadCy - leadOuter).toBeGreaterThan(drawingClip.top);
        expect(leadCy + leadOuter).toBeLessThan(drawingClip.bottom);

        // Selected dot + 12px outer ring stay strictly inside the overlay clip.
        const [selectedGroup] = marks(root, "selected");
        const outerRing = Array.from(selectedGroup.querySelectorAll("circle")).find(
          (circle) => circle.getAttribute("r") === "11",
        )!;
        const ringCx = Number(outerRing.getAttribute("cx"));
        const ringCy = Number(outerRing.getAttribute("cy"));
        const ringOuter = Number(outerRing.getAttribute("r")) + Number(outerRing.getAttribute("stroke-width") ?? 0) / 2;
        expect(ringCx - ringOuter).toBeGreaterThan(overlayClip.left);
        expect(ringCx + ringOuter).toBeLessThan(overlayClip.right);
        expect(ringCy - ringOuter).toBeGreaterThan(overlayClip.top);
        expect(ringCy + ringOuter).toBeLessThan(overlayClip.bottom);
        unmount();
      }
    }
  });

  it("arrives again for a new selection, and not for a render that changes nothing about it", () => {
    const { root, update } = mount({ selectedId: alpha.variantId });
    const first = marks(root, "selected")[0];
    update({ lookup: () => undefined, ariaLabel: "Manhattan plot" });
    expect(marks(root, "selected")[0]).toBe(first);
    update({ selectedId: leadOf("BETA").variantId });
    expect(marks(root, "selected")[0]).not.toBe(first);
  });
});

describe("hovering a dot", () => {
  const alpha = leadOf("ALPHA");
  const bottom = plotDims(700).bottom;
  const halfway = () => {
    const at = position(alpha, 700);
    return { at, y: (at.y + bottom) / 2 };
  };

  it("enlarges and rings the dot in its chromosome tone, switches to cursor-pointer on hit, and dismisses on Escape (WCAG 1.4.13)", () => {
    const { root, container } = mount();
    expect(root).toHaveClass("cursor-default");
    const at = position(alpha, 700);
    pointerMove(root, at);
    expect(root).toHaveClass("cursor-pointer");
    const [group] = marks(root, "hover");
    const dot = group.querySelector("circle")!;
    expect(dot.getAttribute("fill")).toBe("#54569e");
    expect([Number(dot.getAttribute("cx")), Number(dot.getAttribute("cy"))]).toEqual([at.x, at.y].map((value) => expect.closeTo(value, 5)));
    expect(group.querySelectorAll("circle").length).toBeGreaterThanOrEqual(2);
    expect(group.querySelectorAll("rect, line")).toHaveLength(0);
    expect(group.outerHTML.toLowerCase()).not.toContain(SELECTED_ACCENT);
    // Pressing Escape dismisses the hover tooltip without moving the pointer.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(tooltip(container)).toBeNull();
    expect(marks(root, "hover")).toHaveLength(0);
    expect(root).toHaveClass("cursor-default");
  });

  it("has no invisible target along the removed stem below a dot", () => {
    const { root, container, onSelect } = mount();
    const { at, y } = halfway();
    // This used to hit the pillar, even though it is far from every dot.
    expect(Math.min(...model.points.map((point) => Math.hypot(position(point, 700).x - at.x, position(point, 700).y - y)))).toBeGreaterThan(30);
    pointerMove(root, { x: at.x, y });
    expect(tooltip(container)).toBeNull();
    expect(marks(root, "hover")).toHaveLength(0);
    fireEvent.click(root, { clientX: at.x, clientY: y });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not answer beyond a mouse's dot radius", () => {
    const { root, container } = mount();
    const at = position(alpha, 700);
    pointerMove(root, { x: at.x + 20, y: at.y });
    expect(tooltip(container)).toBeNull();
    expect(marks(root, "hover")).toHaveLength(0);
  });

  it("does not answer below the plot", () => {
    const { root, container } = mount();
    const { at } = halfway();
    pointerMove(root, { x: at.x, y: bottom + 8 });
    expect(tooltip(container)).toBeNull();
  });

  it("keeps the same ring while the pointer stays near the same dot", () => {
    const { root } = mount();
    const at = position(alpha, 700);
    pointerMove(root, at);
    const first = marks(root, "hover")[0].querySelector("circle");
    pointerMove(root, { x: at.x + 1, y: at.y + 1 });
    expect(marks(root, "hover")[0].querySelector("circle")).toBe(first);
  });

  it("reaches further for a finger and resets back to mouse radius after a mouse move", () => {
    const { root, onSelect } = mount();
    const at = position(alpha, 700);
    fireEvent.click(root, { clientX: at.x + 20, clientY: at.y });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.pointerDown(root, { pointerType: "touch" });
    fireEvent.click(root, { clientX: at.x + 20, clientY: at.y });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBe(alpha);
    // Moving a mouse resets touch mode so hybrid-device mouse clicks return to the 14px radius.
    pointerMove(root, { x: at.x + 20, y: at.y }, "mouse");
    fireEvent.click(root, { clientX: at.x + 20, clientY: at.y });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("caches root bounding rect across pointer moves and attaches the Escape listener once across dot transitions", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const { root } = mount();
    const rectSpy = vi.mocked(Element.prototype.getBoundingClientRect);
    rectSpy.mockClear();
    addSpy.mockClear();
    removeSpy.mockClear();

    fireEvent.pointerEnter(root);
    expect(rectSpy).toHaveBeenCalledTimes(1);

    for (const gene of ["ALPHA", "BETA", "GAMMA", "DELTA", "EPSILON", "ZETA"]) {
      pointerMove(root, position(leadOf(gene), 700));
    }
    // Cached rect avoids forced sync layout on every pointermove.
    expect(rectSpy).toHaveBeenCalledTimes(1);
    // Escape listener attaches once when entering hover state, not per hovered dot.
    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === "keydown");
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === "keydown");
    expect(keydownAdds).toHaveLength(1);
    expect(keydownRemoves).toHaveLength(0);

    fireEvent.pointerOut(root, { relatedTarget: document.body });
    expect(removeSpy.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
  });

  it("reads each stacked dot and places the ring on that variant", () => {
    const lower = { chrom: "1", pos: 12_000_100, pval: 1e-5, q: 5, geneName: "ALPHA-2", isPeak: false, variantId: "1:12000100:A:G" };
    const stacked = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: CHROMOSOMES,
        peaks: [PEAKS[0]],
        unbinned: [lower],
        densityBins: [{ chrom: "1", start: 0, end: 3_000_000, qMin: 0, qMax: 0.05, count: 10 }],
      }),
      { focus: null },
    );
    const top = stacked.points.find((point) => point.geneName === "ALPHA")!;
    const under = stacked.points.find((point) => point.geneName === "ALPHA-2")!;
    const projection = projectViewport(viewportFor(stacked.frame, null), plotFrame(plotDims(700)));
    const topAt = { x: projection.x(top.x), y: projection.y(top.y) };
    const underAt = { x: projection.x(under.x), y: projection.y(under.y) };
    expect(Math.abs(topAt.x - underAt.x)).toBeLessThan(1);
    expect(Math.abs(topAt.y - underAt.y)).toBeGreaterThan(28);

    const { root, container } = mount({ model: stacked });
    pointerMove(root, topAt);
    expect(tooltipLabel(container)).toBe(labelOf(top));
    pointerMove(root, underAt);
    expect(tooltipLabel(container)).toBe(labelOf(under));
    const dot = marks(root, "hover")[0].querySelector("circle")!;
    expect(Number(dot.getAttribute("cy"))).toBeCloseTo(underAt.y, 5);
    expect(marks(root, "hover")[0].querySelector("rect, line")).toBeNull();
  });
});

describe("motion", () => {
  it("keeps the drawing the PNG captures at full size and opacity from the first frame, with clear lead vs non-lead hierarchy", () => {
    const lower = { chrom: "1", pos: 12_000_100, pval: 1e-5, q: 5, geneName: "ALPHA-2", isPeak: false, variantId: "1:12000100:A:G" };
    const hierarchyModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: CHROMOSOMES,
        peaks: PEAKS,
        unbinned: [lower],
        densityBins: [],
      }),
      { focus: null },
    );
    const { root } = mount({ model: hierarchyModel, selectedId: leadOf("ALPHA").variantId });
    pointerMove(root, position(leadOf("ZETA"), 700));
    const drawing = root.querySelector("svg")!;
    expect(drawing.querySelectorAll("[class*='mp-'], [style]")).toHaveLength(0);
    const dots = Array.from(drawing.querySelectorAll("circle"));
    expect(dots).toHaveLength(hierarchyModel.points.length);
    const gwDot = drawing.querySelector(`circle[data-lead='${leadOf("ALPHA").variantId}']`)!;
    const candDot = drawing.querySelector(`circle[data-lead='${leadOf("GAMMA").variantId}']`)!;
    const otherDot = dots.find((dot) => !dot.hasAttribute("data-lead"))!;
    expect(gwDot).toHaveAttribute("r", "2.8");
    expect(gwDot).toHaveAttribute("fill-opacity", "1");
    expect(gwDot).toHaveAttribute("stroke", "#fff");
    expect(gwDot).toHaveAttribute("stroke-width", "0.75");
    expect(candDot).toHaveAttribute("r", "2.3");
    expect(candDot).toHaveAttribute("fill-opacity", "1");
    expect(otherDot).toHaveAttribute("r", "1.8");
    expect(otherDot).toHaveAttribute("fill-opacity", "0.78");
  });

  it("puts what fades, and what comes and goes, in the second svg", () => {
    const { root } = mount({ selectedId: leadOf("ALPHA").variantId });
    pointerMove(root, position(leadOf("ZETA"), 700));
    const overlay = root.querySelectorAll("svg")[1];
    for (const name of ["mp-arrive", "mp-ping"]) expect(overlay.querySelector(`.${name}`), name).not.toBeNull();
    expect(overlay.querySelector(".mp-rise")).toBeNull();
  });

  it("brings the hover card in with the card animation", () => {
    const { root, container } = mount();
    pointerMove(root, position(leadOf("ZETA"), 700));
    expect(tooltip(container)!.classList.contains("mp-card")).toBe(true);
  });
});

describe("globals.css motion rules", () => {
  const css = readFileSync(`${process.cwd()}/src/app/globals.css`, "utf8");
  /** The text between the braces of `@keyframes <name> { ... }`. */
  const keyframes = (name: string) => {
    const open = css.indexOf("{", css.indexOf(`@keyframes ${name} `));
    let depth = 0;
    for (let at = open; at < css.length; at += 1) {
      if (css[at] === "{") depth += 1;
      if (css[at] === "}" && --depth === 0) return css.slice(open + 1, at);
    }
    throw new Error(`no @keyframes ${name}`);
  };

  it("defines every keyframe the plot uses and removes dead mp-rise / mp-drop rules", () => {
    for (const name of ["mp-arrive", "mp-ping", "mp-card"]) expect(keyframes(name).length, name).toBeGreaterThan(0);
    expect(css).not.toContain("@keyframes mp-rise");
    expect(css).not.toContain("@keyframes mp-drop");
    expect(css).not.toMatch(/\.mp-(?:rise|drop)\b/);
  });

  it("uses explicit transition properties on .transition-hand instead of transition: all", () => {
    expect(css).not.toMatch(/\.transition-hand(?:-fast)?\s*\{[^}]*transition:\s*all\b/);
    expect(css).toMatch(/\.transition-hand\s*\{[^}]*transition-property:\s*color,\s*background-color,\s*border-color,\s*transform,\s*box-shadow/);
  });

  it("switches every plot animation off under prefers-reduced-motion", () => {
    const block = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    for (const name of ["mp-arrive", "mp-card"]) expect(block, name).toContain(`.${name}`);
    expect(block).toMatch(/animation:\s*none/);
    expect(block).toMatch(/\.mp-ping\s*\{\s*display:\s*none/);
  });

  it("hides the ping until its turn and caps mp-ping scale inside headroom, and extends forced-colors to [data-plot-root]", () => {
    expect(css).toMatch(/\.mp-ping\s*\{\s*opacity:\s*0;[^}]*forwards/);
    const pingMatch = keyframes("mp-ping").match(/scale\(([\d.]+)\)/g);
    const maxScale = Math.max(...(pingMatch ?? []).map((entry) => Number(entry.slice(6, -1))));
    expect(maxScale).toBeLessThanOrEqual(2.2);
    expect(css).toMatch(/@media\s*\(forced-colors:\s*active\)[\s\S]*\[data-plot-root\]/);
  });
});

describe("public summary bins on canvas", () => {
  it("paints summary bins onto the canvas with positions clamped to [0, band.length] and adds no SVG bin nodes", () => {
    const moveToCalls: Array<[number, number]> = [];
    const lineToCalls: Array<[number, number]> = [];
    const arcCalls: Array<[number, number, number]> = [];
    const strokeAlphas: number[] = [];
    let currentAlpha = 1;
    const stroke = vi.fn(() => strokeAlphas.push(currentAlpha));
    const fill = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      new Proxy(
        {
          moveTo: (x: number, y: number) => moveToCalls.push([x, y]),
          lineTo: (x: number, y: number) => lineToCalls.push([x, y]),
          arc: (x: number, y: number, r: number) => arcCalls.push([x, y, r]),
          stroke,
          fill,
        },
        {
          get(target, prop) {
            if (prop in target) return target[prop as keyof typeof target];
            return () => undefined;
          },
          set(_target, prop, value) {
            if (prop === "globalAlpha") currentAlpha = Number(value);
            return true;
          },
        },
      ) as unknown as CanvasRenderingContext2D,
    );

    const summaryModel = buildManhattanModel(
      {
        ...manhattanFixtureSource({
          chromosomes: CHROMOSOMES,
          peaks: [PEAKS[0]],
          densityBins: [],
        }),
        summaryBins: [
          { chrom: "1", pos: -500, extents: [[1, 3]], values: [4] },
          { chrom: "1", pos: 999_999_999, extents: [[2, 5]], values: [6] },
          { chrom: "2", pos: 120_000_000, extents: [[0.5, 2.5]], values: [3.2] },
        ],
      },
      { focus: null },
    );

    const { root } = mount({ model: summaryModel });
    const drawing = root.querySelector("svg")!;
    // Only the plotted points exist as SVG circles — summary bins live on the canvas.
    expect(drawing.querySelectorAll("circle")).toHaveLength(summaryModel.points.length);
    expect(stroke).toHaveBeenCalledTimes(2);
    expect(fill).toHaveBeenCalledTimes(2);
    expect(strokeAlphas).toEqual([SUMMARY_BIN_ALPHA[0], SUMMARY_BIN_ALPHA[1]]);
    expect(lineToCalls).toHaveLength(3);
    expect(arcCalls).toHaveLength(3);

    const dims = plotDims(700);
    const projection = projectViewport(viewportFor(summaryModel.frame, null), plotFrame(dims));
    const chr1 = summaryModel.bands[0];
    const chr1Left = projection.x(chr1.x0);
    const chr1Right = projection.x(chr1.x1);
    // Vertical 1px strokes snap to half-pixels at dpr = 1; dots keep exact coordinates.
    const snap = (x: number) => Math.min(dims.right - 0.5, Math.max(dims.left + 0.5, Math.floor(x) + 0.5));
    expect(lineToCalls[0][0]).toBeCloseTo(snap(chr1Left), 5);
    expect(lineToCalls[1][0]).toBeCloseTo(snap(chr1Right), 5);
    expect(arcCalls[0][0]).toBeCloseTo(chr1Left, 5);
    expect(arcCalls[1][0]).toBeCloseTo(chr1Right, 5);
    expect(moveToCalls.length).toBeGreaterThanOrEqual(6);
  });

  it("splits axis-break extents around the gap, anchors lo === breakQ above the gap, and renders degenerate lo === hi extents as 1 px strokes", () => {
    const segments: Array<[number, number, number, number]> = [];
    let currentX = 0;
    let currentY = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      new Proxy(
        {
          moveTo: (x: number, y: number) => {
            currentX = x;
            currentY = y;
          },
          lineTo: (x: number, y: number) => {
            segments.push([currentX, currentY, x, y]);
          },
        },
        {
          get(target, prop) {
            if (prop in target) return target[prop as keyof typeof target];
            return () => undefined;
          },
          set: () => true,
        },
      ) as unknown as CanvasRenderingContext2D,
    );

    // High-q peak activates the piecewise axis break (scale.active === true, breakQ === 20).
    const brokenModel = buildManhattanModel(
      {
        ...manhattanFixtureSource({
          chromosomes: CHROMOSOMES,
          peaks: [lead("1", 12_000_000, 1e-120, "TALL")],
          densityBins: [],
        }),
        summaryBins: [
          // Crosses the break (5 < 20 < 80) -> must split into lower + upper segments with no ink inside gap.
          { chrom: "1", pos: 40_000_000, extents: [[5, 80]], values: [] },
          // Starts right at breakQ (20 === breakQ, 80 > breakQ) -> must start at upper segment edge (breakY - gap).
          { chrom: "1", pos: 80_000_000, extents: [[20, 80]], values: [] },
          // Degenerate lo === hi -> must draw a visible 1 px stroke.
          { chrom: "1", pos: 120_000_000, extents: [[4, 4]], values: [] },
        ],
      },
      { focus: null },
    );

    expect(brokenModel.scale.active).toBe(true);
    mount({ model: brokenModel });

    const projection = projectViewport(viewportFor(brokenModel.frame, null), plotFrame(plotDims(700)));
    const gapTop = projection.y(brokenModel.scale.breakY - brokenModel.scale.gap);
    const gapBottom = projection.y(brokenModel.scale.breakY + brokenModel.scale.gap);

    // 2 segments for crossing extent + 1 for boundary extent + 1 for degenerate extent = 4 segments.
    expect(segments).toHaveLength(4);
    // Crossing lower segment ends at gapBottom; crossing upper segment starts at gapTop.
    expect(segments[0][3]).toBeCloseTo(gapBottom, 4);
    expect(segments[1][1]).toBeCloseTo(gapTop, 4);
    // Boundary extent [20, 80] starts at gapTop (not gapBottom).
    expect(segments[2][1]).toBeCloseTo(gapTop, 4);
    // No segment crosses into the open gap (gapTop, gapBottom).
    for (const [, y0, , y1] of segments) {
      const top = Math.min(y0, y1);
      const bottom = Math.max(y0, y1);
      expect(top < gapBottom - 1e-4 && bottom > gapTop + 1e-4).toBe(false);
    }
    // Degenerate [4, 4] extent has at least 1 px length so butt lineCap does not drop it.
    expect(Math.abs(segments[3][3] - segments[3][1])).toBeCloseTo(1, 4);
  });

  it("preserves the final ceiling tick on a compact broken-axis plot instead of dropping it", () => {
    rootWidth = 375;
    const baseModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: CHROMOSOMES,
        peaks: [lead("1", 12_000_000, 1e-120, "TALL")],
        densityBins: [],
      }),
      { focus: null },
    );
    expect(baseModel.scale.active).toBe(true);
    const ceiling = baseModel.yTicks.at(-1)!;
    // Construct a penultimate upper-segment tick within 10px of the ceiling tick to force a collision on compact width.
    const collidingModel: ManhattanModel = {
      ...baseModel,
      yTicks: [
        ...baseModel.yTicks.slice(0, -1),
        { q: ceiling.q - 5, y: ceiling.y + 6, label: String(Math.round(ceiling.q - 5)) },
        ceiling,
      ],
    };

    const { root } = mount({ model: collidingModel });
    const tickLabels = Array.from(root.querySelector("svg")!.querySelectorAll("g > text[text-anchor='end']")).map((el) => el.textContent);
    expect(tickLabels).toContain(ceiling.label);
    expect(tickLabels).not.toContain(String(Math.round(ceiling.q - 5)));
  });

  it("keeps narrow chromosome labels (21 and 22) visible on desktop widths and draws threshold badges on the right after points", () => {
    rootWidth = 850;
    const humanChromosomes = [
      { name: "1", length: 248_956_422 }, { name: "2", length: 242_193_529 }, { name: "3", length: 198_295_559 },
      { name: "4", length: 190_214_555 }, { name: "5", length: 181_538_259 }, { name: "6", length: 170_805_979 },
      { name: "7", length: 159_345_973 }, { name: "8", length: 145_138_636 }, { name: "9", length: 138_394_717 },
      { name: "10", length: 133_797_422 }, { name: "11", length: 135_086_622 }, { name: "12", length: 133_275_309 },
      { name: "13", length: 114_364_328 }, { name: "14", length: 107_043_718 }, { name: "15", length: 101_991_189 },
      { name: "16", length: 90_338_345 }, { name: "17", length: 83_257_441 }, { name: "18", length: 80_373_285 },
      { name: "19", length: 58_617_616 }, { name: "20", length: 64_444_167 }, { name: "21", length: 46_709_983 },
      { name: "22", length: 50_818_468 }, { name: "X", length: 156_040_895 },
    ];
    const fullModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: humanChromosomes,
        peaks: [lead("1", 12_000_000, 1e-9, "CHR1LEAD")],
        densityBins: humanChromosomes.map(({ name }) => ({
          chrom: name,
          start: 0,
          end: 3_000_000,
          qMin: 0,
          qMax: 0.05,
          count: 10,
        })),
      }),
      { focus: null },
    );

    const { root } = mount({ model: fullModel });
    const svg = root.querySelector("svg")!;
    const texts = Array.from(svg.querySelectorAll("text"));
    const chromLabels = texts.filter((el) => el.getAttribute("text-anchor") === "middle").map((el) => el.textContent);
    expect(chromLabels).toContain("21");
    expect(chromLabels).toContain("22");
    expect(chromLabels).toContain("X");

    const sigLabel = svgText(root, "5×10−8")!;
    const candLabel = svgText(root, "10−6")!;
    expect(sigLabel).not.toBeNull();
    expect(candLabel).not.toBeNull();
    expect(sigLabel).toHaveAttribute("text-anchor", "end");
    expect(candLabel).toHaveAttribute("text-anchor", "end");
    expect(sigLabel.querySelector("tspan")?.textContent).toBe("−8");
    expect(candLabel.querySelector("tspan")?.textContent).toBe("−6");
    expect(Number(sigLabel.getAttribute("x"))).toBeGreaterThan(700);
    // Threshold badges appear after the clipped point group in SVG paint order.
    const clippedDots = svg.querySelector("g[clip-path]")!;
    expect(Boolean(clippedDots.compareDocumentPosition(sigLabel) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(clippedDots.compareDocumentPosition(candLabel) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it("clamps and preserves chromosome 22 on autosome-only (1-22) desktop viewports from 640px to 850px", () => {
    const autosomes = [
      { name: "1", length: 248_956_422 }, { name: "2", length: 242_193_529 }, { name: "3", length: 198_295_559 },
      { name: "4", length: 190_214_555 }, { name: "5", length: 181_538_259 }, { name: "6", length: 170_805_979 },
      { name: "7", length: 159_345_973 }, { name: "8", length: 145_138_636 }, { name: "9", length: 138_394_717 },
      { name: "10", length: 133_797_422 }, { name: "11", length: 135_086_622 }, { name: "12", length: 133_275_309 },
      { name: "13", length: 114_364_328 }, { name: "14", length: 107_043_718 }, { name: "15", length: 101_991_189 },
      { name: "16", length: 90_338_345 }, { name: "17", length: 83_257_441 }, { name: "18", length: 80_373_285 },
      { name: "19", length: 58_617_616 }, { name: "20", length: 64_444_167 }, { name: "21", length: 46_709_983 },
      { name: "22", length: 50_818_468 },
    ];
    const autoModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: autosomes,
        peaks: [lead("1", 12_000_000, 1e-9, "CHR1LEAD")],
        densityBins: autosomes.map(({ name }) => ({
          chrom: name,
          start: 0,
          end: 3_000_000,
          qMin: 0,
          qMax: 0.05,
          count: 10,
        })),
      }),
      { focus: null },
    );

    for (const width of [640, 700, 768, 850]) {
      rootWidth = width;
      const { root, unmount } = mount({ model: autoModel });
      const dims = plotDims(width);
      const svg = root.querySelector("svg")!;
      const label22 = Array.from(svg.querySelectorAll("text[text-anchor='middle']")).find((el) => el.textContent === "22");
      expect(label22, `chr 22 label at width ${width}`).toBeDefined();
      const x = Number(label22!.getAttribute("x"));
      expect(x).toBeGreaterThanOrEqual(dims.left);
      expect(x).toBeLessThanOrEqual(dims.right);
      unmount();
    }
  });

  it("labels the p-value underflow floor ceiling and renders a full-width scale-break band with Compressed > 20 guide", () => {
    const floorModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: CHROMOSOMES,
        peaks: [
          { ...lead("1", 50_000_000, 1e-12, "HLA-B"), pval: 0, q: 323 },
          lead("3", 120_000_000, 4.9e-8, "IQCJ-SCHIP1"),
        ],
        densityBins: [],
      }),
      { focus: null },
    );

    for (const width of [850, 375]) {
      rootWidth = width;
      const { root, unmount } = mount({ model: floorModel });
      const dims = plotDims(width);
      const svg = root.querySelector("svg")!;
      const tickNodes = Array.from(svg.querySelectorAll("g > text[text-anchor='end']"));
      const tickLabels = tickNodes.map((el) => el.textContent);
      expect(tickLabels).toContain(P_VALUE_FLOOR_TICK_LABEL);
      expect(tickLabels).not.toContain("323");

      // Full-width axis-break band with paired dashed rules and right-edge annotation.
      const breakLayers = svg.querySelectorAll("[data-layer='axis-break']");
      expect(breakLayers.length).toBeGreaterThanOrEqual(2);
      const breakLines = svg.querySelectorAll("[data-layer='axis-break'] line[stroke='#d5d0df'][stroke-dasharray='3 4']");
      expect(breakLines).toHaveLength(2);
      for (const line of Array.from(breakLines)) {
        expect(Number(line.getAttribute("x1"))).toBe(dims.left);
        expect(Number(line.getAttribute("x2"))).toBe(dims.right);
      }
      expect(svgText(root, "Compressed > 20")).not.toBeNull();

      // Axis-break zigzag stays comfortably clear of the Y-axis tick labels (e.g. "20").
      const zigzag = svg.querySelector("polyline[stroke='#8b8494']")!;
      const minZigzagX = Math.min(
        ...zigzag
          .getAttribute("points")!
          .trim()
          .split(/\s+/)
          .map((pair) => Number(pair.split(",")[0])),
      );
      const tickX = Number(tickNodes[0].getAttribute("x"));
      expect(minZigzagX - tickX).toBeGreaterThanOrEqual(4);
      unmount();
    }
  });

  it("floats a gene label cleanly above the differentiated 5×10⁻⁸ and 10⁻⁶ threshold lines with crisp halo styling", () => {
    rootWidth = 900;
    const thresholdPeakModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: CHROMOSOMES,
        peaks: [
          { ...lead("1", 50_000_000, 1e-12, "HLA-B"), pval: 0, q: 323 },
          lead("3", 120_000_000, 4.9e-8, "IQCJ-SCHIP1"),
        ],
        densityBins: [],
      }),
      { focus: null },
    );

    const { root } = mount({ model: thresholdPeakModel });
    const svg = root.querySelector("svg")!;
    const gwLine = svg.querySelector(`line[data-layer='threshold'][stroke='${THRESHOLD_STYLES.genomeWide.stroke}']`)!;
    const candLine = svg.querySelector(`line[data-layer='threshold'][stroke='${THRESHOLD_STYLES.candidate.stroke}']`)!;
    expect(gwLine).toHaveAttribute("stroke-dasharray", "6 4");
    expect(gwLine).toHaveAttribute("stroke-width", "1.5");
    expect(candLine).toHaveAttribute("stroke-dasharray", "2 3");
    expect(candLine).toHaveAttribute("stroke-width", "1.15");

    const thresholdY = Number(gwLine.getAttribute("y1"));
    const geneLabel = within(root).getByText("IQCJ-SCHIP1");
    const labelY = Number(geneLabel.getAttribute("y"));
    expect(thresholdY - labelY).toBeGreaterThanOrEqual(9);
    expect(geneLabel).toHaveAttribute("stroke", "rgba(255,255,255,.95)");
    expect(geneLabel).toHaveAttribute("stroke-width", "3.5");
    expect(geneLabel).toHaveAttribute("stroke-linejoin", "round");
    expect(geneLabel).toHaveAttribute("paint-order", "stroke");
  });
});

describe("peak labels", () => {
  it("filters out intergenic leads before slicing so named peaks are not starved of labels", () => {
    const intergenic = Array.from({ length: 8 }, (_, index): Partial<ManhattanSourcePoint> => ({
      chrom: "1",
      pos: 10_000_000 + index * 20_000_000,
      pval: 1e-20 * (index + 1),
      q: 20 - index * 0.1,
      geneName: null,
      nearestGenes: [],
      isPeak: true,
      significantInPeak: 1,
      variantId: `1:${10_000_000 + index * 20_000_000}:A:G`,
    }));
    const named = lead("3", 100_000_000, 1e-9, "SURVIVOR");
    const peakModel = buildManhattanModel(
      manhattanFixtureSource({ chromosomes: CHROMOSOMES, peaks: [...intergenic, named], densityBins: [] }),
      { focus: null },
    );
    const { root } = mount({ model: peakModel });
    expect(within(root).getByText("SURVIVOR")).toBeInTheDocument();
  });

  it("deduplicates duplicate gene symbols to at most one label without React key errors", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const dupModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: CHROMOSOMES,
        peaks: [
          lead("2", 110_000_000, 1e-18, "SAMEGENE"),
          lead("2", 110_000_000, 1e-9, "SAMEGENE"),
        ].map((item, idx) => ({ ...item, variantId: `2:110000000:A:${idx === 0 ? "G" : "T"}`, alt: idx === 0 ? "G" : "T" })),
        densityBins: [],
      }),
      { focus: null },
    );
    const { root } = mount({ model: dupModel });
    expect(within(root).getAllByText("SAMEGENE")).toHaveLength(1);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("avoids dense non-lead chr 6 LD tower dots when placing gene labels", () => {
    rootWidth = 850;
    const sixChroms = [
      ...CHROMOSOMES,
      { name: "5", length: 181_538_259 },
      { name: "6", length: 170_805_979 },
    ];
    const ccnd3 = lead("6", 41_900_000, 1e-15, "CCND3");
    // Stacked non-lead LD tower variants directly to the right and left of CCND3 at the same height.
    const towerOthers: Partial<ManhattanSourcePoint>[] = [
      { chrom: "6", pos: 60_000_000, pval: 1e-15, q: 15, isPeak: false, variantId: "6:60000000:A:G" },
      { chrom: "6", pos: 75_000_000, pval: 1e-15, q: 15, isPeak: false, variantId: "6:75000000:A:G" },
      { chrom: "6", pos: 90_000_000, pval: 1e-15, q: 15, isPeak: false, variantId: "6:90000000:A:G" },
    ];
    const towerModel = buildManhattanModel(
      manhattanFixtureSource({ chromosomes: sixChroms, peaks: [ccnd3], unbinned: towerOthers, densityBins: [] }),
      { focus: null },
    );
    const { root } = mount({ model: towerModel });
    const label = within(root).getByText("CCND3");
    const labelX = Number(label.getAttribute("x"));
    const labelY = Number(label.getAttribute("y"));
    const anchor = label.getAttribute("text-anchor") as "start" | "middle" | "end";
    const width = "CCND3".length * 8;
    const x0 = anchor === "start" ? labelX : anchor === "end" ? labelX - width : labelX - width / 2;
    const x1 = x0 + width;

    const projection = projectViewport(viewportFor(towerModel.frame, null), plotFrame(plotDims(850)));
    for (const point of towerModel.points.filter((p) => !p.isPeak)) {
      const px = projection.x(point.x);
      const py = projection.y(point.y);
      const overlaps = px > x0 - 5 && px < x1 + 5 && Math.abs(py - labelY) < 8;
      expect(overlaps).toBe(false);
    }
  });

  it("renders a subtle #9ca3af leader line when a label crosses its chromosome boundary", () => {
    rootWidth = 850;
    const humanChroms = [
      { name: "1", length: 248_956_422 }, { name: "2", length: 242_193_529 }, { name: "3", length: 198_295_559 },
      { name: "4", length: 190_214_555 }, { name: "5", length: 181_538_259 }, { name: "6", length: 170_805_979 },
      { name: "7", length: 159_345_973 }, { name: "8", length: 145_138_636 }, { name: "9", length: 138_394_717 },
      { name: "10", length: 133_797_422 }, { name: "11", length: 135_086_622 }, { name: "12", length: 133_275_309 },
      { name: "13", length: 114_364_328 }, { name: "14", length: 107_043_718 }, { name: "15", length: 101_991_189 },
      { name: "16", length: 90_338_345 }, { name: "17", length: 83_257_441 }, { name: "18", length: 80_373_285 },
      { name: "19", length: 58_617_616 }, { name: "20", length: 64_444_167 }, { name: "21", length: 46_709_983 },
      { name: "22", length: 50_818_468 },
    ];
    // Chr 21 is ~11px wide at 850px, so any label on it must cross its chromosome boundary and receive a leader.
    const narrowModel = buildManhattanModel(
      manhattanFixtureSource({
        chromosomes: humanChroms,
        peaks: [lead("21", 23_000_000, 1e-18, "RUNX1")],
        densityBins: humanChroms.map(({ name }) => ({ chrom: name, start: 0, end: 3_000_000, qMin: 0, qMax: 0.05, count: 5 })),
      }),
      { focus: null },
    );
    const { root } = mount({ model: narrowModel });
    expect(within(root).getByText("RUNX1")).toBeInTheDocument();
    const leader = root.querySelector("svg line[data-label-leader='RUNX1']");
    expect(leader).not.toBeNull();
    expect(leader).toHaveAttribute("stroke", "#9ca3af");
    expect(leader).toHaveAttribute("stroke-width", "1");
  });

  it("exposes a single accessible region container with an aria-hidden visual wrapper and keeps status notices outside it", () => {
    const { root } = mount({ selectedId: "7:55000000:C:T" });
    expect(root).toHaveAttribute("role", "region");
    expect(root).toHaveAttribute("data-plot-root", "");
    expect(root).toHaveAttribute("aria-roledescription", "interactive Manhattan plot");
    expect(root).toHaveAttribute("aria-label", "Manhattan plot");
    // No duplicate nested role="img" with duplicate aria-label.
    expect(within(root).queryByRole("img")).toBeNull();
    const visual = root.querySelector<HTMLElement>("div[aria-hidden='true']")!;
    expect(visual).not.toBeNull();
    expect(visual.querySelector("canvas")).not.toBeNull();
    expect(visual.querySelectorAll("svg")).toHaveLength(2);
    const pill = screen.getByText("Selected locus is not drawn here");
    expect(visual).not.toContainElement(pill);
  });

  it("rounds rendered SVG coordinates consistently to prevent SSR/client 1-ULP hydration drift", () => {
    const { root } = mount({ selectedId: leadOf("ALPHA").variantId });
    const drawing = root.querySelectorAll("svg")[0];
    const hasAtMostTwoDecimals = (raw: string | null) => {
      if (raw === null) return true;
      const dot = raw.indexOf(".");
      return dot < 0 || raw.length - dot - 1 <= 2;
    };
    for (const circle of Array.from(drawing.querySelectorAll("circle"))) {
      expect(hasAtMostTwoDecimals(circle.getAttribute("cx"))).toBe(true);
      expect(hasAtMostTwoDecimals(circle.getAttribute("cy"))).toBe(true);
    }
    for (const line of Array.from(drawing.querySelectorAll("line"))) {
      for (const attr of ["x1", "x2", "y1", "y2"]) {
        expect(hasAtMostTwoDecimals(line.getAttribute(attr))).toBe(true);
      }
    }
    for (const text of Array.from(drawing.querySelectorAll("text"))) {
      expect(hasAtMostTwoDecimals(text.getAttribute("x"))).toBe(true);
      expect(hasAtMostTwoDecimals(text.getAttribute("y"))).toBe(true);
    }
    const overlay = root.querySelectorAll("svg")[1];
    for (const circle of Array.from(overlay.querySelectorAll("circle"))) {
      for (const attr of ["cx", "cy"]) {
        const raw = circle.getAttribute(attr) ?? "";
        const dot = raw.indexOf(".");
        expect(dot < 0 || raw.length - dot - 1 <= 6).toBe(true);
      }
    }
  });
});
