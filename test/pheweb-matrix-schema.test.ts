import { LOCAL_DATASET } from "@/lib/datasets";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fixture = vi.hoisted(() => ({
  file: "", header: "", skipped: [] as string[], lines: [] as string[],
  readers: 0, clear: vi.fn(),
  samples: {} as Record<string, number>,
}));
vi.mock("@gmod/tabix", () => ({
  TabixIndexedFile: class {
    header = fixture.header;
    skipped = [...fixture.skipped];
    lines = [...fixture.lines];
    constructor() { fixture.readers += 1; }
    async getHeader() { return this.header; }
    async getSkippedLines() { return this.skipped; }
    async getLines(_chrom: string, _start: number, _end: number, callback: (line: string) => void) {
      this.lines.forEach(callback);
    }
    clearChunkCache() { fixture.clear(); }
  },
}));
vi.mock("@/lib/pheweb/paths", () => ({
  getPhewebPaths: () => ({ matrix: fixture.file, matrixIndex: `${fixture.file}.tbi` }),
  assertSeriesReadable: () => ({ data: fixture.file, index: `${fixture.file}.tbi` }),
}));
vi.mock("@/lib/pheweb/catalog", async () => {
  const { SECOND_RELEASE_ANCESTRIES } = await import("@/lib/ancestry-fixtures");
  return {
    phenocodeFor: () => "I_C8_bmi",
    getCatalog: () => ({
      releaseId: "matrix-schema-test", releaseKind: "live_fingerprint",
      ancestries: SECOND_RELEASE_ANCESTRIES,
      byPhenocode: new Map([
        ["C_C8_bmi", { trait: "C8_bmi", ancestry: "chinese", traitLabel: "BMI", category: "Anthropometry" }],
        ["I_C8_bmi", { trait: "C8_bmi", ancestry: "indian", traitLabel: "BMI", category: "Anthropometry", numSamples: fixture.samples.indian }],
        ["M_C8_bmi", { trait: "C8_bmi", ancestry: "malay", traitLabel: "BMI", category: "Anthropometry" }],
      ]),
    }),
  };
});
vi.mock("@/lib/pheweb/queries", () => ({ getReleaseId: () => "matrix-schema-test" }));

import { seriesVariant, variantPhewas } from "@/lib/pheweb/tabix";
import { regionSource } from "@/lib/pheweb/region";
import { variantPhewasSource } from "@/lib/pheweb/phewas";
import { loadVariantPage } from "@/features/variant-page/server";
import { decodeVariantPayload } from "@/features/variant-page/dataset";
import { buildPhewasExactFamily } from "@/features/visualizations-next/phewas/view-model";

const variant = { chrom: "16", pos: 56960332, ref: "T", alt: "TA" };
const shared = ["chrom", "pos", "ref", "alt", "rsids", "nearest_genes"];
const identity = { chrom: "16", pos: "56960332", ref: "T", alt: "TA", rsids: "rs1", nearest_genes: "FTO" };

function setRows(columns: string[], cells: Record<string, string>, commented = true) {
  const header = columns.join("\t");
  fixture.header = commented ? `##matrix\n#${header}\n` : "";
  fixture.skipped = commented ? [] : [header];
  fixture.lines = [columns.map((name) => ({ ...identity, ...cells } as Record<string, string>)[name] ?? "").join("\t")];
}

beforeEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.tabix"));
  fixture.file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pheweb-matrix-")), "matrix.tsv.gz");
  fs.writeFileSync(fixture.file, "matrix");
  fs.writeFileSync(`${fixture.file}.tbi`, "index");
  fixture.readers = 0;
  fixture.samples = {};
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.tabix"));
  fs.rmSync(path.dirname(fixture.file), { recursive: true, force: true });
});

