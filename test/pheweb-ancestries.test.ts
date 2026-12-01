import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { FALLBACK_ANCESTRY_PALETTE } from "@/lib/ancestry";
import { catalogIsStale, getCatalog } from "@/lib/pheweb/catalog";
import { getPhewebPaths, releaseStamp } from "@/lib/pheweb/paths";
import { getAncestries, getAncestryInfos, searchPhenotypes, strongestSeries } from "@/lib/pheweb/queries";
import { GET as health } from "@/app/api/health/route";

/**
 * THE ANCESTRY SET BELONGS TO THE DATA.
 *
 * These build real catalogs from small scratch trees (no `data/` involved), because the
 * claim under test is exactly that: point the app at another release and its strata,
 * their order, labels, colours and pooled flag follow it, without a code change.
 *
 * Every catalog is pinned on `globalThis` for the life of the process, so each test
 * clears the pins and points `PHEWEB_DATA_DIR` at its own tree.
 */

const LEGACY_PATHS_PIN = Symbol.for("pheweb.data-paths");
const PATHS_PIN = Symbol.for("pheweb.data-paths.v2");
const PINS = [LEGACY_PATHS_PIN, PATHS_PIN, Symbol.for("pheweb.catalog.v2"), Symbol.for("pheweb.catalog.v3"), Symbol.for("pheweb.catalog.v4")];
const scope = globalThis as unknown as Record<symbol, unknown>;
const directories: string[] = [];
const originalDirectory = process.env.PHEWEB_DATA_DIR;

function unpin() {
  for (const key of PINS) delete scope[key];
}

interface Entry { code: string; ancestry: string; trait: string; label: string; category: string; pval: number | null }

/** Two traits per stratum, because a stratum's phenocode prefix is only recognised from two or more codes. */
function entriesFor(ancestries: Record<string, { prefix: string; pvals?: Record<string, number | null> }>): Entry[] {
  const entries: Entry[] = [];
  for (const [ancestry, { prefix, pvals = {} }] of Object.entries(ancestries)) {
    for (const [trait, label, category] of [["bmi", "Body mass index", "Anthropometry"], ["hba1c", "HbA1c", "Clinical chemistry"]] as const) {
      entries.push({ code: `${prefix}${trait}`, ancestry, trait, label, category, pval: pvals[trait] === undefined ? 1e-9 : pvals[trait] });
    }
  }
  return entries;
}

/** A tree `getCatalog` accepts: the five files `assertReadable` checks, and nothing else. */
function tree(entries: Entry[], sidecar?: unknown): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pheweb-release-"));
  directories.push(root);
  fs.mkdirSync(path.join(root, "release"));
  fs.writeFileSync(path.join(root, "pheno-list.json"), JSON.stringify(entries.map((e) => ({
    ancestry: e.ancestry, assoc_files: [`${e.code}.tsv.gz`], category: e.category, phenostring: e.label, phenocode: e.code,
  }))));
  fs.writeFileSync(path.join(root, "release", "phenotypes.json"), JSON.stringify(entries.map((e) => ({
    phenocode: e.code, ancestry: e.ancestry, category: e.category, phenostring: e.label,
    ...(e.pval === null ? {} : { pval: e.pval, chrom: "11", pos: 5226943, ref: "C", alt: "T", rsids: "", nearest_genes: "HBB" }),
    num_peaks: 1, secondary_num_peaks: 1, gc_lambda_hundred: 1,
  }))));
  fs.writeFileSync(path.join(root, "release", "top_hits.json"), "[]");
  fs.writeFileSync(path.join(root, "release", "matrix.tsv.gz"), "");
  fs.writeFileSync(path.join(root, "release", "matrix.tsv.gz.tbi"), "");
  if (sidecar !== undefined) fs.writeFileSync(path.join(root, "ancestries.json"), typeof sidecar === "string" ? sidecar : JSON.stringify(sidecar));
  return root;
}

