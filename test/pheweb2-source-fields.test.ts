import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createLocalFixture, writeIndexedTable, TRAIT, ANCESTRY } from "../scripts/smoke/fixture.mjs";
import { loadPheweb2ApiResource } from "@/lib/pheweb/pheweb2-api";
import { loadPheweb2BatchVariants } from "@/lib/pheweb/pheweb2-batch";
import { seriesVariant, variantPhewas } from "@/lib/pheweb/tabix";
import { variantPhewasSource } from "@/lib/pheweb/phewas";

let directory = "";
const identity = ["chrom", "pos", "ref", "alt", "rsids", "nearest_genes"];
const values = ["1", 400, "A", "G", "rs400", "SMOKE1"];
const variant = { chrom: "1", pos: 400, ref: "A", alt: "G" };
const get = (resource: string) => loadPheweb2ApiResource(resource.split("/"), new URLSearchParams());

function clearReaders() {
  for (const key of Object.getOwnPropertySymbols(globalThis)) {
    if (key.description?.startsWith("pheweb.")) Reflect.deleteProperty(globalThis, key);
  }
}

beforeEach(async () => {
  clearReaders();
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb2-source-fields-"));
  await createLocalFixture(directory);
  vi.stubEnv("PHEWEB_DATA_DIR", directory);
});
afterEach(async () => {
  clearReaders();
  vi.unstubAllEnvs();
  await fs.rm(directory, { recursive: true, force: true });
});

async function indexedRows(fields: string[], cells: (string | number)[], sharedTest?: string) {
  const generated = path.join(directory, "release");
  await writeIndexedTable(path.join(generated, "pheno_gz", `${TRAIT}.gz`), [...identity, ...fields], [[...values, ...cells]]);
  await writeIndexedTable(path.join(generated, "matrix.tsv.gz"),
    [...identity, ...(sharedTest === undefined ? [] : ["test"]), ...fields.map(field => `${field}@${TRAIT}`)],
    [[...values, ...(sharedTest === undefined ? [] : [sharedTest]), ...cells]]);
}

