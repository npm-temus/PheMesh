import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render as renderBare, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: navigation.replace }) }));

import { GENE_REGIONAL_PLOT_ID } from "@/features/regional-page/gene-region";
import { GeneLocusWorkspace } from "@/features/visualizations-next/gene-locus/components/gene-locus-workspace";
import { GENE_LOCUS_TABLE_PAGE_SIZE, GenePhenotypeTable } from "@/features/visualizations-next/gene-locus/components/gene-phenotype-table";
import { SampleAncestries } from "@/lib/ancestry-test-wrapper";
import type { GeneLocusAssociationRow } from "@/features/visualizations-next/gene-locus/contracts";

/**
 * THE ASSOCIATIONS CARD, as a card.
 *
 * `gene-phenotype-table.test.tsx` pins what the table's controls DO. This pins what the section IS: one card in
 * the family of the Variants and Top loci cards, with a pager only where there is something to turn, and none of the shadcn pieces that
 * took their look from `.viz-next` (square corners and near-black rules, outside it) back in the markup.
 */

/** Every render is inside the provider the site layout supplies, so an ancestry is named as the page names it. */
const render = (ui: ReactElement) => renderBare(ui, { wrapper: SampleAncestries });

const row = (trait: string, ancestry: GeneLocusAssociationRow["ancestry"], extra: Partial<GeneLocusAssociationRow> = {}): GeneLocusAssociationRow => ({
  trait, trait_label: trait.toUpperCase(), ancestry, best_pval: 1e-9, best_variant_id: null, beta: 0.1, se: 0.01, af: 0.2, consequence: null, ...extra,
});
const many = (count: number): GeneLocusAssociationRow[] =>
  Array.from({ length: count }, (_, index) => row(`trait${String(index + 1).padStart(2, "0")}`, "bangladesh", { trait_label: `Trait ${index + 1}` }));
const rowFor = (label: RegExp) => screen.getAllByRole("row").find((candidate) => label.test(candidate.textContent ?? ""))!;
const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

beforeEach(() => {
  navigation.replace.mockClear();
});

describe("the associations card's markup", () => {
  it("is not built from the shadcn button, table or evidence rail, which only look right inside .viz-next", () => {
    // jsdom has no stylesheet, so a token that is undefined here is invisible to every other test: out of `.viz-next`, `rounded-md` is 0px,
    // a bare `border` is near-black and `bg-card` is nothing. That is how this section came to look like another site.
    for (const file of [
      "src/features/visualizations-next/gene-locus/components/gene-phenotype-table.tsx",
      "src/features/visualizations-next/gene-locus/components/gene-locus-workspace.tsx",
    ]) {
      const text = source(file);
      expect(text, file).not.toMatch(/visualizations-next\/ui\/(button|table)/);
      expect(text, file).not.toMatch(/evidence-rail/);
    }
  });

  it("keeps its visually hidden text inside the table's own scroller, so that cannot widen the whole page", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={many(3)} />);
    const scroller = screen.getByRole("region", { name: "Gene phenotype associations scroll region" });
    // Absolutely positioned text with no positioned ancestor is not clipped by an overflow container: the Actions heading and every
    // p-value's spoken form sat at the far right of the table, and the page scrolled sideways by the table's width (373px at 401px).
    expect(scroller).toHaveClass("relative", "overflow-x-auto");
    expect(within(scroller).getByText("Actions")).toHaveClass("sr-only");
  });

  it("names the table for a screen reader and describes it with the note beneath it", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={many(3)} />);
    const table = screen.getByRole("table", { name: "Phenotype associations for HBB" });
    const note = document.getElementById(table.getAttribute("aria-describedby")!)!;
    expect(note).toHaveTextContent(/every accepted exact row is reachable without sampling/);
  });
});

