import { describe, expect, it } from "vitest";

import { parseLocusQuery } from "@/lib/genomics/locus-query";
import { parseRegionLoose, spanOf } from "@/lib/genomics/region-window";
import { CHROM_LENGTHS, MAX_REGION_SPAN, type Ancestry } from "@/lib/constants";
import { SAMPLE_ANCESTRIES, SAMPLE_ANCESTRY_IDS as ANCESTRIES } from "@/lib/ancestry-fixtures";

import type { PhewebSeries, PhewebTopHit, PhewebTrait } from "./catalog";
import {
  LOCUS_ROW_LIMIT, domainHref, domainSuggestions, locusSuggestions, type SuggestionCatalog,
} from "./href-suggestions";

/* The catalog is handed in, so a few rows stand in for the real one. The numbers are
   the cohort's own: the SLC24A5 window (chr15:48.0-48.3 Mb) has eight phenotypes with a
   hit, and BMI's strongest there is in Bangladesh, not in the pooled stratum. */

const trait = (id: string, label: string, category: string | null = "Anthropometry"): PhewebTrait =>
  ({ trait: id, traitLabel: label, category, ancestries: ANCESTRIES });

function hit(
  t: PhewebTrait, ancestry: Ancestry, chrom: string, pos: number, pval: number, genes: string[] = ["SLC24A5"],
): PhewebTopHit {
  return {
    variantId: `${chrom}:${pos}:A:G`, chrom, pos, ref: "A", alt: "G", rsids: [], nearestGenes: genes, pval,
    phenocode: ancestry === "all-mega" ? t.trait : `B_${t.trait}`, trait: t.trait, ancestry,
    traitLabel: t.traitLabel, category: t.category, beta: 0.1, se: 0.01, af: 0.3, maf: 0.3, numSignificantInPeak: 1,
  };
}

function series(t: PhewebTrait, ancestry: Ancestry, bestP: number | null): PhewebSeries {
  return {
    phenocode: ancestry === "all-mega" ? t.trait : `B_${t.trait}`, trait: t.trait, ancestry, traitLabel: t.traitLabel,
    category: t.category, numPeaks: 1, secondaryNumPeaks: 1, gcLambdaAtHundredth: 1, lambdaGC: 1, numVariantsTested: 1,
    best: bestP === null ? null : {
      variantId: "1:1:A:G", chrom: "1", pos: 1, ref: "A", alt: "G", rsids: [], nearestGenes: [], pval: bestP,
    },
    bestEffect: null,
  };
}

/** `bestP` is each phenotype's strongest p anywhere, for the no-hit fallback. */
function catalogOf(
  traits: PhewebTrait[], hits: PhewebTopHit[], bestP: Record<string, [Ancestry, number]> = {},
): SuggestionCatalog {
  const byTrait = new Map(traits.map((t) => [
    t.trait,
    ANCESTRIES.map((ancestry) => series(t, ancestry, bestP[t.trait]?.[0] === ancestry ? bestP[t.trait][1] : null)),
  ]));
  const categories = new Map<string, number>();
  for (const t of traits) if (t.category) categories.set(t.category, (categories.get(t.category) ?? 0) + ANCESTRIES.length);
  return {
    traits,
    topHits: [...hits].sort((a, b) => a.pval - b.pval),
    byTrait,
    categories,
    ancestries: SAMPLE_ANCESTRIES,
  };
}

const weight = trait("fan21_weight_value", "Body Weight");
const hip = trait("fan14_hip_value", "Hip circumference");
const bmi = trait("fan31_bmi", "BMI");
const waist = trait("fan15_waist_value", "Waist Circumference");
const height = trait("fan8_height_value", "Body Height");
const fat = trait("fan23_fat_composition_value", "Fat Mass");
const visceral = trait("fan24_visceral_fat_value", "Visceral Fat Mass");
const hba1c = trait("dlab27_hba1c_percent", "HbA1c", "Clinical Chemistry");
const eight = [weight, hip, bmi, waist, height, fat, visceral, trait("fan32_whr", "Waist Hip Ratio")];

