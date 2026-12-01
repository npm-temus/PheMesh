import { render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { DATASETS, LOCAL_DATASET, PUBLIC_DATASETS, getDataset } from "@/lib/datasets";
import type { HomeSummary } from "@/lib/pheweb/home-summary";
import * as localDatasetModule from "@/lib/pheweb/local-dataset";
import { NoValidReleaseError } from "@/lib/pheweb/paths";

const mocks = vi.hoisted(() => ({
  pathname: "/",
  getCatalogCounts: vi.fn(),
  getHomeSummary: vi.fn(),
  loadDatasetReleaseNotes: vi.fn(),
  hasLocalRelease: vi.fn(() => true),
}));

vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));
vi.mock("@/lib/pheweb/dataset-context", () => ({
  withDatasetData: async (_dataset: unknown, _view: unknown, run: () => Promise<unknown>) => run(),
}));
vi.mock("@/lib/pheweb/queries", () => ({
  getCatalogCounts: mocks.getCatalogCounts,
}));
vi.mock("@/lib/pheweb/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pheweb/paths")>();
  return {
    ...actual,
    hasLocalRelease: mocks.hasLocalRelease,
  };
});
vi.mock("@/lib/pheweb/home-summary", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pheweb/home-summary")>();
  return {
    ...actual,
    getHomeSummary: mocks.getHomeSummary,
  };
});
vi.mock("@/lib/release-notes-source", () => ({
  loadDatasetReleaseNotes: mocks.loadDatasetReleaseNotes,
}));
vi.mock("@/components/SearchBar", () => ({
  default: ({ variant }: { variant?: string }) => (
    <div data-testid="search-bar" data-variant={variant} />
  ),
}));

import { renderHomePage } from "./home";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

beforeEach(() => {
  mocks.pathname = "/";
  mocks.hasLocalRelease.mockReset().mockReturnValue(true);
  mocks.loadDatasetReleaseNotes.mockResolvedValue({ releases: [], notices: [] });
});

