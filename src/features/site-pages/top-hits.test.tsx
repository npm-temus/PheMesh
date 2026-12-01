import axe from "axe-core";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAncestryLookup, type AncestryLookup } from "@/lib/ancestry";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { DatasetProvider } from "@/components/DatasetProvider";

const mockState = vi.hoisted(() => ({
  pathname: "/top-hits",
  ancestries: null as AncestryLookup | null,
  withDatasetData: vi.fn(
    async (_dataset: unknown, _view: unknown, run: () => Promise<unknown>) => run(),
  ),
  getTopHits: vi.fn(() => ({
    rows: [
      {
        phenocode: "fan31_bmi",
        trait: "fan31_bmi",
        ancestry: "all-mega",
        traitLabel: "BMI",
        category: "Anthropometry",
        variantId: "16:53767042:T:C",
        chrom: "16",
        pos: 53767042,
        ref: "T",
        alt: "C",
        rsids: ["rs1421085"],
        nearestGenes: ["FTO"],
        pval: 1e-20,
        beta: 0.12,
        se: 0.01,
        af: 0.4,
        maf: 0.4,
        numSignificantInPeak: 12,
      },
    ],
    total: 1,
  })),
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => mockState.pathname,
}));
vi.mock("@/lib/pheweb/dataset-context", () => ({
  withDatasetData: mockState.withDatasetData,
  publicDatasetContext: () => undefined,
}));
vi.mock("@/lib/pheweb/queries", () => ({
  getTopHits: mockState.getTopHits,
  getAncestries: () => mockState.ancestries ?? SAMPLE_LOOKUP,
  getReleaseId: () => "rel-local-test",
}));

import { renderTopHitsPage } from "./top-hits";

beforeEach(() => {
  mockState.pathname = "/top-hits";
  mockState.ancestries = SAMPLE_LOOKUP;
  mockState.withDatasetData.mockClear();
  mockState.getTopHits.mockClear();
});

describe("renderTopHitsPage", () => {
  it("renders the interactive top hits explorer with summary strip and no orphaned ancestry legend", async () => {
    render(<DatasetProvider>{await renderTopHitsPage({ dataset: LOCAL_DATASET })}</DatasetProvider>);
    expect(screen.getByRole("heading", { name: "Top hits" })).toBeInTheDocument();
    expect(screen.getByLabelText("Top hits summary")).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "BMI" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Regional plot" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    expect(screen.queryByText(/Not tested/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ancestry key/i)).not.toBeInTheDocument();
  });

  it("hides the Ancestry column on single-stratum public datasets and surfaces cohort + build in header metadata", async () => {
    mockState.pathname = "/datasets/ukb-topmed/top-hits";
    mockState.ancestries = createAncestryLookup([
      { id: "all-mega", label: "Study cohort", color: "#2d5da1", pooled: false },
    ]);
    const ukb = getDataset("ukb-topmed")!;
    render(<DatasetProvider>{await renderTopHitsPage({ dataset: ukb })}</DatasetProvider>);

    expect(screen.getByText("Study cohort · GRCh38")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Ancestry" })).not.toBeInTheDocument();
  });

  it.each(["finngen-r13", "finngen-mvp-ukbb"])(
    "renders a capability notice with scoped action links for %s without calling upstream top-hits",
    async (datasetId) => {
      const dataset = getDataset(datasetId)!;
      mockState.pathname = `/datasets/${dataset.id}/top-hits`;
      const { container } = render(
        <DatasetProvider>{await renderTopHitsPage({ dataset })}</DatasetProvider>,
      );

      expect(mockState.withDatasetData).not.toHaveBeenCalled();
      expect(mockState.getTopHits).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { level: 1, name: "Top hits" })).toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          level: 2,
          name: `Cross-phenotype top hits are not published by ${dataset.name}`,
        }),
      ).toBeInTheDocument();
      expect(screen.getByText("FinnGen · GRCh38")).toBeInTheDocument();
      expect(screen.getByText(/does not publish a cross-phenotype top-hits summary endpoint/i)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Browse all phenotypes" })).toHaveAttribute(
        "href",
        `/datasets/${dataset.id}/phenotypes`,
      );
      expect(screen.getByRole("link", { name: "Study About page" })).toHaveAttribute(
        "href",
        `/datasets/${dataset.id}/about`,
      );
      expect(screen.queryByRole("table")).not.toBeInTheDocument();

      const results = await axe.run(container, {
        rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
      });
      expect(results.violations).toEqual([]);
    },
  );
});
