import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordedCanvasCall, RecordingCanvasContext } from "../../../test/setup-vitest";
import { buildFamilyView, type FamilyView } from "@/features/variant-page/family";
import { P_UNDERFLOW } from "@/features/variant-page/format";
import { drawBase, drawOverlay, type OverlayMark } from "@/features/variant-page/landscape-draw";
import { buildGeometry, type Geometry } from "@/features/variant-page/landscape-geometry";
import { LandscapePlot, stepTarget } from "@/features/variant-page/landscape-plot";
import { makeRow, sampleView, smallRows } from "@/features/variant-page/test-fixtures";
import type { AncestryInfo } from "@/lib/ancestry";
import type { PhewasTraitRow } from "@/lib/pheweb/phewas";

/**
 * jsdom has no layout, so the plot would measure 0 wide and draw nothing. These
 * tests give it a width, which makes it build real geometry and paint into the
 * repo's recording canvas, then drive it the way a reader does.
 *
 * Painting itself is covered by landscape-draw.test.ts, so what is asserted
 * here is the wiring: that each canvas shows exactly what the painter paints for
 * the data, width, layout and marks the component should have chosen. The
 * expected frames below are produced by running the painter on the same inputs.
 *
 * The recorder never resets, so a repaint appends to `calls`: `lastFrame` slices
 * from the last clearRect, which is what is on the canvas now.
 */

const WIDTH = 900;
/** Four lanes at the regular and the compact layout (the arithmetic is in landscape-geometry.test.ts). */
const WIDE_HEIGHT = 542;
const COMPACT_HEIGHT = 446;
const SYSTEM_FONT = "system-ui, sans-serif";

function setWidth(width: number) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
}

beforeEach(() => setWidth(WIDTH));
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
  document.head.querySelectorAll("style[data-landscape-test]").forEach((node) => node.remove());
});

const stat = (pval: number, beta: number | null = 0.1) => ({ pval, beta, se: 0.01, af: 0.2, maf: 0.2 });
const codeOf = (index: number) => `t${String(index).padStart(4, "0")}`;

/** `count` All-mega phenotypes, p = 0.5 unless `strong` overrides it by index. Zero-padded codes keep x order equal to index. */
function denseView(count: number, strong: Readonly<Record<number, number>> = {}): FamilyView {
  return sampleView(Array.from({ length: count }, (_, i) => makeRow(codeOf(i), "C", { "all-mega": stat(strong[i] ?? 0.5) })));
}

const small = sampleView(smallRows()); // bmi weight hba1c hdl ldl mystery; four lanes; bmi weight hba1c hdl significant
const smallGeo = buildGeometry(small, WIDTH, false);
const tOf = (view: FamilyView, code: string) => view.indexOfCode.get(code)!;
const BMI = tOf(small, "bmi");
const WEIGHT = tOf(small, "weight");
const HBA1C = tOf(small, "hba1c");
const HDL = tOf(small, "hdl");
const LDL = tOf(small, "ldl");
const MYSTERY = tOf(small, "mystery");

function mount(options: {
  view?: FamilyView;
  selected?: number | null;
  activeCategory?: string;
  onCategorySelect?: (categoryName: string) => void;
} = {}) {
  const view = options.view ?? small;
  const onSelect = vi.fn<(t: number, openDetails: boolean, opener?: HTMLElement) => void>();
  const onActivate = vi.fn<() => void>();
  const ui = (
    v: FamilyView,
    selected: number | null,
    activeCategory = options.activeCategory,
    onCategorySelect = options.onCategorySelect,
  ) => (
    <LandscapePlot
      view={v}
      selected={selected}
      onSelect={onSelect}
      onActivate={onActivate}
      activeCategory={activeCategory}
      onCategorySelect={onCategorySelect}
    />
  );
  const utils = render(ui(view, options.selected ?? null));
  const plot = screen.getByRole("region", { name: /Association landscape/ });
  const [base, overlay] = Array.from(plot.querySelectorAll("canvas"));
  return {
    ...utils,
    view,
    plot,
    base,
    overlay,
    onSelect,
    onActivate,
    update: (next: FamilyView, selected: number | null = null, activeCategory = options.activeCategory) =>
      utils.rerender(ui(next, selected, activeCategory)),
  };
}

const callsOf = (canvas: HTMLCanvasElement): readonly RecordedCanvasCall[] =>
  (canvas.getContext("2d") as unknown as RecordingCanvasContext).calls;

/** What is on the canvas now: everything since its last clearRect. */
function lastFrame(calls: readonly RecordedCanvasCall[]): readonly RecordedCanvasCall[] {
  const at = calls.map((call) => call.method).lastIndexOf("clearRect");
  return at < 0 ? [] : calls.slice(at);
}

const clears = (canvas: HTMLCanvasElement) => callsOf(canvas).filter((call) => call.method === "clearRect").length;

/**
 * A call with only the style state it was drawn under, not the state it merely inherited. The recorder snapshots every
 * style property on every call, so a frame painted over an earlier one carries that frame's leftovers on calls that never
 * use them (a fillRect's strokeStyle, say). Comparing a repaint with a fresh paint has to ignore exactly those.
 */
function drawnUnder(call: RecordedCanvasCall) {
  const { method, args, text, font, textAlign, textBaseline } = call;
  if (method === "fillRect" || method === "fill" || method === "fillText") {
    return { method, args, text, font, textAlign, textBaseline, fillStyle: call.fillStyle, globalAlpha: call.globalAlpha };
  }
  if (method === "stroke" || method === "strokeRect" || method === "strokeText") {
    return { method, args, text, font, textAlign, textBaseline, strokeStyle: call.strokeStyle, lineWidth: call.lineWidth, globalAlpha: call.globalAlpha };
  }
  return { method, args, text, font, textAlign, textBaseline };
}

/** What is on the canvas now, as drawn. */
const frameOf = (canvas: HTMLCanvasElement) => lastFrame(callsOf(canvas)).map(drawnUnder);

/** What the painter puts on an empty canvas for these inputs. */
function reference(paint: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const ctx = canvas.getContext("2d")!;
  paint(ctx);
  canvas.remove();
  return (ctx as unknown as RecordingCanvasContext).calls.map(drawnUnder);
}

const expectedBase = (view: FamilyView, width: number, compact: boolean, fontFamily = SYSTEM_FONT) =>
  reference((ctx) => drawBase(ctx, buildGeometry(view, width, compact), view, { fontFamily, compact }));

