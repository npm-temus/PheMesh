import { describe, expect, it } from "vitest";

import { TOP_HITS_LIMIT, type Ancestry } from "@/lib/constants";
import { SAMPLE_ANCESTRIES, SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";
import { getCatalog, type PhewebSeries } from "@/lib/pheweb/catalog";
import {
  getAncestries, getCatalogCounts, getCategories, getCoverageRange, getRelatedTraits, getTopHits, getTraitSeries,
  getTraitTopLoci, searchPhenotypes, strongestSeries,
} from "@/lib/pheweb/queries";

/** One stratum's hits in catalog order, cut the way `slice` cuts: what `getTraitTopLoci` must return for it. */
function seriesTopLoci(trait: string, ancestry: Ancestry, limit: number) {
  return getCatalog().topHits
    .filter((hit) => hit.trait === trait && hit.ancestry === ancestry)
    .slice(0, Math.max(0, limit));
}

describe("release counts", () => {
  const counts = getCatalogCounts();

  it("counts traits and series separately", () => {
    expect(counts.traits).toBe(10);
    expect(counts.series).toBe(40);
  });

  it("counts the ancestries, All-mega included, not the series", () => {
    // Every phenotype is analysed in all four strata, which is why 10 traits make
    // 40 series: the landing page's tile must say 4, not 40.
    expect(counts.ancestries).toBe(4);
    expect(counts.ancestries).toBe(ANCESTRIES.length);
  });

  it("sums tested associations across every series", () => {
    // Independently measured by decompressing all 40 series files and counting
    // rows. That the qq summaries sum to the same figure is a real cross-check
    // on both, not a restatement.
    expect(getCatalog().series.reduce((sum, s) => sum + (s.numVariantsTested ?? 0), 0)).toBe(90_271_252);
  });
});

describe("searchPhenotypes", () => {
  it("lists every phenotype once, not once per ancestry", () => {
    const { rows, total } = searchPhenotypes({ limit: 25 });
    // 10 phenotypes make 40 series; the list shows the 10.
    expect(total).toBe(10);
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((r) => r.trait)).size).toBe(10);
  });

  it("pages without dropping or duplicating a row", () => {
    const pages = [1, 2, 3, 4].map((page) => searchPhenotypes({ limit: 4, page }).rows.map((r) => r.trait));
    expect(pages.map((traits) => traits.length)).toEqual([4, 4, 2, 0]);
    expect(new Set(pages.flat()).size).toBe(10);
  });

  it("shows each phenotype as exactly one of its series, the strongest", () => {
    for (const row of searchPhenotypes({}).rows) {
      const strata = getTraitSeries(row.trait);
      expect(strata, row.trait).toContain(row);
      for (const other of strata) {
        expect(other.best!.pval, `${row.trait}: ${other.ancestry} against ${row.ancestry}`).toBeGreaterThanOrEqual(row.best!.pval);
      }
    }
  });

  it("breaks HbA1c's exact tie toward the pooled All-mega", () => {
    // p is exactly 0 in All-mega AND in Bangladesh: the tie the ordering rule exists for.
    const strata = getTraitSeries("dlab27_hba1c_percent");
    expect(strata.find((s) => s.ancestry === "all-mega")?.best?.pval).toBe(0);
    expect(strata.find((s) => s.ancestry === "bangladesh")?.best?.pval).toBe(0);
    expect(searchPhenotypes({ q: "HbA1c" }).rows.map((r) => r.ancestry)).toEqual(["all-mega"]);
  });

  it("filters by category, counting phenotypes", () => {
    const { rows, total } = searchPhenotypes({ categories: ["Anthropometry"] });
    expect(total).toBe(9);
    for (const row of rows) expect(row.category).toBe("Anthropometry");
    expect(searchPhenotypes({ categories: ["Clinical Chemistry"] }).rows.map((r) => r.traitLabel)).toEqual(["HbA1c"]);
  });

  it("searches label, trait and the phenocode of ANY stratum", () => {
    expect(searchPhenotypes({ q: "HbA1c" }).total).toBe(1);
    // Bangladesh's own code, which the list used to match as a row of its own, finds the phenotype.
    expect(searchPhenotypes({ q: "B_fan31" }).rows.map((r) => r.trait)).toEqual(["fan31_bmi"]);
  });

  it("searches the domain too, and needs every word, in any order", () => {
    // What Enter sends on from the home search when a domain was typed: it must list the domain,
    // not "No phenotypes match".
    expect(searchPhenotypes({ q: "anthropometry" }).total).toBe(9);
    expect(searchPhenotypes({ q: "chemistry" }).total).toBe(1);
    expect(searchPhenotypes({ q: "anthropometry height" }).total).toBe(1);
    expect(searchPhenotypes({ q: "height anthropometry" }).total).toBe(1);
    expect(searchPhenotypes({ q: "chemistry height" }).total).toBe(0);
  });

  it("sorts by best p-value ascending, with no-result phenotypes last", () => {
    const { rows } = searchPhenotypes({ sortBy: "best_pval" });
    const pvals = rows.map((r) => r.best?.pval ?? Number.POSITIVE_INFINITY);
    for (let i = 1; i < pvals.length; i += 1) {
      expect(pvals[i]).toBeGreaterThanOrEqual(pvals[i - 1]);
    }
  });

  it("sorts by loci descending", () => {
    const { rows } = searchPhenotypes({ sortBy: "num_peaks" });
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i].numPeaks).toBeLessThanOrEqual(rows[i - 1].numPeaks);
    }
  });

  it("sorts by variants tested descending, and by name", () => {
    const tested = searchPhenotypes({ sortBy: "num_tested" }).rows.map((r) => r.numVariantsTested ?? 0);
    for (let i = 1; i < tested.length; i += 1) expect(tested[i]).toBeLessThanOrEqual(tested[i - 1]);
    const labels = searchPhenotypes({ sortBy: "trait" }).rows.map((r) => r.traitLabel);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  });
});

