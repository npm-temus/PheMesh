import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { MAX_REGION_SPAN } from "@/lib/constants";
import { chromosomeLengths } from "@/lib/genomics/genome-build";
import { MIN_REGION_SPAN } from "@/lib/genomics/region-window";
import type { RegionalPlotProps } from "@/features/regional-page/regional-plot";
import type { LdStatus } from "@/features/regional-page/use-region-data";
import { P_UNDERFLOW } from "@/features/variant-page/format";
import { announceVisualizationExport } from "@/features/visualizations-next/export/download-client";
import { buildMiami } from "./model";
import { comparisonFixture, sourceFixture, stat } from "./test-fixtures";
import { parseComparisonView } from "./state";
import { MiamiPlot } from "./miami-plot";
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const regionalPlotMounts = vi.hoisted(() => ({ count: 0 }));
const ldRetry = vi.hoisted(() => vi.fn());
const ldSpy = vi.hoisted(() =>
  vi.fn((...args: unknown[]): { ld: ReadonlyMap<string, number> | null; status: LdStatus; offscreen: boolean; retry: () => void } => {
    void args;
    return { ld: null, status: { state: "idle" }, offscreen: false, retry: ldRetry };
  }),
);
vi.mock("next/navigation", () => ({ usePathname: () => "/datasets/clsa/compare/t", useRouter: () => navigation }));
vi.mock("@/features/regional-page/use-region-data", () => ({ FETCH_DEBOUNCE_MS: 10, useRegionContext: () => ({ context: null, failed: false, authExpired: false }), useRegionLd: ldSpy }));
vi.mock("@/features/regional-page/regional-plot", () => ({
  RegionalPlot: (props: RegionalPlotProps) => {
    useEffect(() => { regionalPlotMounts.count += 1; }, []);
    return <div data-testid={props.title} data-selected={props.selectedKey} data-q-ceiling={props.qCeiling} data-loading={String(props.loading)} data-rows-failed={String(Boolean(props.rowsFailed))}>{props.title}</div>;
  },
}));
import { ComparisonExplorer } from "./explorer";
const initialView = { selected: null, reference: null, populations: ["ALL", "ALL"] as const, page: 1, order: "position" as const };
beforeEach(() => { regionalPlotMounts.count = 0; ldRetry.mockClear(); ldSpy.mockReset().mockImplementation((...args: unknown[]) => { void args; return { ld: null, status: { state: "idle" as const }, offscreen: false, retry: ldRetry }; }); navigation.push.mockClear(); navigation.replace.mockClear(); vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {}))); });
afterEach(() => vi.unstubAllGlobals());
function mount(mode: "region" | "miami" = "region", initial = comparisonFixture(mode)) {
  return render(<DatasetProvider><ComparisonExplorer initial={initial} initialView={initialView} expectedSnapshot={null} invalidView={false} /></DatasetProvider>);
}
describe("paired comparison explorer", () => {
  it("selects the same full variant in both panels and copies both identities without history writes", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    mount();
    const push = vi.spyOn(history, "pushState"), replace = vi.spyOn(history, "replaceState");
    const variantButton = screen.getByRole("button", { name: "1:1100:A:G" });
    expect(variantButton).toHaveAttribute("aria-pressed", "false");
    expect(variantButton.closest("tr")).not.toHaveAttribute("aria-selected");
    fireEvent.click(variantButton);
    expect(variantButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("Trait · Group A")).toHaveAttribute("data-selected", "1100:A:G");
    expect(screen.getByTestId("Trait · Group B")).toHaveAttribute("data-selected", "1100:A:G");
    expect(screen.getByTestId("Trait · Group A")).toHaveAttribute("data-q-ceiling", "10");
    fireEvent.click(screen.getByRole("button", { name: "Use selected variant as LD reference" }));
    fireEvent.change(screen.getByRole("combobox", { name: "LD population for Group B" }), { target: { value: "EUR" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const url = new URL(writeText.mock.calls[0][0]);
    expect(url.pathname).toContain("/datasets/clsa/compare/t/");
    expect(url.searchParams.get("left")).toBe("group-a"); expect(url.searchParams.get("right")).toBe("group-b");
    expect(parseComparisonView(url.searchParams, "1")).toMatchObject({ expectedSnapshot: "snapshot-pair", view: { selected: "1:1100:A:G", reference: "1:1100:A:G", populations: ["ALL", "EUR"] } });
    expect(push).not.toHaveBeenCalled(); expect(replace).not.toHaveBeenCalled();
  });
  it("keeps RegionalPair mounted with a loading indicator and refuses snapshotless copy during a pending pan", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    mount();
    expect(regionalPlotMounts.count).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Pan right" }));
    expect(screen.getByText("Loading both groups for this window…")).toBeInTheDocument();
    expect(screen.getByTestId("Trait · Group A")).toHaveAttribute("data-loading", "true");
    expect(regionalPlotMounts.count).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    expect(screen.getByText(/This view could not be shared/)).toBeInTheDocument();
    expect(writeText).not.toHaveBeenCalled();
  });
  it("groups shared region controls and disables pan/zoom buttons at chromosome and span bounds", () => {
    const atStartMin = comparisonFixture("region");
    atStartMin.query = { ...atStartMin.query, window: { chrom: "1", start: 1, end: MIN_REGION_SPAN } };
    const { unmount } = mount("region", atStartMin);
    const controls = screen.getByRole("group", { name: "Shared region controls" });
    expect(within(controls).getByRole("button", { name: "Pan left" })).toBeDisabled();
    expect(within(controls).getByRole("button", { name: "Zoom in" })).toBeDisabled();
    expect(within(controls).getByRole("button", { name: "Zoom out" })).toBeEnabled();
    expect(within(controls).getByRole("button", { name: "Pan right" })).toBeEnabled();
    unmount();

    const chr1Length = chromosomeLengths("GRCh38")["1"];
    const atEndMax = comparisonFixture("region");
    atEndMax.query = { ...atEndMax.query, window: { chrom: "1", start: chr1Length - MAX_REGION_SPAN + 1, end: chr1Length } };
    mount("region", atEndMax);
    const endControls = screen.getByRole("group", { name: "Shared region controls" });
    expect(within(endControls).getByRole("button", { name: "Pan left" })).toBeEnabled();
    expect(within(endControls).getByRole("button", { name: "Zoom in" })).toBeEnabled();
    expect(within(endControls).getByRole("button", { name: "Zoom out" })).toBeDisabled();
    expect(within(endControls).getByRole("button", { name: "Pan right" })).toBeDisabled();
  });
  it("uses trait-specific export filenames and isolates export live announcements from CopyCurrentView", async () => {
    const createObjectURL = vi.fn(() => "blob:comparison");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const clicked: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { clicked.push(this.download); };
    vi.stubGlobal("fetch", vi.fn(async () => new Response("col\n1\n", { status: 200, headers: { "Content-Type": "text/csv" } })));
    try {
      const { container } = mount("region");
      const copyButton = screen.getByRole("button", { name: "Copy current view" });
      const copyStatus = copyButton.parentElement!.querySelector('[role="status"]')!;
      const liveRegion = container.querySelector<HTMLElement>("[data-visualization-export-live-region]");
      expect(liveRegion).not.toBeNull();
      announceVisualizationExport("Export ready: test.", document);
      expect(liveRegion!.dataset.exportMessage).toBe("Export ready: test.");
      await waitFor(() => expect(liveRegion!.textContent).toBe("Export ready: test."));
      expect(copyStatus.textContent).toBe("");

      fireEvent.click(screen.getByRole("button", { name: "Download comparison" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Joined supplied rows · CSV" }));
      await waitFor(() => expect(clicked).toEqual(["t-region-comparison.csv"]));
      expect(copyStatus.textContent).toBe("");
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
    }
  });
  it("uses valid column and colgroup scopes on all ComparisonTable headers", () => {
    mount("region");
    const table = screen.getByRole("table", { name: "Associations by analysis group" });
    const headers = table.querySelectorAll("th");
    expect(headers.length).toBeGreaterThan(0);
    for (const th of headers) {
      expect(th.getAttribute("scope")).toBe(th.getAttribute("colspan") ? "colgroup" : "col");
    }
  });
  it("links the Miami selection to the paired regional route and supports keyboard selection with polite announcement", () => {
    const { container } = mount("miami");
    const plot = screen.getByRole("region", { name: /Miami comparison/ });
    expect(plot).toHaveAttribute("aria-roledescription", "interactive Miami comparison plot");
    // Browser Back/Forward modifier chords must pass through untouched.
    for (const chord of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }]) {
      expect(fireEvent.keyDown(plot, { key: "ArrowLeft", ...chord })).toBe(true);
      expect(fireEvent.keyDown(plot, { key: "ArrowRight", ...chord })).toBe(true);
    }
    expect(screen.queryByText(/Selected:/)).toBeNull();
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByText("Selected: 1:1100:A:G")).toBeInTheDocument();
    const announcements = [...container.querySelectorAll('.sr-only[role="status"][aria-live="polite"]')];
    expect(announcements.some((node) => /Selected variant 1:1100:A:G/.test(node.textContent ?? ""))).toBe(true);
    fireEvent.keyDown(plot, { key: "Enter" });
    const target = new URL(navigation.push.mock.calls[0][0], "https://example.test");
    expect(target.pathname).toMatch(/^\/datasets\/clsa\/compare\/t\//);
    expect(target.searchParams.get("left")).toBe("group-a");
    expect(target.searchParams.get("right")).toBe("group-b");
    expect(parseComparisonView(target.searchParams, "1").view.selected).toBe("1:1100:A:G");
    expect(target.searchParams.has("snapshot")).toBe(false);
  });
  it("paints scatter points onto clipped HiDPI canvas in weakest-first order, renders O(1) selected SVG overlay, supports nearest-point hit-testing, and clamps summary ranges", () => {
    const a = sourceFixture("group-a");
    const b = sourceFixture("group-b");
    const basePoint = a.manhattan.peaks[0];
    a.manhattan.chromosomes = [
      ...a.manhattan.chromosomes,
      { name: "MT", length: 16_569 },
    ];
    a.manhattan.peaks = [
      { ...basePoint, recordId: "peak-floor", variantId: "1:1200:A:G", pos: 1200, pval: 0, q: 323, isPeak: true },
      { ...basePoint, recordId: "peak-mid", variantId: "1:1100:A:G", pos: 1100, pval: 1e-10, q: 10, isPeak: true },
    ];
    a.manhattan.unbinned = [
      { ...basePoint, recordId: "weak", variantId: "1:1000:A:G", pos: 1000, pval: 0.2, q: 0.7, isPeak: false },
      { ...basePoint, recordId: "mt-pt", variantId: "MT:100:A:G", pos: 100, pval: 1e-4, q: 4, chrom: "MT", isPeak: false },
    ];
    a.manhattan.densityBins = [];
    a.manhattan.summaryBins = [{ chrom: "MT", pos: 500_000, values: [2], extents: [[1, 3]] }];
    b.manhattan.densityBins = [];
    b.manhattan.chromosomes = a.manhattan.chromosomes;
    const miami = buildMiami([a, b]);
    const fixture = comparisonFixture("miami");
    fixture.geometry = miami.geometry;
    fixture.panels = [
      { ...fixture.panels[0], status: "ready", miami: miami.layers[0], snapshot: { datasetId: "clsa", releaseId: "r", releaseKind: "live_fingerprint", snapshotId: "s0", sources: [] }, scope: "source_rows", region: null },
      { ...fixture.panels[1], status: "ready", miami: miami.layers[1], snapshot: { datasetId: "clsa", releaseId: "r", releaseKind: "live_fingerprint", snapshotId: "s1", sources: [] }, scope: "source_rows", region: null },
    ];

    const moveToCalls: number[] = [];
    const fillRectCalls: number[] = [];
    const arcCalls: Array<{ x: number; y: number; r: number }> = [];
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn((x: number) => fillRectCalls.push(x)),
      beginPath: vi.fn(),
      arc: vi.fn((x: number, y: number, r: number) => arcCalls.push({ x, y, r })),
      moveTo: vi.fn((x: number) => moveToCalls.push(x)),
      lineTo: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
    };
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);
    const onSelect = vi.fn();
    try {
      const { container, rerender } = render(
        <MiamiPlot result={fixture} selected="1:1000:A:G" onSelect={onSelect} onOpen={() => {}} rootId="miami-test" />,
      );
      // Canvas uses HiDPI transform and per-panel clipping rects.
      expect(mockCtx.setTransform).toHaveBeenCalled();
      expect(mockCtx.save).toHaveBeenCalledTimes(2);
      expect(mockCtx.rect).toHaveBeenCalledTimes(2);
      expect(mockCtx.clip).toHaveBeenCalledTimes(2);
      expect(mockCtx.restore).toHaveBeenCalledTimes(2);

      // Only the selected point is rendered in the top panel's SVG overlay (O(1) DOM).
      const topGroup = container.querySelectorAll("svg > g")[0];
      const circles = [...topGroup.querySelectorAll("circle[data-variant]")];
      expect(circles.map((el) => el.getAttribute("data-variant"))).toEqual(["1:1000:A:G"]);

      // Top panel's 4 canvas points are painted weakest non-peak first, then peaks, strongest peak last.
      const topPoints = miami.layers[0]!.points;
      const byId = new Map(topPoints.map((pt) => [pt.variantId, pt]));
      expect(arcCalls.slice(0, 4).map((call) => Math.round(call.y * 10))).toEqual([
        Math.round(byId.get("1:1000:A:G")!.y * 10),
        Math.round(byId.get("MT:100:A:G")!.y * 10),
        Math.round(byId.get("1:1100:A:G")!.y * 10),
        Math.round(byId.get("1:1200:A:G")!.y * 10),
      ]);

      // Clicking near a canvas-painted peak (within 14px mouse radius) selects it via spatial hit-testing.
      const svg = screen.getByRole("region", { name: /Miami comparison/ });
      const floorPeak = byId.get("1:1200:A:G")!;
      fireEvent.click(svg, { clientX: floorPeak.x + 8, clientY: floorPeak.y + 6 });
      expect(onSelect).toHaveBeenCalledWith("1:1200:A:G");

      // Touch click uses wider ~26px radius.
      onSelect.mockClear();
      fireEvent.pointerDown(svg, { pointerType: "touch", clientX: floorPeak.x + 20, clientY: floorPeak.y });
      fireEvent.click(svg, { clientX: floorPeak.x + 20, clientY: floorPeak.y });
      expect(onSelect).toHaveBeenCalledWith("1:1200:A:G");

      // Selecting the p=0 peak renders its floor-formatted SVG title without repainting the canvas.
      const priorArcCount = arcCalls.length;
      rerender(<MiamiPlot result={fixture} selected="1:1200:A:G" onSelect={onSelect} onOpen={() => {}} rootId="miami-test" />);
      expect(arcCalls.length).toBe(priorArcCount);
      const selectedCircle = container.querySelector('circle[data-variant="1:1200:A:G"]')!;
      expect(selectedCircle.querySelector("title")!.textContent).toContain("≤ 1e−323");

      // Narrow MT band (< 6px wide alongside chr1) has its chromosome label culled while chr1 remains visible.
      const bandLabels = [...container.querySelectorAll('svg > text[y="364"]')].map((el) => el.textContent);
      expect(bandLabels).toContain("1");
      expect(bandLabels).not.toContain("MT");
      // Summary bin on MT with pos=500_000 is clamped to the MT band's x1 (<= geometry.right).
      const mtBand = miami.geometry.bands.find((band) => band.chrom === "MT")!;
      expect(moveToCalls[0]).toBeCloseTo(mtBand.x1);
      expect(fillRectCalls[0]).toBeCloseTo(mtBand.x1 - 1);
    } finally {
      getContextSpy.mockRestore();
    }
  });
  it("clears loading and aria-busy on failed pan, gates LD fetches, and shows sign-in prompt on 401/403", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    const { container, unmount } = mount("region");
    // Set an LD reference so RegionalPanel would fetch LD if ungated.
    fireEvent.click(screen.getByRole("button", { name: "1:1100:A:G" }));
    fireEvent.click(screen.getByRole("button", { name: "Use selected variant as LD reference" }));
    ldSpy.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Pan right" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The comparison could not be loaded."));
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByTestId("Trait · Group A")).toHaveAttribute("data-loading", "false");
    expect(screen.getByTestId("Trait · Group A")).toHaveAttribute("data-rows-failed", "true");
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    // All LD hook invocations during pending/failed state received window: null.
    for (const [callArg] of ldSpy.mock.calls) {
      expect((callArg as { window: unknown }).window).toBeNull();
    }
    unmount();

    // 401/403 renders session-expired sign-in prompt without a generic retry button.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    mount("region");
    fireEvent.click(screen.getByRole("button", { name: "Pan right" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session expired. Sign in again to continue comparing.");
    expect(within(alert).queryByRole("button", { name: "Try again" })).toBeNull();
  });
  it("disables Open paired regional view and blocks Enter navigation for MT rows, and wraps long indel variant IDs", () => {
    const fixture = comparisonFixture("miami");
    const longIndelId = `1:1100:${"A".repeat(45)}:${"G".repeat(45)}`;
    fixture.rows = [
      { id: "MT:100:A:G", chrom: "MT", pos: 100, ref: "A", alt: "G", stats: fixture.rows[0].stats },
      { id: longIndelId, chrom: "1", pos: 1100, ref: "A".repeat(45), alt: "G".repeat(45), stats: fixture.rows[0].stats },
    ];
    mount("miami", fixture);
    const mtButton = screen.getByRole("button", { name: "MT:100:A:G" });
    fireEvent.click(mtButton);
    const openBtn = screen.getByRole("button", { name: "Open paired regional view" });
    expect(openBtn).toBeDisabled();
    expect(screen.getByText("Paired regional views cover nuclear chromosomes 1-22, X, and Y only.")).toBeInTheDocument();
    const plot = screen.getByRole("region", { name: /Miami comparison/ });
    fireEvent.keyDown(plot, { key: "Enter" });
    expect(navigation.push).not.toHaveBeenCalled();

    // Long indel IDs carry break-all wrapping in both table and selection banner.
    const indelButton = screen.getByRole("button", { name: longIndelId });
    expect(indelButton.className).toContain("break-all");
    fireEvent.click(indelButton);
    expect(screen.getByText(`Selected: ${longIndelId}`).className).toContain("break-all");
  });
  it("discards a stale earlier window response after a later pan completes", async () => {
    const pending: Array<{ url: string; resolve: (value: Response) => void }> = [];
    vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((resolve) => pending.push({ url, resolve }))));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Pan right" }));
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Pan right" }));
    await waitFor(() => expect(pending).toHaveLength(2));
    const response = (request: typeof pending[number], label: string) => {
      const fixture = comparisonFixture();
      const region = new URL(request.url, "https://example.test").searchParams.get("region")!;
      const [, start, end] = /1:(\d+)-(\d+)/.exec(region)!;
      fixture.query = { ...fixture.query, window: { chrom: "1", start: Number(start), end: Number(end) } };
      fixture.panels = [{ ...fixture.panels[0], label }, fixture.panels[1]];
      return new Response(JSON.stringify(fixture), { headers: { "Content-Type": "application/json" } });
    };
    await act(async () => pending[1].resolve(response(pending[1], "Latest group")));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Latest group" })).toBeInTheDocument());
    await act(async () => pending[0].resolve(response(pending[0], "Stale group")));
    expect(screen.queryByRole("heading", { name: "Stale group" })).toBeNull();
  });

  it("hydrates MiamiPlot without SSR comment mismatches inside SVG title elements", async () => {
    const fixture = comparisonFixture("miami");
    const element = () => (
      <MiamiPlot result={fixture} selected="1:1100:A:G" onSelect={() => {}} onOpen={() => {}} rootId="miami-hydrate" />
    );
    const html = renderToString(element());
    expect(html).not.toMatch(/<title>[^<]*<!--/);

    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = html;
    const recoverable = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let root!: ReturnType<typeof hydrateRoot>;
    try {
      await act(async () => {
        root = hydrateRoot(container, element(), { onRecoverableError: recoverable });
      });
      expect(consoleError).not.toHaveBeenCalled();
      expect(recoverable).not.toHaveBeenCalled();
      expect(container.querySelector("svg > title")?.textContent).toBe("Miami plot for Trait");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      consoleError.mockRestore();
    }
  });

  it("formats subnormal p-values as P_UNDERFLOW and reserves <= 1e-323 strictly for the numeric floor", () => {
    const a = sourceFixture("group-a");
    const b = sourceFixture("group-b");
    const basePoint = a.manhattan.peaks[0];
    a.manhattan.peaks = [
      { ...basePoint, recordId: "floor-zero", variantId: "1:1000:A:G", pos: 1000, pval: 0, q: 323, isPeak: true },
      { ...basePoint, recordId: "floor-323", variantId: "1:1100:A:G", pos: 1100, pval: 1e-323, q: 323, isPeak: true },
      { ...basePoint, recordId: "subnormal", variantId: "1:1200:A:G", pos: 1200, pval: 1e-315, q: 315, isPeak: true },
      { ...basePoint, recordId: "normal", variantId: "1:1300:A:G", pos: 1300, pval: 1e-305, q: 305, isPeak: true },
    ];
    a.manhattan.densityBins = [];
    b.manhattan.densityBins = [];
    const miami = buildMiami([a, b]);
    const fixture = comparisonFixture("miami");
    fixture.geometry = miami.geometry;
    fixture.panels = [
      { ...fixture.panels[0], status: "ready", miami: miami.layers[0], snapshot: { datasetId: "clsa", releaseId: "r", releaseKind: "live_fingerprint", snapshotId: "s0", sources: [] }, scope: "source_rows", region: null },
      { ...fixture.panels[1], status: "ready", miami: miami.layers[1], snapshot: { datasetId: "clsa", releaseId: "r", releaseKind: "live_fingerprint", snapshotId: "s1", sources: [] }, scope: "source_rows", region: null },
    ];
    fixture.rows = [
      { id: "1:1000:A:G", chrom: "1", pos: 1000, ref: "A", alt: "G", stats: [stat(0), null] },
      { id: "1:1100:A:G", chrom: "1", pos: 1100, ref: "A", alt: "G", stats: [stat(1e-323), null] },
      { id: "1:1200:A:G", chrom: "1", pos: 1200, ref: "A", alt: "G", stats: [stat(1e-315), null] },
      { id: "1:1300:A:G", chrom: "1", pos: 1300, ref: "A", alt: "G", stats: [stat(1e-305), null] },
    ];
    const { container } = mount("miami", fixture);

    // Table formatting: p=0 and p=1e-323 -> ≤ 1e−323; subnormal 1e-315 -> < 1e−308; normal 1e-305 -> 1.00e−305.
    const rowOf = (id: string) => screen.getByRole("button", { name: id }).closest("tr")!;
    expect(within(rowOf("1:1000:A:G")).getByText("≤ 1e−323")).toBeInTheDocument();
    expect(within(rowOf("1:1100:A:G")).getByText("≤ 1e−323")).toBeInTheDocument();
    expect(rowOf("1:1200:A:G").cells[1].textContent).toBe(P_UNDERFLOW);
    expect(within(rowOf("1:1200:A:G")).queryByText("≤ 1e−323")).toBeNull();
    expect(within(rowOf("1:1300:A:G")).getByText("1.00e−305")).toBeInTheDocument();

    // Selecting the subnormal variant formats SVG title and polite announcement with P_UNDERFLOW, not ≤ 1e−323.
    fireEvent.click(screen.getByRole("button", { name: "1:1200:A:G" }));
    const subnormalCircle = container.querySelector('circle[data-variant="1:1200:A:G"]')!;
    expect(subnormalCircle.querySelector("title")!.textContent).toContain(`p ${P_UNDERFLOW}`);
    expect(subnormalCircle.querySelector("title")!.textContent).not.toContain("≤ 1e−323");
    const announcements = [...container.querySelectorAll('.sr-only[role="status"][aria-live="polite"]')];
    expect(announcements.some((node) => node.textContent?.includes(`p ${P_UNDERFLOW}`))).toBe(true);
    expect(announcements.some((node) => node.textContent?.includes("≤ 1e−323"))).toBe(false);
  });

  it("wires LD retry in RegionalPanel and omits the lead-variant button on empty panels", () => {
    const retryA = vi.fn();
    const retryB = vi.fn();
    ldSpy.mockImplementation((arg: unknown) => {
      const ancestry = (arg as { ancestry?: string })?.ancestry;
      if (ancestry === "group-a") {
        return { ld: null, status: { state: "unavailable" as const, reason: "service_unavailable" as const }, offscreen: false, retry: retryA };
      }
      return { ld: null, status: { state: "idle" as const }, offscreen: true, retry: retryB };
    });

    const fixture = comparisonFixture("region");
    // Make Group B panel empty (0 rows) while Group A retains its row.
    const panelB = fixture.panels[1];
    if (panelB.status !== "unavailable" && panelB.region) {
      fixture.panels = [
        fixture.panels[0],
        { ...panelB, status: "empty", region: { ...panelB.region, count: 0, rows: [] } },
      ];
    }

    render(
      <DatasetProvider>
        <ComparisonExplorer
          initial={fixture}
          initialView={{ ...initialView, reference: "1:999999:A:G" }}
          expectedSnapshot={null}
          invalidView={false}
        />
      </DatasetProvider>,
    );

    // Group A shows transient LD outage retry button wired to ld.retry.
    const retryBtn = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(retryBtn);
    expect(retryA).toHaveBeenCalledTimes(1);

    // Group B is offscreen with 0 rows, so it must NOT render a no-op "Use the strongest variant in view" button.
    expect(screen.queryByRole("button", { name: "Use the strongest variant in view" })).toBeNull();
  });
});