function use(root: string) {
  unpin();
  process.env.PHEWEB_DATA_DIR = root;
}

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  unpin();
  if (originalDirectory === undefined) delete process.env.PHEWEB_DATA_DIR;
  else process.env.PHEWEB_DATA_DIR = originalDirectory;
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("a release with no ancestries.json", () => {
  it("preserves supplied participant counts from declarations and summaries without inventing a total", () => {
    const root = tree(entriesFor({ Chinese: { prefix: "" } }));
    const listFile = path.join(root, "pheno-list.json");
    const summaryFile = path.join(root, "release", "phenotypes.json");
    const list = JSON.parse(fs.readFileSync(listFile, "utf8"));
    const summaries = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
    Object.assign(list[0], { num_samples: 4321, num_cases: 0, num_controls: 4321 });
    Object.assign(summaries[0], { num_samples: 9999, num_cases: 9, num_controls: 9990 });
    Object.assign(summaries[1], { num_cases: 200, num_controls: 800 });
    fs.writeFileSync(listFile, JSON.stringify(list));
    fs.writeFileSync(summaryFile, JSON.stringify(summaries));
    use(root);
    expect(getCatalog().byTrait.get("bmi")?.[0]).toMatchObject({ numSamples: 4321, numCases: 0, numControls: 4321 });
    expect(getCatalog().byTrait.get("hba1c")?.[0]).toMatchObject({ numSamples: null, numCases: 200, numControls: 800 });
  });

  it("keeps invalid participant counts missing", () => {
    const root = tree(entriesFor({ Chinese: { prefix: "" } }));
    const file = path.join(root, "release", "phenotypes.json");
    const summaries = JSON.parse(fs.readFileSync(file, "utf8"));
    Object.assign(summaries[0], { num_samples: -1, num_cases: 1.5, num_controls: "100" });
    fs.writeFileSync(file, JSON.stringify(summaries));
    use(root);
    expect(getCatalog().byTrait.get("bmi")?.[0]).toMatchObject({ numSamples: null, numCases: null, numControls: null });
  });

  it("keeps shared-prefix traits grouped when one stratum only declares one phenotype", () => {
    const entries = entriesFor({ Trans: { prefix: "" }, Bangladesh: { prefix: "B_" } })
      .filter((entry) => entry.ancestry !== "Bangladesh" || entry.trait === "bmi")
      .map((entry) => ({
        ...entry,
        trait: `fan31_${entry.trait}`,
        code: `${entry.code.slice(0, -entry.trait.length)}fan31_${entry.trait}`,
      }));
    use(tree(entries));
    expect(getCatalog().traits.map((trait) => trait.trait).sort()).toEqual(["fan31_bmi", "fan31_hba1c"]);
    expect(getCatalog().byTrait.get("fan31_bmi")?.map((series) => series.ancestry)).toEqual(["bangladesh", "trans"]);
    expect(getCatalog().byTrait.get("fan31_hba1c")?.map((series) => series.ancestry)).toEqual(["trans"]);
  });

  it("takes its strata from pheno-list.json: the data's spelling as the label, a palette colour, none pooled, ordered by id", () => {
    use(tree(entriesFor({ Malay: { prefix: "M_" }, Chinese: { prefix: "" }, Indian: { prefix: "I_" } })));
    expect(getCatalog().ancestries).toEqual([
      { id: "chinese", label: "Chinese", color: FALLBACK_ANCESTRY_PALETTE[0], pooled: false },
      { id: "indian", label: "Indian", color: FALLBACK_ANCESTRY_PALETTE[1], pooled: false },
      { id: "malay", label: "Malay", color: FALLBACK_ANCESTRY_PALETTE[2], pooled: false },
    ]);
  });

  it("says that it treated every stratum as independent, because it cannot know that one pools the others", () => {
    use(tree(entriesFor({ Malay: { prefix: "M_" }, Trans: { prefix: "" } })));
    getCatalog();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/no ancestries\.json.*malay, trans.*not pooled/);
  });

  it("gives a trait its strata in registry order, whatever order pheno-list.json listed them in", () => {
    use(tree(entriesFor({ Trans: { prefix: "" }, Malay: { prefix: "M_" }, Chinese: { prefix: "C_" } })));
    const catalog = getCatalog();
    expect(catalog.traits.map((trait) => trait.ancestries)).toEqual([["chinese", "malay", "trans"], ["chinese", "malay", "trans"]]);
    expect(catalog.byTrait.get("bmi")!.map((series) => series.ancestry)).toEqual(["chinese", "malay", "trans"]);
    expect(getAncestries().ids).toEqual(["chinese", "malay", "trans"]);
  });
});

