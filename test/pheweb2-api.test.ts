import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import type { PhewebCatalog, PhewebSeries } from "@/lib/pheweb/catalog";
import type { SeriesRow } from "@/lib/pheweb/tabix";

const mocks = vi.hoisted(() => ({
  catalog: null as unknown as PhewebCatalog,
  generated: "",
  region: vi.fn(),
  variant: vi.fn(),
  matrixSuggestions: vi.fn(),
  autocomplete: vi.fn(),
  receipt: vi.fn(),
}));
vi.mock("@/lib/pheweb/catalog", () => ({ getCatalog: () => mocks.catalog }));
vi.mock("@/lib/pheweb/paths", () => ({
  getPhewebPaths: () => ({ generated: mocks.generated, phenotypes: path.join(mocks.generated, "phenotypes.json"), bestPhenosByGene: path.join(mocks.generated, "genes.sqlite3") }),
  precomputedPlotFiles: (code: string) => ({ manhattan: path.join(mocks.generated, "manhattan", `${code}.json`), qq: path.join(mocks.generated, "qq", `${code}.json`) }),
}));
vi.mock("@/lib/pheweb/provenance", () => ({ recordLocalFileReceipt: mocks.receipt }));
vi.mock("@/lib/pheweb/tabix", () => ({ seriesRegion: mocks.region, variantPhewas: mocks.variant, matrixVariantSuggestions: mocks.matrixSuggestions }));
vi.mock("@/lib/pheweb/autocomplete", () => ({ searchAutocomplete: mocks.autocomplete }));
vi.mock("@/lib/pheweb/local-dataset", () => ({ getLocalDataset: () => ({ genomeBuild: "GRCh38" }) }));
vi.mock("@/lib/pheweb/genes", () => ({
  geneByName: (name: string) => name === "HBB" ? { name: "HBB", chrom: "11", start: 1001, end: 2000 } : null,
  resolveGene: (name: string) => name === "HBB" ? { gene: { name: "HBB", chrom: "11", start: 1001, end: 2000 } } : null,
}));

import {
  clearPheweb2ApiCache,
  loadPheweb2ApiResource,
  parsePheweb2Filter,
  pheweb2RowMatchesFilter,
  resolvePheweb2Series,
} from "@/lib/pheweb/pheweb2-api";
import { binPheweb2Rows } from "@/lib/pheweb/pheweb2-binner";

const series = (phenocode: string, trait: string, ancestry: string): PhewebSeries => ({
  phenocode, trait, ancestry, traitLabel: trait === "trait" ? "Trait name" : "Other trait", category: "Lab",
  numPeaks: 3, secondaryNumPeaks: 4, gcLambdaAtHundredth: 1.2, lambdaGC: 1.03, numVariantsTested: 10,
  numSamples: 300, numCases: null, numControls: null,
  best: { variantId: "11:1001:C:T", chrom: "11", pos: 1001, ref: "C", alt: "T", pval: 0, rsids: ["rs1"], nearestGenes: ["HBB"] },
  bestEffect: { beta: -0.1, se: 0.02, af: 0.9 },
});
const nativePlot = { variant_bins: [], unbinned_variants: [{ chrom: "11", pos: 1001, pval: 0, ref: "C", alt: "T", peak: true }] };
const api = (resource: string, query = "") => loadPheweb2ApiResource(resource.split("/"), new URLSearchParams(query));
let temporary = "";

