import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { AnalysisModeNavigation } from "@/components/AnalysisModeNavigation";
const mocks = vi.hoisted(() => ({ additive: vi.fn(), interaction: vi.fn() }));
vi.mock("./server", () => ({ resolveAdditiveModeGroup: mocks.additive, resolveInteractionModeSelection: mocks.interaction }));
import { ResolvedAnalysisModeNavigation } from "./ResolvedAnalysisModeNavigation";

const dataset = getDataset("clsa")!;
beforeEach(() => { mocks.additive.mockReset(); mocks.interaction.mockReset(); });
describe("optional resolved mode navigation", () => {
  it("offers immediately usable fallback navigation while the counterpart lookup remains pending", async () => {
    let resolve!: (selection: { group: string; term: string } | null) => void;
    mocks.interaction.mockReturnValue(new Promise((done) => { resolve = done; }));
    const pending = ResolvedAnalysisModeNavigation({ dataset, trait: "t", active: "additive", group: "all-combined" });
    const mounted = render(<AnalysisModeNavigation dataset={dataset} trait="t" active="additive" additiveGroup="all-combined" />);
    expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("href", "/datasets/clsa/interactions/t");
    expect(screen.getByRole("link", { name: "Additive associations" })).toHaveAttribute("aria-current", "page");
    resolve({ group: "all-combined", term: "sex" });
    mounted.rerender(await pending);
    expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("href", "/datasets/clsa/interactions/t?group=all-combined&term=sex");
  });

  it("keeps the same trait's additive return usable when no matching additive group is supplied", async () => {
    mocks.additive.mockResolvedValue(null);
    render(await ResolvedAnalysisModeNavigation({ dataset, trait: "t", active: "interaction", group: "all-female", interactionTerm: "sex" }));
    expect(screen.getByRole("link", { name: "Additive associations" })).toHaveAttribute("href", "/datasets/clsa/pheno/t");
    expect(screen.getByRole("link", { name: "Interactions" })).toHaveAttribute("aria-current", "page");
  });
});
