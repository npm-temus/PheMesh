import { describe, expect, it } from "vitest";
import type { ColocSnpInput } from "./coloc";
import {
  MULTI_ANCESTRY_MODEL_ASSUMPTION,
  MULTI_ANCESTRY_POSTERIOR_CONDITIONING,
  buildSharedSamplingFrameNotice,
  checkMultiAncestryCohortOverlaps,
  computeMultiAncestryJointCs,
  type MultiAncestryCohortInput,
} from "./multi-ancestry-coloc";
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
    r2ToLead: 0.01,
    rToLead: 0.1,
    ...patch,
  };
}

function makeCohort(
  patch: Partial<MultiAncestryCohortInput> & {
    datasetId: string;
    ancestryGroup: MultiAncestryCohortInput["ancestryGroup"];
    snps: readonly ColocSnpInput[];
  },
): MultiAncestryCohortInput {
  return {
    genomeBuild: "GRCh38",
    colocType: "cc",
    n: 200_000,
    s: 0.15,
    ...patch,
  };
}

describe("multi-ancestry-coloc (K-cohort joint credible set & strict pairwise overlap gating)", () => {
  it("narrows a 3-ancestry (EUR + EAS + AFR) credible set to the shared causal variant with explicit conditioning metadata", () => {
    // Causal SNP at pos 1000.
    // EUR tags: 1000, 1100, 1200, 1300
    // EAS tags: 1000, 1100, 1400, 1500 (still shares 1100 with EUR!)
    // AFR breaks the 1000-1100 block -> only 1000 is strongly associated in AFR!
    const positions = Array.from({ length: 12 }, (_, i) => 1000 + i * 100);

    const eur = makeCohort({
      datasetId: "finngen-r13",
      shortName: "FinnGen R13",
      ancestryGroup: "European",
      snps: positions.map((pos) =>
        makeSnp({
          pos,
          beta: pos <= 1300 ? 0.28 : 0.01,
          se: 0.04,
          af: 0.30,
          r2ToLead: pos === 1000 ? 1 : pos <= 1300 ? 0.95 : 0.02,
          rToLead: pos === 1000 ? 1 : pos <= 1300 ? 0.975 : 0.14,
        }),
      ),
    });

    const eas = makeCohort({
      datasetId: "tpmi",
      shortName: "TPMI Taiwan",
      ancestryGroup: "East Asian",
      snps: positions.map((pos) =>
        makeSnp({
          pos,
          // Swap alleles at causal pos 1000 to verify K-way allele harmonization!
          ...(pos === 1000 ? { ref: "T", alt: "C", beta: -0.28, af: 0.80 } : { beta: pos === 1100 || pos === 1400 || pos === 1500 ? 0.275 : 0.01, af: 0.20 }),
          se: 0.04,
          r2ToLead: pos === 1000 ? 1 : pos === 1100 || pos === 1400 || pos === 1500 ? 0.94 : 0.01,
          rToLead: pos === 1000 ? 1 : pos === 1100 || pos === 1400 || pos === 1500 ? 0.97 : 0.1,
        }),
      ),
    });

    const afr = makeCohort({
      datasetId: "pan-ukbb-afr",
      shortName: "Pan-UKBB AFR",
      ancestryGroup: "African",
      n: 6_636,
      snps: positions.map((pos) =>
        makeSnp({
          pos,
          beta: pos === 1000 ? 0.32 : 0.01,
          se: 0.06,
          af: 0.35,
          r2ToLead: pos === 1000 ? 1 : 0.02,
          rToLead: pos === 1000 ? 1 : 0.14,
        }),
      ),
    });

    const res = computeMultiAncestryJointCs([eur, eas, afr], { minOverlapSnps: 5 });
    expect(res.status).toBe("ok");
    expect(res.blockCode).toBeNull();
    expect(res.modelAssumption).toBe(MULTI_ANCESTRY_MODEL_ASSUMPTION);
    expect(res.posteriorConditioning).toBe(MULTI_ANCESTRY_POSTERIOR_CONDITIONING);
    expect(res.sharedSamplingFrameNotice).toBeNull(); // Only 1 UKB cohort (pan-ukbb-afr)
    expect(res.cohortCount).toBe(3);
    expect(res.ancestryGroupCount).toBe(3);
    expect(res.overlapSnps).toBe(12);
    expect(res.csSize).toBe(1);
    expect(res.topVariant?.pos).toBe(1000);
    expect(res.topVariant?.pip).toBeGreaterThan(0.99);
    expect(res.flags).toEqual([]);
  });

  it("enforces zero pairwise overlap across all (K choose 2) pairs and fails closed unless allowOverlap=true", () => {
    const baseSnps = Array.from({ length: 10 }, (_, i) =>
      makeSnp({ pos: 1000 + i * 100, beta: i === 0 ? 0.30 : 0.01, se: 0.04 }),
    );
    // 3 cohorts where cohort 1 (finngen-r13) is independent of cohort 2 (ukb-topmed),
    // but cohort 2 (ukb-topmed) and cohort 3 (estbb-ukb-nmr) overlap inside the UKB clique!
    const finngen = makeCohort({ datasetId: "finngen-r13", ancestryGroup: "European", snps: baseSnps });
    const ukbTopmed = makeCohort({ datasetId: "ukb-topmed", ancestryGroup: "European", snps: baseSnps });
    const nmr = makeCohort({
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      colocType: "quant",
      sdY: 1,
      snps: baseSnps,
    });

    const blocked = computeMultiAncestryJointCs([finngen, ukbTopmed, nmr], { minOverlapSnps: 5 });
    expect(blocked.status).toBe("blocked_overlap");
    expect(blocked.blockCode).toBe("OVERLAP_FORBIDDEN");
    expect(blocked.flags).toContain("OVERLAP_FORBIDDEN");
    expect(blocked.cs).toEqual([]);
    expect(blocked.topVariant).toBeNull();
    expect(blocked.overlapConflicts).toEqual([
      {
        cohortA: "ukb-topmed",
        cohortB: "estbb-ukb-nmr",
        kind: "documented",
        reason: "UK Biobank sample overlap",
      },
    ]);

    // Explicit allowOverlap=true overrides for diagnostic inspection and stamps OVERLAP_OVERRIDE_ACTIVE.
    const diagnostic = computeMultiAncestryJointCs([finngen, ukbTopmed, nmr], {
      minOverlapSnps: 5,
      allowOverlap: true,
    });
    expect(diagnostic.status).toBe("ok");
    expect(diagnostic.flags).toContain("OVERLAP_OVERRIDE_ACTIVE");
    expect(diagnostic.overlapConflicts).toHaveLength(1);
    expect(diagnostic.csSize).toBeGreaterThanOrEqual(1);
  });

  it("blocks unknown-overlap local cohorts fail-closed, allows verified disjoint local cohorts, and blocks conflicting local overlapGroups", () => {
    const snps = Array.from({ length: 10 }, (_, i) =>
      makeSnp({ pos: 1000 + i * 100, beta: i === 0 ? 0.30 : 0.01, se: 0.04 }),
    );
    const finngen = makeCohort({ datasetId: "finngen-r13", ancestryGroup: "European", snps });

    // Unverified local cohort -> blocked_overlap with kind = "unknown_local".
    const unverifiedLocal = makeCohort({ datasetId: "local", ancestryGroup: "Unverified", snps });
    const blockedUnknown = computeMultiAncestryJointCs([unverifiedLocal, finngen], { minOverlapSnps: 5 });
    expect(blockedUnknown.status).toBe("blocked_overlap");
    expect(blockedUnknown.blockCode).toBe("OVERLAP_FORBIDDEN");
    expect(blockedUnknown.overlapConflicts[0]).toMatchObject({
      cohortA: "local",
      cohortB: "finngen-r13",
      kind: "unknown_local",
    });

    // Local cohort declaring overlapGroups: ["finngen"] (without contradictory declaredDisjointPublic: true)
    // blocks FinnGen as "documented" while permitting disjoint cohorts like estbb-ukb-nmr.
    const conflictingLocal = makeCohort({
      datasetId: "local",
      ancestryGroup: "European",
      overlapGroups: ["finngen"],
      snps,
    });
    const blockedDeclared = computeMultiAncestryJointCs([conflictingLocal, finngen], { minOverlapSnps: 5 });
    expect(blockedDeclared.status).toBe("blocked_overlap");
    expect(blockedDeclared.overlapConflicts[0]?.kind).toBe("documented");

    // Local HELIOS release declaring overlapGroups: ["helios-sg"] blocks self-overlap with public helios-sg
    // while remaining eligible alongside disjoint public partners like finngen-r13.
    const heliosPublic = makeCohort({ datasetId: "helios-sg", ancestryGroup: "Multi-ancestry", snps });
    const localHelios = makeCohort({
      datasetId: "local",
      ancestryGroup: "Multi-ancestry",
      overlapGroups: ["helios-sg"],
      snps,
    });
    const blockedSelfHelios = computeMultiAncestryJointCs([localHelios, heliosPublic], { minOverlapSnps: 5 });
    expect(blockedSelfHelios.status).toBe("blocked_overlap");
    expect(blockedSelfHelios.overlapConflicts[0]?.kind).toBe("documented");
    const allowedDisjointPeer = computeMultiAncestryJointCs([localHelios, finngen], { minOverlapSnps: 5 });
    expect(allowedDisjointPeer.status).toBe("ok");
    expect(allowedDisjointPeer.overlapConflicts).toEqual([]);

    // Local cohort explicitly verified disjoint -> passes cleanly!
    const verifiedLocal = makeCohort({
      datasetId: "local",
      ancestryGroup: "South Asian",
      declaredDisjointPublic: true,
      snps,
    });
    const allowed = computeMultiAncestryJointCs([verifiedLocal, finngen], { minOverlapSnps: 5 });
    expect(allowed.status).toBe("ok");
    expect(allowed.overlapConflicts).toEqual([]);
  });

  it("checks trait-aware BBJ/KoGES and BBJ external meta-analysis overlap rules via cohortsHaveOverlap", () => {
    const snps = Array.from({ length: 6 }, (_, i) => makeSnp({ pos: 1000 + i * 100, beta: 0.1, se: 0.04 }));
    const bbjNative = makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", phenocode: "T2D", snps });
    const kogesNative = makeCohort({ datasetId: "koges", ancestryGroup: "East Asian", phenocode: "KoGES_T2D", category: "Disease", snps });
    const kogesMeta = makeCohort({ datasetId: "koges", ancestryGroup: "East Asian", phenocode: "META_T2D", category: "Meta-analysis with BBJ", snps });
    const bbjExternalMeta = makeCohort({ datasetId: "bbj", ancestryGroup: "East Asian", phenocode: "T2D_BBJ_UKB_FG", externalMetaTrait: true, snps });
    const finngen = makeCohort({ datasetId: "finngen-r13", ancestryGroup: "European", snps });

    expect(checkMultiAncestryCohortOverlaps([bbjNative, kogesNative])).toEqual([]);
    expect(checkMultiAncestryCohortOverlaps([bbjNative, kogesMeta])).toHaveLength(1);
    expect(checkMultiAncestryCohortOverlaps([bbjExternalMeta, finngen])).toHaveLength(1);
  });

  it("emits sharedSamplingFrameNotice when combining UKB Return 2442 non-overlapping ancestry strata", () => {
    const snps = Array.from({ length: 10 }, (_, i) =>
      makeSnp({ pos: 1000 + i * 100, beta: i === 0 ? 0.25 : 0.01, se: 0.04 }),
    );
    const nmr = makeCohort({
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      colocType: "quant",
      sdY: 1,
      snps,
    });
    const afr = makeCohort({
      datasetId: "pan-ukbb-afr",
      ancestryGroup: "African",
      colocType: "quant",
      sdY: 1,
      snps,
    });
    const csa = makeCohort({
      datasetId: "pan-ukbb-csa",
      ancestryGroup: "South Asian",
      colocType: "quant",
      sdY: 1,
      snps,
    });

    // Zero individual participant overlap across estbb-ukb-nmr + pan-ukbb-afr + pan-ukbb-csa!
    const res = computeMultiAncestryJointCs([nmr, afr, csa], { minOverlapSnps: 5 });
    expect(res.status).toBe("ok");
    expect(res.overlapConflicts).toEqual([]);
    expect(res.sharedSamplingFrameNotice).toContain("UK Biobank Return 2442");
    expect(res.sharedSamplingFrameNotice).toContain("estbb-ukb-nmr");
    expect(res.sharedSamplingFrameNotice).toContain("pan-ukbb-afr");
    expect(res.sharedSamplingFrameNotice).toContain("pan-ukbb-csa");

    expect(buildSharedSamplingFrameNotice([{ datasetId: "finngen-r13" }, { datasetId: "pan-ukbb-afr" }])).toBeNull();
    expect(buildSharedSamplingFrameNotice([{ datasetId: "ukb-topmed" }, { datasetId: "pan-ukbb-amr" }])).toContain(
      "UK Biobank Return 2442",
    );
  });

  it("aggregates MULTI_SIGNAL_WARNING, QUANT_PVAL_DISCORDANCE, PRIOR_SENSITIVE_H4, and LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED across cohorts", () => {
    // Cohort 1 (quant): has both a signed opposite-sign secondary signal AND a clamped quantitative p-value.
    const c1 = makeCohort({
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      colocType: "quant",
      sdY: 1,
      flags: ["PRIOR_SENSITIVE_H4"],
      snps: [
        makeSnp({ pos: 1000, beta: 0.50, se: 0.02, pval: 1e-300, mlogp: 300, r2ToLead: 1, rToLead: 1 }), // quant pval discordance
        makeSnp({ pos: 1100, beta: -0.08, se: 0.02, r2ToLead: 0.0625, rToLead: 0.25 }), // opposite-sign secondary signal!
        ...Array.from({ length: 8 }, (_, i) => makeSnp({ pos: 1200 + i * 100, beta: 0.01, se: 0.02 })),
      ],
    });
    // Cohort 2 (cc): missing LD (no r2ToLead / rToLead).
    const c2 = makeCohort({
      datasetId: "tpmi",
      ancestryGroup: "East Asian",
      snps: Array.from({ length: 10 }, (_, i) => ({
        ...makeSnp({ pos: 1000 + i * 100, beta: i === 0 ? 0.30 : 0.01, se: 0.03 }),
        r2ToLead: null,
        rToLead: null,
      })),
    });

    const res = computeMultiAncestryJointCs([c1, c2], { minOverlapSnps: 5 });
    expect(res.status).toBe("ok");
    expect(res.flags).toContain("MULTI_SIGNAL_WARNING");
    expect(res.flags).toContain("QUANT_PVAL_DISCORDANCE");
    expect(res.flags).toContain("PRIOR_SENSITIVE_H4");
    expect(res.flags).toContain("LD_UNAVAILABLE_MULTI_SIGNAL_UNCHECKED");
    expect(res.multiSignalWarnings).toHaveLength(1);
    expect(res.multiSignalWarnings[0]).toMatchObject({
      cohortIndex: 0,
      datasetId: "estbb-ukb-nmr",
      secondaryPos: 1100,
      usedSignedLd: true,
    });
  });

  it("blocks p < 0.05 truncated quantitative cohorts fail-closed and supports explicit diagnostic override", () => {
    const truncatedSnps = Array.from({ length: 60 }, (_, idx) => {
      const pval = idx === 0 ? 1e-20 : 0.002 + (idx / 60) * 0.047;
      return makeSnp({
        pos: 1000 + idx * 100,
        beta: idx === 0 ? 0.35 : 0.04,
        se: 0.02,
        pval,
        mlogp: -Math.log10(pval),
      });
    });
    const fullSnps = Array.from({ length: 60 }, (_, idx) => {
      const pval = idx === 0 ? 1e-22 : 0.1 + (idx / 60) * 0.89;
      return makeSnp({
        pos: 1000 + idx * 100,
        beta: idx === 0 ? 0.32 : 0.01,
        se: 0.02,
        pval,
        mlogp: -Math.log10(pval),
      });
    });

    const truncQuant = makeCohort({
      datasetId: "gwas-catalog-pval-filtered",
      ancestryGroup: "Multi-ancestry",
      colocType: "quant",
      n: 2_500,
      snps: truncatedSnps,
    });
    const fullEur = makeCohort({
      datasetId: "estbb-ukb-nmr",
      ancestryGroup: "European",
      colocType: "quant",
      sdY: 1,
      snps: fullSnps,
    });

    const blocked = computeMultiAncestryJointCs([truncQuant, fullEur]);
    expect(blocked.status).toBe("blocked");
    expect(blocked.blockCode).toBe("PVAL_TRUNCATED_SUMMARY_STATS");
    expect(blocked.flags).toContain("PVAL_TRUNCATED_SUMMARY_STATS");

    const allowed = computeMultiAncestryJointCs([truncQuant, fullEur], { allowPvalTruncated: true });
    expect(allowed.status).toBe("ok");
    expect(allowed.flags).toContain("PVAL_TRUNCATED_SUMMARY_STATS");
  });
});
