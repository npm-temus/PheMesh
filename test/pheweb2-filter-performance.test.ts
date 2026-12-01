import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { PhewebCatalog } from "@/lib/pheweb/catalog";

const fixture = vi.hoisted(() => ({
  generated: "", catalog: null as unknown as PhewebCatalog,
  yields: 0, onYield: undefined as undefined | (() => void | Promise<void>),
}));
vi.mock("node:timers/promises", async original => {
  const actual = await original<typeof import("node:timers/promises")>();
  return { ...actual, setImmediate: async () => {
    fixture.yields += 1;
    await actual.setImmediate();
    await fixture.onYield?.();
  } };
});
vi.mock("@/lib/pheweb/catalog", () => ({ getCatalog: () => fixture.catalog }));
vi.mock("@/lib/pheweb/paths", () => ({ getPhewebPaths: () => ({ generated: fixture.generated }),
  precomputedPlotFiles: () => ({ manhattan: path.join(fixture.generated, "manhattan.json"), qq: path.join(fixture.generated, "qq.json") }) }));
vi.mock("@/lib/pheweb/provenance", () => ({ recordLocalFileReceipt: vi.fn() }));
vi.mock("@/lib/pheweb/tabix", () => ({}));
vi.mock("@/lib/pheweb/genes", () => ({}));
vi.mock("@/lib/pheweb/autocomplete", () => ({}));
vi.mock("@/lib/pheweb/local-dataset", () => ({}));

import { clearPheweb2ApiCache, loadPheweb2ApiResource } from "@/lib/pheweb/pheweb2-api";

type Cache = { bytes: number; entries: Map<string, unknown>; pending: Map<string, { subscribers: number; controller: AbortController; stopped: Promise<void> }> };
const cache = (name = "filters.v2") => (globalThis as typeof globalThis & { [key: symbol]: Cache })[Symbol.for(`pheweb.pheweb2-${name}`)];
const resource = ["phenotypes", "trait", "group", "filter"];
const load = (signal?: AbortSignal, query = "") => loadPheweb2ApiResource(resource, new URLSearchParams(query), { signal });
const header = "chrom\tpos\tref\talt\tpval\taf\tbeta\tor\timp_quality";
let temporary = "";

function pauseAtSecondYield() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const paused = new Promise<void>(resolve => { release = resolve; });
  fixture.onYield = () => {
    if (fixture.yields === 2) { enter(); return paused; }
  };
  return { entered, release };
}

beforeEach(async () => {
  clearPheweb2ApiCache();
  fixture.yields = 0;
  fixture.onYield = undefined;
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb2-filter-review-"));
  fixture.generated = temporary;
  await fs.mkdir(path.join(temporary, "best_of_pheno"));
  const series = { trait: "trait", ancestry: "group", phenocode: "native" };
  fixture.catalog = { byTrait: new Map([["trait", [series]]]), byPhenocode: new Map([["native", series]]) } as unknown as PhewebCatalog;
  const rows = Array.from({ length: 2048 }, (_, i) => `1\t${i + 1}\tA\tG\t0.001\t0.2\t-0.1\t1.2\t0.99`);
  await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync([header, ...rows].join("\n") + "\n"));
});
afterEach(async () => {
  fixture.onYield = undefined;
  clearPheweb2ApiCache();
  await fs.rm(temporary, { recursive: true, force: true });
});

