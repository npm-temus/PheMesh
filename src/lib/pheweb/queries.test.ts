import { describe, expect, it } from "vitest";
import type { Ancestry } from "@/lib/constants";
import type { PhewebSeries, PhewebTopHit } from "./catalog";
import { getRelatedTraits, isPhenoSortKey, searchPhenotypes } from "./queries";

function makeSeries(
  trait: string,
  traitLabel: string,
  overrides: Partial<PhewebSeries> = {},
): PhewebSeries {
  const ancestry: Ancestry = overrides.ancestry ?? "study-cohort";
  return {
    phenocode: trait,
    trait,
    ancestry,
    traitLabel,
    category: "digestive",
    numPeaks: 0,
    secondaryNumPeaks: 0,
    gcLambdaAtHundredth: null,
    lambdaGC: null,
    numVariantsTested: null,
    best: null,
    bestEffect: null,
    ...overrides,
  };
}

function makeBest(pval: number, nearestGenes: readonly string[]) {
  return {
    variantId: "6:31321100:T:C",
    chrom: "6",
    pos: 31321100,
    ref: "T",
    alt: "C",
    rsids: [],
    nearestGenes,
    pval,
  };
}

function makeHit(
  trait: string,
  nearestGenes: readonly string[],
  ancestry: Ancestry = "study-cohort",
  pval = 1e-12,
): PhewebTopHit {
  return {
    phenocode: trait,
    trait,
    ancestry,
    traitLabel: trait,
    category: "digestive",
    variantId: `1:${Math.round(pval * 1e15) + 100}:A:G`,
    chrom: "1",
    pos: 100,
    ref: "A",
    alt: "G",
    rsids: [],
    nearestGenes,
    pval,
    beta: 0.2,
    se: 0.02,
    af: 0.15,
    maf: 0.15,
    numSignificantInPeak: 5,
  };
}

function makeCatalog(series: PhewebSeries[], topHits: PhewebTopHit[] = []) {
  const byTrait = new Map<string, PhewebSeries[]>();
  for (const row of series) {
    const list = byTrait.get(row.trait);
    if (list) list.push(row);
    else byTrait.set(row.trait, [row]);
  }
  return { byTrait, series, topHits };
}