describe("a release with an ancestries.json", () => {
  const sidecar = {
    ancestries: [
      { id: "Trans", label: "Trans-ethnic", pooled: true, color: "#9467bd" },
      { id: "Chinese", color: "#2d5da1" },
      { id: "Malay" },
    ],
  };

  it("follows its order, labels, colours and pooled flag, and fills in what it leaves out", () => {
    use(tree(entriesFor({ Chinese: { prefix: "" }, Malay: { prefix: "M_" }, Trans: { prefix: "T_" } }), sidecar));
    expect(getCatalog().ancestries).toEqual([
      { id: "trans", label: "Trans-ethnic", color: "#9467bd", pooled: true },
      { id: "chinese", label: "Chinese", color: "#2d5da1", pooled: false },
      { id: "malay", label: "Malay", color: FALLBACK_ANCESTRY_PALETTE[0], pooled: false },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("breaks a p-value tie toward the stratum listed first, so the pooled one can be made to win it or lose it", () => {
    use(tree(entriesFor({ Chinese: { prefix: "" }, Malay: { prefix: "M_" }, Trans: { prefix: "T_" } }), sidecar));
    const order = getAncestries().ids;
    expect(order).toEqual(["trans", "chinese", "malay"]);
    const rows = getCatalog().byTrait.get("bmi")!;
    expect(strongestSeries(rows, order).ancestry).toBe("trans");
    expect(strongestSeries(rows, [...order].reverse()).ancestry).toBe("malay");
    // The phenotype list shows that same stratum for the phenotype.
    expect(searchPhenotypes({}, getCatalog()).rows.map((row) => row.ancestry)).toEqual(["trans", "trans"]);
  });

  it("builds, and shows a stratum it does not mention with the defaults: a fifth ancestry needs no code", () => {
    use(tree(entriesFor({
      Chinese: { prefix: "" }, Malay: { prefix: "M_" }, Trans: { prefix: "T_" }, Nepal: { prefix: "N_" },
    }), sidecar));
    const { ancestries } = getCatalog();
    expect(ancestries.map((a) => a.id)).toEqual(["trans", "chinese", "malay", "nepal"]);
    expect(ancestries[3]).toEqual({ id: "nepal", label: "Nepal", color: FALLBACK_ANCESTRY_PALETTE[1], pooled: false });
    expect(warn.mock.calls.map((call) => call[0]).join("\n")).toMatch(/does not describe nepal/);
  });

  it("ignores a declaration for a stratum the data does not have, and says so", () => {
    use(tree(entriesFor({ Chinese: { prefix: "" }, Malay: { prefix: "M_" } }), sidecar));
    expect(getCatalog().ancestries.map((a) => a.id)).toEqual(["chinese", "malay"]);
    expect(warn.mock.calls.map((call) => call[0]).join("\n")).toMatch(/describes trans, which pheno-list\.json does not declare/);
  });
});

describe("a release that cannot be read", () => {
  const unreadable = (build: () => string) => () => {
    use(build());
    return getCatalog();
  };

  it("refuses an ancestry name with nothing usable in it, naming the phenotype", () => {
    const entries = entriesFor({ Chinese: { prefix: "" } });
    entries[0].ancestry = "***";
    expect(unreadable(() => tree(entries))).toThrow(/not a usable name \("\*\*\*"\) for phenotype/);
  });

  it("refuses an ancestries.json that is not valid, as a release that is not readable", () => {
    for (const bad of ["{not json", JSON.stringify({ ancestries: [{ id: "Chinese", pool: true }] })]) {
      let error: unknown;
      try { unreadable(() => tree(entriesFor({ Chinese: { prefix: "" } }), bad))(); } catch (caught) { error = caught; }
      expect((error as { code?: string }).code, String(error)).toBe("NO_VALID_RELEASE");
      expect(String(error)).toMatch(/ancestries\.json/);
    }
  });

  it("refuses pheno-list.json and phenotypes.json disagreeing about a stratum, spelled however they spell it", () => {
    const root = tree(entriesFor({ Chinese: { prefix: "" }, Malay: { prefix: "M_" } }));
    const file = path.join(root, "release", "phenotypes.json");
    const summaries = JSON.parse(fs.readFileSync(file, "utf8")) as Array<{ ancestry: string }>;
    summaries[0].ancestry = "Malay";
    fs.writeFileSync(file, JSON.stringify(summaries));
    expect(unreadable(() => root)).toThrow(/Ancestry disagrees between pheno-list\.json \(chinese\) and phenotypes\.json \(malay\)/);
  });

  it("is no release at all for the layout, which must not fall over: it gets no strata", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "pheweb-empty-"));
    directories.push(empty);
    use(empty);
    expect(getAncestryInfos()).toEqual([]);
    expect(() => getAncestries()).toThrow(expect.objectContaining({ code: "NO_VALID_RELEASE" }));
  });
});

describe("keeping the catalog current", () => {
  it("ignores a pre-ancestry paths object retained by a hot-reloading dev server", () => {
    const root = tree(entriesFor({ Chinese: { prefix: "" }, Malay: { prefix: "M_" } }), {
      ancestries: [{ id: "Chinese", label: "Han Chinese" }],
    });
    use(root);
    const legacyPaths = { ...getPhewebPaths() };
    Reflect.deleteProperty(legacyPaths, "ancestries");
    unpin();
    scope[LEGACY_PATHS_PIN] = legacyPaths;

    expect(getPhewebPaths().ancestries).toBe(path.join(root, "ancestries.json"));
    expect(getCatalog().ancestries[0].label).toBe("Han Chinese");
  });

  it("moves when ancestries.json changes, though the release id does not: a label is not data", () => {
    const root = tree(entriesFor({ Chinese: { prefix: "" }, Malay: { prefix: "M_" } }), { ancestries: [{ id: "Chinese", color: "#2d5da1" }] });
    use(root);
    const built = getCatalog();
    expect(catalogIsStale()).toBe(false);
    const releaseId = releaseStamp();

    fs.writeFileSync(path.join(root, "ancestries.json"), JSON.stringify({ ancestries: [{ id: "Chinese", label: "Han Chinese", color: "#2d5da1" }] }));
    expect(catalogIsStale()).toBe(true);
    expect(releaseStamp()).toBe(releaseId);
    expect(built.releaseId).toBe(releaseId);
    expect(getCatalog()).toBe(built);
    expect(catalogIsStale()).toBe(true);
  });

  it("moves when ancestries.json appears or disappears", () => {
    const root = tree(entriesFor({ Chinese: { prefix: "" }, Malay: { prefix: "M_" } }));
    use(root);
    getCatalog();
    expect(catalogIsStale()).toBe(false);
    fs.writeFileSync(path.join(root, "ancestries.json"), JSON.stringify({ ancestries: [] }));
    expect(catalogIsStale()).toBe(true);
  });

  it("keeps health unready after an atomic release swap until the process pins are reset", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const entries = entriesFor({ Chinese: { prefix: "" } });
    const original = tree(entries);
    const replacement = tree(entries.map((entry) => ({ ...entry, label: `Updated ${entry.label}`, pval: 1e-20 })));
    for (const root of [original, replacement]) {
      const seriesDirectory = path.join(root, "release", "pheno_gz");
      fs.mkdirSync(seriesDirectory);
      // Readiness checks file presence without decoding association rows.
      fs.writeFileSync(path.join(seriesDirectory, `${entries[0].code}.gz`), "");
      fs.writeFileSync(path.join(seriesDirectory, `${entries[0].code}.gz.tbi`), "");
    }
    const mountDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "pheweb-mount-"));
    directories.push(mountDirectory);
    const active = path.join(mountDirectory, "active");
    fs.symlinkSync(original, active, "dir");
    use(active);
    const pinned = getCatalog();
    const initial = await health();
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ ok: true, ready: true });

    const next = path.join(mountDirectory, "next");
    fs.symlinkSync(replacement, next, "dir");
    fs.renameSync(next, active);
    expect(catalogIsStale()).toBe(true);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await health();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, ready: false, code: "no_valid_release" });
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Retry-After")).toBe("5");
      expect(getCatalog()).toBe(pinned);
      expect(catalogIsStale()).toBe(true);
    }

    unpin();
    const restarted = await health();
    expect(restarted.status).toBe(200);
    expect(await restarted.json()).toEqual({ ok: true, ready: true });
    expect(getCatalog().series[0]).toMatchObject({ traitLabel: "Updated Body mass index", best: { pval: 1e-20 } });
    expect(catalogIsStale()).toBe(false);
  });
});
