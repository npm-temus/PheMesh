import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  file: "",
  header: "",
  lines: [] as string[],
}));

vi.mock("@gmod/tabix", () => ({
  TabixIndexedFile: class {
    async getHeader() {
      return fixture.header;
    }
    async getSkippedLines() {
      return [];
    }
    async getLines(_chrom: string, _start: number, _end: number, callback: (line: string) => void) {
      for (const line of fixture.lines) callback(line);
    }
    clearChunkCache() {}
  },
}));

vi.mock("./paths", () => ({
  getPhewebPaths: () => ({ matrix: fixture.file, matrixIndex: `${fixture.file}.tbi` }),
  assertSeriesReadable: () => ({ data: fixture.file, index: `${fixture.file}.tbi` }),
}));

vi.mock("./catalog", () => ({
  phenocodeFor: () => "trait",
}));

vi.mock("./provenance", () => ({
  recordLocalFileReceipt: () => {},
}));

import {
  InvalidSourceNumber,
  matrixVariantSuggestions,
  seriesRegion,
  seriesVariant,
  variantPhewas,
} from "./tabix";

beforeEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.tabix"));
  fixture.file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pheweb-tabix-unit-")), "data.gz");
  fs.writeFileSync(fixture.file, "data");
  fs.writeFileSync(`${fixture.file}.tbi`, "index");
  fixture.header = "";
  fixture.lines = [];
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.tabix"));
  fs.rmSync(path.dirname(fixture.file), { recursive: true, force: true });
});

describe("tabix row normalization and error typing", () => {
  it("normalizes lowercase alleles, skips pos < 1 or empty alleles, and accepts N/A/null sample counts", async () => {
    fixture.header = "#chrom\tpos\tref\talt\tpval\tnum_samples\tn_samples\n";
    fixture.lines = [
      "1\t0\tA\tG\t0.1\t100\t100",
      "1\t-5\tA\tG\t0.1\t100\t100",
      "1\t100\t\tG\t0.1\t100\t100",
      "1\t101\tA\t   \t0.1\t100\t100",
      "chr1\t102\ta\tg\t1e-8\tN/A\tnull",
      "1\t103\tc\tt\t1e-6\tn/a\tNULL",
    ];
    const rows = await seriesRegion("trait", "all-mega", "1", 1, 200);
    expect(rows).toHaveLength(2);
    expect(rows?.[0]).toMatchObject({
      variantId: "1:102:A:G",
      chrom: "1",
      pos: 102,
      ref: "A",
      alt: "G",
      numSamples: null,
      nSamples: null,
    });
    expect(rows?.[1]).toMatchObject({
      variantId: "1:103:C:T",
      ref: "C",
      alt: "T",
      numSamples: null,
      nSamples: null,
    });
    expect(await seriesVariant("trait", "all-mega", { chrom: "1", pos: 102, ref: "A", alt: "G" }))
      .toMatchObject({ variantId: "1:102:A:G", ref: "A", alt: "G" });
  });

  it("uppercases lowercase alleles in matrix lookups and suggestions and throws InvalidSourceNumber on bad width", async () => {
    fixture.header = "#chrom\tpos\tref\talt\trsids\tnearest_genes\tpval@trait\n";
    fixture.lines = [
      "chr1\t0\ta\tg\trs0\tG0\t0.1",
      "chr1\t100\t\tg\trs1\tG1\t0.1",
      "chr1\t100\ta\tg\trs2\tG2\t1e-9",
    ];
    const hit = await variantPhewas({ chrom: "1", pos: 100, ref: "A", alt: "G" });
    expect(hit).toMatchObject({
      variantId: "1:100:A:G",
      chrom: "1",
      pos: 100,
      ref: "A",
      alt: "G",
      rsids: ["rs2"],
    });
    const suggestions = await matrixVariantSuggestions("1", 100, "1-100-A");
    expect(suggestions).toEqual([
      { variant: { chrom: "1", pos: 100, ref: "A", alt: "G" }, rsids: ["rs2"] },
    ]);

    fixture.lines = ["1\t100\tA\tG\trs2"];
    await expect(variantPhewas({ chrom: "1", pos: 100, ref: "A", alt: "G" }))
      .rejects.toBeInstanceOf(InvalidSourceNumber);
    await expect(matrixVariantSuggestions("1", 100, "1-100"))
      .rejects.toBeInstanceOf(InvalidSourceNumber);
  });

  it("rejects out-of-range pval (< 0 or > 1) and negative standard errors with InvalidSourceNumber", async () => {
    fixture.header = "#chrom\tpos\tref\talt\tpval\tbeta\tsebeta\n";
    for (const badLine of [
      "1\t100\tA\tG\t-0.01\t0.1\t0.02",
      "1\t100\tA\tG\t1.05\t0.1\t0.02",
      "1\t100\tA\tG\t0.05\t0.1\t-0.02",
    ]) {
      fixture.lines = [badLine];
      await expect(seriesRegion("trait", "ancestry", "1", 1, 200)).rejects.toBeInstanceOf(InvalidSourceNumber);
    }

    // Boundary values pval = 0 and pval = 1 remain valid; sebeta = 0 normalizes to null while positive SE is preserved.
    fixture.lines = [
      "1\t100\tA\tG\t0\t0.5\t0",
      "1\t101\tA\tG\t1\t0\t0.05",
    ];
    const rows = await seriesRegion("trait", "ancestry", "1", 1, 200);
    expect(rows?.map((r) => [r.pval, r.se])).toEqual([[0, null], [1, 0.05]]);
  });
});
