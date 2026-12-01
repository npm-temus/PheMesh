import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAncestryLookup } from "@/lib/ancestry";
import { getDataset } from "@/lib/datasets";
import { NoValidReleaseError } from "@/lib/pheweb/paths";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { InvalidPublicData } from "@/lib/pheweb/public-model";
import { buildResultSnapshot, captureProvenance, recordSourceReceipt } from "@/lib/pheweb/provenance";
import type { SeriesRow } from "@/lib/pheweb/tabix";
import { toRow } from "@/features/regional-page/server";
import { COMPARISON_WINDOW, sourceFixture } from "./test-fixtures";
vi.mock("@/lib/pheweb/dataset-context", () => ({ withDatasetData: async (_dataset: unknown, _view: unknown, run: () => Promise<unknown>) => captureProvenance(run), publicDatasetContext: () => ({ stratifications: new Map([["group-a", "all.combined"], ["group-b", "european.female"]]), catalog: { ancestries: [] } }) }));
vi.mock("@/lib/pheweb/queries", () => ({ getReleaseId: () => "release-test", getAncestries: () => createAncestryLookup([{ id: "group-a", label: "Group A", color: "#584199", pooled: false }, { id: "group-b", label: "Group B", color: "#234f86", pooled: false }]), getTraitSeries: () => [{ ancestry: "group-a", traitLabel: "Trait" }, { ancestry: "group-b", traitLabel: "Trait" }] }));
import { loadComparison, type ComparisonDependencies } from "./server";
const dataset = getDataset("clsa")!;
const query = { mode: "region" as const, trait: "t", groups: ["group-a", "group-b"] as const, window: COMPARISON_WINDOW };
const row: SeriesRow = { variantId: "1:1100:A:G", chrom: "1", pos: 1100, ref: "A", alt: "G", rsids: [], nearestGenes: ["GENE"], consequence: null, pval: 1e-9, beta: .2, se: null, af: null, maf: null, numSamples: 100, sourceTest: "ADD" };
let sourceRows: readonly SeriesRow[];
const regionSnapshot = { datasetId: "clsa", releaseId: "release-test", releaseKind: "live_fingerprint" as const, snapshotId: "snapshot-v1-region", sources: [] };
const deps: ComparisonDependencies = { region: vi.fn(async (trait, ancestry, window) => ({ status: "ready" as const, response: { status: "ready" as const, trait, ancestry, window, count: sourceRows.length, rows: sourceRows.map(toRow), releaseId: "release-test" }, seriesRows: sourceRows, snapshot: regionSnapshot })), manhattan: vi.fn(async (_trait, group) => sourceFixture(group)) };
beforeEach(() => { sourceRows = [row]; vi.mocked(deps.region).mockClear(); vi.mocked(deps.manhattan).mockClear(); });
describe("paired source loading", () => {
  it("loads two independent declared groups and preserves full-field identity and N", async () => {
    const result = await loadComparison(dataset, query, deps);
    expect(vi.mocked(deps.region).mock.calls.map((call) => call[1])).toEqual(query.groups);
    expect(result.rows[0].stats[0]).toMatchObject({ n: 100, se: null, af: null, test: "ADD" });
    expect(result.panels[0].identity).toMatchObject({ sourceGroup: "all.combined", effectKind: "additive", sourceTests: ["ADD"] });
    const changed = await loadComparison(dataset, query, { ...deps, region: async (...args) => { sourceRows = [{ ...row, numSamples: 101 }]; return deps.region(...args); } });
    expect(changed.snapshot.snapshotId).not.toBe(result.snapshot.snapshotId);
    const reversed = await loadComparison(dataset, { ...query, groups: ["group-b", "group-a"] }, deps);
    expect(reversed.snapshot.snapshotId).not.toBe(changed.snapshot.snapshotId);
  });
  it("falls back to nSamples when numSamples is absent", async () => {
    sourceRows = [{ ...row, numSamples: undefined, nSamples: 250 }];
    const result = await loadComparison(dataset, query, deps);
    expect(result.rows[0].stats[0]?.n).toBe(250);
  });
  it("isolates per-panel provenance receipts across concurrent loaders while aggregating on the pair snapshot", async () => {
    const receipt = (group: string) => ({
      sourceId: `clsa:pheweb2:source/${group}`,
      contentDigest: `digest-${group}`,
      retrievedAt: "2026-11-25T00:00:00.000Z",
      identityKind: "content" as const,
    });
    const concurrentDeps: ComparisonDependencies = {
      region: async (trait, ancestry, window) => {
        // Interleave async turns so both loaders overlap while recording receipts.
        await Promise.resolve();
        recordSourceReceipt(receipt(ancestry));
        await Promise.resolve();
        const snapshot = buildResultSnapshot({ dataset, query: { trait, ancestry, window }, payload: sourceRows });
        return {
          status: "ready" as const,
          response: { status: "ready" as const, trait, ancestry, window, count: sourceRows.length, rows: sourceRows.map(toRow), releaseId: "release-test" },
          seriesRows: sourceRows,
          snapshot,
        };
      },
      manhattan: async (_trait, group) => {
        await Promise.resolve();
        recordSourceReceipt(receipt(group));
        await Promise.resolve();
        return sourceFixture(group);
      },
    };
    for (const mode of ["region", "miami"] as const) {
      const result = await loadComparison(dataset, { ...query, mode, window: mode === "region" ? COMPARISON_WINDOW : null }, concurrentDeps);
      expect(result.panels[0].status).toBe("ready");
      expect(result.panels[1].status).toBe("ready");
      if (result.panels[0].status !== "unavailable" && result.panels[1].status !== "unavailable") {
        expect(result.panels[0].snapshot.sources.map((entry) => entry.sourceId)).toEqual(["clsa:pheweb2:source/group-a"]);
        expect(result.panels[1].snapshot.sources.map((entry) => entry.sourceId)).toEqual(["clsa:pheweb2:source/group-b"]);
      }
      expect(result.snapshot.sources.map((entry) => entry.sourceId)).toEqual([
        "clsa:pheweb2:source/group-a",
        "clsa:pheweb2:source/group-b",
      ]);
    }
  });
  it("keeps missing requested groups and source outages unavailable without substituting another group", async () => {
    const missing = await loadComparison(dataset, { ...query, groups: ["group-a", "missing-group"] }, deps);
    expect(missing.panels[1]).toMatchObject({ group: "missing-group", declared: false, status: "unavailable", code: "series_missing" });
    expect(vi.mocked(deps.region).mock.calls.map((call) => call[1])).toEqual(["group-a"]);
    const outage = await loadComparison(dataset, query, { ...deps, region: async (...args) => { if (args[1] === "group-b") throw new Error("offline"); return deps.region(...args); } });
    expect(outage.panels[0].status).toBe("ready");
    expect(outage.panels[1]).toMatchObject({ status: "unavailable", code: "source_unavailable" });
    expect(outage.rows[0].stats[1]).toBeNull();
  });
  it("rejects conflicting duplicate model rows rather than choosing one estimate", async () => {
    sourceRows = [row, { ...row, sourceTest: "ADD-CONDTL", beta: -.4 }];
    const result = await loadComparison(dataset, query, deps);
    expect(result.panels.every((panel) => panel.status === "unavailable" && panel.code === "source_invalid")).toBe(true);
    expect(result.rows).toEqual([]);
  });
  it("loads both complete Manhattan DTOs without calling a regional source", async () => {
    const result = await loadComparison(dataset, { ...query, mode: "miami", window: null }, deps);
    expect(deps.region).not.toHaveBeenCalled();
    expect(vi.mocked(deps.manhattan).mock.calls.map((call) => call[1])).toEqual(query.groups);
    expect(result.coverage).toBe("retained_manhattan_points");
    expect(result.panels[0].status !== "unavailable" && result.panels[0].miami?.tested).toBeNull();
    expect(result.rows[0].stats[1]?.test).toBe("ADD-CONDTL");
  });
  it("classifies NoValidReleaseError, PublicSourceError, InvalidPublicData, and SOURCE_INVALID cleanly", async () => {
    await expect(
      loadComparison(dataset, query, {
        ...deps,
        region: async (...args) => {
          if (args[1] === "group-b") throw new NoValidReleaseError("no release");
          return deps.region(...args);
        },
      }),
    ).rejects.toThrow(NoValidReleaseError);

    const notFound = await loadComparison(dataset, query, {
      ...deps,
      region: async (...args) => {
        if (args[1] === "group-b") throw new PublicSourceError("not_found", "404");
        return deps.region(...args);
      },
    });
    expect(notFound.panels[1]).toMatchObject({ status: "unavailable", code: "series_missing" });

    const upstreamDown = await loadComparison(dataset, query, {
      ...deps,
      region: async (...args) => {
        if (args[1] === "group-b") throw new PublicSourceError("unavailable", "503");
        return deps.region(...args);
      },
    });
    expect(upstreamDown.panels[1]).toMatchObject({ status: "unavailable", code: "source_unavailable" });

    const invalidPublic = await loadComparison(dataset, query, {
      ...deps,
      region: async (...args) => {
        if (args[1] === "group-b") throw new InvalidPublicData();
        return deps.region(...args);
      },
    });
    expect(invalidPublic.panels[1]).toMatchObject({ status: "unavailable", code: "source_invalid" });

    const invalidCode = await loadComparison(dataset, query, {
      ...deps,
      region: async (...args) => {
        if (args[1] === "group-b") throw Object.assign(new Error("bad row"), { code: "SOURCE_INVALID" });
        return deps.region(...args);
      },
    });
    expect(invalidCode.panels[1]).toMatchObject({ status: "unavailable", code: "source_invalid" });
  });
});
