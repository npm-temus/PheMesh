import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { buildFamilyView } from "@/features/variant-page/family";
import { ResultsTable } from "@/features/variant-page/results-table";
import { EMPTY_FILTER, type SortKey } from "@/features/variant-page/table-model";
import type { AncestryInfo } from "@/lib/ancestry";
import type { PhewasStat, PhewasTraitRow } from "@/lib/pheweb/phewas";

function mount(count: number, firstLabel?: string) {
  const ancestries: AncestryInfo[] = Array.from({ length: count }, (_, index) => ({
    id: `population-${index}`, label: index === 0 && firstLabel ? firstLabel : `Population ${index + 1}`, color: "#0f8b8d", pooled: false,
  }));
  const stats = Object.fromEntries(ancestries.map(({ id }): [string, PhewasStat] => [id, {
    pval: 0.02, beta: 0.1, se: 0.02, af: 0.3, maf: 0.3, num_samples: null,
  }]));
  const view = buildFamilyView([{
    trait: "bmi", trait_label: "Body mass index", category: "Test", gene_name: null,
    consequence: null, num_ancestries_tested: count, stats,
  }], ancestries);
  render(<ResultsTable
    view={view} selection={null} filter={EMPTY_FILTER}
    page={{ rows: new Int32Array([0]), total: 1, start: 0, page: 1, pages: 1 }}
    onSelect={() => {}} onSortAncestry={() => {}}
  />);
}

const SINGLE_COHORT: readonly AncestryInfo[] = [
  { id: "all", label: "Study cohort", color: "#584199", pooled: false },
];

function singleRow(trait: string, label: string, category: string, stat: Partial<PhewasStat>): PhewasTraitRow {
  return {
    trait,
    trait_label: label,
    category,
    gene_name: null,
    consequence: null,
    num_ancestries_tested: stat.pval == null ? 0 : 1,
    stats: {
      all: {
        pval: null, beta: null, se: null, af: null, maf: null, num_samples: null,
        ...stat,
      },
    },
  };
}

