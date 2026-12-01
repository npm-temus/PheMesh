import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QqChart } from "@/features/visualizations-next/phenotype/qq/qq-chart";
import { buildQqModel } from "@/features/visualizations-next/phenotype/qq/qq-model";
import { qqFixtureSource, qqNullFixtureSource } from "@/features/visualizations-next/phenotype/qq/qq-fixture";
import type { QqModel } from "@/features/visualizations-next/phenotype/qq/contracts";
import { bandExcess } from "@/features/visualizations-next/phenotype/qq/qq-series";
import { qqScale, xOfExpected, yOfValue } from "@/features/visualizations-next/phenotype/qq/qq-viewport";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";

/**
 * The interaction contract.
 *
 * `qq-geometry.test.ts` proves the maths -- frame, per-series nulls, the two
 * projections, the exact rank axis, the presets, the row derivation -- and
 * nothing about the chart. The parts a reader actually touches (hover, pick
 * radius, brush, wheel, keyboard, series and projection switching, flying to a
 * selection) are invisible to a model-level test and to a rendered still.
 *
 * The export assertions at the bottom are the load-bearing ones: `"qq"` is in
 * `VECTOR_EXPORT_FAMILIES`, so the marks must stay SVG children of the FIRST
 * svg, that svg's viewBox must equal the declared render metadata, and the
 * nested clip svg's width/height must equal its own viewBox extents. A canvas
 * migration, one stray overlay layer or a mismatched clip would empty or
 * silently rescale the download with nothing else in the tree noticing.
 */

const model: QqModel = buildQqModel(qqFixtureSource(), SAMPLE_LOOKUP);
const frame = model.frame;
const allMaf = model.series[0];
const subThreshold = model.series[1];
const conservative = model.series[4];
const scale = qqScale(frame, allMaf, "quantile");

/** The strongest rank, which the fixture puts well outside its own band. */
const tailPoint = allMaf.points.find((point) => point.rank === 1)!;
const tailXy = {
  x: xOfExpected(scale, tailPoint.expectedQ),
  y: yOfValue(scale, tailPoint.observedQ),
};

/** jsdom lays nothing out, so a viewBox-to-client mapping has to be supplied or
 *  every pointer coordinate resolves to the same point. 1:1 keeps the maths
 *  readable: a client coordinate IS a viewBox coordinate. */
function stubLayout() {
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    const isSurface = this.tagName.toLowerCase() === "svg";
    const width = isSurface ? frame.width : 900;
    const height = isSurface ? frame.height : 400;
    return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
  });
}

function readout(): HTMLElement {
  const node = document.querySelector('[data-slot="qq-readout"]');
  if (!node) throw new Error("readout is not open");
  return node as HTMLElement;
}

function surface(): SVGRectElement {
  /* Queried by its own marker, NOT as "the rect on the last svg": the plot svg
     is full of rects and the interaction rect is the only one with handlers. */
  const rect = document.querySelector('[data-slot="qq-surface"]');
  if (!rect) throw new Error("interaction surface is missing");
  return rect as SVGRectElement;
}

/** The `role="status"` line, which is also the export provenance string. */
function statusLine(): string {
  const node = document.querySelector('[data-slot="qq-viewport-label"]');
  if (!node) throw new Error("status line is missing");
  return node.textContent ?? "";
}

function plotSvg(): SVGSVGElement {
  return document.querySelectorAll("svg")[0] as SVGSVGElement;
}

function seriesButtons(): HTMLElement[] {
  return within(screen.getByRole("list", { name: "QQ series" })).getAllByRole("button");
}

function pointerAt(type: string, x: number, y: number, init: PointerEventInit = {}) {
  fireEvent(
    surface(),
    new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, ...init }),
  );
}

/** Dispatched natively, not through `fireEvent.wheel`: the chart registers its
 *  wheel listener with `passive: false` so it can cancel, and only a real
 *  `WheelEvent` carries a `defaultPrevented` worth asserting. */
function wheelAt(x: number, y: number, init: WheelEventInit = {}): WheelEvent {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: x, clientY: y, ...init });
  act(() => {
    surface().dispatchEvent(event);
  });
  return event;
}

let layout: ReturnType<typeof stubLayout>;

beforeEach(() => {
  layout = stubLayout();
  /* Returns 0, not a truthy frame id, and that is not a shortcut. Real
     `requestAnimationFrame` hands back the id BEFORE the callback runs, so
     `moveFrame.current` is left at 0 by `flushMove`. A synchronous stub inverts
     that order -- the callback zeroes the ref and then the return value is
     written over it -- and every hover after the first would hit the
     `if (moveFrame.current) return` guard and never flush. */
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  layout.mockRestore();
  vi.unstubAllGlobals();
});

function chart(overrides: Partial<React.ComponentProps<typeof QqChart>> = {}) {
  return (
    <QqChart
      model={model}
      trait="RP_TEST"
      ancestryLabel="Chinese"
      seriesId={allMaf.id}
      projection="quantile"
      selectedId={null}
      onSeriesChange={() => {}}
      onProjectionChange={() => {}}
      {...overrides}
    />
  );
}

function renderChart(overrides: Partial<React.ComponentProps<typeof QqChart>> = {}) {
  const onSelect = vi.fn();
  const onSeriesChange = vi.fn();
  const onProjectionChange = vi.fn();
  const utils = render(chart({ onSelect, onSeriesChange, onProjectionChange, ...overrides }));
  return { onSelect, onSeriesChange, onProjectionChange, ...utils };
}

