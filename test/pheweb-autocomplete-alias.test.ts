import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const fixture = vi.hoisted(() => ({
  genesBed: "", geneAliases: "", cprasRsids: "", bestPhenosByGene: "",
}));
vi.mock("@/lib/pheweb/paths", () => ({ getPhewebPaths: () => fixture }));
vi.mock("@/lib/pheweb/catalog", () => ({
  getCatalog: () => ({ traits: [], categories: new Map(), topHits: [], byTrait: new Map(), ancestries: [] }),
}));

import { searchAutocomplete } from "@/lib/pheweb/autocomplete";
import { resolveGene } from "@/lib/pheweb/genes";
import {
  canonicalGenesForAlias,
  closeSqliteHandles,
  phenotypesForGene,
  rsidsWithPrefix,
  variantIdsForRsid,
} from "@/lib/pheweb/sqlite";

let directory: string;
beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "pheweb-alias-search-"));
  fixture.genesBed = path.join(directory, "genes.bed");
  fixture.geneAliases = path.join(directory, "aliases.sqlite3");
  fixture.cprasRsids = path.join(directory, "rsids.sqlite3");
  fixture.bestPhenosByGene = path.join(directory, "genes.sqlite3");
  await fs.writeFile(fixture.genesBed,
    "11\t100\t200\tIFITM2\tENSG1\n1\t300\t400\tPRDX6\tENSG2\n");
  const aliases = new DatabaseSync(fixture.geneAliases);
  aliases.exec("CREATE TABLE gene_aliases (alias TEXT PRIMARY KEY, canonicals_comma TEXT)");
  const insert = aliases.prepare("INSERT INTO gene_aliases VALUES (?, ?)");
  insert.run("1-8D", "IFITM2");
  insert.run("1-Cys", "PRDX6");
  aliases.close();
  const rsids = new DatabaseSync(fixture.cprasRsids);
  rsids.exec("CREATE TABLE cpras_rsids (rsid TEXT, cpra TEXT)");
  rsids.prepare("INSERT INTO cpras_rsids VALUES (?, ?)").run("rs123", "11-150-A-G");
  rsids.close();
  const genes = new DatabaseSync(fixture.bestPhenosByGene);
  genes.exec("CREATE TABLE best_phenos_for_each_gene (gene TEXT PRIMARY KEY, json TEXT)");
  genes.prepare("INSERT INTO best_phenos_for_each_gene VALUES (?, ?)").run(
    "IFITM2",
    JSON.stringify([
      null,
      "bad-primitive",
      ["bad-array"],
      { phenocode: "sentinel_missing", ancestry: "all-mega", pval: -1 },
      { phenocode: "over_one", ancestry: "all-mega", pval: 1.5 },
      { phenocode: "valid_hit", ancestry: "all-mega", pval: 1e-9, beta: 0.2 },
    ]),
  );
  genes.prepare("INSERT INTO best_phenos_for_each_gene VALUES (?, ?)").run(
    "PRDX6",
    JSON.stringify([null, { phenocode: "sentinel_only", ancestry: "all-mega", pval: -1 }]),
  );
  genes.close();
});

afterAll(async () => {
  closeSqliteHandles();
  Reflect.deleteProperty(globalThis, Symbol.for("pheweb.genes"));
  await fs.rm(directory, { recursive: true, force: true });
});

