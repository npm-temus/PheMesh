import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityResult } from "@/features/visualizations-next/contracts";
import type { FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import type { QqWorkspaceData } from "@/features/visualizations-next/phenotype/qq/contracts";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import type { PhewebSeries } from "@/lib/pheweb/catalog";
import type { PublicManhattan, PublicQqStatus, PublicQqSummary } from "@/lib/pheweb/public-model";
import type { Locus } from "@/features/phenotype-page/locus";

const mocks = vi.hoisted(() => ({
  withDatasetData: vi.fn(),
  publicQq: { current: null as PublicQqSummary | null },
  publicQqStatus: { current: undefined as PublicQqStatus | undefined },
  publicPlot: { current: null as PublicManhattan | null },
  publicPlotTrait: { current: "250.2" as string | undefined },
  publicPlotStratum: { current: "all-mega" as string | undefined },
  getTraitSeries: vi.fn(),
  getReleaseId: vi.fn(),
  loadTraitLoci: vi.fn(),
  relatedLinks: vi.fn(),
  loadFilteredManhattanWorkspace: vi.fn(),
  loadQqWorkspace: vi.fn(),
  fullSeriesDownloadLinks: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/lib/pheweb/dataset-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pheweb/dataset-context")>()),
  withDatasetData: mocks.withDatasetData,
  publicDatasetContext: () =>
    mocks.publicQq.current || mocks.publicQqStatus.current || mocks.publicPlot.current
      ? {
          dataset: PUBLIC_DATASET,
          plot: mocks.publicPlot.current,
          plotTrait: mocks.publicPlotTrait.current,
          qq: mocks.publicQq.current,
          qqStatus: mocks.publicQqStatus.current ?? "ready",
          plotStratum: mocks.publicPlotStratum.current,
        }
      : undefined,
}));
vi.mock("@/lib/pheweb/queries", () => ({
  getTraitSeries: mocks.getTraitSeries,
  getReleaseId: mocks.getReleaseId,
  getAncestries: () => SAMPLE_LOOKUP,
}));
vi.mock("@/lib/pheweb/provenance", async (original) => ({
  ...(await original<typeof import("@/lib/pheweb/provenance")>()),
  getDatasetProvenance: () => ({ datasetId: "ukb-topmed", releaseId: "rel-pub", releaseKind: "live_fingerprint" }),
}));
vi.mock("@/features/phenotype-page/server", () => ({
  LOCI_CAP: 200,
  loadTraitLoci: mocks.loadTraitLoci,
  relatedLinks: mocks.relatedLinks,
}));
vi.mock("@/lib/pheweb/full-series", () => ({
  fullSeriesDownloadLinks: mocks.fullSeriesDownloadLinks,
}));
vi.mock("@/features/visualizations-next/phenotype/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/visualizations-next/phenotype/server")>()),
  loadFilteredManhattanWorkspace: mocks.loadFilteredManhattanWorkspace,
  loadQqWorkspace: mocks.loadQqWorkspace,
}));
vi.mock("@/features/visualizations-next/phenotype/qq/qq-workspace", () => ({
  QqWorkspace: (props: { ancestryLabel: string; result: CapabilityResult<QqWorkspaceData> }) => (
    <div data-testid="qq-workspace" data-ancestry-label={props.ancestryLabel} data-status={props.result.status} />
  ),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/features/phenotype-page/phenotype-explorer", () => ({
  PhenotypeExplorer: (props: {
    trait: string;
    ancestry: string;
    result?: CapabilityResult<FilteredWorkspaceData> | null;
    focusedLocus?: Locus | null;
    initialFocusStatus?: FilteredWorkspaceData["focusStatus"] | null;
    plotMode?: string;
    plotSwitcher?: import("react").ReactNode;
    publicQq?: PublicQqSummary | null;
    publicQqStatus?: PublicQqStatus;
    strata: readonly { ancestry: string; candidate: number; lambda: number | null; tested: number | null }[];
  }) => {
    const active = props.strata.find((row) => row.ancestry === props.ancestry);
    return (
      <div
        data-testid="explorer"
        data-trait={props.trait}
        data-ancestry={props.ancestry}
        data-has-result={props.result ? "true" : "false"}
        data-focused-locus={props.focusedLocus?.id ?? ""}
        data-focus-status={props.initialFocusStatus?.status ?? ""}
        data-plot-mode={props.plotMode ?? "manhattan"}
        data-public-qq-lambda={props.publicQq?.lambda == null ? "" : String(props.publicQq.lambda)}
        data-public-qq-status={props.publicQqStatus ?? ""}
        data-candidate={String(active?.candidate ?? "")}
        data-lambda={String(active?.lambda ?? "")}
        data-tested={String(active?.tested ?? "")}
      >
        {props.plotSwitcher}
      </div>
    );
  },
}));

