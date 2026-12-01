import { describe, expect, it, vi } from "vitest";
import type { FilteredManhattanSourceDto, FilteredSelection } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import { qqFixtureSource } from "@/features/visualizations-next/phenotype/qq/qq-fixture";
import {
  classifyPhenotypeSourceError,
  filteredMetadata,
  loadFilteredManhattanWorkspace,
  loadQqWorkspace,
  manhattanMetadata,
  qqMetadata,
} from "@/features/visualizations-next/phenotype/server";
import plotContract from "@/lib/plots/contracts/plot-contract.json";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { PublicSourceError } from "@/lib/pheweb/public-http";

vi.mock("@/lib/pheweb/queries", () => ({
  getAncestries: () => SAMPLE_LOOKUP,
}));

describe("qqMetadata", () => {
  it("uses testedVariants for eligible so non-autosomal variants do not fail metadata validation", () => {
    const source = qqFixtureSource();
    expect(source.counts.autosomalVariants).toBeLessThan(source.counts.testedVariants);
    expect(source.overall.count).toBe(source.counts.testedVariants);

    const metadata = qqMetadata(source, LOCAL_DATASET);
    expect(metadata.counts).toEqual({
      tested: source.counts.testedVariants,
      eligible: source.counts.testedVariants,
      included: source.overall.count,
      displayed: source.overall.points.length,
      aggregated: source.overall.count - source.overall.points.length,
    });
    expect(metadata.provenance.datasetId).toBe(LOCAL_DATASET.id);
    expect(metadata.provenance.snapshotId).toMatch(/^snapshot-v1-/);
    expect(metadata.provenance.releaseKind).toBeTruthy();
    expect(metadata.warnings).toEqual([]);
  });

  it("emits the p_value_floor warning when an overall QQ point hits p = 0", () => {
    const base = qqFixtureSource();
    const source = {
      ...base,
      overall: {
        ...base.overall,
        points: [{ ...base.overall.points[0], pval: 0, observedQ: 323 }, ...base.overall.points.slice(1)],
      },
    };

    const metadata = qqMetadata(source, LOCAL_DATASET);
    expect(metadata.warnings).toEqual([
      {
        code: "p_value_floor",
        message: "At least one p-value is plotted at or below the representable floor.",
      },
    ]);
  });

  it("emits the p_value_floor warning when a stratum QQ point reaches observedQ >= 323", () => {
    const base = qqFixtureSource();
    const stratumIndex = base.strata.findIndex((stratum) => stratum.points.length > 0);
    const target = base.strata[stratumIndex];
    const source = {
      ...base,
      strata: base.strata.map((stratum, index) =>
        index !== stratumIndex
          ? stratum
          : {
              ...target,
              points: [
                { ...target.points[0], pval: 1e-323, observedQ: 323 },
                ...target.points.slice(1),
              ],
            },
      ),
    };

    const metadata = qqMetadata(source, LOCAL_DATASET);
    expect(metadata.warnings).toEqual([
      {
        code: "p_value_floor",
        message: "At least one p-value is plotted at or below the representable floor.",
      },
    ]);
  });

  it("loads a QQ workspace whose source includes non-autosomal variants", async () => {
    const source = qqFixtureSource();
    const result = await loadQqWorkspace(
      { dataset: LOCAL_DATASET, trait: source.trait, ancestry: "bangladesh" },
      {
        qqSource: vi.fn(async () => source),
        seriesVariantEvidence: vi.fn(),
      },
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.metadata.counts.eligible).toBe(source.counts.testedVariants);
    expect(result.metadata.counts.included).toBe(source.overall.count);
  });
});

function publicSummaryFilteredSource(): FilteredManhattanSourceDto {
  const manhattan = manhattanFixtureSource({
    peaks: [
      {
        chrom: "1",
        pos: 100,
        ref: "A",
        alt: "C",
        variantId: "1:100:A:C",
        pval: 1e-10,
        q: 10,
        isPeak: true,
        significantInPeak: 3,
        beta: 0.25,
        se: 0.04,
        af: 0.3,
        maf: 0.3,
        geneName: "GENE1",
        nearestGenes: ["GENE1"],
        consequence: "missense_variant",
      },
    ],
  });
  const filter: FilteredSelection = {
    frequencyBasis: "source_af",
    publicSummary: true,
    preset: "all:all",
    variantClass: "all",
    consequenceCategory: "all",
    consequenceAvailable: false,
    afBand: { id: "all", min: null, max: null, includeMax: true },
    nullAfPolicy: "included",
    counts: {
      sourceVariants: 1,
      eligibleVariants: 1,
      excludedVariants: 0,
      eligibleDistinctLoci: 1,
      snvVariants: 1,
      indelVariants: 0,
      otherVariants: 0,
      sourceNullAfVariants: 0,
      eligibleNullAfVariants: 0,
    },
  };
  return { manhattan, filter, algorithmVersion: "public-summary-v1" };
}

