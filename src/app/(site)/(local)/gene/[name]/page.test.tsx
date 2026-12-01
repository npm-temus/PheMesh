import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";
import { renderGenePage } from "@/features/gene-page/page";

const mocks = vi.hoisted(() => ({
  geneLocusSource: vi.fn(),
  getAncestries: vi.fn(),
  getTraitSeries: vi.fn(),
  loadGeneModel: vi.fn(),
  loadRegionRows: vi.fn(),
  geneInformation: vi.fn(),
  withDatasetData: vi.fn(async (_dataset: unknown, _view: unknown, load: () => Promise<unknown>) => load()),
}));

vi.mock("@/lib/pheweb/dataset-context", async (original) => ({
  ...await original<typeof import("@/lib/pheweb/dataset-context")>(),
  withDatasetData: mocks.withDatasetData,
}));
vi.mock("@/lib/pheweb/gene-locus", () => ({ geneLocusSource: mocks.geneLocusSource }));
vi.mock("@/lib/pheweb/queries", () => ({
  getAncestries: mocks.getAncestries,
  getTraitSeries: mocks.getTraitSeries,
}));
vi.mock("@/features/regional-page/server", () => ({
  loadGeneModel: mocks.loadGeneModel,
  loadRegionRows: mocks.loadRegionRows,
}));
vi.mock("@/components/details/GeneInformation", () => ({
  GeneInformation: (props: unknown) => {
    mocks.geneInformation(props);
    return null;
  },
}));

import GenePage from "./page";

async function renderPage() {
  return render(await GenePage({ params: Promise.resolve({ name: "HBB" }), searchParams: Promise.resolve({}) }));
}

beforeEach(() => {
  mocks.geneLocusSource.mockReset();
  mocks.getAncestries.mockReset().mockReturnValue(SAMPLE_LOOKUP);
  mocks.getTraitSeries.mockReset().mockReturnValue([]);
  mocks.loadGeneModel.mockReset().mockResolvedValue(null);
  mocks.loadRegionRows.mockReset();
  mocks.geneInformation.mockReset();
  mocks.withDatasetData.mockClear();
});

describe("GenePage release failures", () => {
  it.each(["source_invalid", "no_valid_release"] as const)("keeps %s visible when no ancestry registry can be loaded", async (status) => {
    mocks.geneLocusSource.mockReturnValue({ status });
    mocks.getAncestries.mockImplementation(() => {
      throw Object.assign(new Error("No readable release"), { code: "NO_VALID_RELEASE" });
    });

    const { container } = await renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("HBB");
    expect(container.querySelector(`[data-capability-code="${status}"]`)).toBeInTheDocument();
    expect(screen.getByText("This gene's data could not be read, so there is no region to plot.")).toBeInTheDocument();
    expect(mocks.getAncestries).not.toHaveBeenCalled();
    expect(mocks.loadRegionRows).not.toHaveBeenCalled();
  });

  it("still reads the release's ancestry metadata when a gene has coordinates", async () => {
    mocks.geneLocusSource.mockReturnValue({
      status: "empty",
      gene: { gene_name: "HBB", gene_id: null, chrom: "11", start_pos: 5225464, end_pos: 5229395 },
    });

    await renderPage();
    expect(mocks.getAncestries).toHaveBeenCalledOnce();
    expect(screen.getByText("No materialized phenotype associations are available for this source gene label.")).toBeInTheDocument();
  });

  it("treats ready status with zero rows as empty and scopes data loads once per render", async () => {
    mocks.geneLocusSource.mockReturnValue({
      status: "ready",
      gene: { gene_name: "HBB", gene_id: null, chrom: "11", start_pos: 5225464, end_pos: 5229395 },
      rows: [],
      exactCount: 0,
    });

    await renderPage();
    expect(mocks.withDatasetData).toHaveBeenCalledTimes(1);
    expect(screen.getByText("No materialized phenotype associations are available for this source gene label.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("does not fetch GRCh38 portal gene models when local genomeBuild is unconfirmed", async () => {
    mocks.geneLocusSource.mockReturnValue({
      status: "empty",
      gene: { gene_name: "HBB", gene_id: "ENSG00000244734", chrom: "11", start_pos: 5225464, end_pos: 5229395 },
    });
    const local = getLocalDataset();

    render(await renderGenePage({ dataset: { ...local, genomeBuild: null }, name: "HBB", searchParams: {} }));
    expect(mocks.loadGeneModel).not.toHaveBeenCalled();
    expect(mocks.geneInformation).toHaveBeenLastCalledWith(expect.objectContaining({ genomeBuild: null }));
    expect(mocks.withDatasetData).toHaveBeenCalledTimes(1);

    mocks.withDatasetData.mockClear();
    render(await renderGenePage({ dataset: { ...local, genomeBuild: "GRCh38" }, name: "HBB", searchParams: {} }));
    expect(mocks.loadGeneModel).toHaveBeenCalledOnce();
    expect(mocks.geneInformation).toHaveBeenLastCalledWith(expect.objectContaining({ genomeBuild: "GRCh38" }));
    expect(mocks.withDatasetData).toHaveBeenCalledTimes(1);

    render(await renderGenePage({ dataset: { ...local, genomeBuild: "GRCh37" }, name: "HBB", searchParams: {} }));
    expect(mocks.geneInformation).toHaveBeenLastCalledWith(expect.objectContaining({ genomeBuild: "GRCh37" }));
  });

  it("deduplicates regional.options from associationSource.rows when rows are sent to the client", async () => {
    mocks.geneLocusSource.mockReturnValue({
      status: "ready",
      gene: { gene_name: "HBB", gene_id: "ENSG00000244734", chrom: "11", start_pos: 5225464, end_pos: 5229395 },
      rows: [
        { trait: "hba1c", trait_label: "HbA1c", ancestry: "bangladesh", best_pval: 1e-12, best_variant_id: null, beta: 0.1, se: 0.01, af: 0.2, consequence: null },
        { trait: "height", trait_label: "Height", ancestry: "pakistan", best_pval: 1e-8, best_variant_id: null, beta: -0.2, se: 0.02, af: 0.3, consequence: null },
      ],
      exactCount: 2,
    });
    mocks.loadRegionRows.mockResolvedValue({
      status: "ready",
      response: {
        status: "ready",
        trait: "hba1c",
        ancestry: "bangladesh",
        window: { chrom: "11", start: 5125464, end: 5329395 },
        count: 0,
        rows: [],
        releaseId: "rel-1",
      },
    });
    const local = getLocalDataset();
    const element = await renderGenePage({ dataset: { ...local, genomeBuild: "GRCh38" }, name: "HBB", searchParams: {} });
    // Inspect the serialized props passed from the server page into the client GeneLocusWorkspace.
    const serialized = JSON.stringify(element, (key, value) => (key === "_owner" || key === "_store" ? undefined : value));
    const parsed = JSON.parse(serialized) as { props: { children: Array<{ props?: { children?: { props?: { regional?: { options?: unknown[] }; associationSource?: { rows?: unknown[] } } } } }> } };
    const workspaceProps = parsed.props.children[1]?.props?.children?.props;
    expect(workspaceProps?.associationSource?.rows).toHaveLength(2);
    expect(workspaceProps?.regional?.options).toEqual([]);
  });
});