describe("QqChart hover", () => {
  it("leads with how far outside its own band the rank sits, not with a verdict word", () => {
    /* The verdict alone fires on 82.5-89.9% of marks in this release, and most
       of those misses are under a rendered pixel. The magnitude is the finding. */
    renderChart();
    pointerAt("pointermove", tailXy.x, tailXy.y);
    const card = readout();
    expect(card.textContent).toContain("rank 1");
    expect(card.querySelector('[data-slot="qq-readout-excess"]')!.textContent)
      .toContain(bandExcess(tailPoint).toFixed(4));
    expect(card.textContent).toContain("over its own 95% band");
    expect(card.textContent).toContain("p ≤ 5×10⁻⁸");
  });

  it("picks a rank the cursor is near but not on", () => {
    renderChart();
    pointerAt("pointermove", tailXy.x + 6, tailXy.y - 6);
    expect(readout().textContent).toContain("rank 1");
  });

  it("gives a touch pointer a bigger target than a mouse", () => {
    /* The mark is 2.4 CSS px; a finger is not a cursor, and `pickPoint` already
       takes the radius as a parameter. */
    const { unmount } = renderChart();
    pointerAt("pointermove", tailXy.x + 20, tailXy.y);
    expect(document.querySelector('[data-slot="qq-readout-excess"]')).toBeNull();
    unmount();

    renderChart();
    pointerAt("pointerdown", tailXy.x + 20, tailXy.y, { pointerType: "touch" });
    pointerAt("pointerup", tailXy.x + 20, tailXy.y, { pointerType: "touch" });
    expect(readout().textContent).toContain("rank 1");
  });

  it("does not pick a rank the window has cropped away", () => {
    /* svg #2 is not clipped, so a pick outside the panel drew its hover ring
       on top of the axis, for a mark that is not on screen. */
    renderChart();
    fireEvent.dblClick(surface());
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    pointerAt("pointerup", 700, 300);
    pointerAt("pointermove", tailXy.x, tailXy.y);
    const card = document.querySelector('[data-slot="qq-readout"]');
    expect(card?.querySelector('[data-slot="qq-readout-excess"]')).toBeFalsy();
  });

  it("keeps the tap readout open when the touch pointer is destroyed", () => {
    /* A touch pointer is removed after `pointerup`, so the browser fires
       `pointerout`/`pointerleave` straight afterwards -- which cancelled the
       very frame the tap had queued, and the readout never opened on a phone. */
    renderChart();
    pointerAt("pointerdown", tailXy.x, tailXy.y, { pointerType: "touch" });
    pointerAt("pointerup", tailXy.x, tailXy.y, { pointerType: "touch" });
    pointerAt("pointerout", tailXy.x, tailXy.y, { pointerType: "touch", relatedTarget: null });
    expect(readout().textContent).toContain("rank 1");
  });

  it("names the unsampled stretch when the cursor is in empty space", () => {
    /* The white space in a QQ is not absence and not aggregation: it is ranks
       that were not drawn. The old readout said "No supplied rank in reach." */
    renderChart();
    pointerAt("pointermove", 300, 200);
    const gap = readout().querySelector('[data-slot="qq-readout-gap"]')!;
    expect(gap.textContent).toMatch(/Between sampled ranks [\d,]+ and [\d,]+ · [\d,]+ ranks not drawn/);
  });

  it("changes the cursor to say a rank is clickable", () => {
    renderChart();
    expect(surface().getAttribute("class")).toContain("cursor-crosshair");
    pointerAt("pointermove", tailXy.x, tailXy.y);
    expect(surface().getAttribute("class")).toContain("cursor-pointer");
  });

  it("clears on leave", () => {
    renderChart();
    pointerAt("pointermove", tailXy.x, tailXy.y);
    expect(document.querySelector('[data-slot="qq-readout"]')).not.toBeNull();
    /* `pointerout`, not `pointerleave`: React derives `onPointerLeave` from
       the out/over pair rather than listening for the leave event itself, so a
       dispatched `pointerleave` reaches nothing. A browser fires both. */
    pointerAt("pointerout", tailXy.x, tailXy.y, { relatedTarget: null });
    expect(document.querySelector('[data-slot="qq-readout"]')).toBeNull();
  });
});

describe("QqChart selection", () => {
  it("selects the rank under a click without requiring a pixel-exact hit", () => {
    const { onSelect } = renderChart();
    pointerAt("pointerdown", tailXy.x + 5, tailXy.y + 5);
    pointerAt("pointerup", tailXy.x + 5, tailXy.y + 5);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ rank: 1 }));
  });

  it("does not select when the press turns into a drag", () => {
    const { onSelect } = renderChart();
    pointerAt("pointerdown", tailXy.x, tailXy.y);
    pointerAt("pointermove", tailXy.x + 120, tailXy.y);
    pointerAt("pointerup", tailXy.x + 120, tailXy.y);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("lets a touch drag scroll the page instead of brushing", () => {
    const { container } = renderChart();
    pointerAt("pointerdown", 300, 300, { pointerType: "touch" });
    pointerAt("pointermove", 500, 300, { pointerType: "touch" });
    expect(container.querySelector('[data-layer="brush"]')).toBeNull();
  });

  it("shows the selected rank, its excess and its opaque record id", () => {
    /* NOT a link: `buildAssociationVariantPhewasHref` throws on an association
       id and no route in this release resolves one to a variant. */
    const selected = allMaf.points.find((point) => point.rank === 1)!;
    render(chart({ selectedId: selected.id }));
    const bar = screen.getByRole("region", { name: "Selected rank" });
    expect(bar.textContent).toContain("rank 1");
    expect(bar.textContent).toContain("over its own 95% band");
    expect(bar.textContent).toContain(selected.associationId!);
    expect(within(bar).queryByRole("link")).toBeNull();
  });

  it("draws the selection halo only while the selection is in the window", () => {
    const { container, rerender } = render(chart({ selectedId: allMaf.points[0].id }));
    expect(container.querySelector('[data-layer="selection-halo"]')).not.toBeNull();
    /* Unguarded, a selection scrolled out of view painted a dashed r=12 circle
       on top of the y-axis tick labels. */
    const offscreen = allMaf.points.find((point) => point.rank > 10_000)!;
    rerender(chart({ selectedId: offscreen.id }));
    act(() => {
      fireEvent.dblClick(surface());
    });
    expect(container.querySelector('[data-layer="selection-halo"]')).not.toBeNull();
  });
});