const expectedOverlay = (view: FamilyView, marks: readonly OverlayMark[], width = WIDTH, compact = false) =>
  reference((ctx) => drawOverlay(ctx, buildGeometry(view, width, compact), view, marks));

/** The one div inside the image is the hover card. */
const cardOf = (plot: HTMLElement) => plot.querySelector<HTMLElement>(":scope > div");

function hover(plot: HTMLElement, x: number, y: number, pointerType = "mouse") {
  fireEvent.pointerMove(plot, { clientX: x, clientY: y, pointerType });
}

/** Where, in plot coordinates, the mark for `code` in `lane` is. */
function markPoint(view: FamilyView, geo: Geometry, code: string, lane = 0) {
  const t = tOf(view, code);
  for (let mark = geo.panelStart[lane]; mark < geo.panelStart[lane + 1]; mark += 1) {
    if (geo.pointT[mark] === t) return { x: geo.px[mark], y: geo.py[mark], t, mark };
  }
  throw new Error(`${code} has no mark in lane ${lane}`);
}

/** Asserts that every part appears in `text`, in the order given. */
function expectInOrder(text: string, parts: readonly string[]) {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    expect(at, `"${part}" after position ${from} in "${text}"`).toBeGreaterThanOrEqual(0);
    from = at + part.length;
  }
}

describe("the plot as an image", () => {
  it("is one focusable interactive region, labelled with how many phenotypes it shows and how many are significant", () => {
    const { plot, base, overlay } = mount();
    expect(plot).toHaveAttribute("role", "region");
    expect(plot).toHaveAttribute("aria-roledescription", "interactive association landscape plot");
    expect(base).toHaveAttribute("aria-hidden", "true");
    expect(overlay).toHaveAttribute("aria-hidden", "true");
    expect(plot.tabIndex).toBe(0);
    plot.focus();
    expect(plot).toHaveFocus();
    const label = plot.getAttribute("aria-label")!;
    expect(label).toMatch(/^Association landscape: 6 phenotypes, 4 significant\./);
    expect(label).toContain("arrow keys");
  });

  it("does not tell a reader to step through significant results when there are none", () => {
    const none = sampleView([makeRow("a", "C", { "all-mega": stat(0.4) }), makeRow("b", "C", { "all-mega": stat(0.6) })]);
    const { plot } = mount({ view: none });
    expect(plot.getAttribute("aria-label")).toBe("Association landscape: 2 phenotypes, 0 significant. The table lists every phenotype.");
  });

  it("counts with thousands separators and says '1 phenotype' for one", () => {
    const many = mount({ view: denseView(1_200) });
    expect(many.plot.getAttribute("aria-label")).toMatch(/^Association landscape: 1,200 phenotypes, 0 significant\./);
    many.unmount();
    const one = sampleView([makeRow("only", "C", { "all-mega": stat(1e-9) })]);
    expect(mount({ view: one }).plot.getAttribute("aria-label")).toMatch(/^Association landscape: 1 phenotype, 1 significant\./);
  });

  it("describes a view with no results as zero phenotypes and paints nothing", () => {
    const empty = sampleView([makeRow("nothing", "C", {})]);
    const { plot, base, overlay } = mount({ view: empty });
    expect(plot.getAttribute("aria-label")).toMatch(/^Association landscape: 0 phenotypes, 0 significant\./);
    expect(callsOf(base)).toEqual([]);
    expect(callsOf(overlay)).toEqual([]);
    expect(plot.style.height).toBe("206px"); // one generous single-lane height is still reserved
  });

  it("explains the encoding and directional glyphs in a caption above the plot", () => {
    mount();
    expect(screen.getByText("Landscape · −log₁₀(p), one lane per ancestry, shared scale")).toBeInTheDocument();
    expect(screen.getByText(/▲ \+β\s+▼ −β · Dashed line: that ancestry.s threshold/)).toBeInTheDocument();
  });

  it("adapts the caption for a single-cohort release and reserves the taller single-lane height", () => {
    const cohort: readonly AncestryInfo[] = [{ id: "study", label: "Study cohort", color: "#584199", pooled: false }];
    const rows: PhewasTraitRow[] = [
      {
        trait: "t1", trait_label: "Trait 1", category: "digestive", gene_name: null, consequence: null,
        num_ancestries_tested: 1,
        stats: { study: { pval: 1e-8, beta: 0.4, se: 0.05, af: 0.2, maf: 0.2, num_samples: 1000 } },
      },
      {
        trait: "t2", trait_label: "Trait 2", category: "musculoskeletal", gene_name: null, consequence: null,
        num_ancestries_tested: 1,
        stats: { study: { pval: 0.3, beta: -0.1, se: 0.05, af: 0.2, maf: 0.2, num_samples: 1000 } },
      },
    ];
    const singleView = buildFamilyView(rows, cohort);
    const { plot } = mount({ view: singleView });
    expect(plot.style.height).toBe("206px");
    expect(screen.getByText("Landscape · −log₁₀(p) across 2 phenotypes")).toBeInTheDocument();
    expect(screen.getByText(/▲ \+β\s+▼ −β · Dashed line: Bonferroni threshold/)).toBeInTheDocument();
  });
});

