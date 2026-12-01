import { describe, expect, it } from "vitest";
import { validateTestInventory } from "../scripts/verify-test-discovery.mjs";

describe("automatic test discovery inventory", () => {
  it("requires a newly added hermetic suite without adding it to a file list", () => {
    const files = ["src/components/new.test.tsx", "test/new-behavior.test.ts", "test/real-data/release.test.ts"];
    const discovered = [
      { file: files[0], project: "ui" },
      { file: files[1], project: "node" },
      { file: files[2], project: "data" },
    ];
    expect(() => validateTestInventory(files, discovered)).not.toThrow();
    expect(() => validateTestInventory(files, discovered.filter(({ project }) => project !== "node")))
      .toThrow(/new-behavior.test.ts: expected only node, discovered nothing/);
  });

  it("rejects duplicate discovery and a real-data suite included in the default Node project", () => {
    const file = "test/real-data/release.test.ts";
    expect(() => validateTestInventory([file], [{ file, project: "data" }, { file, project: "node" }]))
      .toThrow(/expected only data, discovered data, node/);
    expect(() => validateTestInventory([file], [{ file, project: "node" }]))
      .toThrow(/expected only data, discovered node/);
  });

  it("rejects discovered files missing from the source inventory", () => {
    expect(() => validateTestInventory([], [{ file: "test/removed.test.ts", project: "node" }]))
      .toThrow(/Unexpected discovered test/);
  });
});
