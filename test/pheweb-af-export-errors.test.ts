import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SAMPLE_LOOKUP } from "@/lib/ancestry-fixtures";
import { LOCAL_DATASET } from "@/lib/datasets";
import { buildResultSnapshot, recordSourceReceipt } from "@/lib/pheweb/provenance";
import { qqFixtureSource } from "@/features/visualizations-next/phenotype/qq/qq-fixture";
import { manhattanFixtureSource } from "@/features/visualizations-next/phenotype/manhattan/manhattan-fixture";
import { filteredResultSnapshot } from "@/lib/pheweb/result-snapshots";

const mocks = vi.hoisted(() => ({ source: vi.fn(), qq: vi.fn() }));
vi.mock("@/lib/pheweb/queries", () => ({ getReleaseId: () => "release", getAncestries: () => SAMPLE_LOOKUP }));
vi.mock("@/lib/pheweb/plots", () => ({ filteredManhattanSource: mocks.source, qqSource: mocks.qq }));
import { GET } from "@/app/api/visualizations/phenotype/export/route";

const url = "http://localhost/api/visualizations/phenotype/export?family=filtered-manhattan&format=json&scope=displayed_subset&release=release&trait=test&ancestry=cohort&afFilterPreset=all:all";
beforeEach(() => {
  mocks.source.mockReset();
  mocks.qq.mockReset();
  vi.stubEnv("EXPORTS_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["SOURCE_INVALID", "source_invalid", 422],
  ["QUERY_BUSY", "query_busy", 503],
  ["QUERY_TIMEOUT", "query_timeout", 504],
  ["NO_VALID_RELEASE", "source_unavailable", 503],
  ["RELEASE_OBJECT_MISSING", "source_unavailable", 404],
  ["ENOENT", "source_unavailable", 404],
] as const)("maps %s to a handled export outcome", async (code, expected, status) => {
  mocks.source.mockRejectedValue(Object.assign(new Error(code), { code }));
  const response = await GET(new NextRequest(url));
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code: expected });
  if (code === "QUERY_BUSY") expect(response.headers.get("Retry-After")).toBe("5");
});

it("rejects a legacy folded export request instead of changing its scientific meaning", async () => {
  const response = await GET(new NextRequest(url.replace("afFilterPreset", "filterPreset")));
  expect(response.status).toBe(400);
  expect(mocks.source).not.toHaveBeenCalled();
});

it("captures provenance, enforces snapshot checks, and sanitizes ancestry filenames for QQ exports", async () => {
  const longAncestry = "b".repeat(120);
  const qqData = { ...qqFixtureSource(), releaseId: "release", trait: "test", ancestry: longAncestry };
  mocks.qq.mockImplementation(async () => {
    recordSourceReceipt({ sourceId: "local:series.gz", contentDigest: "abc", retrievedAt: "2026-10-23T00:00:00Z", identityKind: "live_file" });
    return qqData;
  });
  const baseUrl = `http://localhost/api/visualizations/phenotype/export?family=qq&format=json&scope=displayed_subset&release=release&trait=test&ancestry=${longAncestry}`;

  const expectedSnapshot = buildResultSnapshot({
    dataset: { datasetId: LOCAL_DATASET.id, releaseId: "release", releaseKind: "live_fingerprint" },
    query: { family: "qq", trait: "test", ancestry: longAncestry, effectKind: "additive" },
    transformVersions: { qq: qqData.algorithmVersion },
    payload: qqData,
  }).snapshotId;

  // Live QqWorkspace renders without a page-time snapshotId, so an omitted snapshot param
  // must succeed while still embedding provenance snapshotId & source receipts.
  const withoutSnapshot = await GET(new NextRequest(baseUrl));
  expect(withoutSnapshot.status).toBe(200);
  const withoutBody = await withoutSnapshot.json();
  expect(withoutBody.metadata.visualization.provenance.snapshotId).toBe(expectedSnapshot);

  // Supplying a stale snapshot still fails cleanly with 409 snapshot_mismatch.
  const wrongSnapshot = await GET(new NextRequest(`${baseUrl}&snapshot=snapshot-v1-stale`));
  expect(wrongSnapshot.status).toBe(409);
  expect(await wrongSnapshot.json()).toMatchObject({ code: "snapshot_mismatch" });

  const ok = await GET(new NextRequest(`${baseUrl}&snapshot=${expectedSnapshot}`));
  expect(ok.status).toBe(200);
  expect(ok.headers.get("Content-Disposition")).toMatch(/filename="test-b{80}-qq-displayed-subset\.json"/);
  const body = await ok.json();
  expect(body.metadata.visualization.provenance.snapshotId).toBe(expectedSnapshot);
  expect(body.metadata.visualization.provenance.sources).toEqual([
    expect.objectContaining({ sourceId: "local:series.gz", contentDigest: "abc" }),
  ]);
});

it("exports beta, se, maf, rsids, nearest_genes, and pval_at_floor for local Manhattan displayed_subset without dead association_id", async () => {
  const manhattan = {
    ...manhattanFixtureSource({
      chromosomes: [{ name: "6", length: 170_805_979 }],
      peaks: [
        {
          chrom: "6",
          pos: 135418916,
          ref: "A",
          alt: "G",
          variantId: "6:135418916:A:G",
          pval: 0,
          q: 323,
          beta: 0.18,
          se: 0.0072,
          af: 0.26,
          maf: 0.26,
          rsids: ["rs7776054"],
          geneName: "HBS1L",
          nearestGenes: ["HBS1L", "MYB"],
          consequence: "intergenic_variant",
          isPeak: true,
          significantInPeak: 75,
        },
      ],
      densityBins: [],
    }),
    releaseId: "release",
    trait: "test",
    ancestry: "cohort",
  };
  const filteredSource = {
    manhattan,
    filter: {
      frequencyBasis: "source_af" as const,
      preset: "all:all" as const,
      variantClass: "all" as const,
      consequenceCategory: "all" as const,
      consequenceAvailable: true,
      afBand: { id: "all" as const, min: null, max: null, includeMax: true },
      nullAfPolicy: "included" as const,
      counts: {
        sourceVariants: 1, eligibleVariants: 1, excludedVariants: 0, eligibleDistinctLoci: 1,
        snvVariants: 1, indelVariants: 0, otherVariants: 0, sourceNullAfVariants: 0, eligibleNullAfVariants: 0,
      },
    },
    algorithmVersion: "source-af-presets-v1",
  };
  mocks.source.mockResolvedValue(filteredSource);
  const snapshotId = filteredResultSnapshot(LOCAL_DATASET, filteredSource).snapshotId;
  const response = await GET(new NextRequest(`${url}&snapshot=${snapshotId}`));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.rows).toHaveLength(1);
  expect(body.rows[0]).toMatchObject({
    variant_id: "6:135418916:A:G",
    pval: 0,
    neg_log10_p: 323,
    pval_at_floor: true,
    beta: 0.18,
    se: 0.0072,
    af: 0.26,
    maf: 0.26,
    rsids: "rs7776054",
    gene_name: "HBS1L",
    nearest_genes: "HBS1L;MYB",
    consequence: "intergenic_variant",
    is_peak: true,
    num_significant_in_peak: 75,
  });
  expect(body.rows[0]).not.toHaveProperty("association_id");
});
