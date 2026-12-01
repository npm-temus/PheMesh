import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  publicSearch: vi.fn(),
  publicVariant: vi.fn(),
  publicStrata: vi.fn(),
  searchAutocomplete: vi.fn(),
  variantPhewasSource: vi.fn(),
  hasLocalRelease: vi.fn(() => true),
}));

vi.mock("@/lib/pheweb/public-source", async (original) => ({
  ...await original<typeof import("../src/lib/pheweb/public-source")>(),
  publicSearch: mocks.publicSearch,
  publicVariant: mocks.publicVariant,
  publicStrata: mocks.publicStrata,
}));
vi.mock("@/lib/pheweb/autocomplete", () => ({
  searchAutocomplete: mocks.searchAutocomplete,
}));
vi.mock("@/lib/pheweb/phewas", () => ({
  variantPhewasSource: mocks.variantPhewasSource,
}));
vi.mock("@/lib/pheweb/paths", async (original) => ({
  ...await original<typeof import("../src/lib/pheweb/paths")>(),
  hasLocalRelease: mocks.hasLocalRelease,
}));

import { GET } from "../src/app/api/variants/compare/route";
import { parseCompareQuery } from "../src/features/global-variant-compare/query";
import { describeCompareDatasets, runGlobalVariantCompare } from "../src/features/global-variant-compare/server";
import { DATASETS, LOCAL_DATASET, PUBLIC_DATASETS } from "../src/lib/datasets";
import * as localDatasetModule from "../src/lib/pheweb/local-dataset";
import { recordSourceReceipt } from "../src/lib/pheweb/provenance";
import { PublicSourceError } from "../src/lib/pheweb/public-http";
import type { PublicAssociation } from "../src/lib/pheweb/public-model";

function mockIdentity(patch: Partial<PublicAssociation>): PublicAssociation {
  return {
    phenocode: null,
    label: null,
    category: null,
    chrom: "10",
    pos: 112998590,
    ref: "C",
    alt: "T",
    rsids: "rs7903146",
    genes: "TCF7L2",
    pval: null,
    beta: null,
    se: null,
    consequence: "intron_variant",
    numSignificantInPeak: null,
    lambdaHundred: null,
    oddsRatio: null,
    af: 0.29,
    maf: null,
    samples: null,
    cases: null,
    controls: null,
    peaks: null,
    peak: false,
    ...patch,
  };
}

function mockPhenoRow(patch: Partial<PublicAssociation>): PublicAssociation {
  return {
    ...mockIdentity({}),
    phenocode: "250.2",
    label: "Type 2 diabetes",
    category: "Endocrine",
    pval: 1e-90,
    beta: 0.31,
    se: 0.015,
    af: 0.29,
    samples: 400_000,
    cases: 24_000,
    controls: 376_000,
    ...patch,
  };
}

beforeEach(() => {
  mocks.publicSearch.mockReset().mockResolvedValue([]);
  mocks.publicVariant.mockReset().mockRejectedValue(new PublicSourceError("not_found", "not found"));
  mocks.publicStrata.mockReset().mockResolvedValue([
    { id: "all-combined", label: "All ancestries · All sexes", color: "#584199", pooled: true, sourceCode: "all.combined" },
    { id: "eas-combined", label: "East Asian ancestry · All sexes", color: "#0d9488", pooled: false, sourceCode: "EAS.combined" },
  ]);
  mocks.searchAutocomplete.mockReset().mockReturnValue([]);
  mocks.variantPhewasSource.mockReset().mockResolvedValue({ status: "variant_not_found" });
  mocks.hasLocalRelease.mockReset().mockReturnValue(true);
});

