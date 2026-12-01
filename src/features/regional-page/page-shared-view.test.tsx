import { Children, isValidElement, type ReactElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { createAncestryLookup } from "@/lib/ancestry";
import { getDataset } from "@/lib/datasets";
import { RegionHero } from "./region-hero";
import { RegionWorkspace } from "./region-workspace";
import { DEFAULT_REGION_VIEW } from "./shared-view";

const loadRows = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => "/region/t/11%3A1100000-1300000", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/pheweb/dataset-context", () => ({ withDatasetData: async (_dataset: unknown, _view: unknown, run: () => Promise<unknown>) => run() }));
vi.mock("@/features/regional-page/server", () => ({ loadRegionRows: loadRows }));
vi.mock("@/lib/pheweb/queries", () => ({
  getTraitSeries: () => [{
    trait: "t",
    ancestry: "all-female",
    phenocode: "t.all.female",
    traitLabel: "Trait",
    category: "Metabolic",
    lambdaGC: 1.012,
    numSamples: 335224,
    numCases: 1846,
    numControls: 333378,
    best: { variantId: "11:1200000:A:G", chrom: "11", pos: 1_200_000, ref: "A", alt: "G", pval: 1e-10 },
  }],
  getAncestries: () => createAncestryLookup([{ id: "all-female", label: "All ancestries · Female", color: "#584199", pooled: false }]),
}));
import { renderRegionPage } from "./page";

beforeEach(() => loadRows.mockImplementation(async (trait, ancestry, window) => ({ status: "ready", response: { status: "ready", trait, ancestry, window, count: 0, rows: [], releaseId: "release-test", snapshotId: "current-snapshot" } })));
afterEach(() => vi.unstubAllGlobals());

describe("shared regional page initialization", () => {
  it("loads the named table coverage while passing the actual visible window and independent reference state", async () => {
    const tree = await renderRegionPage({ dataset: getDataset("clsa")!, trait: "t", region: "11:1100000-1300000", searchParams: { view: "1", ancestry: "all-female", rows: "11:1000000-1400000", selected: "11:1200000:A:G", ldRef: "11:1050000:C:T", pop: "SAS", sort: "position", page: "2", pageSize: "25", snapshot: "previous-snapshot" } });
    expect(loadRows).toHaveBeenCalledWith("t", "all-female", { chrom: "11", start: 1_000_000, end: 1_400_000 });
    const workspace = Children.toArray(tree.props.children).find((node) => isValidElement(node) && typeof node.type === "function" && node.type.name === "RegionWorkspace") as ReactElement<Parameters<typeof RegionWorkspace>[0]>;
    expect(workspace.props.initialWindow).toEqual({ chrom: "11", start: 1_100_000, end: 1_300_000 });
    expect(workspace.props.initialView).toEqual({ ...DEFAULT_REGION_VIEW, selected: "11:1200000:A:G", reference: "11:1050000:C:T", population: "SAS", order: "position", page: 2, pageSize: 25 });
    expect(workspace.props.expectedSnapshot).toBe("previous-snapshot");
    expect(workspace.props.initialFocus).toBeNull();
    expect(workspace.props.details["all-female"]).toMatchObject({
      numSamples: 335224,
      numCases: 1846,
      numControls: 333378,
    });
  });

  it("retains legacy focus initialization when versioned settings are absent and keys RegionWorkspace on focus", async () => {
    const first = await renderRegionPage({ dataset: getDataset("clsa")!, trait: "t", region: "11:1100000-1300000", searchParams: { ancestry: "all-female", focus: "chr11-1200000-A-G", pop: "SAS" } });
    const second = await renderRegionPage({ dataset: getDataset("clsa")!, trait: "t", region: "11:1100000-1300000", searchParams: { ancestry: "all-female", focus: "chr11-1250000-C-T", pop: "SAS" } });
    const workspaceA = Children.toArray(first.props.children).find((node) => isValidElement(node) && typeof node.type === "function" && node.type.name === "RegionWorkspace") as ReactElement<Parameters<typeof RegionWorkspace>[0]>;
    const workspaceB = Children.toArray(second.props.children).find((node) => isValidElement(node) && typeof node.type === "function" && node.type.name === "RegionWorkspace") as ReactElement<Parameters<typeof RegionWorkspace>[0]>;
    expect(workspaceA.props.initialFocus).toBe("11:1200000:A:G");
    expect(workspaceA.props.initialView).toBeNull();
    expect(workspaceA.key).not.toBe(workspaceB.key);
  });

  it("clears the unhonoured ancestry notice after switching ancestry in place", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(
      <DatasetProvider>
        <RegionWorkspace
          trait="t"
          traitLabel="Trait"
          initialAncestry="bangladesh"
          strata={[
            { ancestry: "bangladesh", label: "Bangladesh", color: "#584199", analysed: true },
            { ancestry: "pakistan", label: "Pakistan", color: "#0072b2", analysed: true },
          ]}
          details={{}}
          initialWindow={{ chrom: "11", start: 1_100_000, end: 1_300_000 }}
          initialRows={{ status: "ready", trait: "t", ancestry: "bangladesh", window: { chrom: "11", start: 1_100_000, end: 1_300_000 }, count: 0, rows: [], releaseId: "r" }}
          initialFocus={null}
          unhonouredNote={<p className="m-0">Requested ancestry was not analysed; showing Bangladesh.</p>}
        />
      </DatasetProvider>,
    );
    expect(screen.getByText(/Requested ancestry was not analysed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pakistan" }));
    expect(screen.queryByText(/Requested ancestry was not analysed/)).toBeNull();
  });

  it("omits the single-cohort ancestry pill and duplicate Manhattan plot link when only one stratum exists", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(
      <DatasetProvider>
        <RegionWorkspace
          trait="557.1"
          traitLabel="Celiac disease"
          initialAncestry="study-cohort"
          strata={[{ ancestry: "study-cohort", label: "Study cohort", color: "#584199", analysed: true }]}
          details={{
            "study-cohort": {
              category: "Digestive",
              trait: "557.1",
              phenocode: "557.1",
              ancestry: "study-cohort",
              ancestryLabel: "Study cohort",
              lambda: 1.02,
              numCases: 1846,
              numControls: 333378,
              pooledCaveat: null,
            },
          }}
          initialWindow={{ chrom: "6", start: 31_000_000, end: 31_500_000 }}
          initialRows={{ status: "ready", trait: "557.1", ancestry: "study-cohort", window: { chrom: "6", start: 31_000_000, end: 31_500_000 }, count: 0, rows: [], releaseId: "r" }}
          initialFocus={null}
        />
      </DatasetProvider>,
    );
    expect(screen.queryByRole("group", { name: "Ancestry" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Study cohort" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Manhattan plot" })).not.toBeInTheDocument();
    expect(screen.getByText("Sample size").closest("div")!.querySelector("dd")).toHaveTextContent(
      "1,846 cases / 333,378 controls",
    );
  });

  it("renders a back-arrow icon inside the RegionHero Manhattan plot action button", () => {
    const { container } = render(
      <DatasetProvider>
        <RegionHero label="Celiac disease" traitHref="/pheno/557.1" windowText="chr6:31.00-31.50 Mb" />
      </DatasetProvider>,
    );
    expect(container.querySelector("section.region-hero")).not.toBeNull();
    const backLink = screen.getByRole("link", { name: "Manhattan plot" });
    expect(backLink).toHaveAttribute("href", "/pheno/557.1");
    expect(backLink.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  });
});