/* The real release cannot show what the ordering rule is for: All-mega is the strongest stratum of
   every one of its phenotypes. These hand in a catalog with the cases it lacks. */
function series(trait: string, ancestry: Ancestry, pval: number | null, extra: Partial<PhewebSeries> = {}): PhewebSeries {
  return {
    phenocode: ancestry === "all-mega" ? trait : `${ancestry.slice(0, 1).toUpperCase()}_${trait}`,
    trait, ancestry, traitLabel: trait.toUpperCase(), category: "Anthropometry",
    numPeaks: 0, secondaryNumPeaks: 0, gcLambdaAtHundredth: null, lambdaGC: null, numVariantsTested: 1_000,
    best: pval === null ? null : {
      variantId: "1:100:A:G", chrom: "1", pos: 100, ref: "A", alt: "G", rsids: [], nearestGenes: ["GENE"], pval,
    },
    bestEffect: null,
    ...extra,
  };
}

const catalogOf = (...phenotypes: PhewebSeries[][]) => ({
  byTrait: new Map<string, readonly PhewebSeries[]>(phenotypes.map((rows) => [rows[0].trait, rows])),
  ancestries: SAMPLE_ANCESTRIES,
});

describe("strongestSeries", () => {
  it("is the stratum with the lowest best p-value", () => {
    const rows = [series("t", "all-mega", 1e-20), series("t", "bangladesh", 1e-30), series("t", "pakistan", 1e-9)];
    expect(strongestSeries(rows, ANCESTRIES).ancestry).toBe("bangladesh");
  });

  it("breaks an exact tie toward the earlier ancestry, whatever order the data lists them in", () => {
    const tied = [series("t", "bangladesh", 0), series("t", "all-mega", 0), series("t", "srilanka", 0)];
    expect(strongestSeries(tied, ANCESTRIES).ancestry).toBe("all-mega");
    expect(strongestSeries([...tied].reverse(), ANCESTRIES).ancestry).toBe("all-mega");
    expect(strongestSeries([series("t", "srilanka", 1e-9), series("t", "pakistan", 1e-9)], ANCESTRIES).ancestry).toBe("pakistan");
  });

  it("ranks a stratum with no best locus last, and still names one when none has", () => {
    expect(strongestSeries([series("t", "all-mega", null), series("t", "pakistan", 0.5)], ANCESTRIES).ancestry).toBe("pakistan");
    expect(strongestSeries([series("t", "srilanka", null), series("t", "pakistan", null)], ANCESTRIES).ancestry).toBe("pakistan");
  });

  it("refuses an empty phenotype rather than inventing a row", () => {
    expect(() => strongestSeries([], ANCESTRIES)).toThrow(RangeError);
  });
});