import { renderTraitPage } from "./page";

const PUBLIC_DATASET = getDataset("ukb-topmed")!;
const WORKSPACE: CapabilityResult<FilteredWorkspaceData> = { status: "unavailable", code: "series_missing", metadata: null };
const QQ_WORKSPACE: CapabilityResult<QqWorkspaceData> = { status: "unavailable", code: "series_missing", metadata: null };

function makeSeries(overrides: Partial<PhewebSeries> = {}): PhewebSeries {
  return {
    phenocode: "250.2",
    trait: "250.2",
    ancestry: "all-mega",
    traitLabel: "Type 2 diabetes",
    category: "Endocrine",
    numPeaks: 2,
    secondaryNumPeaks: 0,
    gcLambdaAtHundredth: null,
    lambdaGC: null,
    numVariantsTested: null,
    best: { variantId: "10:112998590:C:T", chrom: "10", pos: 112998590, ref: "C", alt: "T", rsids: [], nearestGenes: ["TCF7L2"], pval: 1e-30 },
    bestEffect: null,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.withDatasetData.mockReset().mockImplementation(async (_dataset: unknown, _view: readonly string[], run: () => Promise<unknown>) => run());
  mocks.publicQq.current = null;
  mocks.publicQqStatus.current = undefined;
  mocks.publicPlot.current = null;
  mocks.publicPlotTrait.current = "250.2";
  mocks.publicPlotStratum.current = "all-mega";
  mocks.getTraitSeries.mockReset().mockReturnValue([makeSeries()]);
  mocks.getReleaseId.mockReset().mockReturnValue("rel-pub");
  mocks.loadTraitLoci.mockReset().mockReturnValue({ loci: [], leadFor: () => null });
  mocks.relatedLinks.mockReset().mockReturnValue([]);
  mocks.loadFilteredManhattanWorkspace.mockReset().mockResolvedValue(WORKSPACE);
  mocks.loadQqWorkspace.mockReset().mockResolvedValue(QQ_WORKSPACE);
  mocks.fullSeriesDownloadLinks.mockReset().mockResolvedValue(null);
});

