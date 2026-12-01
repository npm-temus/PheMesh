import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scientificDigest } from "./provenance";
import { createAncestryLookup } from "@/lib/ancestry";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { NoValidReleaseError } from "@/lib/pheweb/paths";
import type { FilteredManhattanSourceDto } from "@/lib/plots/source-contracts";
import type { PhewasSourceResult } from "./phewas";
import type { SeriesRow } from "./tabix";

const mocks = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  getReleaseId: vi.fn(),
  getAncestries: vi.fn(),
}));

vi.mock("./catalog", () => ({
  getCatalog: () => mocks.getCatalog(),
}));

vi.mock("./queries", () => ({
  getReleaseId: () => mocks.getReleaseId(),
  getAncestries: () => mocks.getAncestries(),
}));

import {
  datasetIdentity,
  filteredResultSnapshot,
  phewasResultSnapshot,
  regionalResultSnapshot,
} from "./result-snapshots";

const noValidRelease = () => new NoValidReleaseError("PheWeb data is not readable");

const sampleRow: SeriesRow = {
  variantId: "1:100:A:G",
  chrom: "1",
  pos: 100,
  ref: "A",
  alt: "G",
  rsids: [],
  nearestGenes: ["GENE1"],
  consequence: null,
  pval: 1e-8,
  beta: 0.1,
  se: 0.02,
  af: 0.2,
  maf: 0.2,
};

const sampleWindow = { chrom: "1", start: 1, end: 1000 };

function sampleFiltered(releaseId = "release-fixture"): FilteredManhattanSourceDto {
  return {
    algorithmVersion: "test-v1",
    manhattan: {
      recordUnit: "association_records",
      releaseId,
      genomeBuild: "GRCh38",
      trait: "bmi",
      ancestry: "all-mega",
      chromosomes: [{ name: "1", length: 248_956_422 }],
      parameters: {
        peakAlgorithmVersion: "test-1",
        positionBinBp: 3_000_000,
        qBuckets: [{ min: 0, max: 323, width: 1, includeMax: true }],
      },
      counts: {
        testedVariants: 1,
        binnedVariants: 0,
        displayedPeaks: 1,
        displayedUnbinned: 0,
        representatives: 1,
        secondaryRepresentatives: 0,
        genomeWideRepresentatives: 1,
      },
      peaks: [],
      unbinned: [],
      densityBins: [],
    },
    filter: {
      frequencyBasis: "source_af",
      preset: "all:all",
      variantClass: "all",
      consequenceCategory: "all",
      consequenceAvailable: false,
      afBand: { id: "all", min: null, max: null, includeMax: null },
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
    },
  };
}

function samplePhewas(): Extract<PhewasSourceResult, { status: "ready" }> {
  return {
    status: "ready",
    variant: {
      variant_id: "1:100:A:G",
      chrom: "1",
      pos: 100,
      ref: "A",
      alt: "G",
      gene_name: "GENE1",
      consequence: null,
      rsids: [],
    },
    rows: [],
    ancestries: SAMPLE_ANCESTRIES,
  };
}

beforeEach(() => {
  mocks.getCatalog.mockReset().mockImplementation(() => { throw noValidRelease(); });
  mocks.getReleaseId.mockReset().mockImplementation(() => { throw noValidRelease(); });
  mocks.getAncestries.mockReset().mockImplementation(() => { throw noValidRelease(); });
});