beforeEach(async () => {
  clearPheweb2ApiCache();
  vi.clearAllMocks();
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb2-api-test-"));
  mocks.generated = temporary;
  for (const dir of ["manhattan", "qq", "best_of_pheno"]) await fs.mkdir(path.join(temporary, dir));
  const entries = [series("trait", "trait", "all-mega"), series("B_trait", "trait", "bangladesh"), series("other", "other", "all-mega")];
  mocks.catalog = {
    releaseId: "test-release", ancestriesStamp: "test", ancestries: [{ id: "all-mega", label: "All", color: "#000", pooled: true }, { id: "bangladesh", label: "Bangladesh", color: "#111", pooled: false }],
    series: entries, traits: [], topHits: [], categories: new Map([["Lab", 2]]),
    byPhenocode: new Map(entries.map(row => [row.phenocode, row])),
    byTrait: new Map([["trait", entries.slice(0, 2)], ["other", entries.slice(2)]]),
  };
  await fs.writeFile(path.join(temporary, "phenotypes.json"), JSON.stringify(entries.map(row => ({ phenocode: row.phenocode, pval: row.best?.pval ?? null }))));
  await fs.writeFile(path.join(temporary, "manhattan", "B_trait.json"), JSON.stringify(nativePlot));
  await fs.writeFile(path.join(temporary, "qq", "B_trait.json"), JSON.stringify({ overall: { count: 10, gc_lambda: { "0.5": 1.03 } } }));
  await fs.writeFile(path.join(temporary, "top_hits_1k.json"), JSON.stringify([{ phenocode: "B_trait", pval: 0, beta: -0.1, sebeta: 0.02, af: 0.9 }]));
  const tsv = [
    "chrom\tpos\tref\talt\trsids\tnearest_genes\tpval\tbeta\tsebeta\taf",
    "11\t1001\tC\tT\trs1\tHBB\t0\t-0.1\t0.02\t0.9",
    "11\t1002\tC\tT\trs2\tHBB\t0.1\t0.1\t0.02\t0.1",
    "11\t1003\tC\tCT\trs3\tHBB\t0.2\t0.1\t0.02\t0.2",
    "11\t1004\tC\tT\trs4\tHBB\t0.7\t0.1\t0.02\t0",
    "11\t1005\tC\tT\trs5\tHBB\t0.8\t0.1\t0.02\t0.5",
    "11\t1006\tC\tT\trs6\tHBB\t0.3\t0.1\t0.02\tNA",
  ].join("\n") + "\n";
  await fs.writeFile(path.join(temporary, "best_of_pheno", "B_trait"), gzipSync(tsv));
  const db = new DatabaseSync(path.join(temporary, "genes.sqlite3"));
  db.exec("CREATE TABLE best_phenos_for_each_gene(gene TEXT PRIMARY KEY, json TEXT)");
  db.prepare("INSERT INTO best_phenos_for_each_gene VALUES (?, ?)").run("HBB", JSON.stringify([{ phenocode: "B_trait", pval: 0.01, chrom: "11", pos: 1234, ref: "A", alt: "G", distance_to_true_start: 233, is_in_real_range: true }]));
  db.close();
  mocks.region.mockResolvedValue([]);
  mocks.autocomplete.mockReturnValue([]);
  mocks.matrixSuggestions.mockResolvedValue([]);
});
afterEach(async () => { clearPheweb2ApiCache(); await fs.rm(temporary, { recursive: true, force: true }); });