describe("the numbered category legend", () => {
  const manyCategoriesView = () => sampleView([
    ...Array.from({ length: 10 }, (_, i) => makeRow(`d${i}`, "digestive", { "all-mega": stat(0.2) })),
    makeRow("m0", "musculoskeletal", { "all-mega": stat(1e-8) }),
    makeRow("b0", "blood|metabolic", { "all-mega": stat(0.5) }),
  ]);

  it("omits the legend when every category name fits in the strip or when there is only one category", () => {
    const first = mount(); // 4 wide categories at 900px all fit inside the strip
    expect(screen.queryByRole("group", { name: "Phenotype categories" })).not.toBeInTheDocument();
    first.unmount();

    mount({ view: denseView(200) }); // single category
    expect(screen.queryByRole("group", { name: "Phenotype categories" })).not.toBeInTheDocument();
  });

  it("renders a compact numbered legend with formatted category names when any run cannot fit in the strip", () => {
    const view = manyCategoriesView();
    const selected = view.indexOfCode.get("m0")!; // musculoskeletal
    mount({ view, selected });
    const legend = screen.getByRole("group", { name: "Phenotype categories" });
    expect(legend).toHaveTextContent("1Blood / metabolic");
    expect(legend).toHaveTextContent("2Digestive");
    expect(legend).toHaveTextContent("3Musculoskeletal");
    // Static span chips when onCategorySelect is omitted (no button role or aria-pressed).
    expect(within(legend).queryAllByRole("button")).toHaveLength(0);
    const selectedChip = within(legend).getByText("Musculoskeletal").parentElement!;
    expect(selectedChip).toHaveAttribute("data-selected-category", "true");
    expect(selectedChip).not.toHaveAttribute("aria-pressed");
  });

  it("turns legend chips into toggleable filter buttons when onCategorySelect is provided", () => {
    const view = manyCategoriesView();
    const onCategorySelect = vi.fn<(categoryName: string) => void>();
    const { update } = mount({ view, selected: 0, activeCategory: "", onCategorySelect });
    const legend = screen.getByRole("group", { name: "Phenotype categories" });
    const buttons = within(legend).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    buttons.forEach((button) => expect(button).toHaveAttribute("aria-pressed", "false"));

    fireEvent.click(within(legend).getByRole("button", { name: /3\s*Musculoskeletal/ }));
    expect(onCategorySelect).toHaveBeenCalledWith("musculoskeletal");

    update(view, 0, "musculoskeletal");
    const activeButton = within(legend).getByRole("button", { name: /3\s*Musculoskeletal/ });
    expect(activeButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(activeButton);
    expect(onCategorySelect).toHaveBeenLastCalledWith("");
  });

  it("shows the legend on compact widths when names no longer fit in the canvas strip", () => {
    setWidth(500);
    mount();
    const legend = screen.getByRole("group", { name: "Phenotype categories" });
    expect(within(legend).getByText("Anthropometry")).toBeInTheDocument();
    expect(within(legend).getByText("Clinical chemistry")).toBeInTheDocument();
  });

  it("collapses large category legends (>8 categories) to key categories with an expand/collapse toggle", () => {
    const many = sampleView(
      Array.from({ length: 12 }, (_, index) =>
        makeRow(
          `c${String(index).padStart(2, "0")}`,
          `Category ${String(index + 1).padStart(2, "0")}`,
          { "all-mega": stat(index === 10 ? 1e-8 : 0.4) },
        ),
      ),
    );
    const selected = many.indexOfCode.get("c10")!;
    mount({ view: many, selected, onCategorySelect: () => {} });
    const legend = screen.getByRole("group", { name: "Phenotype categories" });
    // Collapsed: shows only the significant/selected category plus the expand toggle.
    expect(within(legend).getByText("Category 11")).toBeInTheDocument();
    expect(within(legend).queryByText("Category 01")).not.toBeInTheDocument();
    const toggle = within(legend).getByRole("button", { name: "Show all 12 categories" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);
    expect(within(legend).getByText("Category 01")).toBeInTheDocument();
    expect(within(legend).getByText("Category 12")).toBeInTheDocument();
    const collapse = within(legend).getByRole("button", { name: "Show fewer categories" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(collapse);
    expect(within(legend).queryByText("Category 01")).not.toBeInTheDocument();
  });
});

describe("measuring and sizing", () => {
  it("reserves the plot's full height before it has been measured, and paints nothing until then", () => {
    setWidth(0);
    const { plot, base, overlay } = mount();
    expect(plot.style.height).toBe(`${WIDE_HEIGHT}px`);
    expect(callsOf(base)).toEqual([]);
    expect(callsOf(overlay)).toEqual([]);
  });

  it("reserves the same height in the server render, where nothing can be measured", () => {
    const html = renderToString(<LandscapePlot view={small} selected={null} onSelect={() => {}} onActivate={() => {}} />);
    expect(html).toContain(`height:${WIDE_HEIGHT}px`);
    expect(html).toContain("Association landscape: 6 phenotypes, 4 significant.");
  });

  it("reserves one lane for each ancestry that supplied results", () => {
    setWidth(0);
    const two = sampleView([
      makeRow("a", "C", { "all-mega": stat(0.1), pakistan: stat(0.2) }),
      makeRow("b", "C", { "all-mega": stat(0.3) }),
    ]);
    expect(mount({ view: two }).plot.style.height).toBe("286px"); // 30 + 2 * 128
  });

  it("keeps that height once measured on a wide screen, so the table below does not move when the canvas appears", () => {
    expect(mount().plot.style.height).toBe(`${WIDE_HEIGHT}px`);
  });

  it("ignores the pointer before it has been measured, without failing, while the keyboard already works", () => {
    setWidth(0);
    const { plot, onSelect } = mount();
    // React reports an error thrown in an event handler to the window rather than rethrowing it from dispatch.
    const reported: unknown[] = [];
    const collect = (event: ErrorEvent) => {
      event.preventDefault();
      reported.push(event.error);
    };
    window.addEventListener("error", collect);
    try {
      hover(plot, 200, 100);
      fireEvent.click(plot, { clientX: 200, clientY: 100 });
    } finally {
      window.removeEventListener("error", collect);
    }
    expect(reported).toEqual([]);
    expect(cardOf(plot)).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(plot, { key: "Home" });
    expect(onSelect).toHaveBeenCalledWith(BMI, false);
  });

  it("does not paint at a width too small to draw in, and clears canvases when shrunk below minimum width", () => {
    setWidth(40);
    const { plot, base, overlay } = mount();
    expect(callsOf(base)).toEqual([]);
    expect(callsOf(overlay)).toEqual([]);
    expect(plot.style.height).toBe(`${WIDE_HEIGHT}px`);

    setWidth(WIDTH);
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(base.width).toBe(WIDTH);
    expect(overlay.width).toBe(WIDTH);

    setWidth(80);
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(base.width).toBe(0);
    expect(base.height).toBe(0);
    expect(overlay.width).toBe(0);
    expect(overlay.height).toBe(0);
    expect(lastFrame(callsOf(base)).map((c) => c.method)).toEqual(["clearRect"]);
    expect(lastFrame(callsOf(overlay)).map((c) => c.method)).toEqual(["clearRect"]);
  });

  it.each([
    [599, COMPACT_HEIGHT],
    [600, WIDE_HEIGHT],
  ])("at %ipx wide the plot is %ipx tall: it goes compact below 600px", (width, height) => {
    setWidth(width);
    const { plot, base } = mount();
    expect(plot.style.height).toBe(`${height}px`);
    expect(base.width).toBe(width);
    expect(base.height).toBe(height);
  });

  it("paints the compact layout below 600px: tighter margins, shorter lanes and smaller glyphs", () => {
    setWidth(500);
    const { base } = mount();
    expect(frameOf(base)).toEqual(expectedBase(small, 500, true));
    expect(frameOf(base)).not.toEqual(expectedBase(small, 500, false));
  });

  it.each([
    [1, 900, 542, "one canvas pixel per CSS pixel"],
    [1.5, 1350, 813, "scaled by the ratio"],
    [2, 1800, 1084, "scaled by the ratio"],
    [3, 1800, 1084, "capped at 2x"],
    [0, 900, 542, "taken as 1 when the browser reports none"],
  ])("at a device pixel ratio of %s the canvases are %i by %i (%s)", (ratio, width, height) => {
    vi.stubGlobal("devicePixelRatio", ratio);
    const { base, overlay } = mount();
    const scale = width / 900;
    for (const canvas of [base, overlay]) {
      expect([canvas.width, canvas.height]).toEqual([width, height]);
      expect(callsOf(canvas)[0]).toMatchObject({ method: "setTransform", args: [scale, 0, 0, scale, 0, 0] });
    }
  });

  it("paints the base layer once, from the geometry for its width, in the system font by default", () => {
    const { base } = mount();
    expect(clears(base)).toBe(1);
    expect(frameOf(base)).toEqual(expectedBase(small, WIDTH, false));
    expect(callsOf(base)[0]).toMatchObject({ method: "setTransform", args: [1, 0, 0, 1, 0, 0] });
  });

  it("paints its labels in the font family the page gives the canvas", () => {
    const style = document.createElement("style");
    style.dataset.landscapeTest = "";
    style.textContent = "canvas { font-family: Georgia, serif; }";
    document.head.append(style);
    const { base } = mount();
    expect(frameOf(base)).toEqual(expectedBase(small, WIDTH, false, "Georgia, serif"));
  });

  it("repaints the base layer once web fonts have loaded, so the labels use the real font", async () => {
    let loaded!: () => void;
    const ready = new Promise<void>((resolve) => { loaded = resolve; });
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready } });
    const { base } = mount();
    expect(clears(base)).toBe(1);
    await act(async () => {
      loaded();
      await ready;
    });
    expect(clears(base)).toBe(2);
    expect(frameOf(base)).toEqual(expectedBase(small, WIDTH, false));
  });
});

describe("keeping up with the size of its container", () => {
  class FakeResizeObserver {
    static all: FakeResizeObserver[] = [];
    observed: Element[] = [];
    disconnected = false;
    constructor(private readonly callback: () => void) {
      FakeResizeObserver.all.push(this);
    }
    observe(target: Element) { this.observed.push(target); }
    unobserve() {}
    disconnect() { this.disconnected = true; }
    fire() { this.callback(); }
  }

  beforeEach(() => { FakeResizeObserver.all = []; });

  it("re-measures when the container resizes, repainting for the new width", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { plot, base } = mount();
    expect(FakeResizeObserver.all).toHaveLength(1);
    const [observer] = FakeResizeObserver.all;
    expect(observer.observed).toEqual([plot.parentElement]);
    setWidth(500);
    act(() => observer.fire());
    expect(plot.style.height).toBe(`${COMPACT_HEIGHT}px`);
    expect(base.width).toBe(500);
    expect(frameOf(base)).toEqual(expectedBase(small, 500, true));
  });

  it("re-measures on a window resize when there is no ResizeObserver, such as in a tab that is not being painted", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { plot, base } = mount();
    expect(plot.style.height).toBe(`${WIDE_HEIGHT}px`);
    setWidth(500);
    fireEvent(window, new Event("resize"));
    expect(plot.style.height).toBe(`${COMPACT_HEIGHT}px`);
    expect(base.width).toBe(500);
    setWidth(1200);
    fireEvent(window, new Event("resize"));
    expect(plot.style.height).toBe(`${WIDE_HEIGHT}px`);
    expect(base.width).toBe(1200);
    expect(frameOf(base)).toEqual(expectedBase(small, 1200, false));
  });

  it("also listens for window resizes when an observer exists", () => {
    const { plot } = mount();
    setWidth(500);
    fireEvent(window, new Event("resize"));
    expect(plot.style.height).toBe(`${COMPACT_HEIGHT}px`);
  });

  it("stops observing and listening when it unmounts", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = mount();
    const handler = add.mock.calls.find(([type]) => type === "resize")?.[1];
    expect(handler).toBeTypeOf("function");
    unmount();
    expect(FakeResizeObserver.all[0].disconnected).toBe(true);
    expect(remove).toHaveBeenCalledWith("resize", handler);
    expect(() => fireEvent(window, new Event("resize"))).not.toThrow();
  });
});

