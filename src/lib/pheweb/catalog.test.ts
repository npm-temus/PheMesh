import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCatalog } from "./catalog";
import { isNoValidRelease } from "./paths";

const PINS = [Symbol.for("pheweb.data-paths.v2"), Symbol.for("pheweb.catalog.v4")];
const directories: string[] = [];
const originalDir = process.env.PHEWEB_DATA_DIR;

function clearPins() {
  for (const key of PINS) Reflect.deleteProperty(globalThis, key);
}

function makeTree(files: {
  phenoList: unknown;
  phenotypes: unknown;
  topHits: unknown;
}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pheweb-catalog-unit-"));
  directories.push(root);
  const generated = path.join(root, "release");
  fs.mkdirSync(generated, { recursive: true });
  fs.writeFileSync(path.join(root, "pheno-list.json"), JSON.stringify(files.phenoList));
  fs.writeFileSync(path.join(generated, "phenotypes.json"), JSON.stringify(files.phenotypes));
  fs.writeFileSync(path.join(generated, "top_hits.json"), JSON.stringify(files.topHits));
  fs.writeFileSync(path.join(generated, "matrix.tsv.gz"), "");
  fs.writeFileSync(path.join(generated, "matrix.tsv.gz.tbi"), "");
  clearPins();
  process.env.PHEWEB_DATA_DIR = root;
  return root;
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  clearPins();
  if (originalDir === undefined) delete process.env.PHEWEB_DATA_DIR;
  else process.env.PHEWEB_DATA_DIR = originalDir;
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("catalog locus validation and frequency error wrapping", () => {
  it("normalizes chr-prefixed chromosomes and rejects out-of-range p-values or pos < 1 in locusFrom", () => {
    makeTree({
      phenoList: [
        { phenocode: "t1", phenostring: "Trait 1", ancestry: "Cohort" },
        { phenocode: "t2", phenostring: "Trait 2", ancestry: "Cohort" },
      ],
      phenotypes: [
        { phenocode: "t1", ancestry: "Cohort", chrom: "chrM", pos: 100, ref: "a", alt: "g", pval: 1e-8 },
        { phenocode: "t2", ancestry: "Cohort", chrom: "1", pos: 100, ref: "A", alt: "G", pval: -1 },
      ],
      topHits: [
        { phenocode: "t1", chrom: "chr1", pos: 200, ref: "c", alt: "t", pval: 1e-10, af: 0.2 },
        { phenocode: "t1", chrom: "1", pos: 201, ref: "A", alt: "G", pval: -0.5, af: 0.2 },
        { phenocode: "t1", chrom: "1", pos: 202, ref: "A", alt: "G", pval: 1.2, af: 0.2 },
        { phenocode: "t1", chrom: "1", pos: 0, ref: "A", alt: "G", pval: 1e-9, af: 0.2 },
      ],
    });
    const catalog = getCatalog();
    expect(catalog.byPhenocode.get("t1")?.best).toMatchObject({
      variantId: "MT:100:A:G",
      chrom: "MT",
      ref: "A",
      alt: "G",
      pval: 1e-8,
    });
    expect(catalog.byPhenocode.get("t2")?.best).toBeNull();
    expect(catalog.topHits).toHaveLength(1);
    expect(catalog.topHits[0]).toMatchObject({
      variantId: "1:200:C:T",
      chrom: "1",
      ref: "C",
      alt: "T",
      pval: 1e-10,
    });
  });

  it("wraps invalid top_hits.json AF values into NoValidReleaseError instead of crashing with raw InvalidSourceFrequency", () => {
    makeTree({
      phenoList: [{ phenocode: "t1", phenostring: "Trait 1", ancestry: "Cohort" }],
      phenotypes: [{ phenocode: "t1", ancestry: "Cohort", chrom: "1", pos: 100, ref: "A", alt: "G", pval: 1e-8 }],
      topHits: [{ phenocode: "t1", chrom: "1", pos: 100, ref: "A", alt: "G", pval: 1e-8, af: 1.5 }],
    });
    let caught: unknown;
    try {
      getCatalog();
    } catch (error) {
      caught = error;
    }
    expect(isNoValidRelease(caught)).toBe(true);
    expect(String(caught)).toMatch(/top_hits\.json contains an invalid frequency/);
  });
});