describe("getRelatedTraits", () => {
  it("ranks same-family and nearby dotted phenocodes ahead of arbitrary A-Z traits (e.g. Celiac disease 557.1)", () => {
    const series = [
      makeSeries("557.1", "Celiac disease", { numPeaks: 7, best: makeBest(0, ["HLA-B"]) }),
      makeSeries("550", "Abdominal hernia", { numPeaks: 10, best: makeBest(1e-25, ["EFEMP1"]) }),
      makeSeries("523.31", "Acute periodontitis", { numPeaks: 0, best: makeBest(1e-4, ["GENE1"]) }),
      makeSeries("557", "Intestinal malabsorption (non-celiac)", { numPeaks: 0, best: makeBest(1e-5, ["GENE2"]) }),
      makeSeries("557.2", "Other intestinal malabsorption", { numPeaks: 1, best: makeBest(1e-9, ["GENE3"]) }),
      makeSeries("555.2", "Ulcerative colitis", { numPeaks: 12, best: makeBest(1e-30, ["HLA-DQB1"]) }),
      makeSeries("555.1", "Regional enteritis", { numPeaks: 15, best: makeBest(1e-35, ["NOD2"]) }),
      makeSeries("558", "Noninfectious gastroenteritis", { numPeaks: 2, best: makeBest(1e-11, ["FUT2"]) }),
      makeSeries("556.1", "Ulceration of intestine", { numPeaks: 0, best: makeBest(2e-5, ["GENE4"]) }),
      makeSeries("574.1", "Cholelithiasis", { numPeaks: 40, best: makeBest(1e-120, ["ABCG8"]) }),
    ];
    const topHits = [
      makeHit("557.1", ["HLA-B"], "study-cohort", 0),
      makeHit("557.1", ["HLA-DQB1", "IL21"], "study-cohort", 1e-14),
    ];

    const related = getRelatedTraits("557.1", "study-cohort", 6, makeCatalog(series, topHits));

    expect(related.map((row) => row.trait)).toEqual([
      "557.2", // same major family (557.*) with signal
      "557",   // same major family (557)
      "555.2", // within ±5 AND shares HLA-DQB1 with Celiac's top hits
      "555.1", // within ±5, 15 peaks
      "558",   // within ±5, 2 peaks
      "556.1", // within ±5, 0 peaks
    ]);
    expect(related.map((row) => row.traitLabel)).not.toContain("Abdominal hernia");
    expect(related.map((row) => row.traitLabel)).not.toContain("Acute periodontitis");
  });

  it("ranks shared nearest genes and signal richness ahead of A-Z order for non-numeric traits", () => {
    const series = [
      makeSeries("bmi", "BMI", { category: "Anthropometry", numPeaks: 12, best: makeBest(1e-40, ["FTO"]) }),
      makeSeries("arm_length", "Arm Length", { category: "Anthropometry", numPeaks: 0, best: makeBest(1e-4, ["OTHER1"]) }),
      makeSeries("body_height", "Body Height", { category: "Anthropometry", numPeaks: 40, best: makeBest(1e-80, ["HMGA2"]) }),
      makeSeries("waist", "Waist Circumference", { category: "Anthropometry", numPeaks: 8, best: makeBest(1e-22, ["MC4R"]) }),
      makeSeries("weight", "Body Weight", { category: "Anthropometry", numPeaks: 10, best: makeBest(1e-30, ["FTO"]) }),
      makeSeries("fat_mass", "Fat Mass", { category: "Anthropometry", numPeaks: 6, best: makeBest(1e-18, ["TMEM18"]) }),
      makeSeries("quiet_b", "Zeta Quiet", { category: "Anthropometry", numPeaks: 0, best: makeBest(1e-5, ["OTHER2"]) }),
      makeSeries("quiet_a", "Alpha Quiet", { category: "Anthropometry", numPeaks: 0, best: makeBest(1e-5, ["OTHER3"]) }),
      makeSeries("no_best", "Aardvark Missing", { category: "Anthropometry", numPeaks: 0, best: null }),
    ];
    const topHits = [
      makeHit("bmi", ["FTO"], "study-cohort", 1e-40),
      makeHit("bmi", ["MC4R", "TMEM18"], "study-cohort", 1e-15),
      makeHit("waist", ["FTO", "MC4R"], "study-cohort", 1e-22),
      makeHit("weight", ["FTO"], "study-cohort", 1e-30),
    ];

    const related = getRelatedTraits("bmi", "study-cohort", 8, makeCatalog(series, topHits));

    expect(related.map((row) => row.trait)).toEqual([
      "waist",       // 2 shared genes (FTO, MC4R)
      "weight",      // 1 shared gene (FTO), 10 peaks
      "fat_mass",    // 1 shared gene (TMEM18 from candidate.best), 6 peaks
      "body_height", // 0 shared genes, 40 peaks
      "quiet_a",     // 0 peaks, p=1e-5, alphabetical tiebreak ("Alpha Quiet" < "Zeta Quiet")
      "quiet_b",     // 0 peaks, p=1e-5
      "arm_length",  // 0 peaks, p=1e-4
      "no_best",     // null best sorts last
    ]);
  });

  it("restricts candidates and shared-gene matching to the selected category and ancestry, and handles limits cleanly", () => {
    const series = [
      makeSeries("557.1", "Celiac disease", { ancestry: "bangladesh", numPeaks: 3, best: makeBest(1e-15, ["HLA-B"]) }),
      makeSeries("555.2", "Ulcerative colitis", { ancestry: "bangladesh", numPeaks: 1, best: makeBest(1e-9, ["NOD2"]) }),
      makeSeries("557", "Intestinal malabsorption", { ancestry: "pakistan", numPeaks: 5, best: makeBest(1e-20, ["HLA-B"]) }),
      makeSeries("557.2", "Other category code", { ancestry: "bangladesh", category: "endocrine", numPeaks: 5, best: makeBest(1e-20, ["HLA-B"]) }),
      makeSeries("singleton", "Solo trait", { ancestry: "bangladesh", category: "solo", numPeaks: 1, best: makeBest(1e-9, ["G1"]) }),
      makeSeries("uncat", "Uncategorized", { ancestry: "bangladesh", category: null, numPeaks: 1, best: makeBest(1e-9, ["G1"]) }),
    ];
    const catalog = makeCatalog(series);

    expect(getRelatedTraits("557.1", "bangladesh", 8, catalog).map((row) => row.trait)).toEqual(["555.2"]);
    expect(getRelatedTraits("singleton", "bangladesh", 8, catalog)).toEqual([]);
    expect(getRelatedTraits("uncat", "bangladesh", 8, catalog)).toEqual([]);
    expect(getRelatedTraits("unknown", "bangladesh", 8, catalog)).toEqual([]);
    expect(getRelatedTraits("557.1", "bangladesh", 0, catalog)).toEqual([]);
    expect(getRelatedTraits("557.1", "bangladesh", -3, catalog)).toEqual([]);
    expect(getRelatedTraits("557.1", "bangladesh", Number.NaN, catalog)).toEqual([]);
  });
});

