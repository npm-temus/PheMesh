import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoValidReleaseError } from "./paths";

const mocks = vi.hoisted(() => ({
  resolveGene: vi.fn(),
  phenotypesForGene: vi.fn(),
  getCatalog: vi.fn(),
  variantPhewas: vi.fn(),
}));

vi.mock("./genes", () => ({ resolveGene: mocks.resolveGene }));
vi.mock("./sqlite", () => ({ phenotypesForGene: mocks.phenotypesForGene }));
vi.mock("./catalog", () => ({ getCatalog: mocks.getCatalog }));
vi.mock("./tabix", () => ({ variantPhewas: mocks.variantPhewas }));

import { geneLocusSource } from "./gene-locus";
import { variantPhewasSource } from "./phewas";

beforeEach(() => {
  mocks.resolveGene.mockReset();
  mocks.phenotypesForGene.mockReset();
  mocks.getCatalog.mockReset();
  mocks.variantPhewas.mockReset();
});

describe("geneLocusSource and variantPhewasSource error classification and limits", () => {
  it("enforces GENE_ROW_LIMIT when resolution is null and reports exactCount matching declared rows", () => {
    const byPhenocode = new Map(
      Array.from({ length: 205 }, (_, i) => [
        `P${i}`,
        { trait: `trait_${i}`, ancestry: "bangladesh", traitLabel: `Trait ${i}` },
      ]),
    );
    mocks.resolveGene.mockReturnValue(null);
    mocks.getCatalog.mockReturnValue({ byPhenocode, topHits: [] });
    mocks.phenotypesForGene.mockReturnValue(
      Array.from({ length: 201 }, (_, i) => ({
        phenocode: `P${i}`, ancestry: "bangladesh", traitLabel: null, category: null,
        pval: 1e-6, beta: 0.1, se: 0.02, af: 0.2,
      })),
    );
    expect(geneLocusSource("UNLISTED")).toEqual({ status: "result_limit_exceeded", limit: 200, gene: null });

    // Undeclared phenocodes are excluded from rows and must not inflate exactCount.
    mocks.phenotypesForGene.mockReturnValue([
      { phenocode: "P0", ancestry: "bangladesh", traitLabel: null, category: null, pval: 1e-8, beta: 0.1, se: 0.01, af: 0.1 },
      { phenocode: "UNDECLARED", ancestry: "bangladesh", traitLabel: null, category: null, pval: 1e-9, beta: 0.2, se: 0.01, af: 0.1 },
    ]);
    const ready = geneLocusSource("UNLISTED");
    expect(ready).toMatchObject({ status: "ready", gene: null, exactCount: 1 });
    if (ready.status === "ready") expect(ready.rows).toHaveLength(1);
  });

  it("classifies NoValidReleaseError as no_valid_release rather than source_invalid in geneLocusSource", () => {
    mocks.resolveGene.mockImplementationOnce(() => { throw new NoValidReleaseError("unmounted"); });
    expect(geneLocusSource("HBB")).toEqual({ status: "no_valid_release" });

    mocks.resolveGene.mockReturnValueOnce(null);
    mocks.getCatalog.mockImplementationOnce(() => { throw new NoValidReleaseError("unmounted"); });
    expect(geneLocusSource("HBB")).toEqual({ status: "no_valid_release" });

    mocks.resolveGene.mockReturnValueOnce(null);
    mocks.getCatalog.mockReturnValueOnce({ byPhenocode: new Map(), topHits: [] });
    mocks.phenotypesForGene.mockImplementationOnce(() => { throw new NoValidReleaseError("unmounted"); });
    expect(geneLocusSource("HBB")).toEqual({ status: "no_valid_release" });
  });

  it("classifies NoValidReleaseError as no_valid_release rather than source_invalid in variantPhewasSource", async () => {
    mocks.variantPhewas.mockRejectedValueOnce(new NoValidReleaseError("unmounted"));
    expect(await variantPhewasSource("1", 100, "A", "G")).toEqual({ status: "no_valid_release" });

    mocks.variantPhewas.mockResolvedValueOnce({
      variantId: "1:100:A:G", chrom: "1", pos: 100, ref: "A", alt: "G",
      rsids: [], nearestGenes: [], geneName: null, consequence: null, cells: [], untestedPhenocodes: [],
    });
    mocks.getCatalog.mockImplementationOnce(() => { throw new NoValidReleaseError("invalid dataset.json"); });
    expect(await variantPhewasSource("1", 100, "A", "G")).toEqual({ status: "no_valid_release" });
  });
});