describe("the two canvases", () => {
  it("paints nothing on the overlay when nothing is selected or hovered", () => {
    const { overlay } = mount();
    expect(frameOf(overlay)).toEqual(expectedOverlay(small, []));
    expect(lastFrame(callsOf(overlay))).toHaveLength(1);
  });

  it("outlines the selected phenotype on the overlay", () => {
    const { overlay } = mount({ selected: HBA1C });
    expect(frameOf(overlay)).toEqual(expectedOverlay(small, [{ t: HBA1C, hover: false }]));
    // phenotype 2's column is centred on x = 46 + 140 * 2.5 = 396, so its band starts 70px (half a column) before that
    const band = lastFrame(callsOf(overlay)).find((call) => call.method === "fillRect")!;
    expect(band.args[0]).toBeCloseTo(396 - 70, 9);
    expect(band.args[2]).toBeCloseTo(140, 9);
  });

  it("moves the outline when the selection changes without repainting the base layer", () => {
    const { base, overlay, update } = mount({ selected: BMI });
    const painted = callsOf(base).length;
    update(small, HDL);
    expect(frameOf(overlay)).toEqual(expectedOverlay(small, [{ t: HDL, hover: false }]));
    update(small, null);
    expect(frameOf(overlay)).toEqual(expectedOverlay(small, []));
    expect(callsOf(base)).toHaveLength(painted);
  });

  it("ignores a selection beyond the phenotypes there are", () => {
    const { overlay } = mount({ selected: small.n + 3 });
    expect(lastFrame(callsOf(overlay)).map((call) => call.method)).toEqual(["clearRect"]);
  });

  it("repaints both canvases for a different view, with a lane for each of its ancestries", () => {
    const { plot, base, overlay, update } = mount();
    const two = sampleView([
      makeRow("a", "C", { "all-mega": stat(1e-9), pakistan: stat(0.2) }),
      makeRow("b", "C", { "all-mega": stat(0.3) }),
    ]);
    update(two, 0);
    expect(plot.style.height).toBe("286px");
    expect(frameOf(base)).toEqual(expectedBase(two, WIDTH, false));
    expect(frameOf(overlay)).toEqual(expectedOverlay(two, [{ t: 0, hover: false }]));
    expect(base.height).toBe(286);
    expect(overlay.height).toBe(286);
  });
});

