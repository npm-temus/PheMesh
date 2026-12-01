import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { AncestryProvider } from "@/components/AncestryProvider";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { publicDatasetContext, withPublicDataset } from "@/lib/pheweb/dataset-context";
import { RegionExplorer } from "./region-explorer";
import { clampToChromosome, flankWindow } from "@/lib/genomics/region-window";

const navigation = vi.hoisted(() => ({ pathname: "/datasets/ukb-saige/region/t/1%3A100-1000" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

describe("public regional rendering after the server data scope ends", () => {
  it.each(["ukb-saige", "ukb-topmed"])("renders %s with invalid local metadata and no remaining ALS scope", async (id) => {
    const dataset = getDataset(id)!;
    navigation.pathname = `/datasets/${id}/region/t/1%3A100-1000`;
    const element = await withPublicDataset(dataset, ["about"], async () => createElement(RegionExplorer, {
      trait: "t", traitLabel: "Fixture trait", ancestry: "study-cohort",
      initialWindow: { chrom: "1", start: 100, end: 1000 }, initialRows: null,
      initialFocus: null, highlightGene: null, backHref: "/pheno/t", backLabel: "Manhattan plot",
    }));
    expect(publicDatasetContext()).toBeUndefined();
    const tree = <DatasetProvider localDataset={{ ...LOCAL_DATASET, genomeBuild: null }}>
      <AncestryProvider ancestries={[{ id: "study-cohort", label: "Study cohort", color: "#584199", pooled: false }]}>{element}</AncestryProvider>
    </DatasetProvider>;
    expect(renderToStaticMarkup(tree)).toContain("Fixture trait");
  });

  it("bounds windows and navigation using the explicitly supplied study build", () => {
    const window = { chrom: "1", start: 249_000_000, end: 249_100_000 };
    expect(clampToChromosome(window, "GRCh37").end).toBe(249_100_000);
    expect(clampToChromosome(window, "GRCh38").end).toBe(248_956_422);
    expect(flankWindow("1", 249_200_000, "GRCh37").end).toBe(249_250_621);
  });
});
