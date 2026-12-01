import { describe, expect, it, vi } from "vitest";
import type { PhewebTopHit } from "@/lib/pheweb/catalog";
import {
  DEFAULT_TOP_HITS_FILTER,
  DEFAULT_TOP_HITS_PAGE_SIZE,
  MHC_WINDOWS,
  NO_VALUE,
  TOP_HITS_PAGE_SIZES,
  TOP_HITS_SORT_KEYS,
  TOP_HITS_SORT_LABEL,
  compareTopHitsByStrength,
  describeTopHitsFilters,
  filterAndSortTopHits,
  formatTopHitAf,
  formatTopHitEffect,
  getSeUnavailableReason,
  hasActiveTopHitsFilters,
  isInMhc,
  isTopHitsPageSize,
  isTopHitsSortKey,
  isUnderflowSe,
  isValidSe,
  mhcWindowForBuild,
  paginateTopHits,
  summarizeTopHits,
  type TopHitsFilter,
} from "@/features/top-hits/model";

function makeHit(overrides: Partial<PhewebTopHit> = {}): PhewebTopHit {
  const chrom = overrides.chrom ?? "1";
  const pos = overrides.pos ?? 100_000;
  const ref = overrides.ref ?? "A";
  const alt = overrides.alt ?? "G";
  const trait = overrides.trait ?? "bmi";
  const ancestry = overrides.ancestry ?? "study-cohort";
  return {
    variantId: overrides.variantId ?? `${chrom}:${pos}:${ref}:${alt}`,
    chrom,
    pos,
    ref,
    alt,
    rsids: overrides.rsids ?? ["rs123"],
    nearestGenes: overrides.nearestGenes ?? ["GENE1"],
    pval: overrides.pval ?? 1e-12,
    phenocode: overrides.phenocode ?? trait,
    trait,
    ancestry,
    traitLabel: overrides.traitLabel ?? "Body mass index",
    category: overrides.category === undefined ? "Anthropometry" : overrides.category,
    beta: overrides.beta === undefined ? 0.12 : overrides.beta,
    se: overrides.se === undefined ? 0.015 : overrides.se,
    af: overrides.af === undefined ? 0.25 : overrides.af,
    maf: overrides.maf === undefined ? 0.25 : overrides.maf,
    numSignificantInPeak:
      overrides.numSignificantInPeak === undefined ? 10 : overrides.numSignificantInPeak,
  };
}

const filterWith = (patch: Partial<TopHitsFilter>): TopHitsFilter => ({
  ...DEFAULT_TOP_HITS_FILTER,
  ...patch,
});