const SLC24A5 = 48_134_287;
const slc24a5Hits = [
  hit(weight, "all-mega", "15", SLC24A5, 4.2e-26),
  hit(hip, "all-mega", "15", SLC24A5, 4.2e-17),
  hit(bmi, "bangladesh", "15", SLC24A5, 5.1e-17),
  hit(bmi, "all-mega", "15", SLC24A5, 1e-9), // weaker than the same phenotype's Bangladesh hit
  hit(waist, "bangladesh", "15", SLC24A5, 2.5e-16),
  hit(height, "all-mega", "15", SLC24A5, 4e-16),
  hit(fat, "bangladesh", "15", SLC24A5, 9.1e-13),
  hit(visceral, "bangladesh", "15", SLC24A5, 1.9e-12),
  hit(weight, "all-mega", "15", 49_500_000, 1e-30), // outside the window, however strong
  hit(hba1c, "all-mega", "11", 5_226_943, 0, ["HBB"]),
];
const catalog = catalogOf([...eight, hba1c], slc24a5Hits, {
  [hba1c.trait]: ["all-mega", 0],
  [weight.trait]: ["all-mega", 1e-30],
});

const locus = (text: string) => {
  const parsed = parseLocusQuery(text, "GRCh38");
  if (parsed === null) throw new Error(`not a locus: ${text}`);
  return parsed;
};
const WINDOW = "chr15:48.0-48.3Mb";

/** The window a row's href opens, read back the way the region page reads it. */
function windowOf(href: string) {
  const segment = decodeURIComponent(href.split("?")[0].split("/")[3]);
  const window = parseRegionLoose(segment);
  if (window === null) throw new Error(`the region page would 404 ${href}`);
  return window;
}
const paramsOf = (href: string) => new URLSearchParams(href.split("?")[1]);

