import { describe, expect, it } from "vitest";
import {
  cohortsHaveOverlap,
  computeHierarchicalHeterogeneity,
  decomposeEafVsBetaVariance,
  estimatePauleMandelRandomEffects,
  resolveCohortOverlapPolicy,
  selectMaximalIndependentSubset,
  UNKNOWN_LOCAL_OVERLAP_REASON,
  type HeterogeneityCohortInput,
} from "./heterogeneity";

function makeCohort(
  patch: Partial<HeterogeneityCohortInput> & { datasetId: string; beta: number; se: number },
): HeterogeneityCohortInput {
  return {
    shortName: patch.datasetId,
    ancestryGroup: "European",
    genomeBuild: "GRCh38",
    effectScale: "log_odds",
    eaf: 0.25,
    effectiveN: 200_000,
    ...patch,
  };
}

describe("Zero-overlap MIS selector and hierarchical Cochran Q / EAF-vs-beta decomposition", () => {
  it("selects the exact Maximum Independent Set over UKB, FinnGen, EstBB, and BBJ-KoGES conflict cliques", () => {
    const allLogOdds: HeterogeneityCohortInput[] = [
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.32, se: 0.015, effectiveN: 400_000 }),
      makeCohort({ datasetId: "ukb-saige", ancestryGroup: "European", genomeBuild: "GRCh37", beta: 0.31, se: 0.016, effectiveN: 390_000 }),
      makeCohort({ datasetId: "finngen-r13", ancestryGroup: "European", beta: 0.29, se: 0.014, effectiveN: 500_000 }),
      makeCohort({ datasetId: "estbb", ancestryGroup: "European", beta: 0.28, se: 0.022, effectiveN: 206_000 }),
      makeCohort({ datasetId: "finngen-mvp-ukbb", ancestryGroup: "Multi-ancestry", beta: 0.30, se: 0.008, effectiveN: 1_550_000 }),
      makeCohort({ datasetId: "clsa", ancestryGroup: "Multi-ancestry", beta: 0.26, se: 0.06, effectiveN: 26_622 }),
      makeCohort({ datasetId: "tpmi", ancestryGroup: "East Asian", beta: 0.24, se: 0.02, effectiveN: 328_000 }),
      makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", genomeBuild: "GRCh37", beta: 0.25, se: 0.025, effectiveN: 177_000 }),
      makeCohort({ datasetId: "koges", ancestryGroup: "East Asian", genomeBuild: "GRCh37", phenocode: "KoGES_DM", category: "Disease", beta: 0.22, se: 0.04, effectiveN: 72_210 }),
    ];

    const mis = selectMaximalIndependentSubset(allLogOdds, "log_odds");
    const ids = mis.selected.map((c) => c.datasetId).sort();
    // Exact MIS chooses ukb-topmed + finngen-r13 + estbb + clsa + tpmi + bbj + koges (7 strictly zero-overlap cohorts),
    // excluding ukb-saige (overlaps ukb-topmed) and finngen-mvp-ukbb (overlaps both UKB and FinnGen).
    expect(ids).toEqual(["bbj", "clsa", "estbb", "finngen-r13", "koges", "tpmi", "ukb-topmed"]);
    expect(mis.excludedForOverlap.map((e) => e.datasetId).sort()).toEqual(["finngen-mvp-ukbb", "ukb-saige"]);

    // Verify ZERO pairwise overlaps inside the selected MIS!
    for (let i = 0; i < mis.selected.length; i += 1) {
      for (let j = i + 1; j < mis.selected.length; j += 1) {
        expect(cohortsHaveOverlap(mis.selected[i], mis.selected[j])).toBeNull();
      }
    }

    // When KoGES is a META_* trait, BBJ and KoGES conflict -> MIS drops the smaller one (KoGES) cleanly.
    const withKogesMeta = allLogOdds.map((c) =>
      c.datasetId === "koges" ? { ...c, phenocode: "META_DM", category: "Meta-analysis with BBJ" } : c,
    );
    const misMeta = selectMaximalIndependentSubset(withKogesMeta, "log_odds");
    const metaIds = misMeta.selected.map((c) => c.datasetId);
    expect(metaIds.includes("bbj") && metaIds.includes("koges")).toBe(false);
    expect(metaIds).toHaveLength(6);
  });

  it("satisfies exact Q_total = Q_within + Q_between and df_total = df_within + df_between against analytical subgroup values", () => {
    // 2 EUR cohorts (beta = 0.30, 0.34, se = 0.02 -> w = 2500 each, mean = 0.32, Q_within_EUR = 2)
    // 2 EAS cohorts (beta = 0.10, 0.14, se = 0.02 -> w = 2500 each, mean = 0.12, Q_within_EAS = 2)
    // Overall mean = 0.22; Q_within = 4 (df = 2); Q_between = 5000*(0.1)^2 + 5000*(-0.1)^2 = 100 (df = 1); Q_total = 104 (df = 3).
    const cohorts: HeterogeneityCohortInput[] = [
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.30, se: 0.02, eaf: 0.30 }),
      makeCohort({ datasetId: "finngen-r13", ancestryGroup: "European", beta: 0.34, se: 0.02, eaf: 0.28 }),
      makeCohort({ datasetId: "tpmi", ancestryGroup: "East Asian", beta: 0.10, se: 0.02, eaf: 0.04 }),
      makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", beta: 0.14, se: 0.02, eaf: 0.03 }),
    ];

    const res = computeHierarchicalHeterogeneity(cohorts, "log_odds");
    expect(res).not.toBeNull();
    expect(res!.pooledBeta).toBeCloseTo(0.22, 12);
    expect(res!.qTotal).toBeCloseTo(104, 10);
    expect(res!.qWithin).toBeCloseTo(4, 10);
    expect(res!.qBetween).toBeCloseTo(100, 10);
    expect(res!.qWithin + res!.qBetween).toBeCloseTo(res!.qTotal, 12);
    expect(res!.dfTotal).toBe(3);
    expect(res!.dfWithin).toBe(2);
    expect(res!.dfBetween).toBe(1);
    // Exact chi-square(df=2) upper tail = exp(-Q/2) = exp(-2)
    expect(res!.pWithin).toBeCloseTo(Math.exp(-2), 12);
    expect(res!.pBetween!).toBeLessThan(1e-20);
    expect(res!.i2Total).toBeCloseTo((104 - 3) / 104, 12);
    expect(res!.i2Within).toBeCloseTo((4 - 2) / 4, 12);
    expect(res!.i2Between).toBeCloseTo((100 - 1) / 100, 12);

    // Strictly refuses mixed scales: passing 1 log_odds + 1 quantitative returns null for log_odds!
    const mixed = [
      makeCohort({ datasetId: "ukb-topmed", beta: 0.30, se: 0.02, effectScale: "log_odds" }),
      makeCohort({ datasetId: "bbj", beta: 0.10, se: 0.02, effectScale: "quantitative" }),
    ];
    expect(computeHierarchicalHeterogeneity(mixed, "log_odds")).toBeNull();
    expect(computeHierarchicalHeterogeneity(mixed, "quantitative")).toBeNull();
  });

  it("attributes cross-cohort h^2 dispersion cleanly between EAF shift and beta shift via exact Shapley identity", () => {
    // Pure EAF shift (identical beta = 0.30, EAF 0.30 vs 0.03 -> 100% EAF, 0% beta).
    const pureEaf = decomposeEafVsBetaVariance([
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.30, se: 0.02, eaf: 0.30 }),
      makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", beta: 0.30, se: 0.02, eaf: 0.03 }),
    ]);
    expect(pureEaf!.eafDispersionShare).toBeCloseTo(1, 12);
    expect(pureEaf!.betaDispersionShare).toBeCloseTo(0, 12);

    // Pure beta shift (identical EAF = 0.25, beta 0.30 vs 0.10 -> 0% EAF, 100% beta).
    const pureBeta = decomposeEafVsBetaVariance([
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.30, se: 0.02, eaf: 0.25 }),
      makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", beta: 0.10, se: 0.02, eaf: 0.25 }),
    ]);
    expect(pureBeta!.eafDispersionShare).toBeCloseTo(0, 12);
    expect(pureBeta!.betaDispersionShare).toBeCloseTo(1, 12);

    // Mixed shift sums to 1 identically.
    const mixed = decomposeEafVsBetaVariance([
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.32, se: 0.02, eaf: 0.29 }),
      makeCohort({ datasetId: "tpmi", ancestryGroup: "East Asian", beta: 0.22, se: 0.02, eaf: 0.035 }),
    ]);
    expect(mixed!.eafDispersionShare + mixed!.betaDispersionShare).toBeCloseTo(1, 12);
    expect(mixed!.h2FoldRatio!).toBeGreaterThan(10);
  });

  it("computes exact Paule-Mandel tau^2 solving Q(tau^2) = k - 1 and returns tau^2 = 0 under homogeneity", () => {
    // Homogeneous cohorts (Q < k - 1 -> exact tau^2 = 0).
    const homog = [
      { beta: 0.25, se: 0.05 },
      { beta: 0.26, se: 0.05 },
      { beta: 0.24, se: 0.05 },
    ];
    const pmHomog = estimatePauleMandelRandomEffects(homog);
    expect(pmHomog.tau2).toBe(0);
    expect(pmHomog.pooledBeta).toBeCloseTo(0.25, 12);

    // Heterogeneous cohorts (betas = [0.30, 0.34, 0.10, 0.14], se = 0.02 -> Q(0) = 104 >> df = 3).
    // Verify Q(tau^2_PM) === k - 1 = 3 to < 1e-10!
    const hetCohorts = [
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.30, se: 0.02 }),
      makeCohort({ datasetId: "finngen-r13", ancestryGroup: "European", beta: 0.34, se: 0.02 }),
      makeCohort({ datasetId: "tpmi", ancestryGroup: "East Asian", beta: 0.10, se: 0.02 }),
      makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", beta: 0.14, se: 0.02 }),
    ];
    const res = computeHierarchicalHeterogeneity(hetCohorts, "log_odds")!;
    expect(res.tau2PauleMandel).toBeGreaterThan(0.01);
    expect(res.rePooledSe).toBeGreaterThan(res.pooledSe);

    // Direct verification of Paule-Mandel estimating equation Q(tau^2) = k - 1:
    let sumW = 0;
    let sumWB = 0;
    for (const c of hetCohorts) {
      const w = 1 / (c.se * c.se + res.tau2PauleMandel);
      sumW += w;
      sumWB += w * c.beta;
    }
    const mu = sumWB / sumW;
    const qAtTau2 = hetCohorts.reduce((acc, c) => {
      const w = 1 / (c.se * c.se + res.tau2PauleMandel);
      return acc + w * (c.beta - mu) ** 2;
    }, 0);
    expect(qAtTau2).toBeCloseTo(hetCohorts.length - 1, 10);

    // Independent 50-digit Python Decimal golden vector across 7 asymmetric cohorts:
    const asym7 = [
      { beta: 0.312, se: 0.014 },
      { beta: 0.287, se: 0.019 },
      { beta: 0.345, se: 0.028 },
      { beta: 0.198, se: 0.021 },
      { beta: 0.224, se: 0.033 },
      { beta: 0.165, se: 0.047 },
      { beta: 0.251, se: 0.055 },
    ];
    const pmAsym = estimatePauleMandelRandomEffects(asym7);
    expect(pmAsym.tau2).toBeCloseTo(0.003099554540999, 11);
    expect(pmAsym.pooledBeta).toBeCloseTo(0.259998168457847, 11);
    expect(pmAsym.pooledSe).toBeCloseTo(0.024092916385991, 11);

    // Sampling-variance bias correction in EAF-vs-beta decomposition: a small noisy cohort
    // (beta = 0.05, se = 0.15 -> beta^2 - se^2 <= 0) has bias-corrected h2Contribution = 0.
    const noisy = decomposeEafVsBetaVariance([
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.30, se: 0.01, eaf: 0.30 }),
      makeCohort({ datasetId: "qgp", ancestryGroup: "Middle Eastern", beta: 0.05, se: 0.15, eaf: 0.28 }),
    ])!;
    expect(noisy.perCohort.find((p) => p.datasetId === "qgp")?.h2Contribution).toBe(0);
  });

  it("fails closed on missing/unrecognized KoGES trait codes and detects expanded BBJ external-meta peers", () => {
    const bbj = makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", beta: 0.25, se: 0.025 });
    const kogesNative = makeCohort({
      datasetId: "koges",
      ancestryGroup: "East Asian",
      phenocode: "KoGES_DM",
      label: "Diabetes",
      category: "Disease",
      beta: 0.22,
      se: 0.04,
    });
    const kogesUnknown = makeCohort({
      datasetId: "koges",
      ancestryGroup: "East Asian",
      phenocode: "UNKNOWN_DM",
      label: "Diabetes",
      beta: 0.22,
      se: 0.04,
    });
    const kogesMissing = makeCohort({
      datasetId: "koges",
      ancestryGroup: "East Asian",
      beta: 0.22,
      se: 0.04,
    });

    expect(cohortsHaveOverlap(bbj, kogesNative)).toBeNull();
    expect(cohortsHaveOverlap(bbj, kogesUnknown)).toBe("Potential BBJ-KoGES meta-analysis overlap");
    expect(cohortsHaveOverlap(bbj, kogesMissing)).toBe("Potential BBJ-KoGES meta-analysis overlap");

    const misUnknown = selectMaximalIndependentSubset([bbj, kogesUnknown], "log_odds");
    expect(misUnknown.selected).toHaveLength(1);
    expect(misUnknown.excludedForOverlap).toHaveLength(1);

    const bbjExternalMeta = makeCohort({
      datasetId: "bbj",
      ancestryGroup: "East Asian",
      externalMetaTrait: true,
      beta: 0.28,
      se: 0.015,
    });
    for (const peerId of ["estbb", "ckb", "koges", "mgi-biovu", "tpmi"]) {
      const peer = makeCohort({
        datasetId: peerId,
        ancestryGroup: peerId === "estbb" || peerId === "mgi-biovu" ? "European" : "East Asian",
        phenocode: peerId === "koges" ? "KoGES_DM" : "T2D",
        beta: 0.24,
        se: 0.02,
      });
      expect(cohortsHaveOverlap(bbjExternalMeta, peer)).toBe("BBJ cross-biobank meta-analysis overlap");
    }
  });

  it("enforces fail-closed unknown-overlap policy for undeclared local cohorts and honors custodian overlapGroups / declaredDisjointPublic", () => {
    const ukb = makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.30, se: 0.02, effectiveN: 400_000 });
    const bbj = makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", beta: 0.24, se: 0.025, effectiveN: 177_000 });

    // Undeclared local cohort defaults to overlapPolicy = "unknown" and is excluded upfront even with massive N.
    const undeclaredLocal = makeCohort({
      datasetId: "local",
      shortName: "Local",
      ancestryGroup: "Unverified",
      beta: 0.28,
      se: 0.005,
      effectiveN: 5_000_000,
    });
    expect(resolveCohortOverlapPolicy(undeclaredLocal)).toBe("unknown");
    expect(cohortsHaveOverlap(undeclaredLocal, ukb)).toBe(UNKNOWN_LOCAL_OVERLAP_REASON);

    const misWithUndeclared = selectMaximalIndependentSubset([ukb, bbj, undeclaredLocal], "log_odds");
    expect(misWithUndeclared.selected.map((c) => c.datasetId).sort()).toEqual(["bbj", "ukb-topmed"]);
    expect(misWithUndeclared.excludedForOverlap).toEqual([
      {
        datasetId: "local",
        shortName: "Local",
        conflictsWith: ["bbj", "ukb-topmed"],
        reason: UNKNOWN_LOCAL_OVERLAP_REASON,
      },
    ]);

    // Single public cohort + undeclared local cannot compute heterogeneity (< 2 verified independent cohorts).
    expect(computeHierarchicalHeterogeneity([ukb, undeclaredLocal], "log_odds")).toBeNull();

    // Confirmed custodian attestation `declaredDisjointPublic: true` allows local into MIS.
    const disjointLocal = makeCohort({
      datasetId: "local",
      shortName: "Local EAS Cohort",
      ancestryGroup: "East Asian",
      declaredDisjointPublic: true,
      beta: 0.26,
      se: 0.03,
      effectiveN: 50_000,
    });
    expect(resolveCohortOverlapPolicy(disjointLocal)).toBe("known");
    expect(cohortsHaveOverlap(disjointLocal, ukb)).toBeNull();
    const misWithDisjoint = selectMaximalIndependentSubset([ukb, bbj, disjointLocal], "log_odds");
    expect(misWithDisjoint.selected.map((c) => c.datasetId).sort()).toEqual(["bbj", "local", "ukb-topmed"]);
    expect(misWithDisjoint.excludedForOverlap).toEqual([]);

    // Custodian-declared `overlapGroups: ["ukb"]` conflicts with UKB members while staying disjoint from BBJ.
    const ukbOverlapLocal = makeCohort({
      datasetId: "local",
      shortName: "Local UKB Substudy",
      ancestryGroup: "European",
      overlapGroups: ["ukb"],
      beta: 0.31,
      se: 0.04,
      effectiveN: 50_000,
    });
    expect(cohortsHaveOverlap(ukbOverlapLocal, ukb)).toBe("UK Biobank sample overlap");
    expect(cohortsHaveOverlap(ukbOverlapLocal, bbj)).toBeNull();
    const misWithUkbLocal = selectMaximalIndependentSubset([ukb, bbj, ukbOverlapLocal], "log_odds");
    expect(misWithUkbLocal.selected.map((c) => c.datasetId).sort()).toEqual(["bbj", "ukb-topmed"]);
    expect(misWithUkbLocal.excludedForOverlap).toEqual([
      {
        datasetId: "local",
        shortName: "Local UKB Substudy",
        conflictsWith: ["ukb-topmed"],
        reason: "UK Biobank sample overlap",
      },
    ]);
  });

  it("keeps disjoint Multi-ancestry cohorts in Q_total / Paule-Mandel RE while restricting Q_within / Q_between strictly to verified single-ancestry groups", () => {
    // EUR (0.30, 0.34 -> mean 0.32) and EAS (0.30, 0.34 -> mean 0.32) have ZERO between-ancestry difference.
    // Adding a disjoint Multi-ancestry cohort (clsa, beta = -0.20) MUST enter Q_total & tau^2,
    // while Q_between stays identically 0 (I^2_between = 0) and subgroups excludes "Multi-ancestry"!
    const cohorts: HeterogeneityCohortInput[] = [
      makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", beta: 0.30, se: 0.02, eaf: 0.30 }),
      makeCohort({ datasetId: "finngen-r13", ancestryGroup: "European", beta: 0.34, se: 0.02, eaf: 0.28 }),
      makeCohort({ datasetId: "tpmi", ancestryGroup: "East Asian", beta: 0.30, se: 0.02, eaf: 0.04 }),
      makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", beta: 0.34, se: 0.02, eaf: 0.03 }),
      makeCohort({ datasetId: "clsa", ancestryGroup: "Multi-ancestry", beta: -0.20, se: 0.04, eaf: 0.25 }),
    ];

    const res = computeHierarchicalHeterogeneity(cohorts, "log_odds")!;
    expect(res.cohortCount).toBe(5);
    expect(res.dfTotal).toBe(4);
    expect(res.qTotal).toBeGreaterThan(150);
    expect(res.tau2PauleMandel).toBeGreaterThan(0.01);
    expect(res.ancestryGroupCount).toBe(2);
    expect(res.subgroups.map((s) => s.ancestryGroup).sort()).toEqual(["East Asian", "European"]);
    expect(res.dfWithin).toBe(2);
    expect(res.qWithin).toBeCloseTo(4, 10);
    expect(res.dfBetween).toBe(1);
    expect(res.qBetween).toBeCloseTo(0, 12);
    expect(res.i2Between).toBe(0);

    // Multi-ancestry-only pair computes overall Q_total / RE without fabricating subgroups or negative dfBetween.
    const multiOnly = computeHierarchicalHeterogeneity(
      [
        makeCohort({ datasetId: "clsa", ancestryGroup: "Multi-ancestry", beta: 0.30, se: 0.04 }),
        makeCohort({ datasetId: "ukb-imaging", ancestryGroup: "Multi-ancestry", beta: 0.10, se: 0.04 }),
      ],
      "log_odds",
    )!;
    expect(multiOnly.cohortCount).toBe(2);
    expect(multiOnly.dfTotal).toBe(1);
    expect(multiOnly.qTotal).toBeCloseTo(12.5, 10);
    expect(multiOnly.subgroups).toEqual([]);
    expect(multiOnly.ancestryGroupCount).toBe(0);
    expect(multiOnly.dfWithin).toBe(0);
    expect(multiOnly.dfBetween).toBe(0);
    expect(multiOnly.pBetween).toBeNull();
    expect(multiOnly.i2Between).toBe(0);
  });

  it("scales BigInt MIS bitmasks cleanly past 31 datasets without 32-bit overflow", () => {
    const many: HeterogeneityCohortInput[] = [];
    for (let i = 0; i < 33; i += 1) {
      many.push(
        makeCohort({
          datasetId: `cohort-${String(i).padStart(2, "0")}`,
          ancestryGroup: i % 2 === 0 ? "European" : "East Asian",
          beta: 0.25,
          se: 0.02,
          effectiveN: 100_000,
        }),
      );
    }
    // Add two conflicting cohorts at indices 33 and 34 (beyond 32-bit integer shift width!).
    many.push(
      makeCohort({
        datasetId: "z-conflict-a",
        ancestryGroup: "European",
        overlapGroups: ["shared-consortium"],
        beta: 0.26,
        se: 0.02,
        effectiveN: 250_000,
      }),
    );
    many.push(
      makeCohort({
        datasetId: "z-conflict-b",
        ancestryGroup: "European",
        overlapGroups: ["shared-consortium"],
        beta: 0.24,
        se: 0.03,
        effectiveN: 80_000,
      }),
    );

    const mis = selectMaximalIndependentSubset(many, "log_odds");
    expect(mis.selected).toHaveLength(34);
    expect(mis.selected.some((c) => c.datasetId === "z-conflict-a")).toBe(true);
    expect(mis.selected.some((c) => c.datasetId === "z-conflict-b")).toBe(false);
    expect(mis.excludedForOverlap).toEqual([
      {
        datasetId: "z-conflict-b",
        shortName: "z-conflict-b",
        conflictsWith: ["z-conflict-a"],
        reason: "Declared sample overlap (shared-consortium)",
      },
    ]);
  });
});