describe("standard error validation & effect formatting", () => {
  it("validates strictly positive finite standard errors only", () => {
    expect(isValidSe(0.015)).toBe(true);
    expect(isValidSe(1e-8)).toBe(true);
    expect(isValidSe(0)).toBe(false);
    expect(isValidSe(-0)).toBe(false);
    expect(isValidSe(-0.02)).toBe(false);
    expect(isValidSe(null)).toBe(false);
    expect(isValidSe(undefined)).toBe(false);
    expect(isValidSe(Number.NaN)).toBe(false);
    expect(isValidSe(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("identifies SE <= 0 accompanied by underflowed p-values (SAIGE p < 1e-300)", () => {
    expect(isUnderflowSe(0, 0)).toBe(true);
    expect(isUnderflowSe(0, 1e-320)).toBe(true);
    expect(isUnderflowSe(-0.001, 0)).toBe(true);
    // Normal representable p-values are NOT underflow even if SE is 0.
    expect(isUnderflowSe(0, 1e-200)).toBe(false);
    expect(isUnderflowSe(0, 1e-305)).toBe(false);
    // Valid positive SE on p = 0 is NOT an underflow SE failure.
    expect(isUnderflowSe(0.01, 0)).toBe(false);
    expect(isUnderflowSe(null, 0)).toBe(false);
    expect(isUnderflowSe(undefined, 0)).toBe(false);
    expect(isUnderflowSe(Number.NaN, 0)).toBe(false);
    expect(isUnderflowSe(0, null)).toBe(false);
  });

  it("distinguishes underflow, invalid, valid, and absent standard errors (including omitted SE when expectSe is true)", () => {
    expect(getSeUnavailableReason(0.02, 1e-12)).toBeNull();
    expect(getSeUnavailableReason(0.02, 0)).toBeNull();
    expect(getSeUnavailableReason(0, 0)).toBe("underflow");
    expect(getSeUnavailableReason(0, 1e-320)).toBe("underflow");
    expect(getSeUnavailableReason(0, 1e-12)).toBe("invalid");
    expect(getSeUnavailableReason(-0.05, 1e-12)).toBe("invalid");
    expect(getSeUnavailableReason(Number.POSITIVE_INFINITY, 1e-12)).toBe("invalid");
    expect(getSeUnavailableReason(null, 1e-12)).toBeNull();
    expect(getSeUnavailableReason(undefined, 0)).toBeNull();
    expect(getSeUnavailableReason(Number.NaN, 0)).toBeNull();

    // When the dataset supplies SEs elsewhere (expectSe: true), a null SE on p = 0 with finite beta is underflow.
    expect(getSeUnavailableReason(null, 0, { expectSe: true })).toBe("underflow");
    expect(getSeUnavailableReason(null, 0, { expectSe: true, beta: 2.9 })).toBe("underflow");
    expect(getSeUnavailableReason(null, 1e-320, { expectSe: true, beta: -0.5 })).toBe("underflow");
    expect(getSeUnavailableReason(null, 0, { expectSe: true, beta: null })).toBeNull();
    expect(getSeUnavailableReason(null, 1e-12, { expectSe: true, beta: 2.9 })).toBeNull();
    expect(getSeUnavailableReason(null, 0, { expectSe: false, beta: 2.9 })).toBeNull();
  });

  it("formats positive, negative, tiny, zero, and missing effects with typographic minus and never emits (0.000) for se <= 0", () => {
    expect(formatTopHitEffect(0.12, 0.015, 1e-12)).toEqual({
      betaText: "+0.120",
      seText: "0.015",
      seUnavailableReason: null,
      direction: "up",
    });

    expect(formatTopHitEffect(-0.37, 0.016, 1e-15)).toEqual({
      betaText: "−0.370",
      seText: "0.016",
      seUnavailableReason: null,
      direction: "down",
    });
    expect(formatTopHitEffect(-0.37, 0.016, 1e-15).betaText).not.toContain("-");

    // Tiny effects and SEs use scientific notation so positive values never round to 0.000.
    expect(formatTopHitEffect(0.00012, 0.000045, 1e-20)).toEqual({
      betaText: "+1.2e−4",
      seText: "4.5e−5",
      seUnavailableReason: null,
      direction: "up",
    });
    expect(formatTopHitEffect(-0.0006, 0.0004, 1e-10)).toEqual({
      betaText: "−6.0e−4",
      seText: "4.0e−4",
      seUnavailableReason: null,
      direction: "down",
    });

    // Zero (and -0) beta is formatted as unsigned 0.000.
    expect(formatTopHitEffect(0, 0.01, 0.9)).toEqual({
      betaText: "0.000",
      seText: "0.010",
      seUnavailableReason: null,
      direction: "zero",
    });
    expect(formatTopHitEffect(-0, 0.01, 0.9)).toEqual({
      betaText: "0.000",
      seText: "0.010",
      seUnavailableReason: null,
      direction: "zero",
    });

    // SAIGE p = 0, se = 0 underflow bug: never render 0.000.
    expect(formatTopHitEffect(0.842, 0, 0)).toEqual({
      betaText: "+0.842",
      seText: null,
      seUnavailableReason: "underflow",
      direction: "up",
    });

    // Upstream-normalized UKB-TOPMed p = 0, se = null with finite beta: classified as underflow when expectSe is true.
    expect(formatTopHitEffect(2.9, null, 0, { expectSe: true })).toEqual({
      betaText: "+2.900",
      seText: null,
      seUnavailableReason: "underflow",
      direction: "up",
    });
    // SE-free studies (expectSe omitted / false) keep null SE as absent, not underflow.
    expect(formatTopHitEffect(2.9, null, 0)).toEqual({
      betaText: "+2.900",
      seText: null,
      seUnavailableReason: null,
      direction: "up",
    });
    // Missing beta + null SE on p = 0 does not emit underflow even with expectSe: true.
    expect(formatTopHitEffect(null, null, 0, { expectSe: true })).toEqual({
      betaText: NO_VALUE,
      seText: null,
      seUnavailableReason: null,
      direction: "missing",
    });

    // Non-underflow se <= 0 is flagged as invalid and never rendered.
    expect(formatTopHitEffect(0.42, 0, 1e-12)).toEqual({
      betaText: "+0.420",
      seText: null,
      seUnavailableReason: "invalid",
      direction: "up",
    });
    expect(formatTopHitEffect(-0.42, -0.02, 1e-12)).toEqual({
      betaText: "−0.420",
      seText: null,
      seUnavailableReason: "invalid",
      direction: "down",
    });

    // Missing beta or SE.
    expect(formatTopHitEffect(null, null, 1e-10)).toEqual({
      betaText: NO_VALUE,
      seText: null,
      seUnavailableReason: null,
      direction: "missing",
    });
    expect(formatTopHitEffect(Number.NaN, 0.02, 1e-10)).toEqual({
      betaText: NO_VALUE,
      seText: "0.020",
      seUnavailableReason: null,
      direction: "missing",
    });
  });

  it("formats allele frequencies with typographic minus on rare values", () => {
    expect(formatTopHitAf(0.25)).toBe("0.250");
    expect(formatTopHitAf(0.0002)).toBe("2.0e−4");
    expect(formatTopHitAf(0.0002)).not.toContain("-");
    expect(formatTopHitAf(0)).toBe("0");
    expect(formatTopHitAf(null)).toBe(NO_VALUE);
  });
});

describe("MHC coordinates", () => {
  it("uses build-specific extended MHC windows and defaults to GRCh38 when build is null", () => {
    expect(mhcWindowForBuild("GRCh38")).toEqual(MHC_WINDOWS.GRCh38);
    expect(mhcWindowForBuild("GRCh37")).toEqual(MHC_WINDOWS.GRCh37);
    expect(mhcWindowForBuild(null)).toEqual(MHC_WINDOWS.GRCh38);
    expect(mhcWindowForBuild(undefined)).toEqual(MHC_WINDOWS.GRCh38);

    expect(isInMhc({ chrom: "6", pos: 24_999_999 }, "GRCh38")).toBe(false);
    expect(isInMhc({ chrom: "6", pos: 25_000_000 }, "GRCh38")).toBe(true);
    expect(isInMhc({ chrom: "chr6", pos: 31_322_967 }, "GRCh38")).toBe(true);
    expect(isInMhc({ chrom: "6", pos: 34_000_000 }, "GRCh37")).toBe(true);
    // 34.5 Mb sits inside GRCh38 extended MHC (25-35 Mb) but outside GRCh37 (25-34 Mb).
    expect(isInMhc({ chrom: "6", pos: 34_500_000 }, "GRCh38")).toBe(true);
    expect(isInMhc({ chrom: "6", pos: 34_500_000 }, null)).toBe(true);
    expect(isInMhc({ chrom: "6", pos: 34_500_000 }, "GRCh37")).toBe(false);
    expect(isInMhc({ chrom: "6", pos: 35_000_000 }, "GRCh38")).toBe(true);
    expect(isInMhc({ chrom: "6", pos: 35_000_001 }, "GRCh38")).toBe(false);
    expect(isInMhc({ chrom: "16", pos: 30_000_000 }, "GRCh38")).toBe(false);
  });
});

describe("filterAndSortTopHits", () => {
  const sampleHits: PhewebTopHit[] = [
    makeHit({
      chrom: "22",
      pos: 46_318_231,
      ref: "C",
      alt: "T",
      rsids: ["rs9332495"],
      nearestGenes: ["WNT7B"],
      pval: 0,
      beta: -0.22,
      se: 0,
      af: 0.31,
      numSignificantInPeak: 42,
      trait: "rdw",
      traitLabel: "Red blood cell distribution width",
      category: "Hematopoietic",
      ancestry: "all-mega",
    }),
    makeHit({
      chrom: "3",
      pos: 38_040_120,
      ref: "G",
      alt: "A",
      rsids: ["rs12632942"],
      nearestGenes: ["PLCD1"],
      pval: 0,
      beta: 0.45,
      se: 0,
      af: 0.62,
      numSignificantInPeak: 18,
      trait: "iron",
      traitLabel: "Iron deficiency anemia",
      category: "Hematopoietic",
      ancestry: "all-mega",
    }),
    makeHit({
      chrom: "6",
      pos: 31_322_967,
      ref: "T",
      alt: "C",
      rsids: ["rs2523608"],
      nearestGenes: ["HLA-B"],
      pval: 0,
      beta: -0.95,
      se: 0,
      af: 0.14,
      numSignificantInPeak: 250,
      trait: "t1d",
      traitLabel: "Type 1 diabetes",
      category: "Endocrine/metabolic",
      ancestry: "bangladesh",
    }),
    makeHit({
      chrom: "22",
      pos: 46_318_231,
      ref: "C",
      alt: "T",
      rsids: ["rs9332495"],
      nearestGenes: ["WNT7B"],
      pval: 1e-120,
      beta: -0.18,
      se: 0.008,
      af: 0.31,
      numSignificantInPeak: 35,
      trait: "mcv",
      traitLabel: "Mean corpuscular volume",
      category: "Hematopoietic",
      ancestry: "all-mega",
    }),
    makeHit({
      chrom: "6",
      pos: 34_500_000,
      ref: "A",
      alt: "T",
      rsids: [],
      nearestGenes: ["C6orf106"],
      pval: 1e-15,
      beta: null,
      se: null,
      af: null,
      numSignificantInPeak: null,
      trait: "bmi",
      traitLabel: "BMI",
      category: "Anthropometry",
      ancestry: "bangladesh",
    }),
    makeHit({
      chrom: "X",
      pos: 10_000_000,
      ref: "C",
      alt: "G",
      rsids: ["rs777"],
      nearestGenes: [],
      pval: 5e-9,
      beta: 0,
      se: 0.01,
      af: 0,
      numSignificantInPeak: 0,
      trait: "height",
      traitLabel: "Body Height",
      category: null,
      ancestry: "pakistan",
    }),
  ];

  it("orders by p-value with deterministic genomic tie-breaking (chr3 before chr6 before chr22)", () => {
    const input = [...sampleHits];
    const rows = filterAndSortTopHits(input, DEFAULT_TOP_HITS_FILTER, "GRCh38");
    // Input is never mutated.
    expect(input.map((h) => h.chrom)).toEqual(sampleHits.map((h) => h.chrom));
    // The three p=0 ties sort by chromRank: chr3 -> chr6 -> chr22 (never lexicographic "22" before "3").
    expect(rows.slice(0, 3).map((r) => `${r.chrom}:${r.pos}`)).toEqual([
      "3:38040120",
      "6:31322967",
      "22:46318231",
    ]);
    expect(rows.slice(3).map((r) => r.trait)).toEqual(["mcv", "bmi", "height"]);
  });

  it("supports multi-word query search across variantId, formatted chrom:pos, rsids, genes, traits, phenocode, and category", () => {
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "hla-b" })).map((r) => r.trait)).toEqual(["t1d"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "6:31,322,967" })).map((r) => r.trait)).toEqual(["t1d"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "chr6:31322967" })).map((r) => r.trait)).toEqual(["t1d"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "rs9332495" })).map((r) => r.trait)).toEqual(["rdw", "mcv"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "hematopoietic iron" })).map((r) => r.trait)).toEqual(["iron"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "anemia plcd1" })).map((r) => r.trait)).toEqual(["iron"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "22:46318231:C:T mcv" })).map((r) => r.trait)).toEqual(["mcv"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ query: "nonexistent" }))).toEqual([]);
  });

  it("filters by ancestry, category, chromosome, and build-aware MHC exclusion", () => {
    expect(filterAndSortTopHits(sampleHits, filterWith({ ancestry: "bangladesh" })).map((r) => r.trait)).toEqual(["t1d", "bmi"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ category: "Hematopoietic" })).map((r) => r.trait)).toEqual(["iron", "rdw", "mcv"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ chrom: "6" })).map((r) => r.trait)).toEqual(["t1d", "bmi"]);
    expect(filterAndSortTopHits(sampleHits, filterWith({ chrom: "chrX" })).map((r) => r.trait)).toEqual(["height"]);

    // On GRCh38, both chr6:31.3Mb and chr6:34.5Mb fall inside 25-35Mb MHC.
    expect(filterAndSortTopHits(sampleHits, filterWith({ excludeMhc: true }), "GRCh38").map((r) => r.trait)).toEqual([
      "iron",
      "rdw",
      "mcv",
      "height",
    ]);
    // On GRCh37, chr6:34.5Mb is outside 25-34Mb MHC so only chr6:31.3Mb is excluded.
    expect(filterAndSortTopHits(sampleHits, filterWith({ excludeMhc: true }), "GRCh37").map((r) => r.trait)).toEqual([
      "iron",
      "rdw",
      "mcv",
      "bmi",
      "height",
    ]);
  });

  it("deduplicates by variantId when uniqueVariants is true, attaching collapsedCount and collapsedTraits", () => {
    const dupHits = [
      makeHit({ variantId: "22:46318231:C:T", chrom: "22", pos: 46_318_231, pval: 1e-80, trait: "mch", traitLabel: "MCH", ancestry: "all-mega" }),
      makeHit({ variantId: "22:46318231:C:T", chrom: "22", pos: 46_318_231, pval: 0, trait: "rdw", traitLabel: "RDW", ancestry: "all-mega" }),
      makeHit({ variantId: "22:46318231:C:T", chrom: "22", pos: 46_318_231, pval: 1e-120, trait: "mcv", traitLabel: "MCV", ancestry: "all-mega" }),
      // Same variant & same trait in two ancestries.
      makeHit({ variantId: "11:5226943:C:T", chrom: "11", pos: 5_226_943, pval: 0, trait: "hba1c", traitLabel: "HbA1c", ancestry: "bangladesh" }),
      makeHit({ variantId: "11:5226943:C:T", chrom: "11", pos: 5_226_943, pval: 0, trait: "hba1c", traitLabel: "HbA1c", ancestry: "all-mega" }),
    ];

    const rows = filterAndSortTopHits(dupHits, filterWith({ uniqueVariants: true }), "GRCh38");
    expect(rows).toHaveLength(2);
    // chr11 tie breaks ahead of chr22; all-mega wins the tie on chr11.
    expect(rows[0]).toMatchObject({
      variantId: "11:5226943:C:T",
      ancestry: "all-mega",
      traitLabel: "HbA1c",
      collapsedCount: 1,
      collapsedTraits: [],
      variantHitCount: 2,
    });
    expect(rows[1]).toMatchObject({
      variantId: "22:46318231:C:T",
      traitLabel: "RDW",
      pval: 0,
      collapsedCount: 2,
      collapsedTraits: ["MCV", "MCH"],
      variantHitCount: 3,
    });
  });

  it("applies filters before deduplicating so a variant keeps its strongest hit inside the filtered category", () => {
    const crossCategory = [
      makeHit({ variantId: "1:100:A:G", pval: 1e-50, trait: "t1", traitLabel: "Trait 1", category: "Anthropometry" }),
      makeHit({ variantId: "1:100:A:G", pval: 1e-12, trait: "t2", traitLabel: "Trait 2", category: "Lipids" }),
      makeHit({ variantId: "1:100:A:G", pval: 1e-9, trait: "t3", traitLabel: "Trait 3", category: "Lipids" }),
    ];
    const rows = filterAndSortTopHits(
      crossCategory,
      filterWith({ category: "Lipids", uniqueVariants: true }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      trait: "t2",
      collapsedCount: 1,
      collapsedTraits: ["Trait 3"],
      variantHitCount: 2,
    });
  });

  it("sorts by |Effect|, Sig. in locus, AF, Position, Gene A-Z, and Phenotype A-Z with zeros ahead of nulls", () => {
    // |Effect| descending: |-0.95| > |0.45| > |-0.22| > |-0.18| > |0| > null.
    expect(
      filterAndSortTopHits(sampleHits, filterWith({ sort: "effect" })).map((r) => r.trait),
    ).toEqual(["t1d", "iron", "rdw", "mcv", "height", "bmi"]);

    // Sig. in locus descending: 250 > 42 > 35 > 18 > 0 > null.
    expect(
      filterAndSortTopHits(sampleHits, filterWith({ sort: "sig" })).map((r) => r.trait),
    ).toEqual(["t1d", "rdw", "mcv", "iron", "height", "bmi"]);

    // AF descending (values > 0.5 stay high): 0.62 > 0.31 (rdw) > 0.31 (mcv) > 0.14 > 0 > null.
    expect(
      filterAndSortTopHits(sampleHits, filterWith({ sort: "af" })).map((r) => r.trait),
    ).toEqual(["iron", "rdw", "mcv", "t1d", "height", "bmi"]);

    // Genomic position: chr3 -> chr6:31.3M -> chr6:34.5M -> chr22 (rdw before mcv by pval) -> chrX.
    expect(
      filterAndSortTopHits(sampleHits, filterWith({ sort: "position" })).map((r) => r.trait),
    ).toEqual(["iron", "t1d", "bmi", "rdw", "mcv", "height"]);

    // Gene A-Z with natural numeric ordering and intergenic last (never uses localeCompare).
    const localeSpy = vi.spyOn(String.prototype, "localeCompare");
    try {
      const geneHits = [
        makeHit({ trait: "g1", nearestGenes: ["ADCY10"], pval: 1e-8 }),
        makeHit({ trait: "g2", nearestGenes: [], pval: 1e-30 }),
        makeHit({ trait: "g3", nearestGenes: ["ADCY2"], pval: 1e-8 }),
        makeHit({ trait: "g4", nearestGenes: ["ADCY1"], pval: 1e-8 }),
      ];
      expect(
        filterAndSortTopHits(geneHits, filterWith({ sort: "gene" })).map((r) => r.trait),
      ).toEqual(["g4", "g3", "g1", "g2"]);
      expect(localeSpy).not.toHaveBeenCalled();
    } finally {
      localeSpy.mockRestore();
    }

    // Phenotype A-Z.
    expect(
      filterAndSortTopHits(sampleHits, filterWith({ sort: "phenotype" })).map((r) => r.traitLabel),
    ).toEqual([
      "BMI",
      "Body Height",
      "Iron deficiency anemia",
      "Mean corpuscular volume",
      "Red blood cell distribution width",
      "Type 1 diabetes",
    ]);
  });

  it("exports compareTopHitsByStrength ordering X, Y, MT after autosomes", () => {
    const chromHits = ["MT", "22", "X", "2", "10", "Y", "1"].map((chrom) =>
      makeHit({ chrom, pos: 100, pval: 1e-10 }),
    );
    expect([...chromHits].sort(compareTopHitsByStrength).map((h) => h.chrom)).toEqual([
      "1",
      "2",
      "10",
      "22",
      "X",
      "Y",
      "MT",
    ]);
  });
});

