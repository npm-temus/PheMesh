import axe from "axe-core";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { DATASETS, LOCAL_DATASET, PUBLIC_DATASETS, getDataset } from "@/lib/datasets";
import * as localDatasetMetadata from "@/lib/pheweb/local-dataset";
import * as phewebPaths from "@/lib/pheweb/paths";
import AllDatasetsAboutRoute, { generateMetadata as allDatasetsAboutMetadata } from "@/app/(site)/about/all/page";
import { renderAboutPage, renderAllDatasetsAboutPage } from "./about";

const navigation = vi.hoisted(() => ({
  pathname: "/datasets/ukb-topmed/about",
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => navigation.pathname,
}));

vi.mock("@/lib/pheweb/queries", () => ({
  getAncestries: () => { throw new Error("Public About pages must not load results"); },
  getCatalogCounts: () => { throw new Error("Public About pages must not load results"); },
  getCoverageRange: () => { throw new Error("Public About pages must not load results"); },
}));

async function renderPublicAbout(datasetId: string) {
  const dataset = getDataset(datasetId)!;
  navigation.pathname = `/datasets/${dataset.id}/about`;
  const ui = await renderAboutPage({ dataset });
  return render(<DatasetProvider>{ui}</DatasetProvider>);
}

async function expectNoAxeViolations(container: HTMLElement) {
  const results = await axe.run(container, {
    rules: {
      // jsdom does not compute visual colour contrast; contrast tokens are verified in CSS + browser audit.
      "color-contrast": { enabled: false },
      region: { enabled: false },
    },
  });
  expect(results.violations).toEqual([]);
}