describe("hovering, when there are few phenotypes", () => {
  const tops = smallGeo.dims.tops;

  it("shows the phenotype, its category and every ancestry's result, in lane order", () => {
    const { plot } = mount();
    expect(cardOf(plot)).toBeNull();
    hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20);
    expectInOrder(cardOf(plot)!.textContent!, [
      "Body weight", "Anthropometry",
      "All-mega", "▲ p = 2.00e−9",
      "Bangladesh", "▲ p = 3.00e−3",
      "Pakistan", "No result supplied",
      "Sri Lanka", "No result supplied",
    ]);
  });

  it("formats raw category labels in the hover card", () => {
    const view = sampleView([
      makeRow("a", "blood|metabolic", { "all-mega": stat(1e-8) }, "Blood trait"),
    ]);
    const geo = buildGeometry(view, WIDTH, false);
    const { plot } = mount({ view });
    hover(plot, geo.xOf(0), geo.dims.tops[0] + 20);
    expect(cardOf(plot)!.textContent).toContain("Blood / metabolic");
  });

  it("marks each ancestry's result with the sign of its estimate", () => {
    const view = sampleView([
      makeRow("a_pos", "C", { "all-mega": stat(0.02, 0.1) }),
      makeRow("b_neg", "C", { "all-mega": stat(0.03, -0.1) }),
      makeRow("c_zero", "C", { "all-mega": stat(0.04, 0) }),
      makeRow("d_none", "C", { "all-mega": stat(0.05, null) }),
      makeRow("e_floor", "C", { "all-mega": stat(0, 0.1) }),
    ]);
    const geo = buildGeometry(view, WIDTH, false);
    const { plot } = mount({ view });
    const readCard = (code: string) => {
      hover(plot, geo.xOf(tOf(view, code)), geo.dims.tops[0] + 20);
      return cardOf(plot)!.textContent!;
    };
    expect(readCard("a_pos")).toContain("▲ p = 2.00e−2");
    expect(readCard("b_neg")).toContain("▼ p = 3.00e−2");
    expect(readCard("c_zero")).toContain("◆ p = 4.00e−2");
    expect(readCard("d_none")).toContain("● p = 5.00e−2");
    // A bound takes a "<", not "= <".
    const floored = readCard("e_floor");
    expect(floored).toContain(`▲ p ${P_UNDERFLOW}`);
    expect(floored).not.toContain("= <");
    expect(floored).not.toContain("at or below");
  });

  it("names the lane's phenotype by the column under the pointer, wherever the pointer is vertically", () => {
    const { plot } = mount();
    tops.forEach((top) => {
      hover(plot, smallGeo.xOf(HDL), top + 60);
      expect(cardOf(plot)!.textContent).toContain("hdl");
    });
  });

  it("follows the pointer to another column", () => {
    const { plot } = mount();
    hover(plot, smallGeo.xOf(BMI), tops[0] + 20);
    expect(cardOf(plot)!.textContent).toContain("Body mass index");
    hover(plot, smallGeo.xOf(LDL), tops[0] + 20);
    expect(cardOf(plot)!.textContent).toContain("LDL cholesterol");
    expect(cardOf(plot)!.textContent).not.toContain("Body mass index");
  });

  describe("placement", () => {
    const left = (plot: HTMLElement) => Number.parseFloat(cardOf(plot)!.style.left);
    const top = (plot: HTMLElement) => Number.parseFloat(cardOf(plot)!.style.top);

    it("puts the card 14px to the right of the column and 14px above the pointer, 236px wide", () => {
      const { plot } = mount();
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20);
      expect(left(plot)).toBeCloseTo(256 + 14, 6);
      expect(top(plot)).toBeCloseTo(44 - 14, 6);
      expect(cardOf(plot)!.style.width).toBe("236px");
    });

    it("flips to the left of the column near the right edge, so the card is not clipped", () => {
      const { plot } = mount();
      hover(plot, smallGeo.xOf(MYSTERY), tops[0] + 20);
      expect(left(plot)).toBeCloseTo(816 - 236 - 14, 6);
    });

    it("never starts left of 4px, even when there is no room on either side", () => {
      setWidth(300);
      const { plot } = mount();
      const compact = buildGeometry(small, 300, true);
      hover(plot, compact.xOf(HDL), compact.dims.tops[0] + 20);
      expect(left(plot)).toBe(4);
    });

    it("moves the card down with the pointer when it crosses into another lane of the same column", () => {
      const { plot } = mount();
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20);
      expect(top(plot)).toBeCloseTo(tops[0] + 20 - 14, 6);
      hover(plot, smallGeo.xOf(WEIGHT), tops[2] + 20);
      expect(top(plot)).toBeCloseTo(tops[2] + 20 - 14, 6);
    });

    it("keeps the card within 4px of the top, clamps bottom lanes by panel count, and layers above the sticky table header", () => {
      const { plot } = mount();
      hover(plot, smallGeo.xOf(BMI), 10);
      expect(top(plot)).toBe(4);
      expect(cardOf(plot)!).toHaveClass("z-[7]");
      expect(cardOf(plot)!.style.maxHeight).toBe(`${WIDE_HEIGHT - 8}px`);
      hover(plot, smallGeo.xOf(BMI), 500);
      // 4 panels -> estimated height 64 + 4*24 = 160, plus 4px bottom margin
      expect(top(plot)).toBe(WIDE_HEIGHT - 160 - 4);
    });
  });

  describe("on the overlay", () => {
    it("outlines the hovered phenotype, without repainting the base layer", () => {
      const { plot, base, overlay } = mount();
      const painted = callsOf(base).length;
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20);
      expect(frameOf(overlay)).toEqual(expectedOverlay(small, [{ t: WEIGHT, hover: true }]));
      expect(callsOf(base)).toHaveLength(painted);
    });

    it("draws the hover first and the selection over it", () => {
      const { plot, overlay } = mount({ selected: BMI });
      hover(plot, smallGeo.xOf(HDL), tops[0] + 20);
      expect(frameOf(overlay)).toEqual(expectedOverlay(small, [{ t: HDL, hover: true }, { t: BMI, hover: false }]));
    });

    it("draws only the selection when the pointer is over the selected phenotype", () => {
      const { plot, overlay } = mount({ selected: BMI });
      hover(plot, smallGeo.xOf(BMI), tops[2] + 20);
      expect(frameOf(overlay)).toEqual(expectedOverlay(small, [{ t: BMI, hover: false }]));
      expect(cardOf(plot)).not.toBeNull(); // the card still opens
    });
  });

  describe("ending a hover", () => {
    it("removes the card and the outline when the pointer leaves the plot", () => {
      const { plot, overlay } = mount();
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20);
      expect(cardOf(plot)).not.toBeNull();
      fireEvent.pointerOut(plot, { relatedTarget: document.body }); // React derives onPointerLeave from pointerout
      expect(cardOf(plot)).toBeNull();
      expect(frameOf(overlay)).toEqual(expectedOverlay(small, []));
    });

    it("removes the card when the pointer moves onto the category strip or beside the plot area", () => {
      const { plot } = mount();
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20);
      expect(cardOf(plot)).not.toBeNull();
      hover(plot, smallGeo.xOf(WEIGHT), smallGeo.dims.stripTop + 8);
      expect(cardOf(plot)).toBeNull();
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20);
      expect(cardOf(plot)).not.toBeNull();
      hover(plot, smallGeo.left + smallGeo.plotWidth + 6, tops[0] + 20);
      expect(cardOf(plot)).toBeNull();
    });

    it("ignores touch movement, which is a scroll or a drag and not a hover", () => {
      const { plot } = mount();
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20, "touch");
      expect(cardOf(plot)).toBeNull();
      // The same position under a mouse does open the card, so the touch result above is not a missed hit.
      hover(plot, smallGeo.xOf(WEIGHT), tops[0] + 20, "mouse");
      expect(cardOf(plot)).not.toBeNull();
    });
  });

  it("measures the pointer from the plot's own top-left corner, not the page's", () => {
    const { plot } = mount();
    // The plot sits 180px right of and 90px below the page's origin. Read as page coordinates, the first point below would
    // fall in HbA1c's column, and the second, which is left of the plot area, would fall in the first column.
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(180, 90, WIDTH, WIDE_HEIGHT));
    hover(plot, 180 + smallGeo.xOf(WEIGHT), 90 + tops[0] + 20);
    expect(cardOf(plot)!.textContent).toContain("Body weight");
    hover(plot, 180 + smallGeo.xOf(HDL), 90 + tops[1] + 20);
    expect(cardOf(plot)!.textContent).toContain("hdl");
    hover(plot, 180 + smallGeo.left - 20, 90 + tops[0] + 20);
    expect(cardOf(plot)).toBeNull();
  });

  it("never reads past the phenotypes it has: a hover taken from a longer view is dropped when the view shrinks", () => {
    const { plot, overlay, update } = mount();
    hover(plot, smallGeo.xOf(MYSTERY), tops[0] + 20);
    expect(cardOf(plot)!.textContent).toContain("mystery");
    const shorter = sampleView([
      makeRow("p", "C", { "all-mega": stat(0.2) }),
      makeRow("q", "C", { "all-mega": stat(0.3) }),
    ]);
    expect(() => update(shorter)).not.toThrow();
    expect(cardOf(plot)).toBeNull();
    expect(plot.textContent).toBe("");
    expect(frameOf(overlay)).toEqual(expectedOverlay(shorter, []));
  });

  it("drops a hover when the view is replaced by one of the same size, though the pointer has not moved", () => {
    const { plot, update } = mount();
    hover(plot, smallGeo.xOf(MYSTERY), tops[0] + 20);
    expect(cardOf(plot)!.textContent).toContain("mystery");
    // Six other phenotypes: the same index is now somebody else, and the card must not show them under the old pointer.
    update(sampleView(Array.from({ length: 6 }, (_, i) => makeRow(`other${i}`, "C", { "all-mega": stat(0.2 + i / 100) }))));
    expect(cardOf(plot)).toBeNull();
  });

  it("drops a hover when the plot is resized: its pixel position belongs to the old layout", () => {
    const { plot } = mount();
    hover(plot, smallGeo.xOf(HDL), tops[0] + 20);
    expect(cardOf(plot)).not.toBeNull();
    setWidth(700);
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(cardOf(plot)).toBeNull();
    hover(plot, buildGeometry(small, 700, false).xOf(HDL), tops[0] + 20);
    expect(cardOf(plot)).not.toBeNull();
  });
});

