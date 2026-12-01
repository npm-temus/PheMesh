import axe from "axe-core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DATASETS, LOCAL_DATASET, PUBLIC_DATASETS } from "@/lib/datasets";
import { DatasetDirectory } from "./DatasetDirectory";

async function axeViolations(container: HTMLElement) {
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

describe("DatasetDirectory", () => {
  it("renders all other cohorts with ancestry/modality tags, omits the current cohort, and passes axe", async () => {
    const { container } = render(<DatasetDirectory currentDatasetId="ukb-topmed" />);
    const region = screen.getByRole("region", { name: "Explore other datasets" });

    const otherDatasets = DATASETS.filter((dataset) => dataset.id !== "ukb-topmed");
    expect(within(region).getAllByRole("listitem")).toHaveLength(otherDatasets.length + 1);
    expect(within(region).queryByRole("link", { name: /UK Biobank TOPMed-imputed/ })).not.toBeInTheDocument();

    expect(within(region).getByRole("link", { name: /FinnGen R13/ })).toHaveAttribute(
      "href",
      "/datasets/finngen-r13",
    );
    expect(within(region).getByRole("link", { name: /Local dataset/ })).toHaveAttribute("href", "/local");
    expect(within(region).getByRole("link", { name: /Search across all 20 datasets/ })).toHaveAttribute(
      "href",
      "/search",
    );

    expect(await axeViolations(container)).toEqual([]);
  });

  it("filters cohorts by ancestry, Omics & Imaging, and Local while keeping the search banner visible", async () => {
    const user = userEvent.setup();
    const { container } = render(<DatasetDirectory currentDatasetId="ukb-topmed" />);
    const filterGroup = screen.getByRole("group", { name: "Filter other datasets" });

    const allBtn = within(filterGroup).getByRole("button", { name: /All\s+19/ });
    const eastAsianBtn = within(filterGroup).getByRole("button", { name: /East Asian\s+4/ });
    const europeanBtn = within(filterGroup).getByRole("button", { name: /European\s+5/ });
    const multiBtn = within(filterGroup).getByRole("button", { name: /Multi-ancestry\s+5/ });
    const middleEasternBtn = within(filterGroup).getByRole("button", { name: /Middle Eastern\s+1/ });
    const omicsBtn = within(filterGroup).getByRole("button", { name: /Omics & Imaging\s+5/ });
    const localBtn = within(filterGroup).getByRole("button", { name: /Local\s+1/ });

    expect(allBtn).toHaveAttribute("aria-pressed", "true");

    await user.click(eastAsianBtn);
    expect(eastAsianBtn).toHaveAttribute("aria-pressed", "true");
    expect(allBtn).toHaveAttribute("aria-pressed", "false");
    // 4 East Asian cohorts + 1 always-visible search banner
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByRole("link", { name: /Taiwan Precision Medicine Initiative/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /KoGES/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /FinnGen R13/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Search across all 20 datasets/ })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Showing 4 of 19 other cohorts");

    await user.click(omicsBtn);
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByRole("link", { name: /EstBB-UKBB NMR Metabolomics/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /HELIOS Singapore Metabolomics/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /UKB Imaging Atlas/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /MGI BioVU Labs Meta/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Qatar Genome Programme/ })).toBeInTheDocument();

    await user.click(middleEasternBtn);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("link", { name: /Qatar Genome Programme/ })).toBeInTheDocument();

    await user.click(europeanBtn);
    expect(screen.getAllByRole("listitem")).toHaveLength(6);

    await user.click(multiBtn);
    expect(screen.getAllByRole("listitem")).toHaveLength(6);

    await user.click(localBtn);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("link", { name: /Local dataset/ })).toBeInTheDocument();

    await user.click(allBtn);
    expect(screen.getAllByRole("listitem")).toHaveLength(20);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("omits unsupplied participant counts and shows Build N/A for unknown genome builds", () => {
    const unconfirmedLocal = {
      ...LOCAL_DATASET,
      name: "Mounted Cohort Alpha",
      participants: "Not supplied",
      genomeBuild: null,
    };
    const { rerender } = render(
      <DatasetDirectory currentDatasetId="finngen-r13" localDataset={unconfirmedLocal} />,
    );

    const localLink = screen.getByRole("link", { name: /Mounted Cohort Alpha/ });
    expect(localLink).toHaveAttribute("href", "/local");
    expect(within(localLink).getByText("Build N/A")).toBeInTheDocument();
    expect(within(localLink).getByText("Local")).toBeInTheDocument();
    expect(within(localLink).queryByText(/participants/)).not.toBeInTheDocument();
    expect(within(localLink).queryByText("Multi-domain")).not.toBeInTheDocument();

    rerender(
      <DatasetDirectory
        currentDatasetId="finngen-r13"
        localDataset={{ ...unconfirmedLocal, participants: "12,345", genomeBuild: "GRCh38" }}
      />,
    );
    const updatedLink = screen.getByRole("link", { name: /Mounted Cohort Alpha/ });
    expect(within(updatedLink).getByText("GRCh38")).toBeInTheDocument();
    expect(within(updatedLink).getByText("12,345 participants")).toBeInTheDocument();
  });

  it("omits the local dataset card, Local filter, and counts only public biobanks when localDataset is null", () => {
    render(<DatasetDirectory currentDatasetId="ukb-topmed" localDataset={null} />);
    const region = screen.getByRole("region", { name: "Explore other datasets" });
    const filterGroup = screen.getByRole("group", { name: "Filter other datasets" });

    expect(within(region).queryByRole("link", { name: /Local dataset/ })).not.toBeInTheDocument();
    expect(within(filterGroup).queryByRole("button", { name: /^Local\b/ })).not.toBeInTheDocument();
    expect(
      within(filterGroup).getByRole("button", { name: new RegExp(`All\\s+${PUBLIC_DATASETS.length - 1}`) }),
    ).toBeInTheDocument();
    expect(
      within(region).getByRole("link", { name: new RegExp(`Search across all ${PUBLIC_DATASETS.length} datasets`) }),
    ).toBeInTheDocument();
  });
});