describe("the pager", () => {
  it("is not shown for rows that fit one page: only how many there are", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={many(3)} />);
    const group = screen.getByRole("group", { name: "Gene association table pagination" });
    expect(within(group).getByText("Rows 1-3 of 3 exact rows")).toBeInTheDocument();
    expect(within(group).queryAllByRole("button")).toHaveLength(0);
  });

  it("pages through more rows than a page holds, and says which page it is on", () => {
    expect(GENE_LOCUS_TABLE_PAGE_SIZE).toBe(25);
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={many(30)} />);
    const button = (name: string) => screen.getByRole("button", { name });
    expect(screen.getAllByRole("row")).toHaveLength(1 + 25);
    expect(screen.getByText("Rows 1-25 of 30 exact rows")).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(button("First page")).toBeDisabled();
    expect(button("Previous page")).toBeDisabled();
    expect(button("Next page")).toBeEnabled();
    expect(button("Last page")).toBeEnabled();

    fireEvent.click(button("Next page"));
    expect(screen.getByText("Rows 26-30 of 30 exact rows")).toBeInTheDocument();
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(1 + 5);
    expect(screen.getByText("Trait 26")).toBeInTheDocument();
    expect(screen.queryByText("Trait 25")).toBeNull();
    expect(button("Next page")).toBeDisabled();
    expect(button("Last page")).toBeDisabled();

    fireEvent.click(button("First page"));
    expect(screen.getByText("Rows 1-25 of 30 exact rows")).toBeInTheDocument();
    fireEvent.click(button("Last page"));
    expect(screen.getByText("Rows 26-30 of 30 exact rows")).toBeInTheDocument();
    fireEvent.click(button("Previous page"));
    expect(screen.getByText("Rows 1-25 of 30 exact rows")).toBeInTheDocument();
  });

  it("filters and sorts when there are multiple rows and resets pagination to page 1", () => {
    const mixed = [
      ...many(28),
      row("zebra_trait", "pakistan", { trait_label: "Zebra trait", best_pval: 1e-12, beta: -0.05, best_variant_id: "11:5226943:C:T" }),
      row("alpha_trait", "srilanka", { trait_label: "Alpha trait", best_pval: 5e-5, beta: -2.4 }),
    ];
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={mixed} />);

    // Navigate to page 2 first, then filter: pagination must reset to page 1.
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    const search = screen.getByRole("searchbox", { name: "Filter phenotype associations" });
    fireEvent.change(search, { target: { value: "alpha" } });
    expect(screen.getByText("Rows 1-1 of 1 matching (30 total) exact rows")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(screen.getByText("Alpha trait")).toBeInTheDocument();

    // Unmatched query shows empty state cleanly.
    fireEvent.change(search, { target: { value: "no-such-trait" } });
    expect(screen.getByText("0 matching of 30 exact rows")).toBeInTheDocument();
    expect(screen.getByText("No phenotype associations match this filter.")).toBeInTheDocument();

    // Clear filter, jump to page 2, and sort by phenotype A-Z -> resets to page 1 with Alpha first.
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), { target: { value: "phenotype" } });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Alpha trait");

    // Sort by largest |effect| puts beta = -2.4 first.
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), { target: { value: "effect" } });
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Alpha trait");
  });

  it("hides search and sort controls when there is at most one row", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={many(1)} />);
    expect(screen.queryByRole("searchbox", { name: "Filter phenotype associations" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Sort" })).toBeNull();
  });
});