describe("runGlobalVariantCompare (16-biobank federated engine)", () => {
  it("queries all public portals alongside all local ancestry strata when a local release is mounted", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    mocks.publicSearch.mockImplementation(async (dataset: { id: string; genomeBuild: string }) => {
      if (dataset.id === "ukb-topmed") {
        return [{ type: "variant", value: "10-112998590-C-T", label: "rs7903146 · 10:112998590:C:T", href: "/datasets/ukb-topmed/variant/10%3A112998590%3AC%3AT" }];
      }
      if (dataset.id === "bbj") {
        return [{ type: "variant", value: "10-114758349-C-T", label: "rs7903146 · 10:114758349:C:T", href: "/datasets/bbj/variant/10%3A114758349%3AC%3AT" }];
      }
      return [];
    });
    mocks.publicVariant.mockImplementation(async (dataset: { id: string }, id: string) => {
      if (dataset.id === "ukb-topmed" && id === "10-112998590-C-T") {
        return { identity: mockIdentity({}), rows: [mockPhenoRow({})] };
      }
      if (dataset.id === "bbj" && id === "10-114758349-C-T") {
        return {
          identity: mockIdentity({ pos: 114758349, af: 0.031 }),
          rows: [mockPhenoRow({ phenocode: "T2D", beta: 0.28, se: 0.02, af: 0.031, cases: 45_000, controls: 165_000 })],
        };
      }
      throw new PublicSourceError("not_found", "absent");
    });

    mocks.searchAutocomplete.mockReturnValue([
      { kind: "variant", value: "10:112998590:C:T", label: "rs7903146", extra: "10:112998590:C:T" },
    ]);
    mocks.variantPhewasSource.mockResolvedValue({
      status: "ready",
      variant: {
        variant_id: "10:112998590:C:T",
        chrom: "10",
        pos: 112998590,
        ref: "C",
        alt: "T",
        gene_name: "TCF7L2",
        consequence: "intron_variant",
        rsids: ["rs7903146"],
      },
      ancestries: [
        { id: "chinese", label: "Chinese", color: "#0d9488", pooled: false },
        { id: "indian", label: "Indian", color: "#7048e8", pooled: false },
      ],
      rows: [
        {
          trait: "T2D",
          trait_label: "Type 2 diabetes",
          category: "Metabolic",
          gene_name: "TCF7L2",
          consequence: "intron_variant",
          num_ancestries_tested: 2,
          stats: {
            chinese: { pval: 1e-12, beta: 0.26, se: 0.03, af: 0.025, maf: 0.025, num_samples: 60_000 },
            indian: { pval: 1e-18, beta: 0.34, se: 0.04, af: 0.28, maf: 0.28, num_samples: 15_000 },
          },
        },
      ],
    });

    const result = await runGlobalVariantCompare({ query: parsed.query });
    expect(result.cohorts).toHaveLength(DATASETS.length);
    const localCohort = result.cohorts.find((c) => c.datasetId === "local")!;
    expect(localCohort.status).toBe("ready");
    expect(localCohort.strata.map((s) => s.id)).toEqual(["chinese", "indian"]);
    expect(localCohort.associations).toHaveLength(2);
    expect(result.defaultOrientation).toEqual({ ref: "C", alt: "T" });
  });

  it("performs Wave-2 same-build coordinate fallback and fails closed if another rsID sits at that coordinate", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    mocks.publicSearch.mockImplementation(async (dataset: { id: string }) => {
      if (dataset.id === "ukb-topmed") {
        return [{ type: "variant", value: "10-112998590-C-T", label: "rs7903146 · 10:112998590:C:T", href: "/datasets/ukb-topmed/variant/10%3A112998590%3AC%3AT" }];
      }
      // TPMI and EstBB autocomplete do not return rs7903146 directly.
      return [];
    });

    mocks.publicVariant.mockImplementation(async (dataset: { id: string }, id: string) => {
      if (dataset.id === "ukb-topmed" && id === "10-112998590-C-T") {
        return { identity: mockIdentity({}), rows: [mockPhenoRow({})] };
      }
      if (dataset.id === "tpmi" && id === "10-112998590-C-T") {
        // TPMI has the variant without an rsID field — same-build fallback accepts it.
        return { identity: mockIdentity({ rsids: null }), rows: [mockPhenoRow({ phenocode: "250.2", af: 0.029 })] };
      }
      if (dataset.id === "estbb" && id === "10-112998590-C-T") {
        // EstBB reports a conflicting rsID at that coordinate — fail closed!
        return { identity: mockIdentity({ rsids: "rs999999999" }), rows: [mockPhenoRow({ phenocode: "E11" })] };
      }
      throw new PublicSourceError("not_found", "absent");
    });

    const result = await runGlobalVariantCompare({ query: parsed.query });
    expect(result.cohorts.find((c) => c.datasetId === "tpmi")).toMatchObject({
      status: "ready",
      resolutionMethod: "same_build_fallback",
    });
    expect(result.cohorts.find((c) => c.datasetId === "estbb")).toMatchObject({
      status: "not_found",
    });
  });

  it("bridges coordinate queries across genome builds via verified rsID and marks build_mismatch when no rsID is discovered", async () => {
    const parsed = parseCompareQuery("10:112998590:C:T", "GRCh38");
    if (!parsed.ok) throw new Error("expected valid query");

    // Case 1: UKB TOPMed (GRCh38) discovers rs7903146 -> bridges GRCh37 BBJ via rs7903146,
    // and TPMI (GRCh38) matches via swapped alleles 10-112998590-T-C.
    mocks.publicVariant.mockImplementation(async (dataset: { id: string }, id: string) => {
      if (dataset.id === "ukb-topmed" && id === "10-112998590-C-T") {
        return { identity: mockIdentity({ rsids: "rs7903146" }), rows: [mockPhenoRow({})] };
      }
      if (dataset.id === "tpmi" && id === "10-112998590-T-C") {
        return {
          identity: mockIdentity({ ref: "T", alt: "C", rsids: "rs7903146" }),
          rows: [mockPhenoRow({ beta: -0.27, af: 0.97 })],
        };
      }
      if (dataset.id === "bbj" && id === "10-114758349-C-T") {
        return { identity: mockIdentity({ pos: 114758349, rsids: "rs7903146" }), rows: [mockPhenoRow({})] };
      }
      throw new PublicSourceError("not_found", "absent");
    });
    mocks.publicSearch.mockImplementation(async (dataset: { id: string }, q: string) => {
      if (dataset.id === "bbj" && q === "rs7903146") {
        return [{ type: "variant", value: "10-114758349-C-T", label: "rs7903146 · 10:114758349:C:T", href: "/datasets/bbj/variant/10%3A114758349%3AC%3AT" }];
      }
      return [];
    });

    const bridged = await runGlobalVariantCompare({ query: parsed.query });
    expect(bridged.bridgedRsid).toBe("rs7903146");
    expect(bridged.cohorts.find((c) => c.datasetId === "tpmi")).toMatchObject({
      status: "ready",
      resolutionMethod: "swapped_alleles",
    });
    expect(bridged.cohorts.find((c) => c.datasetId === "bbj")).toMatchObject({
      status: "ready",
      resolutionMethod: "bridged_via_rsid",
      bridgedRsid: "rs7903146",
    });

    // Case 2: Novel non-rsID WGS variant on GRCh38 (no rsID returned anywhere) ->
    // reciprocal UCSC liftover maps 10:112998590:C:T -> GRCh37 10:114758349:C:T
    // to resolve bbj, koges, and qgp with an explicit "lifted_coordinate" badge!
    mocks.publicVariant.mockReset().mockImplementation(async (dataset: { id: string }, id: string) => {
      if (dataset.id === "ukb-topmed" && id === "10-112998590-C-T") {
        return { identity: mockIdentity({ rsids: null }), rows: [mockPhenoRow({})] };
      }
      if ((dataset.id === "bbj" || dataset.id === "koges" || dataset.id === "qgp") && id === "10-114758349-C-T") {
        return {
          identity: mockIdentity({ pos: 114758349, rsids: null }),
          rows: [mockPhenoRow({ phenocode: dataset.id === "qgp" ? "GLU" : "T2D", af: 0.031 })],
        };
      }
      throw new PublicSourceError("not_found", "absent");
    });
    mocks.publicSearch.mockReset().mockResolvedValue([]);

    const lifted = await runGlobalVariantCompare({ query: parsed.query });
    expect(lifted.bridgedRsid).toBeNull();
    expect(lifted.liftover).toEqual({
      fromBuild: "GRCh38",
      toBuild: "GRCh37",
      sourceVariantId: "10:112998590:C:T",
      liftedVariantId: "10:114758349:C:T",
      strand: "+",
      chain: "hg38ToHg19.primary",
    });
    for (const id of ["bbj", "koges", "qgp"]) {
      expect(lifted.cohorts.find((c) => c.datasetId === id)).toMatchObject({
        status: "ready",
        resolutionMethod: "lifted_coordinate",
        liftover: lifted.liftover,
        variant: expect.objectContaining({ variantId: "10:114758349:C:T" }),
      });
    }
    expect(mocks.publicSearch).not.toHaveBeenCalled();

    // Case 3: Truly unmappable GRCh38 coordinate fails closed to `build_mismatch` without querying GRCh37 portals.
    const unmappableQuery = parseCompareQuery("1:1:A:G", "GRCh38");
    if (!unmappableQuery.ok) throw new Error("expected valid unmappable query");
    mocks.publicVariant.mockReset().mockRejectedValue(new PublicSourceError("not_found", "absent"));
    const unmappable = await runGlobalVariantCompare({ query: unmappableQuery.query });
    expect(unmappable.liftover).toBeNull();
    expect(unmappable.cohorts.find((c) => c.datasetId === "bbj")).toMatchObject({
      status: "build_mismatch",
    });
    expect(mocks.publicVariant).not.toHaveBeenCalledWith(expect.objectContaining({ id: "bbj" }), expect.anything(), expect.anything(), expect.anything());
  });

  it("hashes full aligned statistics, source receipts, and local release boundaries into snapshotId while staying invariant to retrieval timestamps", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    let secondaryBeta = 0.14;
    let receiptDigest = "digest-a";
    let receiptTime = "2026-11-26T01:00:00.000Z";

    mocks.publicSearch.mockImplementation(async (dataset: { id: string }) =>
      dataset.id === "ukb-topmed"
        ? [{ type: "variant", value: "10-112998590-C-T", label: "rs7903146", href: "/datasets/ukb-topmed/variant/10%3A112998590%3AC%3AT" }]
        : [],
    );
    mocks.publicVariant.mockImplementation(async (dataset: { id: string }) => {
      if (dataset.id === "ukb-topmed") {
        recordSourceReceipt({
          sourceId: "ukb-topmed:pheweb1:https://pheweb.org/UKB-TOPMed/api/variant/10-112998590-C-T",
          contentDigest: receiptDigest,
          retrievedAt: receiptTime,
          identityKind: "content",
        });
        return {
          identity: mockIdentity({}),
          rows: [
            mockPhenoRow({ phenocode: "250.2", pval: 1e-90, beta: 0.31 }),
            mockPhenoRow({ phenocode: "250.1", pval: 1e-10, beta: secondaryBeta }),
          ],
        };
      }
      throw new PublicSourceError("not_found", "absent");
    });

    const first = await runGlobalVariantCompare({ query: parsed.query });
    expect(first.schemaVersion).toBe("pheweb-global-variant-compare-v2");
    expect(first.snapshotId).toMatch(/^global-v2-[0-9a-f]{64}$/);
    expect(first.localReleaseId).toBeNull();
    expect(first.sources).toHaveLength(1);
    expect(first.sources[0].contentDigest).toBe("digest-a");

    // Changing only volatile retrievedAt keeps snapshotId identical.
    receiptTime = "2026-11-26T09:00:00.000Z";
    const sameStatsDifferentTime = await runGlobalVariantCompare({ query: parsed.query });
    expect(sameStatsDifferentTime.snapshotId).toBe(first.snapshotId);

    // Changing a non-top association's beta changes snapshotId!
    secondaryBeta = 0.22;
    const changedSecondaryStat = await runGlobalVariantCompare({ query: parsed.query });
    expect(changedSecondaryStat.snapshotId).not.toBe(first.snapshotId);

    // Changing a SourceReceipt contentDigest changes snapshotId!
    secondaryBeta = 0.14;
    receiptDigest = "digest-b";
    const changedReceipt = await runGlobalVariantCompare({ query: parsed.query });
    expect(changedReceipt.snapshotId).not.toBe(first.snapshotId);
  });

  it("reconciles multiallelic rsID candidates against consensus alleles and uses Wave-2a/2b local coordinate fallbacks", async () => {
    const parsed = parseCompareQuery("rs7903146");
    if (!parsed.ok) throw new Error("expected valid query");

    // UKB TOPMed resolves C/T cleanly; BBJ autocomplete returns multiallelic [C/A, C/T] with C/A first.
    mocks.publicSearch.mockImplementation(async (dataset: { id: string }) => {
      if (dataset.id === "ukb-topmed") {
        return [{ type: "variant", value: "10-112998590-C-T", label: "rs7903146 · 10:112998590:C:T", href: "/datasets/ukb-topmed/variant/10%3A112998590%3AC%3AT" }];
      }
      if (dataset.id === "bbj") {
        return [
          { type: "variant", value: "10-114758349-C-A", label: "rs7903146 · 10:114758349:C:A", href: "/datasets/bbj/variant/10%3A114758349%3AC%3AA" },
          { type: "variant", value: "10-114758349-C-T", label: "rs7903146 · 10:114758349:C:T", href: "/datasets/bbj/variant/10%3A114758349%3AC%3AT" },
        ];
      }
      return [];
    });
    mocks.publicVariant.mockImplementation(async (dataset: { id: string }, id: string) => {
      if (dataset.id === "ukb-topmed" && id === "10-112998590-C-T") {
        return { identity: mockIdentity({}), rows: [mockPhenoRow({})] };
      }
      if (dataset.id === "bbj" && id === "10-114758349-C-A") {
        return { identity: mockIdentity({ pos: 114758349, ref: "C", alt: "A" }), rows: [mockPhenoRow({ phenocode: "T2D", beta: 0.01 })] };
      }
      if (dataset.id === "bbj" && id === "10-114758349-C-T") {
        return { identity: mockIdentity({ pos: 114758349, ref: "C", alt: "T" }), rows: [mockPhenoRow({ phenocode: "T2D", beta: 0.29 })] };
      }
      throw new PublicSourceError("not_found", "absent");
    });

    // Local release misses rsID autocomplete, so Wave-2a falls back via GRCh38 coordinates (even with swapped alleles T:C).
    mocks.searchAutocomplete.mockReturnValue([]);
    mocks.variantPhewasSource.mockImplementation(async (chrom: string, pos: number, ref: string, alt: string) => {
      if (chrom === "10" && pos === 112998590 && ref === "T" && alt === "C") {
        return {
          status: "ready" as const,
          variant: {
            variant_id: "10:112998590:T:C",
            chrom: "10",
            pos: 112998590,
            ref: "T",
            alt: "C",
            gene_name: "TCF7L2",
            consequence: "intron_variant",
            rsids: ["rs7903146"],
          },
          ancestries: [{ id: "chinese", label: "Chinese", color: "#0d9488", pooled: false }],
          rows: [
            {
              trait: "T2D",
              trait_label: "Type 2 diabetes",
              category: "Metabolic",
              gene_name: "TCF7L2",
              consequence: "intron_variant",
              num_ancestries_tested: 1,
              stats: { chinese: { pval: 1e-12, beta: -0.25, se: 0.03, af: 0.97, maf: 0.03, num_samples: 60_000 } },
            },
          ],
        };
      }
      return { status: "variant_not_found" as const };
    });

    const result = await runGlobalVariantCompare({ query: parsed.query });
    // BBJ reconciled from multiallelic C/A to allele-compatible C/T.
    expect(result.cohorts.find((c) => c.datasetId === "bbj")).toMatchObject({
      status: "ready",
      variant: expect.objectContaining({ ref: "C", alt: "T" }),
    });
    // Local release resolved via Wave-2a coordinate fallback with swapped alleles.
    expect(result.cohorts.find((c) => c.datasetId === "local")).toMatchObject({
      status: "ready",
      resolutionMethod: "same_build_fallback",
      variant: expect.objectContaining({ variantId: "10:112998590:T:C" }),
    });
  });
});