describe("QqChart zoom", () => {
  it("starts on the full range and says so", () => {
    renderChart();
    expect(statusLine()).toContain("full range · observed view");
    expect(screen.getByRole("button", { name: "Full range" })).toBeDisabled();
  });

  it("zooms on a purely HORIZONTAL drag", async () => {
    /* The single most user-visible fix: the old `|dy| < DRAG_THRESHOLD` guard
       made a horizontal drag -- the natural gesture on a QQ, whose interesting
       axis is expected -- a silent no-op. */
    renderChart();
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    pointerAt("pointerup", 700, 300);
    expect(statusLine()).toContain("expected");
    expect(statusLine()).not.toContain("full range");
  });

  it("keeps the observed axis while brushing x, and crops both on shift-drag", () => {
    renderChart();
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 400);
    pointerAt("pointerup", 700, 400);
    const xOnly = statusLine();
    expect(xOnly).toContain("observed 0.00-13.00");

    fireEvent.dblClick(surface());
    pointerAt("pointerdown", 300, 300, { shiftKey: true });
    pointerAt("pointermove", 700, 400, { shiftKey: true });
    pointerAt("pointerup", 700, 400, { shiftKey: true });
    expect(statusLine()).not.toContain("observed 0.00-13.00");
  });

  it("labels the brush in expected quantiles AND in ranks", () => {
    /* "the top 1,204 of 12,153,630" is the form a GWAS reader can act on;
       "expected 5.81-7.39" is not. */
    const { container } = renderChart();
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    const label = container.querySelector('[data-slot="qq-brush-label"]')!;
    expect(label.textContent).toMatch(/expected [\d.]+-[\d.]+ · ranks [\d,]+-[\d,]+ · [\d,]+ marks/);
  });

  it("crops to the top 100 ranks and marks what that hides", async () => {
    renderChart();
    await userEvent.setup().click(screen.getByRole("button", { name: "Top 100 ranks" }));
    expect(statusLine()).toContain("expected");
    expect(statusLine()).toMatch(/ranks outside the expected window/);
  });

  it("offers the band fit, never applies it, and edge-marks what it moves off", async () => {
    const { container } = renderChart();
    const fit = screen.getByRole("button", { name: "Fit to band" });
    expect(fit).toBeEnabled();
    expect(container.querySelector('[data-layer="off-range-markers"]')).toBeNull();
    await userEvent.setup().click(fit);
    expect(container.querySelector('[data-layer="off-range-markers"]')).not.toBeNull();
    expect(statusLine()).toMatch(/▲ \d+ above this range/);
  });

  it("greys the band fit out when there is no empty axis to reclaim", () => {
    render(chart({ model: buildQqModel(qqNullFixtureSource(), SAMPLE_LOOKUP) }));
    expect(screen.getByRole("button", { name: "Fit to band" })).toBeDisabled();
  });

  it("says WHY the band fit is unavailable, accurately, in each case", () => {
    /* "This series' interval already fills the axis" is true of a null trait's
       all-MAF curve and FALSE of a rare-MAF band, where the ceiling is set by
       the genome-wide threshold (7.30) and not by the interval (maxUpperQ is
       1.18 on the [0, 0.005) stratum). One sentence cannot cover both. */
    const { unmount } = render(chart({ seriesId: subThreshold.id }));
    expect(screen.getByRole("button", { name: "Fit to band" }))
      .toHaveAttribute("title", "This series has too few sampled ranks for a fitted window");
    unmount();

    render(chart({ model: buildQqModel(qqNullFixtureSource(), SAMPLE_LOOKUP) }));
    const title = screen.getByRole("button", { name: "Fit to band" }).getAttribute("title") ?? "";
    expect(title).toContain("genome-wide threshold already reach");
    expect(title).toContain("less than a fifth");
  });

  it("states how many ranks the band fit would hide, before it is applied", () => {
    renderChart();
    expect(screen.getByRole("button", { name: "Fit to band" }).getAttribute("title"))
      .toMatch(/\d+ ranks move above the frame/u);
  });

  it("returns to the full range on double click", () => {
    renderChart();
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    pointerAt("pointerup", 700, 300);
    expect(statusLine()).not.toContain("full range");
    fireEvent.dblClick(surface());
    expect(statusLine()).toContain("full range");
  });

  it("ignores a plain wheel so the page keeps scrolling, and zooms x with a modifier", () => {
    renderChart();
    expect(wheelAt(400, 300, { deltaY: -240 }).defaultPrevented).toBe(false);
    expect(statusLine()).toContain("full range");
    expect(wheelAt(400, 300, { deltaY: -240, ctrlKey: true }).defaultPrevented).toBe(true);
    /* x-first, like the Manhattan: the observed range is untouched. */
    expect(statusLine()).toContain("observed 0.00-13.00");
    expect(statusLine()).not.toContain("full range");
  });

  it("keeps the context strip in the plot's own scroll box", () => {
    /* The strip is 900 units wide like the plot. Its own scroller let the two
       disagree about which window was on screen below `md`; no scroller at all
       overflowed the page on a 375px viewport. */
    const { container } = renderChart();
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    pointerAt("pointerup", 700, 300);
    const strip = container.querySelector('[data-slot="qq-context-strip"]')!;
    const region = screen.getByRole("region", { name: /QQ plot for RP_TEST/u });
    expect(region.contains(strip)).toBe(true);
    expect(region.className).toContain("overflow-x-auto");
    /* And it is still AFTER the plot svg, which is the export contract. */
    expect(plotSvg().compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the context strip only once zoomed, and only after the plot", () => {
    /* It is an `<svg>`, and the exporter takes the first one inside the export
       root -- so its position in DOM order is a hard constraint, not a layout
       preference. */
    const { container } = renderChart();
    expect(container.querySelector('[data-slot="qq-context-strip"]')).toBeNull();
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    pointerAt("pointerup", 700, 300);
    const strip = container.querySelector('[data-slot="qq-context-strip"]')!;
    expect(strip).not.toBeNull();
    expect(plotSvg().contains(strip)).toBe(false);
    expect(plotSvg().compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("QqChart keyboard", () => {
  function region() {
    return screen.getByRole("region", { name: /QQ plot for RP_TEST/u });
  }

  it("moves the selection visually left-to-right with arrow keys, and defers the URL write", () => {
    /* `onSelect` reaches the URL, so a held arrow key would otherwise queue one
       RSC round trip per keypress. The mark moves now; the URL follows once the
       reader stops. ArrowRight moves right in expected −log₁₀(p) (towards rank 1),
       matching Shift+Arrow panning and PublicQqCard. */
    const byExpected = [...allMaf.points].sort((left, right) => left.expectedQ - right.expectedQ || right.rank - left.rank);
    const { onSelect, rerender } = renderChart();
    fireEvent.keyDown(region(), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: byExpected[0].id }), { defer: true });

    const mid = byExpected[Math.floor(byExpected.length / 2)];
    const rightNeighbour = byExpected[Math.floor(byExpected.length / 2) + 1];
    const leftNeighbour = byExpected[Math.floor(byExpected.length / 2) - 1];
    onSelect.mockClear();
    rerender(chart({ selectedId: mid.id, onSelect }));

    fireEvent.keyDown(region(), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: rightNeighbour.id }), { defer: true });
    expect(rightNeighbour.expectedQ).toBeGreaterThan(mid.expectedQ);

    fireEvent.keyDown(region(), { key: "ArrowLeft" });
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: leftNeighbour.id }), { defer: true });
    expect(leftNeighbour.expectedQ).toBeLessThan(mid.expectedQ);
  });

  it("does NOT defer a click, a landmark or a table selection", () => {
    const { onSelect } = renderChart();
    pointerAt("pointerdown", tailXy.x, tailXy.y);
    pointerAt("pointerup", tailXy.x, tailXy.y);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ rank: 1 }));
    expect(onSelect.mock.calls[0][1]).toBeUndefined();
  });

  it("zooms the expected axis and resets from the keyboard", () => {
    renderChart();
    fireEvent.keyDown(region(), { key: "+" });
    expect(statusLine()).toContain("observed 0.00-13.00");
    fireEvent.keyDown(region(), { key: "Escape" });
    expect(statusLine()).toContain("full range");
  });

  it("advertises its own shortcuts, and names the series on screen", () => {
    renderChart();
    const label = region().getAttribute("aria-label") ?? "";
    expect(label).toContain("All AF");
    expect(label).toContain("Arrow keys move between sampled ranks");
    expect(label).toContain("zero resets");
  });
});

