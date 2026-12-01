import { describe, expect, it } from "vitest";

import { slugifyAncestry } from "@/lib/ancestry";
import { SAMPLE_ANCESTRIES, SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";
import { type Ancestry } from "@/lib/constants";
import { getCatalog, phenocodeFor } from "@/lib/pheweb/catalog";
import {
  ancestriesByTrait,
  buildSeriesKeys,
  deriveAncestryPrefixes,
} from "@/lib/pheweb/phenocode";

/**
 * These run against the REAL `data/` tree, not a fixture.
 *
 * The parse they cover is the one thing in the read layer that can be wrong
 * without failing: a bad prefix rule yields traits with one stratum instead of
 * four, which renders as "only analysed in one population" rather than as a
 * bug. A synthetic fixture would encode whatever rule I wrote, so the assertions
 * below are pinned to the cohort's actual 40 phenocodes.
 */

describe("the source spelling of an ancestry", () => {
  it("maps the cohort's own spellings onto their ids", () => {
    expect(slugifyAncestry("All-mega")).toBe("all-mega");
    expect(slugifyAncestry("Bangladesh")).toBe("bangladesh");
    expect(slugifyAncestry("Pakistan")).toBe("pakistan");
    expect(slugifyAncestry("Srilanka")).toBe("srilanka");
  });

  it("keeps Srilanka as one word, because the data key is one word", () => {
    // "Sri Lanka" is the DISPLAY spelling and lives in the sample's ancestries.json. If this
    // ever returned "sri-lanka" the key would stop matching the source file.
    expect(slugifyAncestry("Srilanka")).toBe("srilanka");
    expect(ANCESTRIES).toContain("srilanka");
  });

  it("accepts a spelling the sample has never had: which strata exist is the data's to say", () => {
    expect(slugifyAncestry("chinese")).toBe("chinese");
    expect(slugifyAncestry("Trans-ethnic")).toBe("trans-ethnic");
  });

  it("has no id for a name with nothing usable in it, rather than guessing", () => {
    expect(slugifyAncestry("")).toBeNull();
    expect(slugifyAncestry(undefined)).toBeNull();
    expect(slugifyAncestry(42)).toBeNull();
  });
});

describe("deriveAncestryPrefixes", () => {
  it("finds the single-letter prefix per stratum and none for the pooled one", () => {
    const prefixes = deriveAncestryPrefixes([
      { phenocode: "dlab27_hba1c_percent", ancestry: "all-mega" },
      { phenocode: "fan31_bmi", ancestry: "all-mega" },
      { phenocode: "B_dlab27_hba1c_percent", ancestry: "bangladesh" },
      { phenocode: "B_fan31_bmi", ancestry: "bangladesh" },
    ]);
    expect(prefixes.get("all-mega")).toBe("");
    expect(prefixes.get("bangladesh")).toBe("B_");
  });

  it("refuses a common prefix that is not <letter>_", () => {
    // Two traits that merely share a token must not have it stripped.
    const prefixes = deriveAncestryPrefixes([
      { phenocode: "fan31_bmi", ancestry: "all-mega" },
      { phenocode: "fan32_whr", ancestry: "all-mega" },
    ]);
    expect(prefixes.get("all-mega")).toBe("");
  });
});

describe("buildSeriesKeys", () => {
  it("throws when one (trait, ancestry) pair resolves twice", () => {
    expect(() =>
      buildSeriesKeys([
        { phenocode: "B_bmi", ancestry: "bangladesh" },
        { phenocode: "B_bmi", ancestry: "bangladesh" },
      ]),
    ).toThrow(/resolves from two phenocodes/);
  });

  it("does NOT split a phenotype with a naive leading-token regex", () => {
    // A naive /^[^_]+_/ regex would turn these into distinct traits
    // "hba1c_percent" and "dlab27_hba1c_percent".
    const keys = buildSeriesKeys([
      { phenocode: "dlab27_hba1c_percent", ancestry: "all-mega" },
      { phenocode: "fan31_bmi", ancestry: "all-mega" },
      { phenocode: "B_dlab27_hba1c_percent", ancestry: "bangladesh" },
      { phenocode: "B_fan31_bmi", ancestry: "bangladesh" },
    ]);
    const hba1c = keys.filter((k) => k.trait === "dlab27_hba1c_percent");
    expect(hba1c.map((k) => k.ancestry).sort()).toEqual(["all-mega", "bangladesh"]);
  });
});

describe("the real data/ tree", () => {
  const catalog = getCatalog();

  it("presents its four strata as the sample's ancestries.json says, in its order", () => {
    // `SAMPLE_ANCESTRIES` is what every unit test of the UI imitates, so this is what keeps it honest:
    // if the file in the data tree and the fixture drift apart, the UI tests describe a release that is not this one.
    expect(catalog.ancestries).toEqual(SAMPLE_ANCESTRIES);
  });

  it("resolves 40 series into 10 traits x 4 ancestries", () => {
    expect(catalog.series).toHaveLength(40);
    expect(catalog.traits).toHaveLength(10);
  });

  it("gives every trait all four strata", () => {
    for (const trait of catalog.traits) {
      expect(trait.ancestries, `${trait.trait} strata`).toEqual([...ANCESTRIES]);
    }
  });

  it("balances series across strata", () => {
    const counts = new Map<Ancestry, number>();
    for (const s of catalog.series) counts.set(s.ancestry, (counts.get(s.ancestry) ?? 0) + 1);
    for (const ancestry of ANCESTRIES) expect(counts.get(ancestry)).toBe(10);
  });

  it("names the files that actually exist on disk", () => {
    expect(phenocodeFor("dlab27_hba1c_percent", "all-mega")).toBe("dlab27_hba1c_percent");
    expect(phenocodeFor("dlab27_hba1c_percent", "bangladesh")).toBe("B_dlab27_hba1c_percent");
    expect(phenocodeFor("dlab27_hba1c_percent", "pakistan")).toBe("P_dlab27_hba1c_percent");
    expect(phenocodeFor("dlab27_hba1c_percent", "srilanka")).toBe("S_dlab27_hba1c_percent");
  });

  it("carries a best locus with a canonical variant id for every series", () => {
    for (const s of catalog.series) {
      expect(s.best, `${s.phenocode} best`).not.toBeNull();
      expect(s.best!.variantId).toMatch(/^[0-9XYMT]+:[0-9]+:[A-Z]+:[A-Z]+$/);
    }
  });

  it("resolves every top hit to a stratum", () => {
    expect(catalog.topHits.length).toBeGreaterThan(1000);
    for (const hit of catalog.topHits) {
      expect(ANCESTRIES).toContain(hit.ancestry);
      expect(catalog.byTrait.has(hit.trait)).toBe(true);
    }
  });

  it("orders top hits by p-value", () => {
    for (let i = 1; i < catalog.topHits.length; i += 1) {
      expect(catalog.topHits[i].pval).toBeGreaterThanOrEqual(catalog.topHits[i - 1].pval);
    }
  });

  it("splits comma-joined nearest_genes rather than emitting one dead link", () => {
    const multi = catalog.topHits.filter((h) => h.nearestGenes.length > 1);
    expect(multi.length).toBeGreaterThan(0);
    for (const hit of multi) {
      for (const gene of hit.nearestGenes) expect(gene).not.toContain(",");
    }
  });

  it("reads per-series row counts and median lambda from the qq summaries", () => {
    for (const s of catalog.series) {
      expect(s.numVariantsTested, `${s.phenocode} count`).not.toBeNull();
      expect(s.numVariantsTested!).toBeGreaterThan(1_000_000);
      expect(s.lambdaGC, `${s.phenocode} lambda`).not.toBeNull();
    }
    const hba1c = catalog.byPhenocode.get("B_dlab27_hba1c_percent")!;
    // Both independently measured: `gzcat ... | wc -l` and a full scan.
    expect(hba1c.numVariantsTested).toBe(2413070);
    expect(hba1c.lambdaGC).toBeCloseTo(0.95413, 5);
  });

  it("keeps the median lambda distinct from the 0.01-quantile one", () => {
    const hba1c = catalog.byPhenocode.get("B_dlab27_hba1c_percent")!;
    expect(hba1c.lambdaGC).toBeCloseTo(0.95413, 5);
    expect(hba1c.gcLambdaAtHundredth).toBeCloseTo(1.0344, 4);
    expect(hba1c.lambdaGC).not.toBeCloseTo(hba1c.gcLambdaAtHundredth!, 2);
  });

  it("keeps gc_lambda_hundred out of the lambda slot", () => {
    // It is lambda at the 0.01 quantile, not the median. The field is carried
    // as provenance under a name that says so.
    const s = catalog.byPhenocode.get("B_dlab27_hba1c_percent");
    expect(s?.gcLambdaAtHundredth).toBeCloseTo(1.0344, 4);
  });
});

describe("ancestriesByTrait", () => {
  it("returns strata in the order it is given, not insertion order", () => {
    const keys = [
      { phenocode: "S_x", trait: "x", ancestry: "srilanka" },
      { phenocode: "x", trait: "x", ancestry: "all-mega" },
      { phenocode: "P_x", trait: "x", ancestry: "pakistan" },
    ];
    expect(ancestriesByTrait(keys, ANCESTRIES).get("x")).toEqual(["all-mega", "pakistan", "srilanka"]);
    expect(ancestriesByTrait(keys, ["srilanka", "pakistan", "all-mega"]).get("x")).toEqual(["srilanka", "pakistan", "all-mega"]);
  });
});