describe("PheWeb2 local API contracts", () => {
  it("serves phenotype list aliases with the declared ancestry dimension and truthful missing counts", async () => {
    const original = (await api("phenotypes")).data;
    expect((await api("phenotypes/phenotypes_list")).data).toEqual(original);
    const rows = (await api("phenotypes/trait/phenotypes_list")).data as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ phenocode: "trait", phenostring: "Trait name", stratification: { ancestry: "bangladesh" }, pval: 0, num_samples: 300, num_cases: null });
    expect(rows[1].stratification).not.toHaveProperty("sex");
    expect((await api("phenotypes/interaction_list")).data).toEqual([]);
  });

  it("retains every supplied phenotype field and explicit missingness across cached aliases", async () => {
    const native = {
      phenocode: "B_trait", pval: 1e-12, maf: .15, consequence: "stop_gained",
      num_significant_in_peak: 2, peak: true, test: "ADD-CONDTL", or: 1.4, n_samples: 297,
      num_samples: null, num_cases: null, num_controls: null, ancestry: "Bangladesh source label",
      custom_annotation: { method: "supplied" },
    };
    await fs.writeFile(path.join(temporary, "phenotypes.json"), JSON.stringify([native]));
    const opened = vi.spyOn(fs, "open");
    const first = await api("phenotypes");
    const expected = { ...native, phenocode: "trait", stratification: { ancestry: "bangladesh" } };
    expect((first.data as Record<string, unknown>[])[0]).toMatchObject(expected);
    expect((first.data as Record<string, unknown>[])[0].num_samples).toBeNull();
    const alias = await api("phenotypes/phenotypes_list");
    const trait = await api("phenotypes/trait/phenotypes_list");
    expect(alias.data).toBe(first.data);
    expect((trait.data as unknown[])[0]).toBe((first.data as unknown[])[0]);
    expect(opened.mock.calls.filter(([file]) => file === path.join(temporary, "phenotypes.json"))).toHaveLength(1);
  });

  it("invalidates normalized phenotype enrichment when ancestry metadata changes", async () => {
    const first = await api("phenotypes");
    mocks.catalog = { ...mocks.catalog, ancestriesStamp: "changed-ancestry-metadata", byPhenocode: new Map([...mocks.catalog.byPhenocode].map(([key, row]) => [key, { ...row, traitLabel: "Updated catalog label" }])) };
    const next = await api("phenotypes");
    expect(next.headers?.ETag).not.toBe(first.headers?.ETag);
    expect((next.data as Record<string, unknown>[])[0].phenostring).toBe("Updated catalog label");
  });

  it("resolves an explicit group without copying PheWeb2 suffixes into native filenames", () => {
    expect(resolvePheweb2Series("trait", ".bangladesh").phenocode).toBe("B_trait");
    expect(resolvePheweb2Series("trait", "bangladesh").phenocode).toBe("B_trait");
    expect(() => resolvePheweb2Series("trait", "unknown")).toThrow();
    expect(() => resolvePheweb2Series("../trait", ".bangladesh")).toThrow();
    expect(() => resolvePheweb2Series("trait", "../bangladesh")).toThrow();
  });

  it("serves native prepared plots unchanged without association reads", async () => {
    const first = await api("phenotypes/trait/.bangladesh/manhattan");
    expect(first.data).toEqual(nativePlot);
    expect(first.headers?.ETag).toMatch(/^W\/"[a-f0-9]+"$/);
    expect((await api("phenotypes/trait/bangladesh/qq")).data).toEqual({ overall: { count: 10, gc_lambda: { "0.5": 1.03 } } });
    expect(mocks.region).not.toHaveBeenCalled();
    expect(mocks.variant).not.toHaveBeenCalled();
    expect((await api("phenotypes/trait/.bangladesh/manhattan")).data).toBe(first.data);
    expect(mocks.receipt).toHaveBeenCalledTimes(3);
  });

  it("invalidates prepared responses when a source file changes", async () => {
    const first = await api("phenotypes/trait/.bangladesh/manhattan");
    const changed = { ...nativePlot, release: "changed" };
    await fs.writeFile(path.join(temporary, "manhattan", "B_trait.json"), JSON.stringify(changed));
    const next = await api("phenotypes/trait/.bangladesh/manhattan");
    expect(next.data).toEqual(changed);
    expect(next.headers?.ETag).not.toBe(first.headers?.ETag);
  });

  it("does not cache malformed JSON or substitute a scan when an artifact is absent", async () => {
    const file = path.join(temporary, "manhattan", "B_trait.json");
    await fs.writeFile(file, "{");
    await expect(api("phenotypes/trait/.bangladesh/manhattan")).rejects.toMatchObject({ status: 422, code: "source_invalid" });
    await fs.writeFile(file, JSON.stringify(nativePlot));
    expect((await api("phenotypes/trait/.bangladesh/manhattan")).data).toEqual(nativePlot);
    await fs.unlink(file);
    await expect(api("phenotypes/trait/.bangladesh/manhattan")).rejects.toMatchObject({ status: 501, code: "source_not_supplied" });
  });

  it("uses the supplied capped top-hit artifact", async () => {
    const rows = (await api("phenotypes/tophits")).data as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phenocode: "trait", stratification: { ancestry: "bangladesh" }, pval: 0, beta: -0.1 });
  });

  it("preserves rich gene rows and upstream BED-start coordinates", async () => {
    expect((await api("gene")).data).toEqual(["HBB"]);
    expect((await api("gene/HBB/gene_position")).data).toEqual(["11", 1000, 2000]);
    expect((await api("gene/HBB")).data).toMatchObject({ gene: "HBB", data: [{ phenocode: "trait.bangladesh", stratification: { ancestry: "bangladesh" }, chrom: "11", pos: 1234, distance_to_true_start: 233, is_in_real_range: true }] });
  });

  it("serves gene_position from BED even when the gene SQLite database is absent or corrupt", async () => {
    const dbFile = path.join(temporary, "genes.sqlite3");
    await fs.unlink(dbFile);
    expect((await api("gene/HBB/gene_position")).data).toEqual(["11", 1000, 2000]);
    await expect(api("gene/UNKNOWN/gene_position")).rejects.toMatchObject({ status: 404, code: "result_not_found" });
    await fs.writeFile(dbFile, "not a sqlite database");
    expect((await api("gene/HBB/gene_position")).data).toEqual(["11", 1000, 2000]);
  });

  it("recovers cleanly after a transient unopenable or corrupt gene SQLite database", async () => {
    const dbFile = path.join(temporary, "genes.sqlite3");
    const restoreValidDb = () => {
      const db = new DatabaseSync(dbFile);
      db.exec("CREATE TABLE best_phenos_for_each_gene(gene TEXT PRIMARY KEY, json TEXT)");
      db.prepare("INSERT INTO best_phenos_for_each_gene VALUES (?, ?)").run(
        "HBB",
        JSON.stringify([{ phenocode: "B_trait", pval: 0.01, chrom: "11", pos: 1234, ref: "A", alt: "G" }]),
      );
      db.close();
    };

    // Populate the cached SQLite handle first.
    expect((await api("gene")).data).toEqual(["HBB"]);

    // Simulate a transient open failure (stat sees a changed file that DatabaseSync cannot open)
    // which previously closed the cached handle while leaving it assigned and permanently crashing on retry.
    await fs.unlink(dbFile);
    const statSpy = vi.spyOn(fs, "stat").mockResolvedValueOnce({
      isFile: () => true,
      dev: 1,
      ino: 999999,
      size: 4096,
      mtimeMs: Date.now() + 1000,
      ctimeMs: Date.now() + 1000,
    } as Awaited<ReturnType<typeof fs.stat>>);
    await expect(api("gene")).rejects.toMatchObject({ status: 422, code: "source_invalid" });
    statSpy.mockRestore();

    // Restoring a valid database must recover cleanly without ERR_INVALID_STATE.
    restoreValidDb();
    expect((await api("gene")).data).toEqual(["HBB"]);
    expect((await api("gene/HBB")).data).toMatchObject({ gene: "HBB", data: [{ phenocode: "trait.bangladesh" }] });

    // A corrupt file whose prepare() throws must map to 422 source_invalid and recover once replaced.
    await fs.writeFile(dbFile, "not a sqlite database");
    await expect(api("gene")).rejects.toMatchObject({ status: 422, code: "source_invalid" });
    await expect(api("gene/HBB")).rejects.toMatchObject({ status: 422, code: "source_invalid" });

    await fs.unlink(dbFile);
    restoreValidDb();
    expect((await api("gene")).data).toEqual(["HBB"]);
    expect((await api("gene/HBB")).data).toMatchObject({ gene: "HBB", data: [{ phenocode: "trait.bangladesh" }] });
  });

  it("keeps zero p-values and uses -1 only for missing associations in the selected group", async () => {
    mocks.variant.mockResolvedValue({ chrom: "11", pos: 1001, ref: "C", alt: "T", rsids: ["rs1"], nearestGenes: ["HBB"], cells: [{ phenocode: "trait", pval: 0, beta: 0, se: 0.01, af: 0.9, maf: null, numSamples: 299 }] });
    const response = (await api("variant/11-1001-C-T/all-mega")).data as { phenos: Record<string, unknown>[] };
    expect(response.phenos).toHaveLength(2);
    expect(response.phenos[0]).toMatchObject({ phenocode: "trait", pval: 0, beta: 0, sebeta: 0.01, num_samples: 299 });
    expect(response.phenos[1]).toMatchObject({ phenocode: "other", pval: -1, beta: null, num_samples: null });
    expect(mocks.variant).toHaveBeenCalledOnce();
    expect((await api("variant/stratification_list")).data).toEqual(["all-mega", "bangladesh"]);
    expect((await api("variant/category_list")).data).toEqual(["Lab"]);
  });

  it("returns PheWeb2 columnar regions with aligned optional fields and inclusive coordinates", async () => {
    const row: SeriesRow = { variantId: "11:1001:C:T", chrom: "11", pos: 1001, ref: "C", alt: "T", rsids: ["rs1"], nearestGenes: ["HBB"], consequence: null, pval: 0, beta: 0, se: 0.01, af: 0.9, maf: null };
    mocks.region.mockResolvedValue([row, { ...row, pos: 1002, consequence: "missense_variant" }, { ...row, pos: 1003 }]);
    expect((await api("phenotypes/trait/.bangladesh/region/11:1001-1003")).data).toMatchObject({ data: { chr: ["11", "11", "11"], position: [1001, 1002, 1003], pvalue: [0, 0, 0], beta: [0, 0, 0], rsid: ["rs1", "rs1", "rs1"], consequence: [null, "missense_variant", null], id: ["11:1001_C/T", "11:1002_C/T", "11:1003_C/T"], max_log10p: 323 }, lastpage: null });
    expect(mocks.region).toHaveBeenCalledWith("trait", "bangladesh", "11", 1001, 1003, { maxRows: 200_000 });
    await expect(api("phenotypes/trait/.bangladesh/region/11:0-10")).rejects.toMatchObject({ status: 400 });
    await expect(api("phenotypes/trait/.bangladesh/region/11:1-500002")).rejects.toMatchObject({ status: 413 });
    for (const rawRegion of ["M:1001-1003", "chrM:1001-1003"]) {
      mocks.region.mockClear();
      mocks.region.mockResolvedValueOnce([]);
      await api(`phenotypes/trait/.bangladesh/region/${rawRegion}`);
      expect(mocks.region).toHaveBeenCalledWith("trait", "bangladesh", "MT", 1001, 1003, { maxRows: 200_000 });
    }
  });

  it("returns valid empty regions and rejects cancelled work before reading", async () => {
    const response = await api("phenotypes/trait/.bangladesh/region/11:1001-1001");
    expect(response.data).toMatchObject({ data: { position: [], pvalue: [], max_log10p: null }, lastpage: null });
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    mocks.region.mockClear();
    await expect(loadPheweb2ApiResource(["phenotypes", "trait", ".bangladesh", "region", "11:1-2"], new URLSearchParams(), { signal: controller.signal })).rejects.toThrow("cancelled");
    expect(mocks.region).not.toHaveBeenCalled();
  });

  it("answers partial variant autocomplete with an indexed position lookup", async () => {
    mocks.matrixSuggestions.mockResolvedValue([{ variant: { chrom: "11", pos: 1001, ref: "C", alt: "T" }, rsids: ["rs1"] }]);
    expect((await api("autocomplete", "query=chr11:1001:C")).data).toEqual({ suggestions: [{ variant_id: "11-1001-C-T", rsid: "rs1", feature: "variant" }] });
    expect(mocks.matrixSuggestions).toHaveBeenCalledWith("11", 1001, "11-1001-C");
    expect(mocks.autocomplete).not.toHaveBeenCalled();

    // Supports VCF IUPAC N, symbolic <...>, deletion -, missing ., and spanning deletion * alleles.
    for (const [query, expected] of [
      ["1:100:A:N", ["1", 100, "1-100-A-N"]],
      ["1-100-A-<INS-1>", ["1", 100, "1-100-A-<INS-1>"]],
      ["1:100:A:<DUP:TANDEM>", ["1", 100, "1-100-A-<DUP:TANDEM>"]],
      ["1:100:A:<CN", ["1", 100, "1-100-A-<CN"]],
      ["1-100-A--", ["1", 100, "1-100-A--"]],
      ["1:100:A:.", ["1", 100, "1-100-A-."]],
      ["1:100:A:*", ["1", 100, "1-100-A-*"]],
      ["chrM:42:N", ["MT", 42, "MT-42-N"]],
    ] as const) {
      mocks.matrixSuggestions.mockClear();
      mocks.matrixSuggestions.mockResolvedValueOnce([]);
      await api("autocomplete", `query=${encodeURIComponent(query)}`);
      expect(mocks.matrixSuggestions).toHaveBeenCalledWith(expected[0], expected[1], expected[2]);
    }
  });

  it("pins the PheWeb 2 gene SQLite handle on globalThis so module reloads do not leak descriptors", async () => {
    const key = Symbol.for("pheweb.pheweb2-gene-db.v1");
    expect((await api("gene")).data).toEqual(["HBB"]);
    const pinned = Reflect.get(globalThis, key) as { key: string; db: DatabaseSync } | undefined;
    expect(pinned?.db).toBeDefined();
    clearPheweb2ApiCache();
    expect(Reflect.get(globalThis, key)).toBeUndefined();
  });
});

