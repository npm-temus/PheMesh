import * as localDatasetMetadata from "@/lib/pheweb/local-dataset";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as datasets from "@/lib/datasets";

const source = vi.hoisted(() => ({
  getTraitSeries: vi.fn(),
  getAncestries: vi.fn(),
  loadRegionRows: vi.fn(),
}));
vi.mock("@/lib/pheweb/queries", () => ({ getTraitSeries: source.getTraitSeries, getAncestries: source.getAncestries }));
vi.mock("@/features/regional-page/server", () => ({ loadRegionRows: source.loadRegionRows }));
vi.mock("@/features/regional-page/region-workspace", () => ({ RegionWorkspace: () => <div data-testid="region-workspace" /> }));

import RegionPage from "./page";

beforeEach(() => {
  vi.spyOn(localDatasetMetadata, "getLocalDataset").mockReturnValue({ ...datasets.LOCAL_DATASET, genomeBuild: null });
});

describe("regional page without a compatible genome build", () => {
  it.each(["11:5026943-5426943", "11:1-2000000", "11:10-11"])(
    "shows the build limitation before chromosome checks or window resizing for %s",
    async (region) => {
      render(await RegionPage({
        params: Promise.resolve({ trait: "height", region: encodeURIComponent(region) }),
        searchParams: Promise.resolve({}),
      }));
      expect(screen.getByRole("heading", { name: "height" })).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("genome build is unconfirmed or incompatible");
      expect(screen.getByText("Genome build not confirmed")).toBeInTheDocument();
      expect(screen.queryByText("GRCh38")).not.toBeInTheDocument();
      expect(screen.queryByTestId("region-workspace")).not.toBeInTheDocument();
      expect(source.getTraitSeries).not.toHaveBeenCalled();
      expect(source.getAncestries).not.toHaveBeenCalled();
      expect(source.loadRegionRows).not.toHaveBeenCalled();
    },
  );
});