describe("cooperative PheWeb2 filtering", () => {
  it("releases the event loop while processing a table and does not cache cancelled work", async () => {
    const pause = pauseAtSecondYield(), controller = new AbortController();
    const result = load(controller.signal);
    await pause.entered;
    const pending = [...cache().pending.values()][0];
    controller.abort(new Error("cancelled filter"));
    await expect(result).rejects.toThrow("cancelled filter");
    expect(cache().entries.size).toBe(0);
    expect(pending.controller.signal.aborted).toBe(true);
    pause.release();
    await pending.stopped;
    expect(cache().pending.size).toBe(0);
    expect(cache().entries.size).toBe(0);
  });

  it("keeps a shared calculation alive when only one caller cancels", async () => {
    const pause = pauseAtSecondYield(), controller = new AbortController();
    const first = load(controller.signal);
    await pause.entered;
    const pending = [...cache().pending.values()][0];
    const second = load();
    await vi.waitFor(() => expect(pending.subscribers).toBe(2));
    controller.abort(new Error("first caller left"));
    await expect(first).rejects.toThrow("first caller left");
    expect(pending.controller.signal.aborted).toBe(false);
    pause.release();
    const completed = await second;
    expect((completed.data as { unbinned_variants: unknown[] }).unbinned_variants).toHaveLength(500);
    expect(cache().entries.size).toBe(1);
    expect(fixture.yields).toBe(8);
    expect(cache("best-of.v2").entries.size).toBe(1);
  });

  it("lets a fresh caller restart after a cancelled shared job physically stops", async () => {
    const pause = pauseAtSecondYield(), controller = new AbortController();
    const first = load(controller.signal);
    await pause.entered;
    controller.abort(new Error("first calculation cancelled"));
    await expect(first).rejects.toThrow("first calculation cancelled");
    const second = load();
    pause.release();
    expect((await second).status).toBe(200);
    expect(cache().pending.size).toBe(0);
    expect(cache().entries.size).toBe(1);
  });

  it.each(["0x0", "0b0", "0o0", "", "Infinity"])("rejects nondecimal source p-values instead of converting %s to evidence", async pval => {
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(`${header}\n1\t1\tA\tG\t${pval}\t0.2\t0.1\t1.2\t0.99\n`));
    await expect(load()).rejects.toMatchObject({ status: 422, code: "source_invalid" });
    expect(cache().entries.size).toBe(0);
  });

  it("parses and decompresses a 100,000-row source once for distinct filter values", async () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => `1\t${i + 1}\tA\tG\t0.001\t0.2\t-0.1\t1.2\t0.99`);
    const sourceFile = path.join(temporary, "best_of_pheno", "native");
    await fs.writeFile(sourceFile, gzipSync([header, ...rows].join("\n") + "\n"));
    const open = vi.spyOn(fs, "open");
    const first = await load();
    const afterCold = fixture.yields;
    const parsed = [...cache("best-of.v2").entries.values()][0];
    const second = await load(undefined, "min_maf=0.01");
    expect(second.data).toEqual(first.data);
    expect(second.headers?.ETag).not.toBe(first.headers?.ETag);
    expect(open.mock.calls.filter(([file]) => file === sourceFile)).toHaveLength(1);
    // The second filter traverses only cached typed columns; it does not run
    // the parser's separate cooperative pass again.
    expect(fixture.yields - afterCold).toBe(afterCold / 2);
    expect([...cache("best-of.v2").entries.values()]).toEqual([parsed]);
    expect(cache().entries.size).toBe(2);
  });

  it("shares a cold source across distinct filters and survives one filter cancelling", async () => {
    const pause = pauseAtSecondYield(), controller = new AbortController();
    const open = vi.spyOn(fs, "open");
    const first = load(controller.signal);
    await pause.entered;
    const source = [...cache("best-of.v2").pending.values()][0];
    const second = load(undefined, "min_maf=0.01");
    await vi.waitFor(() => expect(source.subscribers).toBe(2));
    controller.abort(new Error("first filter left"));
    await expect(first).rejects.toThrow("first filter left");
    expect(source.controller.signal.aborted).toBe(false);
    pause.release();
    expect((await second).status).toBe(200);
    expect(open.mock.calls).toHaveLength(1);
    expect(cache("best-of.v2").entries.size).toBe(1);
    expect(cache().entries.size).toBe(1);
  });

  it("keeps prepared reads available when filter admission is full", async () => {
    await fs.writeFile(path.join(temporary, "manhattan.json"), JSON.stringify({ variant_bins: [], unbinned_variants: [] }));
    const pause = pauseAtSecondYield();
    const first = load();
    await pause.entered;
    const others = ["0.01", "0.02", "0.03"].map(min => load(undefined, `min_maf=${min}`));
    await vi.waitFor(() => expect(cache().pending.size).toBe(4));
    await expect(load(undefined, "min_maf=0.04")).rejects.toMatchObject({ status: 503, code: "service_busy" });
    const prepared = await loadPheweb2ApiResource(["phenotypes", "trait", "group", "manhattan"], new URLSearchParams());
    expect(prepared.status).toBe(200);
    expect(prepared.data).toEqual({ variant_bins: [], unbinned_variants: [] });
    expect(cache("api-files.v2").entries.size).toBe(1);
    expect(cache("best-of.v2").pending.size).toBe(1);
    pause.release();
    await Promise.all([first, ...others]);
  });

  it("invalidates both parsed sources and filter results when the source changes", async () => {
    const original = await load();
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(`${header}\n1\t123\tA\tG\t0.02\t0.1\t-0.2\t1.1\t0.98\n`));
    const changed = await load();
    expect(changed.headers?.ETag).not.toBe(original.headers?.ETag);
    expect(changed.data).toMatchObject({ weakest_pval: 0.02, unbinned_variants: [{ pos: 123, pval: 0.02 }] });
    expect(cache("best-of.v2").entries.size).toBe(2);
  });

  it("rejects a source mutation during a cached-source filter without caching that result", async () => {
    await load();
    const initialYields = fixture.yields;
    fixture.onYield = async () => {
      if (fixture.yields === initialYields + 2) await fs.appendFile(path.join(temporary, "best_of_pheno", "native"), "changed");
    };
    await expect(load(undefined, "min_maf=0.01")).rejects.toMatchObject({ status: 409, code: "source_changed" });
    expect(cache().entries.size).toBe(1);
  });

  it("bounds parsed-source retention independently from prepared entries", async () => {
    await fs.writeFile(path.join(temporary, "manhattan.json"), JSON.stringify({ variant_bins: [], unbinned_variants: [] }));
    await loadPheweb2ApiResource(["phenotypes", "trait", "group", "manhattan"], new URLSearchParams());
    const prepared = [...cache("api-files.v2").entries.values()][0];
    for (let index = 0; index < 6; index += 1) {
      // Distinct source fingerprints exercise the LRU entry bound without
      // requiring multiple mounted releases in this fixture.
      await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(`${header}\n1\t${index + 1}\tA\tG\t0.001\t0.2\t-0.1\t1.2\t0.99\n`));
      await load();
    }
    const sources = cache("best-of.v2");
    expect(sources.entries.size).toBe(4);
    expect(sources.bytes).toBeGreaterThan(0);
    expect(sources.bytes).toBeLessThanOrEqual(64 * 1024 * 1024);
    expect([...cache("api-files.v2").entries.values()]).toEqual([prepared]);
  });

  it("matches Polars 1.28.1 column inference and blank text semantics", async () => {
    // Values checked against the pinned upstream Polars 1.28.1 read_csv
    // overrides. Incompatible sampled types remain text, not per-cell coercions.
    const fields = "chrom\tpos\tref\talt\tpval\taf\trsids\tnearest_genes\tgene_name\tn_samples\tflag\tmixed\tscore\tquoted_count";
    const rows = [
      '1\t1\tA\tG\t0.001\t0.2\t\t001\t\t20\ttRuE\t1\t1\t"003"',
      '1\t2\tA\tG\t0.001\t0.2\t""\t"GENE\tA"\t"a""b"\t\tFALSE\tword\t1.25\t4',
    ];
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync([fields, ...rows].join("\n") + "\n"));
    const result = (await load()).data as { unbinned_variants: Record<string, unknown>[] };
    const byPos = new Map(result.unbinned_variants.map(row => [row.pos, row]));
    expect(byPos.get(1)).toMatchObject({ rsids: null, nearest_genes: "001", gene_name: null, n_samples: 20, flag: true, mixed: "1", score: 1, quoted_count: 3 });
    expect(byPos.get(2)).toMatchObject({ rsids: "", nearest_genes: "GENE\tA", gene_name: 'a"b', n_samples: null, flag: false, mixed: "word", score: 1.25, quoted_count: 4 });
    const second = await load(undefined, "min_maf=0.01");
    expect(second.data).toEqual(result);
  });

  it("preserves annotations named __proto__ as ordinary own fields", async () => {
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync("chrom\tpos\tref\talt\tpval\taf\t__proto__\tconstructor\n1\t1\tA\tG\t0.001\t0.2\tcustom annotation\tcustom constructor\n"));
    const result = (await load()).data as { unbinned_variants: Record<string, unknown>[] };
    const row = result.unbinned_variants[0];
    expect(Object.hasOwn(row, "__proto__")).toBe(true);
    expect(row["__proto__"]).toBe("custom annotation");
    expect(row["constructor"]).toBe("custom constructor");
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
  });

  it("keeps recognized optional scientific fields numeric/null despite source missing markers", async () => {
    const rows = [
      "1\t1\tA\tG\t0.001\t0.2\t.1\t20\t30\t.9\t1.2\t.2\t.3\t3.5\t.8\t-2",
      "1\t2\tA\tG\t0.001\t0.2\tNA\t.\tNA\tnull\tNA\t.\tnull\tNULL\tNaN\t",
    ];
    const fields = "chrom\tpos\tref\talt\tpval\taf\tse\tnum_samples\tn_samples\timp_quality\tor\tcase_af\tcontrol_af\tac\tr2\ttstat";
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync([fields, ...rows].join("\n") + "\n"));
    const result = (await load()).data as { unbinned_variants: Record<string, unknown>[] };
    const byPos = new Map(result.unbinned_variants.map(row => [row.pos, row]));
    expect(byPos.get(1)).toMatchObject({ se: .1, num_samples: 20, n_samples: 30, imp_quality: .9, or: 1.2, case_af: .2, control_af: .3, ac: 3.5, r2: .8, tstat: -2 });
    expect(byPos.get(2)).toMatchObject({ se: null, num_samples: null, n_samples: null, imp_quality: null, or: null, case_af: null, control_af: null, ac: null, r2: null, tstat: null });
  });

  it.each(["-1", "1.5", "9007199254740993"])("rejects inexact or invalid supplied counts even outside the requested MAF range: %s", async count => {
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(`chrom\tpos\tref\talt\tpval\taf\tn_samples\n1\t1\tA\tG\t0.001\t0.001\t${count}\n`));
    await expect(load(undefined, "min_maf=0.01")).rejects.toMatchObject({ status: 422, code: "source_invalid" });
  });

  it("keeps all-blank inferred columns textual after the first 100 sampled rows", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => `1\t${index + 1}\tA\tG\t0.001\t0.2\t${index === 100 ? "123" : ""}`);
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(["chrom\tpos\tref\talt\tpval\taf\tannotation", ...rows].join("\n") + "\n"));
    const result = (await load()).data as { unbinned_variants: Record<string, unknown>[] };
    expect(result.unbinned_variants.find(row => row.pos === 1)?.annotation).toBeNull();
    expect(result.unbinned_variants.find(row => row.pos === 101)?.annotation).toBe("123");
  });

  it.each([
    ["1", "not-a-number"], ["1", "1.5"], ["true", "yes"], ["1.5", "NaN"],
    ["1", "9007199254740993"],
  ])("rejects a late value incompatible with the sampled type: %s → %s", async (initial, late) => {
    const rows = Array.from({ length: 101 }, (_, index) => `1\t${index + 1}\tA\tG\t0.001\t0.2\t${index === 100 ? late : initial}`);
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(["chrom\tpos\tref\talt\tpval\taf\tannotation", ...rows].join("\n") + "\n"));
    await expect(load()).rejects.toMatchObject({ status: 422, code: "source_invalid" });
    expect(cache().entries.size).toBe(0);
    expect(cache("best-of.v2").entries.size).toBe(0);
  });

  it.each(["", '""', "   "])("rejects empty source alleles: %s", async allele => {
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(`chrom\tpos\tref\talt\tpval\taf\n1\t1\t${allele}\tG\t0.001\t0.2\n`));
    await expect(load()).rejects.toMatchObject({ status: 422, code: "source_invalid" });
  });

  it("rejects multiline quoted fields explicitly instead of parsing row fragments", async () => {
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync('chrom\tpos\tref\talt\tpval\taf\tannotation\n1\t1\tA\tG\t0.001\t0.2\t"first\nsecond"\n'));
    await expect(load()).rejects.toMatchObject({ status: 422, code: "source_invalid", message: "Multiline or unterminated quoted TSV fields are not supported." });
  });

  it("checks cancellation while tokenizing large quoted fields", async () => {
    const annotation = '"' + "A".repeat(150_000) + '"';
    await fs.writeFile(path.join(temporary, "best_of_pheno", "native"), gzipSync(`chrom\tpos\tref\talt\tpval\taf\tannotation\n1\t1\tA\tG\t0.001\t0.2\t${annotation}\n`));
    const pause = pauseAtSecondYield(), controller = new AbortController();
    const result = load(controller.signal);
    await pause.entered;
    controller.abort(new Error("quoted parse cancelled"));
    await expect(result).rejects.toThrow("quoted parse cancelled");
    pause.release();
    await vi.waitFor(() => expect(cache("best-of.v2").pending.size).toBe(0));
    expect(cache("best-of.v2").entries.size).toBe(0);
    expect(cache().entries.size).toBe(0);
  });

  it("preserves optional numeric association values in filtered output", async () => {
    const data = (await load()).data as { unbinned_variants: Record<string, unknown>[] };
    expect(data.unbinned_variants[0]).toMatchObject({ or: 1.2, imp_quality: 0.99, beta: -0.1 });
  });
});