describe("PheWeb2 fields through actual indexed association files", () => {
  it.each(["ANNOTATED_GENE", ""])("retains a supplied gene annotation independently of nearest genes: %s", async geneName => {
    await indexedRows(["pval", "af", "gene_name"], [1e-10, .8, geneName]);
    const annotation = geneName || null;
    expect(await seriesVariant(TRAIT, ANCESTRY, variant)).toMatchObject({ geneName: annotation, nearestGenes: ["SMOKE1"] });
    const region = (await get(`phenotypes/${TRAIT}/${ANCESTRY}/region/1:400-400`)).data as { data: Record<string, unknown> };
    expect(region.data).toMatchObject({ gene_name: [annotation], nearest_genes: ["SMOKE1"] });
    const batch = await loadPheweb2BatchVariants({ [TRAIT]: ["1-400-A-G"] });
    expect(batch.data[TRAIT][0]).toMatchObject({ gene_name: annotation, nearest_genes: "SMOKE1" });
  });

  it("preserves supplied native phenotype statistics and annotations without replacing missing counts", async () => {
    const file = path.join(directory, "release", "phenotypes.json");
    const source = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>[];
    const supplied = { maf: .15, consequence: "stop_gained", num_significant_in_peak: 2, peak: true, test: "ADD-CONDTL", or: 1.4, n_samples: 987, num_samples: null, custom_annotation: { method: "native" } };
    Object.assign(source[0], supplied);
    await fs.writeFile(file, JSON.stringify(source));
    const result = (await get("phenotypes")).data as Record<string, unknown>[];
    expect(result[0]).toMatchObject(supplied);
    expect(result[0]).toMatchObject({ phenocode: TRAIT, stratification: { ancestry: ANCESTRY } });
    expect((await get(`phenotypes/${TRAIT}/phenotypes_list`)).data).toEqual(result);
  });

  it("retains TEST, native association counts and imputation quality independently of cohort sample size", async () => {
    await indexedRows(["test", "pval", "beta", "sebeta", "af", "imp_quality", "n_samples"], ["ADD-CONDTL", 1e-10, .12, .03, .8, .99, 987]);
    expect(await seriesVariant(TRAIT, ANCESTRY, variant)).toMatchObject({ sourceTest: "ADD-CONDTL", nSamples: 987, impQuality: .99 });
    const result = (await get(`variant/1-400-A-G/${ANCESTRY}`)).data as { phenos: Record<string, unknown>[] };
    expect(result.phenos[0]).toMatchObject({ test: "ADD-CONDTL", num_samples: 1000, n_samples: 987, imp_quality: .99 });
    const region = (await get(`phenotypes/${TRAIT}/${ANCESTRY}/region/1:400-400`)).data as { data: Record<string, unknown> };
    expect(region.data).toMatchObject({ test: ["ADD-CONDTL"], n_samples: [987], imp_quality: [.99] });
    const batch = await loadPheweb2BatchVariants({ [TRAIT]: ["1-400-A-G"] });
    expect(batch.data[TRAIT][0]).toMatchObject({ test: "ADD-CONDTL", n_samples: 987, imp_quality: .99 });
    const normalized = await variantPhewasSource("1", 400, "A", "G");
    expect(normalized).toMatchObject({ status: "ready", rows: [{ stats: { [ANCESTRY]: { num_samples: 987, sourceTest: "ADD-CONDTL" } } }] });
  });

  it("uses a shared matrix TEST only when no qualified TEST was supplied", async () => {
    await indexedRows(["pval", "af", "n_samples"], [1e-10, .8, 987], "ADD-CONDTL");
    expect((await variantPhewas(variant))?.cells[0]).toMatchObject({ sourceTest: "ADD-CONDTL", nSamples: 987 });
    const result = (await get(`variant/1-400-A-G/${ANCESTRY}`)).data as { phenos: Record<string, unknown>[] };
    expect(result.phenos[0].test).toBe("ADD-CONDTL");
    await indexedRows(["test", "pval", "af", "n_samples"], ["ADD", 1e-10, .8, 987], "ADD-CONDTL");
    expect((await variantPhewas(variant))?.cells[0].sourceTest).toBe("ADD");
  });

  it("preserves all supplied optional numeric association statistics and qualified precedence", async () => {
    const optional = { or: 1.5, case_af: .2, control_af: .1, ac: 3, r2: .8, tstat: -2.1 };
    await indexedRows(["pval", "af", ...Object.keys(optional)], [1e-10, .8, ...Object.values(optional)]);
    const result = (await get(`variant/1-400-A-G/${ANCESTRY}`)).data as { phenos: Record<string, unknown>[] };
    expect(result.phenos[0]).toMatchObject(optional);
    const region = (await get(`phenotypes/${TRAIT}/${ANCESTRY}/region/1:400-400`)).data as { data: Record<string, unknown> };
    expect(region.data).toMatchObject(Object.fromEntries(Object.entries(optional).map(([field, value]) => [field, [value]])));
    const batch = await loadPheweb2BatchVariants({ [TRAIT]: ["1-400-A-G"] });
    expect(batch.data[TRAIT][0]).toMatchObject(optional);

    await writeIndexedTable(path.join(directory, "release", "matrix.tsv.gz"),
      [...identity, "or", "case_af", `pval@${TRAIT}`, `or@${TRAIT}`], [[...values, 1.5, .2, 1e-10, 2]]);
    expect((await variantPhewas(variant))?.cells[0].extraStats).toEqual({ or: 2, case_af: .2 });
  });

  it("keeps missing native counts unknown and accepts a genuine zero without falling back to legacy counts", async () => {
    await indexedRows(["test", "pval", "af", "num_samples", "n_samples", "imp_quality"], ["ADD", 1e-10, .8, 777, "", ""]);
    let result = (await get(`variant/1-400-A-G/${ANCESTRY}`)).data as { phenos: Record<string, unknown>[] };
    expect(result.phenos[0]).toMatchObject({ num_samples: 1000, n_samples: null, imp_quality: null });
    expect(await variantPhewasSource("1", 400, "A", "G")).toMatchObject({ status: "ready", rows: [{ stats: { [ANCESTRY]: { num_samples: null } } }] });
    await indexedRows(["pval", "af", "num_samples", "n_samples"], [1e-10, .8, 777, 0]);
    result = (await get(`variant/1-400-A-G/${ANCESTRY}`)).data as typeof result;
    expect(result.phenos[0]).toMatchObject({ num_samples: 1000, n_samples: 0, test: "" });
    expect(await variantPhewasSource("1", 400, "A", "G")).toMatchObject({ status: "ready", rows: [{ stats: { [ANCESTRY]: { num_samples: 0 } } }] });
    expect(result.phenos[0]).not.toHaveProperty("imp_quality");
  });

  it("retains the previous legacy-only output when the native PheWeb2 fields are not supplied", async () => {
    await indexedRows(["pval", "af", "num_samples"], [1e-10, .8, 777]);
    const result = (await get(`variant/1-400-A-G/${ANCESTRY}`)).data as { phenos: Record<string, unknown>[] };
    expect(result.phenos[0]).toMatchObject({ num_samples: 777, test: "" });
    expect(result.phenos[0]).not.toHaveProperty("n_samples");
    expect(result.phenos[0]).not.toHaveProperty("imp_quality");
  });

  it("sets the real decompressed chunk budget on both native reader caches", async () => {
    await indexedRows(["pval", "af"], [1e-10, .8]);
    await seriesVariant(TRAIT, ANCESTRY, variant);
    await variantPhewas(variant);
    type Reader = { chunkCache: { maxSize: number } };
    const readers = Reflect.get(globalThis, Symbol.for("pheweb.tabix")) as { series: Map<string, Reader>; matrix: Reader };
    expect(readers.series.get(TRAIT)?.chunkCache.maxSize).toBe(16 * 1024 * 1024);
    expect(readers.matrix.chunkCache.maxSize).toBe(16 * 1024 * 1024);
  });

  it.each(["0x10", "0b11", "0o10"])("rejects a nondecimal source p-value instead of inventing evidence: %s", async raw => {
    await indexedRows(["pval", "af"], [raw, .8]);
    await expect(get(`variant/1-400-A-G/${ANCESTRY}`)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
    await expect(get(`phenotypes/${TRAIT}/${ANCESTRY}/region/1:400-400`)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
    expect(await variantPhewasSource("1", 400, "A", "G")).toEqual({ status: "source_invalid" });
  });

  it.each([-.1, 1.1])("rejects an out-of-range p-value at every reader and API association boundary: %s", async pval => {
    await indexedRows(["pval", "af"], [pval, .8]);
    await expect(seriesVariant(TRAIT, ANCESTRY, variant)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
    await expect(variantPhewas(variant)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
    await expect(get(`variant/1-400-A-G/${ANCESTRY}`)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
    await expect(get(`phenotypes/${TRAIT}/${ANCESTRY}/region/1:400-400`)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
    await expect(loadPheweb2BatchVariants({ [TRAIT]: ["1-400-A-G"] })).rejects.toMatchObject({ code: "SOURCE_INVALID" });
  });

  it("returns tied-position batch alleles in indexed source order, preserving requested duplicates", async () => {
    await writeIndexedTable(path.join(directory, "release", "pheno_gz", `${TRAIT}.gz`),
      [...identity, "pval", "af"], [
        ["1", 400, "A", "T", "rs400t", "SMOKE1", .1, .2],
        ["1", 400, "A", "G", "rs400g", "SMOKE1", .2, .3],
        ["1", 400, "A", "C", "rs400c", "SMOKE1", .3, .4],
        ["1", 500, "A", "G", "rs500", "SMOKE1", .4, .2],
      ]);
    const result = await loadPheweb2BatchVariants({
      [TRAIT]: ["1-500-A-G", "1-400-A-G", "1-400-A-T", "1-400-A-G"],
      [`${TRAIT}.${ANCESTRY}`]: ["1-400-A-G", "1-400-A-T"],
    });
    expect(result.data[TRAIT].map(row => `${row.pos}-${row.alt}`)).toEqual(["400-T", "400-G", "400-G", "500-G"]);
    expect(result.data[`${TRAIT}.${ANCESTRY}`].map(row => `${row.pos}-${row.alt}`)).toEqual(["400-T", "400-G"]);
  });

  it("validates local MAF via sourceMaf, normalizes zero SE to null, and rejects negative SE in tabix readers", async () => {
    await indexedRows(["pval", "beta", "sebeta", "af", "maf"], [0, 0.4, 0, 0.8, 0.9]);
    expect(await seriesVariant(TRAIT, ANCESTRY, variant)).toMatchObject({ pval: 0, beta: 0.4, se: null, af: 0.8, maf: null });
    expect((await variantPhewas(variant))?.cells[0]).toMatchObject({ pval: 0, beta: 0.4, se: null, af: 0.8, maf: null });

    await indexedRows(["pval", "beta", "sebeta", "af", "maf"], [1e-8, -0.2, -0.01, 0.3, 0.3]);
    await expect(seriesVariant(TRAIT, ANCESTRY, variant)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
    await expect(variantPhewas(variant)).rejects.toMatchObject({ code: "SOURCE_INVALID" });
  });
});