describe("searchPhenotypes over a handmade catalog", () => {
  // Bangladesh beats the pooled stratum here, with far fewer loci and variants tested.
  const specific = [
    series("specific", "all-mega", 1e-20, { numPeaks: 30, numVariantsTested: 3_800_000 }),
    series("specific", "bangladesh", 1e-30, { numPeaks: 5, numVariantsTested: 2_400_000 }),
  ];
  const pooled = [series("pooled", "all-mega", 1e-12, { numPeaks: 7 }), series("pooled", "pakistan", 1e-9, { numPeaks: 1 })];
  // Its strongest stratum is Bangladesh's 5e-7, which is not genome-wide.
  const quiet = [series("quiet", "all-mega", 1e-6), series("quiet", "bangladesh", 5e-7)];
  // The pooled stratum finds nothing genome-wide; Pakistan alone does, and is the strongest.
  const late = [series("late", "all-mega", 1e-6), series("late", "pakistan", 1e-9, { numPeaks: 1 })];
  const empty = [series("empty", "all-mega", null, { category: null })];
  const catalog = catalogOf(specific, pooled, quiet, late, empty);

  it("lists each phenotype once, with the figures of its strongest stratum and no other", () => {
    const { rows, total } = searchPhenotypes({}, catalog);
    expect(total).toBe(5);
    const row = rows.find((r) => r.trait === "specific")!;
    // Bangladesh's, whole: not All-mega's 30 loci beside Bangladesh's p-value.
    expect(row).toBe(specific[1]);
    expect(row.numPeaks).toBe(5);
    expect(row.numVariantsTested).toBe(2_400_000);
  });

  it("orders by that series' p-value, and a phenotype with no locus comes last", () => {
    expect(searchPhenotypes({}, catalog).rows.map((r) => r.trait)).toEqual(["specific", "pooled", "late", "quiet", "empty"]);
  });

  it("judges 'significant only' on the series the row shows, not on the pooled stratum", () => {
    const { rows } = searchPhenotypes({ sigOnly: true }, catalog);
    // `late` is in: its All-mega has no locus, but the series its row shows (Pakistan) has one.
    expect(rows.map((r) => r.trait)).toEqual(["specific", "pooled", "late"]);
    for (const row of rows) expect(row.numPeaks).toBeGreaterThan(0);
  });

  it("needs a category to match, so a phenotype without one only appears unfiltered", () => {
    expect(searchPhenotypes({ categories: ["Anthropometry"] }, catalog).total).toBe(4);
    expect(searchPhenotypes({}, catalog).total).toBe(5);
  });

  it("finds a phenotype by the code of a stratum other than the one shown", () => {
    expect(searchPhenotypes({ q: "P_pooled" }, catalog).rows.map((r) => r.trait)).toEqual(["pooled"]);
    expect(searchPhenotypes({ q: "B_specific" }, catalog).rows.map((r) => r.trait)).toEqual(["specific"]);
    expect(searchPhenotypes({ q: "S_pooled" }, catalog).total).toBe(0);
  });

  it("breaks equal p-values on name, then trait id, so paging is stable", () => {
    const tied = catalogOf(
      [series("b_trait", "all-mega", 1e-9, { traitLabel: "Same" })],
      [series("a_trait", "all-mega", 1e-9, { traitLabel: "Same" })],
      [series("c_trait", "all-mega", 1e-9, { traitLabel: "Alpha" })],
    );
    expect(searchPhenotypes({}, tied).rows.map((r) => r.trait)).toEqual(["c_trait", "a_trait", "b_trait"]);
  });
});

describe("traits and top hits", () => {
  it("returns all four strata for a trait", () => {
    expect(getTraitSeries("dlab27_hba1c_percent")).toHaveLength(4);
    expect(getTraitSeries("not_a_trait")).toEqual([]);
  });

  it("reports that the top-hits cap truncates", () => {
    const { rows, total } = getTopHits(TOP_HITS_LIMIT);
    expect(total).toBe(1356);
    expect(rows).toHaveLength(TOP_HITS_LIMIT);
    expect(total).toBeGreaterThan(rows.length);
  });

  it("scopes loci to one series", () => {
    const loci = getTraitTopLoci("dlab27_hba1c_percent", 200).get("bangladesh") ?? [];
    expect(loci.length).toBeGreaterThan(0);
    for (const hit of loci) {
      expect(hit.trait).toBe("dlab27_hba1c_percent");
      expect(hit.ancestry).toBe("bangladesh");
    }
  });

  it("lists categories with the number of phenotypes in each, not series", () => {
    const cats = getCategories();
    expect(cats).toEqual([
      { category: "Anthropometry", count: 9 },
      { category: "Clinical Chemistry", count: 1 },
    ]);
    expect(cats.reduce((s, c) => s + c.count, 0)).toBe(getCatalogCounts().traits);
  });
});

describe("related phenotypes", () => {
  it("returns each other anthropometry trait once in the selected ancestry", () => {
    const rows = getRelatedTraits("fan31_bmi", "bangladesh");
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((row) => row.trait)).size).toBe(8);
    expect(rows.every((row) => row.trait !== "fan31_bmi" && row.ancestry === "bangladesh" && row.category === "Anthropometry")).toBe(true);
    expect(rows.map((row) => row.traitLabel).sort((a, b) => a.localeCompare(b))).toEqual([
      "Body Height", "Body Weight", "Fat Mass", "Hip circumference",
      "Muscle Mass", "Visceral Fat Mass", "Waist Circumference", "Waist Hip Ratio",
    ]);
  });

  it("omits singleton categories and unknown traits", () => {
    expect(getRelatedTraits("dlab27_hba1c_percent", "all-mega")).toEqual([]);
    expect(getRelatedTraits("NOT_A_TRAIT", "all-mega")).toEqual([]);
  });

  it("applies the limit after ranking the related traits", () => {
    const all = getRelatedTraits("fan31_bmi", "pakistan");
    expect(getRelatedTraits("fan31_bmi", "pakistan", 2)).toEqual(all.slice(0, 2));
    expect(getRelatedTraits("fan31_bmi", "pakistan", 0)).toEqual([]);
  });
});

