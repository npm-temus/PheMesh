import { describe, expect, it } from "vitest";
import { parseGeneLocusState } from "@/features/visualizations-next/gene-locus/state";

describe("parseGeneLocusState", () => {
  it("accepts long indel focus variants over 512 characters up to 2048 characters", () => {
    const longRef = "A".repeat(870);
    const id = `1:123456:${longRef}:C`;
    expect(id.length).toBeGreaterThan(512);
    expect(id.length).toBeLessThanOrEqual(2048);
    expect(parseGeneLocusState({ focus: id }).focus).toBe(id);

    const maxRef = "T".repeat(2035);
    const atCap = `1:123456:${maxRef}:G`;
    expect(atCap.length).toBeLessThanOrEqual(2048);
    expect(parseGeneLocusState({ focus: atCap }).focus).toBe(atCap);
  });

  it("drops focus values exceeding 2048 characters", () => {
    const tooLong = `1:123456:${"A".repeat(2040)}:C`;
    expect(tooLong.length).toBeGreaterThan(2048);
    expect(parseGeneLocusState({ focus: tooLong }).focus).toBeNull();
  });
});