describe("searchPhenotypes lead-locus search and sample sorting", () => {
  const catalog = {
    ...makeCatalog([
      makeSeries("AlkP", "Alkaline phosphatase", {
        category: "Liver function",
        numSamples: 118_886,
        best: {
          variantId: "9:136120091:G:A",
          chrom: "9",
          pos: 136120091,
          ref: "G",
          alt: "A",
          rsids: ["rs9411471"],
          nearestGenes: ["ABO"],
          pval: 4.3e-156,
        },
      }),
      makeSeries("BrCa", "Breast cancer", {
        category: "ICD10 C",
        numCases: 163_834,
        numControls: 484_912,
        numSamples: null,
        best: {
          variantId: "10:123351302:G:A",
          chrom: "10",
          pos: 123351302,
          ref: "G",
          alt: "A",
          rsids: ["rs2860197"],
          nearestGenes: ["FGFR2"],
          pval: 0,
        },
      }),
      makeSeries("T2D", "Type 2 diabetes", {
        category: "ICD10 E",
        numCases: 45_383,
        numControls: 132_032,
        numSamples: null,
        best: {
          variantId: "10:114758349:C:T",
          chrom: "10",
          pos: 114758349,
          ref: "C",
          alt: "T",
          rsids: ["rs7903146"],
          nearestGenes: ["TCF7L2"],
          pval: 1e-200,
        },
      }),
      makeSeries("Unmeasured", "Unmeasured trait", {
        category: "Other",
        numCases: null,
        numControls: null,
        numSamples: null,
        best: null,
      }),
    ]),
    ancestries: [{ id: "study-cohort", label: "Study cohort", color: "#584199", pooled: false }],
  };

  it("matches phenotypes by nearest gene, rsID, and raw or comma-formatted lead variant coordinate", () => {
    expect(searchPhenotypes({ q: "ABO" }, catalog).rows.map((r) => r.trait)).toEqual(["AlkP"]);
    expect(searchPhenotypes({ q: "rs9411471" }, catalog).rows.map((r) => r.trait)).toEqual(["AlkP"]);
    expect(searchPhenotypes({ q: "9:136120091" }, catalog).rows.map((r) => r.trait)).toEqual(["AlkP"]);
    expect(searchPhenotypes({ q: "9:136,120,091" }, catalog).rows.map((r) => r.trait)).toEqual(["AlkP"]);
    expect(searchPhenotypes({ q: "liver abo" }, catalog).rows.map((r) => r.trait)).toEqual(["AlkP"]);
    expect(searchPhenotypes({ q: "TCF7L2" }, catalog).rows.map((r) => r.trait)).toEqual(["T2D"]);
  });

  it("sorts by num_samples (total N including cases+controls) and num_cases with missing counts last", () => {
    expect(isPhenoSortKey("num_samples")).toBe(true);
    expect(isPhenoSortKey("num_cases")).toBe(true);
    expect(searchPhenotypes({ sortBy: "num_samples" }, catalog).rows.map((r) => r.trait)).toEqual([
      "BrCa",       // 163,834 + 484,912 = 648,746
      "T2D",        // 45,383 + 132,032 = 177,415
      "AlkP",       // 118,886
      "Unmeasured", // null last
    ]);
    expect(searchPhenotypes({ sortBy: "num_cases" }, catalog).rows.map((r) => r.trait)).toEqual([
      "BrCa",       // 163,834 cases
      "T2D",        // 45,383 cases
      "AlkP",       // null cases, tiebreak by N = 118,886
      "Unmeasured", // null cases, null N last
    ]);
  });
});