describe("result-snapshots", () => {
  it("returns public datasets directly without reading the local catalog or queries", () => {
    const publicDataset = getDataset("ukb-saige")!;
    expect(datasetIdentity(publicDataset)).toBe(publicDataset);
    expect(mocks.getCatalog).not.toHaveBeenCalled();
    expect(mocks.getReleaseId).not.toHaveBeenCalled();
  });

  it("uses the mounted catalog identity and ancestries when getCatalog succeeds", () => {
    mocks.getCatalog.mockReturnValue({
      releaseId: "pheweb-manifest-v1-abc",
      releaseKind: "manifest",
      ancestries: SAMPLE_ANCESTRIES,
    });

    expect(datasetIdentity(LOCAL_DATASET)).toEqual({
      datasetId: "local",
      releaseId: "pheweb-manifest-v1-abc",
      releaseKind: "manifest",
    });

    const pooled = regionalResultSnapshot(LOCAL_DATASET, {
      trait: "bmi", ancestry: "all-mega", window: sampleWindow, rows: [sampleRow],
    });
    expect(pooled.releaseId).toBe("pheweb-manifest-v1-abc");
    expect(pooled.releaseKind).toBe("manifest");

    mocks.getCatalog.mockReturnValue({
      releaseId: "pheweb-manifest-v1-abc",
      releaseKind: "manifest",
      ancestries: SAMPLE_ANCESTRIES.map((entry) => ({ ...entry, pooled: false })),
    });
    const unpooled = regionalResultSnapshot(LOCAL_DATASET, {
      trait: "bmi", ancestry: "all-mega", window: sampleWindow, rows: [sampleRow],
    });
    expect(unpooled.snapshotId).not.toBe(pooled.snapshotId);
    expect(mocks.getReleaseId).not.toHaveBeenCalled();
    expect(mocks.getAncestries).not.toHaveBeenCalled();
  });

  it("fails closed with NoValidReleaseError when no valid release exists and no caller fallback is supplied", () => {
    expect(() => datasetIdentity(LOCAL_DATASET)).toThrow(/PheWeb data is not readable/);
    expect(() => phewasResultSnapshot(LOCAL_DATASET, samplePhewas())).toThrow(/PheWeb data is not readable/);
    expect(() => regionalResultSnapshot(LOCAL_DATASET, {
      trait: "bmi", ancestry: "all-mega", window: sampleWindow, rows: [sampleRow],
    })).toThrow(/PheWeb data is not readable/);
    expect(() => filteredResultSnapshot(LOCAL_DATASET, sampleFiltered("   "))).toThrow(/PheWeb data is not readable/);
  });

  it("does not swallow non-NoValidReleaseError faults from getCatalog or queries", () => {
    mocks.getCatalog.mockImplementation(() => { throw new TypeError("catalog corruption"); });
    expect(() => datasetIdentity(LOCAL_DATASET, "fallback-rel")).toThrow(TypeError);
    expect(() => filteredResultSnapshot(LOCAL_DATASET, sampleFiltered())).toThrow(TypeError);

    mocks.getCatalog.mockImplementation(() => { throw noValidRelease(); });
    mocks.getReleaseId.mockImplementation(() => { throw new Error("catalog gone"); });
    expect(() => datasetIdentity(LOCAL_DATASET, "fallback-rel")).toThrow("catalog gone");
    expect(() => filteredResultSnapshot(LOCAL_DATASET, sampleFiltered())).toThrow("catalog gone");

    mocks.getReleaseId.mockReturnValue("rel-test");
    mocks.getAncestries.mockImplementation(() => { throw new Error("ancestry fault"); });
    expect(() => filteredResultSnapshot(LOCAL_DATASET, sampleFiltered())).toThrow("ancestry fault");
  });

  it("falls back to mocked queries.getReleaseId and queries.getAncestries when getCatalog throws NoValidReleaseError", () => {
    mocks.getReleaseId.mockReturnValue("pheweb-manifest-v1-mock");
    mocks.getAncestries.mockReturnValue(createAncestryLookup(SAMPLE_ANCESTRIES));

    expect(datasetIdentity(LOCAL_DATASET)).toEqual({
      datasetId: "local",
      releaseId: "pheweb-manifest-v1-mock",
      releaseKind: "manifest",
    });

    const first = filteredResultSnapshot(LOCAL_DATASET, sampleFiltered("ignored-when-queries-succeed"));
    expect(first.releaseId).toBe("pheweb-manifest-v1-mock");
    expect(first.releaseKind).toBe("manifest");

    mocks.getAncestries.mockReturnValue(createAncestryLookup(SAMPLE_ANCESTRIES.map((entry) => ({ ...entry, pooled: false }))));
    const second = filteredResultSnapshot(LOCAL_DATASET, sampleFiltered("ignored-when-queries-succeed"));
    expect(second.snapshotId).not.toBe(first.snapshotId);
  });

  it("falls back to caller-supplied releaseId and empty groups for fixture DTOs when unmounted", () => {
    const filteredLive = filteredResultSnapshot(LOCAL_DATASET, sampleFiltered("release-fixture"));
    expect(filteredLive.releaseId).toBe("release-fixture");
    expect(filteredLive.releaseKind).toBe("live_fingerprint");
    expect(filteredLive.snapshotId).toMatch(/^snapshot-v1-[a-f0-9]{64}$/);

    const filteredManifest = filteredResultSnapshot(LOCAL_DATASET, sampleFiltered("pheweb-manifest-v1-fixture"));
    expect(filteredManifest.releaseId).toBe("pheweb-manifest-v1-fixture");
    expect(filteredManifest.releaseKind).toBe("manifest");

    const regional = regionalResultSnapshot(LOCAL_DATASET, {
      trait: "bmi", ancestry: "bangladesh", window: sampleWindow, rows: [sampleRow], releaseId: "release-1",
    });
    expect(regional.releaseId).toBe("release-1");
    expect(regional.releaseKind).toBe("live_fingerprint");
    expect(regional.snapshotId).toMatch(/^snapshot-v1-[a-f0-9]{64}$/);

    const phewas = phewasResultSnapshot(LOCAL_DATASET, { ...samplePhewas(), releaseId: "pheweb-manifest-v1-phewas" });
    expect(phewas.releaseId).toBe("pheweb-manifest-v1-phewas");
    expect(phewas.releaseKind).toBe("manifest");
    expect(phewas.snapshotId).toMatch(/^snapshot-v1-[a-f0-9]{64}$/);
  });

  it("streaming scientificDigest matches canonical JSON SHA-256 byte-for-byte and enforces input invariants", () => {
    const oracle = (value: unknown): unknown => {
      if (value === null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(oracle);
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, oracle(v)]),
      );
    };
    const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(oracle(value))).digest("hex");

    const samples: unknown[] = [
      null,
      true,
      false,
      0,
      -0,
      1.23e-20,
      "hello \"world\" \n\u2028\u2029",
      "lone surrogate \ud800 end",
      [1, null, "x", { z: 1, a: undefined, b: [true, -0, { d: "4", c: 3 }] }],
      Object.assign(Object.create(null), { b: 2, a: 1 }),
    ];
    for (const sample of samples) {
      expect(scientificDigest(sample)).toBe(sha(sample));
    }
    expect(scientificDigest({ b: 2, a: 1, skip: undefined })).toBe(scientificDigest({ a: 1, b: 2 }));
    expect(() => scientificDigest(Number.NaN)).toThrow(TypeError);
    expect(() => scientificDigest(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => scientificDigest(undefined)).toThrow(TypeError);
    expect(() => scientificDigest(new Date())).toThrow(TypeError);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => scientificDigest(cyclic)).toThrow(TypeError);
  });
});
