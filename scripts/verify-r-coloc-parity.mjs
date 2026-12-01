#!/usr/bin/env node
/**
 * Official CRAN R `coloc::coloc.abf()` Numerical Parity Verification Harness.
 *
 * Compares PheMesh's production `runColocAbf` implementation (`src/lib/genomics/coloc.ts`)
 * against the official CRAN R `coloc` package (`coloc::coloc.abf`) on identical harmonized
 * regional inputs across two complementary modes:
 *
 *   1. Exact matched-sdY formula parity: Passes the exact harmonized SNP intersection
 *      (`beta`, `varbeta = se^2`, `type`, `s`, `N`, `MAF`) and PheMesh's resolved `sdY`
 *      for quantitative cohorts into `coloc::coloc.abf()`. Tests exact numerical parity
 *      of `PP.H0..PP.H4`, per-SNP `SNP.PP.H4`, 95% credible sets, and Wallace `p12` sweeps.
 *
 *   2. End-to-end default `sdY.est` parity (quantitative cohorts without explicit `sdY`):
 *      Omits `sdY` in R so `coloc::coloc.abf()` estimates `sdY` internally via
 *      `coloc:::sdY.est(vbeta, maf, N)` on the intersected variants, quantifying the
 *      exact delta in `sdY`, `PP.H0..PP.H4`, 95% credible-set Jaccard, and Wallace sweep.
 *
 * Legal / licensing output split:
 *   - `r-parity-inputs-private.json`: Full real third-party harmonized SNP windows
 *     (for private reviewer verification; NOT for public third-party redistribution).
 *   - `r-parity-inputs-public-synthetic.json`: Synthetic edge-case windows only
 *     (safe for public Zenodo archiving).
 *   - `r-coloc-parity-report.{json,md}`: Derived aggregate parity metrics only
 *     (safe for public Zenodo archiving).
 *
 * Usage:
 *   node scripts/verify-r-coloc-parity.mjs --out benchmarks/results/r-coloc-parity
 *   node scripts/verify-r-coloc-parity.mjs --export-only --out benchmarks/results/r-coloc-parity
 *   node scripts/verify-r-coloc-parity.mjs --compare-only --out benchmarks/results/r-coloc-parity
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_INPUTS_GZ = path.join(ROOT, "benchmarks/results/audit-500/coloc-inputs-500.ndjson.gz");
const DEFAULT_REPLAY_BUNDLE = path.join(ROOT, "benchmarks/results/phemesh-replay-bundle.tar.gz");
const DEFAULT_OUT_DIR = path.join(ROOT, "benchmarks/results/r-coloc-parity");
const R_SCRIPT = path.join(ROOT, "scripts/verify-r-coloc-parity.R");

const REAL_QUANT_CC_NMR_PAIRS = [
  { caseId: "NMR-001", nmrTrait: "ApoB", clinicalDataset: "finngen-r13", clinicalTrait: "I9_CHD", chrom: "1", pos38: 109274968 },
  { caseId: "NMR-002", nmrTrait: "LDL_C", clinicalDataset: "finngen-r13", clinicalTrait: "E4_HYPERCHOL", chrom: "1", pos38: 55039974 },
  { caseId: "NMR-003", nmrTrait: "Total_TG", clinicalDataset: "tpmi", clinicalTrait: "250.2", chrom: "2", pos38: 27508073 },
  { caseId: "NMR-004", nmrTrait: "Glucose", clinicalDataset: "bbj", clinicalTrait: "T2D", chrom: "10", pos38: 112998590 },
  { caseId: "NMR-005", nmrTrait: "HDL_C", clinicalDataset: "finngen-r13", clinicalTrait: "I9_CHD", chrom: "15", pos38: 58391167 },
  { caseId: "NMR-006", nmrTrait: "LDL_C", clinicalDataset: "finngen-r13", clinicalTrait: "T2D", chrom: "12", pos38: 120994314 },
  { caseId: "NMR-007", nmrTrait: "ApoB", clinicalDataset: "finngen-r13", clinicalTrait: "G6_ALZHEIMER", chrom: "19", pos38: 44908684 },
  { caseId: "NMR-008", nmrTrait: "Total_TG", clinicalDataset: "finngen-r13", clinicalTrait: "I9_CHD", chrom: "8", pos38: 19956781 },
];

function parseArgs(argv) {
  const opts = {
    inputsGz: DEFAULT_INPUTS_GZ,
    replayBundle: DEFAULT_REPLAY_BUNDLE,
    outDir: DEFAULT_OUT_DIR,
    maxPerStratum: 15,
    exportOnly: false,
    compareOnly: false,
    rscript: "Rscript",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--inputs") opts.inputsGz = path.resolve(argv[++i]);
    else if (a === "--replay-bundle") opts.replayBundle = path.resolve(argv[++i]);
    else if (a === "--out") opts.outDir = path.resolve(argv[++i]);
    else if (a === "--max-per-stratum") opts.maxPerStratum = Number(argv[++i]);
    else if (a === "--export-only") opts.exportOnly = true;
    else if (a === "--compare-only") opts.compareOnly = true;
    else if (a === "--rscript") opts.rscript = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/verify-r-coloc-parity.mjs [--out <dir>] [--max-per-stratum 15] [--export-only|--compare-only]",
      );
      process.exit(0);
    }
  }
  return opts;
}

function buildSyntheticEdgeCases() {
  const makeSnps = (nSnps, peakIdx, peakZ, seBase, nVal, seedOffset, opts = {}) => {
    const snps = [];
    for (let i = 0; i < nSnps; i += 1) {
      const dist = Math.abs(i - peakIdx);
      const decay = Math.pow(0.86, dist);
      const noise = Math.sin((i + 1) * 1.73 + seedOffset) * 0.4;
      const z = peakZ * decay + noise;
      const af = 0.1 + (0.35 * ((i * 7 + seedOffset) % 19)) / 18;
      const maf = Math.min(af, 1 - af);
      const se = seBase * (1 + 0.08 * ((i + seedOffset) % 5));
      const beta = z * se;
      const isSeZeroTest = Boolean(opts.seZeroAtPeak && i === peakIdx);
      snps.push({
        chrom: "1",
        pos: 1_000_000 + i * 1_000,
        ref: "A",
        alt: "G",
        beta,
        se: isSeZeroTest ? 0 : se,
        pval: null,
        mlogp: isSeZeroTest ? 18.5 : null,
        af,
        maf,
        n: nVal,
        rsid: `rs_syn_${i}`,
      });
    }
    return snps;
  };

  return [
    {
      caseId: "SYN-CC-H4-MODERATE",
      stratum: "synthetic_cc_h4",
      synthetic: true,
      c1: {
        datasetId: "syn-cc-1",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 80_000,
        s: 0.2,
        snps: makeSnps(120, 60, 8.5, 0.035, 80_000, 1),
      },
      c2: {
        datasetId: "syn-cc-2",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 60_000,
        s: 0.25,
        snps: makeSnps(120, 60, 7.2, 0.04, 60_000, 2),
      },
      win: { chrom: "1", start: 950_000, end: 1_200_000 },
    },
    {
      caseId: "SYN-CC-H3-DISTINCT",
      stratum: "synthetic_cc_h3",
      synthetic: true,
      c1: {
        datasetId: "syn-cc-1",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 80_000,
        s: 0.2,
        snps: makeSnps(120, 35, 9.0, 0.035, 80_000, 3),
      },
      c2: {
        datasetId: "syn-cc-2",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 60_000,
        s: 0.25,
        snps: makeSnps(120, 85, 8.2, 0.04, 60_000, 4),
      },
      win: { chrom: "1", start: 950_000, end: 1_200_000 },
    },
    {
      caseId: "SYN-CC-EXTREME-Z35",
      stratum: "synthetic_cc_extreme",
      synthetic: true,
      c1: {
        datasetId: "syn-cc-1",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 200_000,
        s: 0.18,
        snps: makeSnps(120, 50, 35.0, 0.015, 200_000, 5),
      },
      c2: {
        datasetId: "syn-cc-2",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 150_000,
        s: 0.22,
        snps: makeSnps(120, 50, 28.0, 0.018, 150_000, 6),
      },
      win: { chrom: "1", start: 950_000, end: 1_200_000 },
    },
    {
      caseId: "SYN-CC-SE-ZERO-RECOVERY",
      stratum: "synthetic_se_zero_recovery",
      synthetic: true,
      c1: {
        datasetId: "syn-cc-1",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 100_000,
        s: 0.15,
        snps: makeSnps(120, 60, 9.0, 0.03, 100_000, 15, { seZeroAtPeak: true }),
      },
      c2: {
        datasetId: "syn-cc-2",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 80_000,
        s: 0.2,
        snps: makeSnps(120, 60, 7.8, 0.035, 80_000, 16),
      },
      win: { chrom: "1", start: 950_000, end: 1_200_000 },
    },
    {
      caseId: "SYN-QUANT-EXPLICIT-SDY-H4",
      stratum: "synthetic_quant_explicit",
      synthetic: true,
      c1: {
        datasetId: "syn-q-1",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        colocType: "quant",
        n: 25_000,
        sdY: 1.0,
        snps: makeSnps(120, 60, 9.2, 0.011, 25_000, 7),
      },
      c2: {
        datasetId: "syn-q-2",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        colocType: "quant",
        n: 15_000,
        sdY: 1.35,
        snps: makeSnps(120, 60, 8.1, 0.019, 15_000, 8),
      },
      win: { chrom: "1", start: 950_000, end: 1_200_000 },
    },
    {
      caseId: "SYN-QUANT-EST-SDY-H4",
      stratum: "synthetic_quant_est",
      synthetic: true,
      c1: {
        datasetId: "syn-q-1",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        colocType: "quant",
        n: 25_000,
        snps: makeSnps(120, 60, 8.8, 0.012, 25_000, 9),
      },
      c2: {
        datasetId: "syn-q-2",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        colocType: "quant",
        n: 15_000,
        snps: makeSnps(120, 60, 7.6, 0.016, 15_000, 10),
      },
      win: { chrom: "1", start: 950_000, end: 1_200_000 },
    },
    {
      caseId: "SYN-MIXED-CC-QUANT-EST-H4",
      stratum: "synthetic_mixed_h4",
      synthetic: true,
      c1: {
        datasetId: "syn-cc-1",
        ancestryGroup: "European",
        genomeBuild: "GRCh38",
        colocType: "cc",
        n: 90_000,
        s: 0.15,
        snps: makeSnps(120, 60, 9.5, 0.03, 90_000, 11),
      },
      c2: {
        datasetId: "syn-q-2",
        ancestryGroup: "East Asian",
        genomeBuild: "GRCh38",
        colocType: "quant",
        n: 18_000,
        snps: makeSnps(120, 60, 8.2, 0.014, 18_000, 12),
      },
      win: { chrom: "1", start: 950_000, end: 1_200_000 },
    },
  ];
}

function classifyVerdict(p) {
  if (p.ppH4 >= 0.8) return "colocalized_h4";
  if (p.ppH3 >= 0.8) return "distinct_signals_h3";
  if (p.ppH1 >= 0.8 || p.ppH2 >= 0.8) return "single_trait_only";
  if (p.ppH0 >= 0.5) return "null_or_underpowered";
  return "ambiguous";
}

function jaccard(setA, setB) {
  const a = new Set(setA);
  const b = new Set(setB);
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 1 : inter / union;
}

function compareResults(phemeshPayload, rPayload) {
  const rById = new Map(rPayload.cases.map((c) => [c.caseId, c]));
  const rows = [];
  const errors = [];
  const exactStats = {
    count: 0,
    byTypePair: {},
    maxAbsPpDiff: 0,
    maxAbsPpH4Diff: 0,
    maxAbsPpH3Diff: 0,
    maxAbsSnpPipDiff: 0,
    maxAbsPriorSweepDiff: 0,
    minCsJaccard: 1,
    exactCsMatches: 0,
    verdictMatches: 0,
  };
  const estSdYStats = {
    count: 0,
    byTypePair: {},
    maxAbsSdYDiff: 0,
    maxRelSdYDiff: 0,
    maxAbsPpH4Diff: 0,
    maxAbsPpDiff: 0,
    maxAbsPriorSweepDiff: 0,
    minCsJaccard: 1,
    exactCsMatches: 0,
    verdictMatches: 0,
  };

  const ppKeys = ["ppH0", "ppH1", "ppH2", "ppH3", "ppH4"];

  for (const pm of phemeshPayload.cases) {
    const rr = rById.get(pm.caseId);
    if (!rr || rr.error) {
      const msg = `${pm.caseId}: ${rr?.error ?? "missing_r_result"}`;
      errors.push(msg);
      rows.push({ caseId: pm.caseId, error: msg });
      continue;
    }

    const maxSnpPipDiff = rr.exactMatchedSdY.maxAbsSnpPipDiff;
    if (typeof maxSnpPipDiff !== "number" || !Number.isFinite(maxSnpPipDiff)) {
      const msg = `${pm.caseId}: non-finite maxAbsSnpPipDiff (${String(maxSnpPipDiff)})`;
      errors.push(msg);
      rows.push({ caseId: pm.caseId, error: msg });
      continue;
    }

    const diffs = {};
    let caseMaxPp = 0;
    for (const k of ppKeys) {
      const rv = rr.exactMatchedSdY.posteriors[k];
      if (typeof rv !== "number" || !Number.isFinite(rv)) {
        throw new Error(`${pm.caseId}: non-finite R posterior ${k}`);
      }
      const d = Math.abs(pm.posteriors[k] - rv);
      diffs[k] = d;
      if (d > caseMaxPp) caseMaxPp = d;
    }

    const csJ = jaccard(pm.jointCsIds, rr.exactMatchedSdY.jointCsIds);
    const exactCs = csJ === 1 && pm.jointCsIds.length === rr.exactMatchedSdY.jointCsIds.length;

    let caseMaxSweep = 0;
    if (Array.isArray(rr.exactMatchedSdY.priorSensitivity)) {
      for (let i = 0; i < pm.priorSensitivity.length; i += 1) {
        const pms = pm.priorSensitivity[i];
        const rrs = rr.exactMatchedSdY.priorSensitivity[i];
        if (!rrs) throw new Error(`${pm.caseId}: missing R priorSensitivity[${i}]`);
        for (const k of ppKeys) {
          if (typeof pms[k] !== "number" || typeof rrs[k] !== "number") continue;
          const d = Math.abs(pms[k] - rrs[k]);
          if (d > caseMaxSweep) caseMaxSweep = d;
        }
      }
    }

    const rVerdict = classifyVerdict(rr.exactMatchedSdY.posteriors);
    const verdictMatch = pm.verdict === rVerdict;
    const typePair = `${pm.cohort1.colocType}x${pm.cohort2.colocType}`;

    exactStats.count += 1;
    exactStats.byTypePair[typePair] = (exactStats.byTypePair[typePair] ?? 0) + 1;
    if (caseMaxPp > exactStats.maxAbsPpDiff) exactStats.maxAbsPpDiff = caseMaxPp;
    if (diffs.ppH4 > exactStats.maxAbsPpH4Diff) exactStats.maxAbsPpH4Diff = diffs.ppH4;
    if (diffs.ppH3 > exactStats.maxAbsPpH3Diff) exactStats.maxAbsPpH3Diff = diffs.ppH3;
    if (maxSnpPipDiff > exactStats.maxAbsSnpPipDiff) exactStats.maxAbsSnpPipDiff = maxSnpPipDiff;
    if (caseMaxSweep > exactStats.maxAbsPriorSweepDiff) exactStats.maxAbsPriorSweepDiff = caseMaxSweep;
    if (csJ < exactStats.minCsJaccard) exactStats.minCsJaccard = csJ;
    if (exactCs) exactStats.exactCsMatches += 1;
    if (verdictMatch) exactStats.verdictMatches += 1;

    let estDelta = null;
    if (rr.rEstimatedSdY && !rr.rEstimatedSdY.skipped) {
      let estMaxPp = 0;
      for (const k of ppKeys) {
        const d = Math.abs(pm.posteriors[k] - rr.rEstimatedSdY.posteriors[k]);
        if (d > estMaxPp) estMaxPp = d;
      }
      const dH4 = Math.abs(pm.posteriors.ppH4 - rr.rEstimatedSdY.posteriors.ppH4);
      const sdYDiffs = [];
      if (pm.cohort1.colocType === "quant" && pm.cohort1.explicitSdY == null && rr.rEstimatedSdY.sdY1 != null) {
        sdYDiffs.push({
          abs: Math.abs(pm.cohort1.resolvedSdY - rr.rEstimatedSdY.sdY1),
          rel: Math.abs(pm.cohort1.resolvedSdY - rr.rEstimatedSdY.sdY1) / rr.rEstimatedSdY.sdY1,
        });
      }
      if (pm.cohort2.colocType === "quant" && pm.cohort2.explicitSdY == null && rr.rEstimatedSdY.sdY2 != null) {
        sdYDiffs.push({
          abs: Math.abs(pm.cohort2.resolvedSdY - rr.rEstimatedSdY.sdY2),
          rel: Math.abs(pm.cohort2.resolvedSdY - rr.rEstimatedSdY.sdY2) / rr.rEstimatedSdY.sdY2,
        });
      }
      const maxAbsSdY = sdYDiffs.length ? Math.max(...sdYDiffs.map((x) => x.abs)) : 0;
      const maxRelSdY = sdYDiffs.length ? Math.max(...sdYDiffs.map((x) => x.rel)) : 0;
      const estVerdict = classifyVerdict(rr.rEstimatedSdY.posteriors);
      const estCsJ = jaccard(pm.jointCsIds, rr.rEstimatedSdY.jointCsIds ?? []);
      const estExactCs =
        estCsJ === 1 && pm.jointCsIds.length === (rr.rEstimatedSdY.jointCsIds ?? []).length;

      let estMaxSweep = 0;
      if (Array.isArray(rr.rEstimatedSdY.priorSensitivity)) {
        for (let i = 0; i < pm.priorSensitivity.length; i += 1) {
          const pms = pm.priorSensitivity[i];
          const rrs = rr.rEstimatedSdY.priorSensitivity[i];
          if (!rrs) continue;
          for (const k of ppKeys) {
            if (typeof pms[k] !== "number" || typeof rrs[k] !== "number") continue;
            const d = Math.abs(pms[k] - rrs[k]);
            if (d > estMaxSweep) estMaxSweep = d;
          }
        }
      }

      estSdYStats.count += 1;
      estSdYStats.byTypePair[typePair] = (estSdYStats.byTypePair[typePair] ?? 0) + 1;
      if (maxAbsSdY > estSdYStats.maxAbsSdYDiff) estSdYStats.maxAbsSdYDiff = maxAbsSdY;
      if (maxRelSdY > estSdYStats.maxRelSdYDiff) estSdYStats.maxRelSdYDiff = maxRelSdY;
      if (dH4 > estSdYStats.maxAbsPpH4Diff) estSdYStats.maxAbsPpH4Diff = dH4;
      if (estMaxPp > estSdYStats.maxAbsPpDiff) estSdYStats.maxAbsPpDiff = estMaxPp;
      if (estMaxSweep > estSdYStats.maxAbsPriorSweepDiff) estSdYStats.maxAbsPriorSweepDiff = estMaxSweep;
      if (estCsJ < estSdYStats.minCsJaccard) estSdYStats.minCsJaccard = estCsJ;
      if (estExactCs) estSdYStats.exactCsMatches += 1;
      if (pm.verdict === estVerdict) estSdYStats.verdictMatches += 1;
      estDelta = {
        maxAbsSdY,
        maxRelSdY,
        absPpH4Diff: dH4,
        maxAbsPpDiff: estMaxPp,
        maxAbsPriorSweepDiff: estMaxSweep,
        csJaccard: estCsJ,
        exactCs: estExactCs,
        verdictMatch: pm.verdict === estVerdict,
      };
    }

    rows.push({
      caseId: pm.caseId,
      stratum: pm.stratum,
      synthetic: Boolean(pm.synthetic),
      nSnps: pm.nSnps,
      types: typePair,
      phemeshVerdict: pm.verdict,
      rExactVerdict: rVerdict,
      verdictMatch,
      maxAbsPpDiff: caseMaxPp,
      absPpH4Diff: diffs.ppH4,
      absPpH3Diff: diffs.ppH3,
      maxAbsSnpPipDiff: maxSnpPipDiff,
      maxAbsPriorSweepDiff: caseMaxSweep,
      csJaccard: csJ,
      exactCs,
      estSdYComparison: estDelta,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    rVersion: rPayload.rVersion,
    colocPackageVersion: rPayload.colocPackageVersion,
    totalCases: phemeshPayload.cases.length,
    errors,
    exactMatchedSdY: exactStats,
    endToEndEstimatedSdY: estSdYStats,
    cases: rows,
  };
}

function formatMarkdown(report) {
  const ex = report.exactMatchedSdY;
  const es = report.endToEndEstimatedSdY;
  return [
    "# Official CRAN R `coloc::coloc.abf()` Numerical Parity Report",
    "",
    `- **Generated:** ${report.generatedAt}`,
    `- **Node.js runtime:** \`${report.nodeVersion}\``,
    `- **R runtime:** \`${report.rVersion}\``,
    `- **CRAN \`coloc\` package version:** \`${report.colocPackageVersion}\``,
    `- **Total evaluated regional windows:** ${report.totalCases} (${JSON.stringify(ex.byTypePair)})`,
    `- **Errors / skipped cases:** ${report.errors.length}`,
    "",
    "## 1. Exact Formula Parity (Matched Harmonized Intersection & Resolved `sdY`)",
    "",
    "| Metric | Result |",
    "| --- | --- |",
    `| Evaluated windows | ${ex.count} |`,
    `| Verdict agreement | ${ex.verdictMatches} / ${ex.count} (${((100 * ex.verdictMatches) / Math.max(1, ex.count)).toFixed(2)}%) |`,
    `| Max \|Δ PP\| across H0–H4 | \`${ex.maxAbsPpDiff.toExponential(3)}\` |`,
    `| Max \|Δ PP_H4\| | \`${ex.maxAbsPpH4Diff.toExponential(3)}\` |`,
    `| Max \|Δ PP_H3\| | \`${ex.maxAbsPpH3Diff.toExponential(3)}\` |`,
    `| Max \|Δ SNP.PP.H4\| | \`${ex.maxAbsSnpPipDiff.toExponential(3)}\` |`,
    `| Max \|Δ Wallace p12 sweep\| (H0–H4) | \`${ex.maxAbsPriorSweepDiff.toExponential(3)}\` |`,
    `| Exact 95% credible-set matches (Jaccard = 1.0) | ${ex.exactCsMatches} / ${ex.count} (min Jaccard = ${ex.minCsJaccard.toFixed(6)}) |`,
    "",
    "## 2. End-to-End Quantitative `sdY.est` Sensitivity (R `coloc:::sdY.est` on Intersection vs. PheMesh Pre-Intersection `estimateSdY`)",
    "",
    "| Metric | Result |",
    "| --- | --- |",
    `| Quantitative windows without explicit \`sdY\` | ${es.count} (${JSON.stringify(es.byTypePair)}) |`,
    `| Verdict agreement | ${es.verdictMatches} / ${es.count} (${((100 * es.verdictMatches) / Math.max(1, es.count)).toFixed(2)}%) |`,
    `| Exact 95% credible-set matches (min Jaccard) | ${es.exactCsMatches} / ${es.count} (min Jaccard = ${es.minCsJaccard.toFixed(6)}) |`,
    `| Max \|Δ sdY\| | \`${es.maxAbsSdYDiff.toExponential(3)}\` (max relative \`${(100 * es.maxRelSdYDiff).toFixed(3)}%\`) |`,
    `| Max \|Δ PP_H4\| | \`${es.maxAbsPpH4Diff.toExponential(3)}\` |`,
    `| Max \|Δ PP\| across H0–H4 | \`${es.maxAbsPpDiff.toExponential(3)}\` |`,
    `| Max \|Δ Wallace p12 sweep\| (H0–H4) | \`${es.maxAbsPriorSweepDiff.toExponential(3)}\` |`,
    "",
  ].join("\n");
}

function formatCaseExport({ caseId, stratum, synthetic, c1, c2, res }) {
  // Build lookup of fallback MAF from input SNPs when af is null
  const maf1ByPos = new Map();
  const maf2ByPos = new Map();
  for (const s of c1.snps ?? []) {
    if (s.maf != null) maf1ByPos.set(`${s.chrom}:${s.pos}:${s.ref}:${s.alt}`, s.maf);
  }
  for (const s of c2.snps ?? []) {
    if (s.maf != null) maf2ByPos.set(`${s.chrom}:${s.pos}:${s.ref}:${s.alt}`, s.maf);
  }

  const snps = res.intersectionSeries.map((pt) => {
    const maf1 =
      pt.af1 != null
        ? Math.min(pt.af1, 1 - pt.af1)
        : (maf1ByPos.get(pt.variantId) ?? null);
    const maf2 =
      pt.af2 != null
        ? Math.min(pt.af2, 1 - pt.af2)
        : (maf2ByPos.get(pt.variantId) ?? null);
    return {
      snp: pt.variantId,
      beta1: pt.beta1,
      varbeta1: pt.se1 * pt.se1,
      maf1,
      beta2: pt.beta2,
      varbeta2: pt.se2 * pt.se2,
      maf2,
      phemeshSnpPpH4: pt.snpPpH4,
    };
  });
  return {
    caseId,
    stratum,
    synthetic: Boolean(synthetic),
    nSnps: snps.length,
    verdict: res.verdict,
    priors: res.priors,
    posteriors: res.posteriors,
    priorSensitivity: res.priorSensitivity,
    jointCsIds: res.jointCs.map((e) => e.variantId),
    cohort1: {
      datasetId: c1.datasetId,
      colocType: c1.colocType,
      n: c1.n ?? null,
      s: c1.s ?? null,
      explicitSdY: typeof c1.sdY === "number" ? c1.sdY : null,
      resolvedSdY: res.cohort1SdY,
    },
    cohort2: {
      datasetId: c2.datasetId,
      colocType: c2.colocType,
      n: c2.n ?? null,
      s: c2.s ?? null,
      explicitSdY: typeof c2.sdY === "number" ? c2.sdY : null,
      resolvedSdY: res.cohort2SdY,
    },
    snps,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.outDir, { recursive: true });
  const privateExportPath = path.join(opts.outDir, "r-parity-inputs-private.json");
  const publicSyntheticPath = path.join(opts.outDir, "r-parity-inputs-public-synthetic.json");
  const rOutPath = path.join(opts.outDir, "r-parity-outputs.json");
  const reportJsonPath = path.join(opts.outDir, "r-coloc-parity-report.json");
  const reportMdPath = path.join(opts.outDir, "r-coloc-parity-report.md");

  if (!opts.compareOnly) {
    const jiti = createJiti(import.meta.url, {
      alias: {
        "server-only": path.join(ROOT, "node_modules/server-only/empty.js"),
        "@": path.join(ROOT, "src"),
      },
    });
    const { runColocAbf } = await jiti.import(path.join(ROOT, "src/lib/genomics/coloc.ts"));

    const selected = [];
    const strataCounts = new Map();
    const bumpStratum = (key) => {
      const c = strataCounts.get(key) ?? 0;
      if (c >= opts.maxPerStratum) return false;
      strataCounts.set(key, c + 1);
      return true;
    };

    // A. Real cc x cc and quant x quant windows from audit-500 (excluding I9_AF/Atrial_Flutter sensitivity pairs)
    if (fs.existsSync(opts.inputsGz)) {
      const seenKeys = new Set();
      const rl = readline.createInterface({
        input: fs.createReadStream(opts.inputsGz).pipe(zlib.createGunzip()),
        crlfDelay: Infinity,
      });
      for await (const line of rl) {
        if (!line.trim()) continue;
        const r = JSON.parse(line);
        if (!r.c1 || !r.c2 || !r.win) continue;
        if (
          (r.c1.phenocode === "I9_AF" && r.c2.phenocode === "Atrial_Flutter") ||
          (r.c1.phenocode === "Atrial_Flutter" && r.c2.phenocode === "I9_AF")
        ) {
          continue;
        }
        const pairKey = [
          `${r.c1.datasetId}:${r.c1.phenocode}`,
          `${r.c2.datasetId}:${r.c2.phenocode}`,
        ]
          .sort()
          .join("|");
        const binKey = `${pairKey}|${r.win.chrom}:${Math.round((r.win.start + r.win.end) / 1_000_000)}`;
        if (seenKeys.has(binKey)) continue;

        const res = runColocAbf(r.c1, r.c2, {
          targetBuild: "GRCh38",
          windowChrom: r.win.chrom,
          windowStart: r.win.start,
          windowEnd: r.win.end,
          allowHla: false,
          minCsCoverage: 0,
        });
        if (res.status !== "ok" || !res.posteriors || res.intersectionSeries.length < 50) continue;

        const typePair = `${r.c1.colocType}x${r.c2.colocType}`;
        const stratum = `${typePair}:${res.verdict}`;
        if (!bumpStratum(stratum)) continue;
        seenKeys.add(binKey);

        selected.push({
          caseId: r.locusId,
          stratum,
          synthetic: false,
          c1: r.c1,
          c2: r.c2,
          res,
        });
      }
    }

    // B. Real quant x cc windows replayed strictly offline from phemesh-replay-bundle.tar.gz
    if (fs.existsSync(opts.replayBundle)) {
      const { installReplayFetch } = await jiti.import(path.join(ROOT, "src/lib/pheweb/replay-bundle.ts"));
      const replayHandle = installReplayFetch({
        mode: "replay",
        bundlePath: opts.replayBundle,
        strictOffline: true,
      });
      try {
        const { runGlobalColoc } = await jiti.import(path.join(ROOT, "src/features/global-coloc/server.ts"));
        for (const p of REAL_QUANT_CC_NMR_PAIRS) {
          const json = await runGlobalColoc(
            {
              dataset1: "estbb-ukb-nmr",
              trait1: p.nmrTrait,
              dataset2: p.clinicalDataset,
              trait2: p.clinicalTrait,
              chrom: p.chrom,
              pos: p.pos38,
              build: "GRCh38",
              windowKb: 500,
              allowHla: false,
              allowOverlap: false,
              includeLd: true,
              minCsCoverage: 0,
            },
            { deps: { portalGenes: async () => ({ status: "empty" }) } },
          );
          const col = json.coloc;
          if (!col || col.status !== "ok" || !col.posteriors || !col.intersectionSeries?.length) continue;
          const stratum = `quantxcc:${col.verdict}`;
          strataCounts.set(stratum, (strataCounts.get(stratum) ?? 0) + 1);
          selected.push({
            caseId: p.caseId,
            stratum,
            synthetic: false,
            c1: {
              datasetId: "estbb-ukb-nmr",
              colocType: "quant",
              n: json.cohort1?.sampleSize ?? 599_249,
              s: null,
              sdY: null,
              snps: [],
            },
            c2: {
              datasetId: p.clinicalDataset,
              colocType: "cc",
              n: json.cohort2?.sampleSize ?? null,
              s: json.cohort2?.caseFraction ?? null,
              sdY: null,
              snps: [],
            },
            res: col,
          });
        }
      } finally {
        replayHandle.restore();
      }
    }

    // C. Synthetic edge-case windows (safe for public Zenodo archiving)
    for (const syn of buildSyntheticEdgeCases()) {
      const res = runColocAbf(syn.c1, syn.c2, {
        targetBuild: "GRCh38",
        windowChrom: syn.win.chrom,
        windowStart: syn.win.start,
        windowEnd: syn.win.end,
        allowHla: false,
        minCsCoverage: 0,
      });
      if (res.status !== "ok" || !res.posteriors) {
        throw new Error(`Synthetic case ${syn.caseId} failed: ${res.status} (${res.blockReason})`);
      }
      strataCounts.set(syn.stratum, (strataCounts.get(syn.stratum) ?? 0) + 1);
      selected.push({
        caseId: syn.caseId,
        stratum: syn.stratum,
        synthetic: true,
        c1: syn.c1,
        c2: syn.c2,
        res,
      });
    }

    const exportedCases = selected.map(formatCaseExport);
    const fullPayload = {
      generatedAt: new Date().toISOString(),
      nodeVersion: process.version,
      totalCases: exportedCases.length,
      strataSummary: Object.fromEntries(strataCounts.entries()),
      cases: exportedCases,
    };
    const publicSyntheticPayload = {
      generatedAt: fullPayload.generatedAt,
      nodeVersion: fullPayload.nodeVersion,
      totalCases: exportedCases.filter((c) => c.synthetic).length,
      cases: exportedCases.filter((c) => c.synthetic),
    };

    fs.writeFileSync(privateExportPath, JSON.stringify(fullPayload));
    fs.writeFileSync(publicSyntheticPath, JSON.stringify(publicSyntheticPayload, null, 2));
    console.log(
      `[verify-r-coloc-parity] Exported ${exportedCases.length} windows (${publicSyntheticPayload.totalCases} public synthetic, ${exportedCases.length - publicSyntheticPayload.totalCases} private real) to ${opts.outDir}`,
    );

    if (opts.exportOnly) return;

    const proc = spawnSync(opts.rscript, [R_SCRIPT, privateExportPath, rOutPath], {
      stdio: "inherit",
    });
    if (proc.error || proc.status !== 0) {
      const relIn = path.relative(ROOT, privateExportPath);
      const relOut = path.relative(ROOT, rOutPath);
      console.error(
        `[verify-r-coloc-parity] Could not run ${opts.rscript} directly (exit=${proc.status ?? "ENOENT"}). Run via Docker:\n` +
          `  docker run --rm -v "${ROOT}:/work" -w /work rocker/r-ver:4.4.2 bash -lc 'Rscript -e "options(Ncpus=4); install.packages(c(\\"jsonlite\\",\\"coloc\\"), repos=\\"https://cloud.r-project.org\\", quiet=TRUE)" && Rscript scripts/verify-r-coloc-parity.R "${relIn}" "${relOut}"'\n` +
          `Then re-run with --compare-only --out "${opts.outDir}".`,
      );
      process.exit(1);
    }
  }

  const phemeshPayload = JSON.parse(fs.readFileSync(privateExportPath, "utf8"));
  const rPayload = JSON.parse(fs.readFileSync(rOutPath, "utf8"));
  const report = compareResults(phemeshPayload, rPayload);
  fs.writeFileSync(reportJsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(reportMdPath, formatMarkdown(report));
  console.log(formatMarkdown(report));
  if (report.errors.length > 0) {
    console.error(`[verify-r-coloc-parity] FAILED with ${report.errors.length} errors:`, report.errors);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
