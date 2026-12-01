import { describe, expect, it, vi } from "vitest";
import { loadVariantPage } from "@/features/variant-page/server";
import { getDataset, LOCAL_DATASET } from "@/lib/datasets";
import { NoValidReleaseError } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";

const IDENTITY = { chrom: "11", pos: 5227002, ref: "T", alt: "A" } as const;
const PUBLIC_DATASET = getDataset("ukb-saige")!;

describe("loadVariantPage error classification", () => {
  it("classifies NoValidReleaseError as non-retryable no_valid_release", async () => {
    const result = await loadVariantPage(LOCAL_DATASET, IDENTITY, {
      getVariantPhewasSource: vi.fn(async () => {
        throw new NoValidReleaseError("PheWeb data is not readable");
      }),
      getPhewasReleaseMetadata: vi.fn(),
    });
    expect(result).toEqual({
      status: "issue",
      issue: { status: "unavailable", code: "no_valid_release", metadata: null },
    });
  });

  it("classifies InvalidPublicData as non-retryable source_invalid", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await loadVariantPage(LOCAL_DATASET, IDENTITY, {
        getVariantPhewasSource: vi.fn(async () => {
          throw new InvalidPublicData();
        }),
        getPhewasReleaseMetadata: vi.fn(),
      });
      expect(result).toEqual({
        status: "issue",
        issue: { status: "unavailable", code: "source_invalid", metadata: null },
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("keeps unexpected errors as retryable unknown_failure", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await loadVariantPage(LOCAL_DATASET, IDENTITY, {
        getVariantPhewasSource: vi.fn(async () => {
          throw new Error("disk error");
        }),
        getPhewasReleaseMetadata: vi.fn(),
      });
      expect(result).toEqual({
        status: "issue",
        issue: { status: "error", code: "unknown_failure", retryable: true, metadata: null },
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("rethrows PublicSourceError and InvalidPublicData for public datasets instead of returning local CapabilityNotice issues", async () => {
    const unavailable = new PublicSourceError("unavailable", "Upstream 503");
    await expect(
      loadVariantPage(PUBLIC_DATASET, IDENTITY, {
        getVariantPhewasSource: vi.fn(async () => { throw unavailable; }),
        getPhewasReleaseMetadata: vi.fn(),
      }),
    ).rejects.toBe(unavailable);

    const invalid = new InvalidPublicData();
    await expect(
      loadVariantPage(PUBLIC_DATASET, IDENTITY, {
        getVariantPhewasSource: vi.fn(async () => { throw invalid; }),
        getPhewasReleaseMetadata: vi.fn(),
      }),
    ).rejects.toBe(invalid);
  });

  it("throws InvalidPublicData when public source rows fail payload encoding validation", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        loadVariantPage(PUBLIC_DATASET, IDENTITY, {
          getVariantPhewasSource: vi.fn(async () => ({
            status: "ready" as const,
            variant: { variant_id: "11:5227002:T:A", ...IDENTITY, gene_name: null, consequence: null, rsids: [] },
            ancestries: [{ id: "study-cohort", label: "Study cohort", color: "#584199", pooled: false }],
            rows: [{
              trait: "bad",
              trait_label: "Bad",
              category: null,
              gene_name: null,
              consequence: null,
              num_ancestries_tested: 1,
              stats: { "study-cohort": { pval: 2, beta: null, se: null, af: null, maf: null, num_samples: null } },
            }],
          })),
          getPhewasReleaseMetadata: vi.fn(async () => ({ releaseId: "rel-pub", sourceVersion: null })),
        }),
      ).rejects.toBeInstanceOf(InvalidPublicData);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
