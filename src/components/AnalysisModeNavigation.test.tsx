import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { AnalysisModeNavigation } from "./AnalysisModeNavigation";

const dataset = getDataset("clsa")!;
describe("analysis mode navigation", () => {
  it("keeps the same dataset and phenotype when moving from additive to a declared interaction group", () => {
    render(<AnalysisModeNavigation dataset={dataset} trait="trait/with punctuation" active="additive" additiveGroup="european-female" interactionGroup="european-female" interactionTerm="sex" />);
    const nav = screen.getByRole("navigation", { name: "Phenotype analysis mode" });
    const additive = within(nav).getByRole("link", { name: "Additive associations" });
    const interaction = within(nav).getByRole("link", { name: "Interactions" });
    expect(additive).toHaveAttribute("aria-current", "page");
    expect(interaction).not.toHaveAttribute("aria-current");
    expect(additive).toHaveAttribute("href", "/datasets/clsa/pheno/trait%2Fwith%20punctuation?ancestry=european-female");
    expect(interaction).toHaveAttribute("href", "/datasets/clsa/interactions/trait%2Fwith%20punctuation?group=european-female&term=sex");
  });

  it("gives interaction detail a clear additive return without carrying interaction model state", () => {
    render(<AnalysisModeNavigation dataset={dataset} trait="t" active="interaction" additiveGroup="all-combined" interactionGroup="all-combined" interactionTerm="sex" />);
    expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("aria-current", "page");
    const additive = screen.getByRole("link", { name: "Additive associations" });
    expect(additive).not.toHaveAttribute("aria-current");
    expect(additive).toHaveAttribute("href", "/datasets/clsa/pheno/t?ancestry=all-combined");
    expect(new URL(additive.getAttribute("href")!, "https://example.test").searchParams.has("term")).toBe(false);
  });

  it("uses source-resolved defaults when no matching group has been confirmed", () => {
    render(<AnalysisModeNavigation dataset={dataset} trait="t" active="additive" additiveGroup="all-female" />);
    expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("href", "/datasets/clsa/interactions/t");
  });

  it("connects the two catalogs without carrying trait-specific group filters", () => {
    render(<AnalysisModeNavigation dataset={dataset} active="interaction" additiveGroup="all-female" interactionGroup="all-female" interactionTerm="sex" />);
    expect(screen.getByRole("navigation", { name: "Phenotype catalog mode" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Additive associations" })).toHaveAttribute("href", "/datasets/clsa/phenotypes");
    expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("href", "/datasets/clsa/interactions");
  });

  it.each([LOCAL_DATASET, getDataset("ukb-topmed")!, { ...dataset, genomeBuild: null }])("preserves the existing interface for unsupported source $id", (source) => {
    const { container } = render(<AnalysisModeNavigation dataset={source} active="additive" trait="t" className="app-container pt-6" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("does not clip keyboard focus rings with overflow-hidden on the segmented group", () => {
    const { container } = render(<AnalysisModeNavigation dataset={dataset} trait="t" active="additive" />);
    const group = container.querySelector("nav > div")!;
    expect(group.className).not.toContain("overflow-hidden");
    const links = screen.getAllByRole("link");
    for (const link of links) {
      expect(link.className).toContain("focus-visible:ring-2");
      expect(link.className).not.toContain("border-l");
    }
  });
});