describe("hovering, when there are many phenotypes", () => {
  // 200 All-mega phenotypes: a grey crowd along the floor of the lane, and t0100 / t0101 a little way up, just either side of
  // the 0.05 / 200 = 2.5e-4 threshold.
  const dense = denseView(200, { 100: 2.4e-4, 101: 2.6e-4 });
  const denseGeo = buildGeometry(dense, WIDTH, false);
  const quiet = markPoint(dense, denseGeo, codeOf(50));
  const DENSE_HEIGHT = 206; // one generous single lane

  it("shows the card for the mark under the pointer, anchored on that mark", () => {
    const { plot } = mount({ view: dense });
    hover(plot, quiet.x + 2, quiet.y - 2);
    const card = cardOf(plot)!;
    expect(card.textContent).toContain("t0050");
    expect(card.textContent).toContain("All-mega");
    expect(card.textContent).toContain("▲ p = 5.00e−1");
    expect(Number.parseFloat(card.style.left)).toBeCloseTo(quiet.x + 14, 3);
    expect(Number.parseFloat(card.style.top)).toBeCloseTo(Math.max(4, Math.min(DENSE_HEIGHT - 100, quiet.y - 14)), 3);
  });

  it("outlines that phenotype across the lane", () => {
    const { plot, overlay } = mount({ view: dense });
    hover(plot, quiet.x, quiet.y);
    expect(frameOf(overlay)).toEqual(expectedOverlay(dense, [{ t: quiet.t, hover: true }]));
  });

  it("shows nothing for a pointer that is not near any mark", () => {
    const { plot } = mount({ view: dense });
    hover(plot, quiet.x, quiet.y - 60);
    expect(cardOf(plot)).toBeNull();
    hover(plot, quiet.x, quiet.y);
    expect(cardOf(plot)).not.toBeNull();
    hover(plot, quiet.x, quiet.y - 60);
    expect(cardOf(plot)).toBeNull();
  });
});

