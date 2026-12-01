import { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { getDataset } from "@/lib/datasets";
import { NoValidReleaseError } from "@/lib/pheweb/paths";
import { comparisonFixture } from "./test-fixtures";

const mocks = vi.hoisted(() => ({
  withDatasetData: vi.fn(async (_dataset: unknown, _view: unknown, load: () => Promise<unknown>) => load()),
  readComparisonChoices: vi.fn(),
  loadComparisonInScope: vi.fn(),
  explorerMounts: 0,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/datasets/clsa/compare/t",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/pheweb/dataset-context", () => ({
  withDatasetData: mocks.withDatasetData,
}));
vi.mock("./server", () => ({
  readComparisonChoices: mocks.readComparisonChoices,
  loadComparisonInScope: mocks.loadComparisonInScope,
}));
vi.mock("./explorer", () => ({
  ComparisonExplorer: () => {
    useEffect(() => { mocks.explorerMounts += 1; }, []);
    return <div data-testid="comparison-explorer" />;
  },
}));

import { renderComparisonPage } from "./page";

const dataset = getDataset("clsa")!;
const groups = [
  { id: "group-a", label: "Group A", color: "#584199", pooled: false },
  { id: "group-b", label: "Group B", color: "#234f86", pooled: false },
];

beforeEach(() => {
  mocks.explorerMounts = 0;
  mocks.withDatasetData.mockClear();
  mocks.readComparisonChoices.mockReset().mockReturnValue({ groups, label: "Trait" });
  mocks.loadComparisonInScope.mockReset().mockResolvedValue(comparisonFixture("miami"));
});

describe("renderComparisonPage", () => {
  it("catches NoValidReleaseError and renders a clean unavailable state", async () => {
    mocks.withDatasetData.mockRejectedValueOnce(new NoValidReleaseError("No readable release"));
    render(
      <DatasetProvider>
        {await renderComparisonPage({ dataset, trait: "t", searchParams: {} })}
      </DatasetProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("association_data_unavailable");
  });

  it("loads choices and comparison results inside a single withDatasetData scope", async () => {
    render(
      <DatasetProvider>
        {await renderComparisonPage({ dataset, trait: "t", searchParams: { left: "group-a", right: "group-b" } })}
      </DatasetProvider>,
    );
    expect(mocks.withDatasetData).toHaveBeenCalledTimes(1);
    expect(mocks.loadComparisonInScope).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("comparison-explorer")).toBeInTheDocument();
  });

  it("validates invalid region URL segments even before left and right groups are chosen", async () => {
    for (const badRegion of ["not-a-region", "1:1-1000000", "1:999999999-999999999"]) {
      const { unmount } = render(
        <DatasetProvider>
          {await renderComparisonPage({ dataset, trait: "t", region: badRegion, searchParams: {} })}
        </DatasetProvider>,
      );
      expect(screen.getByRole("alert")).toHaveTextContent(/invalid or wider than 500 kb/i);
      expect(screen.getByRole("button", { name: "Compare groups" })).toBeDisabled();
      expect(mocks.loadComparisonInScope).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("resets select values when URL group selections change across renders", async () => {
    const first = await renderComparisonPage({ dataset, trait: "t", searchParams: { left: "group-a", right: "group-b" } });
    const { rerender } = render(<DatasetProvider>{first}</DatasetProvider>);
    expect(screen.getByRole("combobox", { name: "First analysis group" })).toHaveValue("group-a");
    expect(screen.getByRole("combobox", { name: "Second analysis group" })).toHaveValue("group-b");

    const second = await renderComparisonPage({ dataset, trait: "t", searchParams: { left: "group-b", right: "group-a" } });
    rerender(<DatasetProvider>{second}</DatasetProvider>);
    expect(screen.getByRole("combobox", { name: "First analysis group" })).toHaveValue("group-b");
    expect(screen.getByRole("combobox", { name: "Second analysis group" })).toHaveValue("group-a");
  });

  it("remounts ComparisonExplorer when snapshot, view params, expectedSnapshot, or datasetId change", async () => {
    const first = await renderComparisonPage({ dataset, trait: "t", searchParams: { left: "group-a", right: "group-b" } });
    const { rerender } = render(<DatasetProvider>{first}</DatasetProvider>);
    expect(mocks.explorerMounts).toBe(1);

    // Changing shared view param (sort=p) remounts ComparisonExplorer.
    const withSort = await renderComparisonPage({ dataset, trait: "t", searchParams: { left: "group-a", right: "group-b", sort: "p" } });
    rerender(<DatasetProvider>{withSort}</DatasetProvider>);
    expect(mocks.explorerMounts).toBe(2);

    // Changing expectedSnapshot param remounts ComparisonExplorer.
    const withExpected = await renderComparisonPage({ dataset, trait: "t", searchParams: { left: "group-a", right: "group-b", sort: "p", snapshot: "snapshot-old" } });
    rerender(<DatasetProvider>{withExpected}</DatasetProvider>);
    expect(mocks.explorerMounts).toBe(3);

    // Changing result snapshotId (e.g. after router.refresh() on release update) remounts ComparisonExplorer.
    const updated = comparisonFixture("miami");
    updated.snapshot = { ...updated.snapshot, snapshotId: "snapshot-pair-v2" };
    mocks.loadComparisonInScope.mockResolvedValueOnce(updated);
    const refreshed = await renderComparisonPage({ dataset, trait: "t", searchParams: { left: "group-a", right: "group-b", sort: "p", snapshot: "snapshot-old" } });
    rerender(<DatasetProvider>{refreshed}</DatasetProvider>);
    expect(mocks.explorerMounts).toBe(4);
  });

  it("rejects undeclared left/right groups before loading or rendering ComparisonExplorer", async () => {
    for (const searchParams of [
      { left: "bogus", right: "nope" },
      { left: "group-a", right: "nope" },
    ]) {
      mocks.loadComparisonInScope.mockClear();
      const { unmount } = render(
        <DatasetProvider>
          {await renderComparisonPage({ dataset, trait: "t", searchParams })}
        </DatasetProvider>,
      );
      expect(mocks.loadComparisonInScope).not.toHaveBeenCalled();
      expect(screen.queryByTestId("comparison-explorer")).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent(/not declared in this dataset/i);
      unmount();
    }
  });
});
