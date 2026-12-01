import { describe, expect, it } from "vitest";
import { sharedVariant } from "@/features/sharing/view-state";

describe("sharedVariant", () => {
  it("accepts a real 870 bp / 884-char release indel", () => {
    const indel = `1:123456789:${"A".repeat(870)}:G`;
    expect(indel.length).toBe(884);
    expect(sharedVariant(indel)).toBe(indel);
    expect(sharedVariant(indel, "1")).toBe(indel);
    expect(sharedVariant(indel, "2")).toBeNull();
  });

  it("allows variants up to 2048 chars and rejects longer values", () => {
    const prefix = "1:100:";
    const suffix = ":G";
    const atLimit = `${prefix}${"A".repeat(2048 - prefix.length - suffix.length)}${suffix}`;
    expect(atLimit.length).toBe(2048);
    expect(sharedVariant(atLimit)).toBe(atLimit);

    const overLimit = `${prefix}${"A".repeat(2049 - prefix.length - suffix.length)}${suffix}`;
    expect(overLimit.length).toBe(2049);
    expect(sharedVariant(overLimit)).toBeNull();
  });
});