describe("paginateTopHits, summarizeTopHits, describeTopHitsFilters, and guards", () => {
  it("paginates rows and clamps out-of-range page numbers", () => {
    const rows = filterAndSortTopHits(
      Array.from({ length: 60 }, (_, index) =>
        makeHit({ pos: index + 1, pval: 1e-10 * (index + 1) }),
      ),
      DEFAULT_TOP_HITS_FILTER,
    );
    expect(paginateTopHits(rows, 1, 25)).toMatchObject({ page: 1, pages: 3, start: 0, total: 60 });
    expect(paginateTopHits(rows, 1, 25).rows).toHaveLength(25);
    expect(paginateTopHits(rows, 3, 25)).toMatchObject({ page: 3, pages: 3, start: 50, total: 60 });
    expect(paginateTopHits(rows, 3, 25).rows).toHaveLength(10);
    expect(paginateTopHits(rows, 99, 25).page).toBe(3);
    expect(paginateTopHits(rows, 0, 25).page).toBe(1);
    expect(paginateTopHits([], 2, 25)).toEqual({ page: 1, pages: 1, start: 0, rows: [], total: 0 });
    expect(paginateTopHits(rows, 1, 0).rows).toHaveLength(DEFAULT_TOP_HITS_PAGE_SIZE);
  });

  it("summarizes counts, chromosomes in CHROM_ORDER, categories, underflow SEs, MHC count, and ancestry order", () => {
    const hits = [
      makeHit({ chrom: "22", pos: 100, variantId: "22:100:A:G", trait: "t1", category: "Lipids", ancestry: "bangladesh", pval: 0, se: 0 }),
      makeHit({ chrom: "22", pos: 100, variantId: "22:100:A:G", trait: "t2", category: "Lipids", ancestry: "all-mega", pval: 1e-20, se: 0.01 }),
      makeHit({ chrom: "6", pos: 31_000_000, variantId: "6:31000000:C:T", trait: "t2", category: "Anthropometry", ancestry: "all-mega", pval: 1e-12, se: 0.02 }),
      makeHit({ chrom: "X", pos: 500, variantId: "X:500:G:A", trait: "t3", category: null, ancestry: "pakistan", pval: 1e-9, se: 0.03 }),
    ];

    const summary = summarizeTopHits(hits, 1356, "GRCh38", ["all-mega", "bangladesh", "pakistan"]);
    expect(summary).toEqual({
      loaded: 4,
      total: 1356,
      truncated: true,
      uniqueVariants: 3,
      uniquePhenotypes: 3,
      strongestPval: 0,
      hasValidSe: true,
      hasUnderflowSe: true,
      mhcCount: 1,
      categories: [
        { name: "Anthropometry", count: 1 },
        { name: "Lipids", count: 2 },
      ],
      chromosomes: [
        { name: "6", count: 1 },
        { name: "22", count: 2 },
        { name: "X", count: 1 },
      ],
      ancestriesPresent: [
        { id: "all-mega", count: 2 },
        { id: "bangladesh", count: 1 },
        { id: "pakistan", count: 1 },
      ],
    });

    expect(summarizeTopHits([], 0, "GRCh38")).toMatchObject({
      loaded: 0,
      total: 0,
      truncated: false,
      uniqueVariants: 0,
      uniquePhenotypes: 0,
      strongestPval: null,
      hasValidSe: false,
      hasUnderflowSe: false,
      mhcCount: 0,
      categories: [],
      chromosomes: [],
      ancestriesPresent: [],
    });

    // Live UKB-TOPMed pattern: p=0 rows arrive with se:null while non-underflow rows have valid positive SE.
    const normalizedUnderflow = [
      makeHit({ pval: 0, beta: 2.9, se: null }),
      makeHit({ pval: 1e-250, beta: 0.4, se: 0.012 }),
    ];
    expect(summarizeTopHits(normalizedUnderflow, 2, "GRCh38")).toMatchObject({
      hasValidSe: true,
      hasUnderflowSe: true,
    });

    // SE-free study: no row has a valid SE, so null SE on p=0 does not claim underflow SE.
    const seFreeStudy = [
      makeHit({ pval: 0, beta: 2.9, se: null }),
      makeHit({ pval: 1e-250, beta: 0.4, se: null }),
    ];
    expect(summarizeTopHits(seFreeStudy, 2, "GRCh38")).toMatchObject({
      hasValidSe: false,
      hasUnderflowSe: false,
    });
  });

  it("describes active filters cleanly and ignores sort order", () => {
    expect(hasActiveTopHitsFilters(DEFAULT_TOP_HITS_FILTER)).toBe(false);
    expect(hasActiveTopHitsFilters(filterWith({ sort: "effect" }))).toBe(false);
    expect(describeTopHitsFilters(DEFAULT_TOP_HITS_FILTER)).toBeNull();
    expect(describeTopHitsFilters(filterWith({ sort: "sig" }))).toBeNull();

    const active = filterWith({
      query: "  HLA-B ",
      category: "lab|metabolic",
      ancestry: "european-female",
      chrom: "6",
      uniqueVariants: true,
      excludeMhc: true,
    });
    expect(hasActiveTopHitsFilters(active)).toBe(true);
    expect(
      describeTopHitsFilters(active, (id) => (id === "european-female" ? "European · Female" : id)),
    ).toBe("Filtered by “HLA-B” · Lab / metabolic · European · Female · chr6 · unique variants · excluding MHC");
  });

  it("validates sort keys and page sizes strictly", () => {
    for (const key of TOP_HITS_SORT_KEYS) {
      expect(isTopHitsSortKey(key)).toBe(true);
      expect(TOP_HITS_SORT_LABEL[key]).toBeTruthy();
    }
    expect(isTopHitsSortKey("invalid")).toBe(false);
    expect(isTopHitsSortKey("")).toBe(false);

    for (const size of TOP_HITS_PAGE_SIZES) {
      expect(isTopHitsPageSize(size)).toBe(true);
    }
    expect(isTopHitsPageSize(10)).toBe(false);
    expect(isTopHitsPageSize(200)).toBe(false);
  });
});