describe("case-sensitive gene aliases through autocomplete", () => {
  it.each([
    ["1-8D", "IFITM2"],
    ["1-Cys", "PRDX6"],
  ])("preserves %s for the same alias resolution as the gene page", (alias, canonical) => {
    expect(resolveGene(alias)?.gene.name).toBe(canonical);
    const expected = [{ kind: "gene", value: canonical, label: canonical, extra: `alias of ${alias}` }];
    expect(searchAutocomplete(alias, 10, "gene", "GRCh38")).toEqual(expected);
    expect(searchAutocomplete(alias, 10, undefined, "GRCh38")).toEqual(expected);
  });

  it("continues to find canonical symbols regardless of query case", () => {
    for (const query of ["ifitm2", "IFITM2", "IfItM2"]) {
      expect(searchAutocomplete(query, 10, "gene", "GRCh38")[0]).toMatchObject({ kind: "gene", value: "IFITM2" });
    }
  });

  it("opens optional SQLite DBs lazily and independently without 500ing unrelated lookups when one is absent", () => {
    expect(searchAutocomplete("IFITM2", Number.NaN, "gene", "GRCh38")[0]).toMatchObject({ kind: "gene", value: "IFITM2" });
    expect(rsidsWithPrefix("rs", Number.NaN)).toEqual([]);
    expect(rsidsWithPrefix("rs", 0)).toEqual([]);

    closeSqliteHandles();
    const savedGenes = fixture.bestPhenosByGene;
    const savedAliases = fixture.geneAliases;
    const savedRsids = fixture.cprasRsids;
    try {
      // Missing best-phenos-by-gene.sqlite3 must not break alias resolution or rsID autocomplete.
      fixture.bestPhenosByGene = path.join(directory, "missing-genes.sqlite3");
      expect(resolveGene("1-8D")?.gene.name).toBe("IFITM2");
      expect(rsidsWithPrefix("rs12", 5)).toEqual([{ rsid: "rs123", variantId: "11:150:A:G" }]);
      expect(() => phenotypesForGene("IFITM2")).toThrow(expect.objectContaining({ code: "NO_VALID_RELEASE" }));

      // Missing optional aliases or rsids DBs degrade gracefully to [] instead of throwing.
      fixture.geneAliases = path.join(directory, "missing-aliases.sqlite3");
      fixture.cprasRsids = path.join(directory, "missing-rsids.sqlite3");
      expect(canonicalGenesForAlias("1-8D")).toEqual([]);
      expect(resolveGene("1-8D")).toBeNull();
      expect(variantIdsForRsid("rs123")).toEqual([]);
      expect(rsidsWithPrefix("rs12", 5)).toEqual([]);
      expect(searchAutocomplete("rs123", 10, "variant", "GRCh38")).toEqual([]);
    } finally {
      fixture.bestPhenosByGene = savedGenes;
      fixture.geneAliases = savedAliases;
      fixture.cprasRsids = savedRsids;
      closeSqliteHandles();
    }
  });

  it("invalidates SQLite handles when a database file changes on disk and cleans up corrupt opens", async () => {
    closeSqliteHandles();
    const swapped = path.join(directory, "swapped-aliases.sqlite3");
    const db1 = new DatabaseSync(swapped);
    db1.exec("CREATE TABLE gene_aliases (alias TEXT PRIMARY KEY, canonicals_comma TEXT)");
    db1.prepare("INSERT INTO gene_aliases VALUES (?, ?)").run("SWAP1", "IFITM2");
    db1.close();

    const savedAliases = fixture.geneAliases;
    fixture.geneAliases = swapped;
    try {
      expect(canonicalGenesForAlias("SWAP1")).toEqual(["IFITM2"]);

      // Replace file on disk; stat fingerprint invalidates the cached handle.
      await fs.unlink(swapped);
      const db2 = new DatabaseSync(swapped);
      db2.exec("CREATE TABLE gene_aliases (alias TEXT PRIMARY KEY, canonicals_comma TEXT)");
      db2.prepare("INSERT INTO gene_aliases VALUES (?, ?)").run("SWAP1", "PRDX6");
      db2.close();
      expect(canonicalGenesForAlias("SWAP1")).toEqual(["PRDX6"]);

      // Corrupt file cleans up the slot handle rather than leaving a poisoned handle pinned.
      await fs.writeFile(swapped, "not a sqlite file");
      expect(() => canonicalGenesForAlias("SWAP1")).toThrow();
      expect(Reflect.get(globalThis, Symbol.for("pheweb.sqlite"))).toBeUndefined();
    } finally {
      fixture.geneAliases = savedAliases;
      closeSqliteHandles();
      await fs.rm(swapped, { force: true });
    }
  });

  it("ignores non-object JSON entries and out-of-range p-values in phenotypesForGene", () => {
    const rows = phenotypesForGene("IFITM2");
    expect(rows).toEqual([
      {
        phenocode: "valid_hit",
        ancestry: "all-mega",
        traitLabel: null,
        category: null,
        pval: 1e-9,
        beta: 0.2,
        se: null,
        af: null,
      },
    ]);
  });
});