describe("matrix column layouts through the variant page", () => {
  it("reads extra shared annotations and differently sized series without moving any statistics", async () => {
    setRows([
      ...shared, "consequence", "gene_name",
      "pval@C_C8_bmi", "beta@C_C8_bmi", "sebeta@C_C8_bmi", "or@C_C8_bmi", "af@C_C8_bmi",
      "pval@I_C8_bmi", "beta@I_C8_bmi", "sebeta@I_C8_bmi", "af@I_C8_bmi",
      "pval@M_C8_bmi", "af@M_C8_bmi",
    ], {
      consequence: "intron_variant", gene_name: "FTO",
      "pval@C_C8_bmi": "9.75e-253", "beta@C_C8_bmi": "2.5", "sebeta@C_C8_bmi": "0.04",
      "or@C_C8_bmi": "12", "af@C_C8_bmi": "0.8",
      "pval@I_C8_bmi": "0", "beta@I_C8_bmi": "-3", "sebeta@I_C8_bmi": "0.06", "af@I_C8_bmi": "0.2",
    });
    // The old base=6+i*4 parser reads the Chinese beta (2.5) as the Indian p-value.
    const result = await loadVariantPage(LOCAL_DATASET, variant);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    const { rows, ancestries } = decodeVariantPayload(result.data.payload);
    expect(rows[0].stats.chinese).toEqual({ pval: 9.75e-253, beta: 2.5, se: 0.04, af: 0.8, maf: null, num_samples: null });
    expect(rows[0].stats.indian).toEqual({ pval: 0, beta: -3, se: 0.06, af: 0.2, maf: null, num_samples: null });
    expect(rows[0].stats.malay.pval).toBeNull();
    expect(rows[0].num_ancestries_tested).toBe(2);
    expect((await variantPhewas(variant))?.untestedPhenocodes).toEqual(["M_C8_bmi"]);
    // The same source remains usable by the export's exact-family builder.
    const source = await variantPhewasSource(variant.chrom, variant.pos, variant.ref, variant.alt);
    if (source.status !== "ready") throw new Error("expected ready source");
    const expected = buildPhewasExactFamily(
      source.rows,
      source.ancestries.map((info) => info.id),
    );
    expect(rows[0]).toMatchObject({ gene_name: "FTO", consequence: "intron_variant" });
    expect(source.variant.consequence).toBe("intron_variant");
    expect(buildPhewasExactFamily(rows, ancestries.map((info) => info.id))).toEqual(expected);
  });

  it("uses named columns with reordered fields, an uncommented header and the se alias", async () => {
    setRows([
      "chrom", "pos", "alt", "ref", "genes", "af@I_C8_bmi", "beta@I_C8_bmi", "pval@I_C8_bmi", "se@I_C8_bmi", "maf@I_C8_bmi",
    ], { genes: "FTO", "af@I_C8_bmi": "0.4", "beta@I_C8_bmi": "-0.2", "pval@I_C8_bmi": "0.7", "se@I_C8_bmi": "0.01", "maf@I_C8_bmi": "0.3" }, false);
    expect(await variantPhewas(variant)).toMatchObject({
      variantId: "16:56960332:T:TA", rsids: [], nearestGenes: ["FTO"],
      cells: [{ phenocode: "I_C8_bmi", pval: 0.7, beta: -0.2, se: 0.01, af: 0.4, maf: 0.3 }],
    });
  });

  it("leaves absent optional statistics null and matches the full allele", async () => {
    setRows([...shared, "pval@I_C8_bmi"], { "pval@I_C8_bmi": "0.25" });
    expect(await variantPhewas({ ...variant, alt: "C" })).toBeNull();
    expect((await variantPhewas(variant))?.cells).toEqual([
      { phenocode: "I_C8_bmi", pval: 0.25, beta: null, se: null, af: null, maf: null, numSamples: null },
    ]);
  });

  it("preserves sample sizes by named series and uses source-reported phenotype counts only as a fallback", async () => {
    fixture.samples.indian = 9000;
    setRows([...shared, "pval@C_C8_bmi", "num_samples@C_C8_bmi", "pval@I_C8_bmi", "num_samples@I_C8_bmi"], {
      "pval@C_C8_bmi": "0.1", "num_samples@C_C8_bmi": "0", "pval@I_C8_bmi": "0.2", "num_samples@I_C8_bmi": "1234",
    });
    const result = await loadVariantPage(LOCAL_DATASET, variant);
    if (result.status !== "ready") throw new Error("Expected ready variant");
    const { rows } = decodeVariantPayload(result.data.payload);
    expect(rows[0].stats.chinese.num_samples).toBe(0);
    expect(rows[0].stats.indian.num_samples).toBe(1234);

    setRows([...shared, "pval@I_C8_bmi"], { "pval@I_C8_bmi": "0.2" });
    fs.writeFileSync(fixture.file, "matrix without association counts");
    const fallback = await loadVariantPage(LOCAL_DATASET, variant);
    if (fallback.status !== "ready") throw new Error("Expected ready fallback");
    expect(decodeVariantPayload(fallback.data.payload).rows[0].stats.indian.num_samples).toBe(9000);
  });

  it("preserves shared sample sizes and gene annotations when that is how the matrix supplies them", async () => {
    setRows(["chrom", "pos", "ref", "alt", "gene_name", "consequence", "num_samples", "pval@I_C8_bmi"], {
      gene_name: "FTO", consequence: "missense_variant", num_samples: "4321", "pval@I_C8_bmi": "0.2",
    });
    const result = await loadVariantPage(LOCAL_DATASET, variant);
    if (result.status !== "ready") throw new Error("Expected ready variant");
    expect(decodeVariantPayload(result.data.payload).rows[0]).toMatchObject({
      gene_name: "FTO", consequence: "missense_variant", stats: { indian: { num_samples: 4321 } },
    });
  });

  it.each(["-1", "1.5", "NaN", "9007199254740992"])("rejects an invalid association sample count (%s)", async (numSamples) => {
    setRows([...shared, "pval@I_C8_bmi", "num_samples@I_C8_bmi"], { "pval@I_C8_bmi": "0.2", "num_samples@I_C8_bmi": numSamples });
    expect(await variantPhewasSource(variant.chrom, variant.pos, variant.ref, variant.alt)).toEqual({ status: "source_invalid" });
  });

  it("refreshes both the header and the reader when the matrix or its index is replaced", async () => {
    setRows([...shared, "pval@I_C8_bmi"], { "pval@I_C8_bmi": "0.25" });
    expect((await variantPhewas(variant))?.cells[0].pval).toBe(0.25);
    await variantPhewas(variant);
    expect(fixture.readers).toBe(1);
    setRows([...shared, "beta@I_C8_bmi", "pval@I_C8_bmi"], { "beta@I_C8_bmi": "-2", "pval@I_C8_bmi": "1e-9" });
    fs.writeFileSync(fixture.file, "replacement matrix");
    expect((await variantPhewas(variant))?.cells[0]).toMatchObject({ pval: 1e-9, beta: -2 });
    fs.writeFileSync(`${fixture.file}.tbi`, "replacement index");
    await variantPhewas(variant);
    expect(fixture.readers).toBe(3);
    expect(fixture.clear).toHaveBeenCalledTimes(2);
  });

  it.each([-0.1, 1.5])("still rejects a real out-of-range p-value (%s)", async (pval) => {
    setRows([...shared, "pval@I_C8_bmi"], { "pval@I_C8_bmi": String(pval) });
    await expect(variantPhewas(variant)).rejects.toMatchObject({
      code: "SOURCE_INVALID",
      message: "Association p-value must be between 0 and 1.",
    });
    expect(await loadVariantPage(LOCAL_DATASET, variant)).toMatchObject({ status: "issue", issue: { code: "source_invalid" } });
  });

  it("rejects a truncated row instead of silently treating missing fields as untested", async () => {
    setRows([...shared, "pval@I_C8_bmi"], { "pval@I_C8_bmi": "0.1" });
    fixture.lines = [fixture.lines[0].split("\t").slice(0, -1).join("\t")];
    expect(await variantPhewasSource(variant.chrom, variant.pos, variant.ref, variant.alt)).toEqual({ status: "source_invalid" });
  });

  it.each([
    { issue: "duplicate p-values", columns: [...shared, "pval@I_C8_bmi", "pval@I_C8_bmi"] },
    { issue: "missing p-values", columns: [...shared] },
    { issue: "a series without its p-value", columns: [...shared, "pval@I_C8_bmi", "beta@C_C8_bmi"] },
    { issue: "missing allele", columns: ["chrom", "pos", "ref", "pval@I_C8_bmi"] },
  ])("rejects ambiguous or incomplete matrix headers ($issue)", async ({ columns }) => {
    setRows(columns, { "pval@I_C8_bmi": "0.1" });
    expect(await variantPhewasSource(variant.chrom, variant.pos, variant.ref, variant.alt)).toEqual({ status: "source_invalid" });
  });
});