describe("locusSuggestions", () => {
  it("lists the phenotypes with a hit in the window, strongest first, capped", () => {
    const rows = locusSuggestions(catalog, locus(WINDOW), 10, "GRCh38");
    expect(rows).toHaveLength(LOCUS_ROW_LIMIT);
    expect(rows.map((row) => row.label)).toEqual(["Body Weight", "Hip circumference", "BMI", "Waist Circumference", "Body Height"]);
    expect(rows.every((row) => row.kind === "locus")).toBe(true);
  });

  it("opens each row in the stratum of its own hit, with that variant selected", () => {
    const rows = locusSuggestions(catalog, locus(WINDOW), 10, "GRCh38");
    const bmiRow = rows.find((row) => row.label === "BMI")!;
    expect(bmiRow.href!.startsWith("/region/fan31_bmi/")).toBe(true);
    expect(paramsOf(bmiRow.href!).get("ancestry")).toBe("bangladesh");
    expect(paramsOf(bmiRow.href!).get("focus")).toBe(`15:${SLC24A5}:A:G`);
    expect(paramsOf(rows[0].href!).get("ancestry")).toBe("all-mega");
  });

  it("opens the window that was typed, and says where, how strong and near what", () => {
    const [first] = locusSuggestions(catalog, locus(WINDOW), 10, "GRCh38");
    expect(windowOf(first.href!)).toEqual({ chrom: "15", start: 48_000_000, end: 48_300_000 });
    expect(first.extra).toBe("chr15:48,000,000-48,300,000 · p 4.2e-26 (All-mega) · SLC24A5");
    expect(first.value).toBe("fan21_weight_value|15:48000000-48300000");
  });

  it("honours a smaller limit, and never exceeds the row cap", () => {
    expect(locusSuggestions(catalog, locus(WINDOW), 1, "GRCh38")).toHaveLength(1);
    expect(locusSuggestions(catalog, locus(WINDOW), 3, "GRCh38")).toHaveLength(3);
    expect(locusSuggestions(catalog, locus(WINDOW), 25, "GRCh38")).toHaveLength(LOCUS_ROW_LIMIT);
  });

  it("narrows to the phenotypes named by the words", () => {
    expect(locusSuggestions(catalog, locus(`weight ${WINDOW}`), 10, "GRCh38").map((row) => row.label)).toEqual(["Body Weight"]);
    // A domain is a name too: every anthropometric phenotype, but not HbA1c.
    const domain = locusSuggestions(catalog, locus(`${WINDOW} anthropometry`), 25, "GRCh38");
    expect(domain).toHaveLength(LOCUS_ROW_LIMIT);
    expect(domain.some((row) => row.label === "HbA1c")).toBe(false);
    // Every word, in any order.
    expect(locusSuggestions(catalog, locus(`hip circumference ${WINDOW}`), 10, "GRCh38").map((row) => row.label)).toEqual(["Hip circumference"]);
  });

  it("offers nothing when the words match no phenotype", () => {
    expect(locusSuggestions(catalog, locus(`unicorn ${WINDOW}`), 10, "GRCh38")).toEqual([]);
  });

  it("reads a single position as a window of +-200 kb around it", () => {
    const rows = locusSuggestions(catalog, locus(`chr15:${SLC24A5}`), 10, "GRCh38");
    expect(rows.length).toBeGreaterThan(0);
    expect(windowOf(rows[0].href!)).toEqual({ chrom: "15", start: SLC24A5 - 200_000, end: SLC24A5 + 200_000 });
    expect(rows[0].extra).toContain("chr15:48,134,287 ± 200 kb");
    // 150 kb away is inside it, 250 kb is not.
    const near = catalogOf([bmi], [hit(bmi, "all-mega", "15", SLC24A5 + 150_000, 1e-8)]);
    const far = catalogOf([bmi], [hit(bmi, "all-mega", "15", SLC24A5 + 250_000, 1e-8)], { [bmi.trait]: ["all-mega", 1e-8] });
    expect(locusSuggestions(near, locus(`chr15:${SLC24A5}`), 10, "GRCh38")[0].extra).toContain("1e-8");
    expect(locusSuggestions(far, locus(`chr15:${SLC24A5}`), 10, "GRCh38")[0].extra).toContain("no top hit");
  });

  it("does not leave a window to the hits of another chromosome", () => {
    const rows = locusSuggestions(catalog, locus("chr11:5.1-5.4Mb"), 10, "GRCh38");
    expect(rows.map((row) => row.label)).toEqual(["HbA1c"]);
  });

  it("says p = 0 is below the floor instead of printing zero", () => {
    const [row] = locusSuggestions(catalog, locus("chr11:5.1-5.4Mb"), 10, "GRCh38");
    expect(row.extra).toBe("chr11:5,100,000-5,400,000 · p < 1e-308 (All-mega) · HBB");
  });

  describe("with no hit in the window", () => {
    it("falls back to the phenotype with the strongest signal anywhere, in that series' ancestry, and says so", () => {
      const rows = locusSuggestions(catalog, locus("chr16:53.6-54.2Mb"), 10, "GRCh38");
      expect(rows).toHaveLength(1);
      // HbA1c (p = 0) beats Body Weight (1e-30).
      expect(rows[0].label).toBe("HbA1c");
      expect(paramsOf(rows[0].href!).get("ancestry")).toBe("all-mega");
      expect(paramsOf(rows[0].href!).has("focus")).toBe(false);
      expect(rows[0].extra).toContain("no top hit in this window");
    });

    it("keeps the words in force", () => {
      const rows = locusSuggestions(catalog, locus("weight chr16:53.6-54.2Mb"), 10, "GRCh38");
      expect(rows.map((row) => row.label)).toEqual(["Body Weight"]);
    });

    it("falls back to the first candidate when no series has a best locus at all", () => {
      const bare = catalogOf([hba1c, bmi], []);
      const rows = locusSuggestions(bare, locus("chr16:53.6-54.2Mb"), 10, "GRCh38");
      expect(rows.map((row) => row.label)).toEqual(["HbA1c"]);
      expect(paramsOf(rows[0].href!).get("ancestry")).toBe("all-mega");
    });
  });

  describe("a window wider than the plot draws", () => {
    // The cohort's own case: chr1:1-2 Mb holds one hit, at 1,020,230, in the half the plot cannot show.
    const wide = catalogOf([weight], [hit(weight, "all-mega", "1", 1_020_230, 8.3e-7, ["AGRN"])]);

    it("finds a hit anywhere in the request, then opens 500 kb around it", () => {
      const [row] = locusSuggestions(wide, locus("chr1:1.0-2.0Mb"), 10, "GRCh38");
      expect(windowOf(row.href!)).toEqual({ chrom: "1", start: 1_020_230 - 249_999, end: 1_020_230 + 250_000 });
      expect(spanOf(windowOf(row.href!))).toBe(MAX_REGION_SPAN);
      expect(row.extra).toContain("500 kb around the hit");
      expect(paramsOf(row.href!).get("focus")).toBe("1:1020230:A:G");
    });

    it("keeps that window on the chromosome when the hit is near its start", () => {
      const early = catalogOf([weight], [hit(weight, "all-mega", "1", 50_000, 1e-8)]);
      // Bases, not Mb: 1 to 2,000,000 holds the hit; `chr1:1-2Mb` would mean 1 Mb to 2 Mb and miss it.
      const [row] = locusSuggestions(early, locus("chr1:1-2000000"), 10, "GRCh38");
      const window = windowOf(row.href!);
      expect(window.start).toBe(1);
      expect(spanOf(window)).toBe(MAX_REGION_SPAN);
    });

    it("opens the middle of the request when there is no hit to centre on", () => {
      const [row] = locusSuggestions(catalogOf([weight], []), locus("chr1:1.0-2.0Mb"), 10, "GRCh38");
      expect(spanOf(windowOf(row.href!))).toBe(MAX_REGION_SPAN);
      expect(row.extra).toContain("middle 500 kb");
    });

    it("treats exactly 0.5 Mb as the 500 kb it was meant as, with no notice", () => {
      // 48.0-48.5Mb is 500,001 bases counted inclusively.
      const [row] = locusSuggestions(catalog, locus("chr15:48.0-48.5Mb"), 10, "GRCh38");
      const window = windowOf(row.href!);
      expect(window).toEqual({ chrom: "15", start: 48_000_000, end: 48_499_999 });
      expect(row.extra).not.toContain("500 kb");
    });
  });

  it("widens a sliver to the plot's 1 kb floor", () => {
    const [row] = locusSuggestions(catalog, locus("chr15:48134280-48134290"), 10, "GRCh38");
    expect(spanOf(windowOf(row.href!))).toBeGreaterThanOrEqual(1_000);
  });

  it("offers no rows on a chromosome the release has no data for, unless a hit is there", () => {
    expect(locusSuggestions(catalog, locus("chrX:1000-2000"), 10, "GRCh38")).toEqual([]);
    expect(locusSuggestions(catalog, locus("chrY:1000-2000"), 10, "GRCh38")).toEqual([]);
    const withX = catalogOf([bmi], [hit(bmi, "all-mega", "X", 1_500, 1e-9)]);
    expect(locusSuggestions(withX, locus("chrX:1000-2000"), 10, "GRCh38")).toHaveLength(1);
  });

  it("only ever builds links the region page can open", () => {
    const queries = [
      WINDOW, `chr15:${SLC24A5}`, "chr1:1-2Mb", "chr1:0-5000", "chr1:1.001-1.002Mb", "chr15:48.0-48.5Mb",
      "chr21:46.5-46.9Mb", "chr21:46709000", "chr1:1", "chr22:1-2", "chr15:48134280-48134290",
    ];
    const edge = catalogOf([bmi], [
      hit(bmi, "all-mega", "21", 46_700_000, 1e-9), hit(bmi, "all-mega", "1", 1, 1e-8), hit(bmi, "all-mega", "22", 2, 1e-7),
    ]);
    for (const catalogUnderTest of [catalog, edge]) {
      for (const query of queries) {
        for (const row of locusSuggestions(catalogUnderTest, locus(query), 25, "GRCh38")) {
          const window = windowOf(row.href!);
          expect(window.start, `${query} -> ${row.href}`).toBeGreaterThanOrEqual(1);
          expect(window.end, `${query} -> ${row.href}`).toBeLessThanOrEqual(CHROM_LENGTHS[window.chrom]);
          expect(spanOf(window), `${query} -> ${row.href}`).toBeLessThanOrEqual(MAX_REGION_SPAN);
          const focus = paramsOf(row.href!).get("focus");
          if (focus !== null) {
            const pos = Number(focus.split(":")[1]);
            expect(pos >= window.start && pos <= window.end, `focus inside the window: ${row.href}`).toBe(true);
          }
        }
      }
    }
  });
});