describe("getTraitTopLoci", () => {
  const catalog = getCatalog();
  // Every trait the release names anywhere: the page asks about each of them.
  const traits = [...new Set([...catalog.series.map((row) => row.trait), ...catalog.topHits.map((hit) => hit.trait)])];

  it("has something to compare", () => {
    expect(traits.length).toBeGreaterThan(0);
    expect(catalog.topHits.length).toBeGreaterThan(0);
  });

  it("equals a per-stratum filter of the catalog's top hits for every (trait, ancestry), strata with no hits included", () => {
    for (const limit of [200, 3, 1, 0]) {
      for (const trait of traits) {
        const byAncestry = getTraitTopLoci(trait, limit);
        for (const ancestry of ANCESTRIES) {
          expect(byAncestry.get(ancestry) ?? [], `${trait}/${ancestry} @ ${limit}`).toEqual(seriesTopLoci(trait, ancestry, limit));
        }
      }
    }
  });

  it("treats a fractional, negative, NaN or unbounded limit the way slice does", () => {
    for (const limit of [2.5, 0.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      for (const trait of traits) {
        const byAncestry = getTraitTopLoci(trait, limit);
        for (const ancestry of ANCESTRIES) {
          expect(byAncestry.get(ancestry) ?? [], `${trait}/${ancestry} @ ${limit}`).toEqual(seriesTopLoci(trait, ancestry, limit));
        }
      }
    }
  });

  it("keys only the strata that have hits, and reaches every hit of the trait exactly once", () => {
    for (const trait of traits) {
      const byAncestry = getTraitTopLoci(trait, Number.POSITIVE_INFINITY);
      const hits = catalog.topHits.filter((hit) => hit.trait === trait);
      expect([...byAncestry.values()].flat(), trait).toHaveLength(hits.length);
      for (const [ancestry, list] of byAncestry) {
        expect(list.length, `${trait}/${ancestry}`).toBeGreaterThan(0);
        expect(list.every((hit) => hit.trait === trait && hit.ancestry === ancestry), `${trait}/${ancestry}`).toBe(true);
      }
    }
  });

  it("caps each stratum on its own, not the trait as a whole", () => {
    const sample = traits.find((trait) => getTraitTopLoci(trait, Number.POSITIVE_INFINITY).size >= 2);
    expect(sample, "a trait with hits in two strata").toBeDefined();
    const uncapped = getTraitTopLoci(sample!, Number.POSITIVE_INFINITY);
    const capped = getTraitTopLoci(sample!, 1);
    expect([...capped.keys()]).toEqual([...uncapped.keys()]);
    for (const [ancestry, list] of capped) expect(list, ancestry).toEqual([uncapped.get(ancestry)![0]]);
  });

  it("is empty for an unknown trait and for a limit of nothing", () => {
    expect(getTraitTopLoci("NOT_A_TRAIT", 200).size).toBe(0);
    expect(getTraitTopLoci(traits[0], 0).size).toBe(0);
  });

  it("hands back lists the caller owns, so editing one cannot change the next request", () => {
    const trait = traits.find((candidate) => getTraitTopLoci(candidate, 200).size > 0)!;
    const first = getTraitTopLoci(trait, 200);
    const [ancestry, list] = [...first][0];
    const before = [...list];
    list.length = 0;
    expect(getTraitTopLoci(trait, 200).get(ancestry)).toEqual(before);
    expect(seriesTopLoci(trait, ancestry, 200)).toEqual(before);
  });
});

describe("the release's ancestries and coverage", () => {
  it("names the four strata of the sample, in its order, through the lookup a server component uses", () => {
    const ancestries = getAncestries();
    expect(ancestries.ids).toEqual(ANCESTRIES);
    expect(ancestries.label("srilanka")).toBe("Sri Lanka");
    expect(ancestries.isPooled("all-mega")).toBe(true);
    expect(ancestries.cohorts.map((entry) => entry.id)).toEqual(["bangladesh", "pakistan", "srilanka"]);
  });

  it("measures how unevenly the strata cover the genome: the figures the About page has always quoted", () => {
    const range = getCoverageRange()!;
    expect(range.smallest).toEqual({ ancestry: "pakistan", variants: 1_326_984 });
    expect(range.largest).toEqual({ ancestry: "all-mega", variants: 3_817_368 });
    expect(range.fold).toBeCloseTo(2.877, 3);
  });
});