describe("selecting by pointer", () => {
  const tops = smallGeo.dims.tops;

  it("selects the phenotype under the pointer and asks for the details", () => {
    const { plot, onSelect, onActivate } = mount();
    fireEvent.click(plot, { clientX: smallGeo.xOf(HDL), clientY: tops[1] + 30 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    // The plot itself is the opener, so the details sheet can hand focus back to it where a click gave it none (Safari).
    expect(onSelect).toHaveBeenCalledWith(HDL, true, plot);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("selects whichever phenotype's column was clicked, whichever lane", () => {
    const { plot, onSelect } = mount();
    [BMI, WEIGHT, HBA1C, HDL, LDL, MYSTERY].forEach((t, i) => {
      fireEvent.click(plot, { clientX: smallGeo.xOf(t), clientY: tops[i % 4] + 50 });
      expect(onSelect).toHaveBeenLastCalledWith(t, true, plot);
    });
    expect(onSelect).toHaveBeenCalledTimes(6);
  });

  it("does nothing for a click outside the plot area", () => {
    const { plot, onSelect } = mount();
    fireEvent.click(plot, { clientX: smallGeo.xOf(HDL), clientY: smallGeo.dims.stripTop + 8 });
    fireEvent.click(plot, { clientX: smallGeo.left + smallGeo.plotWidth + 8, clientY: tops[0] + 30 });
    fireEvent.click(plot, { clientX: 3, clientY: tops[0] + 30 });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("measures the click from the plot's own top-left corner, not the page's", () => {
    const { plot, onSelect } = mount();
    // Read as page coordinates, this click would land in HbA1c's column.
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(180, 90, WIDTH, WIDE_HEIGHT));
    fireEvent.click(plot, { clientX: 180 + smallGeo.xOf(WEIGHT), clientY: 90 + tops[0] + 20 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(WEIGHT, true, plot);
  });

  describe("when there are many phenotypes", () => {
    const dense = denseView(200, { 100: 2.4e-4 });
    const denseGeo = buildGeometry(dense, WIDTH, false);
    const quiet = markPoint(dense, denseGeo, codeOf(50));
    const reach = 19; // between a cursor's 14px and a fingertip's 24px

    it("selects the mark nearest the click, and nothing when no mark is near", () => {
      const { plot, onSelect } = mount({ view: dense });
      fireEvent.click(plot, { clientX: quiet.x + 1, clientY: quiet.y - 1 });
      expect(onSelect).toHaveBeenCalledWith(quiet.t, true, plot);
      onSelect.mockClear();
      fireEvent.click(plot, { clientX: quiet.x, clientY: quiet.y - 60 });
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("gives a tap the fingertip's reach, and a mouse press the cursor's", () => {
      const { plot, onSelect } = mount({ view: dense });
      fireEvent.pointerDown(plot, { pointerType: "mouse" });
      fireEvent.click(plot, { clientX: quiet.x, clientY: quiet.y - reach });
      expect(onSelect).not.toHaveBeenCalled();

      fireEvent.pointerDown(plot, { pointerType: "touch" });
      fireEvent.click(plot, { clientX: quiet.x, clientY: quiet.y - reach });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(quiet.t, true, plot);

      fireEvent.pointerDown(plot, { pointerType: "mouse" });
      fireEvent.click(plot, { clientX: quiet.x, clientY: quiet.y - reach });
      expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it("resets touch hit radius back to mouse precision on mouse pointermove", () => {
      const { plot } = mount({ view: dense });
      fireEvent.pointerDown(plot, { pointerType: "touch" });
      hover(plot, quiet.x, quiet.y - reach, "mouse");
      expect(cardOf(plot)).toBeNull();
    });
  });
});

describe("selecting by keyboard", () => {
  it("leaves modified navigation and activation keys to the browser", () => {
    const { plot, onSelect, onActivate } = mount({ selected: WEIGHT });
    for (const modifier of ["altKey", "ctrlKey", "metaKey"]) {
      for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "Enter"]) {
        expect(fireEvent.keyDown(plot, { key, [modifier]: true })).toBe(true);
      }
    }
    expect(onSelect).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  const press = (plot: HTMLElement, key: string) => fireEvent.keyDown(plot, { key });
  // Significant results in plot order are bmi (0), weight (1), hba1c (2) and hdl (3).
  const significant = Array.from(small.sigByX);

  it("starts from the first significant result when nothing is selected", () => {
    expect(significant).toEqual([BMI, WEIGHT, HBA1C, HDL]);
    for (const key of ["ArrowRight", "ArrowLeft", "Home"]) {
      const { plot, onSelect, unmount } = mount();
      press(plot, key);
      expect(onSelect, key).toHaveBeenCalledTimes(1);
      expect(onSelect, key).toHaveBeenCalledWith(BMI, false);
      unmount();
    }
  });

  it("jumps to the last significant result with End", () => {
    const { plot, onSelect } = mount();
    press(plot, "End");
    expect(onSelect).toHaveBeenCalledWith(HDL, false);
  });

  it("steps to the next significant result on ArrowRight and to the previous one on ArrowLeft", () => {
    const { plot, onSelect } = mount({ selected: WEIGHT });
    press(plot, "ArrowRight");
    expect(onSelect).toHaveBeenLastCalledWith(HBA1C, false);
    press(plot, "ArrowLeft");
    expect(onSelect).toHaveBeenLastCalledWith(BMI, false);
    press(plot, "Home");
    expect(onSelect).toHaveBeenLastCalledWith(BMI, false);
    press(plot, "End");
    expect(onSelect).toHaveBeenLastCalledWith(HDL, false);
  });

  it("never asks for the details sheet while stepping", () => {
    const { plot, onSelect } = mount({ selected: BMI });
    ["ArrowRight", "ArrowRight", "ArrowLeft", "End", "Home"].forEach((key) => press(plot, key));
    expect(onSelect).toHaveBeenCalled();
    expect(onSelect.mock.calls.every(([, openDetails]) => openDetails === false)).toBe(true);
  });

  it("steps only to results that are significant, even from a selection that is not", () => {
    const { plot, onSelect } = mount({ selected: LDL });
    press(plot, "ArrowRight");
    press(plot, "ArrowLeft");
    expect(onSelect).toHaveBeenCalledTimes(2);
    onSelect.mock.calls.forEach(([t]) => expect(significant).toContain(t));
  });

  it("from a selection that is not significant, steps to the nearest significant result on that side", () => {
    // a and c pass 0.05 / 3; b, between them, does not.
    const between = sampleView([
      makeRow("a", "C", { "all-mega": stat(1e-9) }),
      makeRow("b", "C", { "all-mega": stat(0.5) }),
      makeRow("c", "C", { "all-mega": stat(1e-8) }),
    ]);
    expect(Array.from(between.sigByX)).toEqual([0, 2]);
    const { plot, onSelect } = mount({ view: between, selected: 1 });
    press(plot, "ArrowRight");
    expect(onSelect).toHaveBeenLastCalledWith(2, false);
    press(plot, "ArrowLeft");
    expect(onSelect).toHaveBeenLastCalledWith(0, false);
  });

  it("from a selection past the last significant result, both arrows go to that last one: the nearest on the left", () => {
    // ldl and mystery come after hdl, the last significant result.
    for (const selected of [LDL, MYSTERY]) {
      const { plot, onSelect, unmount } = mount({ selected });
      press(plot, "ArrowRight");
      press(plot, "ArrowLeft");
      expect(onSelect.mock.calls.map(([t]) => t), `from ${selected}`).toEqual([HDL, HDL]);
      unmount();
    }
  });

  it("prevents the browser's default for the keys it handles and for no others", () => {
    const { plot } = mount({ selected: WEIGHT });
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End", "Enter"]) expect(press(plot, key), key).toBe(false);
    for (const key of ["a", "ArrowUp", "ArrowDown", "Tab", "PageDown", " ", "Escape"]) expect(press(plot, key), key).toBe(true);
  });

  it("ignores the other keys without selecting anything", () => {
    const { plot, onSelect, onActivate } = mount({ selected: WEIGHT });
    ["a", "ArrowUp", "ArrowDown", "Tab", "PageDown", " ", "Escape"].forEach((key) => press(plot, key));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("opens the details on Enter, leaving the selection alone", () => {
    const { plot, onSelect, onActivate } = mount({ selected: WEIGHT });
    press(plot, "Enter");
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  describe("when nothing is significant", () => {
    const quietView = sampleView([
      makeRow("a", "C", { "all-mega": stat(0.4) }),
      makeRow("b", "C", { "all-mega": stat(0.6) }),
    ]);

    it("has nothing to step through, so the stepping keys do nothing and keep their default", () => {
      expect(quietView.sigByX).toHaveLength(0);
      const { plot, onSelect } = mount({ view: quietView });
      for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) expect(press(plot, key), key).toBe(true);
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("still opens the details on Enter", () => {
      const { plot, onActivate } = mount({ view: quietView });
      press(plot, "Enter");
      expect(onActivate).toHaveBeenCalledTimes(1);
    });
  });

  describe("stepping through the whole plot", () => {
    /** A parent that does what the page does: keeps the selection and feeds it back. */
    function Stepper({ view }: { view: FamilyView }) {
      const [selected, setSelected] = useState<number | null>(null);
      return (
        <>
          <LandscapePlot view={view} selected={selected} onSelect={setSelected} onActivate={() => {}} />
          <output>{selected === null ? "none" : view.code[selected]}</output>
        </>
      );
    }
    const current = () => screen.getByRole("status").textContent;

    it("visits the significant results in plot order and stops at the last one instead of wrapping", () => {
      render(<Stepper view={small} />);
      const plot = screen.getByRole("region", { name: /Association landscape/ });
      expect(current()).toBe("none");
      const visited: (string | null)[] = [];
      for (let i = 0; i < 7; i += 1) {
        press(plot, "ArrowRight");
        visited.push(current());
      }
      expect(visited).toEqual(["bmi", "weight", "hba1c", "hdl", "hdl", "hdl", "hdl"]);
    });

    it("stops at the first one on the way back", () => {
      render(<Stepper view={small} />);
      const plot = screen.getByRole("region", { name: /Association landscape/ });
      press(plot, "End");
      expect(current()).toBe("hdl");
      const visited: (string | null)[] = [];
      for (let i = 0; i < 6; i += 1) {
        press(plot, "ArrowLeft");
        visited.push(current());
      }
      expect(visited).toEqual(["hba1c", "weight", "bmi", "bmi", "bmi", "bmi"]);
    });

    it("moves the outline with the selection", () => {
      render(<Stepper view={small} />);
      const plot = screen.getByRole("region", { name: /Association landscape/ });
      const overlay = plot.querySelectorAll("canvas")[1];
      press(plot, "ArrowRight");
      press(plot, "ArrowRight");
      expect(current()).toBe("weight");
      expect(frameOf(overlay)).toEqual(expectedOverlay(small, [{ t: WEIGHT, hover: false }]));
    });
  });
});

describe("stepTarget", () => {
  const steps = [2, 5, 9];

  it("is the first significant result when nothing is selected, for either arrow and for Home", () => {
    for (const key of ["ArrowRight", "ArrowLeft", "Home"]) expect(stepTarget(steps, null, key), key).toBe(2);
    expect(stepTarget(steps, null, "End")).toBe(9);
  });

  it("moves to the neighbour from a significant selection, and stays at either end", () => {
    expect(stepTarget(steps, 5, "ArrowRight")).toBe(9);
    expect(stepTarget(steps, 5, "ArrowLeft")).toBe(2);
    expect(stepTarget(steps, 9, "ArrowRight")).toBe(9);
    expect(stepTarget(steps, 2, "ArrowLeft")).toBe(2);
  });

  it("moves to the nearest significant result on that side from one that is not significant", () => {
    expect(stepTarget(steps, 6, "ArrowRight")).toBe(9);
    expect(stepTarget(steps, 6, "ArrowLeft")).toBe(5);
    expect(stepTarget(steps, 0, "ArrowRight")).toBe(2);
    expect(stepTarget(steps, 0, "ArrowLeft")).toBe(2);
    expect(stepTarget(steps, 12, "ArrowRight")).toBe(9);
    expect(stepTarget(steps, 12, "ArrowLeft")).toBe(9);
  });

  it("has no target when there is nothing to step through, or the key is not one it owns", () => {
    expect(stepTarget([], 3, "ArrowRight")).toBeNull();
    expect(stepTarget([], null, "Home")).toBeNull();
    for (const key of ["Enter", "a", "ArrowUp", "Tab"]) expect(stepTarget(steps, 5, key), key).toBeNull();
  });
});