describe("GET /api/variants/compare", () => {
  it("validates query & dataset parameters and streams progressive NDJSON events with private, no-store headers", async () => {
    const bad = await GET(new NextRequest("https://example.test/api/variants/compare?q=invalid"));
    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control")).toBe("private, no-store");

    const unknown = await GET(new NextRequest("https://example.test/api/variants/compare?q=rs7903146&dataset=nope"));
    expect(unknown.status).toBe(404);

    mocks.publicSearch.mockImplementation(async (dataset: { id: string }) =>
      dataset.id === "bbj"
        ? [{ type: "variant", value: "10-114758349-C-T", label: "rs7903146 · 10:114758349:C:T", href: "/datasets/bbj/variant/10%3A114758349%3AC%3AT" }]
        : [],
    );
    mocks.publicVariant.mockImplementation(async (dataset: { id: string }) => {
      if (dataset.id === "bbj") {
        return { identity: mockIdentity({ pos: 114758349 }), rows: [mockPhenoRow({ phenocode: "T2D" })] };
      }
      throw new PublicSourceError("not_found", "absent");
    });

    // Single-dataset JSON response.
    const single = await GET(new NextRequest("https://example.test/api/variants/compare?q=rs7903146&dataset=bbj"));
    expect(single.status).toBe(200);
    expect(single.headers.get("cache-control")).toBe("private, no-store");
    expect(single.headers.get("vary")).toBe("Cookie");
    const singleBody = await single.json();
    expect(singleBody.cohorts).toHaveLength(1);
    expect(singleBody.cohorts[0]).toMatchObject({ datasetId: "bbj", status: "ready" });

    // Streaming NDJSON response across all 16 datasets.
    const streamed = await GET(new NextRequest("https://example.test/api/variants/compare?q=rs7903146&stream=1"));
    expect(streamed.status).toBe(200);
    expect(streamed.headers.get("content-type")).toContain("application/x-ndjson");
    expect(streamed.headers.get("cache-control")).toBe("private, no-store");
    const lines = (await streamed.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; result?: { datasetId: string; status: string }; snapshotId?: string });
    expect(lines[0].type).toBe("start");
    const cohortEvents = lines.filter((e) => e.type === "cohort");
    expect(cohortEvents).toHaveLength(DATASETS.length);
    expect(cohortEvents.find((e) => e.result?.datasetId === "local")?.result?.status).toBe("not_found");
    expect(cohortEvents.find((e) => e.result?.datasetId === "bbj")?.result?.status).toBe("ready");
    const done = lines[lines.length - 1];
    expect(done.type).toBe("done");
    expect(done.snapshotId).toMatch(/^global-v2-[0-9a-f]{64}$/);

    // Local dataset metadata is surfaced directly, and lifted opposite-build cohorts that miss upstream retain liftover provenance metadata.
    const spy = vi.spyOn(localDatasetModule, "getLocalDataset").mockReturnValue({
      ...LOCAL_DATASET,
      ancestryGroup: "Multi-ancestry",
      binaryEffectScale: "log_odds",
      participants: "100,000",
    });
    try {
      const described = describeCompareDatasets().find((d) => d.datasetId === "local");
      expect(described).toMatchObject({
        ancestryGroup: "Multi-ancestry",
        binaryEffectScale: "log_odds",
        participants: "100,000",
      });

      mocks.publicVariant.mockRejectedValue(new PublicSourceError("not_found", "absent"));
      const novelCoord = parseCompareQuery("10:112998590:C:T", "GRCh38");
      if (!novelCoord.ok) throw new Error("expected valid query");
      const compareOut = await runGlobalVariantCompare({ query: novelCoord.query });
      const bbjMissed = compareOut.cohorts.find((c) => c.datasetId === "bbj");
      expect(bbjMissed?.status).toBe("not_found");
      expect(bbjMissed?.resolutionMethod).toBe("lifted_coordinate");
      expect(bbjMissed?.liftover).toMatchObject({
        fromBuild: "GRCh38",
        toBuild: "GRCh37",
        sourceVariantId: "10:112998590:C:T",
        liftedVariantId: "10:114758349:C:T",
        chain: "hg38ToHg19.primary",
      });
    } finally {
      spy.mockRestore();
    }

    // Cancelling the NDJSON ReadableStream aborts cleanly without throwing.
    const cancellable = await GET(new NextRequest("https://example.test/api/variants/compare?q=rs7903146&stream=1"));
    const reader = cancellable.body!.getReader();
    await reader.read();
    await expect(reader.cancel("client closed")).resolves.toBeUndefined();
  });

  it("omits the local cohort from multi-biobank descriptions and streams when no local release is mounted", async () => {
    mocks.hasLocalRelease.mockReturnValue(false);

    const described = describeCompareDatasets();
    expect(described).toHaveLength(PUBLIC_DATASETS.length);
    expect(described.some((d) => d.datasetId === "local")).toBe(false);

    const streamed = await GET(new NextRequest("https://example.test/api/variants/compare?q=rs7903146&stream=1"));
    expect(streamed.status).toBe(200);
    const lines = (await streamed.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; datasets?: { datasetId: string }[]; result?: { datasetId: string } });
    expect(lines[0].datasets).toHaveLength(PUBLIC_DATASETS.length);
    expect(lines[0].datasets?.some((d) => d.datasetId === "local")).toBe(false);
    const cohortEvents = lines.filter((e) => e.type === "cohort");
    expect(cohortEvents).toHaveLength(PUBLIC_DATASETS.length);
    expect(cohortEvents.some((e) => e.result?.datasetId === "local")).toBe(false);
  });
});
