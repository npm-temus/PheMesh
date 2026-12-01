import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDataset } from "@/lib/datasets";
import { association } from "@/lib/pheweb/public-model";
import { interactionAnalyses, type InteractionDefinition } from "@/lib/pheweb/pheweb2-source";
import { loadInteractionPage } from "./server";
import { INTERACTION_DATA } from "./test-fixtures";
import { renderInteractionDirectory, renderInteractionPage } from "./page";

const counterpart = vi.hoisted(() => ({ blocked: false, pending: new Promise<void>(() => {}) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/datasets/clsa/interactions", useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/pheweb/pheweb2-source", () => ({ interactionAnalyses: vi.fn() }));
vi.mock("./server", async (original) => ({ ...await original<typeof import("./server")>(), loadInteractionPage: vi.fn() }));
vi.mock("@/features/analysis-navigation/ResolvedAnalysisModeNavigation", () => ({
  ResolvedAnalysisModeNavigation: () => { if (counterpart.blocked) throw counterpart.pending; return null; },
}));

const dataset = getDataset("clsa")!;
const definition = (group: string): InteractionDefinition => ({
  ...association({ phenocode: "smoking", phenostring: "Smoking", category: "Lifestyle", pval: 1e-8, num_samples: 1000 }),
  phenocode: "smoking", effectKind: "interaction", interaction: "sex", stratum: `${group}-combined`,
  stratification: `${group}.combined`, groupLabel: `${group} ancestry · All sexes`,
});
beforeEach(() => {
  counterpart.blocked = false;
  vi.mocked(loadInteractionPage).mockResolvedValue({ status: "ready", data: INTERACTION_DATA });
  vi.mocked(interactionAnalyses).mockResolvedValue([definition("all"), definition("european")]);
});

describe("interaction browsing flow", () => {
  it("uses one catalog row per phenotype with catalog mode navigation", async () => {
    render(await renderInteractionDirectory(dataset, {}));
    const table = screen.getByRole("table", { name: "Source-declared interaction phenotypes" });
    const scroller = screen.getByRole("region", { name: "Interaction phenotypes scroll region" });
    expect(scroller).toHaveClass("relative", "overflow-x-auto");
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(scroller.className).toContain("focus-visible:outline-[#584199]");
    const thead = table.querySelector("thead")!;
    expect(thead.className).toContain("text-[#4b5563]");
    expect(thead.className).not.toContain("text-foreground/60");
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByRole("link", { name: "Smoking" })).toHaveAttribute("href", expect.stringContaining("/datasets/clsa/interactions/smoking?term=sex&group="));
    const mode = screen.getByRole("navigation", { name: "Phenotype catalog mode" });
    expect(within(mode).getByRole("link", { name: "Interactions" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("trims query strings and matches multi-word out-of-order queries with wordMatcher", async () => {
    render(await renderInteractionDirectory(dataset, { q: "  lifestyle   smoking  " }));
    const table = screen.getByRole("table", { name: "Source-declared interaction phenotypes" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByRole("link", { name: "Smoking" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("lifestyle   smoking");
  });

  it("excludes phenotypes when any search word does not match an analysis", async () => {
    render(await renderInteractionDirectory(dataset, { q: "smoking cardiology" }));
    expect(screen.getByText("No matching source-declared interaction phenotypes.")).toBeInTheDocument();
  });

  it("switches term without retaining an unavailable destination group", async () => {
    vi.mocked(loadInteractionPage).mockResolvedValue({ status: "ready", data: { ...INTERACTION_DATA, definitions: [
      ...INTERACTION_DATA.definitions, { term: "age", group: "european-combined", groupLabel: "European ancestry · All sexes" },
    ] } });
    render(await renderInteractionPage(dataset, "smoking", {}));
    const terms = screen.getByRole("navigation", { name: "Interaction term" });
    expect(within(terms).getByRole("link", { name: "Genotype × age" })).toHaveAttribute("href", "/datasets/clsa/interactions/smoking?term=age");
    expect(within(terms).getByRole("link", { name: "Genotype × sex" })).toHaveAttribute("href", "/datasets/clsa/interactions/smoking?term=sex&group=all-combined");
  });

  it("renders primary results and a usable additive return while optional counterpart discovery is pending", async () => {
    counterpart.blocked = true;
    render(await renderInteractionPage(dataset, "smoking", {}));
    expect(screen.getByRole("heading", { level: 1, name: "Smoking" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Interaction Manhattan plot/ })).toBeInTheDocument();
    const mode = screen.getByRole("navigation", { name: "Phenotype analysis mode" });
    expect(within(mode).getByRole("link", { name: "Additive associations" })).toHaveAttribute("href", "/datasets/clsa/pheno/smoking");
    expect(within(mode).getByRole("link", { name: "Interactions" })).toHaveAttribute("aria-current", "page");
  });
});