describe("QqChart series", () => {
  it("draws one series at a time, each against its own null", () => {
    /* Overlaid, ~80% of the marks fused into one rope below expected 3.5 and
       the layers occluded each other mutually at ~70% each way. */
    const { container } = renderChart();
    const drawn = container.querySelectorAll('[data-layer="qq-marks"] circle').length;
    expect(drawn).toBe(allMaf.points.length);
    expect(drawn).toBeLessThan(model.tableRows.length);
  });

  it("reports each series' own material counts on its own button", () => {
    renderChart();
    const buttons = seriesButtons();
    expect(buttons).toHaveLength(model.series.length);
    expect(buttons[0].textContent).toContain("exceed by ≥0.30");
    expect(buttons[4].textContent).toContain("fall short by ≥0.30");
  });

  it("keeps an unsupplied series listed and disabled, and a tiny one selectable", () => {
    renderChart();
    const buttons = seriesButtons();
    expect(buttons[2]).toBeDisabled();
    expect(buttons[2].textContent).toContain("source supplied none");
    expect(buttons[1]).toBeEnabled();
    expect(buttons[1].textContent).toContain("too few for a quantile curve");
  });

  it("asks the workspace to change series rather than owning it", () => {
    const { onSeriesChange } = renderChart();
    fireEvent.click(seriesButtons()[4]);
    expect(onSeriesChange).toHaveBeenCalledWith(conservative.id);
  });

  it("says so in the legend when the panel draws no reference and no band", () => {
    /* A legend that still names an identity line and a shaded interval tells
       the reader the marks sit inside an interval that was never computed. */
    const { container } = render(chart({ seriesId: subThreshold.id }));
    expect(container.textContent).toContain("too few sampled ranks for a quantile curve");
    expect(container.textContent).not.toContain("Identity — expected = observed");
    expect(container.querySelector("svg > desc")!.textContent)
      .toContain("no reference line and no interval are drawn");
  });

  it("suppresses the band, the identity line and the rank axis below the curve threshold", () => {
    const { container } = render(chart({ seriesId: subThreshold.id }));
    expect(container.querySelector('[data-layer="series-confidence-envelope"]')).toBeNull();
    expect(container.querySelector('[data-layer="identity"]')).toBeNull();
    expect(container.querySelector('[data-layer="qq-rank-axis"]')).toBeNull();
    expect(container.querySelector('[data-slot="qq-sub-threshold"]')!.textContent)
      .toContain("too few for a quantile curve");
    /* The marks are still drawn: the records are real, only the apparatus is
       withheld. */
    expect(container.querySelectorAll('[data-layer="qq-marks"] circle')).toHaveLength(
      subThreshold.points.length,
    );
  });

  it("resets the window when the series changes", () => {
    const { rerender } = renderChart();
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    pointerAt("pointerup", 700, 300);
    expect(statusLine()).not.toContain("full range");
    rerender(chart({ seriesId: conservative.id }));
    /* A viewport is base pixels against ONE series' domains; carrying it across
       would leave the reader zoomed to a window that silently became another. */
    expect(statusLine()).toContain("full range");
  });

  it("prints λGC only where it describes what is drawn", () => {
    const { container, rerender } = renderChart();
    const badge = container.querySelector('[data-slot="qq-lambda"]')!;
    expect(badge.textContent).toContain("1.042");
    expect(badge.textContent).toContain("ranks drawn (log-sampled)");
    /* INSIDE the exported svg: λGC is the headline number of a QQ plot, and an
       HTML badge beside the chart does not travel with the download. */
    expect(plotSvg().contains(badge)).toBe(true);

    rerender(chart({ seriesId: conservative.id }));
    const stratumBadge = container.querySelector('[data-slot="qq-lambda"]')!;
    expect(stratumBadge.textContent).toContain("not defined per AF band");
    expect(stratumBadge.textContent).not.toContain("1.042");
  });

  /* The in-SVG badge shows the recomputed figure for EVERY stratum, pooled
     included. It reads `summary` only when the computed value is null, so the
     pooled caveat rides in the summary text rather than replacing the number --
     see `lambdaSummary` in qq-model.ts for why suppression was dropped. */
  it("prints the recomputed lambda with a concise pooled caveat for the pooled stratum", () => {
    const pooled = buildQqModel(qqFixtureSource({ ancestry: "all-mega" }), SAMPLE_LOOKUP);
    const { container } = render(chart({ model: pooled, seriesId: pooled.series[0].id }));
    const badge = container.querySelector('[data-slot="qq-lambda"]')!;
    expect(badge.textContent).toContain("1.042");
    expect(badge.textContent).toContain("pooled");
    expect(badge.textContent).not.toMatch(/METAL/);
  });

  it("keeps the in-SVG lambda line concise when recomputed lambda is null", () => {
    const missing = buildQqModel(
      qqFixtureSource({
        ancestry: "all-mega",
        lambda: { computed: null, reported: 1.035, medianAutosomalPValue: null },
      }),
      SAMPLE_LOOKUP,
    );
    const { container } = render(chart({ model: missing, seriesId: missing.series[0].id }));
    const badge = container.querySelector('[data-slot="qq-lambda"]')!;
    expect(badge.textContent).toContain("Autosomal λGC not supplied");
    expect(badge.textContent).toContain("pooled");
    expect(badge.textContent).not.toContain("already corrected for genomic inflation");
    expect(badge.textContent!.length).toBeLessThan(120);
  });
});

describe("QqChart projection", () => {
  it("asks the workspace to switch, and redraws the reference as a zero rule", () => {
    const { onProjectionChange, rerender, container } = renderChart();
    fireEvent.click(screen.getByRole("button", { name: "Deviation" }));
    expect(onProjectionChange).toHaveBeenCalledWith("deviation");

    rerender(chart({ projection: "deviation" }));
    const identity = container.querySelector('[data-layer="identity"]')!;
    /* Horizontal by construction, where the quantile identity line's rendered
       angle swings 13° to 33° between two traits in the same release. */
    expect(identity.getAttribute("y1")).toBe(identity.getAttribute("y2"));
    expect(statusLine()).toContain("deviation view");
    expect(container.textContent).toContain("Observed − expected −log₁₀(p)");
  });

  it("draws the genome-wide threshold as the sloping line it actually is", () => {
    const { container } = render(chart({ projection: "deviation" }));
    const threshold = container.querySelector('[data-layer="genome-wide-threshold"]')!;
    expect(threshold.getAttribute("y1")).not.toBe(threshold.getAttribute("y2"));
  });

  it("puts the threshold label ON the sloping line, not in the corner", () => {
    /* Pinned at `frame.left + 6` with a y read off an endpoint that the zoom
       can push far outside the panel, the label sat up to 647 CSS px from the
       line horizontally and 77 px above it vertically -- while naming the
       genome-wide significance level. */
    const { container } = render(chart({ projection: "deviation" }));
    const threshold = container.querySelector('[data-layer="genome-wide-threshold"]')!;
    const label = [...container.querySelectorAll("text")].find(
      (node) => node.textContent === "p ≤ 5×10⁻⁸",
    )!;
    const x1 = Number(threshold.getAttribute("x1"));
    const y1 = Number(threshold.getAttribute("y1"));
    const x2 = Number(threshold.getAttribute("x2"));
    const y2 = Number(threshold.getAttribute("y2"));
    const labelX = Number(label.getAttribute("x"));
    const labelY = Number(label.getAttribute("y"));
    const lineY = y1 + ((labelX - x1) / (x2 - x1)) * (y2 - y1);
    expect(Math.abs(labelY - (lineY - 5))).toBeLessThan(1);
    expect(labelX).toBeGreaterThanOrEqual(frame.left);
    expect(labelX).toBeLessThanOrEqual(frame.right);
  });

  it("names the projection in the title the exported image paints", () => {
    const { container, rerender } = renderChart();
    expect(container.querySelector("svg > title")!.textContent).toContain("observed quantiles");
    rerender(chart({ projection: "deviation" }));
    expect(container.querySelector("svg > title")!.textContent).toContain("deviation from expected");
  });
});

