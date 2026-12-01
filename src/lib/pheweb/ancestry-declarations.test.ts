import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseAncestryDeclarations, readAncestryDeclarations } from "./ancestry-declarations";

const directories: string[] = [];

function fileWith(text: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ancestries-"));
  directories.push(directory);
  const file = path.join(directory, "ancestries.json");
  fs.writeFileSync(file, text);
  return file;
}

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("parseAncestryDeclarations", () => {
  it("reads id, label, color and pooled, in file order", () => {
    expect(parseAncestryDeclarations({
      ancestries: [
        { id: "Trans", label: " Trans-ethnic ", pooled: true, color: "#9467bd" },
        { id: " Chinese " },
      ],
    })).toEqual([
      { id: "Trans", label: "Trans-ethnic", color: "#9467bd", pooled: true },
      { id: "Chinese" },
    ]);
  });

  it("accepts an empty list: every stratum then keeps its defaults", () => {
    expect(parseAncestryDeclarations({ ancestries: [] })).toEqual([]);
  });

  it.each([
    ["a bare array", []],
    ["null", null],
    ["no ancestries key", {}],
    ["ancestries that is not a list", { ancestries: {} }],
    ["an unknown top-level key", { ancestries: [], note: "x" }],
    ["an entry that is not an object", { ancestries: ["Chinese"] }],
    ["an entry with no id", { ancestries: [{ label: "x" }] }],
    ["a blank id", { ancestries: [{ id: "  " }] }],
    ["a typo for pooled", { ancestries: [{ id: "A", pool: true }] }],
    ["an empty label", { ancestries: [{ id: "A", label: " " }] }],
    ["a label past 40 characters", { ancestries: [{ id: "A", label: "x".repeat(41) }] }],
    ["a non-string label", { ancestries: [{ id: "A", label: 3 }] }],
    ["a short hex colour", { ancestries: [{ id: "A", color: "#fff" }] }],
    ["a named colour", { ancestries: [{ id: "A", color: "red" }] }],
    ["a pooled flag that is a string", { ancestries: [{ id: "A", pooled: "true" }] }],
  ])("refuses %s, as a release that cannot be read", (_name, value) => {
    expect(() => parseAncestryDeclarations(value)).toThrow(/ancestries\.json/);
    try {
      parseAncestryDeclarations(value);
    } catch (error) {
      expect((error as { code?: string }).code).toBe("NO_VALID_RELEASE");
    }
  });

  it("names the entry and the problem, because the file is hand-edited", () => {
    expect(() => parseAncestryDeclarations({ ancestries: [{ id: "A" }, { id: "B", pool: true }] }))
      .toThrow('entry 2 has an unknown key "pool"');
    expect(() => parseAncestryDeclarations({ ancestries: [{ id: "Bangladesh", color: "blue" }] }))
      .toThrow('entry 1 ("Bangladesh") has a "color" that is not #rrggbb');
  });
});

describe("readAncestryDeclarations", () => {
  it("is null when there is no file: the file is optional", () => {
    expect(readAncestryDeclarations(path.join(os.tmpdir(), "no-such-dir-for-ancestries", "ancestries.json"))).toBeNull();
  });

  it("reads and validates a file", () => {
    expect(readAncestryDeclarations(fileWith('{"ancestries":[{"id":"Malay","color":"#8c564b"}]}')))
      .toEqual([{ id: "Malay", color: "#8c564b" }]);
  });

  it("refuses a file that is not JSON", () => {
    expect(() => readAncestryDeclarations(fileWith("{ancestries: ["))).toThrow("ancestries.json is not valid JSON");
  });

  it("refuses a file that is JSON but not the right shape", () => {
    expect(() => readAncestryDeclarations(fileWith("[]"))).toThrow(/must be an object/);
  });
});
