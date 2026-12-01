import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegionRow, RegionRowsResponse, RegionWindow } from "@/features/regional-page/contracts";
import { RegionExplorer } from "@/features/regional-page/region-explorer";
import type { regionalVectorExportAction } from "@/features/regional-page/regional-vector-export";
import type { canvasPngExportAction, regionDataExportDefinitions } from "@/features/visualizations-next/export/toolbar-actions";

const captures = vi.hoisted(() => ({ png: vi.fn(), svg: vi.fn(), data: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/visualizations-next/export/toolbar-actions", async (load) => {
  const actual = await load<typeof import("@/features/visualizations-next/export/toolbar-actions")>();
  return {
    ...actual,
    canvasPngExportAction: (input: Parameters<typeof actual.canvasPngExportAction>[0]) => {
      captures.png(input);
      return { label: input.label, onSelect: vi.fn() };
    },
    regionDataExportDefinitions: (input: Parameters<typeof actual.regionDataExportDefinitions>[0]) => {
      captures.data(input);
      return actual.regionDataExportDefinitions(input);
    },
  };
});
vi.mock("@/features/regional-page/regional-vector-export", async (load) => {
  const actual = await load<typeof import("@/features/regional-page/regional-vector-export")>();
  return {
    ...actual,
    regionalVectorExportAction: (input: Parameters<typeof actual.regionalVectorExportAction>[0]) => {
      captures.svg(input);
      return { label: input.label, onSelect: vi.fn() };
    },
  };
});

const initialWindow: RegionWindow = { chrom: "11", start: 1_000_000, end: 1_400_000 };
const row = (pos: number, p: number): RegionRow => [pos, "A", "G", p, 0.1, 0.01, 0.2, null, null];
const initialRows: RegionRowsResponse = {
  status: "ready", trait: "t", ancestry: "bangladesh", window: initialWindow, count: 6,
  rows: [row(1_050_000, 0), row(1_150_000, 1e-4), row(1_250_000, 1e-9), row(1_300_000, 1e-5), row(1_350_000, 1e-2), row(1_390_000, 1e-6)],
  releaseId: "release-test",
};

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});
afterEach(() => vi.unstubAllGlobals());

function mount() {
  return render(<RegionExplorer trait="t" traitLabel="Trait" ancestry="bangladesh" initialWindow={initialWindow} initialRows={initialRows}
    initialFocus={null} highlightGene={null} backHref="/pheno/t" backLabel="Manhattan plot" />);
}

const pngInput = () => captures.png.mock.lastCall![0] as Parameters<typeof canvasPngExportAction>[0];
const dataInput = () => captures.data.mock.lastCall![0] as Parameters<typeof regionDataExportDefinitions>[0];
function imageMenu() {
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  return screen.getByRole("menu", { name: "Download" });
}