describe("renderHomePage", () => {
  it("renders UKB TOPMed with non-breaking heading, search bar, example chips, strongest signals, and dataset directory", async () => {
    const dataset = getDataset("ukb-topmed")!;
    mocks.pathname = `/datasets/${dataset.id}`;
    mocks.getCatalogCounts.mockReturnValue({ traits: 1419, ancestries: 1, series: 1419 });

    const summary: HomeSummary = {
      phenotypesWithHits: 842,
      totalPeaks: 12450,
      examples: [
        { kind: "phenotype", label: "Type 2 diabetes", href: "/pheno/250.2" },
        { kind: "gene", label: "TCF7L2", href: "/gene/TCF7L2" },
        { kind: "variant", label: "rs7903146", href: "/variant/10%3A112998590%3AC%3AT" },
      ],
      topSignals: [
        {
          trait: "250.2",
          traitLabel: "Type 2 diabetes",
          category: "endocrine/metabolic",
          ancestry: "study-cohort",
          numPeaks: 86,
          pval: 1.2e-185,
          variantId: "10:112998590:C:T",
          rsid: "rs7903146",
          nearestGene: "TCF7L2",
        },
        {
          trait: "272.1",
          traitLabel: "Hyperlipidemia",
          category: "endocrine|metabolic",
          ancestry: "study-cohort",
          numPeaks: 54,
          pval: 4.5e-92,
          variantId: "19:44908684:T:C",
          rsid: null,
          nearestGene: "APOE",
        },
        {
          trait: "custom_trait",
          traitLabel: "Custom biomarker",
          category: null,
          ancestry: "study-cohort",
          numPeaks: 0,
          pval: 2.1e-6,
          variantId: "1:123456:A:G",
          rsid: null,
          nearestGene: null,
        },
      ],
    };
    mocks.getHomeSummary.mockReturnValue(summary);

    const { container } = render(<DatasetProvider>{await renderHomePage({ dataset })}</DatasetProvider>);

    // Non-breaking hyphen keeps `TOPMed-imputed` unbroken and preserves `association results`.
    const heading = screen.getByRole("heading", { level: 1 });
    const expectedNonBreakingName = dataset.name.replace(/-/g, "\u2011");
    expect(heading).toHaveTextContent(`Explore ${expectedNonBreakingName} association results`);
    expect(heading.textContent).not.toContain("TOPMed-imputed");

    // Concise cohort subtitle and structured dataset metadata without repeating the search placeholder.
    expect(
      screen.getByText("EHR-derived PheWAS in White British participants, analyzed with SAIGE."),
    ).toBeInTheDocument();
    const datasetDetails = screen.getByLabelText("Dataset details");
    expect(within(datasetDetails).getByText("GRCh38")).toBeInTheDocument();
    expect(within(datasetDetails).getByText("European")).toBeInTheDocument();
    expect(within(datasetDetails).getByText("EHR & Disease")).toBeInTheDocument();
    expect(within(datasetDetails).getByText("57M variants")).toBeInTheDocument();
    expect(within(datasetDetails).getByText("~400,000 participants")).toBeInTheDocument();
    expect(screen.getByTestId("search-bar")).toHaveAttribute("data-variant", "hero");

    // Hero stays focused on search, examples, and a lightweight cross-dataset search link without redundant metric cards.
    const heroSection = screen.getByRole("region", {
      name: `Explore ${expectedNonBreakingName} association results`,
    });
    expect(
      within(heroSection).getByRole("link", { name: new RegExp(`^Search all ${DATASETS.length} datasets$`) }),
    ).toHaveAttribute("href", "/search");
    expect(screen.queryByLabelText("Dataset summary metrics")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Search scope" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Study cohorts/i)).not.toBeInTheDocument();

    // Example search chips are dataset-scoped clickable links.
    const examplesGroup = screen.getByRole("group", { name: "Example searches" });
    expect(within(examplesGroup).getByRole("link", { name: /Type 2 diabetes/ })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/pheno/250.2",
    );
    expect(within(examplesGroup).getByRole("link", { name: /TCF7L2/ })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/gene/TCF7L2",
    );
    expect(within(examplesGroup).getByRole("link", { name: /rs7903146/ })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/variant/10%3A112998590%3AC%3AT",
    );

    // Symmetrical Quick Access cards (no Interactions on pheweb1).
    expect(screen.getByText("1,419 phenotypes · 842 with genome-wide hits")).toBeInTheDocument();
    expect(screen.getByText("12,450 genome-wide loci")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Interactions/ })).not.toBeInTheDocument();

    // Strongest signals table with dataset-scoped phenotype, gene, and variant links.
    const signalsSection = screen.getByRole("region", { name: "Strongest signals" });
    expect(within(signalsSection).getByRole("link", { name: /All top hits/ })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/top-hits",
    );
    expect(within(signalsSection).getByRole("link", { name: "Type 2 diabetes" })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/pheno/250.2",
    );
    expect(within(signalsSection).getByRole("link", { name: "TCF7L2" })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/gene/TCF7L2",
    );
    expect(within(signalsSection).getByRole("link", { name: "rs7903146" })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/variant/10%3A112998590%3AC%3AT",
    );
    expect(within(signalsSection).getByRole("link", { name: "19:44908684:T:C" })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed/variant/19%3A44908684%3AT%3AC",
    );
    expect(within(signalsSection).getByText("Endocrine/metabolic")).toBeInTheDocument();
    expect(within(signalsSection).getByText("Endocrine / metabolic")).toBeInTheDocument();
    expect(within(signalsSection).getByText("86")).toBeInTheDocument();

    // Dataset directory surfaces the other 6 studies plus the cross-dataset search CTA card and omits the active one.
    const directory = screen.getByRole("region", { name: "Explore other datasets" });
    expect(within(directory).getByRole("link", { name: new RegExp(`^Search all ${DATASETS.length} datasets$`) })).toHaveAttribute(
      "href",
      "/search",
    );
    expect(within(directory).getByRole("link", { name: new RegExp(`Search across all ${DATASETS.length} datasets`) })).toHaveAttribute(
      "href",
      "/search",
    );
    const otherDatasets = DATASETS.filter((entry) => entry.id !== dataset.id);
    expect(within(directory).getAllByRole("listitem")).toHaveLength(otherDatasets.length + 1);
    for (const other of otherDatasets) {
      expect(
        within(directory).getByRole("link", { name: new RegExp(`^${escapeRegExp(other.name)}(?:\\s|$)`) }),
      ).toHaveAttribute("href", other.source === "local" ? "/local" : `/datasets/${other.id}`);
    }
    expect(
      within(directory).queryByRole("link", { name: new RegExp(`^${escapeRegExp(dataset.name)}(?:\\s|$)`) }),
    ).not.toBeInTheDocument();

    // Heading hierarchy stays clean (h1 -> h2) and passes axe-core checks.
    const headings = [...container.querySelectorAll("h1, h2, h3, h4")].map((el) => el.tagName);
    expect(headings).toEqual(["H1", "H2", "H2", "H2"]);
    const axeResult = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(axeResult.violations).toEqual([]);
  });

  it("renders CLSA PheWeb 2 with analysis groups metadata and Interactions quick link", async () => {
    const dataset = getDataset("clsa")!;
    mocks.pathname = `/datasets/${dataset.id}`;
    mocks.getCatalogCounts.mockReturnValue({ traits: 245, ancestries: 6, series: 1470 });
    mocks.getHomeSummary.mockReturnValue({
      phenotypesWithHits: 91,
      totalPeaks: 0,
      examples: [],
      topSignals: [],
    } satisfies HomeSummary);

    render(<DatasetProvider>{await renderHomePage({ dataset })}</DatasetProvider>);

    expect(
      screen.getByRole("heading", { level: 1, name: /Explore Canadian Longitudinal Study on Aging association results/ }),
    ).toBeInTheDocument();

    const details = screen.getByLabelText("Dataset details");
    expect(within(details).getByText("Multi-ancestry")).toBeInTheDocument();
    expect(within(details).getByText("Multi-domain")).toBeInTheDocument();
    expect(within(details).getByText("6 analysis groups")).toBeInTheDocument();
    expect(within(details).getByText("Additive & G×E")).toBeInTheDocument();

    // Third Quick Access card appears only for PheWeb 2 studies with interaction support.
    const quickAccess = screen.getByRole("region", { name: "Common views" });
    expect(within(quickAccess).getAllByRole("link")).toHaveLength(3);
    const interactionsLink = within(quickAccess).getByRole("link", { name: /Interactions/ });
    expect(interactionsLink).toHaveAttribute("href", "/datasets/clsa/interactions");
    expect(within(interactionsLink).getByText("Gene × environment")).toBeInTheDocument();

    // Top hits card falls back gracefully to threshold metadata when peaks count is 0.
    expect(screen.getByText("p ≤ 5×10⁻⁸")).toBeInTheDocument();

    // Empty topSignals omits Strongest signals section cleanly.
    expect(screen.queryByRole("region", { name: "Strongest signals" })).not.toBeInTheDocument();
  });

  it("renders UKB Imaging PheWeb 2 with Ancestry & Sex metadata and a balanced 2-card Quick Access without Interactions", async () => {
    const dataset = getDataset("ukb-imaging")!;
    mocks.pathname = `/datasets/${dataset.id}`;
    mocks.getCatalogCounts.mockReturnValue({ traits: 42, ancestries: 7, series: 294 });
    mocks.getHomeSummary.mockReturnValue({
      phenotypesWithHits: 38,
      totalPeaks: 512,
      examples: [],
      topSignals: [],
    } satisfies HomeSummary);

    const { container } = render(<DatasetProvider>{await renderHomePage({ dataset })}</DatasetProvider>);

    const details = screen.getByLabelText("Dataset details");
    expect(within(details).getByText("GRCh38")).toBeInTheDocument();
    expect(within(details).getByText("Multi-ancestry")).toBeInTheDocument();
    expect(within(details).getByText("Imaging")).toBeInTheDocument();
    expect(within(details).getByText("~65,500 participants")).toBeInTheDocument();
    expect(within(details).getByText("7 analysis groups")).toBeInTheDocument();
    expect(within(details).getByText("Ancestry & Sex")).toBeInTheDocument();
    expect(within(details).queryByText("Additive & G×E")).not.toBeInTheDocument();

    const quickAccess = screen.getByRole("region", { name: "Common views" });
    expect(within(quickAccess).getAllByRole("link")).toHaveLength(2);
    expect(within(quickAccess).getByRole("link", { name: /Browse all phenotypes/ })).toHaveAttribute(
      "href",
      "/datasets/ukb-imaging/phenotypes",
    );
    expect(within(quickAccess).getByRole("link", { name: /Top hits/ })).toHaveAttribute(
      "href",
      "/datasets/ukb-imaging/top-hits",
    );
    expect(within(quickAccess).queryByRole("link", { name: /Interactions/ })).not.toBeInTheDocument();

    const axeResult = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(axeResult.violations).toEqual([]);
  });

  it("renders FinnGen R13 without Top hits and balances Quick Access with About & citations", async () => {
    const dataset = getDataset("finngen-r13")!;
    mocks.pathname = `/datasets/${dataset.id}`;
    mocks.getCatalogCounts.mockReturnValue({ traits: 2754, ancestries: 1, series: 2754 });
    mocks.getHomeSummary.mockReturnValue({
      phenotypesWithHits: 1210,
      totalPeaks: 9840,
      examples: [],
      topSignals: [],
    } satisfies HomeSummary);

    const { container } = render(<DatasetProvider>{await renderHomePage({ dataset })}</DatasetProvider>);

    const details = screen.getByLabelText("Dataset details");
    expect(within(details).getByText("GRCh38")).toBeInTheDocument();
    expect(within(details).getByText("European")).toBeInTheDocument();
    expect(within(details).getByText("EHR & Disease")).toBeInTheDocument();
    expect(within(details).getByText("~21M variants")).toBeInTheDocument();
    expect(within(details).getByText("500,186 participants")).toBeInTheDocument();
    expect(within(details).queryByText("Additive & G×E")).not.toBeInTheDocument();
    expect(within(details).queryByText("Ancestry & Sex")).not.toBeInTheDocument();

    const quickAccess = screen.getByRole("region", { name: "Common views" });
    expect(within(quickAccess).getAllByRole("link")).toHaveLength(2);
    expect(within(quickAccess).getByRole("link", { name: /Browse all phenotypes/ })).toHaveAttribute(
      "href",
      "/datasets/finngen-r13/phenotypes",
    );
    const aboutCard = within(quickAccess).getByRole("link", { name: /About & citations/ });
    expect(aboutCard).toHaveAttribute("href", "/datasets/finngen-r13/about");
    expect(within(aboutCard).getByText("FinnGen · GRCh38")).toBeInTheDocument();
    expect(within(quickAccess).queryByRole("link", { name: /Top hits/ })).not.toBeInTheDocument();
    expect(within(quickAccess).queryByRole("link", { name: /Interactions/ })).not.toBeInTheDocument();

    // Empty topSignals omits Strongest signals cleanly without orphan heading or section.
    expect(screen.queryByRole("region", { name: "Strongest signals" })).not.toBeInTheDocument();
    const axeResult = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(axeResult.violations).toEqual([]);
  });

  it("renders local dataset with ancestries metadata, locus example, and omits empty Strongest signals", async () => {
    mocks.pathname = "/local";
    mocks.getCatalogCounts.mockReturnValue({ traits: 52, ancestries: 4, series: 208 });
    mocks.getHomeSummary.mockReturnValue({
      phenotypesWithHits: 18,
      totalPeaks: 64,
      examples: [
        { kind: "locus", label: "chr15:48.0-48.3 Mb", href: "/region/bmi/15%3A48000000-48300000" },
      ],
      topSignals: [],
    } satisfies HomeSummary);

    render(<DatasetProvider>{await renderHomePage({ dataset: LOCAL_DATASET })}</DatasetProvider>);

    expect(screen.getByRole("heading", { level: 1, name: "Explore Local dataset association results" })).toBeInTheDocument();
    expect(screen.getByText(LOCAL_DATASET.description)).toBeInTheDocument();
    const localDetails = screen.getByLabelText("Dataset details");
    expect(within(localDetails).getByText("GRCh38")).toBeInTheDocument();
    expect(within(localDetails).getByText("4 ancestries")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /chr15:48\.0-48\.3 Mb/ })).toHaveAttribute(
      "href",
      "/region/bmi/15%3A48000000-48300000",
    );
    expect(screen.getByText("The strongest associations across every phenotype and ancestry.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Interactions/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Strongest signals" })).not.toBeInTheDocument();
  });

  it("preserves the unreadable-data operational notice when no valid release exists", async () => {
    mocks.getCatalogCounts.mockImplementation(() => {
      throw new NoValidReleaseError("No valid PheWeb release");
    });

    render(<DatasetProvider>{await renderHomePage({ dataset: LOCAL_DATASET })}</DatasetProvider>);

    expect(screen.getByText(/No local association dataset is currently available/)).toBeInTheDocument();
    expect(mocks.getHomeSummary).not.toHaveBeenCalled();
  });

  it("includes ?ancestry= on Strongest signals phenotype links for multi-stratum datasets", async () => {
    const dataset = getDataset("clsa")!;
    mocks.pathname = `/datasets/${dataset.id}`;
    mocks.getCatalogCounts.mockReturnValue({ traits: 245, ancestries: 6, series: 1470 });
    mocks.getHomeSummary.mockReturnValue({
      phenotypesWithHits: 91,
      totalPeaks: 12,
      examples: [],
      topSignals: [
        {
          trait: "bmi",
          traitLabel: "Body mass index",
          category: "Anthropometry",
          ancestry: "euro-female",
          numPeaks: 12,
          pval: 1e-40,
          variantId: "16-53767042-T-C",
          rsid: "rs1421085",
          nearestGene: "FTO",
        },
      ],
    } satisfies HomeSummary);

    render(<DatasetProvider>{await renderHomePage({ dataset })}</DatasetProvider>);

    const signalsSection = screen.getByRole("region", { name: "Strongest signals" });
    expect(within(signalsSection).getByRole("link", { name: "Body mass index" })).toHaveAttribute(
      "href",
      "/datasets/clsa/pheno/bmi?ancestry=euro-female",
    );
  });

  it("uses runtime mounted local dataset metadata in DatasetDirectory and shows Build N/A when genomeBuild is null", async () => {
    const dataset = getDataset("ukb-topmed")!;
    mocks.pathname = `/datasets/${dataset.id}`;
    mocks.getCatalogCounts.mockReturnValue({ traits: 100, ancestries: 1, series: 100 });
    mocks.getHomeSummary.mockReturnValue({
      phenotypesWithHits: 10,
      totalPeaks: 20,
      examples: [],
      topSignals: [],
    } satisfies HomeSummary);

    const localSpy = vi.spyOn(localDatasetModule, "getLocalDataset").mockReturnValue({
      ...LOCAL_DATASET,
      name: "Custom Cohort Study",
      shortName: "Custom Cohort",
      description: "Custom mounted cohort description.",
      participants: "12,345",
      genomeBuild: "GRCh38",
    });

    try {
      const first = render(<DatasetProvider>{await renderHomePage({ dataset })}</DatasetProvider>);
      const directory = screen.getByRole("region", { name: "Explore other datasets" });
      expect(within(directory).getByRole("link", { name: /Custom Cohort Study/ })).toHaveAttribute("href", "/local");
      expect(within(directory).getByText("Custom mounted cohort description.")).toBeInTheDocument();
      expect(within(directory).getByText("12,345 participants")).toBeInTheDocument();
      first.unmount();

      // Invalid dataset.json (genomeBuild: null): shows Build N/A instead of hardcoded GRCh38.
      localSpy.mockReturnValue({
        ...LOCAL_DATASET,
        genomeBuild: null,
      });
      render(<DatasetProvider>{await renderHomePage({ dataset })}</DatasetProvider>);
      const invalidDirectory = screen.getByRole("region", { name: "Explore other datasets" });
      const localCard = within(invalidDirectory).getByRole("link", { name: /Local dataset/ });
      expect(within(localCard).getByText("Build N/A")).toBeInTheDocument();
      expect(within(localCard).queryByText("GRCh38")).not.toBeInTheDocument();
    } finally {
      localSpy.mockRestore();
    }
  });

  it("omits the local dataset from public home pages and counts only public biobanks when no local release is mounted", async () => {
    const dataset = getDataset("ukb-topmed")!;
    mocks.pathname = `/datasets/${dataset.id}`;
    mocks.hasLocalRelease.mockReturnValue(false);
    mocks.getCatalogCounts.mockReturnValue({ traits: 100, ancestries: 1, series: 100 });
    mocks.getHomeSummary.mockReturnValue({
      phenotypesWithHits: 10,
      totalPeaks: 20,
      examples: [],
      topSignals: [],
    } satisfies HomeSummary);

    render(<DatasetProvider localAvailable={false}>{await renderHomePage({ dataset })}</DatasetProvider>);

    const heroSection = screen.getByRole("region", {
      name: `Explore ${dataset.name.replace(/-/g, "\u2011")} association results`,
    });
    expect(
      within(heroSection).getByRole("link", { name: new RegExp(`^Search all ${PUBLIC_DATASETS.length} datasets$`) }),
    ).toHaveAttribute("href", "/search");

    const directory = screen.getByRole("region", { name: "Explore other datasets" });
    expect(within(directory).queryByRole("link", { name: /Local dataset/ })).not.toBeInTheDocument();
    expect(within(directory).queryByRole("button", { name: /^Local\b/ })).not.toBeInTheDocument();
    expect(
      within(directory).getByRole("link", { name: new RegExp(`Search across all ${PUBLIC_DATASETS.length} datasets`) }),
    ).toHaveAttribute("href", "/search");
  });
});