describe("domainSuggestions", () => {
  const domains = catalogOf([...eight, hba1c], []);

  it("counts phenotypes, not series", () => {
    const [anthropometry] = domainSuggestions(domains, "anthro");
    expect(anthropometry).toEqual({
      kind: "domain",
      value: "Anthropometry",
      label: "Anthropometry",
      extra: "8 phenotypes",
      href: "/phenotypes?cat=Anthropometry",
    });
    expect(domainSuggestions(domains, "chem")[0].extra).toBe("1 phenotype");
  });

  it("matches every word, in any order, anywhere in the name", () => {
    expect(domainSuggestions(domains, "chemistry clinical").map((row) => row.value)).toEqual(["Clinical Chemistry"]);
    expect(domainSuggestions(domains, "hemis").map((row) => row.value)).toEqual(["Clinical Chemistry"]);
    expect(domainSuggestions(domains, "zzz")).toEqual([]);
  });

  it("links with the exact name, encoded", () => {
    expect(domainSuggestions(domains, "clinical")[0].href).toBe("/phenotypes?cat=Clinical%20Chemistry");
    expect(domainHref("Metabolic & endocrine / lipids")).toBe("/phenotypes?cat=Metabolic%20%26%20endocrine%20%2F%20lipids");
  });

  it("sends a name with a comma to the text search, which the category facet cannot express", () => {
    expect(domainHref("Heart, blood")).toBe("/phenotypes?q=Heart%2C%20blood");
  });
});
