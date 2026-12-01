import { describe, expect, it } from "vitest";
import { createExportMetadata } from "./export-metadata";
import { regionalVisualization } from "@/features/regional-page/export-metadata";
import { LOCAL_DATASET } from "@/lib/datasets";

const visualization = regionalVisualization({ dataset: LOCAL_DATASET, releaseId: "r1", ancestry: "group-a", count: 1, pFloorActive: false, view: "rows" });
const input = { format: "json" as const, releaseId: "r1", normalizedState: {}, content: { scope: "source_rows" as const, rowCount: 1, truncated: false } };
describe("export evidence schema version", () => {
  it("uses v2 when an expected-result snapshot is attached", () => {
    const metadata = createExportMetadata({ ...input, visualization: { ...visualization, provenance: { ...visualization.provenance, snapshotId: "snapshot-v1-test" } } });
    expect(metadata.schemaVersion).toBe("visualization-export-v2");
    expect(metadata.visualization.provenance.snapshotId).toBe("snapshot-v1-test");
  });
  it("keeps the existing v1 contract for metadata without snapshots, including QQ", () => {
    expect(createExportMetadata({ ...input, visualization }).schemaVersion).toBe("visualization-export-v1");
    expect(createExportMetadata({ ...input, visualization: { ...visualization, family: "qq" } }).schemaVersion).toBe("visualization-export-v1");
  });
});
