import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
vi.mock("@/lib/pheweb/dataset-context", () => ({ withDatasetData: async (_dataset: unknown, _view: unknown, run: () => Promise<unknown>) => run(), publicDatasetContext: () => undefined }));
vi.mock("@/lib/pheweb/queries", () => ({ getCategories: () => [], searchPhenotypes: () => ({ rows: [], total: 0 }), isPhenoSortKey: (value: string) => value === "best_pval" }));
vi.mock("@/components/ListControls", () => ({ default: () => null }));
vi.mock("@/components/Pagination", () => ({ default: () => null }));
vi.mock("@/components/FilterSidebar", () => ({ default: () => null }));
import { renderPhenotypesPage } from "./phenotypes";

describe("phenotype catalog analysis flow", () => {
  it("exposes the matching interaction catalog beside the additive phenotype catalog", async () => {
    render(await renderPhenotypesPage({ dataset: getDataset("clsa")!, searchParams: {} }));
    expect(screen.getByRole("navigation", { name: "Phenotype catalog mode" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("href", "/datasets/clsa/interactions");
    expect(screen.getByRole("link", { name: "Additive associations" })).toHaveAttribute("aria-current", "page");
  });
  it("does not introduce mode navigation into the ordinary local catalog", async () => {
    render(await renderPhenotypesPage({ dataset: LOCAL_DATASET, searchParams: {} }));
    expect(screen.queryByRole("navigation", { name: "Phenotype catalog mode" })).toBeNull();
  });
});