describe("public dataset resilience in phenotype server loaders", () => {
  const PUBLIC_DATASET = getDataset("ukb-topmed")!;

  it("classifies PublicSourceError unavailable as retryable query_timeout and not_found as series_missing", () => {
    expect(classifyPhenotypeSourceError(new PublicSourceError("unavailable", "upstream 503"))).toBe("query_timeout");
    expect(classifyPhenotypeSourceError(new PublicSourceError("not_found", "missing"))).toBe("series_missing");
  });

  it("returns retryable query_timeout when filteredManhattanSource throws PublicSourceError unavailable", async () => {
    const result = await loadFilteredManhattanWorkspace(
      { dataset: PUBLIC_DATASET, trait: "250.2", ancestry: "all-mega", preset: "all:all", focus: null },
      {
        filteredManhattanSource: vi.fn(async () => {
          throw new PublicSourceError("unavailable", "upstream 503");
        }),
        seriesVariantEvidence: vi.fn(),
      },
    );
    expect(result).toEqual({ status: "error", code: "query_timeout", retryable: true, metadata: null });
  });

  it("resolves a public summary ?focus= already present in model.points without calling seriesVariantEvidence", async () => {
    const source = publicSummaryFilteredSource();
    const seriesVariantEvidence = vi.fn(async () => {
      throw new PublicSourceError("unavailable", "variant endpoint down");
    });

    const result = await loadFilteredManhattanWorkspace(
      { dataset: PUBLIC_DATASET, trait: "250.2", ancestry: "all-mega", preset: "all:all", focus: "1:100:A:C" },
      {
        filteredManhattanSource: vi.fn(async () => source),
        seriesVariantEvidence,
      },
    );

    expect(seriesVariantEvidence).not.toHaveBeenCalled();
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.focusStatus).toEqual({
      status: "ready",
      requestedVariantId: "1:100:A:C",
      retainedInPlot: true,
    });
    expect(result.data.selectedEvidence).toMatchObject({
      variantId: "1:100:A:C",
      pval: 1e-10,
      beta: 0.25,
      se: 0.04,
      af: 0.3,
      geneName: "GENE1",
      consequence: "missense_variant",
    });
  });

  it("degrades gracefully when supplementary seriesVariantEvidence throws PublicSourceError unavailable on a public summary", async () => {
    const source = publicSummaryFilteredSource();
    const seriesVariantEvidence = vi.fn(async () => {
      throw new PublicSourceError("unavailable", "upstream /api/variant 503");
    });

    const result = await loadFilteredManhattanWorkspace(
      { dataset: PUBLIC_DATASET, trait: "250.2", ancestry: "all-mega", preset: "all:all", focus: "9:999:G:T" },
      {
        filteredManhattanSource: vi.fn(async () => source),
        seriesVariantEvidence,
      },
    );

    expect(seriesVariantEvidence).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.selectedEvidence).toBeNull();
    expect(result.data.focusStatus).toEqual({ status: "not_requested" });
    expect(result.data.model.points).toHaveLength(1);
  });

  it("reports variant_not_found when supplementary seriesVariantEvidence throws PublicSourceError not_found", async () => {
    const source = publicSummaryFilteredSource();
    const seriesVariantEvidence = vi.fn(async () => {
      throw new PublicSourceError("not_found", "404");
    });

    const result = await loadFilteredManhattanWorkspace(
      { dataset: PUBLIC_DATASET, trait: "250.2", ancestry: "all-mega", preset: "all:all", focus: "9:999:G:T" },
      {
        filteredManhattanSource: vi.fn(async () => source),
        seriesVariantEvidence,
      },
    );

    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.data.selectedEvidence).toBeNull();
    expect(result.data.focusStatus).toEqual({
      status: "unavailable",
      code: "variant_not_found",
      requestedVariantId: "9:999:G:T",
    });
  });

  it("emits partial_genome_coverage warning for unfiltered/public truncated autosomes, but suppresses it on filtered local presets", () => {
    const truncatedManhattan = {
      ...manhattanFixtureSource({
        chromosomes: plotContract.chromosomes,
        peaks: [{ chrom: "6", pos: 135_418_916, pval: 1.6e-132, q: 131.8, isPeak: true, variantId: "6:135418916:A:G" }],
        densityBins: [],
      }),
      summaryBins: Array.from({ length: 12 }, (_, idx) => ({
        chrom: String(idx + 1),
        pos: idx === 11 ? 16_500_000 : 90_000_000,
        values: [2],
        extents: [[0.5, 3]] as [number, number][],
      })),
    };
    const baseFilter: FilteredSelection = {
      frequencyBasis: "source_af",
      publicSummary: true,
      preset: "all:all",
      variantClass: "all",
      consequenceCategory: "all",
      consequenceAvailable: false,
      afBand: { id: "all", min: null, max: null, includeMax: true },
      nullAfPolicy: "included",
      counts: {
        sourceVariants: 1, eligibleVariants: 1, excludedVariants: 0, eligibleDistinctLoci: 1,
        snvVariants: 1, indelVariants: 0, otherVariants: 0, sourceNullAfVariants: 0, eligibleNullAfVariants: 0,
      },
    };
    const publicMeta = filteredMetadata(
      { manhattan: truncatedManhattan, filter: baseFilter, algorithmVersion: "public-pheweb-summary-v1" },
      1,
      false,
      PUBLIC_DATASET,
    );
    expect(publicMeta.warnings).toEqual([
      expect.objectContaining({
        code: "partial_genome_coverage",
        message: expect.stringContaining("chr12:16.5 Mb"),
      }),
    ]);

    const localUnfilteredMeta = manhattanMetadata(truncatedManhattan, 1, false, LOCAL_DATASET);
    expect(localUnfilteredMeta.warnings.map((warning) => warning.code)).toContain("partial_genome_coverage");

    // Sparse local filter (e.g. LOF + rare AF) should not warn as a truncated source.
    const sparseLocalFiltered = filteredMetadata(
      {
        manhattan: truncatedManhattan,
        filter: { ...baseFilter, publicSummary: false, preset: "snv:0-0.005", consequenceCategory: "lof" },
        algorithmVersion: "source-af-presets-v1",
      },
      1,
      false,
      LOCAL_DATASET,
    );
    expect(sparseLocalFiltered.warnings).toEqual([]);
  });
});
