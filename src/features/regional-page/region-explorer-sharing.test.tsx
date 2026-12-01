import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { RegionExplorer } from "./region-explorer";
import { DEFAULT_REGION_VIEW, parseRegionSharedView, type RegionSharedView } from "./shared-view";
import type { RegionRow, RegionRowsResponse } from "./contracts";

const navigation = vi.hoisted(() => ({ pathname: "/region/t/11%3A1000000-1400000", push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname, useRouter: () => navigation }));
const window = { chrom: "11", start: 1_000_000, end: 1_400_000 };
const rows: RegionRow[] = Array.from({ length: 30 }, (_, index) => [1_000_000 + index * 10_000, "A", "G", index === 15 ? 1e-10 : 1e-3, 0.1, 0.01, 0.2, null, null]);
const response: RegionRowsResponse = { status: "ready", trait: "t", ancestry: "bangladesh", window, count: rows.length, rows, releaseId: "release-test", snapshotId: "snapshot-test", releaseKind: "live_fingerprint" };

beforeEach(() => {
  navigation.pathname = "/region/t/11%3A1000000-1400000";
  navigation.push.mockClear();
  navigation.replace.mockClear();
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});
afterEach(() => vi.unstubAllGlobals());

function mount(view?: RegionSharedView, initialWindow = window, expectedSnapshot?: string) {
  return render(<DatasetProvider><RegionExplorer trait="t" traitLabel="Trait" ancestry="bangladesh" initialWindow={initialWindow} initialRows={response} initialFocus={view ? null : "11:1010000:A:G"} initialView={view} expectedSnapshot={expectedSnapshot} highlightGene={null} backHref="/pheno/t" backLabel="Manhattan plot" /></DatasetProvider>);
}

describe("Regional explorer copied views", () => {
  it("restores separate selection/reference, display settings and the loaded table", async () => {
    const visible = { ...window, start: 1_100_000, end: 1_300_000 };
    const state: RegionSharedView = { selected: "11:1120000:A:G", reference: "11:1150000:A:G", population: "SAS", genesFilter: "all", labelCatalog: true, legendShown: false, order: "position", page: 2, pageSize: 25 };
    mount(state, visible, "previous-snapshot");
    expect(within(screen.getByRole("region", { name: "Selected variant" })).getByRole("heading")).toHaveTextContent("11:1,120,000 A/G");
    expect(screen.getByRole("button", { name: "Use as LD reference" })).toBeEnabled();
    expect(screen.getByRole("combobox", { name: "LD population" })).toHaveValue("SAS");
    expect(screen.getByRole("combobox", { name: "Genes to show" })).toHaveValue("all");
    expect(screen.getByRole("checkbox", { name: "Color key" })).not.toBeChecked();
    expect(screen.getByRole("combobox", { name: "Sort variants" })).toHaveValue("position");
    expect(screen.getByRole("combobox", { name: "Rows per page" })).toHaveValue("25");
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByText(/source results have changed since this link was copied/)).toBeInTheDocument();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/association?"))).toBe(false);
  });

  it("copies a zoomed visible window and changed settings in the active dataset without history writes", async () => {
    navigation.pathname = "/datasets/clsa/region/t/11%3A1000000-1400000";
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    mount();
    const push = vi.spyOn(history, "pushState"), replace = vi.spyOn(history, "replaceState");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in 2×" }));
    fireEvent.change(screen.getByRole("combobox", { name: "LD population" }), { target: { value: "EUR" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Sort variants" }), { target: { value: "position" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy current view" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const url = new URL(writeText.mock.calls[0][0]);
    expect(decodeURIComponent(url.pathname)).toBe("/datasets/clsa/region/t/11:1100000-1300000");
    const restored = parseRegionSharedView(url.searchParams, { ...window, start: 1_100_000, end: 1_300_000 }, "GRCh38");
    expect(restored.state?.selected).toBeNull();
    expect(restored.state?.reference).toBe("11:1010000:A:G");
    expect(restored.state?.population).toBe("EUR");
    expect(restored.state?.order).toBe("position");
    expect(restored.sourceWindow).toEqual(window);
    expect(restored.expectedSnapshot).toBe("snapshot-test");
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("keeps an explicit no-reference state instead of automatically choosing the strongest variant", async () => {
    mount(DEFAULT_REGION_VIEW);
    expect(screen.queryByRole("region", { name: "Selected variant" })).toBeNull();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/ld?"))).toBe(false);
  });

  it("queries LD against dataWindow for a restored zoomed view while keeping offscreen legend status against view", async () => {
    const visible = { ...window, start: 1_100_000, end: 1_300_000 };
    // Reference 11:1010000:A:G is inside dataWindow (1.00-1.40 Mb) but outside visible view (1.10-1.30 Mb).
    const state: RegionSharedView = {
      selected: null,
      reference: "11:1010000:A:G",
      population: "SAS",
      genesFilter: "coding",
      labelCatalog: false,
      legendShown: true,
      order: "p",
      page: 1,
      pageSize: 10,
    };
    mount(state, visible);
    await waitFor(() => {
      const ldCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes("/api/region/ld?"));
      expect(ldCall).toBeDefined();
      const params = new URL(String(ldCall![0]), "http://x").searchParams;
      expect(params.get("region")).toBe("11:1000000-1400000");
      expect(params.get("ref")).toBe("11:1010000:A:G");
    });
    expect(screen.getByText(/The LD reference \(11:1,010,000 A\/G\) is outside this window/)).toBeInTheDocument();
  });
});