beforeEach(() => {
  navigation.pathname = "/datasets/ukb-topmed/about";
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("public source attribution and About layout", () => {
  it("renders UKB TOPMed verified metadata, attribution, scoped explore links, and zero axe violations", async () => {
    const { container } = await renderPublicAbout("ukb-topmed");

    expect(screen.getByRole("heading", { level: 1, name: "About PheMesh" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "UK Biobank TOPMed-imputed" })).toBeInTheDocument();
    expect(screen.getByText("Public · PheWeb 1")).toBeInTheDocument();
    expect(screen.getByText(/1,419 EHR-derived PheWAS codes/)).toBeInTheDocument();
    expect(screen.getByText(/pheweb\.org\/UKB-TOPMed\)/)).toBeInTheDocument();
    expect(screen.getByText(/Catalog summary; actual variant coverage and sample size can vary by phenotype\./)).toBeInTheDocument();

    const dl = container.querySelector("dl");
    expect(dl).not.toBeNull();
    expect(within(dl!).getByText("GRCh38")).toBeInTheDocument();
    expect(within(dl!).getByText("European")).toBeInTheDocument();
    expect(within(dl!).getByText("EHR & Disease")).toBeInTheDocument();
    expect(within(dl!).getByText("~1,400")).toBeInTheDocument();
    expect(within(dl!).getByText("57 million")).toBeInTheDocument();
    expect(within(dl!).getByText("~400,000")).toBeInTheDocument();

    const exploreNav = screen.getByRole("navigation", { name: "Explore this study" });
    expect(within(exploreNav).getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", "/datasets/ukb-topmed/phenotypes");
    expect(within(exploreNav).getByRole("link", { name: "View top hits" })).toHaveAttribute("href", "/datasets/ukb-topmed/top-hits");
    expect(within(exploreNav).queryByRole("link", { name: /Interaction analyses/i })).not.toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Study website and methods (opens in a new tab)" })).toHaveAttribute("href", "https://pheweb.org/UKB-TOPMed");
    expect(screen.getByRole("link", { name: "Source attribution and usage policies (opens in a new tab)" })).toHaveAttribute("href", "https://pheweb.org/UKB-TOPMed/about");

    await expectNoAxeViolations(container);
  });

  it("keeps BioBank Japan citation guidance and source links available without data", async () => {
    const { container } = await renderPublicAbout("bbj");
    expect(screen.getByText(/cite the relevant studies listed on the source phenotype page/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Source attribution and usage policies/ })).toHaveAttribute("href", "https://pheweb.jp/about");
    expect(screen.getByRole("link", { name: /Study website and methods/ })).toHaveAttribute("href", "https://pheweb.jp");
    expect(within(container.querySelector("dl")!).getByText("GRCh37")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /CC BY/ })).not.toBeInTheDocument();
  });

  it("shows CKB attribution, license, full-file access policy and build distinction", async () => {
    const { container } = await renderPublicAbout("ckb");
    expect(screen.getByRole("link", { name: /Source attribution and usage policies/ })).toHaveAttribute("href", "https://pheweb.ckbiobank.org/about");
    expect(screen.getByRole("link", { name: /CC BY 4.0 license/ })).toHaveAttribute("href", "https://creativecommons.org/licenses/by/4.0/");
    expect(screen.getByText(/Complete summary-statistic files are encrypted/)).toHaveTextContent("decrypted files may not be shared outside the immediate research group");
    expect(screen.getByText(/full downloads retain the build used in the relevant publication/)).toBeInTheDocument();
    expect(within(container.querySelector("dl")!).getByText("GRCh38")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("shows CLSA PheWeb 2 interactions navigation, overlapping-groups guidance, and citations", async () => {
    const { container } = await renderPublicAbout("clsa");
    expect(screen.getByText("Public · PheWeb 2")).toBeInTheDocument();
    const exploreNav = screen.getByRole("navigation", { name: "Explore this study" });
    expect(within(exploreNav).getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", "/datasets/clsa/phenotypes");
    expect(within(exploreNav).getByRole("link", { name: "View top hits" })).toHaveAttribute("href", "/datasets/clsa/top-hits");
    expect(within(exploreNav).getByRole("link", { name: "Interaction analyses" })).toHaveAttribute("href", "/datasets/clsa/interactions");
    expect(screen.getByText(/Overlapping analysis groups\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "interaction analyses" })).toHaveAttribute("href", "/datasets/clsa/interactions");
    expect(screen.getByText(/CLSA Methods Application 23ME002/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Source attribution and usage policies/ })).toHaveAttribute("href", "https://clsa-pheweb.cerc-genomic-medicine.ca/about");
    await expectNoAxeViolations(container);
  });

  it("shows UKB Imaging PheWeb 2 overlapping-groups guidance without any interaction links", async () => {
    const { container } = await renderPublicAbout("ukb-imaging");
    expect(screen.getByRole("heading", { level: 2, name: "UKB Imaging Atlas (DXA & Cardiac MRI)" })).toBeInTheDocument();
    expect(screen.getByText("Public · PheWeb 2")).toBeInTheDocument();

    const dl = container.querySelector("dl")!;
    expect(within(dl).getByText("GRCh38")).toBeInTheDocument();
    expect(within(dl).getByText("Multi-ancestry")).toBeInTheDocument();
    expect(within(dl).getByText("Imaging")).toBeInTheDocument();
    expect(within(dl).getByText("42 traits (294 series)")).toBeInTheDocument();
    expect(within(dl).getByText("~65,500")).toBeInTheDocument();

    const exploreNav = screen.getByRole("navigation", { name: "Explore this study" });
    expect(within(exploreNav).getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", "/datasets/ukb-imaging/phenotypes");
    expect(within(exploreNav).getByRole("link", { name: "View top hits" })).toHaveAttribute("href", "/datasets/ukb-imaging/top-hits");
    expect(within(exploreNav).queryByRole("link", { name: /Interaction/i })).not.toBeInTheDocument();

    expect(screen.getByText(/Overlapping analysis groups\./)).toBeInTheDocument();
    expect(screen.getByText(/same-study Miami and regional comparisons across analysis groups\./)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /interaction analyses/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Bellavance et al\. \(Nature Genetics, 2026\)/)).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it.each([
    {
      id: "finngen-r13",
      name: "FinnGen R13",
      ancestry: "European",
      modality: "EHR & Disease",
      participants: "500,186",
      phenotypes: "2,754",
      attribution: /Kurki et al\., Nature 613, 508-518 \(2023\)/,
      policyUrl: "https://www.finngen.fi/en/access_results",
    },
    {
      id: "finngen-mvp-ukbb",
      name: "FinnGen-MVP-UKBB Meta-Analysis",
      ancestry: "Multi-ancestry",
      modality: "EHR & Disease",
      participants: "~1.55 million",
      phenotypes: "450",
      attribution: /VA Million Veteran Program, and UK Biobank/,
      policyUrl: "https://www.finngen.fi/en/access_results",
    },
  ])("shows FinnGen badge, omits top-hits nav, and explains per-phenotype summaries for $id", async ({
    id,
    name,
    ancestry,
    modality,
    participants,
    phenotypes,
    attribution,
    policyUrl,
  }) => {
    const { container } = await renderPublicAbout(id);
    expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
    expect(screen.getByText("Public · FinnGen")).toBeInTheDocument();

    const dl = container.querySelector("dl")!;
    expect(within(dl).getByText("GRCh38")).toBeInTheDocument();
    expect(within(dl).getByText(ancestry)).toBeInTheDocument();
    expect(within(dl).getByText(modality)).toBeInTheDocument();
    expect(within(dl).getByText(participants)).toBeInTheDocument();
    expect(within(dl).getByText(phenotypes)).toBeInTheDocument();

    const exploreNav = screen.getByRole("navigation", { name: "Explore this study" });
    expect(within(exploreNav).getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", `/datasets/${id}/phenotypes`);
    expect(within(exploreNav).queryByRole("link", { name: /View top hits/i })).not.toBeInTheDocument();
    expect(within(exploreNav).queryByRole("link", { name: /Interaction/i })).not.toBeInTheDocument();

    expect(screen.getByText(/without a separate cross-phenotype top-hits summary endpoint\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "phenotype catalog" })).toHaveAttribute("href", `/datasets/${id}/phenotypes`);
    expect(screen.getByText(attribution)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Source attribution and usage policies/ })).toHaveAttribute("href", policyUrl);
    await expectNoAxeViolations(container);
  });

  it.each([
    {
      id: "tpmi",
      name: "Taiwan Precision Medicine Initiative",
      build: "GRCh38",
      ancestry: "East Asian",
      modality: "EHR & Disease",
      attribution: /10\.1038\/s41586-025-09350-y/,
      url: "https://pheweb.ibms.sinica.edu.tw",
    },
    {
      id: "estbb",
      name: "Estonian Biobank",
      build: "GRCh38",
      ancestry: "European",
      modality: "EHR & Disease",
      attribution: /10\.1101\/2025\.03\.18\.25324091v2/,
      url: "https://pheweb.gi.ut.ee",
    },
    {
      id: "estbb-ukb-nmr",
      name: "EstBB-UKBB NMR Metabolomics",
      build: "GRCh38",
      ancestry: "European",
      modality: "Metabolomics",
      attribution: /Tambets et al\./,
      url: "https://nmrmeta.gi.ut.ee",
    },
    {
      id: "koges",
      name: "KoGES (National Biobank of Korea)",
      build: "GRCh37",
      ancestry: "East Asian",
      modality: "Multi-domain",
      attribution: /Cell Genomics \(2022\)/,
      url: "https://koges.leelabsg.org",
    },
    {
      id: "cartagene",
      name: "CARTaGENE Quebec",
      build: "GRCh38",
      ancestry: "European",
      modality: "Multi-domain",
      attribution: /CARTaGENE PheWeb \(CERC Genomic Medicine\)/,
      url: "https://cartagene-pheweb.cerc-genomic-medicine.ca",
    },
    {
      id: "qgp",
      name: "Qatar Genome Programme (45 Traits)",
      build: "GRCh37",
      ancestry: "Middle Eastern",
      modality: "Biomarkers & Labs",
      attribution: /Thareja et al\., Nature Communications 12, 1250 \(2021\)/,
      url: "https://pheweb-qgptraits.qcri.org",
    },
  ])("renders verified PheWeb 1 metadata, ancestry/modality, and attribution for $id", async ({
    id,
    name,
    build,
    ancestry,
    modality,
    attribution,
    url,
  }) => {
    const { container } = await renderPublicAbout(id);
    expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
    expect(screen.getByText("Public · PheWeb 1")).toBeInTheDocument();

    const dl = container.querySelector("dl")!;
    expect(within(dl).getByText(build)).toBeInTheDocument();
    expect(within(dl).getByText(ancestry)).toBeInTheDocument();
    expect(within(dl).getByText(modality)).toBeInTheDocument();

    const exploreNav = screen.getByRole("navigation", { name: "Explore this study" });
    expect(within(exploreNav).getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", `/datasets/${id}/phenotypes`);
    expect(within(exploreNav).getByRole("link", { name: "View top hits" })).toHaveAttribute("href", `/datasets/${id}/top-hits`);
    expect(within(exploreNav).queryByRole("link", { name: /Interaction/i })).not.toBeInTheDocument();

    expect(screen.getByText(attribution)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Study website and methods/ })).toHaveAttribute("href", url);
    expect(screen.getByRole("link", { name: /Source attribution and usage policies/ })).toHaveAttribute("href", `${url}/about`);
    await expectNoAxeViolations(container);
  });

  it("uses clean h1 -> h2 -> h3 heading hierarchy and accessible new-tab cues on external source links", async () => {
    const { container } = await renderPublicAbout("ckb");
    const headings = [...container.querySelectorAll("h1, h2, h3, h4")].map((el) => [el.tagName, el.textContent]);
    expect(headings).toEqual([
      ["H1", "About PheMesh"],
      ["H2", "China Kadoorie Biobank"],
      ["H2", "Source attribution and data use"],
      ["H2", "Interpreting these results"],
      ["H3", "Scientific interpretation"],
      ["H3", "About this public view"],
      ["H2", "Authors, affiliations and citation"],
    ]);
    expect(screen.getByText(/Data & AI, Temus, Singapore/)).toBeInTheDocument();
    expect(screen.getByText(/Precision Health Research, Singapore \(PRECISE\), Singapore/)).toBeInTheDocument();
    expect(screen.getByText(/Lee Kong Chian School of Medicine, Nanyang Technological University, Singapore/)).toBeInTheDocument();

    const link = screen.getByRole("link", { name: "Study website and methods (opens in a new tab)" });
    expect(link).toHaveAttribute("href", "https://pheweb.ckbiobank.org");
    expect(link.textContent).not.toContain("↗");
    expect(link.querySelector(".sr-only")?.textContent).toBe(" (opens in a new tab)");

    const policyLink = screen.getByRole("link", { name: "Source attribution and usage policies (opens in a new tab)" });
    expect(policyLink.textContent).not.toContain("↗");
    expect(policyLink.querySelector(".sr-only")?.textContent).toBe(" (opens in a new tab)");

    const licenseLink = screen.getByRole("link", { name: "CC BY 4.0 license (opens in a new tab)" });
    expect(licenseLink.textContent).not.toContain("↗");
    expect(licenseLink.querySelector(".sr-only")?.textContent).toBe(" (opens in a new tab)");

    expect(container.textContent).not.toContain("↗");
  });
});

