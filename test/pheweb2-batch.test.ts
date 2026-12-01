import { beforeEach, describe, expect, it, vi } from "vitest";
import { getCatalog } from "@/lib/pheweb/catalog";
import { seriesRegion, SeriesRowLimitError } from "@/lib/pheweb/tabix";
import { loadPheweb2BatchVariants } from "@/lib/pheweb/pheweb2-batch";
import * as api from "@/lib/pheweb/pheweb2-api";

vi.mock("@/lib/pheweb/catalog", () => ({ getCatalog: vi.fn() }));
vi.mock("@/lib/pheweb/tabix", () => ({ seriesRegion: vi.fn(), SeriesRowLimitError: class extends Error {} }));

const series = { trait: "trait", ancestry: "group", phenocode: "G_trait" };
beforeEach(() => {
  vi.mocked(getCatalog).mockReturnValue({
    ancestries: [{ id: "group" }],
    byPhenocode: new Map([["G_trait", series]]),
    byTrait: new Map([["trait", [series]]]),
  } as unknown as ReturnType<typeof getCatalog>);
  vi.mocked(seriesRegion).mockReset();
});

describe("PheWeb2 missing-association batches", () => {
  it("accepts native and phenotype.group series identities and preserves effect values", async () => {
    vi.mocked(seriesRegion).mockResolvedValue([{
      variantId: "1:100:A:G", chrom: "1", pos: 100, ref: "A", alt: "G", rsids: ["rs1"], nearestGenes: ["GENE"],
      pval: 0, beta: -0.25, se: 0.1, af: 0.9, maf: null, numSamples: 10, consequence: null,
    }]);
    const output = await loadPheweb2BatchVariants({ "trait.group": ["1-100-A-G"], G_trait: ["1:100:A:G"] });
    expect(output.data["trait.group"]).toEqual(output.data.G_trait);
    expect(output.data.G_trait[0]).toMatchObject({ pval: 0, beta: -0.25, sebeta: 0.1, af: 0.9, maf: null, n_samples: 10 });
    expect(seriesRegion).toHaveBeenCalledWith("trait", "group", "1", 100, 100, { maxRows: 200_000 });
    expect(seriesRegion).toHaveBeenCalledOnce();
  });

  it("matches upstream genomic result ordering and reuses duplicate and absent point lookups", async () => {
    vi.mocked(seriesRegion).mockImplementation(async (_trait, _ancestry, chrom, pos) => pos === 999 ? [] :
      (pos === 100 ? ["T", "G", "C"] : ["G"]).map(alt => ({
        chrom, pos, ref: "A", alt, variantId: `${chrom}:${pos}:A:${alt}`,
        rsids: [], nearestGenes: [], consequence: null, pval: .1, beta: null, se: null, af: .2, maf: null,
      })));
    const output = await loadPheweb2BatchVariants({
      G_trait: ["2-1-A-G", "1-200-A-G", "1-100-A-T", "1-100-A-G", "10-1-A-G", "1-100-A-G", "1-999-A-G", "1-999-A-G"],
      "trait.group": ["chr1:100:A:G", "1:999:A:G"],
    });
    expect(output.data.G_trait.map(row => `${row.chrom}-${row.pos}-${row.ref}-${row.alt}`)).toEqual([
      "1-100-A-T", "1-100-A-G", "1-100-A-G", "1-200-A-G", "10-1-A-G", "2-1-A-G",
    ]);
    expect(output.data["trait.group"]).toHaveLength(1);
    expect(seriesRegion).toHaveBeenCalledTimes(5);
  });

  it("omits absent variants rather than manufacturing zero-valued associations", async () => {
    vi.mocked(seriesRegion).mockResolvedValue([]);
    expect(await loadPheweb2BatchVariants({ G_trait: ["1-100-A-G"] })).toEqual({ message: "success", data: { G_trait: [] } });
  });

  it("validates the entire request before any association read", async () => {
    await expect(loadPheweb2BatchVariants({ G_trait: ["1-100-A-G"], "trait.group": ["bad"] })).rejects.toMatchObject({ status: 400 });
    expect(seriesRegion).not.toHaveBeenCalled();
    await expect(loadPheweb2BatchVariants({ G_trait: Array(129).fill("1-100-A-G") })).rejects.toMatchObject({ status: 413 });
    expect(seriesRegion).not.toHaveBeenCalled();
    await expect(loadPheweb2BatchVariants({ unknown: ["1-100-A-G"] })).rejects.toMatchObject({ status: 404 });
  });

  it("honors request cancellation before opening association readers", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(loadPheweb2BatchVariants({ G_trait: ["1-100-A-G"] }, { signal: controller.signal })).rejects.toThrow("cancelled");
    expect(seriesRegion).not.toHaveBeenCalled();
  });

  it("limits a single-position read before accepting an unbounded allele pileup", async () => {
    vi.mocked(seriesRegion).mockRejectedValue(new SeriesRowLimitError(200_000));
    await expect(loadPheweb2BatchVariants({ G_trait: ["1-100-A-G"] }))
      .rejects.toMatchObject({ status: 413, code: "batch_too_dense" });
  });

  it("bounds duplicate expansion before serializing an oversized coordinate result", async () => {
    const row = {
      variantId: "1:100:A:G", chrom: "1", pos: 100, ref: "A", alt: "G", rsids: [], nearestGenes: [],
      pval: .1, beta: null, se: null, af: .2, maf: null, consequence: null,
    };
    // 1,563 source rows times 128 requested copies would produce 200,064
    // response objects, even though the coordinate and input each fit their caps.
    vi.mocked(seriesRegion).mockResolvedValue(Array(1_563).fill(row));
    const serialized = vi.spyOn(api, "serializePheweb2SeriesRow");
    await expect(loadPheweb2BatchVariants({ G_trait: Array(128).fill("1-100-A-G") }))
      .rejects.toMatchObject({ status: 413, code: "batch_too_dense" });
    expect(serialized).not.toHaveBeenCalled();
    expect(seriesRegion).toHaveBeenCalledOnce();
  });

  it("shares the output row budget across aliased batch keys", async () => {
    const row = {
      variantId: "1:100:A:G", chrom: "1", pos: 100, ref: "A", alt: "G", rsids: [], nearestGenes: [],
      pval: .1, beta: null, se: null, af: .2, maf: null, consequence: null,
    };
    vi.mocked(seriesRegion).mockResolvedValue(Array(1_563).fill(row));
    const serialized = vi.spyOn(api, "serializePheweb2SeriesRow").mockReturnValue({ pval: .1 });
    await expect(loadPheweb2BatchVariants({
      G_trait: Array(64).fill("1-100-A-G"), "trait.group": Array(64).fill("1-100-A-G"),
    })).rejects.toMatchObject({ status: 413, code: "batch_too_dense" });
    // The second key is rejected before any of its duplicates are serialized.
    expect(serialized).toHaveBeenCalledTimes(100_032);
    expect(seriesRegion).toHaveBeenCalledOnce();
  });
});
