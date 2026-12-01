import axe from "axe-core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DATASETS, LOCAL_DATASET, getDataset } from "@/lib/datasets";
import { DirectorySection } from "./directory-section";
import { orderDatasets, toDirectoryItems } from "./format";
import { ResultsToolbar } from "./results-toolbar";

const datasetsWithLocalCount = DATASETS.map((dataset) =>
  dataset.source === "local" ? { ...dataset, participants: "12,345" } : dataset,
);
const publicDatasets = DATASETS.filter((dataset) => dataset.source === "public");

async function axeViolations(container: HTMLElement) {
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

function renderedRowIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll("tbody tr[id]")].map((row) => row.id);
}

describe("DirectorySection", () => {
  it("renders public datasets first with ancestry/modality badges, shows local holdings, and passes axe", async () => {
    const items = toDirectoryItems(orderDatasets(datasetsWithLocalCount));
    const { container } = render(<DirectorySection items={items} />);

    expect(renderedRowIds(container)).toEqual([
      ...publicDatasets.map((dataset) => `dataset-${dataset.id}`),
      "dataset-local",
    ]);

    const headers = [...container.querySelectorAll("thead th")];
    expect(headers.map((th) => th.textContent?.trim())).toEqual([
      "Dataset",
      "Source",
      "Build",
      "Phenotypes",
      "Variants",
      "Participants",
      "Action",
    ]);
    for (const th of headers) {
      expect(th).toHaveAttribute("scope", "col");
    }

    const status = screen.getAllByRole("status");
    expect(status).toHaveLength(1);
    expect(status[0]).toHaveTextContent(`${DATASETS.length} datasets · Choose a study or search them all`);

    const localRow = container.querySelector("#dataset-local") as HTMLElement;
    expect(localRow).not.toBeNull();
    expect(localRow.querySelector('td[colspan="3"]')).toBeNull();
    expect(within(localRow).getByText("12,345")).toBeInTheDocument();
    expect(within(localRow).getByText("Local")).toBeInTheDocument();
    expect(within(localRow).getByText("Mounted on this server")).toBeInTheDocument();
    expect(within(localRow).getByText("Local release")).toBeInTheDocument();
    expect(within(localRow).getByRole("link", { name: `Explore ${LOCAL_DATASET.name}` })).toHaveAttribute("href", "/local");

    const topmed = getDataset("ukb-topmed")!;
    const topmedRow = container.querySelector("#dataset-ukb-topmed") as HTMLElement;
    expect(within(topmedRow).getByRole("link", { name: `Explore ${topmed.name}` })).toHaveAttribute(
      "href",
      "/datasets/ukb-topmed",
    );
    expect(within(topmedRow).getByText("European")).toBeInTheDocument();
    expect(within(topmedRow).getByText("EHR & Disease")).toBeInTheDocument();

    const finngenRow = container.querySelector("#dataset-finngen-r13") as HTMLElement;
    expect(within(finngenRow).getByText("Live · FinnGen · Public")).toBeInTheDocument();
    expect(within(finngenRow).getByText("European")).toBeInTheDocument();

    const nmrRow = container.querySelector("#dataset-estbb-ukb-nmr") as HTMLElement;
    expect(within(nmrRow).getByText("Metabolomics")).toBeInTheDocument();

    const imagingRow = container.querySelector("#dataset-ukb-imaging") as HTMLElement;
    expect(within(imagingRow).getByText("Multi-ancestry")).toBeInTheDocument();
    expect(within(imagingRow).getByText("Imaging")).toBeInTheDocument();
    expect(within(imagingRow).getByText("Live · PheWeb 2 · Public")).toBeInTheDocument();

    expect(await axeViolations(container)).toEqual([]);
  });

  it("filters by ancestry, genome build, and quick search with aria-pressed state and zero axe violations", async () => {
    const user = userEvent.setup();
    const items = toDirectoryItems(orderDatasets(datasetsWithLocalCount));
    const { container } = render(<DirectorySection items={items} />);

    const filterGroup = screen.getByRole("group", { name: "Filter datasets" });
    const allBtn = within(filterGroup).getByRole("button", { name: /All\s+20/ });
    const eastAsianBtn = within(filterGroup).getByRole("button", { name: /East Asian\s+4/ });
    const europeanBtn = within(filterGroup).getByRole("button", { name: /European\s+6/ });
    const multiBtn = within(filterGroup).getByRole("button", { name: /Multi-ancestry\s+5/ });
    const middleEasternBtn = within(filterGroup).getByRole("button", { name: /Middle Eastern\s+1/ });
    const grch38Btn = within(filterGroup).getByRole("button", { name: /GRCh38\s+12/ });
    const grch37Btn = within(filterGroup).getByRole("button", { name: /GRCh37\s+8/ });

    expect(allBtn).toHaveAttribute("aria-pressed", "true");
    expect(eastAsianBtn).toHaveAttribute("aria-pressed", "false");
    expect(europeanBtn).toHaveAttribute("aria-pressed", "false");
    expect(multiBtn).toHaveAttribute("aria-pressed", "false");
    expect(middleEasternBtn).toHaveAttribute("aria-pressed", "false");
    expect(grch38Btn).toHaveAttribute("aria-pressed", "false");
    expect(grch37Btn).toHaveAttribute("aria-pressed", "false");

    // Combine ancestry + build filters cleanly.
    await user.click(eastAsianBtn);
    expect(eastAsianBtn).toHaveAttribute("aria-pressed", "true");
    expect(renderedRowIds(container)).toEqual([
      "dataset-tpmi",
      "dataset-bbj",
      "dataset-ckb",
      "dataset-koges",
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 4 of 20 datasets · East Asian");

    await user.click(grch38Btn);
    expect(grch38Btn).toHaveAttribute("aria-pressed", "true");
    expect(renderedRowIds(container)).toEqual(["dataset-tpmi", "dataset-ckb"]);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 2 of 20 datasets · East Asian · GRCh38");

    // Clicking All resets all pill filters in one click.
    await user.click(allBtn);
    expect(allBtn).toHaveAttribute("aria-pressed", "true");
    expect(renderedRowIds(container)).toHaveLength(20);

    // Standalone GRCh37 filter.
    await user.click(grch37Btn);
    expect(grch37Btn).toHaveAttribute("aria-pressed", "true");
    expect(renderedRowIds(container)).toEqual([
      "dataset-ukb-saige",
      "dataset-mgi-biovu",
      "dataset-bbj",
      "dataset-koges",
      "dataset-qgp",
      "dataset-pan-ukbb-afr",
      "dataset-pan-ukbb-csa",
      "dataset-pan-ukbb-amr",
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 8 of 20 datasets · GRCh37");

    // Inline quick-filter input + empty state recovery.
    const filterInput = screen.getByLabelText("Filter datasets by name, ancestry, or modality");
    await user.type(filterInput, "qatar");
    expect(renderedRowIds(container)).toEqual(["dataset-qgp"]);

    await user.clear(filterInput);
    await user.type(filterInput, "no-such-biobank");
    expect(renderedRowIds(container)).toEqual([]);
    expect(screen.getByText("No datasets match the active filters.")).toBeInTheDocument();

    const emptyCell = container.querySelector("tbody td[colspan='7']") as HTMLElement;
    await user.click(within(emptyCell).getByRole("button", { name: "Reset filters" }));
    expect(renderedRowIds(container)).toHaveLength(20);
    expect(filterInput).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("20 datasets · Choose a study or search them all");
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("ResultsToolbar", () => {
  it("toggles declarative data-filter attributes for matches, build, and ancestry, computes live counts, and passes axe", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ResultsToolbar
        totalCount={3}
        grch38Count={2}
        grch37Count={1}
        ancestryCounts={[
          { ancestry: "East Asian", count: 1 },
          { ancestry: "European", count: 2 },
        ]}
      >
        <table>
          <tbody>
            <tr id="dataset-tpmi" data-dataset-row="" data-ancestry="East Asian" data-build="GRCh38">
              <td>TPMI</td>
              <td><span data-result-status="found">Found</span></td>
            </tr>
            <tr id="dataset-finngen-r13" data-dataset-row="" data-ancestry="European" data-build="GRCh38">
              <td>FinnGen R13</td>
              <td><span data-result-status="none">No match</span></td>
            </tr>
            <tr id="dataset-ukb-saige" data-dataset-row="" data-ancestry="European" data-build="GRCh37">
              <td>UKB HRC</td>
              <td><span data-result-status="found">Found</span></td>
            </tr>
          </tbody>
        </table>
      </ResultsToolbar>,
    );

    const root = container.firstElementChild as HTMLElement;
    const group = screen.getByRole("group", { name: "Filter search results" });

    expect(root).toHaveAttribute("data-filter-matches", "false");
    expect(root).toHaveAttribute("data-filter-build", "all");
    expect(root).toHaveAttribute("data-filter-ancestry", "all");

    const matchesBtn = within(group).getByRole("button", { name: /Matches only\s+2/ });
    await user.click(matchesBtn);
    expect(root).toHaveAttribute("data-filter-matches", "true");
    expect(matchesBtn).toHaveAttribute("aria-pressed", "true");

    // Combine Matches only + GRCh38 + European -> 0 matching rows -> empty banner appears.
    await user.click(within(group).getByRole("button", { name: /GRCh38\s+2/ }));
    await user.click(within(group).getByRole("button", { name: /European\s+2/ }));
    expect(root).toHaveAttribute("data-filter-build", "GRCh38");
    expect(root).toHaveAttribute("data-filter-ancestry", "European");
    expect(screen.getByText("No datasets match the active result filters.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(root).toHaveAttribute("data-filter-matches", "false");
    expect(root).toHaveAttribute("data-filter-build", "all");
    expect(root).toHaveAttribute("data-filter-ancestry", "all");
    expect(screen.queryByText("No datasets match the active result filters.")).not.toBeInTheDocument();

    expect(await axeViolations(container)).toEqual([]);
  });
});