describe("All datasets About page", () => {
  it("renders the federated overview, all public biobanks, authorship, zero arrows, and zero axe violations when no local release is mounted", async () => {
    vi.spyOn(phewebPaths, "hasLocalRelease").mockReturnValue(false);
    navigation.pathname = "/about/all";

    const metadata = await allDatasetsAboutMetadata();
    expect(metadata.title).toBe("About · All datasets · PheMesh");
    expect(metadata.description).toContain(`${PUBLIC_DATASETS.length} datasets`);

    const ui = await AllDatasetsAboutRoute();
    const { container } = render(<DatasetProvider localAvailable={false}>{ui}</DatasetProvider>);

    const headings = [...container.querySelectorAll("h1, h2, h3, h4")].map((el) => [el.tagName, el.textContent]);
    expect(headings).toEqual([
      ["H1", "About PheMesh"],
      ["H2", "All datasets"],
      ["H2", "Connected datasets"],
      ["H2", "Interpreting cross-biobank results"],
      ["H3", "Statistical governance"],
      ["H3", "About federated views"],
      ["H2", "Authors, affiliations and citation"],
    ]);

    expect(screen.getByText(`${PUBLIC_DATASETS.length} public biobanks`)).toBeInTheDocument();
    expect(screen.queryByText("1 local release")).not.toBeInTheDocument();
    expect(within(container.querySelector("dl")!).getByText("None mounted")).toBeInTheDocument();

    const exploreNav = screen.getByRole("navigation", { name: "Explore all datasets" });
    expect(within(exploreNav).getByRole("link", { name: "Search all datasets" })).toHaveAttribute("href", "/search");
    expect(within(exploreNav).getByRole("link", { name: "Compare a variant" })).toHaveAttribute("href", "/variants/compare");
    expect(within(exploreNav).queryByRole("link", { name: /study details/i })).not.toBeInTheDocument();

    for (const dataset of PUBLIC_DATASETS) {
      expect(screen.getByRole("link", { name: dataset.name })).toHaveAttribute("href", `/datasets/${dataset.id}/about`);
    }
    expect(screen.queryByRole("link", { name: LOCAL_DATASET.name })).not.toBeInTheDocument();
    expect(container.textContent).not.toContain("↗");

    await expectNoAxeViolations(container);
  });

  it("includes the mounted local release in the All datasets About summary and connected studies list", async () => {
    const local = { ...LOCAL_DATASET, name: "Mounted cohort R1", shortName: "Cohort R1" };
    vi.spyOn(phewebPaths, "hasLocalRelease").mockReturnValue(true);
    vi.spyOn(localDatasetMetadata, "getLocalDataset").mockReturnValue(local);
    navigation.pathname = "/about/all";

    const metadata = await allDatasetsAboutMetadata();
    expect(metadata.description).toContain(`${DATASETS.length} datasets`);

    const ui = await renderAllDatasetsAboutPage();
    const { container } = render(<DatasetProvider localDataset={local} localAvailable>{ui}</DatasetProvider>);

    expect(screen.getByText("1 local release")).toBeInTheDocument();
    expect(within(container.querySelector("dl")!).getByText(String(DATASETS.length))).toBeInTheDocument();
    expect(within(container.querySelector("dl")!).getByText("Cohort R1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Cohort R1 study details" })).toHaveAttribute("href", "/about");
    expect(screen.getByRole("link", { name: "Mounted cohort R1" })).toHaveAttribute("href", "/about");
    expect(container.textContent).not.toContain("↗");

    await expectNoAxeViolations(container);
  });
});
