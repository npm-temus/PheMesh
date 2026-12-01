import { fireEvent, render as renderBare, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: navigation.replace }) }));

import { GENE_REGIONAL_PLOT_ID } from "@/features/regional-page/gene-region";
import { GenePhenotypeTable } from "@/features/visualizations-next/gene-locus/components/gene-phenotype-table";
import { SampleAncestries } from "@/lib/ancestry-test-wrapper";
import type { GeneLocusAssociationRow } from "@/features/visualizations-next/gene-locus/contracts";

/** Every render is inside the provider the site layout supplies, so an ancestry is named as the page names it. */
const render = (ui: ReactElement) => renderBare(ui, { wrapper: SampleAncestries });

const row = (trait: string, ancestry: GeneLocusAssociationRow["ancestry"], extra: Partial<GeneLocusAssociationRow> = {}): GeneLocusAssociationRow => ({
  trait, trait_label: trait.toUpperCase(), ancestry, best_pval: 1e-9, best_variant_id: null, beta: 0.1, se: 0.01, af: 0.2, consequence: null, ...extra,
});

const rows = [
  row("hba1c", "bangladesh", { best_variant_id: "11:5226943:C:T" }),
  row("hba1c", "srilanka"),
  row("height", "pakistan"),
];
const mount = (plotted: { trait: string; ancestry: GeneLocusAssociationRow["ancestry"] } | null = { trait: "hba1c", ancestry: "bangladesh" }) =>
  render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} plotted={plotted} />);

const rowFor = (label: RegExp) => screen.getAllByRole("row").find((candidate) => label.test(candidate.textContent ?? ""))!;

beforeEach(() => {
  navigation.replace.mockClear();
});

describe("GenePhenotypeTable's regional plot action", () => {
  it("marks the row that is plotted above, and only that one", () => {
    mount({ trait: "hba1c", ancestry: "srilanka" });
    const plotted = screen.getAllByRole("row").filter((candidate) => candidate.getAttribute("data-plotted") === "true");
    expect(plotted).toHaveLength(1);
    expect(plotted[0]).toHaveTextContent("HBA1C");
    expect(plotted[0]).toHaveTextContent("Sri Lanka");
    expect(within(plotted[0]).getByText("Plotted")).toBeInTheDocument();
    expect(within(plotted[0]).getByRole("button", { name: "Regional plot" })).toHaveAttribute("aria-pressed", "true");
  });

  it("marks nothing when there is no plot", () => {
    mount(null);
    expect(screen.queryByText("Plotted")).toBeNull();
  });

  it("puts that phenotype and ancestry in the address, which the page above reads, and keeps the gene", () => {
    mount();
    fireEvent.click(within(rowFor(/Sri Lanka/)).getByRole("button", { name: "Regional plot" }));
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    const [href, options] = navigation.replace.mock.calls[0];
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/gene/HBB");
    expect(url.searchParams.get("trait")).toBe("hba1c");
    expect(url.searchParams.get("ancestry")).toBe("srilanka");
    // A row that names a lead variant selects it; one that does not names none.
    expect(url.searchParams.has("focus")).toBe(false);
    expect(options).toEqual({ scroll: false });
  });

  it("carries the lead variant of a row that has one, so the plot opens with it selected", () => {
    mount();
    fireEvent.click(within(rowFor(/Bangladesh/)).getByRole("button", { name: "Regional plot" }));
    expect(new URL(navigation.replace.mock.calls[0][0], "http://localhost").searchParams.get("focus")).toBe("11:5226943:C:T");
  });

  it("brings the plot into view, because the table is usually below the fold", () => {
    const target = document.createElement("div");
    target.id = GENE_REGIONAL_PLOT_ID;
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    document.body.appendChild(target);
    try {
      mount();
      fireEvent.click(within(rowFor(/Pakistan/)).getByRole("button", { name: "Regional plot" }));
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    } finally {
      target.remove();
    }
  });

  it("does not animate the scroll for a reader who asked for reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
    const target = document.createElement("div");
    target.id = GENE_REGIONAL_PLOT_ID;
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    document.body.appendChild(target);
    try {
      mount();
      fireEvent.click(within(rowFor(/Pakistan/)).getByRole("button", { name: "Regional plot" }));
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
    } finally {
      target.remove();
      vi.unstubAllGlobals();
    }
  });

  it("does not offer a Regional plot button where no plot can be drawn, and keeps the navigation links", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} plotted={null} canPlot={false} />);
    expect(screen.queryByRole("button", { name: "Regional plot" })).toBeNull();
    expect(screen.getAllByRole("link", { name: "Phenotype Manhattan" })).toHaveLength(3);
    expect(screen.getAllByRole("link", { name: "Variant PheWAS" })).toHaveLength(1);
  });

  it("offers it by default, and where a plot exists", () => {
    render(<GenePhenotypeTable canonicalGeneName="HBB" rows={rows} plotted={null} />);
    expect(screen.getAllByRole("button", { name: "Regional plot" })).toHaveLength(3);
  });
});
