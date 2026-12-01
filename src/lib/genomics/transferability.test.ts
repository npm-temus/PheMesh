import { describe, expect, it } from "vitest";
import {
  classifyCrossAncestryTransferability,
  computeReplicationPower,
  findBestLdProxyFromColoc,
  truncatedNormalConditionalMean,
  zhongPrenticeShrinkage,
} from "./transferability";

describe("Zhong-Prentice winner's-curse shrinkage and 5-state cross-ancestry transferability", () => {
  it("solves the exact Zhong-Prentice conditional-MLE equation to < 1e-10 and matches truncated-normal expectation", () => {
    // 1. Barely genome-wide significant discovery hit (z = 5.60 vs c ≈ 5.4513):
    // exact Zhong-Prentice conditional MLE shrinks severely (mu_hat ≈ 0.502144, factor ≈ 0.0897).
    const borderline = zhongPrenticeShrinkage(0.28, 0.05, 5e-8);
    expect(borderline.ascertained).toBe(true);
    expect(borderline.residual).toBeLessThan(1e-10);
    expect(borderline.shrunkZ).toBeCloseTo(0.502144, 5);
    expect(borderline.shrinkageFactor).toBeCloseTo(0.502144 / 5.6, 5);
    expect(
      truncatedNormalConditionalMean(borderline.shrunkZ, borderline.thresholdC),
    ).toBeCloseTo(borderline.rawZ, 10);

    // Moderate GWS hit (z = 6.00 -> mu_hat ≈ 4.558, shrinkage factor ≈ 0.76).
    const moderate = zhongPrenticeShrinkage(0.30, 0.05, 5e-8);
    expect(moderate.residual).toBeLessThan(1e-10);
    expect(moderate.shrinkageFactor).toBeGreaterThan(0.7);
    expect(moderate.shrinkageFactor).toBeLessThan(0.8);

    // 2. Very strong discovery hit (z = 14.0): virtually zero winner's curse (shrinkage ≈ 1.0).
    const strong = zhongPrenticeShrinkage(0.28, 0.02, 5e-8);
    expect(strong.ascertained).toBe(true);
    expect(strong.residual).toBeLessThan(1e-10);
    expect(strong.shrinkageFactor).toBeGreaterThan(0.9999);
    expect(strong.shrunkBeta).toBeCloseTo(0.28, 4);

    // 3. Negative beta symmetry: shrunkBeta(-b) === -shrunkBeta(b).
    const neg = zhongPrenticeShrinkage(-0.28, 0.05, 5e-8);
    expect(neg.shrunkBeta).toBeCloseTo(-borderline.shrunkBeta, 12);

    // 4. Below ascertainment threshold (z = 3.0 < 5.45): unshrunk.
    const subGws = zhongPrenticeShrinkage(0.15, 0.05, 5e-8);
    expect(subGws.ascertained).toBe(false);
    expect(subGws.shrinkageFactor).toBe(1);
    expect(subGws.shrunkBeta).toBe(0.15);

    // 5. Monte Carlo sanity check of truncatedNormalConditionalMean at mu = 4.5, c = 5.4513.
    // Deterministic Box-Muller PRNG (LCG) verifying sample conditional mean matches analytic formula.
    let seed = 123456789;
    const rand = () => {
      seed = (1664525 * seed + 1013904223) >>> 0;
      return (seed + 0.5) / 4294967296;
    };
    const mu = 4.5;
    const c = borderline.thresholdC;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < 60_000; i += 1) {
      const u1 = rand();
      const u2 = rand();
      const z = mu + Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      if (Math.abs(z) > c) {
        sum += z;
        count += 1;
      }
    }
    const mcMean = sum / count;
    const exactMean = truncatedNormalConditionalMean(mu, c);
    expect(Math.abs(mcMean - exactMean)).toBeLessThan(0.03);
  });

  it("computes exact replication power and assigns all 5 mutually exclusive transferability states", () => {
    const pwr = computeReplicationPower(0.20, 0.05, 0.05); // NCP = 4.0 -> power ≈ 0.979
    expect(pwr.twoSidedPower).toBeGreaterThan(0.97);

    // State 1: direct_replication
    const s1 = classifyCrossAncestryTransferability({
      discoveryBeta: 0.30,
      discoverySe: 0.02,
      targetBeta: 0.25,
      targetSe: 0.04,
      targetPval: 1e-9,
      colocPpH4: 0.92,
      colocPpH3: 0.02,
    });
    expect(s1.state).toBe("direct_replication");
    expect(s1.directReplicated).toBe(true);
    expect(s1.nullReason).toBeNull();

    // State 2: ld_proxy_coloc_rescue (lead fails p = 0.22, but coloc PP_H4 = 0.88 rescues)
    const s2 = classifyCrossAncestryTransferability({
      discoveryBeta: 0.30,
      discoverySe: 0.02,
      targetBeta: 0.05,
      targetSe: 0.04,
      targetPval: 0.22,
      colocPpH4: 0.88,
      colocPpH3: 0.03,
    });
    expect(s2.state).toBe("ld_proxy_coloc_rescue");
    expect(s2.nullReason).toBeNull();

    // State 3: ld_hitchhiking_distinct (even if lead SNP looks p = 0.002, PP_H3 = 0.91 exposes LD hitchhiking!)
    const s3 = classifyCrossAncestryTransferability({
      discoveryBeta: 0.30,
      discoverySe: 0.02,
      targetBeta: 0.12,
      targetSe: 0.04,
      targetPval: 0.002,
      colocPpH4: 0.02,
      colocPpH3: 0.91,
    });
    expect(s3.state).toBe("ld_hitchhiking_distinct");
    expect(s3.nullReason).toBeNull();

    // State 4: powered_ancestry_heterogeneous (internal enum preserved; display label updated to cohort-discordant)
    const s4 = classifyCrossAncestryTransferability({
      discoveryBeta: 0.30,
      discoverySe: 0.02,
      targetBeta: 0.01,
      targetSe: 0.03,
      targetPval: 0.74,
      colocPpH4: 0.05,
      colocPpH3: 0.05,
    });
    expect(s4.state).toBe("powered_ancestry_heterogeneous");
    expect(s4.label).toBe("Powered cohort-discordant candidate");
    expect(s4.reason).toContain("LD decay");
    expect(s4.reason).toContain("ascertainment");
    expect(s4.nullReason).toBeNull();
    expect(s4.replicationPower!).toBeGreaterThan(0.99);

    // State 5: power_limited_null (huge target SE -> low power after shrinkage)
    const s5 = classifyCrossAncestryTransferability({
      discoveryBeta: 0.28,
      discoverySe: 0.05, // borderline GWS -> shrunk to ~0.16
      targetBeta: 0.05,
      targetSe: 0.15, // power ~ 0.18 < 0.80
      targetPval: 0.74,
      colocPpH4: 0.10,
      colocPpH3: 0.05,
    });
    expect(s5.state).toBe("power_limited_null");
    expect(s5.nullReason).toBe("underpowered");
    expect(s5.replicationPower!).toBeLessThan(0.8);
  });

  it("extracts the strongest discovery-ancestry LD proxy (r2 >= 0.6) from coloc intersection series and rescues transferability", () => {
    const proxy = findBestLdProxyFromColoc(
      [
        { variantId: "10:112998590:C:T", r2_1: 1.0, pval2: 0.35 },
        { variantId: "10:112998700:G:A", r2_1: 0.35, pval2: 1e-12 },
        { variantId: "10:112998800:A:G", r2_1: 0.78, pval2: 2e-4 },
        { variantId: "10:112998900:T:C", r2_1: 0.85, pval2: 5e-7 },
      ],
      { excludeVariantId: "10:112998590:C:T" },
    );

    expect(proxy).toEqual({
      variantId: "10:112998900:T:C",
      r2: 0.85,
      targetPval: 5e-7,
    });

    const rescued = classifyCrossAncestryTransferability({
      discoveryBeta: 0.30,
      discoverySe: 0.02,
      targetBeta: 0.04,
      targetSe: 0.04,
      targetPval: 0.35,
      bestProxyR2: proxy?.r2 ?? null,
      bestProxyPval: proxy?.targetPval ?? null,
      colocPpH4: 0.65,
      colocPpH3: 0.05,
    });
    expect(rescued.state).toBe("ld_proxy_coloc_rescue");
    expect(rescued.nullReason).toBeNull();
  });

  it("withholds invalid cross-scale replication power and standardizes quantitative power via empirical sdY.est", () => {
    // Log-odds discovery vs quantitative target MUST NOT compute fake power or call powered_ancestry_heterogeneous.
    const crossScale = classifyCrossAncestryTransferability({
      discoveryBeta: 0.35,
      discoverySe: 0.02,
      discoveryScale: "log_odds",
      targetBeta: 0.01,
      targetSe: 0.015,
      targetPval: 0.51,
      targetScale: "quantitative",
      colocPpH4: 0.1,
      colocPpH3: 0.05,
    });
    expect(crossScale.scaleComparable).toBe(false);
    expect(crossScale.replicationPower).toBeNull();
    expect(crossScale.state).toBe("power_limited_null");
    expect(crossScale.nullReason).toBe("scale_unconfirmed_or_mismatched");
    expect(crossScale.reason).toContain("withheld");

    // Quantitative discovery (mg/dL, sdY = 20) vs quantitative target (SD units, sdY = 1):
    // Standardized effect beta_std = 4.0 / 20 = 0.20, target se_std = 0.05 / 1 = 0.05 -> NCP ≈ 4.0 -> power > 0.97!
    const quantStd = classifyCrossAncestryTransferability({
      discoveryBeta: 4.0,
      discoverySe: 0.25,
      discoveryScale: "quantitative",
      discoverySdY: 20,
      targetBeta: 0.01,
      targetSe: 0.05,
      targetPval: 0.84,
      targetScale: "quantitative",
      targetSdY: 1,
      colocPpH4: 0.05,
      colocPpH3: 0.05,
    });
    expect(quantStd.scaleComparable).toBe(true);
    expect(quantStd.standardizedBySdY).toBe(true);
    expect(quantStd.replicationPower!).toBeGreaterThan(0.97);
    expect(quantStd.state).toBe("powered_ancestry_heterogeneous");
    expect(quantStd.label).toBe("Powered cohort-discordant candidate");
    expect(quantStd.nullReason).toBeNull();
  });

  it("distinguishes all four structured power_limited_null reasons without mislabeling absent targets as cross-scale", () => {
    // 1. target_variant_or_trait_absent: targetRow == null (targetScale == null, all target stats null)
    // Previously misclassified as "Discovery (log_odds) and target (unknown) do not share a confirmed comparable regression scale"!
    const absentTarget = classifyCrossAncestryTransferability({
      discoveryBeta: 0.32,
      discoverySe: 0.03,
      discoveryScale: "log_odds",
      targetBeta: null,
      targetSe: null,
      targetPval: null,
      targetScale: null,
      colocPpH4: null,
      colocPpH3: null,
    });
    expect(absentTarget.state).toBe("power_limited_null");
    expect(absentTarget.nullReason).toBe("target_variant_or_trait_absent");
    expect(absentTarget.replicationPower).toBeNull();
    expect(absentTarget.reason.toLowerCase()).toContain("absent");
    expect(absentTarget.reason.toLowerCase()).not.toContain("regression scale");

    // Explicit targetAbsent flag also takes precedence and suppresses power calculation.
    const explicitAbsent = classifyCrossAncestryTransferability({
      discoveryBeta: 0.32,
      discoverySe: 0.03,
      discoveryScale: "log_odds",
      targetBeta: null,
      targetSe: null,
      targetPval: null,
      targetScale: "log_odds",
      targetAbsent: true,
    });
    expect(explicitAbsent.state).toBe("power_limited_null");
    expect(explicitAbsent.nullReason).toBe("target_variant_or_trait_absent");

    // Absent lead SNP in target can still be rescued by 500 kb coloc PP_H4 >= 0.8 (nullReason must be null).
    const absentLeadRescued = classifyCrossAncestryTransferability({
      discoveryBeta: 0.32,
      discoverySe: 0.03,
      discoveryScale: "log_odds",
      targetBeta: null,
      targetSe: null,
      targetPval: null,
      targetScale: null,
      colocPpH4: 0.91,
      colocPpH3: 0.02,
    });
    expect(absentLeadRescued.state).toBe("ld_proxy_coloc_rescue");
    expect(absentLeadRescued.nullReason).toBeNull();

    // 2. scale_unconfirmed_or_mismatched: target association IS present (pval present) but scale is unspecified/unconfirmed.
    const unconfirmedScale = classifyCrossAncestryTransferability({
      discoveryBeta: 0.32,
      discoverySe: 0.03,
      discoveryScale: "log_odds",
      targetBeta: 0.02,
      targetSe: 0.03,
      targetPval: 0.50,
      targetScale: "unspecified",
    });
    expect(unconfirmedScale.state).toBe("power_limited_null");
    expect(unconfirmedScale.nullReason).toBe("scale_unconfirmed_or_mismatched");
    expect(unconfirmedScale.scaleComparable).toBe(false);
    expect(unconfirmedScale.reason).toContain("regression scale");

    const pvalOnlyCrossScale = classifyCrossAncestryTransferability({
      discoveryBeta: 0.32,
      discoverySe: 0.03,
      discoveryScale: "log_odds",
      targetBeta: null,
      targetSe: null,
      targetPval: 0.41,
      targetScale: "binary_unconfirmed",
    });
    expect(pvalOnlyCrossScale.state).toBe("power_limited_null");
    expect(pvalOnlyCrossScale.nullReason).toBe("scale_unconfirmed_or_mismatched");

    // 3. missing_se: target association IS present on a matched scale, but SE is missing or invalid (<= 0).
    const missingSe = classifyCrossAncestryTransferability({
      discoveryBeta: 0.32,
      discoverySe: 0.03,
      discoveryScale: "log_odds",
      targetBeta: 0.02,
      targetSe: null,
      targetPval: 0.62,
      targetScale: "log_odds",
    });
    expect(missingSe.state).toBe("power_limited_null");
    expect(missingSe.nullReason).toBe("missing_se");
    expect(missingSe.scaleComparable).toBe(true);
    expect(missingSe.replicationPower).toBeNull();

    const zeroSe = classifyCrossAncestryTransferability({
      discoveryBeta: 0.32,
      discoverySe: 0.03,
      discoveryScale: "log_odds",
      targetBeta: 0.02,
      targetSe: 0,
      targetPval: 0.62,
      targetScale: "log_odds",
    });
    expect(zeroSe.state).toBe("power_limited_null");
    expect(zeroSe.nullReason).toBe("missing_se");

    // 4. underpowered: target association IS present on a matched scale with valid SE, but shrunk power < 0.80.
    const underpowered = classifyCrossAncestryTransferability({
      discoveryBeta: 0.28,
      discoverySe: 0.05,
      discoveryScale: "log_odds",
      targetBeta: 0.03,
      targetSe: 0.14,
      targetPval: 0.83,
      targetScale: "log_odds",
    });
    expect(underpowered.state).toBe("power_limited_null");
    expect(underpowered.nullReason).toBe("underpowered");
    expect(underpowered.scaleComparable).toBe(true);
    expect(underpowered.replicationPower!).toBeLessThan(0.8);
    expect(underpowered.reason).toContain("cohort-discordant");

    // 5. quantitative vs quantitative without sdY.est MUST withhold raw unstandardised power.
    const quantMissingSdY = classifyCrossAncestryTransferability({
      discoveryBeta: 4.0,
      discoverySe: 0.25,
      discoveryScale: "quantitative",
      discoverySdY: null,
      targetBeta: 0.01,
      targetSe: 0.05,
      targetPval: 0.84,
      targetScale: "quantitative",
      targetSdY: 1,
      colocPpH4: 0.05,
      colocPpH3: 0.05,
    });
    expect(quantMissingSdY.state).toBe("power_limited_null");
    expect(quantMissingSdY.nullReason).toBe("scale_unconfirmed_or_mismatched");
    expect(quantMissingSdY.replicationPower).toBeNull();
    expect(quantMissingSdY.standardizedBySdY).toBe(false);
  });
});