describe("the association rows", () => {
  const lead = "11:5226943:C:T";
  const rows = [
    row("hba1c", "bangladesh", { best_variant_id: lead, best_pval: 2e-19, beta: -1.1, se: 0.25, af: 9.88e-5 }),
    row("hba1c", "srilanka"),
  ];

  it("writes the numbers as the Variants table above it does, and never lets a rare frequency read as zero", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} />);
    const first = rowFor(/Bangladesh/);
    expect(first).toHaveTextContent("−1.1000 (0.2500)");
    expect(first).toHaveTextContent("9.9e−5");
    expect(first).not.toHaveTextContent(/\b0\.000\b/);
    expect(first).toHaveTextContent(lead);
    // jsdom has no layout, so this is the only thing that can say it: in a card squeezed to ~1000px the frequency broke at its minus sign
    // ("9.9e-" over "5"). The AF column is the fifth.
    expect(within(first).getAllByRole("cell")[4]).toHaveClass("whitespace-nowrap");
  });

  it("lets a lead variant break after its position and nowhere else, and keeps the id plain for copying", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} />);
    // The Lead variant column is the sixth. A narrow card broke "1:177929986:G:C" before its last allele ("...:G:" over "C"), which reads as a mistake.
    const cell = within(rowFor(/Bangladesh/)).getAllByRole("cell")[5];
    expect(cell.innerHTML).toContain("11:5226943:<wbr>C:T");
    expect(cell.querySelectorAll("wbr")).toHaveLength(1);
    // What a reader copies is the id itself: a break opportunity that is a character would be pasted into a search box.
    expect(cell.textContent).toContain(lead);
    expect(cell.textContent).not.toMatch(/[​­]/);
  });

  it("offers the variant's page only for a row that has a lead variant", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} />);
    const link = within(rowFor(/Bangladesh/)).getByRole("link", { name: "Variant PheWAS" });
    expect(new URL(link.getAttribute("href")!, "http://localhost").pathname).toBe(`/variant/${encodeURIComponent(lead)}`);
    expect(within(rowFor(/Sri Lanka/)).queryByRole("link", { name: "Variant PheWAS" })).toBeNull();
    expect(within(rowFor(/Sri Lanka/)).getByText("—", { selector: "td" })).toBeInTheDocument();
  });

  it("keeps the phenotype navigation on the row, with its ancestry and lead variant", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} />);
    const first = rowFor(/Bangladesh/);
    const manhattan = new URL(within(first).getByRole("link", { name: "Phenotype Manhattan" }).getAttribute("href")!, "http://localhost");
    expect(manhattan.pathname).toBe("/pheno/hba1c");
    expect(manhattan.searchParams.get("ancestry")).toBe("bangladesh");
    expect(manhattan.searchParams.get("focus")).toBe(lead);
  });

  it("shows the plotted row without a duplicate evidence panel or inspection action", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} plotted={{ trait: "hba1c", ancestry: "bangladesh" }} />);
    expect(within(rowFor(/Bangladesh/)).getByText("Plotted")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Selected evidence" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Inspect association" })).toBeNull();
    expect(screen.queryByText("Choose an association row to inspect its exact source evidence.")).toBeNull();
  });
});