describe("regional image export coverage and provenance", () => {
  it("exports the visible subset while a zoom's complete rows are already loaded", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    const visible = { chrom: "11", start: 1_100_000, end: 1_300_000 };
    expect(pngInput().metadata.normalizedState.window).toEqual(visible);
    expect(pngInput().metadata.visualization.counts.displayed).toBe(3);
    expect(pngInput().metadata.content.rowCount).toBe(3);
    expect(pngInput().metadata.visualization.warnings).toEqual([]);
    expect(pngInput().filename).toBe("t-bangladesh-11-1100000-1300000-regional-2x.png");
    // Data files still contain the loaded window named by the table.
    expect(dataInput().state.window).toEqual(initialWindow);

    imageMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Plot · SVG" }));
    const svg = captures.svg.mock.lastCall![0] as Parameters<typeof regionalVectorExportAction>[0];
    expect(svg.metadata.normalizedState.window).toEqual(visible);
    expect(svg.metadata.content.rowCount).toBe(3);
    expect(svg.filename).toBe("t-bangladesh-11-1100000-1300000-regional.svg");
  });

  it("withholds images while a panned view extends beyond loaded rows, retaining exact data files", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Shift right a quarter of the window" }));
    imageMenu();
    expect(screen.queryByRole("menuitem", { name: /Plot ·/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Exact window rows CSV" })).toBeInTheDocument();
    expect(dataInput().state.window).toEqual(initialWindow);
  });

  it("continues withholding incomplete images after a request fails, then restores them on reset", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Shift right a quarter of the window" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The region could not be loaded"));
    imageMenu();
    expect(screen.queryByRole("menuitem", { name: /Plot ·/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
    imageMenu();
    expect(screen.getByRole("menuitem", { name: "Plot · PNG (2×)" })).toBeInTheDocument();
    expect(pngInput().metadata.normalizedState.window).toEqual(initialWindow);
    expect(pngInput().metadata.content.rowCount).toBe(6);
    expect(pngInput().metadata.visualization.warnings).toEqual([expect.objectContaining({ code: "p_value_floor" })]);
  });

  it("omits offscreen reference and false LD provenance when zero visible rows have mapped r², and labels partial coverage when some do", async () => {
    const ldResponse = (entries: Array<[number, string, string, number]>) =>
      new Response(JSON.stringify({ status: "ready", ref: "11:1050000:A:G", pop: "ALL", panel: "1000G-FRZ09", entries, matched: entries.length, total: 6 }), { status: 200 });

    // Case 1: Only row at 1,050,000 has LD; zooming in to 1.10-1.30 Mb puts reference offscreen with ZERO visible LD rows.
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/region/ld") return ldResponse([[1_050_000, "A", "G", 1]]);
      return new Promise<Response>(() => {});
    }));
    const first = render(
      <RegionExplorer
        trait="t"
        traitLabel="Trait"
        ancestry="bangladesh"
        initialWindow={initialWindow}
        initialRows={initialRows}
        initialFocus="11:1050000:A:G"
        highlightGene={null}
        backHref="/pheno/t"
        backLabel="Manhattan plot"
      />,
    );
    await waitFor(() => expect(pngInput().metadata.scientificParameters.ldColouring).toContain("1000G-FRZ09"));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    await waitFor(() => expect(pngInput().metadata.scientificParameters.ldColouring).toBe("none"));
    const noneLegend = (pngInput().metadata.scientificParameters.legendRows as Array<{ text: string }>).map((r) => r.text);
    expect(noneLegend).toEqual(["Association (no linkage disequilibrium colouring in this image)"]);
    first.unmount();

    // Case 2: Row at 1,150,000 has LD while 1,250,000 and 1,300,000 do not -> partial offscreen coverage on zoom in.
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname === "/api/region/ld") return ldResponse([[1_050_000, "A", "G", 1], [1_150_000, "A", "G", 0.85]]);
      return new Promise<Response>(() => {});
    }));
    render(
      <RegionExplorer
        trait="t"
        traitLabel="Trait"
        ancestry="bangladesh"
        initialWindow={initialWindow}
        initialRows={initialRows}
        initialFocus="11:1050000:A:G"
        highlightGene={null}
        backHref="/pheno/t"
        backLabel="Manhattan plot"
      />,
    );
    await waitFor(() => expect(pngInput().metadata.scientificParameters.ldColouring).toContain("1000G-FRZ09"));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    await waitFor(() =>
      expect(pngInput().metadata.scientificParameters.ldColouring).toContain("reference outside window; partial coverage"),
    );
    const partialLegend = (pngInput().metadata.scientificParameters.legendRows as Array<{ text: string }>).map((r) => r.text);
    expect(partialLegend).not.toContain("Reference variant");
    expect(partialLegend.at(-1)).toBe("No r² in the panel or not queried (reference outside window)");
  });

  it("sanitizes and bounds long trait/ancestry filenames and flags subnormal p-values at the representable floor", () => {
    const longTrait = `${"very_long_trait_name_".repeat(8)}/../bad`;
    const longAncestry = `${"ancestry_stratum_".repeat(8)}/unsafe`;
    const subnormalRows: RegionRowsResponse = {
      status: "ready",
      trait: longTrait,
      ancestry: longAncestry,
      window: initialWindow,
      count: 1,
      rows: [row(1_200_000, 1e-320)],
      releaseId: "release-test",
    };
    render(
      <RegionExplorer
        trait={longTrait}
        traitLabel="Long Trait"
        ancestry={longAncestry}
        initialWindow={initialWindow}
        initialRows={subnormalRows}
        initialFocus={null}
        highlightGene={null}
        backHref="/pheno/t"
        backLabel="Manhattan plot"
      />,
    );
    const png = pngInput();
    expect(png.filename.length).toBeLessThanOrEqual(200);
    expect(png.filename).not.toMatch(/[\\/]|(\.\.)/);
    expect(png.filename).toMatch(/\.png$/);
    expect(png.metadata.visualization.warnings).toEqual([expect.objectContaining({ code: "p_value_floor" })]);

    imageMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Plot · SVG" }));
    const svg = captures.svg.mock.lastCall![0] as Parameters<typeof regionalVectorExportAction>[0];
    expect(svg.filename.length).toBeLessThanOrEqual(200);
    expect(svg.filename).not.toMatch(/[\\/]|(\.\.)/);
    expect(svg.filename).toMatch(/\.svg$/);
  });
});