describe("QqChart landmarks", () => {
  it("lists the findings, selects one on activation, and zooms to it from full range", () => {
    const { onSelect } = renderChart();
    const chips = within(screen.getByLabelText("QQ landmarks")).getAllByRole("button");
    expect(chips[0].textContent).toContain("Strongest observed");
    expect(statusLine()).toContain("full range");
    fireEvent.click(chips[0]);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ rank: 1 }));
    expect(statusLine()).not.toContain("full range");
  });

  it("centres and zooms the view when 'Centre the view on this rank' is clicked", () => {
    const mid = allMaf.points[Math.floor(allMaf.points.length / 2)];
    render(chart({ selectedId: mid.id }));
    expect(statusLine()).toContain("full range");
    fireEvent.click(screen.getByRole("button", { name: "Center the view on this rank" }));
    expect(statusLine()).not.toContain("full range");

    /* Re-centres even when already zoomed with the rank near an edge inside the viewport. */
    const midX = xOfExpected(scale, mid.expectedQ);
    fireEvent.dblClick(surface());
    pointerAt("pointerdown", Math.max(frame.left + 4, midX - 20), 200);
    pointerAt("pointermove", Math.min(frame.right - 4, midX + 360), 200);
    pointerAt("pointerup", Math.min(frame.right - 4, midX + 360), 200);
    const beforeCentre = statusLine();
    fireEvent.click(screen.getByRole("button", { name: "Center the view on this rank" }));
    expect(statusLine()).not.toBe(beforeCentre);
  });

  it("prints the absences as findings rather than greying out chips", () => {
    render(chart({ model: buildQqModel(qqNullFixtureSource(), SAMPLE_LOOKUP) }));
    const panel = screen.getByLabelText("QQ landmarks");
    expect(within(panel).getAllByRole("button")).toHaveLength(1);
    expect(panel.textContent).toContain("No sampled rank in this series exceeds its own interval");
    expect(panel.textContent).toContain("No sampled rank in this series reaches p ≤ 5×10⁻⁸");
  });
});

describe("QqChart counting invariant", () => {
  it("never puts a raw envelope tally on screen", () => {
    /* On a trait with no genome-wide locus, 302 of 345 all-MAF ranks fall below
       their own band. Any surface that counts those at rest is lying before the
       reader touches it -- so every count uses the 0.30 material threshold. */
    const rawOutside = allMaf.points.filter((point) => bandExcess(point) !== 0).length;
    const material = allMaf.stats.aboveMaterial;
    expect(rawOutside).toBeGreaterThan(material);
    renderChart();
    expect(statusLine()).toContain(`${material} of ${allMaf.points.length} ranks in view exceed this band`);
    expect(statusLine()).not.toContain(`${rawOutside} of`);
  });
});