describe("named optional fields in series files", () => {
  it("refreshes the series reader when only its Tabix index is replaced", async () => {
    setRows([...shared, "pval", "af"], { pval: "0.1", af: "0.8" }, false);
    await seriesVariant("C8_bmi", "indian", variant);
    await seriesVariant("C8_bmi", "indian", variant);
    expect(fixture.readers).toBe(1);
    fs.writeFileSync(`${fixture.file}.tbi`, "replacement series index");
    await seriesVariant("C8_bmi", "indian", variant);
    expect(fixture.readers).toBe(2);
    expect(fixture.clear).toHaveBeenCalledOnce();
  });

  it("preserves supplied consequence, MAF and sample size in a seek and regional output", async () => {
    setRows([...shared, "pval", "af", "maf", "num_samples", "consequence"], {
      pval: "0.1", af: "0.8", maf: "0.15", num_samples: "4321", consequence: "missense_variant",
    }, false);
    expect(await seriesVariant("C8_bmi", "indian", variant)).toMatchObject({
      pval: 0.1, af: 0.8, maf: 0.15, numSamples: 4321, consequence: "missense_variant",
    });
    expect(await regionSource("C8_bmi", "indian", { chrom: "16", start: variant.pos - 10, end: variant.pos + 10 })).toMatchObject({
      status: "ready", variants: [{ consequence: "missense_variant", maf: 0.15 }],
    });
  });

  it("shares readerSources and column caches across separate module bundles on globalThis", async () => {
    setRows([...shared, "pval@I_C8_bmi", "pval", "af"], { "pval@I_C8_bmi": "0.1", pval: "0.1", af: "0.2" }, false);
    await seriesVariant("C8_bmi", "indian", variant);
    await variantPhewas(variant);
    expect(fixture.readers).toBe(2);
    expect(fixture.clear).not.toHaveBeenCalled();

    const pinned = Reflect.get(globalThis, Symbol.for("pheweb.tabix")) as Record<string, unknown>;
    expect(pinned.readerSources).toBeInstanceOf(WeakMap);
    expect(pinned.columnCache).toBeInstanceOf(WeakMap);
    expect(pinned.matrixColumnCache).toBeInstanceOf(WeakMap);

    // Simulate a second Next.js server bundle evaluating tabix.ts independently.
    vi.resetModules();
    const secondBundle = await import("@/lib/pheweb/tabix");
    await secondBundle.seriesVariant("C8_bmi", "indian", variant);
    await secondBundle.variantPhewas(variant);
    expect(fixture.readers).toBe(2);
    expect(fixture.clear).not.toHaveBeenCalled();
  });
});