describe("renderTraitPage public dataset loading", () => {
  it("checks trait existence with ['phenotypes'] and loads ['pheno', trait, selected, 'manhattan'] on public Manhattan view without serializing publicQq", async () => {
    let call = 0;
    mocks.getTraitSeries.mockImplementation(() => {
      call += 1;
      return [makeSeries(call === 1 ? {} : { secondaryNumPeaks: 14, lambdaGC: 1.072, numVariantsTested: 5_000_000 })];
    });
    mocks.publicQq.current = { count: 1_000_000, lambda: 1.072 };
    mocks.publicQqStatus.current = "ready";

    render(await renderTraitPage({ dataset: PUBLIC_DATASET, trait: "250.2", searchParams: {} }));

    expect(mocks.withDatasetData.mock.calls.map((args) => args[1])).toEqual([
      ["phenotypes"],
      ["pheno", "250.2", "all-mega", "manhattan"],
    ]);
    const explorer = screen.getByTestId("explorer");
    expect(explorer).toHaveAttribute("data-candidate", "14");
    expect(explorer).toHaveAttribute("data-lambda", "1.072");
    expect(explorer).toHaveAttribute("data-tested", "5000000");
    expect(explorer).toHaveAttribute("data-public-qq-lambda", "");
    expect(explorer).toHaveAttribute("data-public-qq-status", "");
  });

  it("does not fire Manhattan/QQ upstream fetches for nonexistent traits before notFound()", async () => {
    mocks.getTraitSeries.mockReturnValue([]);

    await expect(renderTraitPage({ dataset: PUBLIC_DATASET, trait: "nonexistent", searchParams: {} })).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });

    expect(mocks.withDatasetData).toHaveBeenCalledTimes(1);
    expect(mocks.withDatasetData.mock.calls[0][1]).toEqual(["phenotypes"]);
  });

  it("propagates public source errors from the second withDatasetData to renderPageRoute while catching workspace failures", async () => {
    mocks.withDatasetData.mockImplementationOnce(async (_dataset: unknown, _view: readonly string[], run: () => Promise<unknown>) => run());
    mocks.withDatasetData.mockImplementationOnce(async () => {
      throw new Error("upstream Manhattan 503");
    });

    await expect(renderTraitPage({ dataset: PUBLIC_DATASET, trait: "250.2", searchParams: {} })).rejects.toThrow("upstream Manhattan 503");

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.withDatasetData.mockImplementation(async (_dataset: unknown, _view: readonly string[], run: () => Promise<unknown>) => run());
    mocks.loadFilteredManhattanWorkspace.mockRejectedValueOnce(new Error("workspace failure"));

    render(await renderTraitPage({ dataset: PUBLIC_DATASET, trait: "250.2", searchParams: {} }));

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("association_data_unavailable");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Type 2 diabetes");
    expect(log).toHaveBeenCalledWith("[page-data:phenotype]", expect.objectContaining({ message: "workspace failure" }));
  });

  it("renders the Manhattan | QQ plot view switcher without clipping focus rings and passes public QQ data when ?plot=qq is active", async () => {
    mocks.publicQq.current = { count: 1_000_000, lambda: 1.072 };
    mocks.publicQqStatus.current = "ready";
    render(await renderTraitPage({ dataset: PUBLIC_DATASET, trait: "250.2", searchParams: { plot: "qq" } }));

    const nav = screen.getByRole("navigation", { name: "Plot view" });
    expect(nav.className).not.toContain("overflow-hidden");
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.className).toContain("focus-visible:relative");
      expect(link.className).toContain("focus-visible:z-10");
      expect(link.className).toContain("first:rounded-l-[5px]");
      expect(link.className).toContain("last:rounded-r-[5px]");
    }
    expect(mocks.withDatasetData.mock.calls.map((args) => args[1])).toEqual([
      ["phenotypes"],
      ["pheno", "250.2", "all-mega"],
    ]);
    expect(nav.querySelector('a[aria-current="page"]')).toHaveTextContent("QQ plot");
    const explorer = screen.getByTestId("explorer");
    expect(explorer).toHaveAttribute("data-plot-mode", "qq");
    expect(explorer).toHaveAttribute("data-has-result", "false");
    expect(explorer).toHaveAttribute("data-public-qq-lambda", "1.072");
    expect(explorer).toHaveAttribute("data-public-qq-status", "ready");
    expect(mocks.loadFilteredManhattanWorkspace).not.toHaveBeenCalled();
    expect(mocks.loadQqWorkspace).not.toHaveBeenCalled();
  });

  it("skips loadFilteredManhattanWorkspace on public ?plot=qq while still resolving a non-table ?focus= variant", async () => {
    mocks.publicQq.current = { count: 1_000_000, lambda: 1.072 };
    mocks.publicQqStatus.current = "ready";
    mocks.publicPlot.current = {
      variants: [
        {
          phenocode: "250.2",
          label: "Type 2 diabetes",
          category: "Endocrine",
          chrom: "10",
          pos: 112998590,
          ref: "C",
          alt: "T",
          rsids: "rs7903146",
          genes: "TCF7L2",
          pval: 1e-12,
          beta: 0.35,
          se: 0.02,
          consequence: "intron_variant",
          numSignificantInPeak: null,
          lambdaHundred: null,
          oddsRatio: null,
          af: 0.28,
          maf: 0.28,
          samples: 400_000,
          cases: null,
          controls: null,
          peaks: null,
          peak: false,
        },
      ],
      bins: [],
    };
    render(await renderTraitPage({ dataset: PUBLIC_DATASET, trait: "250.2", searchParams: { plot: "qq", focus: "10:112998590:C:T" } }));

    expect(mocks.loadFilteredManhattanWorkspace).not.toHaveBeenCalled();
    const explorer = screen.getByTestId("explorer");
    expect(explorer).toHaveAttribute("data-has-result", "false");
    expect(explorer).toHaveAttribute("data-focused-locus", "10:112998590:C:T");
    expect(explorer).toHaveAttribute("data-focus-status", "ready");
  });

  it("withholds public QQ data and status when publicDatasetContext plotStratum does not match selectedAncestry", async () => {
    mocks.publicQq.current = { count: 1_000_000, lambda: 1.072 };
    mocks.publicQqStatus.current = "ready";
    mocks.publicPlotStratum.current = "other-stratum";
    render(await renderTraitPage({ dataset: PUBLIC_DATASET, trait: "250.2", searchParams: { plot: "qq" } }));

    const explorer = screen.getByTestId("explorer");
    expect(explorer).toHaveAttribute("data-public-qq-lambda", "");
    expect(explorer).toHaveAttribute("data-public-qq-status", "");
  });

  it("passes non-ready publicQqStatus when publicDatasetContext matches selectedAncestry", async () => {
    mocks.publicQq.current = null;
    mocks.publicQqStatus.current = "unavailable";
    mocks.publicPlotStratum.current = "all-mega";
    render(await renderTraitPage({ dataset: PUBLIC_DATASET, trait: "250.2", searchParams: { plot: "qq" } }));

    const explorer = screen.getByTestId("explorer");
    expect(explorer).toHaveAttribute("data-public-qq-lambda", "");
    expect(explorer).toHaveAttribute("data-public-qq-status", "unavailable");
  });

  it("loads and renders QqWorkspace on local datasets with CopyCurrentView when ?plot=qq is requested", async () => {
    const { unmount } = render(await renderTraitPage({ dataset: LOCAL_DATASET, trait: "250.2", searchParams: { plot: "qq" } }));

    expect(mocks.loadQqWorkspace).toHaveBeenCalledWith({
      dataset: LOCAL_DATASET,
      trait: "250.2",
      ancestry: "all-mega",
    });
    expect(mocks.loadFilteredManhattanWorkspace).not.toHaveBeenCalled();
    expect(await screen.findByTestId("qq-workspace")).toHaveAttribute("data-ancestry-label", "All-mega");
    expect(screen.queryByTestId("explorer")).not.toBeInTheDocument();
    // Disabled Copy current view stays mounted even while QQ evidence is unavailable.
    expect(screen.getByRole("button", { name: "Copy current view" })).toBeDisabled();
    unmount();

    // When QQ evidence is ready, Copy current view is active and preserves plot=qq, qqRank, focus and table state.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    mocks.loadQqWorkspace.mockResolvedValueOnce({
      status: "ready",
      data: {} as QqWorkspaceData,
      metadata: {
        provenance: { snapshotId: "qq-snap-1" },
      } as unknown as Extract<CapabilityResult<QqWorkspaceData>, { status: "ready" }>["metadata"],
    });
    render(
      await renderTraitPage({
        dataset: LOCAL_DATASET,
        trait: "250.2",
        searchParams: {
          plot: "qq",
          qqRank: "all-maf:3",
          view: "1",
          focus: "10:112998590:C:T",
          q: "TCF7L2",
          sort: "gene",
          page: "2",
          pageSize: "25",
        },
      }),
    );

    const copyBtn = screen.getByRole("button", { name: "Copy current view" });
    expect(copyBtn).toBeEnabled();
    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copiedUrl = new URL(writeText.mock.calls[0][0]);
    expect(copiedUrl.searchParams.get("plot")).toBe("qq");
    expect(copiedUrl.searchParams.get("qqRank")).toBe("all-maf:3");
    expect(copiedUrl.searchParams.get("focus")).toBe("10:112998590:C:T");
    expect(copiedUrl.searchParams.get("q")).toBe("TCF7L2");
    expect(copiedUrl.searchParams.get("sort")).toBe("gene");
    expect(copiedUrl.searchParams.get("page")).toBe("2");
    expect(copiedUrl.searchParams.get("pageSize")).toBe("25");
    expect(copiedUrl.searchParams.get("snapshot")).toBe("qq-snap-1");
  });

  it("preserves focus and table settings across Manhattan <-> QQ switcher links without clearing ?focus= on Public QQ", async () => {
    mocks.publicQq.current = { count: 1_000_000, lambda: 1.072 };
    mocks.publicQqStatus.current = "ready";
    render(
      await renderTraitPage({
        dataset: PUBLIC_DATASET,
        trait: "250.2",
        searchParams: {
          focus: "10:112998590:C:T",
          view: "1",
          q: "TCF7L2",
          sort: "gene",
          page: "2",
          pageSize: "25",
        },
      }),
    );

    const nav = screen.getByRole("navigation", { name: "Plot view" });
    const manhattanLink = nav.querySelector('a[aria-current="page"]')!;
    const qqLink = Array.from(nav.querySelectorAll("a")).find((a) => a.textContent === "QQ plot")!;

    const qqHref = new URL(qqLink.getAttribute("href")!, "http://localhost");
    expect(qqHref.searchParams.get("plot")).toBe("qq");
    expect(qqHref.searchParams.get("focus")).toBe("10:112998590:C:T");
    expect(qqHref.searchParams.get("q")).toBe("TCF7L2");
    expect(qqHref.searchParams.get("sort")).toBe("gene");
    expect(qqHref.searchParams.get("page")).toBe("2");
    expect(qqHref.searchParams.get("pageSize")).toBe("25");

    const manhattanHref = new URL(manhattanLink.getAttribute("href")!, "http://localhost");
    expect(manhattanHref.searchParams.get("plot")).toBeNull();
    expect(manhattanHref.searchParams.get("focus")).toBe("10:112998590:C:T");
    expect(manhattanHref.searchParams.get("q")).toBe("TCF7L2");
  });

  it("renders structured study metadata (category link, phenocode, genome build, and case/control counts) in the hero", async () => {
    mocks.getTraitSeries.mockReturnValue([
      makeSeries({
        phenocode: "557.1",
        trait: "557.1",
        traitLabel: "Celiac disease",
        category: "digestive",
        numCases: 1846,
        numControls: 333378,
        numSamples: 335224,
      }),
    ]);

    render(await renderTraitPage({ dataset: PUBLIC_DATASET, trait: "557.1", searchParams: {} }));

    const hero = screen.getByRole("region", { name: "Phenotype" });
    const categoryLink = hero.querySelector('a[href*="/phenotypes?cat=digestive"]');
    expect(categoryLink).not.toBeNull();
    expect(categoryLink).toHaveTextContent("Digestive");
    expect(hero).toHaveTextContent("557.1");
    expect(hero).toHaveTextContent("GRCh38");
    expect(hero).toHaveTextContent("1,846 cases · 333,378 controls");
  });

  it("loads the Manhattan workspace and full-series download links concurrently on local traits", async () => {
    let resolveWorkspace!: (value: CapabilityResult<FilteredWorkspaceData>) => void;
    let resolveFullSeries!: (value: null) => void;
    mocks.loadFilteredManhattanWorkspace.mockImplementationOnce(
      () => new Promise<CapabilityResult<FilteredWorkspaceData>>((resolve) => { resolveWorkspace = resolve; }),
    );
    mocks.fullSeriesDownloadLinks.mockImplementationOnce(
      () => new Promise<null>((resolve) => { resolveFullSeries = resolve; }),
    );

    const pending = renderTraitPage({ dataset: LOCAL_DATASET, trait: "250.2", searchParams: {} });
    await vi.waitFor(() => {
      expect(mocks.loadFilteredManhattanWorkspace).toHaveBeenCalledTimes(1);
      expect(mocks.fullSeriesDownloadLinks).toHaveBeenCalledTimes(1);
    });

    resolveWorkspace(WORKSPACE);
    resolveFullSeries(null);
    render(await pending);
    expect(screen.getByTestId("explorer")).toBeInTheDocument();
  });

  it("drops snapshot when switching Manhattan <-> QQ and renders sharedViewNotice and sourceChangedNotice in local QQ mode", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.loadQqWorkspace.mockResolvedValue({
        status: "ready",
        data: {} as QqWorkspaceData,
        metadata: {
          provenance: { snapshotId: "qq-snap-current" },
        } as unknown as Extract<CapabilityResult<QqWorkspaceData>, { status: "ready" }>["metadata"],
      });

      const first = render(
        await renderTraitPage({
          dataset: LOCAL_DATASET,
          trait: "250.2",
          searchParams: {
            plot: "qq",
            view: "1",
            q: "TCF7L2",
            sort: "bad-sort",
            snapshot: "manhattan-snap-old",
          },
        }),
      );

      // Shared-view invalid parameter notice and snapshot mismatch notice both render in local QQ mode.
      expect(screen.getByText(/Some settings in this shared link were invalid and were reset/i)).toBeInTheDocument();
      expect(screen.getByText(/source results have changed since this link was copied/i)).toBeInTheDocument();

      // Plot switcher links preserve query/focus/table settings but omit snapshot so tab switches never emit false alerts.
      const nav = screen.getByRole("navigation", { name: "Plot view" });
      for (const link of Array.from(nav.querySelectorAll("a"))) {
        const href = new URL(link.getAttribute("href")!, "http://localhost");
        expect(href.searchParams.has("snapshot")).toBe(false);
        expect(href.searchParams.get("q")).toBe("TCF7L2");
      }

      expect(consoleError).not.toHaveBeenCalled();
      first.unmount();

      // Matching snapshot suppresses the changed notice in local QQ mode.
      render(
        await renderTraitPage({
          dataset: LOCAL_DATASET,
          trait: "250.2",
          searchParams: {
            plot: "qq",
            view: "1",
            snapshot: "qq-snap-current",
          },
        }),
      );
      expect(screen.queryByText(/source results have changed since this link was copied/i)).not.toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });
});