describe("QqChart export surface", () => {
  it("keeps the plot svg first, at the frame viewBox, with the marks INSIDE it", () => {
    const { container } = renderChart();
    /* Both image exports do `root.querySelector("svg")` and `preflightSvgExport`
       asserts that svg's viewBox against the declared render metadata, so zoom
       must transform coordinates and never the viewBox. */
    const plot = plotSvg();
    expect(plot.getAttribute("viewBox")).toBe(`0 0 ${frame.width} ${frame.height}`);
    expect(plot.getAttribute("data-export-exclude")).toBeNull();
    /* Exactly one overlay, and it is excluded from the export. The plot svg
       also contains a NESTED svg -- that is the clip, and it must NOT be
       export-excluded, because a `clip-path="url(#...)"` attribute is stripped
       by `sanitizeSvg` (it rejects any value containing `url(`) and the marks
       would then paint over the y-axis labels in the downloaded file. */
    expect(container.querySelectorAll("[data-export-exclude]")).toHaveLength(1);
    const nested = plot.querySelector("svg");
    expect(nested).toBeInTheDocument();
    expect(nested!.getAttribute("data-export-exclude")).toBeNull();

    /* A nested svg establishes its own viewport AND its own scale: if its
       width/height ever disagree with its viewBox extents it silently rescales
       and offsets every mark relative to axes drawn in the OUTER svg -- on
       screen and in the download alike, with nothing throwing. */
    for (const child of plot.querySelectorAll("svg")) {
      const box = child.getAttribute("viewBox")!.split(/\s+/u).map(Number);
      expect(Number(child.getAttribute("width"))).toBe(box[2]);
      expect(Number(child.getAttribute("height"))).toBe(box[3]);
    }

    /* `"qq"` is in `VECTOR_EXPORT_FAMILIES` and `renderVectorSvg` throws for
       anything outside it, so moving the marks to a canvas the way the
       Manhattan did would make "Chart SVG" emit axes with no data -- silently,
       because nothing else asserts the export has points in it. */
    expect(container.querySelector("canvas")).toBeNull();
    expect(plot.querySelectorAll('[data-layer="qq-marks"] circle')).toHaveLength(allMaf.points.length);
  });

  it("carries a <title> the exporter can read as the image's headline", () => {
    /* `svg-export.ts` reads `:scope > title`; nested under a <g> it would
       fabricate a generic label instead. */
    const { container } = renderChart();
    const title = container.querySelector("svg > title")!;
    expect(title.parentElement).toBe(plotSvg());
    expect(title.textContent).toContain("All AF");
  });

  it("draws the reference AFTER the marks", () => {
    /* The identity line used to be emitted before the mark layer, so 345 marks
       painted over the one thing the reader measures against -- while the
       comment above it claimed the opposite. */
    const { container } = renderChart();
    const marks = container.querySelector('[data-layer="qq-marks"]')!;
    const identity = container.querySelector('[data-layer="identity"]')!;
    expect(marks.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the edge markers OUTSIDE the clip that would halve them", async () => {
    const { container } = renderChart();
    await userEvent.setup().click(screen.getByRole("button", { name: "Fit to band" }));
    const markers = container.querySelector('[data-layer="off-range-markers"]')!;
    const clip = plotSvg().querySelector("svg")!;
    expect(clip.contains(markers)).toBe(false);
  });

  it("spaces the edge markers so they cannot fuse into one bar", async () => {
    /* A marker is 9 units wide and the ranks a y crop hides cluster at the
       dense end of the log axis, so 24 of them ran together into a filled red
       region that read as a range rather than as n excluded ranks. */
    const { container } = renderChart();
    await userEvent.setup().click(screen.getByRole("button", { name: "Fit to band" }));
    const xs = [...container.querySelectorAll('[data-layer="off-range-markers"] path')]
      .map((node) => Number(node.getAttribute("d")!.match(/^M([\-\d.]+)/u)![1]))
      .sort((left, right) => left - right);
    expect(xs.length).toBeGreaterThan(1);
    for (let index = 1; index < xs.length; index += 1) {
      expect(xs[index] - xs[index - 1]).toBeGreaterThanOrEqual(12);
    }
    /* The COUNT is the quantity, and it reports every excluded rank even when
       the glyphs collapse: the marks only have to say where. */
    expect(statusLine()).toMatch(/▲ \d+ above this range/);
    const above = Number(statusLine().match(/▲ (\d+) above/)![1]);
    expect(above).toBeGreaterThanOrEqual(xs.length);
  });

  it("paints the WHOLE frame white, not only the panel", () => {
    renderChart();
    /* The exported SVG has no page behind it: with only the panel filled, every
       tick label, both axis titles and the λ line -- all near-black
       `currentColor` -- vanished on any ground that was not white. */
    const first = plotSvg().querySelector("rect")!;
    expect(first.getAttribute("width")).toBe(String(frame.width));
    expect(first.getAttribute("height")).toBe(String(frame.height));
    expect(first.getAttribute("fill")).toBe("#ffffff");
  });

  it("keeps the identity label inside the frame when the window is cropped", async () => {
    /* Unclamped, the label is anchored to the identity line's endpoint, which a
       tail crop pushes outside the panel: measured at x = 641 against a right
       edge of 552 in the old frame, leaving roughly a tenth of the string. */
    const { container } = renderChart();
    await userEvent.setup().click(screen.getByRole("button", { name: "Top 100 ranks" }));
    const label = [...container.querySelectorAll("text")].find(
      (node) => node.textContent === "expected = observed",
    )!;
    const x = Number(label.getAttribute("x"));
    expect(x).toBeGreaterThanOrEqual(frame.left);
    expect(x).toBeLessThanOrEqual(frame.right);
  });

  it("keeps the crosshair and the brush out of the exported svg", () => {
    const { container } = renderChart();
    pointerAt("pointermove", 300, 300);
    expect(container.querySelector('[data-layer="crosshair"]')).toBeInTheDocument();
    expect(plotSvg().querySelector('[data-layer="crosshair"]')).toBeNull();

    pointerAt("pointerdown", 150, 150);
    pointerAt("pointermove", 400, 400);
    expect(container.querySelector('[data-layer="brush"]')).toBeInTheDocument();
    expect(plotSvg().querySelector('[data-layer="brush"]')).toBeNull();
    /* Still the plot, still the declared frame, mid-gesture. */
    expect(plotSvg().getAttribute("viewBox")).toBe(`0 0 ${frame.width} ${frame.height}`);
  });

  it("keeps the plot svg first once zoomed, viewBox unchanged", async () => {
    const { container } = renderChart();
    const before = container.querySelectorAll("svg").length;
    await userEvent.setup().click(screen.getByRole("button", { name: "Zoom in" }));
    /* Zoom transforms coordinates. The one svg it may ADD is the context
       strip, which is mounted only while zoomed and only after the plot. */
    expect(container.querySelectorAll("svg")).toHaveLength(before + 1);
    expect(container.querySelectorAll("svg")[0]).toBe(plotSvg());
    expect(plotSvg().getAttribute("viewBox")).toBe(`0 0 ${frame.width} ${frame.height}`);
    expect(plotSvg().querySelector('[data-layer="qq-marks"]')).toBeInTheDocument();
  });

  it("draws only the ranks inside the window once zoomed", async () => {
    /* Not merely a DOM-size win. `sanitizeSvg` strips `clip-path` from the
       export clone, so anything rendered outside the frame lands in the
       downloaded file on top of the axis labels. Filtering at the source means
       the file is correct even if the clip is lost. */
    const { container } = renderChart();
    const all = container.querySelectorAll('[data-layer="qq-marks"] circle').length;
    await userEvent.setup().click(screen.getByRole("button", { name: "Top 100 ranks" }));
    const zoomed = container.querySelectorAll('[data-layer="qq-marks"] circle').length;
    expect(zoomed).toBeGreaterThan(0);
    expect(zoomed).toBeLessThan(all);
  });

  it("contains no icon svg anywhere above the plot", () => {
    /* Every `lucide-react` icon renders an `<svg>`, and the exporter takes the
       FIRST one inside the export root. */
    const { container } = renderChart();
    expect(container.querySelectorAll("svg")[0]).toBe(plotSvg());
  });
});

describe("QqChart regressions and accessibility", () => {
  it("cancels an active press or brush on pointercancel without selecting or zooming", () => {
    const { onSelect, container } = renderChart();
    pointerAt("pointerdown", tailXy.x, tailXy.y);
    pointerAt("pointercancel", tailXy.x, tailXy.y);
    expect(onSelect).not.toHaveBeenCalled();
    expect(statusLine()).toContain("full range");

    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    expect(container.querySelector('[data-layer="brush"]')).not.toBeNull();
    pointerAt("pointercancel", 700, 300);
    expect(container.querySelector('[data-layer="brush"]')).toBeNull();
    expect(statusLine()).toContain("full range");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("clears touch hover state when series, projection, trait, or ancestry changes", () => {
    const { rerender } = renderChart();
    pointerAt("pointerdown", tailXy.x, tailXy.y, { pointerType: "touch" });
    pointerAt("pointerup", tailXy.x, tailXy.y, { pointerType: "touch" });
    expect(readout().textContent).toContain("rank 1");

    rerender(chart({ projection: "deviation" }));
    expect(document.querySelector('[data-slot="qq-readout"]')).toBeNull();

    pointerAt("pointerdown", 300, 200, { pointerType: "touch" });
    pointerAt("pointerup", 300, 200, { pointerType: "touch" });
    expect(document.querySelector('[data-slot="qq-readout"]')).not.toBeNull();

    rerender(chart({ projection: "deviation", seriesId: conservative.id }));
    expect(document.querySelector('[data-slot="qq-readout"]')).toBeNull();

    pointerAt("pointerdown", 300, 200, { pointerType: "touch" });
    pointerAt("pointerup", 300, 200, { pointerType: "touch" });
    expect(document.querySelector('[data-slot="qq-readout"]')).not.toBeNull();

    rerender(chart({ projection: "deviation", seriesId: conservative.id, trait: "RP_OTHER" }));
    expect(document.querySelector('[data-slot="qq-readout"]')).toBeNull();
  });

  it("omits the deviation-mode threshold line and label when zoomed away from it", () => {
    const { container } = render(chart({ projection: "deviation" }));
    expect(container.querySelector('[data-layer="genome-wide-threshold"]')).not.toBeNull();
    expect([...container.querySelectorAll("text")].some((node) => node.textContent === "p ≤ 5×10⁻⁸")).toBe(true);

    // Zoom into the bottom-left (low expected, low deviation), far from observed = 7.301.
    pointerAt("pointerdown", frame.left + 10, frame.bottom - 120, { shiftKey: true });
    pointerAt("pointermove", frame.left + 250, frame.bottom - 10, { shiftKey: true });
    pointerAt("pointerup", frame.left + 250, frame.bottom - 10, { shiftKey: true });

    expect(container.querySelector('[data-layer="genome-wide-threshold"]')).toBeNull();
    expect([...container.querySelectorAll("text")].some((node) => node.textContent === "p ≤ 5×10⁻⁸")).toBe(false);
  });

  it("gates the genome-wide threshold on series.curve even when a sub-threshold series exceeds 7.301", () => {
    const base = qqFixtureSource();
    const highSub = {
      ...base,
      strata: base.strata.map((stratum, stratumIndex) =>
        stratumIndex === 0
          ? {
              ...stratum,
              points: stratum.points.map((point, index) =>
                index === 0 ? { ...point, observedQ: 12, pval: 1e-12 } : point,
              ),
            }
          : stratum,
      ),
    };
    const highModel = buildQqModel(highSub, SAMPLE_LOOKUP);
    for (const projection of ["quantile", "deviation"] as const) {
      const { container, unmount } = render(
        chart({ model: highModel, seriesId: highModel.series[1].id, projection }),
      );
      expect(highModel.series[1].curve).toBe(false);
      expect(container.querySelector('[data-layer="genome-wide-threshold"]')).toBeNull();
      expect([...container.querySelectorAll("text")].some((node) => node.textContent === "p ≤ 5×10⁻⁸")).toBe(false);
      unmount();
    }
  });

  it("describes shift-drag panning while zoomed and exposes QQ landmarks as a group", () => {
    render(chart({ selectedId: allMaf.points[0].id }));
    expect(screen.getByText(/shift-drag for a box \(or to pan while zoomed\)/i)).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "QQ landmarks" })).toBeInTheDocument();
  });

  it("passes axe-core accessibility checks", async () => {
    const { container } = render(chart({ selectedId: allMaf.points[0].id }));
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });

  it("formats underflowed p-values as bounded floor text in QqReadout", () => {
    const base = qqFixtureSource();
    const floorSource = {
      ...base,
      overall: {
        ...base.overall,
        points: base.overall.points.map((point, index) =>
          index === 0 ? { ...point, pval: 0, observedQ: 323 } : point,
        ),
      },
    };
    const floorModel = buildQqModel(floorSource, SAMPLE_LOOKUP);
    const floorSeries = floorModel.series[0];
    const floorScale = qqScale(floorModel.frame, floorSeries, "quantile");
    const floorPoint = floorSeries.points.find((point) => point.rank === 1)!;
    render(chart({ model: floorModel, seriesId: floorSeries.id }));
    pointerAt("pointermove", xOfExpected(floorScale, floorPoint.expectedQ), yOfValue(floorScale, floorPoint.observedQ));
    const card = readout();
    expect(card.textContent).toContain("<");
    expect(card.textContent).toContain("1e−308");
    expect(card.textContent).not.toContain("0.00e+0");
  });

  it("ignores pointerdown outside the plot panel, clamps brush coordinates, and rejects clicking cropped points", () => {
    const { container, onSelect } = renderChart();
    // Gutter click left of frame.left and above frame.top must neither select nor start a brush.
    pointerAt("pointerdown", frame.left - 30, frame.top - 20);
    pointerAt("pointermove", frame.left + 200, frame.top + 200);
    expect(container.querySelector('[data-layer="brush"]')).toBeNull();
    pointerAt("pointerup", frame.left + 200, frame.top + 200);
    expect(statusLine()).toContain("full range");
    expect(onSelect).not.toHaveBeenCalled();

    // Dragging a brush past the panel boundaries clamps the brush rect to [frame.left, frame.right] x [frame.top, frame.bottom].
    pointerAt("pointerdown", 300, 300, { shiftKey: true });
    pointerAt("pointermove", frame.right + 100, frame.bottom + 100, { shiftKey: true });
    const brushRect = container.querySelector('[data-layer="brush"] rect')!;
    const bx = Number(brushRect.getAttribute("x"));
    const by = Number(brushRect.getAttribute("y"));
    const bw = Number(brushRect.getAttribute("width"));
    const bh = Number(brushRect.getAttribute("height"));
    expect(bx).toBeGreaterThanOrEqual(frame.left);
    expect(bx + bw).toBeLessThanOrEqual(frame.right);
    expect(by).toBeGreaterThanOrEqual(frame.top);
    expect(by + bh).toBeLessThanOrEqual(frame.bottom);
    pointerAt("pointercancel", frame.right + 100, frame.bottom + 100);

    // Zoom into an x-range that crops out rank 1 (tailXy.x), then click right at the frame's right edge
    // where a cropped point lies within PICK_RADIUS in projected space: endGesture must NOT select it.
    const croppedEdgeX = tailXy.x - 4;
    pointerAt("pointerdown", frame.left + 20, 300);
    pointerAt("pointermove", croppedEdgeX, 300);
    pointerAt("pointerup", croppedEdgeX, 300);
    onSelect.mockClear();
    pointerAt("pointerdown", frame.right - 1, tailXy.y);
    pointerAt("pointerup", frame.right - 1, tailXy.y);
    for (const [picked] of onSelect.mock.calls) {
      expect(picked.rank).not.toBe(1);
    }
  });

  it("reports live threshold visibility changes via onThresholdDrawnChange when zoomed away from the threshold", () => {
    const onThresholdDrawnChange = vi.fn();
    render(chart({ projection: "deviation", onThresholdDrawnChange }));
    expect(onThresholdDrawnChange).toHaveBeenLastCalledWith(true);

    pointerAt("pointerdown", frame.left + 10, frame.bottom - 120, { shiftKey: true });
    pointerAt("pointermove", frame.left + 250, frame.bottom - 10, { shiftKey: true });
    pointerAt("pointerup", frame.left + 250, frame.bottom - 10, { shiftKey: true });
    expect(onThresholdDrawnChange).toHaveBeenLastCalledWith(false);

    fireEvent.dblClick(surface());
    expect(onThresholdDrawnChange).toHaveBeenLastCalledWith(true);
  });

  it("hides the identity label when zoomed away from the identity line and clamps deviation threshold y", () => {
    const { container, rerender } = renderChart();
    expect([...container.querySelectorAll("text")].some((node) => node.textContent === "expected = observed")).toBe(true);

    /* Box-zoom into the upper-left corner well above y = x (observed >> expected). */
    pointerAt("pointerdown", frame.left + 20, frame.top + 10, { shiftKey: true });
    pointerAt("pointermove", frame.left + 260, frame.top + 160, { shiftKey: true });
    pointerAt("pointerup", frame.left + 260, frame.top + 160, { shiftKey: true });
    expect([...container.querySelectorAll("text")].some((node) => node.textContent === "expected = observed")).toBe(false);

    /* In deviation mode, zooming strictly above y = 0 also hides the zero-rule label. */
    rerender(chart({ projection: "deviation" }));
    const devScale = qqScale(frame, allMaf, "deviation");
    const zeroY = yOfValue(devScale, 0);
    pointerAt("pointerdown", frame.left + 20, frame.top + 10, { shiftKey: true });
    pointerAt("pointermove", frame.right - 20, Math.max(frame.top + 40, zeroY - 40), { shiftKey: true });
    pointerAt("pointerup", frame.right - 20, Math.max(frame.top + 40, zeroY - 40), { shiftKey: true });
    expect([...container.querySelectorAll("text")].some((node) => node.textContent === "expected = observed")).toBe(false);

    /* Corner-crop the sloping deviation threshold near the bottom-left corner:
       the label must remain rendered and vertically clamped inside the plot frame. */
    fireEvent.dblClick(surface());
    const cornerX = xOfExpected(devScale, 3.0);
    const cornerY = yOfValue(devScale, -Math.log10(5e-8) - 3.0);
    pointerAt("pointerdown", cornerX - 2, cornerY - 120, { shiftKey: true });
    pointerAt("pointermove", cornerX + 60, cornerY + 2, { shiftKey: true });
    pointerAt("pointerup", cornerX + 60, cornerY + 2, { shiftKey: true });
    const thresholdLabel = [...container.querySelectorAll("text")].find(
      (node) => node.textContent === "p ≤ 5×10⁻⁸",
    );
    expect(thresholdLabel).toBeDefined();
    const labelY = Number(thresholdLabel!.getAttribute("y"));
    expect(labelY).toBeGreaterThanOrEqual(frame.top + 12);
    expect(labelY).toBeLessThanOrEqual(frame.bottom - 4);
  });

  it("adds white halos, explicit fontFamily, neutral below-range colour, crosshair cursor, and AA selected chrome", () => {
    render(chart({ selectedId: allMaf.points[0].id }));
    for (const node of plotSvg().querySelectorAll("text")) {
      expect(node.getAttribute("font-family")).toBeTruthy();
    }
    const idLabel = [...plotSvg().querySelectorAll("text")].find((node) => node.textContent === "expected = observed")!;
    const threshLabel = [...plotSvg().querySelectorAll("text")].find((node) => node.textContent === "p ≤ 5×10⁻⁸")!;
    for (const label of [idLabel, threshLabel]) {
      expect(label.getAttribute("paint-order")).toBe("stroke");
      expect(label.getAttribute("stroke")).toBe("#ffffff");
    }

    /* Selected series card and selected landmark chip avoid low-contrast muted-foreground on bg-muted. */
    const selectedSeriesBtn = seriesButtons().find((button) => button.getAttribute("aria-pressed") === "true")!;
    expect(selectedSeriesBtn.querySelector(".text-muted-foreground")).toBeNull();
    const selectedLandmark = within(screen.getByLabelText("QQ landmarks"))
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-pressed") === "true")!;
    expect(selectedLandmark.querySelector(".text-muted-foreground")).toBeNull();

    /* Shift-drag into the upper tail so points fall below the viewport:
       cursor stays crosshair (not grab) and ▼ below count uses neutral slate #475569 with halo. */
    pointerAt("pointerdown", frame.left + 20, frame.top + 10, { shiftKey: true });
    pointerAt("pointermove", frame.right - 20, frame.top + 220, { shiftKey: true });
    pointerAt("pointerup", frame.right - 20, frame.top + 220, { shiftKey: true });
    expect(surface().getAttribute("class")).toContain("cursor-crosshair");
    expect(surface().getAttribute("class")).not.toContain("cursor-grab");

    const belowLabel = [...plotSvg().querySelectorAll("text")].find(
      (node) => node.textContent?.includes("below this range"),
    )!;
    expect(belowLabel.getAttribute("fill")).toBe("#475569");
    expect(belowLabel.getAttribute("paint-order")).toBe("stroke");
    expect(belowLabel.getAttribute("stroke")).toBe("#ffffff");
  });

  it("commits brush zoom safely when pointermove and pointerup fire in the same tick", () => {
    renderChart();
    act(() => {
      surface().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 300, clientY: 300, pointerId: 1 }));
      surface().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, clientX: 700, clientY: 300, pointerId: 1 }));
      surface().dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, clientX: 700, clientY: 300, pointerId: 1 }));
    });
    expect(statusLine()).not.toContain("full range");
    expect(statusLine()).toContain("expected");
  });

  it("caches the surface bounding rect across pointermove sweeps instead of measuring on every move", () => {
    renderChart();
    layout.mockClear();
    pointerAt("pointerover", 200, 200);
    for (let step = 0; step < 12; step += 1) {
      pointerAt("pointermove", 200 + step * 25, 200 + step * 10);
    }
    expect(layout.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("defers onViewportChange during active shift-pan drags and emits the final window on pointerup", () => {
    const onViewportChange = vi.fn();
    renderChart({ onViewportChange });
    // First zoom in so shift-drag enters pan mode.
    pointerAt("pointerdown", 300, 300);
    pointerAt("pointermove", 700, 300);
    pointerAt("pointerup", 700, 300);
    onViewportChange.mockClear();

    pointerAt("pointerdown", 500, 300, { shiftKey: true });
    pointerAt("pointermove", 460, 300, { shiftKey: true });
    pointerAt("pointermove", 420, 300, { shiftKey: true });
    pointerAt("pointermove", 380, 300, { shiftKey: true });
    expect(onViewportChange).not.toHaveBeenCalled();

    pointerAt("pointerup", 380, 300, { shiftKey: true });
    expect(onViewportChange).toHaveBeenCalledTimes(1);
    expect(onViewportChange.mock.calls[0][0]).toContain("expected");
  });
});
