import { describe, expect, it } from "vitest";
import { candidateLociSnapshot } from "./loci-snapshot";
import { locus } from "./test-fixtures";
import { recordSourceReceipt, withProvenanceCapture } from "@/lib/pheweb/provenance";

const input = {
  dataset: { datasetId: "study", releaseId: "live-study", releaseKind: "live_fingerprint" as const },
  genomeBuild: "GRCh38" as const, trait: "height", group: { id: "group-a", pooled: false, sourceCode: "a.combined" },
  loci: [locus({ id: "1:100:A:G", p: 1e-8, beta: 0.1 })], total: 118, cap: 200, scope: "source_rows" as const,
};
describe("candidate-locus result identity", () => {
  it("covers its own list, effects, cap, count and group interpretation independently of a plot", () => {
    const baseline = candidateLociSnapshot(input).snapshotId;
    expect(candidateLociSnapshot({ ...input }).snapshotId).toBe(baseline);
    for (const changed of [
      { ...input, loci: [locus({ id: "1:100:A:G", p: 1e-8, beta: -0.3 })] },
      { ...input, loci: [] },
      { ...input, cap: 100 },
      { ...input, total: 119 },
      { ...input, group: { ...input.group, pooled: true } },
    ]) expect(candidateLociSnapshot(changed).snapshotId).not.toBe(baseline);
  });
  it("attaches source receipts without making retrieval times part of scientific identity", async () => {
    const snapshot = async (retrievedAt: string) => (await withProvenanceCapture(async () => {
      recordSourceReceipt({ sourceId: "public:reported-peaks", contentDigest: "a".repeat(64), retrievedAt, identityKind: "content" });
      return candidateLociSnapshot(input);
    })).value;
    const first = await snapshot("2026-10-23T00:00:00.000Z");
    const second = await snapshot("2026-10-23T01:00:00.000Z");
    expect(first.sources[0].sourceId).toBe("public:reported-peaks");
    expect(first.snapshotId).toBe(second.snapshotId);
  });
});
