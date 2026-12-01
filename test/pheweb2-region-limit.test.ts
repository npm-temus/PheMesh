import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const fixture = vi.hoisted(() => ({ file: "", rows: 0, visited: 0 }));
vi.mock("@gmod/tabix", () => ({
  TabixIndexedFile: class {
    async getHeader() { return "#chrom\tpos\tref\talt\tpval\n"; }
    async getSkippedLines() { return []; }
    async getLines(_chrom: string, _start: number, _end: number, callback: (line: string) => void) {
      for (let i = 0; i < fixture.rows; i += 1) {
        fixture.visited += 1;
        callback("1\t100\tA\tG\t0.1");
      }
    }
    clearChunkCache() {}
  },
}));
vi.mock("@/lib/pheweb/paths", () => ({ assertSeriesReadable: () => ({ data: fixture.file, index: `${fixture.file}.tbi` }) }));
vi.mock("@/lib/pheweb/provenance", async (orig) => ({
  ...(await orig<typeof import("@/lib/pheweb/provenance")>()),
  recordLocalFileReceipt: () => {},
}));
vi.mock("@/lib/pheweb/catalog", () => {
  const series = { trait: "trait", phenocode: "trait", ancestry: "group" };
  return {
    phenocodeFor: () => "trait",
    getCatalog: () => ({
      releaseId: "region-limit-test",
      releaseKind: "live_fingerprint",
      ancestries: [{ id: "group", label: "Group", color: "#000000", pooled: false }],
      byTrait: new Map([["trait", [series]]]),
    }),
  };
});

import { seriesRegion, SeriesRowLimitError } from "@/lib/pheweb/tabix";
import { loadPheweb2ApiResource } from "@/lib/pheweb/pheweb2-api";
import { regionSource } from "@/lib/pheweb/region";

beforeEach(async () => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.tabix"));
  fixture.file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "pheweb2-region-limit-")), "series.gz");
  await fs.writeFile(fixture.file, "fixture source identity");
  await fs.writeFile(`${fixture.file}.tbi`, "fixture index identity");
  fixture.visited = 0;
});
afterEach(async () => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.tabix"));
  await fs.rm(path.dirname(fixture.file), { recursive: true, force: true });
});

describe("PheWeb2 regional row admission", () => {
  it("stops the reader at the first excess row and returns the density-limit response", async () => {
    fixture.rows = 250_000;
    await expect(loadPheweb2ApiResource(["phenotypes", "trait", "group", "region", "1:1-1000"], new URLSearchParams()))
      .rejects.toMatchObject({ status: 413, code: "region_too_dense" });
    expect(fixture.visited).toBe(200_001);
  });

  it("allows exactly the admitted rows and leaves existing uncapped callers unchanged", async () => {
    fixture.rows = 3;
    expect(await seriesRegion("trait", "group", "1", 1, 1000, { maxRows: 3 })).toHaveLength(3);
    fixture.visited = 0;
    await expect(seriesRegion("trait", "group", "1", 1, 1000, { maxRows: 2 })).rejects.toBeInstanceOf(SeriesRowLimitError);
    expect(fixture.visited).toBe(3);
    expect(await seriesRegion("trait", "group", "1", 1, 1000)).toHaveLength(3);
  });

  it("preserves the regional page limit outcome while stopping collection early", async () => {
    fixture.rows = 250_000;
    expect(await regionSource("trait", "group", { chrom: "1", start: 1, end: 1000 }))
      .toEqual({ status: "density_limit_exceeded", limit: 200_000 });
    expect(fixture.visited).toBe(200_001);
  });

  it("uses inclusive spanOf(window) bounds in regionSource", async () => {
    fixture.rows = 1;
    expect(await regionSource("trait", "group", { chrom: "1", start: 100, end: 100 }))
      .toMatchObject({ status: "ready", exactCount: 1 });
    expect(await regionSource("trait", "group", { chrom: "1", start: 1, end: 500_001 }))
      .toEqual({ status: "region_too_wide", maxSpan: 500_000, requestedSpan: 500_001 });
    expect(await regionSource("trait", "group", { chrom: "1", start: 100, end: 99 }))
      .toEqual({ status: "source_invalid" });
  });
});