describe("a results table with more ancestry columns than the desktop pane fits", () => {
  it.each([5, 6])("keeps every column in a keyboard-accessible scroll region for %i ancestries", (count) => {
    mount(count);
    const region = screen.getByRole("region", { name: "Scrollable association results" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveClass("overflow-x-auto");
    region.focus();
    expect(region).toHaveFocus();
    const table = within(region).getByRole("table", { name: "Association results" });
    expect(within(table).getAllByRole("columnheader")).toHaveLength(count + 1);
    expect(within(table).getByRole("columnheader", { name: `Population ${count}` })).toBeInTheDocument();
    expect(within(table).getAllByRole("row")[0]).not.toHaveClass("sticky");
  });

  it("keeps the usual four-strata header sticky without adding a scroll container", () => {
    mount(4);
    expect(screen.queryByRole("region", { name: "Scrollable association results" })).not.toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Association results" });
    expect(within(table).getAllByRole("row")[0]).toHaveClass("sticky");
  });

  it("keeps a long ancestry label available to assistive technology and the pointer", () => {
    const label = "A population name longer than its column";
    mount(4, label);
    const header = screen.getByRole("columnheader", { name: label });
    const text = within(header).getByText(label);
    expect(text).toHaveAttribute("title", label);
    expect(text).toHaveClass("truncate");
    expect(within(header).getByRole("button", { name: label })).toHaveAttribute("title", `Sort by ${label}`);
  });

  it("stacks compound ancestry · sex column headers onto two lines and widens/pins the phenotype column for 5+ groups", () => {
    const groups: AncestryInfo[] = [
      { id: "all-combined", label: "All ancestries · All sexes", color: "#0f8b8d", pooled: false },
      { id: "all-female", label: "All ancestries · Female", color: "#8c564b", pooled: false },
      { id: "all-male", label: "All ancestries · Male", color: "#b83280", pooled: false },
      { id: "eur-combined", label: "European ancestry · All sexes", color: "#8a8a14", pooled: false },
      { id: "eur-female", label: "European ancestry · Female", color: "#5b6b7a", pooled: false },
      { id: "eur-male", label: "European ancestry · Male", color: "#b8860b", pooled: false },
    ];
    const stats = Object.fromEntries(groups.map(({ id }): [string, PhewasStat] => [id, {
      pval: 1e-10, beta: 0.1, se: 0.01, af: 0.29, maf: 0.29, num_samples: 12000,
    }]));
    const view = buildFamilyView([{
      trait: "hba1c", trait_label: "Hemoglobin A1c", category: "Laboratory measures", gene_name: null,
      consequence: null, num_ancestries_tested: 6, stats,
    }], groups);
    render(
      <ResultsTable
        view={view} selection={0} filter={EMPTY_FILTER}
        page={{ rows: new Int32Array([0]), total: 1, start: 0, page: 1, pages: 1 }}
        onSelect={() => {}} onSortAncestry={() => {}}
      />,
    );

    const table = screen.getByRole("table", { name: "Association results" });
    const headerRow = within(table).getAllByRole("row")[0];
    expect(headerRow.style.gridTemplateColumns).toMatch(/^minmax\(220px,1\.4fr\)/);

    const phenoHeader = within(headerRow).getByRole("columnheader", { name: "Phenotype" });
    expect(phenoHeader).toHaveClass("sticky", "left-0");

    // Every compound column retains its exact full accessible name while separating primary & secondary onto two lines.
    for (const group of groups) {
      const col = within(headerRow).getByRole("columnheader", { name: group.label });
      expect(within(col).getByRole("button", { name: group.label })).toHaveAttribute("title", `Sort by ${group.label}`);
      const [primary, secondary] = group.label.split(" · ");
      expect(within(col).getByText(primary)).toBeInTheDocument();
      expect(within(col).getByText(secondary)).toBeInTheDocument();
    }
  });
});

describe("the single-cohort results table", () => {
  it("renders a cohort summary bar and full-width multi-column genomic table with cases/controls and Alt AF", async () => {
    const user = userEvent.setup();
    const onSortChange = vi.fn<(sort: SortKey) => void>();
    const rows = [
      singleRow("252.1", "Hyperparathyroidism", "endocrine/metabolic", {
        pval: 1e-8, beta: 1.2, se: 0.15, af: 0.23, num_cases: 1200, num_controls: 380000, num_samples: 381200,
      }),
      singleRow("550.2", "Diaphragmatic hernia", "digestive", {
        pval: 0.2, beta: -0.05, se: 0, af: null, num_samples: 350000,
      }),
    ];
    const view = buildFamilyView(rows, SINGLE_COHORT);
    render(
      <ResultsTable
        view={view}
        selection={view.ranked[0]}
        filter={EMPTY_FILTER}
        page={{ rows: view.ranked, total: 2, start: 0, page: 1, pages: 1 }}
        onSelect={() => {}}
        onSortAncestry={() => {}}
        onSortChange={onSortChange}
      />,
    );

    // Cohort summary bar above the table
    expect(screen.getByText("Study cohort")).toBeInTheDocument();
    expect(screen.getByText("1").parentElement).toHaveTextContent("1 of 2");
    expect(screen.getByText("p < 2.50e−2")).toBeInTheDocument();

    const table = screen.getByRole("table", { name: "Association results" });
    expect(table).toHaveAttribute("aria-rowcount", "3");
    const allRows = within(table).getAllByRole("row");
    expect(allRows).toHaveLength(3);
    expect(allRows[0]).toHaveAttribute("aria-rowindex", "1");
    expect(allRows[0]).toHaveClass("sticky");
    expect(allRows[0].style.gridTemplateColumns).toBe(
      "minmax(180px,1fr) minmax(110px,132px) minmax(108px,136px) minmax(144px,168px) minmax(68px,84px)",
    );
    expect(allRows[1]).toHaveAttribute("aria-rowindex", "2");
    expect(allRows[2]).toHaveAttribute("aria-rowindex", "3");

    const headers = within(allRows[0]).getAllByRole("columnheader");
    expect(headers.map((h) => h.textContent)).toEqual(["Phenotype", "↑P-value", "Effect (β)", "Cases / Controls", "Alt AF"]);
    expect(headers[1]).toHaveAttribute("aria-sort", "ascending");
    expect(headers[2]).not.toHaveAttribute("aria-sort");

    // Clicking sortable headers invokes onSortChange
    await user.click(within(headers[2]).getByRole("button", { name: "Effect (β)" }));
    expect(onSortChange).toHaveBeenCalledWith("effect");
    await user.click(within(headers[1]).getByRole("button", { name: "P-value" }));
    expect(onSortChange).toHaveBeenCalledWith("p");

    // First row: significant, formatted category, code shown, positive SE shown, cases/controls and Alt AF shown
    const firstCells = within(allRows[1]).getAllByRole("cell");
    expect(firstCells[0]).toHaveTextContent("Hyperparathyroidism");
    expect(firstCells[0]).toHaveTextContent("Endocrine/metabolic");
    expect(firstCells[0]).toHaveTextContent("252.1");
    expect(firstCells[1]).toHaveTextContent(/significant/);
    expect(firstCells[2]).toHaveTextContent("+1.2000");
    expect(firstCells[2]).toHaveTextContent("SE 0.1500");
    expect(firstCells[3]).toHaveTextContent("1,200 / 380,000");
    expect(firstCells[4]).toHaveTextContent("0.230");

    // Second row: SE === 0 is never shown as SE 0.0000; falls back to sample count and non-silent missing AF
    const secondCells = within(allRows[2]).getAllByRole("cell");
    expect(secondCells[0]).toHaveTextContent("Digestive");
    expect(secondCells[2]).toHaveTextContent("−0.0500");
    expect(secondCells[2].textContent).not.toContain("SE 0.0000");
    expect(secondCells[3]).toHaveTextContent("350,000");
    expect(secondCells[4]).toHaveTextContent("Allele frequency not supplied");
  });

  it("uses 'Samples' when only sample counts are supplied, and omits optional columns when absent", () => {
    const samplesOnly = buildFamilyView([
      singleRow("bmi", "Body mass index", "anthropometry", { pval: 1e-6, beta: 0.1, se: 0.02, num_samples: 40000 }),
    ], SINGLE_COHORT);
    const { unmount } = render(
      <ResultsTable
        view={samplesOnly}
        selection={null}
        filter={{ ...EMPTY_FILTER, sort: "effect" }}
        page={{ rows: new Int32Array([0]), total: 1, start: 0, page: 1, pages: 1 }}
        onSelect={() => {}}
        onSortAncestry={() => {}}
        onSortChange={() => {}}
      />,
    );
    const samplesTable = screen.getByRole("table", { name: "Association results" });
    const headers = within(samplesTable).getAllByRole("columnheader");
    expect(headers.map((h) => h.textContent)).toEqual(["Phenotype", "P-value", "↓Effect (β)", "Samples"]);
    expect(within(samplesTable).getAllByRole("row")[0].style.gridTemplateColumns).toBe(
      "minmax(180px,1fr) minmax(110px,132px) minmax(108px,136px) minmax(96px,120px)",
    );
    expect(headers[1]).not.toHaveAttribute("aria-sort");
    expect(headers[2]).toHaveAttribute("aria-sort", "descending");
    unmount();

    const minimal = buildFamilyView([
      singleRow("bmi", "Body mass index", "anthropometry", { pval: 0.4, beta: null, se: null }),
    ], SINGLE_COHORT);
    render(
      <ResultsTable
        view={minimal}
        selection={null}
        filter={EMPTY_FILTER}
        page={{ rows: new Int32Array([0]), total: 1, start: 0, page: 1, pages: 1 }}
        onSelect={() => {}}
        onSortAncestry={() => {}}
      />,
    );
    const minTable = screen.getByRole("table", { name: "Association results" });
    expect(within(minTable).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Phenotype", "↑P-value", "Effect (β)"]);
    // Missing beta is never silent to screen readers
    expect(within(minTable).getAllByRole("cell")[2]).toHaveTextContent("Effect size not supplied");
  });
});