describe("the section as one card", () => {
  const ready = (rows: readonly GeneLocusAssociationRow[], regional: React.ComponentProps<typeof GeneLocusWorkspace>["regional"]) => (
    <GeneLocusWorkspace
      canonicalGeneName="HBB"
      associationSource={{ status: "ready", rows }}
      regional={regional}
      geneModel={<p>the gene model</p>}
    />
  );
  const noPlot = { status: "none", message: "No phenotype has an association recorded for this gene, so there is no regional plot to open.", plottable: false } as const;

  it("keeps the heading, its sentence, the table and the notes in the one section the page's anchor targets", () => {
    const { container } = render(ready(many(3), noPlot));
    const section = container.querySelector<HTMLElement>("#gene-phenotype-associations")!;
    expect(section).toHaveAttribute("aria-labelledby", "gene-phenotype-associations-heading");
    expect(within(section).getByRole("heading", { level: 2, name: "Phenotype associations for this gene label" })).toBeInTheDocument();
    expect(within(section).getByText(/source-qualified and are not causal claims/)).toBeInTheDocument();
    expect(within(section).getByRole("table", { name: "Phenotype associations for HBB" })).toBeInTheDocument();
    expect(within(section).getByText(/every accepted exact row is reachable without sampling/)).toBeInTheDocument();
  });

  it("puts the association card above the regional association", () => {
    const { container } = render(ready(many(3), noPlot));
    const card = container.querySelector<HTMLElement>("#gene-phenotype-associations")!;
    const regional = screen.getByRole("heading", { level: 2, name: "Regional association" });
    expect(card.compareDocumentPosition(regional) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("offers no 'Regional plot' where no plot can be drawn, and no sentence promising one", () => {
    const { container } = render(ready(many(3), noPlot));
    expect(screen.queryByRole("button", { name: "Regional plot" })).toBeNull();
    expect(container.querySelector("#gene-phenotype-associations")).not.toHaveTextContent("Choose a row to plot");
  });

  it("offers it where another row could draw one", () => {
    render(ready(many(3), { ...noPlot, plottable: true }));
    expect(screen.getAllByRole("button", { name: "Regional plot" })).toHaveLength(3);
  });

  it("says inside the card, not in a box inside it, that a gene has no associations", () => {
    const { container } = render(
      <GeneLocusWorkspace canonicalGeneName="HBB" associationSource={{ status: "empty" }} regional={noPlot} />,
    );
    const section = container.querySelector<HTMLElement>("#gene-phenotype-associations")!;
    const message = within(section).getByText("No materialized phenotype associations are available for this source gene label.");
    expect(message.parentElement).toBe(section);
    expect(within(section).queryByRole("table")).toBeNull();
  });

  it("says why there is no table when the source result was too large", () => {
    const { container } = render(
      <GeneLocusWorkspace
        canonicalGeneName="HBB"
        associationSource={{ status: "issue", issue: { status: "unavailable", code: "result_limit_exceeded", metadata: null }, exactRowLimit: 5000 }}
        regional={noPlot}
      />,
    );
    const section = container.querySelector<HTMLElement>("#gene-phenotype-associations")!;
    expect(within(section).getByText(/exceeds the exact 5,000-row limit/).parentElement).toBe(section);
  });

  it("shows '0 exact rows' instead of an inverted range when passed an empty row list", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={[]} />);
    const group = screen.getByRole("group", { name: "Gene association table pagination" });
    expect(within(group).getByText("0 exact rows")).toBeInTheDocument();
    expect(within(group).queryByText(/Rows 1-0/)).toBeNull();
  });

  it("shows why there is no plot, and the gene's model beneath it", () => {
    render(ready(many(1), noPlot));
    expect(screen.getByRole("heading", { level: 2, name: "Regional association" })).toBeInTheDocument();
    expect(screen.getByText(/so there is no regional plot to open/)).toBeInTheDocument();
    expect(screen.getByText("the gene model")).toBeInTheDocument();
  });

  it("resets table pagination when navigating between genes", () => {
    const { rerender } = render(ready(many(30), noPlot));
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Rows 26-30 of 30 exact rows")).toBeInTheDocument();

    rerender(
      <GeneLocusWorkspace
        canonicalGeneName="TP53"
        associationSource={{ status: "ready", rows: many(30) }}
        regional={noPlot}
      />,
    );
    expect(screen.getByText("Rows 1-25 of 30 exact rows")).toBeInTheDocument();
  });

  it("renders CapabilityNotice above the associations card inside .viz-next", () => {
    const { container } = render(
      <GeneLocusWorkspace
        canonicalGeneName="HBB"
        associationSource={{ status: "issue", issue: { status: "unavailable", code: "source_invalid", metadata: null }, exactRowLimit: null }}
        regional={noPlot}
      />,
    );
    const notice = container.querySelector<HTMLElement>('[data-capability-code="source_invalid"]')!;
    const card = container.querySelector<HTMLElement>("#gene-phenotype-associations")!;
    expect(notice.closest(".viz-next")).not.toBeNull();
    expect(notice.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // No heading level skip from the page's h1 to CapabilityNotice's h3 before the card's h2.
    const levels = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6")).map((node) => Number(node.tagName.slice(1)));
    expect(levels).toEqual([2, 3, 2, 2]);
  });

  it("gives the fallback regional slot GENE_REGIONAL_PLOT_ID so Regional plot buttons scroll cleanly", () => {
    const { container } = render(ready(many(1), { ...noPlot, plottable: true }));
    const fallback = container.querySelector<HTMLElement>(`#${GENE_REGIONAL_PLOT_ID}`)!;
    expect(fallback).toBeInTheDocument();
    const scrollIntoView = vi.fn();
    fallback.scrollIntoView = scrollIntoView;
    fireEvent.click(screen.getByRole("button", { name: "Regional plot" }));
    expect(scrollIntoView).toHaveBeenCalledOnce();
  });
});
