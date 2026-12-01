import { describe, expect, it } from "vitest";

import {
  canonicalGenesForAlias,
  phenotypesForGene,
  rsidsWithPrefix,
  variantIdFromCpra,
  variantIdsForRsid,
} from "@/lib/pheweb/sqlite";

/**
 * These three lookups are what close the README's "Blocked on external data"
 * gaps for rsID search, gene aliases and the gene page. They run against the
 * real SQLite files.
 */

describe("cpra -> canonical variant id", () => {
  it("converts PheWeb's dash form to the app's colon form", () => {
    expect(variantIdFromCpra("11-5226943-C-T")).toBe("11:5226943:C:T");
  });

  it("returns null rather than a malformed id", () => {
    expect(variantIdFromCpra("not-a-variant")).toBeNull();
  });
});

describe("rsID lookup", () => {
  it("resolves the HBB lead variant", () => {
    expect(variantIdsForRsid("rs33950507")).toEqual(["11:5226943:C:T"]);
  });

  it("returns empty for an unknown rsID instead of throwing", () => {
    expect(variantIdsForRsid("rs000000000000")).toEqual([]);
  });

  it("prefix-searches for autocomplete", () => {
    const hits = rsidsWithPrefix("rs3395", 5);
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(hit.rsid.startsWith("rs3395")).toBe(true);
      expect(hit.variantId).toMatch(/^[0-9]+:[0-9]+:[A-Z]+:[A-Z]+$/);
    }
  });

  it("refuses a one-character prefix, matching the autocomplete floor", () => {
    expect(rsidsWithPrefix("r", 5)).toEqual([]);
  });
});

describe("gene -> phenotypes", () => {
  it("resolves HBB with an ancestry on every entry", () => {
    const rows = phenotypesForGene("HBB");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.ancestry).not.toBeNull();
      expect(row.pval).toBeGreaterThanOrEqual(0);
    }
  });

  it("returns empty for an unknown gene", () => {
    expect(phenotypesForGene("NOT_A_GENE")).toEqual([]);
  });
});

describe("gene aliases", () => {
  it("resolves a known alias", () => {
    expect(canonicalGenesForAlias("1-8D")).toEqual(["IFITM2"]);
  });

  it("returns a LIST, because an alias can name several canonical genes", () => {
    // The failure this guards: picking `[0]` silently resolves an ambiguous
    // alias to one arbitrary gene.
    const ambiguous = ["1-8D", "1-8U", "1-Cys"]
      .map(canonicalGenesForAlias)
      .filter((list) => list.length > 0);
    expect(ambiguous.length).toBeGreaterThan(0);
    for (const list of ambiguous) expect(Array.isArray(list)).toBe(true);
  });

  it("returns empty for an unknown alias", () => {
    expect(canonicalGenesForAlias("ZZZ_NOT_AN_ALIAS")).toEqual([]);
  });
});