describe("PheWeb2 strongest-100k filtering", () => {
  it("derives MAF, applies inclusive boundaries and retains the whole-source weakest p-value", async () => {
    const response = await api("phenotypes/trait/.bangladesh/filter", "min_maf=0.05&max_maf=0.2");
    expect(response.headers?.["X-PheWeb2-Coverage"]).toBe("strongest-100000");
    const output = response.data as { unbinned_variants: { pos: number; maf: number }[]; weakest_pval: number };
    expect(output.unbinned_variants.map(row => row.pos)).toEqual([1001, 1002, 1003]);
    expect(output.unbinned_variants[0].maf).toBeCloseTo(0.1);
    expect(output.weakest_pval).toBe(0.8);
    const defaults = (await api("phenotypes/trait/.bangladesh/filter")).data as typeof output;
    expect(defaults.unbinned_variants.map(row => row.pos).sort()).toEqual([1001, 1002, 1003, 1004, 1005]);
  });

  it("keeps INDEL and SNV requests separate in the cache", async () => {
    const indels = (await api("phenotypes/trait/.bangladesh/filter", "indel=true")).data as { unbinned_variants: { pos: number }[] };
    expect(indels.unbinned_variants.map(row => row.pos)).toEqual([1003]);
    const snvs = (await api("phenotypes/trait/.bangladesh/filter", "indel=false")).data as typeof indels;
    expect(snvs.unbinned_variants.map(row => row.pos)).toEqual([1001, 1002, 1004, 1005]);
  });

  it("rejects missing p-values instead of coercing them into strong zero evidence", async () => {
    const invalid = "chrom\tpos\tref\talt\tpval\taf\n11\t1001\tC\tT\t\t0.1\n";
    await fs.writeFile(path.join(temporary, "best_of_pheno", "B_trait"), gzipSync(invalid));
    await expect(api("phenotypes/trait/.bangladesh/filter")).rejects.toMatchObject({ status: 422, code: "source_invalid" });
  });

  it("preserves a trailing empty AF cell as missing rather than shortening the row", async () => {
    const missing = "chrom\tpos\tref\talt\tpval\taf\n11\t1001\tC\tT\t0.01\t\n";
    await fs.writeFile(path.join(temporary, "best_of_pheno", "B_trait"), gzipSync(missing));
    expect((await api("phenotypes/trait/.bangladesh/filter")).data).toEqual({ variant_bins: [], unbinned_variants: [], weakest_pval: 0.01 });
  });

  it("rejects duplicate source columns and unknown per-trait interaction discovery", async () => {
    const invalid = "chrom\tpos\tref\talt\tpval\taf\taf\n11\t1001\tC\tT\t0.01\t0.1\t0.2\n";
    await fs.writeFile(path.join(temporary, "best_of_pheno", "B_trait"), gzipSync(invalid));
    await expect(api("phenotypes/trait/.bangladesh/filter")).rejects.toMatchObject({ status: 422 });
    await expect(api("phenotypes/unknown/interaction_list")).rejects.toMatchObject({ status: 404 });
    await expect(api("phenotypes/../interaction_list")).rejects.toMatchObject({ status: 400 });
  });

  it.each(["min_maf=NaN", "min_maf=0.6", "max_maf=0", "indel=yes", "min_maf=0.2&min_maf=0.1", "max_maf="])("rejects invalid filters: %s", query => {
    expect(() => parsePheweb2Filter(new URLSearchParams(query))).toThrow();
  });

  it("shares inclusive MAF and length-change indel semantics with the streaming download path", () => {
    const filter = parsePheweb2Filter(new URLSearchParams("min_maf=0.1&max_maf=0.3&indel=true"));
    expect(pheweb2RowMatchesFilter({ af: 0.8, ref: "A", alt: "AT" }, filter)).toBe(true);
    expect(pheweb2RowMatchesFilter({ af: 0.1, ref: "A", alt: "AT" }, filter)).toBe(true);
    expect(pheweb2RowMatchesFilter({ af: 0.3, ref: "A", alt: "AT" }, filter)).toBe(true);
    expect(pheweb2RowMatchesFilter({ af: 0.09, ref: "A", alt: "AT" }, filter)).toBe(false);
    expect(pheweb2RowMatchesFilter({ af: null, ref: "A", alt: "AT" }, filter)).toBe(false);
    expect(pheweb2RowMatchesFilter({ af: 0.2, ref: "A", alt: "T" }, filter)).toBe(false);
    expect(pheweb2RowMatchesFilter({ af: 0.2, ref: "AT", alt: "CG" }, filter)).toBe(false);
    const nonIndelFilter = parsePheweb2Filter(new URLSearchParams("min_maf=0&max_maf=0.5&indel=false"));
    expect(pheweb2RowMatchesFilter({ af: 0.5, ref: "AT", alt: "CG" }, nonIndelFilter)).toBe(true);
  });

  it("retains strict peak thresholds and connected-peak representatives", () => {
    const rows = [
      { chrom: "11", pos: 10, ref: "A", alt: "T", pval: 1e-6 },
      { chrom: "11", pos: 20, ref: "A", alt: "T", pval: 5e-8 },
      { chrom: "11", pos: 30, ref: "A", alt: "T", pval: 1e-9 },
      { chrom: "11", pos: 200_030, ref: "A", alt: "T", pval: 1e-10 },
    ];
    const result = binPheweb2Rows(rows);
    expect(result.unbinned_variants.filter(row => row.peak)).toMatchObject([{ pos: 200_030, num_significant_in_peak: 1 }, { pos: 30, num_significant_in_peak: 1 }]);
    expect(result.unbinned_variants.find(row => row.pos === 10)?.peak).toBeUndefined();
  });

  it("infers extra columns with NaN/inf, overflow floats, or >53-bit integers as text instead of contradicting with 422", async () => {
    const tsv = [
      "chrom\tpos\tref\talt\tpval\taf\tscore_nan\tscore_inf\tbig_id\toverflow_num",
      "11\t1001\tC\tT\t0.001\t0.2\tNaN\tinf\t999999999999999999\t1e500",
      "11\t1002\tC\tT\t0.002\t0.2\t1.5\t-inf\t42\t1.25",
    ].join("\n") + "\n";
    await fs.writeFile(path.join(temporary, "best_of_pheno", "B_trait"), gzipSync(tsv));
    const response = await api("phenotypes/trait/.bangladesh/filter");
    expect(response.status).toBe(200);
    const rows = (response.data as { unbinned_variants: Record<string, unknown>[] }).unbinned_variants;
    const byPos = new Map(rows.map(row => [row.pos, row]));
    expect(byPos.get(1001)).toMatchObject({
      score_nan: "NaN",
      score_inf: "inf",
      big_id: "999999999999999999",
      overflow_num: "1e500",
    });
    expect(byPos.get(1002)).toMatchObject({
      score_nan: "1.5",
      score_inf: "-inf",
      big_id: "42",
      overflow_num: "1.25",
    });
  });
});
