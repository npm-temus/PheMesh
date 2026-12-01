import { describe, expect, it } from "vitest";
import {
  alignAssociationStats,
  applyPalindromicEafGuard,
  BBJ_EXTERNAL_META_PEERS,
  classifyAlleleAlignment,
  complementBase,
  detectCohortOverlaps,
  effectScaleLabel,
  evaluatePalindromicEafConsistency,
  inferEffectScale,
  isKogesBbjOverlapTrait,
  isPalindromicNearHalf,
  isPalindromicSnv,
  resolveEffectScale,
  swapOrientation,
} from "./allele-alignment";

describe("allele-alignment", () => {
  it("identifies palindromic A/T and C/G SNVs accurately and rejects indels or non-palindromic SNVs", () => {
    expect(isPalindromicSnv("A", "T")).toBe(true);
    expect(isPalindromicSnv("t", "a")).toBe(true);
    expect(isPalindromicSnv("C", "G")).toBe(true);
    expect(isPalindromicSnv("G", "C")).toBe(true);
    expect(isPalindromicSnv("C", "T")).toBe(false);
    expect(isPalindromicSnv("A", "G")).toBe(false);
    expect(isPalindromicSnv("AT", "TA")).toBe(false);
    expect(isPalindromicSnv("A", "")).toBe(false);
    expect(complementBase("c")).toBe("G");
    expect(complementBase("AT")).toBeNull();
  });

  it("keeps beta and AF unchanged on exact forward-strand match", () => {
    const aligned = alignAssociationStats(
      { ref: "C", alt: "T" },
      { ref: "c", alt: "t" },
      { pval: 1e-120, beta: 0.32, se: 0.015, af: 0.29, caseAf: 0.35, controlAf: 0.28, effectScale: "log_odds" },
    );
    expect(aligned.classification).toMatchObject({
      status: "aligned",
      sign: 1,
      palindromic: false,
    });
    expect(aligned.alignedBeta).toBe(0.32);
    expect(aligned.alignedSe).toBe(0.015);
    expect(aligned.alignedAf).toBe(0.29);
    expect(aligned.alignedCaseAf).toBe(0.35);
    expect(aligned.alignedControlAf).toBe(0.28);
    expect(aligned.ci95?.[0]).toBeCloseTo(0.32 - 1.96 * 0.015, 8);
    expect(aligned.ci95?.[1]).toBeCloseTo(0.32 + 1.96 * 0.015, 8);
    expect(aligned.alignedOr).toBeCloseTo(Math.exp(0.32), 8);
    expect(aligned.alignedOrCi95?.[0]).toBeCloseTo(Math.exp(0.32 - 1.96 * 0.015), 8);
    expect(aligned.alignedOrCi95?.[1]).toBeCloseTo(Math.exp(0.32 + 1.96 * 0.015), 8);
  });

  it("negates beta and complements AF (1 - af) when non-palindromic alleles are swapped", () => {
    const aligned = alignAssociationStats(
      { ref: "C", alt: "T" },
      { ref: "T", alt: "C" },
      { pval: 2e-50, beta: -0.25, se: 0.02, af: 0.71, caseAf: 0.65, controlAf: 0.72, effectScale: "log_odds" },
    );
    expect(aligned.classification).toMatchObject({
      status: "flipped",
      sign: -1,
      palindromic: false,
    });
    expect(aligned.alignedBeta).toBe(0.25);
    expect(aligned.alignedSe).toBe(0.02);
    expect(aligned.alignedAf).toBe(0.29);
    expect(aligned.alignedCaseAf).toBe(0.35);
    expect(aligned.alignedControlAf).toBe(0.28);
    expect(aligned.alignedOr).toBeCloseTo(Math.exp(0.25), 8);
  });

  it("preserves exact zero beta without producing -0 on allele flip", () => {
    const aligned = alignAssociationStats(
      { ref: "G", alt: "A" },
      { ref: "A", alt: "G" },
      { pval: 0.99, beta: 0, se: 0.05, af: 0.1, effectScale: "quantitative" },
    );
    expect(Object.is(aligned.alignedBeta, 0)).toBe(true);
    expect(aligned.alignedAf).toBe(0.9);
  });

  it("handles opposite-strand complement SNVs and complement+swap SNVs cleanly", () => {
    const strandOnly = alignAssociationStats(
      { ref: "C", alt: "T" },
      { ref: "G", alt: "A" },
      { pval: 1e-9, beta: 0.14, se: 0.02, af: 0.22, effectScale: "quantitative" },
    );
    expect(strandOnly.classification).toMatchObject({
      status: "strand_flipped",
      sign: 1,
      palindromic: false,
    });
    expect(strandOnly.alignedBeta).toBe(0.14);
    expect(strandOnly.alignedAf).toBe(0.22);

    const strandAndAllele = alignAssociationStats(
      { ref: "C", alt: "T" },
      { ref: "A", alt: "G" },
      { pval: 1e-9, beta: -0.14, se: 0.02, af: 0.78, effectScale: "quantitative" },
    );
    expect(strandAndAllele.classification).toMatchObject({
      status: "strand_and_allele_flipped",
      sign: -1,
      palindromic: false,
    });
    expect(strandAndAllele.alignedBeta).toBe(0.14);
    expect(strandAndAllele.alignedAf).toBe(0.22);
  });

  it("fails closed on swapped palindromic SNVs (A/T vs T/A and C/G vs G/C) while permitting exact forward-strand matches with a palindromic flag", () => {
    const matchedPalindromic = alignAssociationStats(
      { ref: "A", alt: "T" },
      { ref: "A", alt: "T" },
      { pval: 1e-12, beta: 0.18, se: 0.03, af: 0.15, effectScale: "quantitative" },
    );
    expect(matchedPalindromic.classification).toMatchObject({
      status: "aligned",
      sign: 1,
      palindromic: true,
    });
    expect(matchedPalindromic.alignedBeta).toBe(0.18);
    expect(matchedPalindromic.alignedAf).toBe(0.15);

    const swappedPalindromic = alignAssociationStats(
      { ref: "A", alt: "T" },
      { ref: "T", alt: "A" },
      { pval: 1e-12, beta: -0.18, se: 0.03, af: 0.85, effectScale: "quantitative" },
    );
    expect(swappedPalindromic.classification).toMatchObject({
      status: "palindromic_ambiguous",
      sign: null,
      palindromic: true,
    });
    expect(swappedPalindromic.alignedBeta).toBeNull();
    expect(swappedPalindromic.alignedSe).toBeNull();
    expect(swappedPalindromic.alignedAf).toBeNull();
    expect(swappedPalindromic.ci95).toBeNull();
    expect(swappedPalindromic.rawBeta).toBe(-0.18);
    expect(swappedPalindromic.rawAf).toBe(0.85);
  });

  it("fails closed on multiallelic / incompatible alleles and never strand-complements indels", () => {
    expect(classifyAlleleAlignment({ ref: "C", alt: "T" }, { ref: "C", alt: "A" })).toMatchObject({
      status: "incompatible",
      sign: null,
    });
    // Exact indel swap is allowed.
    expect(classifyAlleleAlignment({ ref: "CAT", alt: "C" }, { ref: "C", alt: "CAT" })).toMatchObject({
      status: "flipped",
      sign: -1,
    });
    // Opposite-strand indel complement is NOT auto-harmonized.
    expect(classifyAlleleAlignment({ ref: "CAT", alt: "C" }, { ref: "GTA", alt: "G" })).toMatchObject({
      status: "incompatible",
      sign: null,
    });
    // Empty-allele canonical indels work for exact match and exact swap.
    expect(classifyAlleleAlignment({ ref: "AT", alt: "" }, { ref: "", alt: "AT" })).toMatchObject({
      status: "flipped",
      sign: -1,
    });
  });

  it("never derives OR = exp(beta) unless effectScale is confirmed log_odds", () => {
    expect(
      inferEffectScale({ binaryEffectScale: "log_odds" }, { cases: 12000, controls: 380000, samples: 392000 }),
    ).toBe("log_odds");
    expect(
      inferEffectScale({ binaryEffectScale: undefined }, { cases: 12000, controls: 380000, samples: 392000 }),
    ).toBe("binary_unconfirmed");
    expect(
      inferEffectScale({ binaryEffectScale: "log_odds" }, { cases: null, controls: null, samples: 50000 }),
    ).toBe("quantitative");
    expect(
      inferEffectScale({ binaryEffectScale: undefined }, { cases: null, controls: null, samples: null }),
    ).toBe("unspecified");

    const unconfirmed = alignAssociationStats(
      { ref: "C", alt: "T" },
      { ref: "C", alt: "T" },
      { pval: 1e-20, beta: 0.4, se: 0.04, af: 0.2, effectScale: "binary_unconfirmed" },
    );
    expect(unconfirmed.alignedBeta).toBe(0.4);
    expect(unconfirmed.alignedOr).toBeNull();
    expect(unconfirmed.alignedOrCi95).toBeNull();
    expect(effectScaleLabel("binary_unconfirmed")).toBe("Binary β (source scale)");
  });

  it("swaps target orientation cleanly and detects documented cohort overlaps", () => {
    expect(swapOrientation({ ref: "c", alt: "t" })).toEqual({ ref: "T", alt: "C" });

    expect(detectCohortOverlaps(["ukb-topmed", "bbj", "qgp"])).toEqual([]);
    const overlaps = detectCohortOverlaps(["ukb-topmed", "ukb-saige", "finngen-r13", "finngen-mvp-ukbb", "estbb", "estbb-ukb-nmr"]);
    expect(overlaps.map((entry) => entry.id)).toEqual(["ukb", "finngen", "estbb"]);
    expect(overlaps[0].datasetIds).toEqual(["ukb-topmed", "ukb-saige", "estbb-ukb-nmr", "finngen-mvp-ukbb"]);

    const bbjMetaOverlap = detectCohortOverlaps(["ukb-topmed", "bbj"], { bbjExternalMeta: true });
    expect(bbjMetaOverlap.map((entry) => entry.id)).toEqual(["bbj-external-meta"]);
    expect(bbjMetaOverlap[0].datasetIds).toEqual(["bbj", "ukb-topmed"]);
  });

  it("inverts matched palindromic SNVs cleanly on user displayFlip while still failing closed on cross-cohort palindromic swaps", () => {
    const flippedDisplay = alignAssociationStats(
      { ref: "A", alt: "T" },
      { ref: "A", alt: "T" },
      { pval: 1e-12, beta: 0.25, se: 0.02, af: 0.18, effectScale: "log_odds" },
      { displayFlipped: true },
    );
    expect(flippedDisplay.classification).toMatchObject({
      status: "flipped",
      sign: -1,
      palindromic: true,
    });
    expect(flippedDisplay.targetRef).toBe("T");
    expect(flippedDisplay.targetAlt).toBe("A");
    expect(flippedDisplay.alignedBeta).toBe(-0.25);
    expect(flippedDisplay.alignedAf).toBeCloseTo(0.82, 8);
    expect(flippedDisplay.alignedOr).toBeCloseTo(Math.exp(-0.25), 8);

    const swappedCohort = alignAssociationStats(
      { ref: "A", alt: "T" },
      { ref: "T", alt: "A" },
      { pval: 1e-12, beta: -0.25, se: 0.02, af: 0.82, effectScale: "log_odds" },
      { displayFlipped: true },
    );
    expect(swappedCohort.classification).toMatchObject({
      status: "palindromic_ambiguous",
      sign: null,
      palindromic: true,
    });
    expect(swappedCohort.alignedBeta).toBeNull();
    expect(swappedCohort.alignedAf).toBeNull();
  });

  it("resolves confirmed logistic scales for TPMI/EstBB and per-trait scales for mixed cohorts (KoGES, BBJ, CKB)", () => {
    // TPMI: SAIGE logistic for binary phecodes, quantitative for quantitative trait rows (even when num_controls = 0).
    expect(
      resolveEffectScale(
        { id: "tpmi", binaryEffectScale: "log_odds" },
        { cases: 59289, controls: 269125, samples: null },
        { phenocode: "250.2", label: "Type 2 diabetes", category: "endocrine/metabolic" },
      ).scale,
    ).toBe("log_odds");
    expect(
      resolveEffectScale(
        { id: "tpmi", binaryEffectScale: "log_odds" },
        { cases: 140894, controls: 0, samples: null },
        { phenocode: "BUN", label: "Blood urea nitrogen", category: "quantitative trait" },
      ).scale,
    ).toBe("quantitative");

    // EstBB: REGENIE logistic across ICD-10 case-control endpoints.
    expect(
      resolveEffectScale(
        { id: "estbb", binaryEffectScale: "log_odds" },
        { cases: 16492, controls: 189667, samples: null },
        { phenocode: "E11_general", label: "Type 2 diabetes mellitus", category: "E00-E90" },
      ).scale,
    ).toBe("log_odds");

    // KoGES: SAIGE Disease & KoGES-BBJ meta -> log_odds; SPACox survival & TAPE family history -> fail-closed; Biomarkers -> quantitative.
    expect(
      resolveEffectScale(
        { id: "koges", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 5083, controls: 67127, samples: 72210 },
        { phenocode: "KoGES_DM", label: "Diabetes", category: "Disease" },
      ).scale,
    ).toBe("log_odds");
    expect(
      resolveEffectScale(
        { id: "koges", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 50466, controls: 199159, samples: 249625 },
        { phenocode: "META_DM", label: "Diabetes (Meta-analysis)", category: "Meta-analysis with BBJ" },
      ).scale,
    ).toBe("log_odds");
    expect(
      resolveEffectScale(
        { id: "koges", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 5083, controls: 67127, samples: 72210 },
        { phenocode: "SPACox_DM", label: "Diabetes (SPACox)", category: "Survival Analysis" },
      ).scale,
    ).toBe("binary_unconfirmed");
    expect(
      resolveEffectScale(
        { id: "koges", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 5083, controls: 67127, samples: 72210 },
        { phenocode: "TAPE_DM", label: "Diabetes (TAPE)", category: "Incorporating Family History" },
      ).scale,
    ).toBe("binary_unconfirmed");
    expect(
      resolveEffectScale(
        { id: "koges", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: null, controls: null, samples: 72282 },
        { phenocode: "KoGES_BMI", label: "BMI", category: "Biomarker" },
      ).scale,
    ).toBe("quantitative");

    // BBJ: single-chapter ICD10/ATC SAIGE -> log_odds; GxE & multi-trait Shirai2022 -> fail-closed; biomarkers -> quantitative.
    expect(
      resolveEffectScale(
        { id: "bbj", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 45383, controls: 132032, samples: 177415 },
        { phenocode: "T2D", label: "Type 2 diabetes", category: "ICD10 E" },
      ).scale,
    ).toBe("log_odds");
    expect(
      resolveEffectScale(
        { id: "bbj", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 30515, controls: 148211, samples: 178726 },
        { phenocode: "ATC_A10", label: "Drugs used in diabetes", category: "ATC A" },
      ).scale,
    ).toBe("log_odds");
    expect(
      resolveEffectScale(
        { id: "bbj", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 105721, controls: 433663, samples: 539384 },
        {
          phenocode: "Autoimmune_Allergy_BBJ_UKB_Shirai2022",
          label: "Autoimmune & Allergy multi-trait (BBJ & UKB)",
          category: "ICD10 E, J, L, M",
        },
      ).scale,
    ).toBe("binary_unconfirmed");
    expect(
      resolveEffectScale(
        { id: "bbj", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 1000, controls: 10000, samples: 11000 },
        { phenocode: "BMI_GxE", label: "BMI GxE", category: "GxE" },
      ).scale,
    ).toBe("binary_unconfirmed");
    expect(
      resolveEffectScale(
        { id: "bbj", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: null, controls: null, samples: 163835 },
        { phenocode: "BMI", label: "Body mass index", category: "Anthropometric" },
      ).scale,
    ).toBe("quantitative");

    // CKB: quantitative by samples/category; binary fails closed unless explicit oddsRatio is supplied.
    expect(
      resolveEffectScale(
        { id: "ckb", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: null, controls: null, samples: 3968 },
        { phenocode: "ABO", label: "ABO", category: "Plasma proteome" },
      ).scale,
    ).toBe("quantitative");
    expect(
      resolveEffectScale(
        { id: "ckb", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 5000, controls: 90000, samples: 95000 },
        { phenocode: "I21", label: "Acute myocardial infarction", category: "Disease" },
      ).scale,
    ).toBe("binary_unconfirmed");
    expect(
      resolveEffectScale(
        { id: "ckb", binaryEffectScale: undefined, traitScalePolicy: "mixed_per_trait" },
        { cases: 5000, controls: 90000, samples: 95000 },
        { phenocode: "I21", label: "Acute myocardial infarction", category: "Disease", oddsRatio: 1.25 },
      ).scale,
    ).toBe("log_odds");
  });

  it("flags same-ancestry palindromic complementary EAF flips (STRAND_FLIP_SUSPECTED), warns in [0.42, 0.58], and leaves non-palindromic SNVs untouched", () => {
    expect(isPalindromicNearHalf(0.42)).toBe(true);
    expect(isPalindromicNearHalf(0.50)).toBe(true);
    expect(isPalindromicNearHalf(0.58)).toBe(true);
    expect(isPalindromicNearHalf(0.41)).toBe(false);
    expect(isPalindromicNearHalf(0.59)).toBe(false);

    // Clear same-ancestry strand flip: 0.20 vs 0.80 -> STRAND_FLIP_SUSPECTED.
    const flipped = evaluatePalindromicEafConsistency(0.20, 0.80);
    expect(flipped.outcome).toBe("strand_flip_suspected");
    expect(flipped.strandFlipSuspected).toBe(true);
    expect(flipped.code).toBe("STRAND_FLIP_SUSPECTED");
    expect(flipped.palindromicNearHalf).toBe(false);

    // Slight sampling jitter within tolerance: 0.22 vs 0.75 (sum = 0.97, |sum-1| = 0.03 <= 0.15, |diff| = 0.53 >= 0.20).
    expect(evaluatePalindromicEafConsistency(0.22, 0.75).strandFlipSuspected).toBe(true);

    // Consistent same-ancestry EAF: 0.20 vs 0.24 -> consistent.
    const consistent = evaluatePalindromicEafConsistency(0.20, 0.24);
    expect(consistent.outcome).toBe("consistent");
    expect(consistent.strandFlipSuspected).toBe(false);
    expect(consistent.palindromicNearHalf).toBe(false);

    // Uninformative near-half zone [0.42, 0.58]: 0.48 vs 0.52 -> near_half warning only, NOT strand_flip_suspected.
    const nearHalf = evaluatePalindromicEafConsistency(0.48, 0.52);
    expect(nearHalf.outcome).toBe("near_half");
    expect(nearHalf.palindromicNearHalf).toBe(true);
    expect(nearHalf.strandFlipSuspected).toBe(false);

    // Single cohort in near-half band with no peer anchor still flags palindromicNearHalf.
    const soloNearHalf = evaluatePalindromicEafConsistency(null, 0.49);
    expect(soloNearHalf.outcome).toBe("near_half");
    expect(soloNearHalf.palindromicNearHalf).toBe(true);
    expect(soloNearHalf.strandFlipSuspected).toBe(false);

    // Applying guard to a palindromic aligned row fails closed when strand flip is suspected.
    const palAligned = alignAssociationStats(
      { ref: "A", alt: "T" },
      { ref: "A", alt: "T" },
      { pval: 1e-12, beta: -0.25, se: 0.03, af: 0.80, caseAf: 0.78, controlAf: 0.81, effectScale: "log_odds" },
    );
    const guarded = applyPalindromicEafGuard(palAligned, flipped);
    expect(guarded.classification).toMatchObject({
      status: "palindromic_strand_flip_suspected",
      sign: null,
      palindromic: true,
      strandFlipCode: "STRAND_FLIP_SUSPECTED",
    });
    expect(guarded.alignedBeta).toBeNull();
    expect(guarded.alignedSe).toBeNull();
    expect(guarded.ci95).toBeNull();
    expect(guarded.alignedOr).toBeNull();
    expect(guarded.alignedAf).toBeNull();
    expect(guarded.alignedCaseAf).toBeNull();
    expect(guarded.alignedControlAf).toBeNull();

    // Non-palindromic SNV is completely untouched by applyPalindromicEafGuard.
    const nonPal = alignAssociationStats(
      { ref: "C", alt: "T" },
      { ref: "C", alt: "T" },
      { pval: 1e-12, beta: 0.25, se: 0.03, af: 0.80, effectScale: "log_odds" },
    );
    expect(applyPalindromicEafGuard(nonPal, flipped)).toBe(nonPal);
  });

  it("detects Pan-UKBB AFR/CSA/AMR overlaps with ukb-imaging while keeping them disjoint from White-British EUR portals", () => {
    expect(detectCohortOverlaps(["ukb-imaging", "pan-ukbb-afr"]).map((w) => w.id)).toEqual(["ukb-afr-imaging"]);
    expect(detectCohortOverlaps(["ukb-imaging", "pan-ukbb-csa"]).map((w) => w.id)).toEqual(["ukb-csa-imaging"]);
    expect(detectCohortOverlaps(["ukb-imaging", "pan-ukbb-amr"]).map((w) => w.id)).toEqual(["ukb-amr-imaging"]);
    // Pairwise disjoint across Pan-UKBB strata and White-British EUR portals
    expect(
      detectCohortOverlaps(["finngen-r13", "ukb-saige", "bbj", "tpmi", "pan-ukbb-afr", "pan-ukbb-csa", "pan-ukbb-amr"]),
    ).toEqual([]);
  });

  it("applies the canonical fail-closed isKogesBbjOverlapTrait rule and expanded BBJ_EXTERNAL_META_PEERS", () => {
    // Confirmed BBJ-KoGES overlap traits -> true.
    expect(isKogesBbjOverlapTrait("META_DM", "Diabetes (Meta-analysis)", "Meta-analysis with BBJ")).toBe(true);
    expect(isKogesBbjOverlapTrait("meta_cad", "CAD")).toBe(true);
    expect(isKogesBbjOverlapTrait("CUSTOM_DM", "Meta-analysis with BBJ")).toBe(true);
    expect(isKogesBbjOverlapTrait("KoGES_DM", "Diabetes (Meta-analysis)")).toBe(true);
    expect(isKogesBbjOverlapTrait("KoGES_META_DM", "Diabetes")).toBe(true);

    // Confirmed native KoGES-only traits -> false (including words like "Metabolic" that must not false-positive on "meta").
    expect(isKogesBbjOverlapTrait("KoGES_DM", "Diabetes", "Disease")).toBe(false);
    expect(isKogesBbjOverlapTrait("KoGES_BMI", "Body mass index", "Biomarker")).toBe(false);
    expect(isKogesBbjOverlapTrait("KoGES_METS", "Metabolic syndrome", "Endocrine/metabolic")).toBe(false);

    // Missing or unrecognized KoGES codes -> fail closed (true).
    expect(isKogesBbjOverlapTrait(undefined, undefined)).toBe(true);
    expect(isKogesBbjOverlapTrait(null, null)).toBe(true);
    expect(isKogesBbjOverlapTrait("", "")).toBe(true);
    expect(isKogesBbjOverlapTrait("250.2", "Type 2 diabetes")).toBe(true);
    expect(isKogesBbjOverlapTrait("SPACox_DM", "Diabetes (SPACox)")).toBe(true);
    expect(isKogesBbjOverlapTrait("TAPE_DM", "Diabetes (TAPE)")).toBe(true);

    // Expanded BBJ_EXTERNAL_META_PEERS covers estbb, ckb, koges, mgi-biovu, tpmi alongside the original 9 peers.
    for (const peer of [
      "ukb-topmed",
      "ukb-saige",
      "ukb-imaging",
      "estbb",
      "estbb-ukb-nmr",
      "finngen-r13",
      "finngen-mvp-ukbb",
      "mgi-biovu",
      "ckb",
      "koges",
      "tpmi",
      "pan-ukbb-afr",
      "pan-ukbb-csa",
      "pan-ukbb-amr",
    ]) {
      expect(BBJ_EXTERNAL_META_PEERS).toContain(peer);
      const overlaps = detectCohortOverlaps(["bbj", peer], {
        bbjExternalMeta: true,
        kogesBbjMeta: false,
      });
      expect(overlaps.map((w) => w.id)).toContain("bbj-external-meta");
    }
  });
});
