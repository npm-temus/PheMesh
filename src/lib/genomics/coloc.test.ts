import { describe, expect, it } from "vitest";
import {
  COLOC_CC_PRIOR_VAR,
  combineAbfPosteriors,
  detectClampedPvalCeiling,
  estimateSdY,
  isHlaRegion,
  runColocAbf,
  selectCohortLeadSnp,
  wakefieldLogAbf,
  type ColocDatasetInput,
  type ColocSnpInput,
} from "./coloc";
import { mlogpFromZ } from "./normal-math";

function makeSnp(patch: Partial<ColocSnpInput> & { pos: number; beta: number; se: number }): ColocSnpInput {
  const z = Math.abs(patch.beta / patch.se);
  const mlogp = patch.mlogp ?? mlogpFromZ(z);
  const pval = patch.pval !== undefined ? patch.pval : mlogp >= 323 ? 0 : Math.pow(10, -mlogp);
  return {
    chrom: "10",
    ref: "C",
    alt: "T",
    af: 0.25,
    maf: 0.25,
    pval,
    mlogp,
    ...patch,
  };
}

describe("Wakefield coloc.abf, sdY.est, and cross-ancestry credible-set narrowing", () => {
  it("matches exact analytical R coloc:::sdY.est and coloc::coloc.abf posteriors to < 1e-12", () => {
    // 1. Exact sdY.est parity: if true sdY = 2.5 and vbeta = sdY^2 / (2 * N * maf * (1 - maf)),
    // estimateSdY recovers 2.5 to machine precision.
    const trueSdY = 2.5;
    const n = 50_000;
    const mafs = [0.05, 0.12, 0.22, 0.35, 0.48];
    const sdYInputs = mafs.map((maf) => ({
      maf,
      n,
      vbeta: (trueSdY * trueSdY) / (2 * n * maf * (1 - maf)),
    }));
    expect(estimateSdY(sdYInputs)).toBeCloseTo(trueSdY, 12);

    // Fails closed (returns null, never defaults to 1) when MAF or SNPs are missing.
    expect(estimateSdY([{ vbeta: 0.001, maf: null, n: 50_000 }])).toBeNull();
    expect(estimateSdY(sdYInputs.slice(0, 2))).toBeNull();

    // 2. Exact Wakefield log-ABF & combine.abf parity (3-SNP closed form):
    // SNP1: beta1 = 0.25, se1 = 0.03; beta2 = 0.22, se2 = 0.035 (shared causal)
    // SNP2: beta1 = 0.02, se1 = 0.03; beta2 = 0.01, se2 = 0.035
    // SNP3: beta1 = -0.01, se1 = 0.03; beta2 = 0.03, se2 = 0.035
    const W = COLOC_CC_PRIOR_VAR; // 0.04
    const b1 = [0.25, 0.02, -0.01];
    const s1 = [0.03, 0.03, 0.03];
    const b2 = [0.22, 0.01, 0.03];
    const s2 = [0.035, 0.035, 0.035];

    const l1 = b1.map((b, i) => wakefieldLogAbf(b, s1[i], W));
    const l2 = b2.map((b, i) => wakefieldLogAbf(b, s2[i], W));

    // Reference brute-force exact calculation in linear space (safe for moderate Z ~ 8):
    const abf1 = l1.map(Math.exp);
    const abf2 = l2.map(Math.exp);
    const sum1 = abf1.reduce((a, c) => a + c, 0);
    const sum2 = abf2.reduce((a, c) => a + c, 0);
    const sumDiag = abf1.reduce((a, c, i) => a + c * abf2[i], 0);
    const sumOffDiag = sum1 * sum2 - sumDiag;
    const p1 = 1e-4;
    const p2 = 1e-4;
    const p12 = 1e-5;
    const rawH = [1, p1 * sum1, p2 * sum2, p1 * p2 * sumOffDiag, p12 * sumDiag];
    const rawSum = rawH.reduce((a, c) => a + c, 0);

    const post = combineAbfPosteriors(l1, l2, { p1, p2, p12 });
    expect(post.ppH0).toBeCloseTo(rawH[0] / rawSum, 12);
    expect(post.ppH1).toBeCloseTo(rawH[1] / rawSum, 12);
    expect(post.ppH2).toBeCloseTo(rawH[2] / rawSum, 12);
    expect(post.ppH3).toBeCloseTo(rawH[3] / rawSum, 12);
    expect(post.ppH4).toBeCloseTo(rawH[4] / rawSum, 12);
    expect(post.ppH0 + post.ppH1 + post.ppH2 + post.ppH3 + post.ppH4).toBeCloseTo(1, 14);
    expect(post.ppH4).toBeGreaterThan(0.99);

    // Extreme Z = 40 stability test (no NaN, no Infinity, no H3 catastrophic cancellation).
    const extremePost = combineAbfPosteriors(
      [wakefieldLogAbf(0.8, 0.02, W), wakefieldLogAbf(0.05, 0.02, W), wakefieldLogAbf(0.01, 0.02, W)],
      [wakefieldLogAbf(0.75, 0.02, W), wakefieldLogAbf(0.04, 0.02, W), wakefieldLogAbf(0.02, 0.02, W)],
    );
    expect(Number.isFinite(extremePost.ppH3)).toBe(true);
    expect(Number.isFinite(extremePost.ppH4)).toBe(true);
    expect(extremePost.ppH4).toBeGreaterThan(0.9999);
    expect(extremePost.ppH0 + extremePost.ppH1 + extremePost.ppH2 + extremePost.ppH3 + extremePost.ppH4).toBeCloseTo(1, 14);
  });

  it("narrows 95% credible sets across European and East Asian LD blocks without external LD matrices", () => {
    // Causal SNP at pos 1000.
    // In EUR, SNPs 1000, 1010, 1020, 1030, 1040 are in tight LD (all high Z ~ 7.0 -> EUR 95% CS size = 5).
    // In EAS, SNPs 1000, 1050, 1060, 1070 are in tight LD (all high Z ~ 7.0 -> EAS 95% CS size = 4),
    // while EUR-only LD tags (1010..1040) are weak in EAS and EAS-only LD tags (1050..1070) are weak in EUR.
    // Joint SNP.PP_H4 ∝ ABF_EUR * ABF_EAS isolates pos 1000 to a 1-SNP 95% credible set!
    const eurSnps: ColocSnpInput[] = [
      makeSnp({ pos: 1000, beta: 0.28, se: 0.04, af: 0.30 }), // causal (shared)
      makeSnp({ pos: 1010, beta: 0.278, se: 0.04, af: 0.30 }), // EUR LD tag
      makeSnp({ pos: 1020, beta: 0.276, se: 0.04, af: 0.29 }), // EUR LD tag
      makeSnp({ pos: 1030, beta: 0.275, se: 0.04, af: 0.31 }), // EUR LD tag
      makeSnp({ pos: 1040, beta: 0.274, se: 0.04, af: 0.30 }), // EUR LD tag
      makeSnp({ pos: 1050, beta: 0.04, se: 0.04, af: 0.20 }), // weak in EUR
      makeSnp({ pos: 1060, beta: 0.03, se: 0.04, af: 0.21 }),
      makeSnp({ pos: 1070, beta: 0.02, se: 0.04, af: 0.19 }),
      makeSnp({ pos: 2000, beta: 0.01, se: 0.04, af: 0.25 }),
    ];

    const easSnps: ColocSnpInput[] = [
      // Flip REF/ALT at pos 1000 in EAS to confirm harmonization aligns cleanly!
      makeSnp({ pos: 1000, ref: "T", alt: "C", beta: -0.28, se: 0.04, af: 0.85 }),
      makeSnp({ pos: 1010, beta: 0.03, se: 0.04, af: 0.15 }), // weak in EAS
      makeSnp({ pos: 1020, beta: 0.02, se: 0.04, af: 0.16 }),
      makeSnp({ pos: 1030, beta: 0.01, se: 0.04, af: 0.14 }),
      makeSnp({ pos: 1040, beta: 0.02, se: 0.04, af: 0.15 }),
      makeSnp({ pos: 1050, beta: 0.278, se: 0.04, af: 0.15 }), // EAS LD tag
      makeSnp({ pos: 1060, beta: 0.276, se: 0.04, af: 0.15 }),
      makeSnp({ pos: 1070, beta: 0.275, se: 0.04, af: 0.14 }),
      makeSnp({ pos: 2000, beta: 0.01, se: 0.04, af: 0.20 }),
    ];

    const eur: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 400_000,
      s: 0.15,
      snps: eurSnps,
    };
    const eas: ColocDatasetInput = {
      datasetId: "tpmi",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 320_000,
      s: 0.18,
      snps: easSnps,
    };

    const res = runColocAbf(eur, eas, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 2500,
      minOverlapSnps: 2,
    });

    expect(res.status).toBe("ok");
    expect(res.verdict).toBe("colocalized_h4");
    expect(res.posteriors!.ppH4).toBeGreaterThan(0.95);
    expect(res.priorRobustH4).toBe(true);
    expect(res.priorSensitivity).toHaveLength(4);
    expect(res.harmonization.flippedSnps).toBe(1);
    expect(res.cohort1Cs!.csSize).toBe(5);
    expect(res.cohort2Cs!.csSize).toBe(4);
    expect(res.jointCsSize).toBe(1);
    expect(res.jointCs[0].pos).toBe(1000);
    expect(res.jointCs[0].pip).toBeGreaterThan(0.99);
    expect(res.csNarrowingFactor.vsMinSingleCs).toBe(4);
    expect(res.csNarrowingFactor.vsCohort1Cs).toBe(5);
  });

  it("distinguishes H3 distinct causal signals, enforces >=80% CS coverage gate, HLA exclusion, SPA_DISCORDANCE with underflowed mlogp=450, and MULTI_SIGNAL_WARNING", () => {
    // 1. Distinct signals (H3 >= 0.8) + MULTI_SIGNAL_WARNING when secondary signal has r^2 < 0.1 and p < 1e-5.
    const c1: ColocDatasetInput = {
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "quant",
      n: 599_249,
      snps: [
        makeSnp({ pos: 1000, beta: 0.18, se: 0.012, af: 0.25, r2ToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: 0.09, se: 0.012, af: 0.25, r2ToLead: 0.02 }), // secondary independent signal (p < 1e-13, r2 < 0.1)
        makeSnp({ pos: 2000, beta: 0.005, se: 0.012, af: 0.25, r2ToLead: 0.01 }),
        makeSnp({ pos: 2500, beta: 0.002, se: 0.012, af: 0.25, r2ToLead: 0.01 }),
      ],
    };
    const c2: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 500_000,
      s: 0.12,
      snps: [
        makeSnp({ pos: 1000, beta: 0.004, se: 0.02, af: 0.25, r2ToLead: 0.05 }),
        makeSnp({ pos: 1500, beta: 0.003, se: 0.02, af: 0.25, r2ToLead: 0.01 }),
        makeSnp({ pos: 2000, beta: 0.30, se: 0.02, af: 0.25, r2ToLead: 1.0 }), // distinct peak at 2000!
        makeSnp({ pos: 2500, beta: 0.01, se: 0.02, af: 0.25, r2ToLead: 0.01 }),
      ],
    };

    const h3Res = runColocAbf(c1, c2, {
      targetBuild: "GRCh38",
      windowChrom: "1",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(h3Res.status).toBe("ok");
    expect(h3Res.verdict).toBe("distinct_signals_h3");
    expect(h3Res.posteriors!.ppH3).toBeGreaterThan(0.95);
    expect(h3Res.cohort1SdY).not.toBeNull();
    expect(h3Res.flags).toContain("MULTI_SIGNAL_WARNING");
    expect(h3Res.multiSignalWarnings[0]).toMatchObject({
      cohort: 1,
      secondaryPos: 1500,
      r2ToLead: 0.02,
    });

    // 2. Coverage gate (< 80% CS mass retained when lead SNP is missing in Cohort 2 -> COVERAGE_GATE_FAILED).
    const sparseC2: ColocDatasetInput = {
      ...c2,
      datasetId: "mgi-biovu",
      snps: c2.snps.filter((s) => s.pos !== 1000), // drops cohort 1's dominant lead peak!
    };
    const gated = runColocAbf(c1, sparseC2, {
      targetBuild: "GRCh38",
      windowChrom: "1",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(gated.status).toBe("coverage_gate_failed");
    expect(gated.verdict).toBe("inconclusive_coverage_gate");
    expect(gated.blockCode).toBe("COVERAGE_GATE_FAILED");
    expect(gated.cohort1Cs!.retainedFraction).toBeLessThan(0.05);

    // 3. Default HLA exclusion (`chr6:25-34 Mb` GRCh38 / `25-33.5 Mb` GRCh37).
    expect(isHlaRegion("6", 31_000_000, 31_500_000, "GRCh38")).toBe(true);
    expect(isHlaRegion("6", 33_600_000, 33_900_000, "GRCh37")).toBe(false);
    expect(isHlaRegion("6", 33_600_000, 33_900_000, "GRCh38")).toBe(true);
    const hlaBlocked = runColocAbf(c1, c2, {
      targetBuild: "GRCh38",
      windowChrom: "6",
      windowStart: 31_000_000,
      windowEnd: 31_500_000,
    });
    expect(hlaBlocked.status).toBe("blocked");
    expect(hlaBlocked.blockCode).toBe("HLA_EXCLUDED_BY_DEFAULT");

    // 4. SPA_DISCORDANCE with underflowed pval = 0 and mlogp = 450 vs Wald Z = 10 (mlogp ≈ 22.8).
    const spaC1: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 500_000,
      s: 0.05,
      snps: [
        { chrom: "10", pos: 1000, ref: "C", alt: "T", beta: 0.30, se: 0.03, pval: 0, mlogp: 450, af: 0.25 },
        makeSnp({ pos: 1100, beta: 0.02, se: 0.03, af: 0.25 }),
        makeSnp({ pos: 1200, beta: 0.01, se: 0.03, af: 0.25 }),
      ],
    };
    const spaC2: ColocDatasetInput = {
      ...spaC1,
      datasetId: "ukb-topmed",
      snps: [
        makeSnp({ pos: 1000, beta: 0.28, se: 0.03, af: 0.25 }),
        makeSnp({ pos: 1100, beta: 0.01, se: 0.03, af: 0.25 }),
        makeSnp({ pos: 1200, beta: 0.02, se: 0.03, af: 0.25 }),
      ],
    };
    const spaRes = runColocAbf(spaC1, spaC2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 2000,
      minOverlapSnps: 2,
    });
    expect(spaRes.status).toBe("ok");
    expect(spaRes.flags).toContain("SPA_DISCORDANCE");
    expect(spaRes.spaDiscordance.flagged).toBe(true);
    expect(spaRes.spaDiscordance.maxAbsMlogpDiff).toBeGreaterThan(400);
    expect(spaRes.spaDiscordance.sensitivityPosteriors).not.toBeNull();
  });

  it("enforces default minOverlapSnps = 50 fail-closed gate and falls back to Wald mlogp when pval === 0 without mlogp", () => {
    const tenSnps = Array.from({ length: 10 }, (_, idx) =>
      makeSnp({ pos: 1000 + idx * 100, beta: idx === 0 ? 0.35 : 0.01, se: 0.03, af: 0.25 }),
    );
    const smallC1: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 400_000,
      s: 0.12,
      snps: tenSnps,
    };
    const smallC2: ColocDatasetInput = {
      ...smallC1,
      datasetId: "tpmi",
      ancestryGroup: "East Asian",
    };

    // Production default (50 overlapping SNPs) blocks 10-SNP window fail-closed.
    const blocked = runColocAbf(smallC1, smallC2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 5000,
    });
    expect(blocked.status).toBe("blocked");
    expect(blocked.blockCode).toBe("INSUFFICIENT_OVERLAP_SNPS");
    expect(blocked.blockReason).toContain("minimum 50 required");

    // Underflowed pval = 0 without explicit mlogp still gets finite mlogp1/mlogp2 in intersectionSeries.
    const zeroPvalC1: ColocDatasetInput = {
      ...smallC1,
      snps: [
        { chrom: "10", pos: 1000, ref: "C", alt: "T", beta: 1.2, se: 0.03, pval: 0, mlogp: null, af: 0.25 },
        ...tenSnps.slice(1),
      ],
    };
    const okZero = runColocAbf(zeroPvalC1, smallC2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 5000,
      minOverlapSnps: 2,
    });
    expect(okZero.status).toBe("ok");
    const leadSeries = okZero.intersectionSeries.find((pt) => pt.pos === 1000);
    expect(leadSeries?.mlogp1).toBeGreaterThan(300);
  });

  it("retains unmapped-liftover SNPs in pre-intersection single-cohort 95% CS so missing peaks trigger COVERAGE_GATE_FAILED", () => {
    const c1: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 400_000,
      s: 0.12,
      snps: [
        makeSnp({ pos: 1000, beta: 0.30, se: 0.03, af: 0.25 }),
        makeSnp({ pos: 1100, beta: 0.02, se: 0.03, af: 0.25 }),
        makeSnp({ pos: 1200, beta: 0.01, se: 0.03, af: 0.25 }),
      ],
    };
    const c2: ColocDatasetInput = {
      datasetId: "bbj",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 170_000,
      s: 0.22,
      snps: [
        // Cohort 2's dominant causal peak failed GRCh37->GRCh38 liftover:
        makeSnp({ pos: 999_999, beta: 0.45, se: 0.03, af: 0.20, unmappedLiftover: true }),
        makeSnp({ pos: 1000, beta: 0.03, se: 0.03, af: 0.25 }),
        makeSnp({ pos: 1100, beta: 0.01, se: 0.03, af: 0.25 }),
        makeSnp({ pos: 1200, beta: 0.02, se: 0.03, af: 0.25 }),
      ],
    };

    const res = runColocAbf(c1, c2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 2000,
      minOverlapSnps: 2,
    });

    expect(res.status).toBe("coverage_gate_failed");
    expect(res.flags).toContain("COVERAGE_GATE_FAILED");
    expect(res.cohort2Cs?.leadVariantId).toBe("unmapped:10:999999:C:T");
    expect(res.cohort2Cs?.retainedFraction).toBeLessThan(0.1);
  });

  it("matches independent 50-digit Python Decimal reference posteriors across an asymmetric 10-SNP quant x cc fixture, recovers se=null SAIGE underflow peaks, and flags LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED", () => {
    const mafs1 = [0.23, 0.18, 0.31, 0.07, 0.44, 0.12, 0.27, 0.09, 0.38, 0.15];
    const ses1 = [
      0.014261181557, 0.016104597553, 0.013779228041, 0.023522002683, 0.01246443805,
      0.019610935929, 0.013518281236, 0.021619771736, 0.013129332194, 0.016807754542,
    ];
    const betas1 = [0.068, 0.055, -0.022, 0.014, 0.008, -0.009, 0.006, -0.005, 0.004, 0.002];
    const betas2 = [0.135, 0.095, -0.088, 0.025, 0.015, -0.012, 0.008, 0.005, -0.004, 0.003];
    const ses2 = [0.029, 0.034, 0.031, 0.052, 0.027, 0.041, 0.033, 0.048, 0.028, 0.039];

    // Verify both unadjusted sdY.est and signal-adjusted sdY.est to 11+ decimal places.
    expect(
      estimateSdY(
        mafs1.map((maf, i) => ({ vbeta: ses1[i] * ses1[i], maf, n: 40_000, beta: betas1[i] })),
        { minSnps: 3, adjustForBeta: false },
      ),
    ).toBeCloseTo(1.750081323454993, 11);

    const asym1: ColocDatasetInput = {
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "quant",
      n: 40_000,
      snps: mafs1.map((maf, i) =>
        makeSnp({ pos: 1000 + i * 100, beta: betas1[i], se: ses1[i], af: maf, maf }),
      ),
    };
    const asym2: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 200_000,
      s: 0.15,
      snps: mafs1.map((maf, i) =>
        makeSnp({ pos: 1000 + i * 100, beta: betas2[i], se: ses2[i], af: maf, maf }),
      ),
    };
    const golden = runColocAbf(asym1, asym2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(golden.status).toBe("ok");
    expect(golden.cohort1SdY).toBeCloseTo(1.750174861223192, 11);
    expect(golden.posteriors!.ppH0).toBeCloseTo(0.003751421465669, 11);
    expect(golden.posteriors!.ppH1).toBeCloseTo(0.001710040832963, 11);
    expect(golden.posteriors!.ppH2).toBeCloseTo(0.002193320359867, 11);
    expect(golden.posteriors!.ppH3).toBeCloseTo(0.000007461229276, 11);
    expect(golden.posteriors!.ppH4).toBeCloseTo(0.992337756112225, 11);
    // Missing r2ToLead on both cohorts must emit LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED.
    expect(golden.flags).toContain("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED");

    // SAIGE underflow row with se = null (from sebeta = 0), pval = 0, mlogp = 450 is recovered instead of dropped!
    const underflowC1: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 500_000,
      s: 0.1,
      snps: [
        { chrom: "10", pos: 1000, ref: "C", alt: "T", beta: 0.45, se: null, pval: 0, mlogp: 450, af: 0.25, r2ToLead: 1 },
        makeSnp({ pos: 1100, beta: 0.02, se: 0.03, af: 0.25, r2ToLead: 0.2 }),
        makeSnp({ pos: 1200, beta: 0.01, se: 0.03, af: 0.25, r2ToLead: 0.05 }),
      ],
    };
    const underflowC2: ColocDatasetInput = {
      ...underflowC1,
      datasetId: "tpmi",
      ancestryGroup: "East Asian",
      snps: [
        makeSnp({ pos: 1000, beta: 0.40, se: 0.02, af: 0.20, r2ToLead: 1 }),
        makeSnp({ pos: 1100, beta: 0.01, se: 0.03, af: 0.20, r2ToLead: 0.2 }),
        makeSnp({ pos: 1200, beta: 0.02, se: 0.03, af: 0.20, r2ToLead: 0.05 }),
      ],
    };
    const rec = runColocAbf(underflowC1, underflowC2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 2000,
      minOverlapSnps: 2,
    });
    expect(rec.status).toBe("ok");
    expect(rec.verdict).toBe("colocalized_h4");
    expect(rec.jointCs[0].pos).toBe(1000);
    expect(rec.flags).toContain("SPA_DISCORDANCE");
    expect(rec.flags).not.toContain("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED");
  });

  it("suppresses single-CS LD leakage at extreme peaks under the approximate 1000G conditional-Z triage bound while detecting true secondary signals", () => {
    // Extreme single-CS lead (Z_0 = 25, p ~ 1e-137) with a modest LD-leaked tag (r2 = 0.05, Z_j = 6.2 -> p ~ 5.6e-10).
    // Under EUR N_ref = 503: num = 6.2 - sqrt(0.05)*25 = 0.610; condVar = 0.95 + (0.95^2 * 625)/503 = 2.071 -> den = 1.439 -> Z_cond = 0.424 < 4.417 -> suppressed.
    const singlePeakWithLeak: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 500_000,
      s: 0.1,
      snps: [
        makeSnp({ pos: 1000, beta: 0.50, se: 0.02, af: 0.25, r2ToLead: 1.0 }), // Z_0 = 25
        makeSnp({ pos: 1500, beta: 0.124, se: 0.02, af: 0.25, r2ToLead: 0.05 }), // Z_j = 6.2 (LD leakage)
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.25, r2ToLead: 0.01 }),
      ],
    };
    const partner: ColocDatasetInput = {
      ...singlePeakWithLeak,
      datasetId: "tpmi",
      ancestryGroup: "East Asian",
      snps: [
        makeSnp({ pos: 1000, beta: 0.48, se: 0.02, af: 0.20, r2ToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: 0.02, se: 0.02, af: 0.20, r2ToLead: 0.01 }),
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.20, r2ToLead: 0.01 }),
      ],
    };

    const suppressed = runColocAbf(singlePeakWithLeak, partner, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(suppressed.status).toBe("ok");
    expect(suppressed.flags).not.toContain("MULTI_SIGNAL_WARNING");
    expect(suppressed.multiSignalWarnings).toHaveLength(0);

    // True independent secondary peak (r2 = 0.01, Z_j = 11.0, EUR N_ref = 503):
    // num = 11.0 - sqrt(0.01)*25 = 8.5, condVar = 0.99 + (0.99^2 * 625)/503 = 2.208 -> den = 1.486, Z_cond = 5.72 >= 4.417.
    const trueMulti: ColocDatasetInput = {
      ...singlePeakWithLeak,
      snps: [
        makeSnp({ pos: 1000, beta: 0.50, se: 0.02, af: 0.25, r2ToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: 0.22, se: 0.02, af: 0.25, r2ToLead: 0.01 }),
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.25, r2ToLead: 0.01 }),
      ],
    };
    const flagged = runColocAbf(trueMulti, partner, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(flagged.flags).toContain("MULTI_SIGNAL_WARNING");
    expect(flagged.multiSignalWarnings[0]?.conditionalZ).toBeGreaterThan(5.5);
    expect(flagged.multiSignalWarnings[0]?.usedSignedLd).toBe(false);
  });

  it("exempts verifiably flat/null cohorts under H1/H2-aware coverage gating while still blocking dropped suggestive peaks", () => {
    const activeC1: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 400_000,
      s: 0.12,
      snps: Array.from({ length: 10 }, (_, idx) =>
        makeSnp({ pos: 1000 + idx * 100, beta: idx === 0 ? 0.35 : 0.005, se: 0.03, af: 0.25 }),
      ),
    };
    // Flat null cohort 2 has 20 SNPs, only 10 overlap cohort 1 (50% retained mass < 80%), no dropped SNP has p < 1e-5.
    const flatNullC2: ColocDatasetInput = {
      datasetId: "bbj",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 170_000,
      s: 0.2,
      snps: [
        ...Array.from({ length: 10 }, (_, idx) =>
          makeSnp({ pos: 1000 + idx * 100, beta: 0.004, se: 0.04, af: 0.25 }),
        ),
        ...Array.from({ length: 10 }, (_, idx) =>
          makeSnp({ pos: 5000 + idx * 100, beta: 0.005, se: 0.04, af: 0.25 }),
        ),
      ],
    };

    const rescued = runColocAbf(activeC1, flatNullC2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 7000,
      minOverlapSnps: 5,
    });
    expect(rescued.status).toBe("ok");
    expect(rescued.verdict).toBe("single_trait_only");
    expect(rescued.posteriors!.ppH1).toBeGreaterThan(0.9);
    expect(rescued.flags).toContain("H1_H2_NULL_COVERAGE_EXEMPT");
    expect(rescued.cohort2Cs?.nullCohortCoverageExempt).toBe(true);
    expect(rescued.cohort2Cs?.activeSignalPosterior).toBeLessThan(0.25);

    // If a dropped SNP in cohort 2 carries suggestive evidence (p < 1e-5, Z = 4.8), fail closed even if cohort 2 is otherwise weak.
    const suggestiveDropC2: ColocDatasetInput = {
      ...flatNullC2,
      snps: [
        ...flatNullC2.snps.slice(0, 19),
        makeSnp({ pos: 9999, beta: 0.192, se: 0.04, af: 0.25 }), // Z = 4.8, mlogp > 5.7
      ],
    };
    const blocked = runColocAbf(activeC1, suggestiveDropC2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 12000,
      minOverlapSnps: 5,
    });
    expect(blocked.status).toBe("coverage_gate_failed");
    expect(blocked.flags).toContain("COVERAGE_GATE_FAILED");

    // A coverage-exempt flat cohort (activeSignalPosterior < 0.25, maxDroppedMlogp < 5.0) must NEVER
    // be promoted to colocalized_h4 (PP_H4 >= 0.80) when its modest overlapping peak drives PP_H4 >= 0.80.
    // With 400 dropped null SNPs (each ABF ~ 0.196 -> 78.4 mass vs 108.6 at pos 1000), retained CS mass is ~58% (< 80%).
    const borderlineH4C2: ColocDatasetInput = {
      ...flatNullC2,
      snps: [
        makeSnp({ pos: 1000, beta: 0.145, se: 0.04, af: 0.25 }), // Z = 3.625, ABF ~ 108.6, PP_active < 0.02, drives PP_H4 >= 0.80
        ...Array.from({ length: 9 }, (_, idx) =>
          makeSnp({ pos: 1100 + idx * 100, beta: 0.004, se: 0.04, af: 0.25 }),
        ),
        ...Array.from({ length: 400 }, (_, idx) =>
          makeSnp({ pos: 5000 + idx * 100, beta: 0.005, se: 0.04, af: 0.25 }),
        ),
      ],
    };
    const gatedBorderline = runColocAbf(activeC1, borderlineH4C2, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 50000,
      minOverlapSnps: 5,
    });
    expect(gatedBorderline.cohort2Cs!.retainedFraction).toBeLessThan(0.8);
    expect(gatedBorderline.posteriors!.ppH4).toBeGreaterThanOrEqual(0.8);
    expect(gatedBorderline.status).toBe("coverage_gate_failed");
    expect(gatedBorderline.flags).toContain("COVERAGE_GATE_FAILED");
    expect(gatedBorderline.flags).not.toContain("H1_H2_NULL_COVERAGE_EXEMPT");
  });

  it("uses ancestry-specific 1000G N_ref (AMR 347 vs AFR 661) and separates QUANT_PVAL_DISCORDANCE from binary SPA_DISCORDANCE", () => {
    // Lead mlogp = 300 (Z_0 = 37.05), secondary r2 = 0.02, Z_j = 16.0 -> num = 16.0 - sqrt(0.02)*37.05 = 10.76.
    // Under AMR (N_ref = 347): condVar = 0.98 + 0.98^2 * 1372.7 / 347 = 4.78 -> Z_cond = 4.92 (>= 4.417).
    // Under AFR (N_ref = 661): condVar = 0.98 + 0.98^2 * 1372.7 / 661 = 2.97 -> Z_cond = 6.24 (higher due to smaller LD variance).
    const makeCohort = (ancestryGroup: "African" | "Admixed American"): ColocDatasetInput => ({
      datasetId: ancestryGroup === "African" ? "pan-ukbb-afr" : "pan-ukbb-amr",
      ancestryGroup,
      genomeBuild: "GRCh38",
      colocType: "quant",
      n: 100_000,
      sdY: 1,
      snps: [
        makeSnp({ pos: 1000, beta: 0.50, se: 0.02, pval: 1e-300, mlogp: 300, af: 0.25, r2ToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: 0.32, se: 0.02, af: 0.25, r2ToLead: 0.02 }),
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.25, r2ToLead: 0.01 }),
      ],
    });
    const res = runColocAbf(makeCohort("Admixed American"), makeCohort("African"), {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(res.status).toBe("ok");
    // Quantitative pval clamping emits QUANT_PVAL_DISCORDANCE rather than binary SPA_DISCORDANCE.
    expect(res.flags).toContain("QUANT_PVAL_DISCORDANCE");
    expect(res.flags).not.toContain("SPA_DISCORDANCE");
    const amrWarn = res.multiSignalWarnings.find((w) => w.cohort === 1);
    const afrWarn = res.multiSignalWarnings.find((w) => w.cohort === 2);
    expect(amrWarn?.conditionalZ).toBeDefined();
    expect(afrWarn?.conditionalZ).toBeDefined();
    expect(afrWarn!.conditionalZ!).toBeGreaterThan(amrWarn!.conditionalZ!);
  });

  it("exempts pure-null cohorts invariant to AFR SNP density (M = 1,000 and M = 5,000) while blocking active peaks, dropped mlogp >= 5, and borderline PP_H4 >= 0.80", () => {
    // Active EUR cohort covering 100 positions (1000..10900).
    const activeEur: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 400_000,
      s: 0.12,
      snps: Array.from({ length: 100 }, (_, idx) =>
        makeSnp({ pos: 1000 + idx * 100, beta: idx === 0 ? 0.40 : 0.005, se: 0.03, af: 0.25 }),
      ),
    };

    // For W = 0.04 and se = 0.04, beta = 0.0736307 (|Z| ≈ 1.841, p ≈ 0.066) yields ABF ≈ 1.000
    // (the exact expectation E[ABF | H0] = 1 under the pure null).
    const unitAbfBeta = 0.0736307;

    // 1. M = 1,000 pure-null SNPs (100 overlapping, 900 dropped -> ~10% retained mass < 80%):
    //    p_flat = min(1e-4, 0.1 / 1000) = 1e-4 -> flatnessPosterior === activeSignalPosterior ≈ 0.0909 < 0.25.
    const null1k: ColocDatasetInput = {
      datasetId: "pan-ukbb-afr",
      ancestryGroup: "African",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 6_636,
      s: 0.1,
      snps: Array.from({ length: 1000 }, (_, idx) =>
        makeSnp({ pos: 1000 + idx * 100, beta: unitAbfBeta, se: 0.04, af: 0.25 }),
      ),
    };
    const res1k = runColocAbf(activeEur, null1k, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 200_000,
      minOverlapSnps: 50,
    });
    expect(res1k.status).toBe("ok");
    expect(res1k.verdict).toBe("single_trait_only");
    expect(res1k.flags).toContain("H1_H2_NULL_COVERAGE_EXEMPT");
    expect(res1k.cohort2Cs?.nullCohortCoverageExempt).toBe(true);
    expect(res1k.cohort2Cs?.flatnessPosterior).toBeCloseTo(res1k.cohort2Cs!.activeSignalPosterior!, 12);
    expect(res1k.cohort2Cs?.flatnessPosterior).toBeCloseTo(0.1 / 1.1, 3);
    expect(res1k.cohort2Cs?.maxDroppedMlogp).toBeLessThan(5.0);

    // 2. M = 5,000 pure-null SNPs (AFR density: 100 overlapping, 4,900 dropped -> ~2% retained mass < 80%):
    //    Raw activeSignalPosterior = (1e-4 * 5000) / (1 + 0.5) = 0.333 > 0.25 (would falsely block under unnormalized p_k),
    //    whereas M-normalized flatnessPosterior = (0.1/5000 * 5000) / 1.1 = 0.0909 < 0.25 -> cleanly exempted!
    const null5k: ColocDatasetInput = {
      ...null1k,
      snps: Array.from({ length: 5000 }, (_, idx) =>
        makeSnp({ pos: 1000 + idx * 100, beta: unitAbfBeta, se: 0.04, af: 0.25 }),
      ),
    };
    const res5k = runColocAbf(activeEur, null5k, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 600_000,
      minOverlapSnps: 50,
    });
    expect(res5k.status).toBe("ok");
    expect(res5k.verdict).toBe("single_trait_only");
    expect(res5k.flags).toContain("H1_H2_NULL_COVERAGE_EXEMPT");
    expect(res5k.cohort2Cs?.nullCohortCoverageExempt).toBe(true);
    expect(res5k.cohort2Cs!.activeSignalPosterior!).toBeGreaterThan(0.30);
    expect(res5k.cohort2Cs!.flatnessPosterior!).toBeCloseTo(0.1 / 1.1, 3);
    expect(res5k.cohort2Cs!.flatnessPosterior!).toBeLessThan(0.25);
    expect(res5k.cohort2Cs!.maxDroppedMlogp!).toBeLessThan(5.0);

    // 3. M = 5,000 AFR window WITH a genuine active signal (Z = 5.4 at a dropped variant -> flatnessPosterior > 0.25): blocked!
    const active5k: ColocDatasetInput = {
      ...null5k,
      snps: null5k.snps.map((s, idx) =>
        idx === 2500 ? makeSnp({ pos: s.pos, beta: 0.216, se: 0.04, af: 0.25 }) : s,
      ),
    };
    const blockedActive5k = runColocAbf(activeEur, active5k, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 600_000,
      minOverlapSnps: 50,
    });
    expect(blockedActive5k.status).toBe("coverage_gate_failed");
    expect(blockedActive5k.flags).toContain("COVERAGE_GATE_FAILED");
    expect(blockedActive5k.flags).not.toContain("H1_H2_NULL_COVERAGE_EXEMPT");
    expect(blockedActive5k.cohort2Cs!.flatnessPosterior!).toBeGreaterThan(0.25);

    // 4. M = 5,000 AFR window with low flatnessPosterior (< 0.25) but one dropped suggestive SNP (Z = 4.6, mlogp >= 5.0): blocked!
    const droppedSuggestive5k: ColocDatasetInput = {
      ...null5k,
      snps: Array.from({ length: 5000 }, (_, idx) =>
        idx === 4000
          ? makeSnp({ pos: 1000 + idx * 100, beta: 0.184, se: 0.04, af: 0.25 }) // Z = 4.6, mlogp ≈ 5.37
          : makeSnp({ pos: 1000 + idx * 100, beta: 0.005, se: 0.04, af: 0.25 }),
      ),
    };
    const blockedDropped5k = runColocAbf(activeEur, droppedSuggestive5k, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 600_000,
      minOverlapSnps: 50,
    });
    expect(blockedDropped5k.status).toBe("coverage_gate_failed");
    expect(blockedDropped5k.flags).toContain("COVERAGE_GATE_FAILED");
    expect(blockedDropped5k.cohort2Cs!.flatnessPosterior!).toBeLessThan(0.25);
    expect(blockedDropped5k.cohort2Cs!.maxDroppedMlogp!).toBeGreaterThanOrEqual(5.0);

    // 5. M = 5,000 AFR window with flatnessPosterior < 0.25 and maxDroppedMlogp < 5.0 but overlapping peak driving PP_H4 >= 0.80: blocked!
    const borderlineH45k: ColocDatasetInput = {
      ...null5k,
      snps: Array.from({ length: 5000 }, (_, idx) =>
        idx === 0
          ? makeSnp({ pos: 1000, beta: 0.16, se: 0.04, af: 0.25 }) // Z = 4.0, ABF ≈ 437 -> PP_H4 >= 0.80
          : makeSnp({ pos: 1000 + idx * 100, beta: 0.005, se: 0.04, af: 0.25 }),
      ),
    };
    const blockedBorderline5k = runColocAbf(activeEur, borderlineH45k, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 600_000,
      minOverlapSnps: 50,
    });
    expect(blockedBorderline5k.cohort2Cs!.flatnessPosterior!).toBeLessThan(0.25);
    expect(blockedBorderline5k.cohort2Cs!.maxDroppedMlogp!).toBeLessThan(5.0);
    expect(blockedBorderline5k.posteriors!.ppH4).toBeGreaterThanOrEqual(0.8);
    expect(blockedBorderline5k.status).toBe("coverage_gate_failed");
    expect(blockedBorderline5k.flags).toContain("COVERAGE_GATE_FAILED");
    expect(blockedBorderline5k.flags).not.toContain("H1_H2_NULL_COVERAGE_EXEMPT");
  });

  it("detects opposite-sign masked secondary signals using signed rToLead while suppressing same-sign LD leakage and falling back cleanly to unsigned r2ToLead", () => {
    const partner: ColocDatasetInput = {
      datasetId: "tpmi",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 320_000,
      s: 0.15,
      snps: [
        makeSnp({ pos: 1000, beta: 0.45, se: 0.02, af: 0.20, r2ToLead: 1.0, rToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: 0.01, se: 0.02, af: 0.20, r2ToLead: 0.01, rToLead: 0.1 }),
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.20, r2ToLead: 0.01, rToLead: 0.1 }),
      ],
    };

    // Lead Z_0 = +25 (beta = +0.50, se = 0.02); secondary Z_j = -3.0 (beta = -0.06, se = 0.02) with r = +0.25 (r^2 = 0.0625 < 0.1).
    // Expected LD-induced Z at secondary is +0.25 * 25 = +6.25, so signed residual |(-3.0) - (+6.25)| = 9.25 -> Z_cond ≈ 6.49 >= 4.417!
    // Under unsigned r^2 fallback alone, |Z_j| - sqrt(r^2)*|Z_0| = 3.0 - 6.25 < 0 (masked!).
    const oppositeSignMaskedUnsigned: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 500_000,
      s: 0.1,
      snps: [
        makeSnp({ pos: 1000, beta: 0.50, se: 0.02, af: 0.25, r2ToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: -0.06, se: 0.02, af: 0.25, r2ToLead: 0.0625 }), // no signed rToLead -> unsigned fallback masks it
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.25, r2ToLead: 0.01 }),
      ],
    };
    const unsignedRes = runColocAbf(oppositeSignMaskedUnsigned, partner, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(unsignedRes.flags).not.toContain("MULTI_SIGNAL_WARNING");

    // Supplying signed rToLead = +0.25 immediately unmasks the opposite-sign secondary signal!
    const oppositeSignSigned: ColocDatasetInput = {
      ...oppositeSignMaskedUnsigned,
      snps: [
        makeSnp({ pos: 1000, beta: 0.50, se: 0.02, af: 0.25, r2ToLead: 1.0, rToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: -0.06, se: 0.02, af: 0.25, rToLead: 0.25 }), // r2ToLead derived automatically as 0.0625
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.25, rToLead: 0.1 }),
      ],
    };
    const signedRes = runColocAbf(oppositeSignSigned, partner, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(signedRes.flags).toContain("MULTI_SIGNAL_WARNING");
    expect(signedRes.multiSignalWarnings[0]).toMatchObject({
      cohort: 1,
      secondaryPos: 1500,
      rToLead: 0.25,
      usedSignedLd: true,
    });
    expect(signedRes.multiSignalWarnings[0]!.r2ToLead).toBeCloseTo(0.0625, 10);
    expect(signedRes.multiSignalWarnings[0]!.conditionalZ!).toBeGreaterThan(6.0);

    // Same-sign LD leakage with signed rToLead = +sqrt(0.05) and Z_j = +6.2 (beta = +0.124):
    // signed residual |6.2 - 0.2236*25| = 0.61 -> Z_cond ≈ 0.42 < 4.417 -> cleanly suppressed!
    const sameSignLeakSigned: ColocDatasetInput = {
      ...oppositeSignSigned,
      snps: [
        makeSnp({ pos: 1000, beta: 0.50, se: 0.02, af: 0.25, rToLead: 1.0 }),
        makeSnp({ pos: 1500, beta: 0.124, se: 0.02, af: 0.25, rToLead: Math.sqrt(0.05) }),
        makeSnp({ pos: 2000, beta: 0.01, se: 0.02, af: 0.25, rToLead: 0.1 }),
      ],
    };
    const leakRes = runColocAbf(sameSignLeakSigned, partner, {
      targetBuild: "GRCh38",
      windowChrom: "10",
      windowStart: 500,
      windowEnd: 3000,
      minOverlapSnps: 2,
    });
    expect(leakRes.flags).not.toContain("MULTI_SIGNAL_WARNING");
  });

  it("recovers unclamped Wald −log10(p) and picks the true peak over leftmost tied pval=1e-300 / plateau-clamped variants without false discordance", () => {
    // Reproduces EstBB-UKBB NMR PheWeb clamping (e.g. pval = 1e-300 across dozens of variants):
    // leftmost SNP has Z = 40 (mlogpWald ≈ 350), center peak has Z = 80 (mlogpWald ≈ 1392),
    // yet both arrive clamped at pval = 1e-300 (mlogp = null).
    const clampedSnps: ColocSnpInput[] = [
      { chrom: "19", pos: 44_700_000, ref: "C", alt: "T", beta: 0.40, se: 0.01, pval: 1e-300, mlogp: null, af: 0.25, r2ToLead: 0.02, rToLead: 0.14 },
      { chrom: "19", pos: 44_800_000, ref: "C", alt: "T", beta: 0.55, se: 0.01, pval: 1e-300, mlogp: null, af: 0.25, r2ToLead: 0.35, rToLead: 0.59 },
      { chrom: "19", pos: 44_908_684, ref: "T", alt: "C", beta: 0.80, se: 0.01, pval: 1e-300, mlogp: null, af: 0.15, r2ToLead: 1.0, rToLead: 1.0 },
      { chrom: "19", pos: 44_920_000, ref: "G", alt: "A", beta: 0.02, se: 0.01, pval: 0.045, mlogp: null, af: 0.3, r2ToLead: 0.01, rToLead: 0.1 },
    ];

    expect(detectClampedPvalCeiling(clampedSnps)).toBeCloseTo(300, 6);
    const lead = selectCohortLeadSnp(clampedSnps);
    expect(lead?.pos).toBe(44_908_684);

    // Also catches explicit plateau capping (e.g., mlogp capped at 200 across multiple distinct Wald Z-scores).
    const plateau200: ColocSnpInput[] = [
      { chrom: "19", pos: 44_700_000, ref: "C", alt: "T", beta: 0.35, se: 0.01, pval: 1e-200, mlogp: 200, af: 0.25 },
      { chrom: "19", pos: 44_908_684, ref: "T", alt: "C", beta: 0.60, se: 0.01, pval: 1e-200, mlogp: 200, af: 0.15 },
    ];
    expect(detectClampedPvalCeiling(plateau200)).toBeCloseTo(200, 6);
    expect(selectCohortLeadSnp(plateau200)?.pos).toBe(44_908_684);

    const tpmiCohort: ColocDatasetInput = {
      datasetId: "tpmi",
      ancestryGroup: "East Asian",
      genomeBuild: "GRCh38",
      colocType: "quant",
      n: 100_000,
      sdY: 1.0,
      snps: [
        { chrom: "19", pos: 44_700_000, ref: "C", alt: "T", beta: 0.02, se: 0.01, pval: 0.045, af: 0.25, r2ToLead: 0.01 },
        { chrom: "19", pos: 44_800_000, ref: "C", alt: "T", beta: 0.04, se: 0.01, pval: 6.3e-5, af: 0.25, r2ToLead: 0.12 },
        { chrom: "19", pos: 44_908_684, ref: "T", alt: "C", beta: 0.25, se: 0.01, pval: 1e-137, af: 0.12, r2ToLead: 1.0 },
        { chrom: "19", pos: 44_920_000, ref: "G", alt: "A", beta: 0.01, se: 0.01, pval: 0.32, af: 0.3, r2ToLead: 0.01 },
      ],
    };
    const nmrCohort: ColocDatasetInput = {
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "quant",
      n: 599_249,
      sdY: 1.0,
      snps: clampedSnps,
    };

    const res = runColocAbf(tpmiCohort, nmrCohort, {
      targetBuild: "GRCh38",
      windowChrom: "19",
      windowStart: 44_658_684,
      windowEnd: 45_158_684,
      minOverlapSnps: 3,
    });
    expect(res.status).toBe("ok");
    expect(res.verdict).toBe("colocalized_h4");
    expect(res.pvalClampedRecovered).toEqual({ cohort1: 0, cohort2: 3 });
    // Clamped pval = 1e-300 on quantitative cohort must NOT trigger false QUANT_PVAL_DISCORDANCE.
    expect(res.flags).not.toContain("QUANT_PVAL_DISCORDANCE");
    expect(res.flags).not.toContain("SPA_DISCORDANCE");
    expect(res.spaDiscordance.flagged).toBe(false);

    // Unclamped Wald −log10(p) is preserved in intersectionSeries so the peak is not flattened at 300.
    const leftPt = res.intersectionSeries.find((p) => p.pos === 44_700_000);
    const peakPt = res.intersectionSeries.find((p) => p.pos === 44_908_684);
    expect(leftPt?.mlogp2).toBeGreaterThan(340);
    expect(leftPt?.mlogp2).toBeLessThan(360);
    expect(peakPt?.mlogp2).toBeGreaterThan(1350);
    // Single-cohort PIPs and 95% CS membership are exposed on intersectionSeries and jointCs.
    expect(peakPt?.pip1).toBeGreaterThan(0.95);
    expect(peakPt?.pip2).toBeGreaterThan(0.95);
    expect(peakPt?.inCs1).toBe(true);
    expect(peakPt?.inCs2).toBe(true);
    expect(res.jointCs[0]?.pip1).toBeGreaterThan(0.95);
    expect(res.jointCs[0]?.pip2).toBeGreaterThan(0.95);
    expect(res.jointCs[0]?.r2_1).toBe(1);
    expect(res.jointCs[0]?.r2_2).toBe(1);

    // Multi-signal triage anchors on the true unclamped center peak (Z = 80), not the leftmost tied SNP!
    const nmrMultiWarn = res.multiSignalWarnings.find((w) => w.cohort === 2);
    expect(nmrMultiWarn).toBeDefined();
    expect(nmrMultiWarn?.leadVariantId).toBe("19:44908684:T:C");
    expect(nmrMultiWarn?.leadZ).toBeCloseTo(80, 3);
  });

  it("blocks p < 0.05 truncated quantitative archives fail-closed (PVAL_TRUNCATED_SUMMARY_STATS) while only flagging truncated case-control cohorts", () => {
    const truncatedSnps: ColocSnpInput[] = Array.from({ length: 60 }, (_, idx) => {
      const pval = idx === 0 ? 1e-24 : 0.001 + (idx / 60) * 0.048;
      const se = 0.02;
      const z = idx === 0 ? 10.2 : 2.0 + (idx % 5) * 0.15;
      return {
        chrom: "11",
        pos: 61_700_000 + idx * 1000,
        ref: "C",
        alt: "T",
        beta: z * se,
        se,
        pval,
        mlogp: -Math.log10(pval),
        af: 0.25,
      };
    });
    const fullSnps: ColocSnpInput[] = Array.from({ length: 60 }, (_, idx) => {
      const pval = idx === 0 ? 1e-28 : 0.05 + (idx / 60) * 0.94;
      const se = 0.015;
      const z = idx === 0 ? 11.0 : 0.4 + (idx % 4) * 0.25;
      return {
        chrom: "11",
        pos: 61_700_000 + idx * 1000,
        ref: "C",
        alt: "T",
        beta: z * se,
        se,
        pval,
        mlogp: -Math.log10(pval),
        af: 0.25,
      };
    });

    const truncQuant: ColocDatasetInput = {
      datasetId: "gwas-catalog-pval-filtered",
      ancestryGroup: "Multi-ancestry",
      genomeBuild: "GRCh38",
      colocType: "quant",
      n: 2_500,
      snps: truncatedSnps,
    };
    const fullQuant: ColocDatasetInput = {
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "quant",
      n: 599_249,
      sdY: 1.0,
      snps: fullSnps,
    };

    // Default policy ("quant") blocks truncated quantitative archive fail-closed!
    const blocked = runColocAbf(truncQuant, fullQuant, {
      targetBuild: "GRCh38",
      windowChrom: "11",
      windowStart: 61_600_000,
      windowEnd: 62_100_000,
    });
    expect(blocked.status).toBe("blocked");
    expect(blocked.verdict).toBe("blocked_pval_truncated");
    expect(blocked.blockCode).toBe("PVAL_TRUNCATED_SUMMARY_STATS");
    expect(blocked.flags).toContain("PVAL_TRUNCATED_SUMMARY_STATS");
    expect(blocked.pvalTruncation?.cohort1.truncated).toBe(true);
    expect(blocked.pvalTruncation?.cohort2.truncated).toBe(false);

    // Explicit allowPvalTruncated: true downgrades to a transparent flag for exploratory sensitivity checks.
    const bypassed = runColocAbf(truncQuant, fullQuant, {
      targetBuild: "GRCh38",
      windowChrom: "11",
      windowStart: 61_600_000,
      windowEnd: 62_100_000,
      allowPvalTruncated: true,
    });
    expect(bypassed.status).toBe("ok");
    expect(bypassed.flags).toContain("PVAL_TRUNCATED_SUMMARY_STATS");

    // Truncated case-control cohort (e.g. FinnGen R13 REST /api/region/ p <= 0.05) emits the diagnostic
    // flag without blocking under the default "quant" policy, while blockOnPvalTruncation: "all" blocks it.
    const truncCc: ColocDatasetInput = {
      datasetId: "finngen-r13",
      ancestryGroup: "European",
      genomeBuild: "GRCh38",
      colocType: "cc",
      n: 400_000,
      s: 0.15,
      snps: truncatedSnps,
    };
    const ccFlagged = runColocAbf(fullQuant, truncCc, {
      targetBuild: "GRCh38",
      windowChrom: "11",
      windowStart: 61_600_000,
      windowEnd: 62_100_000,
    });
    expect(ccFlagged.status).toBe("ok");
    expect(ccFlagged.flags).toContain("PVAL_TRUNCATED_SUMMARY_STATS");

    const ccBlockedStrict = runColocAbf(fullQuant, truncCc, {
      targetBuild: "GRCh38",
      windowChrom: "11",
      windowStart: 61_600_000,
      windowEnd: 62_100_000,
      blockOnPvalTruncation: "all",
    });
    expect(ccBlockedStrict.status).toBe("blocked");
    expect(ccBlockedStrict.verdict).toBe("blocked_pval_truncated");
    expect(ccBlockedStrict.blockCode).toBe("PVAL_TRUNCATED_SUMMARY_STATS");
  });
});
